package admin

import (
	"context"
	"math"
	"net/http"
	"sort"
	"time"
)

const statsCacheTTL = 20 * time.Second

// cstZone fixes daily buckets to UTC+8 so server OS timezone doesn't skew Chinese exam-prep stats.
var cstZone = time.FixedZone("CST", 8*3600)

// DashboardStatsDTO aggregates site growth, engagement, study volume, vault, and governance metrics.
type DashboardStatsDTO struct {
	GeneratedAt int64             `json:"generatedAt"`
	Runtime     RuntimeStatsDTO   `json:"runtime"`
	Users       UserStatsDTO      `json:"users"`
	Activity    ActivityStatsDTO  `json:"activity"`
	Study       StudyStatsDTO     `json:"study"`
	Vault       VaultStatsDTO     `json:"vault"`
	Governance  GovStatsDTO       `json:"governance"`
	Courses     []CourseStatDTO   `json:"courses"`
	DailyTrend  []DailyTrendPoint `json:"dailyTrend"`
}

type RuntimeStatsDTO struct {
	Version   string `json:"version"`
	DBEngine  string `json:"dbEngine"`
	CacheMode string `json:"cacheMode"`
	UptimeSec int64  `json:"uptimeSec"`
}

type UserStatsDTO struct {
	Total   int `json:"total"`
	New24h  int `json:"new24h"`
	New7d   int `json:"new7d"`
	Banned  int `json:"banned"`
	Pledged int `json:"pledged"`
}

type ActivityStatsDTO struct {
	DAU            int     `json:"dau"`
	WAU            int     `json:"wau"`
	MAU            int     `json:"mau"`
	ActiveSessions int     `json:"activeSessions"`
	StickinessPct  float64 `json:"stickinessPct"`
}

type StudyStatsDTO struct {
	SyncSnapshots        int   `json:"syncSnapshots"`
	CloudQuestionRecords int   `json:"cloudQuestionRecords"`
	MockExams            int   `json:"mockExams"`
	CustomNotes          int   `json:"customNotes"`
	TelemetryAnswers     int64 `json:"telemetryAnswers"`
	TelemetryQuestions   int   `json:"telemetryQuestions"`
}

type VaultStatsDTO struct {
	TotalUnlocks     int `json:"totalUnlocks"`
	ActivePasscodes  int `json:"activePasscodes"`
	TotalRedemptions int `json:"totalRedemptions"`
}

type GovStatsDTO struct {
	CommentsApproved   int   `json:"commentsApproved"`
	CommentsPending    int   `json:"commentsPending"`
	CommentsRejected   int   `json:"commentsRejected"`
	OpenCommentReports int   `json:"openCommentReports"`
	ErrataOpen         int   `json:"errataOpen"`
	ErrataPatched      int   `json:"errataPatched"`
	ErrataVotesTotal   int   `json:"errataVotesTotal"`
	UsersWithStrikes   int   `json:"usersWithStrikes"`
	TelemetryRejected  int64 `json:"telemetryRejected"`
}

type CourseStatDTO struct {
	CourseID             string `json:"courseId"`
	SyncedUsers          int    `json:"syncedUsers"`
	CloudQuestionRecords int    `json:"cloudQuestionRecords"`
	MockExams            int    `json:"mockExams"`
	TelemetryAnswers     int64  `json:"telemetryAnswers"`
	ApprovedComments     int    `json:"approvedComments"`
	OpenErrata           int    `json:"openErrata"`
	ActivePatches        int    `json:"activePatches"`
	VaultUnlocks         int    `json:"vaultUnlocks"`
}

type DailyTrendPoint struct {
	Date            string `json:"date"`
	NewUsers        int    `json:"newUsers"`
	ActiveSyncUsers int    `json:"activeSyncUsers"`
	MockExams       int    `json:"mockExams"`
	Comments        int    `json:"comments"`
}

