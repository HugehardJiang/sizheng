package assets

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/andybalholm/brotli"
)

func TestZeroDiskIOCompressionETagAndSecurity(t *testing.T) {
	dir := t.TempDir()
	// Create realistic files including server-only secrets that must NOT be exposed.
	largeJSON := `{"questions":[` + strings.Repeat(`{"id":"mayuan:q1","stem":"马克思主义哲学基础"},`, 100) + `{}]}`
	if err := os.MkdirAll(filepath.Join(dir, "courses", "mayuan"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "courses", "mayuan", "bundle.abc123.json"), []byte(largeJSON), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "vault_deks.json"), []byte(`{"secret":"never"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "telemetry_catalog.json"), []byte(`{"internal":true}`), 0o644); err != nil {
		t.Fatal(err)
	}

	st := NewStore(StaticCompression)
	// Load web embed.FS (simulated via fstest.MapFS)
	webFS := fstest.MapFS{
		"index.html":          {Data: []byte("<!doctype html><html><body>" + strings.Repeat("Buugoo ", 80) + "</body></html>")},
		"assets/app.1234.js":  {Data: []byte("console.log(" + strings.Repeat("'hello',", 80) + ");")},
	}
	if err := st.LoadFS("/", webFS); err != nil {
		t.Fatalf("LoadFS web: %v", err)
	}
	if err := st.LoadDir("/data", dir); err != nil {
		t.Fatalf("LoadDir data: %v", err)
	}

	// Delete the source directory on disk completely to prove zero runtime disk I/O!
	if err := os.RemoveAll(dir); err != nil {
		t.Fatalf("RemoveAll: %v", err)
	}

	h := st.Handler(true)

	// 1. Server-only files must return 404
	for _, secret := range []string{"/data/vault_deks.json", "/data/telemetry_catalog.json"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, secret, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("server-only file %s exposed with status %d", secret, rec.Code)
		}
	}

	// 2. Brotli negotiation on immutable course bundle
	reqBr := httptest.NewRequest(http.MethodGet, "/data/courses/mayuan/bundle.abc123.json", nil)
	reqBr.Header.Set("Accept-Encoding", "gzip, deflate, br")
	recBr := httptest.NewRecorder()
	h.ServeHTTP(recBr, reqBr)
	if recBr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", recBr.Code)
	}
	if recBr.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("expected br encoding, got %q", recBr.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(recBr.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control, got %q", recBr.Header().Get("Cache-Control"))
	}
	etag := recBr.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing ETag")
	}
	decBr, err := io.ReadAll(brotli.NewReader(bytes.NewReader(recBr.Body.Bytes())))
	if err != nil || string(decBr) != largeJSON {
		t.Fatalf("brotli roundtrip mismatch: err=%v", err)
	}

	// 3. Gzip negotiation when br;q=0
	reqGz := httptest.NewRequest(http.MethodGet, "/data/courses/mayuan/bundle.abc123.json", nil)
	reqGz.Header.Set("Accept-Encoding", "br;q=0, gzip")
	recGz := httptest.NewRecorder()
	h.ServeHTTP(recGz, reqGz)
	if recGz.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip encoding, got %q", recGz.Header().Get("Content-Encoding"))
	}
	gzr, err := gzip.NewReader(bytes.NewReader(recGz.Body.Bytes()))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	decGz, err := io.ReadAll(gzr)
	_ = gzr.Close()
	if err != nil || string(decGz) != largeJSON {
		t.Fatalf("gzip roundtrip mismatch: err=%v", err)
	}

	// 4. ETag 304 Not Modified (including weak ETag match)
	req304 := httptest.NewRequest(http.MethodGet, "/data/courses/mayuan/bundle.abc123.json", nil)
	req304.Header.Set("If-None-Match", "W/"+etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("expected 304 empty body, got code=%d len=%d", rec304.Code, rec304.Body.Len())
	}

	// 5. SPA fallback for /admin -> index.html, but NOT for /api/missing or /missing.js
	recSPA := httptest.NewRecorder()
	h.ServeHTTP(recSPA, httptest.NewRequest(http.MethodGet, "/admin", nil))
	if recSPA.Code != http.StatusOK || !strings.Contains(recSPA.Body.String(), "Buugoo") {
		t.Fatalf("expected SPA index fallback for /admin, got %d", recSPA.Code)
	}
	recAPI := httptest.NewRecorder()
	h.ServeHTTP(recAPI, httptest.NewRequest(http.MethodGet, "/api/v1/unknown", nil))
	if recAPI.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for /api/v1/unknown, got %d", recAPI.Code)
	}
}

func TestRealBuiltDataStartupLatency(t *testing.T) {
	builtDir := filepath.Join("..", "..", "data", "built")
	if _, err := os.Stat(builtDir); err != nil {
		t.Skip("data/built not generated")
	}
	st := NewStore(StaticCompression)
	t0 := time.Now()
	if err := st.LoadDir("/data", builtDir); err != nil {
		t.Fatalf("LoadDir: %v", err)
	}
	elapsed := time.Since(t0)
	cnt, rawB, brB, gzB := st.Stats()
	maxLatency := 3 * time.Second
	if raceDetectorEnabled {
		// Pure-Go Brotli/Gzip byte loops run ~10-20x slower under -race instrumentation on 2-vCPU CI runners.
		maxLatency = 25 * time.Second
	}
	t.Logf("loaded %d assets (%d B raw -> %d B br [%.2fx], %d B gz) in %v (race=%v, limit=%v)",
		cnt, rawB, brB, float64(rawB)/float64(brB), gzB, elapsed, raceDetectorEnabled, maxLatency)
	if elapsed > maxLatency {
		t.Fatalf("startup asset precompression too slow: %v (want < %v)", elapsed, maxLatency)
	}
	if brB == 0 || float64(rawB)/float64(brB) < 4.0 {
		t.Fatalf("brotli compression ratio too weak: raw=%d br=%d", rawB, brB)
	}
}

func BenchmarkServePrecompressedBrotli(b *testing.B) {
	payload := bytes.Repeat([]byte(`{"id":"mayuan:q1","stem":"测试题干内容"}`), 200)
	blob := BuildPrebuiltBlob(payload, "application/json; charset=utf-8", "public, max-age=31536000, immutable", StaticCompression)
	req := httptest.NewRequest(http.MethodGet, "/bundle.json", nil)
	req.Header.Set("Accept-Encoding", "br")
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rec := httptest.NewRecorder()
		blob.ServeHTTP(rec, req)
	}
}

func BenchmarkServeETag304(b *testing.B) {
	payload := bytes.Repeat([]byte(`{"id":"mayuan:q1","stem":"测试题干内容"}`), 200)
	blob := BuildPrebuiltBlob(payload, "application/json; charset=utf-8", "no-cache", StaticCompression)
	req := httptest.NewRequest(http.MethodGet, "/stats", nil)
	req.Header.Set("If-None-Match", blob.ETag)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rec := httptest.NewRecorder()
		blob.ServeHTTP(rec, req)
	}
}
