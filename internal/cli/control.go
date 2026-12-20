package cli

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// ControlHooks defines live in-memory cache refresh actions invoked by CLI commands.
type ControlHooks struct {
	ReloadAuth    func(userID int64)
	ReloadVault   func(ctx context.Context) error
	ReloadPatches func(ctx context.Context) error
	SetSetupOpen  func(open bool)
}

type controlServer struct {
	sockPath string
	metaPath string
	srv      *http.Server
	ln       net.Listener
}

type controlMeta struct {
	Addr  string `json:"addr"`
	Token string `json:"token"`
}

func startControlServer(sockPath string, hooks ControlHooks) (*controlServer, error) {
	if strings.TrimSpace(sockPath) == "" {
		return nil, nil
	}
	if err := os.MkdirAll(filepath.Dir(sockPath), 0o750); err != nil {
		return nil, err
	}

	tokenBuf := make([]byte, 24)
	_, _ = rand.Read(tokenBuf)
	token := hex.EncodeToString(tokenBuf)

	mux := http.NewServeMux()
	requireToken := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if token != "" {
				got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
				if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
					w.WriteHeader(http.StatusForbidden)
					return
				}
			}
			next(w, r)
		}
	}

	mux.HandleFunc("POST /reload/auth", requireToken(func(w http.ResponseWriter, r *http.Request) {
		if hooks.ReloadAuth != nil {
			uid, _ := strconv.ParseInt(r.URL.Query().Get("uid"), 10, 64)
			hooks.ReloadAuth(uid)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	mux.HandleFunc("POST /reload/vault", requireToken(func(w http.ResponseWriter, r *http.Request) {
		if hooks.ReloadVault != nil {
			if err := hooks.ReloadVault(r.Context()); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	mux.HandleFunc("POST /reload/patches", requireToken(func(w http.ResponseWriter, r *http.Request) {
		if hooks.ReloadPatches != nil {
			if err := hooks.ReloadPatches(r.Context()); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	mux.HandleFunc("POST /reload/setup-unlock", requireToken(func(w http.ResponseWriter, r *http.Request) {
		if hooks.SetSetupOpen != nil {
			hooks.SetSetupOpen(true)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true,"needsSetup":true}`))
	}))
	mux.HandleFunc("POST /reload/setup-lock", requireToken(func(w http.ResponseWriter, r *http.Request) {
		if hooks.SetSetupOpen != nil {
			hooks.SetSetupOpen(false)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true,"needsSetup":false}`))
	}))
	mux.HandleFunc("POST /reload/all", requireToken(func(w http.ResponseWriter, r *http.Request) {
		if hooks.ReloadAuth != nil {
			hooks.ReloadAuth(0)
		}
		if hooks.ReloadVault != nil {
			_ = hooks.ReloadVault(r.Context())
		}
		if hooks.ReloadPatches != nil {
			_ = hooks.ReloadPatches(r.Context())
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))

	cs := &controlServer{
		sockPath: sockPath,
		metaPath: sockPath + ".meta",
		srv: &http.Server{
			Handler:           mux,
			ReadHeaderTimeout: 3 * time.Second,
		},
	}

	// Prefer Unix domain socket on Linux/macOS; fall back to loopback TCP + 0600 meta file on Windows.
	if runtime.GOOS != "windows" {
		_ = os.Remove(sockPath)
		ln, err := net.Listen("unix", sockPath)
		if err == nil {
			_ = os.Chmod(sockPath, 0o600)
			cs.ln = ln
			// No bearer token required over 0600 Unix socket, keep meta empty.
			token = ""
			go func() { _ = cs.srv.Serve(ln) }()
			return cs, nil
		}
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	cs.ln = ln
	metaBytes, _ := json.Marshal(controlMeta{Addr: ln.Addr().String(), Token: token})
	if err := os.WriteFile(cs.metaPath, metaBytes, 0o600); err != nil {
		_ = ln.Close()
		return nil, err
	}
	go func() { _ = cs.srv.Serve(ln) }()
	return cs, nil
}

func (c *controlServer) Close(ctx context.Context) {
	if c == nil {
		return
	}
	_ = c.srv.Shutdown(ctx)
	if c.ln != nil {
		_ = c.ln.Close()
	}
	if runtime.GOOS != "windows" {
		_ = os.Remove(c.sockPath)
	}
	_ = os.Remove(c.metaPath)
}

// NotifyControl sends a live cache-invalidation signal to a running `sizheng serve` instance.
// Best-effort: returns nil if no running server is listening on sockPath.
func NotifyControl(sockPath, endpoint string) error {
	if strings.TrimSpace(sockPath) == "" {
		return nil
	}

	// Try Unix socket first on non-Windows.
	if runtime.GOOS != "windows" {
		if info, err := os.Stat(sockPath); err == nil && (info.Mode()&os.ModeSocket != 0) {
			client := &http.Client{
				Timeout: 2 * time.Second,
				Transport: &http.Transport{
					DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
						return (&net.Dialer{}).DialContext(ctx, "unix", sockPath)
					},
				},
			}
			req, err := http.NewRequest(http.MethodPost, "http://unix"+endpoint, nil)
			if err != nil {
				return err
			}
			resp, err := client.Do(req)
			if err != nil {
				return err
			}
			_ = resp.Body.Close()
			if resp.StatusCode >= 300 {
				return errors.New("control socket returned " + resp.Status)
			}
			return nil
		}
	}

	// Try loopback TCP meta file (Windows / fallback).
	raw, err := os.ReadFile(sockPath + ".meta")
	if err != nil {
		return nil
	}
	var meta controlMeta
	if err := json.Unmarshal(raw, &meta); err != nil || meta.Addr == "" {
		return nil
	}
	client := &http.Client{Timeout: 2 * time.Second}
	req, err := http.NewRequest(http.MethodPost, "http://"+meta.Addr+endpoint, nil)
	if err != nil {
		return err
	}
	if meta.Token != "" {
		req.Header.Set("Authorization", "Bearer "+meta.Token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode >= 300 {
		return errors.New("control endpoint returned " + resp.Status)
	}
	return nil
}
