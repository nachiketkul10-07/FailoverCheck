package security

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func FuzzExtractClientIP(f *testing.F) {
	f.Add("1.1.1.1, 203.0.113.50", "10.0.0.1:1234", "")
	f.Add("not-an-ip, <script>", "198.51.100.2:443", "203.0.113.9")
	f.Add("", "[::1]:8080", "invalid")

	lim := NewIPRateLimiter(60, 10, true, true)
	f.Fuzz(func(t *testing.T, xff, remoteAddr, cfIP string) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
		req.RemoteAddr = remoteAddr
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		if cfIP != "" {
			req.Header.Set("CF-Connecting-IP", cfIP)
		}
		_ = lim.ExtractClientIP(req)
	})
}
