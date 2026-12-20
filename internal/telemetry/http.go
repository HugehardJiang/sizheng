package telemetry

import (
	"net/http"
	"strings"

	"sizheng/internal/httpx"
)

type eventsRequest struct {
	ClientID string        `json:"clientId"`
	Events   []AnswerEvent `json:"events"`
}

type votesRequest struct {
	ClientID string      `json:"clientId"`
	Votes    []VoteEvent `json:"votes"`
}

// RegisterRoutes mounts the per-course telemetry endpoints onto a Go 1.22+ ServeMux.
func (e *Engine) RegisterRoutes(mux *http.ServeMux, ipExtractor *httpx.IPExtractor) {
	if ipExtractor == nil {
		ipExtractor = httpx.DefaultIPExtractor()
	}
	mux.HandleFunc("GET /api/v1/courses/{course}/telemetry/stats", func(w http.ResponseWriter, r *http.Request) {
		e.ServeStats(w, r, r.PathValue("course"))
	})
	mux.HandleFunc("POST /api/v1/courses/{course}/telemetry/events", func(w http.ResponseWriter, r *http.Request) {
		e.HandleEvents(w, r, r.PathValue("course"), ipExtractor.ClientIP(r))
	})
	mux.HandleFunc("POST /api/v1/courses/{course}/telemetry/votes", func(w http.ResponseWriter, r *http.Request) {
		e.HandleVotes(w, r, r.PathValue("course"), ipExtractor.ClientIP(r))
	})
}

// ServeStats serves the lock-free pre-compressed Brotli/Gzip + ETag 304 stats snapshot for courseID.
func (e *Engine) ServeStats(w http.ResponseWriter, r *http.Request, courseID string) {
	blob, ok := e.GetSnapshot(courseID)
	if !ok || blob == nil {
		httpx.WriteError(w, http.StatusNotFound, "course_not_found", "未找到该科目的统计数据")
		return
	}
	blob.ServeHTTP(w, r)
}

// HandleEvents ingests a batch of client answer telemetry events.
func (e *Engine) HandleEvents(w http.ResponseWriter, r *http.Request, courseID, clientIP string) {
	if !e.HasCourse(courseID) {
		httpx.WriteError(w, http.StatusNotFound, "course_not_found", "未知科目")
		return
	}
	var req eventsRequest
	if err := httpx.DecodeJSON(w, r, &req, 64<<10); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	req.ClientID = strings.TrimSpace(req.ClientID)
	if req.ClientID == "" || len(req.ClientID) > 128 || len(req.Events) == 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_payload", "缺少 clientId 或答题事件")
		return
	}
	accepted := e.IngestEvents(courseID, req.ClientID, clientIP, req.Events)
	httpx.WriteJSON(w, http.StatusAccepted, map[string]any{
		"ok":       true,
		"accepted": accepted,
	})
}

// HandleVotes ingests a batch of client question quality votes (gem/trash/none).
func (e *Engine) HandleVotes(w http.ResponseWriter, r *http.Request, courseID, clientIP string) {
	if !e.HasCourse(courseID) {
		httpx.WriteError(w, http.StatusNotFound, "course_not_found", "未知科目")
		return
	}
	var req votesRequest
	if err := httpx.DecodeJSON(w, r, &req, 32<<10); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	req.ClientID = strings.TrimSpace(req.ClientID)
	if req.ClientID == "" || len(req.ClientID) > 128 || len(req.Votes) == 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_payload", "缺少 clientId 或投票记录")
		return
	}
	accepted := e.IngestVotes(courseID, req.ClientID, clientIP, req.Votes)
	httpx.WriteJSON(w, http.StatusAccepted, map[string]any{
		"ok":       true,
		"accepted": accepted,
	})
}
