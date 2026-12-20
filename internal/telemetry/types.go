package telemetry

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"time"
)

// RTBucketUpperMs matches telemetry_engine.py RT_BUCKET_UPPER_MS exactly.
var RTBucketUpperMs = [12]int{
	1500, 2500, 4000, 6000, 9000, 13000, 18000, 25000, 35000, 50000, 75000, 180000,
}

var allowedSources = map[string]struct{}{
	"practice":    {},
	"exam":        {},
	"multi_drill": {},
	"judge_drill": {},
}

var allowedVotes = map[string]struct{}{
	"gem":   {},
	"trash": {},
	"none":  {},
}

type betaPrior struct {
	p float64
	m float64
}

var betaPriors = map[string]betaPrior{
	"single":   {p: 0.72, m: 4.0},
	"multiple": {p: 0.52, m: 4.0},
	"judge":    {p: 0.76, m: 4.0},
}

// Config tunes telemetry thresholds, rate limits, and background worker intervals.
type Config struct {
	Salt               string
	MinSamples         int
	ValueMinAnswers    int
	ValueMinVotes      int
	RateLimitPerMin    int
	VoteRateLimitPerMin int
	SnapshotInterval   time.Duration
	FlushInterval      time.Duration
	MaxSessionsPerShard int
}

// DefaultConfig returns production defaults aligned with telemetry_engine.py and the Go architecture.
func DefaultConfig() Config {
	return Config{
		Salt:                "sizheng-telemetry-default-salt",
		MinSamples:          5,
		ValueMinAnswers:     10,
		ValueMinVotes:       5,
		RateLimitPerMin:     60,
		VoteRateLimitPerMin: 30,
		SnapshotInterval:    3 * time.Second,
		FlushInterval:       500 * time.Millisecond,
		MaxSessionsPerShard: 4096, // 64 * 4096 = 262,144 concurrent client sessions in RAM
	}
}

func (c Config) withDefaults() Config {
	d := DefaultConfig()
	if c.Salt == "" {
		c.Salt = d.Salt
	}
	if c.MinSamples <= 0 {
		c.MinSamples = d.MinSamples
	}
	if c.ValueMinAnswers <= 0 {
		c.ValueMinAnswers = d.ValueMinAnswers
	}
	if c.ValueMinVotes <= 0 {
		c.ValueMinVotes = d.ValueMinVotes
	}
	if c.RateLimitPerMin <= 0 {
		c.RateLimitPerMin = d.RateLimitPerMin
	}
	if c.VoteRateLimitPerMin <= 0 {
		c.VoteRateLimitPerMin = d.VoteRateLimitPerMin
	}
	if c.SnapshotInterval <= 0 {
		c.SnapshotInterval = d.SnapshotInterval
	}
	if c.FlushInterval <= 0 {
		c.FlushInterval = d.FlushInterval
	}
	if c.MaxSessionsPerShard <= 0 {
		c.MaxSessionsPerShard = d.MaxSessionsPerShard
	}
	return c
}

// QuestionMeta is the immutable ground-truth metadata for a question.
type QuestionMeta struct {
	CourseID           string
	ID                 string
	QType              string
	OptionKeys         []string
	OptionSet          map[string]struct{}
	AnswerSet          map[string]struct{}
	TextLen            int
	RTFloorMs          int
	ExpectedNormalRTMs float64
}

// NewQuestionMeta constructs a QuestionMeta with exact RT floor & normal RT formulas
// matching telemetry_engine.py.
func NewQuestionMeta(courseID, id, qType string, optionKeys, answerKeys []string, textLen int) *QuestionMeta {
	if textLen <= 0 {
		textLen = 60
	}
	var floor int
	if qType == "multiple" {
		floor = max(1800, min(4500, 650+textLen*42))
	} else {
		floor = max(1100, min(3200, 450+textLen*38))
	}
	expectedNormal := math.Max(5500.0, float64(floor)*2.8)

	optSet := make(map[string]struct{}, len(optionKeys))
	for _, k := range optionKeys {
		optSet[k] = struct{}{}
	}
	ansSet := make(map[string]struct{}, len(answerKeys))
	for _, k := range answerKeys {
		ansSet[k] = struct{}{}
	}
	return &QuestionMeta{
		CourseID:           courseID,
		ID:                 id,
		QType:              qType,
		OptionKeys:         append([]string(nil), optionKeys...),
		OptionSet:          optSet,
		AnswerSet:          ansSet,
		TextLen:            textLen,
		RTFloorMs:          floor,
		ExpectedNormalRTMs: expectedNormal,
	}
}

