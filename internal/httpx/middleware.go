package httpx

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

// SecurityHeaders attaches baseline browser hardening headers to every response.
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

// Recover converts panics inside HTTP handlers into a structured 500 JSON error.
func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				WriteError(w, http.StatusInternalServerError, "internal_error", "服务内部异常")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// CORSConfig defines allowed cross-origin rules.
// If AllowedOrigins is empty, only same-origin requests are accepted for state-changing APIs.
type CORSConfig struct {
	AllowedOrigins   []string
	AllowCredentials bool
	AllowedMethods   []string
	AllowedHeaders   []string
	MaxAgeSeconds    int
}

// CORS enforces origin allowlisting and handles preflight OPTIONS requests.
func CORS(cfg CORSConfig) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(cfg.AllowedOrigins))
	allowAll := false
	for _, o := range cfg.AllowedOrigins {
		norm := strings.TrimRight(strings.TrimSpace(o), "/")
		if norm == "" {
			continue
		}
		if norm == "*" {
			allowAll = true
			continue
		}
		allowed[strings.ToLower(norm)] = struct{}{}
	}

	methods := cfg.AllowedMethods
	if len(methods) == 0 {
		methods = []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}
	}
	methodsStr := strings.Join(methods, ", ")

	headers := cfg.AllowedHeaders
	if len(headers) == 0 {
		headers = []string{"Content-Type", "Authorization", "If-None-Match"}
	}
	headersStr := strings.Join(headers, ", ")

	maxAge := cfg.MaxAgeSeconds
	if maxAge <= 0 {
		maxAge = 600
	}
	maxAgeStr := strconv.Itoa(maxAge)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimSpace(r.Header.Get("Origin"))
			if origin == "" {
				next.ServeHTTP(w, r)
				return
			}

			normOrigin := strings.ToLower(strings.TrimRight(origin, "/"))
			isSameOrigin := sameOrigin(normOrigin, r)
			_, inList := allowed[normOrigin]

			if isSameOrigin || inList || (allowAll && !cfg.AllowCredentials) {
				h := w.Header()
				h.Add("Vary", "Origin")
				if allowAll && !cfg.AllowCredentials && !inList && !isSameOrigin {
					h.Set("Access-Control-Allow-Origin", "*")
				} else {
					h.Set("Access-Control-Allow-Origin", origin)
					if cfg.AllowCredentials {
						h.Set("Access-Control-Allow-Credentials", "true")
					}
				}
				if r.Method == http.MethodOptions {
					h.Set("Access-Control-Allow-Methods", methodsStr)
					h.Set("Access-Control-Allow-Headers", headersStr)
					h.Set("Access-Control-Max-Age", maxAgeStr)
					w.WriteHeader(http.StatusNoContent)
					return
				}
				next.ServeHTTP(w, r)
				return
			}

			if r.Method == http.MethodOptions {
				WriteError(w, http.StatusForbidden, "origin_forbidden", "不允许的跨域来源")
				return
			}
			// Reject cross-origin state-changing requests from disallowed origins (CSRF defense-in-depth).
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				WriteError(w, http.StatusForbidden, "origin_forbidden", "不允许的跨域来源")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func sameOrigin(normOrigin string, r *http.Request) bool {
	host := strings.ToLower(strings.TrimSpace(r.Host))
	if host == "" {
		return false
	}
	return normOrigin == fmt.Sprintf("http://%s", host) || normOrigin == fmt.Sprintf("https://%s", host)
}

// Chain applies middlewares around h in the order listed (first middleware is outermost).
func Chain(h http.Handler, middlewares ...func(http.Handler) http.Handler) http.Handler {
	for i := len(middlewares) - 1; i >= 0; i-- {
		h = middlewares[i](h)
	}
	return h
}
