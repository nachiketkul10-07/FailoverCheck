package security

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSanitizeErrorRedactsDSN(t *testing.T) {
	err := errors.New("dial failed: postgres://appuser:supersecret@127.0.0.1:15432/failovercheck?sslmode=disable")
	got := SanitizeError(err)
	if got == "" || got == err.Error() {
		t.Fatalf("expected DSN to be redacted, got %q", got)
	}
	if contains(got, "supersecret") {
		t.Fatalf("secret leaked in sanitized error: %q", got)
	}
}

func TestStrictCORSBlocksDisallowedOriginPreflight(t *testing.T) {
	h := StrictCORSMiddleware([]string{"https://app.example.com"})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodOptions, "/api/v1/runs", nil)
	req.Header.Set("Origin", "https://evil.example.com")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for disallowed origin preflight, got %d", rec.Code)
	}
}

func TestStrictCORSAllowsExactOrigin(t *testing.T) {
	h := StrictCORSMiddleware([]string{"https://app.example.com"})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	req.Header.Set("Origin", "https://app.example.com")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://app.example.com" {
		t.Fatalf("expected allow-origin header, got %q", got)
	}
}

func TestIPRateLimiterAndSpoofedXFF(t *testing.T) {
	lim := NewIPRateLimiter(60, 2, true, false)

	// Spoofed leftmost XFF must be ignored; rightmost proxy-appended IP is used.
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/runs", nil)
	req1.RemoteAddr = "10.0.0.1:12345"
	req1.Header.Set("X-Forwarded-For", "1.1.1.1, 203.0.113.50")

	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/runs", nil)
	req2.RemoteAddr = "10.0.0.1:12346"
	req2.Header.Set("X-Forwarded-For", "8.8.8.8, 203.0.113.50")

	req3 := httptest.NewRequest(http.MethodPost, "/api/v1/runs", nil)
	req3.RemoteAddr = "10.0.0.1:12347"
	req3.Header.Set("X-Forwarded-For", "9.9.9.9, 203.0.113.50")

	if !lim.Allow(req1) || !lim.Allow(req2) {
		t.Fatal("expected first 2 requests from same rightmost IP to pass")
	}
	if lim.Allow(req3) {
		t.Fatal("expected 3rd request with spoofed leftmost XFF to be rate-limited")
	}

	// Malformed XFF falls back to RemoteAddr
	reqBad := httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	reqBad.RemoteAddr = "198.51.100.42:5555"
	reqBad.Header.Set("X-Forwarded-For", "not-an-ip, bogus")
	if got := lim.ExtractClientIP(reqBad); got != "198.51.100.42" {
		t.Fatalf("expected fallback to RemoteAddr 198.51.100.42, got %q", got)
	}

	// Untrusted proxy ignores XFF completely
	untrusted := NewIPRateLimiter(60, 2, false, false)
	if got := untrusted.ExtractClientIP(req1); got != "10.0.0.1" {
		t.Fatalf("expected RemoteAddr 10.0.0.1 when proxy untrusted, got %q", got)
	}
}

func TestRequireOperatorAuth(t *testing.T) {
	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	// Production with no token configured blocks maintenance endpoint
	prodNoToken := RequireOperatorAuth("", true)(okHandler)
	rec := httptest.NewRecorder()
	prodNoToken.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/system/recover", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when production has no operator token, got %d", rec.Code)
	}

	// Token configured: rejects missing, rejects wrong, accepts exact Bearer
	withToken := RequireOperatorAuth("secret-op-token", true)(okHandler)

	recMissing := httptest.NewRecorder()
	withToken.ServeHTTP(recMissing, httptest.NewRequest(http.MethodPost, "/api/v1/system/recover", nil))
	if recMissing.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for missing bearer token, got %d", recMissing.Code)
	}

	recWrong := httptest.NewRecorder()
	rWrong := httptest.NewRequest(http.MethodPost, "/api/v1/system/recover", nil)
	rWrong.Header.Set("Authorization", "Bearer wrong-token")
	withToken.ServeHTTP(recWrong, rWrong)
	if recWrong.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong bearer token, got %d", recWrong.Code)
	}

	recRight := httptest.NewRecorder()
	rRight := httptest.NewRequest(http.MethodPost, "/api/v1/system/recover", nil)
	rRight.Header.Set("Authorization", "Bearer secret-op-token")
	withToken.ServeHTTP(recRight, rRight)
	if recRight.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid bearer token, got %d", recRight.Code)
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (s == sub || len(sub) == 0 || indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i <= len(s)-len(sub); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