// CatalogFile matches data/built/telemetry_catalog.json emitted by sizheng-pack.
type CatalogFile struct {
	GeneratedAt string                          `json:"generatedAt"`
	Courses     map[string]CourseCatalogPayload `json:"courses"`
}

// CourseCatalogPayload holds raw question entries for a course.
type CourseCatalogPayload struct {
	Questions map[string]CatalogQuestionEntry `json:"questions"`
}

// CatalogQuestionEntry is one question entry in telemetry_catalog.json.
type CatalogQuestionEntry struct {
	Type    string   `json:"type"`
	Options []string `json:"options"`
	Answer  []string `json:"answer"`
	TextLen int      `json:"textLen,omitempty"`
}

// LoadCatalogFile parses telemetry_catalog.json into course -> questionID -> *QuestionMeta.
func LoadCatalogFile(path string) (map[string]map[string]*QuestionMeta, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("telemetry: read catalog %s: %w", path, err)
	}
	var cf CatalogFile
	if err := json.Unmarshal(raw, &cf); err != nil {
		return nil, fmt.Errorf("telemetry: parse catalog %s: %w", path, err)
	}
	out := make(map[string]map[string]*QuestionMeta, len(cf.Courses))
	for courseID, cc := range cf.Courses {
		qmap := make(map[string]*QuestionMeta, len(cc.Questions))
		for qid, entry := range cc.Questions {
			qmap[qid] = NewQuestionMeta(courseID, qid, entry.Type, entry.Options, entry.Answer, entry.TextLen)
		}
		out[courseID] = qmap
	}
	return out, nil
}

// QuestionState holds mutable psychometric counters for a single question.
type QuestionState struct {
	CourseID     string
	QuestionID   string
	QType        string
	NRaw         int
	NEff         float64
	CorrectEff   float64
	RTSumMs      float64
	RTCount      int
	EloB         float64
	OptCounts    map[string]float64
	WrongCounts  map[string]float64
	MissedCounts map[string]float64
	RTBuckets    [12]int
	ThetaCSum    float64
	ThetaCN      float64
	ThetaWSum    float64
	ThetaWN      float64
	GemRaw       int
	TrashRaw     int
	GemEff       float64
	TrashEff     float64
	dirty        bool
}

// NewQuestionState initializes zeroed psychometric counters for meta.
func NewQuestionState(meta *QuestionMeta) *QuestionState {
	opt := make(map[string]float64, len(meta.OptionKeys))
	wrong := make(map[string]float64, len(meta.OptionKeys))
	missed := make(map[string]float64, len(meta.OptionKeys))
	for _, k := range meta.OptionKeys {
		opt[k] = 0
		wrong[k] = 0
		missed[k] = 0
	}
	return &QuestionState{
		CourseID:     meta.CourseID,
		QuestionID:   meta.ID,
		QType:        meta.QType,
		OptCounts:    opt,
		WrongCounts:  wrong,
		MissedCounts: missed,
	}
}

func (qs *QuestionState) clone() *QuestionState {
	cp := *qs
	cp.OptCounts = make(map[string]float64, len(qs.OptCounts))
	for k, v := range qs.OptCounts {
		cp.OptCounts[k] = v
	}
	cp.WrongCounts = make(map[string]float64, len(qs.WrongCounts))
	for k, v := range qs.WrongCounts {
		cp.WrongCounts[k] = v
	}
	cp.MissedCounts = make(map[string]float64, len(qs.MissedCounts))
	for k, v := range qs.MissedCounts {
		cp.MissedCounts[k] = v
	}
	return &cp
}

