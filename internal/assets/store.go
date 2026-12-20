package assets

import (
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// serverOnlyFiles are never exposed via HTTP even if present in a mounted directory.
var serverOnlyFiles = map[string]struct{}{
	"vault_deks.json":        {},
	"telemetry_catalog.json": {},
}

// Store is an immutable, lock-free in-memory asset table pre-compressed at startup.
type Store struct {
	files      map[string]*PrebuiltBlob
	profile    CompressionProfile
	indexBlob  *PrebuiltBlob
	totalRaw   int64
	totalBr    int64
	totalGzip  int64
}

// NewStore creates a new in-memory asset store. If profile.BrotliQuality == 0,
// StaticCompression is used.
func NewStore(profile CompressionProfile) *Store {
	if profile.BrotliQuality == 0 && profile.GzipLevel == 0 {
		profile = StaticCompression
	}
	return &Store{
		files:   make(map[string]*PrebuiltBlob),
		profile: profile,
	}
}

// LoadDir walks a local filesystem directory and preloads all public files under urlPrefix.
func (s *Store) LoadDir(urlPrefix, dirPath string) error {
	info, err := os.Stat(dirPath)
	if err != nil {
		return fmt.Errorf("assets: stat %s: %w", dirPath, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("assets: %s is not a directory", dirPath)
	}
	return s.LoadFS(urlPrefix, os.DirFS(dirPath))
}

// LoadFS walks an fs.FS (embed.FS or os.DirFS) and pre-compresses all public files
// into RAM under urlPrefix (e.g. "/" for web dist, "/data" for built course bundles)
// in parallel across a bounded worker pool.
func (s *Store) LoadFS(urlPrefix string, fsys fs.FS) error {
	cleanPrefix := "/" + strings.Trim(urlPrefix, "/")
	if cleanPrefix == "/" {
		cleanPrefix = ""
	}

	type pendingAsset struct {
		urlPath      string
		raw          []byte
		contentType  string
		cacheControl string
	}
	var items []pendingAsset

	err := fs.WalkDir(fsys, ".", func(rel string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if rel != "." && strings.HasPrefix(d.Name(), ".") {
				return fs.SkipDir
			}
			return nil
		}
		if isServerOnlyPath(rel) {
			return nil
		}
		raw, err := fs.ReadFile(fsys, rel)
		if err != nil {
			return fmt.Errorf("assets: read %s: %w", rel, err)
		}
		urlPath := cleanPrefix + "/" + path.Clean(strings.TrimPrefix(rel, "./"))
		items = append(items, pendingAsset{
			urlPath:      urlPath,
			raw:          raw,
			contentType:  detectContentType(urlPath),
			cacheControl: cacheControlForPath(urlPath),
		})
		return nil
	})
	if err != nil {
		return err
	}
	if len(items) == 0 {
		return nil
	}

	built := make([]*PrebuiltBlob, len(items))
	workers := runtime.GOMAXPROCS(0)
	if workers > len(items) {
		workers = len(items)
	}
	if workers < 1 {
		workers = 1
	}

	jobs := make(chan int, len(items))
	for i := range items {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	wg.Add(workers)
	for w := 0; w < workers; w++ {
		go func() {
			defer wg.Done()
			for idx := range jobs {
				it := items[idx]
				built[idx] = BuildPrebuiltBlob(it.raw, it.contentType, it.cacheControl, s.profile)
			}
		}()
	}
	wg.Wait()

	for i, it := range items {
		s.putBlob(it.urlPath, built[i])
	}
	return nil
}

// Put manually inserts a pre-compressed asset at urlPath (useful for tests or synthesized files).
func (s *Store) Put(urlPath string, raw []byte, contentType, cacheControl string) {
	blob := BuildPrebuiltBlob(raw, contentType, cacheControl, s.profile)
	s.putBlob(urlPath, blob)
}

func (s *Store) putBlob(urlPath string, blob *PrebuiltBlob) {
	norm := "/" + strings.TrimPrefix(path.Clean("/"+urlPath), "/")
	s.files[norm] = blob
	if norm == "/index.html" {
		s.indexBlob = blob
	}
	s.totalRaw += int64(len(blob.Raw))
	s.totalBr += int64(len(blob.Brotli))
	s.totalGzip += int64(len(blob.Gzip))
}

// Get retrieves a prebuilt asset by exact normalized URL path.
func (s *Store) Get(urlPath string) (*PrebuiltBlob, bool) {
	norm := "/" + strings.TrimPrefix(path.Clean("/"+urlPath), "/")
	b, ok := s.files[norm]
	return b, ok
}

// Count returns the number of loaded assets in memory.
func (s *Store) Count() int {
	return len(s.files)
}

// Stats returns aggregate byte counts across raw, brotli, and gzip representations.
func (s *Store) Stats() (count int, rawBytes, brotliBytes, gzipBytes int64) {
	return len(s.files), s.totalRaw, s.totalBr, s.totalGzip
}

// Handler returns an http.Handler serving assets strictly from RAM with zero disk I/O.
// When spaFallback is true, unknown extensionless paths outside /api/ and /data/ fall back to /index.html.
func (s *Store) Handler(spaFallback bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}

		cleanPath := path.Clean("/" + r.URL.Path)
		if cleanPath == "/" {
			if s.indexBlob != nil {
				s.indexBlob.ServeHTTP(w, r)
				return
			}
			http.NotFound(w, r)
			return
		}

		if blob, ok := s.files[cleanPath]; ok {
			blob.ServeHTTP(w, r)
			return
		}

		if spaFallback && s.indexBlob != nil && shouldSPAFallback(cleanPath) {
			s.indexBlob.ServeHTTP(w, r)
			return
		}
		http.NotFound(w, r)
	})
}

func shouldSPAFallback(cleanPath string) bool {
	if strings.HasPrefix(cleanPath, "/api/") || cleanPath == "/api" {
		return false
	}
	if strings.HasPrefix(cleanPath, "/data/") || cleanPath == "/data" {
		return false
	}
	base := path.Base(cleanPath)
	return !strings.Contains(base, ".")
}

func isServerOnlyPath(rel string) bool {
	base := path.Base(rel)
	if strings.HasPrefix(base, ".") {
		return true
	}
	if _, blocked := serverOnlyFiles[strings.ToLower(base)]; blocked {
		return true
	}
	ext := strings.ToLower(filepath.Ext(base))
	switch ext {
	case ".db", ".sqlite", ".sqlite3", ".wal", ".shm", ".env", ".key", ".pem":
		return true
	}
	return false
}

func detectContentType(urlPath string) string {
	switch strings.ToLower(path.Ext(urlPath)) {
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".webmanifest":
		return "application/manifest+json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".txt":
		return "text/plain; charset=utf-8"
	}
	if ct := mime.TypeByExtension(path.Ext(urlPath)); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

func cacheControlForPath(urlPath string) string {
	base := path.Base(urlPath)
	switch base {
	case "index.html", "sw.js", "manifest.json", "manifest.webmanifest":
		return "no-cache"
	}
	if strings.HasPrefix(urlPath, "/assets/") {
		return "public, max-age=31536000, immutable"
	}
	if strings.HasPrefix(urlPath, "/data/courses/") &&
		(strings.HasPrefix(base, "bundle.") || strings.HasPrefix(base, "vault.")) {
		return "public, max-age=31536000, immutable"
	}
	return "public, max-age=86400"
}