// ComputeStats calculates site analytics using 100% SQLite & MySQL 5.7/8.0 portable SQL.
// Results are cached in-memory for 20s unless forceRefresh is true.
func (h *Handler) ComputeStats(ctx context.Context, forceRefresh bool) (*DashboardStatsDTO, error) {
	if !forceRefresh {
		h.statsMu.Lock()
		if h.statsCache != nil && time.Since(h.statsCacheAt) < statsCacheTTL {
			cp := *h.statsCache
			h.statsMu.Unlock()
			return &cp, nil
		}
		h.statsMu.Unlock()
	}

	now := time.Now()
	nowMs := now.UnixMilli()
	ms24h := nowMs - int64(24*time.Hour/time.Millisecond)
	ms7d := nowMs - int64(7*24*time.Hour/time.Millisecond)
	ms30d := nowMs - int64(30*24*time.Hour/time.Millisecond)

	dbEngine := "sqlite"
	if h.store.IsMySQL() {
		dbEngine = "mysql"
	}
	cacheMode := "memory"
	if h.distCache != nil && h.distCache.Enabled() {
		cacheMode = "redis"
	}
	var uptimeSec int64
	if !h.startedAt.IsZero() {
		uptimeSec = int64(now.Sub(h.startedAt).Seconds())
		if uptimeSec < 0 {
			uptimeSec = 0
		}
	}

	stats := &DashboardStatsDTO{
		GeneratedAt: nowMs,
		Runtime: RuntimeStatsDTO{
			Version:   h.version,
			DBEngine:  dbEngine,
			CacheMode: cacheMode,
			UptimeSec: uptimeSec,
		},
	}

	db := h.store.ReadDB

	// Users
	_ = db.QueryRowContext(ctx, `
		SELECT COUNT(*),
		       COALESCE(SUM(CASE WHEN created_at_ms >= ? THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN created_at_ms >= ? THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN banned != 0 THEN 1 ELSE 0 END), 0)
		FROM users
	`, ms24h, ms7d).Scan(&stats.Users.Total, &stats.Users.New24h, &stats.Users.New7d, &stats.Users.Banned)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_community_meta WHERE pledge_accepted_at_ms > 0`).Scan(&stats.Users.Pledged)

	// Activity (from sessions last_seen_at_ms & expiry)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE expires_at_ms > ?`, nowMs).Scan(&stats.Activity.ActiveSessions)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(DISTINCT user_id) FROM sessions WHERE last_seen_at_ms >= ?`, ms24h).Scan(&stats.Activity.DAU)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(DISTINCT user_id) FROM sessions WHERE last_seen_at_ms >= ?`, ms7d).Scan(&stats.Activity.WAU)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(DISTINCT user_id) FROM sessions WHERE last_seen_at_ms >= ?`, ms30d).Scan(&stats.Activity.MAU)
	if stats.Activity.MAU > 0 {
		stats.Activity.StickinessPct = math.Round((float64(stats.Activity.DAU)/float64(stats.Activity.MAU))*1000) / 10
	}

	// Study volume
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(record_count), 0) FROM user_course_snapshots`).Scan(&stats.Study.SyncSnapshots, &stats.Study.CloudQuestionRecords)
	var legacyRecs int
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_question_records`).Scan(&legacyRecs)
	if stats.Study.CloudQuestionRecords == 0 && legacyRecs > 0 {
		stats.Study.CloudQuestionRecords = legacyRecs
	}
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_exam_records`).Scan(&stats.Study.MockExams)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_custom_notes WHERE deleted = 0`).Scan(&stats.Study.CustomNotes)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(n_raw), 0) FROM telemetry_question_stats`).Scan(&stats.Study.TelemetryQuestions, &stats.Study.TelemetryAnswers)

	// Vault
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_vault_unlocks`).Scan(&stats.Vault.TotalUnlocks)
	_ = db.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN enabled != 0 THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(used_count), 0)
		FROM vault_passcodes
	`).Scan(&stats.Vault.ActivePasscodes, &stats.Vault.TotalRedemptions)

	// Governance & Anti-Abuse
	_ = db.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0)
		FROM question_comments
	`).Scan(&stats.Governance.CommentsApproved, &stats.Governance.CommentsPending, &stats.Governance.CommentsRejected)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(DISTINCT comment_id) FROM comment_reports WHERE status = 'open'`).Scan(&stats.Governance.OpenCommentReports)
	_ = db.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'resolved_patched' THEN 1 ELSE 0 END), 0)
		FROM question_reports
	`).Scan(&stats.Governance.ErrataOpen, &stats.Governance.ErrataPatched)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM errata_report_votes`).Scan(&stats.Governance.ErrataVotesTotal)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_community_meta WHERE abuse_strikes > 0`).Scan(&stats.Governance.UsersWithStrikes)
	_ = db.QueryRowContext(ctx, `SELECT COALESCE(SUM(count), 0) FROM telemetry_rejection_stats`).Scan(&stats.Governance.TelemetryRejected)

	// Per-course breakdown
	courseMap := map[string]*CourseStatDTO{
		"mayuan": {CourseID: "mayuan"},
		"xigai":  {CourseID: "xigai"},
	}
	ensureCourse := func(cid string) *CourseStatDTO {
		if cid == "" {
			return nil
		}
		cs, ok := courseMap[cid]
		if !ok {
			cs = &CourseStatDTO{CourseID: cid}
			courseMap[cid] = cs
		}
		return cs
	}

	if rows, err := db.QueryContext(ctx, `SELECT course_id, COUNT(*), COALESCE(SUM(record_count), 0) FROM user_course_snapshots GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var u, r int
			if rows.Scan(&cid, &u, &r) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.SyncedUsers = u
					cs.CloudQuestionRecords = r
				}
			}
		}
		_ = rows.Close()
	}
	if rows, err := db.QueryContext(ctx, `SELECT course_id, COUNT(*) FROM user_exam_records GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var c int
			if rows.Scan(&cid, &c) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.MockExams = c
				}
			}
		}
		_ = rows.Close()
	}
	if rows, err := db.QueryContext(ctx, `SELECT course_id, COALESCE(SUM(n_raw), 0) FROM telemetry_question_stats GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var c int64
			if rows.Scan(&cid, &c) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.TelemetryAnswers = c
				}
			}
		}
		_ = rows.Close()
	}
	if rows, err := db.QueryContext(ctx, `SELECT course_id, COUNT(*) FROM question_comments WHERE status = 'approved' GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var c int
			if rows.Scan(&cid, &c) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.ApprovedComments = c
				}
			}
		}
		_ = rows.Close()
	}
	if rows, err := db.QueryContext(ctx, `SELECT course_id, COUNT(*) FROM question_reports WHERE status = 'open' GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var c int
			if rows.Scan(&cid, &c) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.OpenErrata = c
				}
			}
		}
		_ = rows.Close()
	}
	if rows, err := db.QueryContext(ctx, `SELECT course_id, COUNT(*) FROM question_patches GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var c int
			if rows.Scan(&cid, &c) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.ActivePatches = c
				}
			}
		}
		_ = rows.Close()
	}
	if rows, err := db.QueryContext(ctx, `SELECT course_id, COUNT(*) FROM user_vault_unlocks GROUP BY course_id`); err == nil {
		for rows.Next() {
			var cid string
			var c int
			if rows.Scan(&cid, &c) == nil {
				if cs := ensureCourse(cid); cs != nil {
					cs.VaultUnlocks = c
				}
			}
		}
		_ = rows.Close()
	}

	stats.Courses = make([]CourseStatDTO, 0, len(courseMap))
	for _, cs := range courseMap {
		stats.Courses = append(stats.Courses, *cs)
	}
	sort.Slice(stats.Courses, func(i, j int) bool {
		order := map[string]int{"mayuan": 0, "xigai": 1}
		oi, okI := order[stats.Courses[i].CourseID]
		oj, okJ := order[stats.Courses[j].CourseID]
		if okI && okJ {
			return oi < oj
		}
		if okI != okJ {
			return okI
		}
		return stats.Courses[i].CourseID < stats.Courses[j].CourseID
	})

	// 14-day trend (portable Go-side bucketing in UTC+8)
	nowCST := now.In(cstZone)
	todayStart := time.Date(nowCST.Year(), nowCST.Month(), nowCST.Day(), 0, 0, 0, 0, cstZone)
	start14d := todayStart.AddDate(0, 0, -13)
	sinceMs := start14d.UnixMilli()

	trend := make([]DailyTrendPoint, 14)
	idxByDate := make(map[string]int, 14)
	for i := 0; i < 14; i++ {
		d := start14d.AddDate(0, 0, i).Format("2006-01-02")
		trend[i] = DailyTrendPoint{Date: d}
		idxByDate[d] = i
	}
	dateOf := func(ms int64) (int, bool) {
		d := time.UnixMilli(ms).In(cstZone).Format("2006-01-02")
		idx, ok := idxByDate[d]
		return idx, ok
	}

	if rows, err := db.QueryContext(ctx, `SELECT created_at_ms FROM users WHERE created_at_ms >= ?`, sinceMs); err == nil {
		for rows.Next() {
			var ms int64
			if rows.Scan(&ms) == nil {
				if idx, ok := dateOf(ms); ok {
					trend[idx].NewUsers++
				}
			}
		}
		_ = rows.Close()
	}

	syncSeen := make([]map[int64]struct{}, 14)
	for i := range syncSeen {
		syncSeen[i] = make(map[int64]struct{})
	}
	if rows, err := db.QueryContext(ctx, `SELECT user_id, updated_at_ms FROM user_course_snapshots WHERE updated_at_ms >= ?`, sinceMs); err == nil {
		for rows.Next() {
			var uid, ms int64
			if rows.Scan(&uid, &ms) == nil {
				if idx, ok := dateOf(ms); ok {
					syncSeen[idx][uid] = struct{}{}
				}
			}
		}
		_ = rows.Close()
	}
	for i := range trend {
		trend[i].ActiveSyncUsers = len(syncSeen[i])
	}

	if rows, err := db.QueryContext(ctx, `SELECT created_at_ms FROM user_exam_records WHERE created_at_ms >= ?`, sinceMs); err == nil {
		for rows.Next() {
			var ms int64
			if rows.Scan(&ms) == nil {
				if idx, ok := dateOf(ms); ok {
					trend[idx].MockExams++
				}
			}
		}
		_ = rows.Close()
	}

	if rows, err := db.QueryContext(ctx, `SELECT created_at_ms FROM question_comments WHERE status != 'deleted' AND created_at_ms >= ?`, sinceMs); err == nil {
		for rows.Next() {
			var ms int64
			if rows.Scan(&ms) == nil {
				if idx, ok := dateOf(ms); ok {
					trend[idx].Comments++
				}
			}
		}
		_ = rows.Close()
	}

	stats.DailyTrend = trend

	h.statsMu.Lock()
	cp := *stats
	h.statsCache = &cp
	h.statsCacheAt = time.Now()
	h.statsMu.Unlock()
	return stats, nil
}

func (h *Handler) handleStats(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	force := r.URL.Query().Get("refresh") == "1"
	stats, err := h.ComputeStats(r.Context(), force)
	if err != nil {
		writeStatsError(w)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	writeStatsOK(w, stats)
}
