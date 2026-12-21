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

func TestIPRateLimiter(t *testing.T) {
	lim := NewIPRateLimiter(60, 2, false)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/runs", nil)
	req.RemoteAddr = "198.51.100.10:12345"

	if !lim.Allow(req) || !lim.Allow(req) {
		t.Fatal("expected first 2 burst requests to pass")
	}
	if lim.Allow(req) {
		t.Fatal("expected 3rd request to be rate-limited")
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
