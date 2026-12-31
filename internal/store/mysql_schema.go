package store

type mysqlMigration struct {
	version    int
	name       string
	statements []string
}

// mysqlMigrations uses strict MySQL 5.7 & 8.0 compatible InnoDB + utf8mb4_unicode_ci DDL.
// Note:
// - Never uses utf8mb4_0900_ai_ci (MySQL 8.0-only).
// - Never puts DEFAULT on TEXT/MEDIUMTEXT/MEDIUMBLOB (rejected by MySQL 5.7).
// - Keeps indexed VARCHAR columns <= 191 chars (safe under MySQL 5.7 767-byte key limit).
// - Executes one DDL statement per call (compatible with multiStatements=false).
var mysqlMigrations = []mysqlMigration{
	{
		version: 1,
		name:    "initial_unified_schema_mysql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS users (
				id BIGINT NOT NULL AUTO_INCREMENT,
				username VARCHAR(64) NOT NULL,
				display_name VARCHAR(128) NOT NULL DEFAULT '',
				email VARCHAR(191) NULL,
				password_hash VARCHAR(255) NOT NULL,
				role VARCHAR(16) NOT NULL DEFAULT 'user',
				banned TINYINT(1) NOT NULL DEFAULT 0,
				trust_level INT NOT NULL DEFAULT 0,
				sync_seq BIGINT NOT NULL DEFAULT 0,
				created_at_ms BIGINT NOT NULL,
				updated_at_ms BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (id),
				UNIQUE KEY uk_users_username (username),
				UNIQUE KEY uk_users_email (email)
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS sessions (
				token_hash VARCHAR(64) NOT NULL,
				user_id BIGINT NOT NULL,
				user_agent VARCHAR(512) NOT NULL DEFAULT '',
				ip_prefix VARCHAR(64) NOT NULL DEFAULT '',
				created_at_ms BIGINT NOT NULL DEFAULT 0,
				expires_at_ms BIGINT NOT NULL,
				last_seen_at_ms BIGINT NOT NULL,
				PRIMARY KEY (token_hash),
				INDEX idx_sessions_user_id (user_id),
				INDEX idx_sessions_expires (expires_at_ms),
				CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS user_question_records (
				user_id BIGINT NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				question_id VARCHAR(128) NOT NULL,
				attempts INT NOT NULL DEFAULT 0,
				correct_count INT NOT NULL DEFAULT 0,
				wrong_count INT NOT NULL DEFAULT 0,
				consecutive_correct INT NOT NULL DEFAULT 0,
				in_wrong_book TINYINT(1) NOT NULL DEFAULT 0,
				bookmarked TINYINT(1) NOT NULL DEFAULT 0,
				ebbinghaus_stage INT NOT NULL DEFAULT 0,
				next_review_at_ms BIGINT NULL,
				last_attempt_at_ms BIGINT NOT NULL DEFAULT 0,
				last_correct_at_ms BIGINT NULL,
				last_wrong_at_ms BIGINT NULL,
				bookmark_updated_at_ms BIGINT NOT NULL DEFAULT 0,
				last_result VARCHAR(16) NOT NULL DEFAULT '',
				last_duration_sec DOUBLE NOT NULL DEFAULT 0,
				sync_seq BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id, course_id, question_id),
				INDEX idx_uqr_user_seq (user_id, sync_seq),
				INDEX idx_uqr_user_q (user_id, question_id),
				CONSTRAINT fk_uqr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS user_exam_records (
				user_id BIGINT NOT NULL,
				exam_id VARCHAR(128) NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				payload_json MEDIUMTEXT NOT NULL,
				score DOUBLE NOT NULL DEFAULT 0,
				created_at_ms BIGINT NOT NULL,
				sync_seq BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id, exam_id),
				INDEX idx_uer_user_seq (user_id, sync_seq),
				INDEX idx_uer_user_course_created (user_id, course_id, created_at_ms),
				CONSTRAINT fk_uer_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS user_custom_notes (
				user_id BIGINT NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				section_id VARCHAR(128) NOT NULL,
				note_json MEDIUMTEXT NOT NULL,
				deleted TINYINT(1) NOT NULL DEFAULT 0,
				updated_at_ms BIGINT NOT NULL,
				sync_seq BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id, course_id, section_id),
				INDEX idx_ucn_user_seq (user_id, sync_seq),
				CONSTRAINT fk_ucn_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS user_course_prefs (
				user_id BIGINT NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				prefs_json TEXT NOT NULL,
				updated_at_ms BIGINT NOT NULL,
				sync_seq BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id, course_id),
				INDEX idx_ucp_user_seq (user_id, sync_seq),
				CONSTRAINT fk_ucp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS question_comments (
				id BIGINT NOT NULL AUTO_INCREMENT,
				course_id VARCHAR(32) NOT NULL,
				question_id VARCHAR(128) NOT NULL,
				user_id BIGINT NOT NULL,
				parent_id BIGINT NULL,
				tag VARCHAR(32) NOT NULL,
				content TEXT NOT NULL,
				status VARCHAR(16) NOT NULL DEFAULT 'pending',
				like_count INT NOT NULL DEFAULT 0,
				created_at_ms BIGINT NOT NULL,
				updated_at_ms BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (id),
				INDEX idx_comments_q_hot (course_id, question_id, status, like_count, created_at_ms),
				INDEX idx_comments_status_created (status, created_at_ms),
				INDEX idx_comments_user (user_id, created_at_ms),
				CONSTRAINT fk_comments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
				CONSTRAINT fk_comments_parent FOREIGN KEY (parent_id) REFERENCES question_comments(id) ON DELETE SET NULL
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS comment_likes (
				comment_id BIGINT NOT NULL,
				user_id BIGINT NOT NULL,
				created_at_ms BIGINT NOT NULL,
				PRIMARY KEY (comment_id, user_id),
				INDEX idx_comment_likes_user (user_id),
				CONSTRAINT fk_cl_comment FOREIGN KEY (comment_id) REFERENCES question_comments(id) ON DELETE CASCADE,
				CONSTRAINT fk_cl_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS question_reports (
				id BIGINT NOT NULL AUTO_INCREMENT,
				course_id VARCHAR(32) NOT NULL,
				question_id VARCHAR(128) NOT NULL,
				user_id BIGINT NOT NULL,
				category VARCHAR(32) NOT NULL,
				suggested_answer VARCHAR(128) NOT NULL DEFAULT '',
				detail TEXT NOT NULL,
				status VARCHAR(32) NOT NULL DEFAULT 'open',
				admin_reply VARCHAR(512) NOT NULL DEFAULT '',
				created_at_ms BIGINT NOT NULL,
				resolved_at_ms BIGINT NULL,
				PRIMARY KEY (id),
				INDEX idx_reports_status_q (status, course_id, question_id),
				INDEX idx_reports_user (user_id, created_at_ms),
				CONSTRAINT fk_reports_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS question_patches (
				patch_version BIGINT NOT NULL AUTO_INCREMENT,
				course_id VARCHAR(32) NOT NULL,
				question_id VARCHAR(128) NOT NULL,
				patch_json MEDIUMTEXT NOT NULL,
				approved_by BIGINT NULL,
				source_report_id BIGINT NULL,
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (patch_version),
				UNIQUE KEY uk_patches_question (question_id),
				INDEX idx_patches_course (course_id, patch_version),
				CONSTRAINT fk_patches_admin FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL,
				CONSTRAINT fk_patches_report FOREIGN KEY (source_report_id) REFERENCES question_reports(id) ON DELETE SET NULL
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS vault_passcodes (
				id BIGINT NOT NULL AUTO_INCREMENT,
				code_hash VARCHAR(128) NOT NULL,
				code_masked VARCHAR(64) NOT NULL DEFAULT '',
				scope VARCHAR(32) NOT NULL,
				label VARCHAR(255) NOT NULL DEFAULT '',
				enabled TINYINT(1) NOT NULL DEFAULT 1,
				max_uses INT NOT NULL DEFAULT 0,
				used_count INT NOT NULL DEFAULT 0,
				expires_at_ms BIGINT NULL,
				created_by BIGINT NULL,
				created_at_ms BIGINT NOT NULL,
				updated_at_ms BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (id),
				UNIQUE KEY uk_vault_code_hash (code_hash),
				INDEX idx_vault_passcodes_enabled (enabled, scope),
				CONSTRAINT fk_vp_admin FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS vault_keys (
				course_id VARCHAR(32) NOT NULL,
				raw_key_b64 VARCHAR(255) NOT NULL,
				vault_hash VARCHAR(64) NOT NULL DEFAULT '',
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (course_id)
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS user_vault_unlocks (
				user_id BIGINT NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				passcode_id BIGINT NULL,
				unlocked_at_ms BIGINT NOT NULL,
				PRIMARY KEY (user_id, course_id),
				CONSTRAINT fk_uvu_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
				CONSTRAINT fk_uvu_passcode FOREIGN KEY (passcode_id) REFERENCES vault_passcodes(id) ON DELETE SET NULL
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS telemetry_question_stats (
				course_id VARCHAR(32) NOT NULL,
				question_id VARCHAR(128) NOT NULL,
				q_type VARCHAR(16) NOT NULL,
				n_raw INT NOT NULL DEFAULT 0,
				n_eff DOUBLE NOT NULL DEFAULT 0,
				correct_eff DOUBLE NOT NULL DEFAULT 0,
				rt_sum_ms DOUBLE NOT NULL DEFAULT 0,
				rt_count INT NOT NULL DEFAULT 0,
				elo_b DOUBLE NOT NULL DEFAULT 0,
				counters_json MEDIUMTEXT NOT NULL,
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (course_id, question_id),
				INDEX idx_tqs_course (course_id)
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS telemetry_rejection_stats (
				course_id VARCHAR(32) NOT NULL,
				reason VARCHAR(64) NOT NULL,
				count BIGINT NOT NULL DEFAULT 0,
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (course_id, reason)
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS app_settings (
				` + "`key`" + ` VARCHAR(128) NOT NULL,
				value TEXT NOT NULL,
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (` + "`key`" + `)
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
		},
	},
	{
		version: 2,
		name:    "user_course_snapshots_zstd_mysql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS user_course_snapshots (
				user_id BIGINT NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				records_zstd MEDIUMBLOB NOT NULL,
				record_count INT NOT NULL DEFAULT 0,
				sync_seq BIGINT NOT NULL DEFAULT 0,
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (user_id, course_id),
				INDEX idx_ucs_user_seq (user_id, sync_seq),
				CONSTRAINT fk_ucs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
		},
	},
	{
		version: 3,
		name:    "community_governance_and_errata_votes_mysql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS user_community_meta (
				user_id BIGINT NOT NULL,
				pledge_accepted_at_ms BIGINT NOT NULL DEFAULT 0,
				abuse_strikes INT NOT NULL DEFAULT 0,
				cooldown_until_ms BIGINT NOT NULL DEFAULT 0,
				vote_history VARCHAR(64) NOT NULL DEFAULT '',
				updated_at_ms BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id),
				CONSTRAINT fk_ucm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS comment_reports (
				id BIGINT NOT NULL AUTO_INCREMENT,
				comment_id BIGINT NOT NULL,
				reporter_id BIGINT NOT NULL,
				reporter_ip_prefix VARCHAR(64) NOT NULL DEFAULT '',
				reason VARCHAR(32) NOT NULL,
				detail VARCHAR(300) NOT NULL DEFAULT '',
				weight DOUBLE NOT NULL DEFAULT 1.0,
				status VARCHAR(16) NOT NULL DEFAULT 'open',
				created_at_ms BIGINT NOT NULL,
				PRIMARY KEY (id),
				UNIQUE KEY uk_comment_reports_pair (comment_id, reporter_id),
				INDEX idx_comment_reports_comment_status (comment_id, status),
				INDEX idx_comment_reports_reporter (reporter_id, created_at_ms),
				CONSTRAINT fk_cr_comment FOREIGN KEY (comment_id) REFERENCES question_comments(id) ON DELETE CASCADE,
				CONSTRAINT fk_cr_reporter FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS errata_report_votes (
				report_id BIGINT NOT NULL,
				user_id BIGINT NOT NULL,
				ip_prefix VARCHAR(64) NOT NULL DEFAULT '',
				vote VARCHAR(16) NOT NULL,
				weight DOUBLE NOT NULL DEFAULT 1.0,
				created_at_ms BIGINT NOT NULL,
				updated_at_ms BIGINT NOT NULL,
				PRIMARY KEY (report_id, user_id),
				INDEX idx_errata_votes_user (user_id, updated_at_ms),
				INDEX idx_errata_votes_report_vote (report_id, vote),
				CONSTRAINT fk_erv_report FOREIGN KEY (report_id) REFERENCES question_reports(id) ON DELETE CASCADE,
				CONSTRAINT fk_erv_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
		},
	},
	{
		version: 4,
		name:    "leaderboard_optin_and_stats_mysql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS user_leaderboard_optin (
				user_id BIGINT NOT NULL,
				opted_in TINYINT NOT NULL DEFAULT 0,
				joined_at_ms BIGINT NOT NULL DEFAULT 0,
				updated_at_ms BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id),
				INDEX idx_ulo_opted (opted_in, updated_at_ms),
				CONSTRAINT fk_ulo_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

			`CREATE TABLE IF NOT EXISTS user_leaderboard_stats (
				user_id BIGINT NOT NULL,
				course_id VARCHAR(32) NOT NULL,
				attempted_questions INT NOT NULL DEFAULT 0,
				total_attempts INT NOT NULL DEFAULT 0,
				correct_count INT NOT NULL DEFAULT 0,
				wrong_count INT NOT NULL DEFAULT 0,
				mastered_count INT NOT NULL DEFAULT 0,
				mock_exam_count INT NOT NULL DEFAULT 0,
				best_exam_score DOUBLE NOT NULL DEFAULT 0,
				last_study_at_ms BIGINT NOT NULL DEFAULT 0,
				updated_at_ms BIGINT NOT NULL DEFAULT 0,
				PRIMARY KEY (user_id, course_id),
				INDEX idx_uls_course_attempted (course_id, attempted_questions, mastered_count),
				INDEX idx_uls_course_mastered (course_id, mastered_count, attempted_questions),
				CONSTRAINT fk_uls_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
		},
	},
}
