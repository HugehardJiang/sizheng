package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

// ErrorEnvelope is the unified API error payload returned across all endpoints.
type ErrorEnvelope struct {
	OK            bool   `json:"ok"`
	Error         string `json:"error"`
	Message       string `json:"message"`
	RetryAfterSec int    `json:"retryAfterSec,omitempty"`
}

var (
	// ErrBodyTooLarge indicates the request body exceeded the configured limit.
	ErrBodyTooLarge = errors.New("request body too large")
	// ErrInvalidJSON indicates malformed JSON or trailing tokens.
	ErrInvalidJSON = errors.New("invalid json payload")
)

// WriteJSON encodes payload as UTF-8 JSON with the given HTTP status code.
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"ok":false,"error":"encode_error","message":"failed to encode response"}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

// WriteOK writes a 200 OK JSON response.
func WriteOK(w http.ResponseWriter, payload any) {
	WriteJSON(w, http.StatusOK, payload)
}

// WriteError writes the standard {ok:false, error, message} JSON envelope.
func WriteError(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, ErrorEnvelope{
		OK:      false,
		Error:   code,
		Message: message,
	})
}

// WriteErrorWithRetry writes the standard error envelope including retryAfterSec.
func WriteErrorWithRetry(w http.ResponseWriter, status int, code, message string, retryAfterSec int) {
	WriteJSON(w, status, ErrorEnvelope{
		OK:            false,
		Error:         code,
		Message:       message,
		RetryAfterSec: retryAfterSec,
	})
}

// DecodeJSON reads and decodes a single JSON value from r.Body with a hard byte limit.
// If maxBytes <= 0, defaults to 1 MiB.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any, maxBytes int64) error {
	if maxBytes <= 0 {
		maxBytes = 1 << 20
	}
	if r.Body == nil {
		return ErrInvalidJSON
	}
	reader := http.MaxBytesReader(w, r.Body, maxBytes)
	raw, err := io.ReadAll(reader)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return ErrBodyTooLarge
		}
		return ErrInvalidJSON
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(dst); err != nil {
		return ErrInvalidJSON
	}
	// Reject trailing tokens after the first JSON value.
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return ErrInvalidJSON
	}
	return nil
}

// WriteDecodeError translates DecodeJSON errors into appropriate 413/400 responses.
func WriteDecodeError(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrBodyTooLarge) {
		WriteError(w, http.StatusRequestEntityTooLarge, "body_too_large", "请求体超出大小限制")
		return
	}
	WriteError(w, http.StatusBadRequest, "invalid_json", "请求 JSON 格式无效")
}
