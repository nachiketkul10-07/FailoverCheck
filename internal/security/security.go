package security

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"failovercheck/internal/models"
)

var dsnRegex = regexp.MustCompile(`postgres(ql)?://[^\s"']+`)

func SanitizeError(err error) string {
	if err == nil {
		return ""
	}
	msg := dsnRegex.ReplaceAllString(err.Error(), "postgres://[redacted]")
	if len(msg) > 400 {
		msg = msg[:400] + "..."
	}
	return msg
}

func WriteJSONError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(models.APIError{
		Code:    code,
		Message: message,
	})
}

func SecurityHeadersMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func StrictCORSMiddleware(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allowed[strings.TrimRight(o, "/")] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
			if origin != "" {
				if _, ok := allowed[origin]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Vary", "Origin")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization")
					w.Header().Set("Access-Control-Max-Age", "300")
				} else if r.Method == http.MethodOptions {
					WriteJSONError(w, http.StatusForbidden, "origin_not_allowed", "Origin is not in the CORS allowlist")
					return
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func RequireJSONForPOST(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.ContentLength != 0 {
			ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
			if !strings.HasPrefix(ct, "application/json") {
				WriteJSONError(w, http.StatusUnsupportedMediaType, "invalid_content_type", "Content-Type must be application/json")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func MaxBodyBytes(limit int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil {
				r.Body = http.MaxBytesReader(w, r.Body, limit)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RequireOperatorAuth protects administrative/maintenance endpoints (recover, timing apply).
// If operatorToken is configured, a constant-time Bearer token match is always required.
// If operatorToken is empty on Render (isProduction=true), maintenance mutations are disabled (401).
func RequireOperatorAuth(operatorToken string, isProduction bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if operatorToken == "" {
				if isProduction {
					WriteJSONError(w, http.StatusUnauthorized, "operator_auth_required", "Operator authorization token is required for maintenance operations")
					return
				}
				next.ServeHTTP(w, r)
				return
			}
			auth := strings.TrimSpace(r.Header.Get("Authorization"))
			const prefix = "Bearer "
			if !strings.HasPrefix(auth, prefix) {
				WriteJSONError(w, http.StatusUnauthorized, "operator_auth_required", "Missing Bearer operator token")
				return
			}
			provided := strings.TrimSpace(strings.TrimPrefix(auth, prefix))
			if len(provided) != len(operatorToken) || subtle.ConstantTimeCompare([]byte(provided), []byte(operatorToken)) != 1 {
				WriteJSONError(w, http.StatusForbidden, "invalid_operator_token", "Invalid operator authorization token")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

type bucket struct {
	tokens     float64
	lastRefill time.Time
}

type IPRateLimiter struct {
	mu              sync.Mutex
	buckets         map[string]*bucket
	ratePerSec      float64
	burst           float64
	trustProxy      bool
	trustCloudflare bool
}

func NewIPRateLimiter(ratePerMin int, burst int, trustProxy bool, trustCloudflare ...bool) *IPRateLimiter {
	cf := false
	if len(trustCloudflare) > 0 {
		cf = trustCloudflare[0]
	}
	return &IPRateLimiter{
		buckets:         make(map[string]*bucket),
		ratePerSec:      float64(ratePerMin) / 60.0,
		burst:           float64(burst),
		trustProxy:      trustProxy,
		trustCloudflare: cf,
	}
}

func (l *IPRateLimiter) Allow(r *http.Request) bool {
	key := l.hashedClientIP(r)
	now := time.Now()

	l.mu.Lock()
	defer l.mu.Unlock()

	if len(l.buckets) > 2000 {
		cutoff := now.Add(-10 * time.Minute)
		for k, b := range l.buckets {
			if b.lastRefill.Before(cutoff) {
				delete(l.buckets, k)
			}
		}
	}

	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, lastRefill: now}
		l.buckets[key] = b
	}

	elapsed := now.Sub(b.lastRefill).Seconds()
	b.tokens += elapsed * l.ratePerSec
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.lastRefill = now

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

func (l *IPRateLimiter) ExtractClientIP(r *http.Request) string {
	if l.trustCloudflare {
		if cfIP := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cfIP != "" {
			if parsed := net.ParseIP(cfIP); parsed != nil {
				return parsed.String()
			}
		}
	}
	if l.trustProxy {
		// Read rightmost valid IP from X-Forwarded-For (appended by the trusted edge proxy),
		// ignoring any spoofed leftmost values or malformed entries.
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			for i := len(parts) - 1; i >= 0; i-- {
				candidate := strings.TrimSpace(parts[i])
				if parsed := net.ParseIP(candidate); parsed != nil {
					return parsed.String()
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil {
		if parsed := net.ParseIP(host); parsed != nil {
			return parsed.String()
		}
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func (l *IPRateLimiter) hashedClientIP(r *http.Request) string {
	ip := l.ExtractClientIP(r)
	sum := sha256.Sum256([]byte(ip))
	return hex.EncodeToString(sum[:8])
}

func RateLimitMiddleware(limiter *IPRateLimiter) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !limiter.Allow(r) {
				WriteJSONError(w, http.StatusTooManyRequests, "rate_limited", "Too many requests from this client; please wait before retrying")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
