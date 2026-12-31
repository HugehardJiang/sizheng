package store

// SchemaVersion is the latest database schema migration version.
const SchemaVersion = 3

type migration struct {
	version int
	name    string
	sql     string
}

var migrations = []migration{
	{
		version: 1,
		name:    "initial_unified_schema",
		sql: `
CREATE TABLE IF NOT EXISTS users (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	username TEXT NOT NULL UNIQUE COLLATE NOCASE,
	display_name TEXT NOT NULL DEFAULT '',
	email TEXT UNIQUE COLLATE NOCASE,
	password_hash TEXT NOT NULL,
	role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
	banned INTEGER NOT NULL DEFAULT 0,
	trust_level INTEGER NOT NULL DEFAULT 0,
	sync_seq INTEGER NOT NULL DEFAULT 0,
	created_at_ms INTEGER NOT NULL,
	updated_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
	token_hash TEXT PRIMARY KEY,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	user_agent TEXT NOT NULL DEFAULT '',
	ip_prefix TEXT NOT NULL DEFAULT '',
	created_at_ms INTEGER NOT NULL DEFAULT 0,
	expires_at_ms INTEGER NOT NULL,
	last_seen_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at_ms);

CREATE TABLE IF NOT EXISTS user_question_records (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	course_id TEXT NOT NULL,
	question_id TEXT NOT NULL,
	attempts INTEGER NOT NULL DEFAULT 0,
	correct_count INTEGER NOT NULL DEFAULT 0,
	wrong_count INTEGER NOT NULL DEFAULT 0,
	consecutive_correct INTEGER NOT NULL DEFAULT 0,
	in_wrong_book INTEGER NOT NULL DEFAULT 0,
	bookmarked INTEGER NOT NULL DEFAULT 0,
	ebbinghaus_stage INTEGER NOT NULL DEFAULT 0,
	next_review_at_ms INTEGER,
	last_attempt_at_ms INTEGER NOT NULL DEFAULT 0,
	last_correct_at_ms INTEGER,
	last_wrong_at_ms INTEGER,
	bookmark_updated_at_ms INTEGER NOT NULL DEFAULT 0,
	last_result TEXT NOT NULL DEFAULT '' CHECK(last_result IN ('', 'correct', 'wrong')),
	last_duration_sec REAL NOT NULL DEFAULT 0,
	sync_seq INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (user_id, course_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_uqr_user_seq ON user_question_records(user_id, sync_seq);
CREATE INDEX IF NOT EXISTS idx_uqr_user_q ON user_question_records(user_id, question_id);

CREATE TABLE IF NOT EXISTS user_exam_records (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	exam_id TEXT NOT NULL,
	course_id TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	score REAL NOT NULL DEFAULT 0,
	created_at_ms INTEGER NOT NULL,
	sync_seq INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (user_id, exam_id)
);
CREATE INDEX IF NOT EXISTS idx_uer_user_seq ON user_exam_records(user_id, sync_seq);
CREATE INDEX IF NOT EXISTS idx_uer_user_course_created ON user_exam_records(user_id, course_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS user_custom_notes (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	course_id TEXT NOT NULL,
	section_id TEXT NOT NULL,
	note_json TEXT NOT NULL,
	deleted INTEGER NOT NULL DEFAULT 0,
	updated_at_ms INTEGER NOT NULL,
	sync_seq INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (user_id, course_id, section_id)
);
CREATE INDEX IF NOT EXISTS idx_ucn_user_seq ON user_custom_notes(user_id, sync_seq);

CREATE TABLE IF NOT EXISTS user_course_prefs (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	course_id TEXT NOT NULL,
	prefs_json TEXT NOT NULL DEFAULT '{}',
	updated_at_ms INTEGER NOT NULL,
	sync_seq INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (user_id, course_id)
);
CREATE INDEX IF NOT EXISTS idx_ucp_user_seq ON user_course_prefs(user_id, sync_seq);

CREATE TABLE IF NOT EXISTS question_comments (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	course_id TEXT NOT NULL,
	question_id TEXT NOT NULL,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	parent_id INTEGER REFERENCES question_comments(id) ON DELETE SET NULL,
	tag TEXT NOT NULL CHECK(tag IN ('mnemonic', 'confusion', 'distinction', 'source', 'trap')),
	content TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('approved', 'pending', 'rejected', 'deleted')),
	like_count INTEGER NOT NULL DEFAULT 0,
	created_at_ms INTEGER NOT NULL,
	updated_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_comments_q_hot ON question_comments(course_id, question_id, status, like_count DESC, created_at_ms ASC);
CREATE INDEX IF NOT EXISTS idx_comments_status_created ON question_comments(status, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_comments_user ON question_comments(user_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS comment_likes (
	comment_id INTEGER NOT NULL REFERENCES question_comments(id) ON DELETE CASCADE,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at_ms INTEGER NOT NULL,
	PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_comment_likes_user ON comment_likes(user_id);

CREATE TABLE IF NOT EXISTS question_reports (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	course_id TEXT NOT NULL,
	question_id TEXT NOT NULL,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	category TEXT NOT NULL CHECK(category IN ('wrong_answer', 'typo', 'bad_explanation', 'outdated', 'wrong_section')),
	suggested_answer TEXT NOT NULL DEFAULT '',
	detail TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved_patched', 'rejected', 'duplicate')),
	admin_reply TEXT NOT NULL DEFAULT '',
	created_at_ms INTEGER NOT NULL,
	resolved_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reports_status_q ON question_reports(status, course_id, question_id);
CREATE INDEX IF NOT EXISTS idx_reports_user ON question_reports(user_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS question_patches (
	patch_version INTEGER PRIMARY KEY AUTOINCREMENT,
	course_id TEXT NOT NULL,
	question_id TEXT NOT NULL UNIQUE,
	patch_json TEXT NOT NULL,
	approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
	source_report_id INTEGER REFERENCES question_reports(id) ON DELETE SET NULL,
	updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_patches_course ON question_patches(course_id, patch_version);

CREATE TABLE IF NOT EXISTS vault_passcodes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	code_hash TEXT NOT NULL UNIQUE,
	code_masked TEXT NOT NULL DEFAULT '',
	scope TEXT NOT NULL CHECK(scope IN ('all', 'mayuan', 'xigai', 'shigang', 'maogai', 'sixiu')),
	label TEXT NOT NULL DEFAULT '',
	enabled INTEGER NOT NULL DEFAULT 1,
	max_uses INTEGER NOT NULL DEFAULT 0,
	used_count INTEGER NOT NULL DEFAULT 0,
	expires_at_ms INTEGER,
	created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
	created_at_ms INTEGER NOT NULL,
	updated_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vault_passcodes_enabled ON vault_passcodes(enabled, scope);

CREATE TABLE IF NOT EXISTS vault_keys (
	course_id TEXT PRIMARY KEY,
	raw_key_b64 TEXT NOT NULL,
	vault_hash TEXT NOT NULL DEFAULT '',
	updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_vault_unlocks (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	course_id TEXT NOT NULL,
	passcode_id INTEGER REFERENCES vault_passcodes(id) ON DELETE SET NULL,
	unlocked_at_ms INTEGER NOT NULL,
	PRIMARY KEY (user_id, course_id)
);

CREATE TABLE IF NOT EXISTS telemetry_question_stats (
	course_id TEXT NOT NULL,
	question_id TEXT NOT NULL,
	q_type TEXT NOT NULL,
	n_raw INTEGER NOT NULL DEFAULT 0,
	n_eff REAL NOT NULL DEFAULT 0,
	correct_eff REAL NOT NULL DEFAULT 0,
	rt_sum_ms REAL NOT NULL DEFAULT 0,
	rt_count INTEGER NOT NULL DEFAULT 0,
	elo_b REAL NOT NULL DEFAULT 0,
	counters_json TEXT NOT NULL DEFAULT '{}',
	updated_at_ms INTEGER NOT NULL,
	PRIMARY KEY (course_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_tqs_course ON telemetry_question_stats(course_id);

CREATE TABLE IF NOT EXISTS telemetry_rejection_stats (
	course_id TEXT NOT NULL,
	reason TEXT NOT NULL,
	count INTEGER NOT NULL DEFAULT 0,
	updated_at_ms INTEGER NOT NULL,
	PRIMARY KEY (course_id, reason)
);

CREATE TABLE IF NOT EXISTS app_settings (
	` + "`key`" + ` TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_at_ms INTEGER NOT NULL
);
`,
	},
	{
		version: 2,
		name:    "user_course_snapshots_zstd",
		sql: `
CREATE TABLE IF NOT EXISTS user_course_snapshots (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	course_id TEXT NOT NULL,
	records_zstd BLOB NOT NULL,
	record_count INTEGER NOT NULL DEFAULT 0,
	sync_seq INTEGER NOT NULL DEFAULT 0,
	updated_at_ms INTEGER NOT NULL,
	PRIMARY KEY (user_id, course_id)
);
CREATE INDEX IF NOT EXISTS idx_ucs_user_seq ON user_course_snapshots(user_id, sync_seq);
`,
	},
	{
		version: 3,
		name:    "community_governance_and_errata_votes",
		sql: `
CREATE TABLE IF NOT EXISTS user_community_meta (
	user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	pledge_accepted_at_ms INTEGER NOT NULL DEFAULT 0,
	abuse_strikes INTEGER NOT NULL DEFAULT 0,
	cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
	vote_history TEXT NOT NULL DEFAULT '',
	updated_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS comment_reports (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	comment_id INTEGER NOT NULL REFERENCES question_comments(id) ON DELETE CASCADE,
	reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	reporter_ip_prefix TEXT NOT NULL DEFAULT '',
	reason TEXT NOT NULL CHECK(reason IN ('spam_ad', 'abuse_flame', 'political_risk', 'off_topic', 'misleading')),
	detail TEXT NOT NULL DEFAULT '',
	weight REAL NOT NULL DEFAULT 1.0,
	status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'dismissed', 'actioned')),
	created_at_ms INTEGER NOT NULL,
	UNIQUE(comment_id, reporter_id)
);
CREATE INDEX IF NOT EXISTS idx_comment_reports_comment_status ON comment_reports(comment_id, status);
CREATE INDEX IF NOT EXISTS idx_comment_reports_reporter ON comment_reports(reporter_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS errata_report_votes (
	report_id INTEGER NOT NULL REFERENCES question_reports(id) ON DELETE CASCADE,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	ip_prefix TEXT NOT NULL DEFAULT '',
	vote TEXT NOT NULL CHECK(vote IN ('agree', 'disagree')),
	weight REAL NOT NULL DEFAULT 1.0,
	created_at_ms INTEGER NOT NULL,
	updated_at_ms INTEGER NOT NULL,
	PRIMARY KEY (report_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_errata_votes_user ON errata_report_votes(user_id, updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_errata_votes_report_vote ON errata_report_votes(report_id, vote);
`,
	},
	{
		version: 4,
		name:    "leaderboard_optin_and_stats",
		sql: `
CREATE TABLE IF NOT EXISTS user_leaderboard_optin (
	user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	opted_in INTEGER NOT NULL DEFAULT 0,
	joined_at_ms INTEGER NOT NULL DEFAULT 0,
	updated_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ulo_opted ON user_leaderboard_optin(opted_in, updated_at_ms);

CREATE TABLE IF NOT EXISTS user_leaderboard_stats (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	course_id TEXT NOT NULL,
	attempted_questions INTEGER NOT NULL DEFAULT 0,
	total_attempts INTEGER NOT NULL DEFAULT 0,
	correct_count INTEGER NOT NULL DEFAULT 0,
	wrong_count INTEGER NOT NULL DEFAULT 0,
	mastered_count INTEGER NOT NULL DEFAULT 0,
	mock_exam_count INTEGER NOT NULL DEFAULT 0,
	best_exam_score REAL NOT NULL DEFAULT 0,
	last_study_at_ms INTEGER NOT NULL DEFAULT 0,
	updated_at_ms INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (user_id, course_id)
);
CREATE INDEX IF NOT EXISTS idx_uls_course_attempted ON user_leaderboard_stats(course_id, attempted_questions DESC, mastered_count DESC);
CREATE INDEX IF NOT EXISTS idx_uls_course_mastered ON user_leaderboard_stats(course_id, mastered_count DESC, attempted_questions DESC);
`,
	},
}
