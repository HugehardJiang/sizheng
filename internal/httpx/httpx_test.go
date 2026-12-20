package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestJSONHelpers(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteError(rec, http.StatusBadRequest, "bad_input", "参数无效")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
	var env ErrorEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if env.OK || env.Error != "bad_input" || env.Message != "参数无效" {
		t.Fatalf("unexpected envelope: %+v", env)
	}

	// DecodeJSON valid
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"name":"alice"}`))
	var dst struct {
		Name string `json:"name"`
	}
	if err := DecodeJSON(httptest.NewRecorder(), req, &dst, 1024); err != nil || dst.Name != "alice" {
		t.Fatalf("DecodeJSON valid failed: err=%v dst=%+v", err, dst)
	}

	// DecodeJSON trailing garbage
	req2 := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"name":"alice"}{"extra":1}`))
	if err := DecodeJSON(httptest.NewRecorder(), req2, &dst, 1024); !errors.Is(err, ErrInvalidJSON) {
		t.Fatalf("expected ErrInvalidJSON on trailing tokens, got %v", err)
	}

	// DecodeJSON too large
	req3 := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(bytes.Repeat([]byte("a"), 200)))
	if err := DecodeJSON(httptest.NewRecorder(), req3, &dst, 64); !errors.Is(err, ErrBodyTooLarge) {
		t.Fatalf("expected ErrBodyTooLarge, got %v", err)
	}
}

func TestIPExtractor(t *testing.T) {
	ex := DefaultIPExtractor()

	// Untrusted peer cannot spoof X-Forwarded-For
	r1 := httptest.NewRequest(http.MethodGet, "/", nil)
	r1.RemoteAddr = "203.0.113.10:54321"
	r1.Header.Set("X-Forwarded-For", "1.2.3.4")
	if got := ex.ClientIP(r1); got != "203.0.113.10" {
		t.Fatalf("untrusted peer spoofed IP: got %q", got)
	}

	// Trusted loopback proxy extracts rightmost untrusted hop
	r2 := httptest.NewRequest(http.MethodGet, "/", nil)
	r2.RemoteAddr = "127.0.0.1:4321"
	r2.Header.Set("X-Forwarded-For", "9.9.9.9, 198.51.100.7, 127.0.0.1")
	if got := ex.ClientIP(r2); got != "198.51.100.7" {
		t.Fatalf("expected 198.51.100.7, got %q", got)
	}

	// IsHTTPS respects X-Forwarded-Proto only for trusted proxies
	r1.Header.Set("X-Forwarded-Proto", "https")
	if ex.IsHTTPS(r1) {
		t.Fatalf("untrusted peer should not spoof HTTPS")
	}
	r2.Header.Set("X-Forwarded-Proto", "https")
	if !ex.IsHTTPS(r2) {
		t.Fatalf("trusted proxy HTTPS should be true")
	}

	if got := IPPrefix("198.51.100.42"); got != "198.51.100.0/24" {
		t.Fatalf("expected /24 prefix, got %q", got)
	}
	if got := IPPrefix("2001:db8:abcd:1234::1"); got != "2001:db8:abcd::/48" {
		t.Fatalf("expected /48 prefix, got %q", got)
	}
}

func TestMiddlewareSecurityAndCORS(t *testing.T) {
	base := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/panic" {
			panic("boom")
		}
		WriteOK(w, map[string]bool{"ok": true})
	})

	h := Chain(base,
		Recover,
		SecurityHeaders,
		CORS(CORSConfig{
			AllowedOrigins:   []string{"https://app.example.com"},
			AllowCredentials: true,
		}),
	)

	// Panic recovery
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/panic", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on panic, got %d", rec.Code)
	}

	// Allowed CORS preflight
	req := httptest.NewRequest(http.MethodOptions, "/api/v1/test", nil)
	req.Header.Set("Origin", "https://app.example.com")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on allowed preflight, got %d", rec.Code)
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://app.example.com" {
		t.Fatalf("missing ACAO header")
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing security headers")
	}

	// Disallowed cross-origin POST rejected
	reqBad := httptest.NewRequest(http.MethodPost, "/api/v1/test", nil)
	reqBad.Host = "sizheng.example.com"
	reqBad.Header.Set("Origin", "https://evil.example.com")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqBad)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on disallowed origin POST, got %d", rec.Code)
	}
}

func TestRateLimiters(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	sw := NewSlidingWindowLimiter(2, 10*time.Second, 100)
	sw.nowFn = func() time.Time { return now }

	if ok, rem, _ := sw.Allow("u1"); !ok || rem != 1 {
		t.Fatalf("1st allow failed: ok=%v rem=%d", ok, rem)
	}
	if ok, rem, _ := sw.Allow("u1"); !ok || rem != 0 {
		t.Fatalf("2nd allow failed: ok=%v rem=%d", ok, rem)
	}
	if ok, _, wait := sw.Allow("u1"); ok || wait <= 0 {
		t.Fatalf("3rd should be blocked: ok=%v wait=%v", ok, wait)
	}
	now = now.Add(11 * time.Second)
	if ok, _, _ := sw.Allow("u1"); !ok {
		t.Fatalf("should allow after window expires")
	}

	// Token bucket
	tb := NewTokenBucketLimiter(1.0, 2, 100)
	tb.nowFn = func() time.Time { return now }
	if ok, _ := tb.Allow("ip1"); !ok {
		t.Fatal("tb 1st failed")
	}
	if ok, _ := tb.Allow("ip1"); !ok {
		t.Fatal("tb 2nd failed")
	}
	if ok, wait := tb.Allow("ip1"); ok || wait <= 0 {
		t.Fatalf("tb 3rd should block: ok=%v wait=%v", ok, wait)
	}
	now = now.Add(1500 * time.Millisecond)
	if ok, _ := tb.Allow("ip1"); !ok {
		t.Fatal("tb refill failed")
	}

	// Middleware 429 check
	mw := RateLimitMiddleware(NewSlidingWindowLimiter(1, time.Minute, 100), func(r *http.Request) string { return "k" })
	h := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		WriteOK(w, map[string]bool{"ok": true})
	}))
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec1.Code)
	}
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec2.Code != http.StatusTooManyRequests || rec2.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After, got code=%d retry=%q", rec2.Code, rec2.Header().Get("Retry-After"))
	}
}