type countersBlob struct {
	OptCounts    map[string]float64 `json:"opt_counts"`
	WrongCounts  map[string]float64 `json:"wrong_counts"`
	MissedCounts map[string]float64 `json:"missed_counts"`
	RTBuckets    [12]int            `json:"rt_buckets"`
	ThetaCSum    float64            `json:"theta_c_sum"`
	ThetaCN      float64            `json:"theta_c_n"`
	ThetaWSum    float64            `json:"theta_w_sum"`
	ThetaWN      float64            `json:"theta_w_n"`
	GemRaw       int                `json:"gem_raw"`
	TrashRaw     int                `json:"trash_raw"`
	GemEff       float64            `json:"gem_eff"`
	TrashEff     float64            `json:"trash_eff"`
}

// WindowEntry tracks one recent answer in a client session's rolling window (len <= 20).
type WindowEntry struct {
	SingleKey string
	IsCorrect int
	RTRatio   float64
	NonRapid  int
}

type voteRecord struct {
	Vote   string
	Weight float64
}

// SessionState tracks per-(course, client) psychometric session history.
type SessionState struct {
	Theta          float64
	Window         []WindowEntry
	VoteHist       []byte // 'g' or 't'
	Seen           map[string]struct{}
	AnswerOutcomes map[string]bool
	Votes          map[string]voteRecord
	LastSeenMs     int64
}

func newSessionState(nowMs int64) *SessionState {
	return &SessionState{
		Seen:           make(map[string]struct{}),
		AnswerOutcomes: make(map[string]bool),
		Votes:          make(map[string]voteRecord),
		LastSeenMs:     nowMs,
	}
}

// AnswerEvent is an inbound answer telemetry event from a client.
// AttemptNumber defaults to 1 when omitted (nil) to match telemetry_engine.py wire compatibility.
type AnswerEvent struct {
	QuestionID    string   `json:"questionId"`
	Selected      []string `json:"selected"`
	DurationMs    float64  `json:"durationMs"`
	AttemptNumber *int     `json:"attemptNumber,omitempty"`
	Source        string   `json:"source"`
	TabHidden     bool     `json:"tabHidden"`
}

// VoteEvent is an inbound quality vote event from a client.
type VoteEvent struct {
	QuestionID string   `json:"questionId"`
	Vote       string   `json:"vote"`
	DurationMs *float64 `json:"durationMs,omitempty"`
}

// TopTrap mirrors frontend TelemetryTrap.
type TopTrap struct {
	Key  string `json:"key"`
	Kind string `json:"kind"` // "wrong" | "missed"
	Pct  int    `json:"pct"`
}

// QuestionStat mirrors frontend QuestionTelemetryStat.
type QuestionStat struct {
	N           int            `json:"n"`
	Accuracy    int            `json:"accuracy"`
	AvgSec      float64        `json:"avgSec"`
	OptionDist  map[string]int `json:"optionDist"`
	TopTrap     *TopTrap       `json:"topTrap,omitempty"`
	ValueScore  *int           `json:"valueScore,omitempty"`
	ValueTier   string         `json:"valueTier,omitempty"`
	ValueReason string         `json:"valueReason,omitempty"`
	GemCount    *int           `json:"gemCount,omitempty"`
	TrashCount  *int           `json:"trashCount,omitempty"`
}

// ValueModelMeta mirrors frontend TelemetryValueModelMeta.
type ValueModelMeta struct {
	MinAnswers        int `json:"minAnswers"`
	MinVotes          int `json:"minVotes"`
	ReadyQuestions    int `json:"readyQuestions"`
	GemQuestions      int `json:"gemQuestions"`
	LowValueQuestions int `json:"lowValueQuestions"`
}

// StatsPayload mirrors frontend TelemetryStatsPayload.
type StatsPayload struct {
	Enabled     bool                     `json:"enabled"`
	GeneratedAt int64                    `json:"generatedAt"`
	MinSamples  int                      `json:"minSamples"`
	ValueModel  ValueModelMeta           `json:"valueModel"`
	Questions   map[string]*QuestionStat `json:"questions"`
}
