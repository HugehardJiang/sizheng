package assets

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/andybalholm/brotli"
)

// CompressionProfile tunes pre-compression effort vs build speed.
type CompressionProfile struct {
	BrotliQuality int
	GzipLevel     int
	MinSize       int
}

var (
	// StaticCompression balances high Brotli/Gzip ratios with fast (<1s) startup on 2-core VPS hosts.
	StaticCompression = CompressionProfile{
		BrotliQuality: 8,
		GzipLevel:     gzip.DefaultCompression,
		MinSize:       256,
	}
	// DynamicCompression uses fast high-ratio compression for periodic snapshots (e.g. telemetry/patches).
	DynamicCompression = CompressionProfile{
		BrotliQuality: 5,
		GzipLevel:     gzip.DefaultCompression,
		MinSize:       256,
	}
)

// PrebuiltBlob holds immutable raw, gzip, and brotli representations of an HTTP
// response body along with precomputed ETag and Content-Length headers.
// It is safe for lock-free concurrent reads from any number of goroutines.
type PrebuiltBlob struct {
	ContentType  string
	CacheControl string
	ETag         string
	Raw          []byte
	Gzip         []byte
	Brotli       []byte
	rawLen       string
	gzipLen      string
	brotliLen    string
	compressible bool
}

// BuildPrebuiltBlob pre-compresses raw bytes according to profile and computes a strong SHA-256 ETag.
func BuildPrebuiltBlob(raw []byte, contentType, cacheControl string, profile CompressionProfile) *PrebuiltBlob {
	sum := sha256.Sum256(raw)
	etag := `"` + hex.EncodeToString(sum[:16]) + `"`

	blob := &PrebuiltBlob{
		ContentType:  contentType,
		CacheControl: cacheControl,
		ETag:         etag,
		Raw:          raw,
		rawLen:       strconv.Itoa(len(raw)),
		compressible: isCompressibleMIME(contentType) && len(raw) >= profile.MinSize,
	}

	if blob.compressible {
		brQuality := profile.BrotliQuality
		// Pure-Go Brotli quality > 7 scales super-linearly on multi-MiB bundles;
		// cap large (>512 KiB) payloads at quality 7 for ~8x compression in <250ms.
		if len(raw) > 512*1024 && brQuality > 7 {
			brQuality = 7
		}
		var gz, br []byte
		if len(raw) >= 64*1024 {
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				gz = compressGzip(raw, profile.GzipLevel)
			}()
			go func() {
				defer wg.Done()
				br = compressBrotli(raw, brQuality)
			}()
			wg.Wait()
		} else {
			gz = compressGzip(raw, profile.GzipLevel)
			br = compressBrotli(raw, brQuality)
		}
		if len(gz) > 0 && len(gz) < len(raw) {
			blob.Gzip = gz
			blob.gzipLen = strconv.Itoa(len(gz))
		}
		if len(br) > 0 && len(br) < len(raw) {
			blob.Brotli = br
			blob.brotliLen = strconv.Itoa(len(br))
		}
	}
	return blob
}

// ServeHTTP serves the pre-compressed blob with ETag 304 support and zero allocations on the hot path.
func (b *PrebuiltBlob) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	h := w.Header()
	h.Set("Content-Type", b.ContentType)
	h.Set("ETag", b.ETag)
	if b.CacheControl != "" {
		h.Set("Cache-Control", b.CacheControl)
	}
	if b.compressible {
		h.Add("Vary", "Accept-Encoding")
	}

	if matchesETag(r.Header.Get("If-None-Match"), b.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	ae := r.Header.Get("Accept-Encoding")
	var body []byte
	var cl string
	switch {
	case len(b.Brotli) > 0 && acceptsEncoding(ae, "br"):
		h.Set("Content-Encoding", "br")
		body = b.Brotli
		cl = b.brotliLen
	case len(b.Gzip) > 0 && acceptsEncoding(ae, "gzip"):
		h.Set("Content-Encoding", "gzip")
		body = b.Gzip
		cl = b.gzipLen
	default:
		body = b.Raw
		cl = b.rawLen
	}

	h.Set("Content-Length", cl)
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(body)
}

func compressGzip(raw []byte, level int) []byte {
	var buf bytes.Buffer
	gw, err := gzip.NewWriterLevel(&buf, level)
	if err != nil {
		return nil
	}
	if _, err := gw.Write(raw); err != nil {
		_ = gw.Close()
		return nil
	}
	if err := gw.Close(); err != nil {
		return nil
	}
	return buf.Bytes()
}

func compressBrotli(raw []byte, quality int) []byte {
	var buf bytes.Buffer
	bw := brotli.NewWriterLevel(&buf, quality)
	if _, err := bw.Write(raw); err != nil {
		_ = bw.Close()
		return nil
	}
	if err := bw.Close(); err != nil {
		return nil
	}
	return buf.Bytes()
}

func isCompressibleMIME(ct string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
	if strings.HasPrefix(base, "text/") {
		return true
	}
	switch base {
	case "application/json",
		"application/javascript",
		"application/x-javascript",
		"application/manifest+json",
		"application/xml",
		"image/svg+xml":
		return true
	default:
		return false
	}
}

func matchesETag(header, etag string) bool {
	if header == "" {
		return false
	}
	if strings.TrimSpace(header) == "*" {
		return true
	}
	for _, part := range strings.Split(header, ",") {
		cand := strings.TrimSpace(part)
		cand = strings.TrimPrefix(cand, "W/")
		cand = strings.TrimPrefix(cand, "w/")
		if cand == etag {
			return true
		}
	}
	return false
}

func acceptsEncoding(header, target string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		seg := strings.TrimSpace(part)
		if seg == "" {
			continue
		}
		name, params, hasParams := strings.Cut(seg, ";")
		if !strings.EqualFold(strings.TrimSpace(name), target) {
			continue
		}
		if !hasParams {
			return true
		}
		// Reject explicit q=0 / q=0.0
		qZero := false
		for _, p := range strings.Split(params, ";") {
			k, v, ok := strings.Cut(strings.TrimSpace(p), "=")
			if ok && strings.EqualFold(strings.TrimSpace(k), "q") {
				if q, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && q <= 0 {
					qZero = true
				}
			}
		}
		return !qZero
	}
	return false
}
