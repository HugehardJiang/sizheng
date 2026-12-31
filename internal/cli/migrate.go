package cli

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"time"

	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
)

// MigrateSQLiteToMySQL performs a clean 1-shot migration of all Sizheng tables from a local SQLite DB
// into a target MySQL 5.7/8.0 database, transparently converting legacy user_question_records into
// Zstd-compressed user_course_snapshots.
func MigrateSQLiteToMySQL(ctx context.Context, sqlitePath, mysqlDSN string, out io.Writer) error {
	src, err := store.Open(sqlitePath)
	if err != nil {
		return fmt.Errorf("open source sqlite: %w", err)
	}
	defer src.Close()

	dst, err := store.OpenConfig(store.Config{
		Driver:   "mysql",
		MySQLDSN: mysqlDSN,
	})
	if err != nil {
		return fmt.Errorf("open target mysql: %w", err)
	}
	defer dst.Close()

	if out == nil {
		out = io.Discard
	}

	var existingUsers int
	if err := dst.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&existingUsers); err != nil {
		return fmt.Errorf("检查目标 MySQL users 表失败: %w", err)
	}
	if existingUsers > 0 {
		return fmt.Errorf("目标 MySQL 数据库非空（已有 %d 个用户），为防止主键冲突导致账号串号，请使用全新空库进行迁移", existingUsers)
	}

	fmt.Fprintf(out, "开始迁移 SQLite (%s) -> MySQL (%s)...\n", src.MaskedTarget(), dst.MaskedTarget())

	copyTable := func(name, selectSQL, insertSQL string, scanCols int) (int, error) {
		rows, err := src.ReadDB.QueryContext(ctx, selectSQL)
		if err != nil {
			return 0, fmt.Errorf("query %s: %w", name, err)
		}
		defer rows.Close()

		count := 0
		vals := make([]any, scanCols)
		ptrs := make([]any, scanCols)
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		for rows.Next() {
			if err := rows.Scan(ptrs...); err != nil {
				return count, fmt.Errorf("scan %s: %w", name, err)
			}
			if _, err := dst.WriteDB.ExecContext(ctx, insertSQL, vals...); err != nil {
				return count, fmt.Errorf("insert %s: %w", name, err)
			}
			count++
		}
		if err := rows.Err(); err != nil {
			return count, err
		}
		fmt.Fprintf(out, "  [OK] %-28s %d 行\n", name, count)
		return count, nil
	}

	// 1. users & community governance meta (plain INSERT so any unexpected conflict fails loudly)
	if _, err := copyTable("users",
		`SELECT id, username, display_name, email, password_hash, role, banned, trust_level, sync_seq, created_at_ms, updated_at_ms FROM users ORDER BY id ASC`,
		`INSERT INTO users (id, username, display_name, email, password_hash, role, banned, trust_level, sync_seq, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		11,
	); err != nil {
		return err
	}
	if _, err := copyTable("user_community_meta",
		`SELECT user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms FROM user_community_meta`,
		`INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE pledge_accepted_at_ms=VALUES(pledge_accepted_at_ms), abuse_strikes=VALUES(abuse_strikes), cooldown_until_ms=VALUES(cooldown_until_ms), vote_history=VALUES(vote_history), updated_at_ms=VALUES(updated_at_ms)`,
		6,
	); err != nil {
		return err
	}

	// 2. sessions intentionally skipped by default for security (users re-login cleanly on new DB)
	fmt.Fprintln(out, "  [SKIP] sessions（安全策略：迁移切换数据库后需重新登录）")

	// 3. user_course_snapshots (already Zstd-compressed)
	if _, err := copyTable("user_course_snapshots",
		`SELECT user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms FROM user_course_snapshots`,
		`INSERT INTO user_course_snapshots (user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE records_zstd=VALUES(records_zstd), record_count=VALUES(record_count), sync_seq=VALUES(sync_seq), updated_at_ms=VALUES(updated_at_ms)`,
		6,
	); err != nil {
		return err
	}

	// 3b. Convert any legacy v1.0.0 user_question_records rows into Zstd user_course_snapshots in MySQL
	legacyPairs, err := src.ReadDB.QueryContext(ctx, `SELECT DISTINCT user_id, course_id FROM user_question_records`)
	if err == nil {
		type pair struct {
			uid int64
			cid string
		}
		var pairs []pair
		for legacyPairs.Next() {
			var p pair
			if err := legacyPairs.Scan(&p.uid, &p.cid); err == nil {
				pairs = append(pairs, p)
			}
		}
		_ = legacyPairs.Close()
		packedCount := 0
		for _, p := range pairs {
			rows, err := src.ReadDB.QueryContext(ctx, `
				SELECT question_id, attempts, correct_count, wrong_count, consecutive_correct,
				       in_wrong_book, bookmarked, ebbinghaus_stage, next_review_at_ms,
				       last_attempt_at_ms, last_correct_at_ms, last_wrong_at_ms,
				       bookmark_updated_at_ms, last_result, last_duration_sec, sync_seq
				FROM user_question_records WHERE user_id = ? AND course_id = ?
			`, p.uid, p.cid)
			if err != nil {
				return err
			}
			recMap := make(map[string]syncsvc.DeltaRecord)
			var maxSeq int64
			answered := 0
			for rows.Next() {
				var r syncsvc.DeltaRecord
				r.CourseID = p.cid
				var inWrong, bm int
				var nextRev, lastCorr, lastWrong sql.NullInt64
				var lastDur sql.NullFloat64
				if err := rows.Scan(
					&r.QuestionID, &r.Attempts, &r.CorrectCount, &r.WrongCount, &r.ConsecutiveCorrect,
					&inWrong, &bm, &r.EbbinghausStage, &nextRev,
					&r.LastAttemptAt, &lastCorr, &lastWrong,
					&r.BookmarkUpdatedAt, &r.LastResult, &lastDur, &r.SyncSeq,
				); err != nil {
					_ = rows.Close()
					return err
				}
				r.InWrongBook = inWrong != 0
				r.Bookmarked = bm != 0
				if nextRev.Valid {
					v := nextRev.Int64
					r.NextReviewAt = &v
				}
				if lastCorr.Valid {
					v := lastCorr.Int64
					r.LastCorrectAt = &v
				}
				if lastWrong.Valid {
					v := lastWrong.Int64
					r.LastWrongAt = &v
				}
				if lastDur.Valid && lastDur.Float64 > 0 {
					v := lastDur.Float64
					r.LastDurationSec = &v
				}
				if r.SyncSeq > maxSeq {
					maxSeq = r.SyncSeq
				}
				if r.Attempts > 0 {
					answered++
				}
				recMap[r.QuestionID] = r
			}
			_ = rows.Close()
			if len(recMap) == 0 {
				continue
			}
			blob, err := syncsvc.EncodeCourseSnapshot(recMap)
			if err != nil {
				return err
			}
			if _, err := dst.WriteDB.ExecContext(ctx, `
				INSERT IGNORE INTO user_course_snapshots (user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, ?)
			`, p.uid, p.cid, blob, answered, maxSeq, time.Now().UnixMilli()); err != nil {
				return err
			}
			packedCount++
		}
		if packedCount > 0 {
			fmt.Fprintf(out, "  [OK] %-28s %d 个 (user,course) 旧记录已压缩为 Zstd 快照\n", "user_question_records->zstd", packedCount)
		}
	}

	// 4. user_exam_records, user_custom_notes, user_course_prefs
	if _, err := copyTable("user_exam_records",
		`SELECT user_id, exam_id, course_id, payload_json, score, created_at_ms, sync_seq FROM user_exam_records`,
		`INSERT IGNORE INTO user_exam_records (user_id, exam_id, course_id, payload_json, score, created_at_ms, sync_seq) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		7,
	); err != nil {
		return err
	}
	if _, err := copyTable("user_custom_notes",
		`SELECT user_id, course_id, section_id, note_json, deleted, updated_at_ms, sync_seq FROM user_custom_notes`,
		`INSERT INTO user_custom_notes (user_id, course_id, section_id, note_json, deleted, updated_at_ms, sync_seq) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE note_json=VALUES(note_json), deleted=VALUES(deleted), updated_at_ms=VALUES(updated_at_ms), sync_seq=VALUES(sync_seq)`,
		7,
	); err != nil {
		return err
	}
	if _, err := copyTable("user_course_prefs",
		`SELECT user_id, course_id, prefs_json, updated_at_ms, sync_seq FROM user_course_prefs`,
		`INSERT INTO user_course_prefs (user_id, course_id, prefs_json, updated_at_ms, sync_seq) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE prefs_json=VALUES(prefs_json), updated_at_ms=VALUES(updated_at_ms), sync_seq=VALUES(sync_seq)`,
		5,
	); err != nil {
		return err
	}

	// 5. community & errata
	if _, err := copyTable("question_comments",
		`SELECT id, course_id, question_id, user_id, parent_id, tag, content, status, like_count, created_at_ms, updated_at_ms FROM question_comments ORDER BY id ASC`,
		`INSERT IGNORE INTO question_comments (id, course_id, question_id, user_id, parent_id, tag, content, status, like_count, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		11,
	); err != nil {
		return err
	}
	if _, err := copyTable("comment_likes",
		`SELECT comment_id, user_id, created_at_ms FROM comment_likes`,
		`INSERT IGNORE INTO comment_likes (comment_id, user_id, created_at_ms) VALUES (?, ?, ?)`,
		3,
	); err != nil {
		return err
	}
	if _, err := copyTable("comment_reports",
		`SELECT id, comment_id, reporter_id, reporter_ip_prefix, reason, detail, weight, status, created_at_ms FROM comment_reports ORDER BY id ASC`,
		`INSERT IGNORE INTO comment_reports (id, comment_id, reporter_id, reporter_ip_prefix, reason, detail, weight, status, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		9,
	); err != nil {
		return err
	}
	if _, err := copyTable("question_reports",
		`SELECT id, course_id, question_id, user_id, category, suggested_answer, detail, status, admin_reply, created_at_ms, resolved_at_ms FROM question_reports ORDER BY id ASC`,
		`INSERT IGNORE INTO question_reports (id, course_id, question_id, user_id, category, suggested_answer, detail, status, admin_reply, created_at_ms, resolved_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		11,
	); err != nil {
		return err
	}
	if _, err := copyTable("errata_report_votes",
		`SELECT report_id, user_id, ip_prefix, vote, weight, created_at_ms, updated_at_ms FROM errata_report_votes`,
		`INSERT INTO errata_report_votes (report_id, user_id, ip_prefix, vote, weight, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE ip_prefix=VALUES(ip_prefix), vote=VALUES(vote), weight=VALUES(weight), updated_at_ms=VALUES(updated_at_ms)`,
		7,
	); err != nil {
		return err
	}
	if _, err := copyTable("question_patches",
		`SELECT patch_version, course_id, question_id, patch_json, approved_by, source_report_id, updated_at_ms FROM question_patches ORDER BY patch_version ASC`,
		`INSERT IGNORE INTO question_patches (patch_version, course_id, question_id, patch_json, approved_by, source_report_id, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		7,
	); err != nil {
		return err
	}

	// 6. vault
	if _, err := copyTable("vault_passcodes",
		`SELECT id, code_hash, code_masked, scope, label, enabled, max_uses, used_count, expires_at_ms, created_by, created_at_ms, updated_at_ms FROM vault_passcodes ORDER BY id ASC`,
		`INSERT IGNORE INTO vault_passcodes (id, code_hash, code_masked, scope, label, enabled, max_uses, used_count, expires_at_ms, created_by, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		12,
	); err != nil {
		return err
	}
	if _, err := copyTable("vault_keys",
		`SELECT course_id, raw_key_b64, vault_hash, updated_at_ms FROM vault_keys`,
		`INSERT INTO vault_keys (course_id, raw_key_b64, vault_hash, updated_at_ms) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE raw_key_b64=VALUES(raw_key_b64), vault_hash=VALUES(vault_hash), updated_at_ms=VALUES(updated_at_ms)`,
		4,
	); err != nil {
		return err
	}
	if _, err := copyTable("user_vault_unlocks",
		`SELECT user_id, course_id, passcode_id, unlocked_at_ms FROM user_vault_unlocks`,
		`INSERT IGNORE INTO user_vault_unlocks (user_id, course_id, passcode_id, unlocked_at_ms) VALUES (?, ?, ?, ?)`,
		4,
	); err != nil {
		return err
	}

	// 7. telemetry & app_settings
	if _, err := copyTable("telemetry_question_stats",
		`SELECT course_id, question_id, q_type, n_raw, n_eff, correct_eff, rt_sum_ms, rt_count, elo_b, counters_json, updated_at_ms FROM telemetry_question_stats`,
		`INSERT INTO telemetry_question_stats (course_id, question_id, q_type, n_raw, n_eff, correct_eff, rt_sum_ms, rt_count, elo_b, counters_json, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE n_raw=VALUES(n_raw), n_eff=VALUES(n_eff), correct_eff=VALUES(correct_eff), rt_sum_ms=VALUES(rt_sum_ms), rt_count=VALUES(rt_count), elo_b=VALUES(elo_b), counters_json=VALUES(counters_json), updated_at_ms=VALUES(updated_at_ms)`,
		11,
	); err != nil {
		return err
	}
	if _, err := copyTable("telemetry_rejection_stats",
		`SELECT course_id, reason, count, updated_at_ms FROM telemetry_rejection_stats`,
		`INSERT INTO telemetry_rejection_stats (course_id, reason, count, updated_at_ms) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE count=VALUES(count), updated_at_ms=VALUES(updated_at_ms)`,
		4,
	); err != nil {
		return err
	}
	if _, err := copyTable("app_settings",
		"SELECT `key`, value, updated_at_ms FROM app_settings",
		"INSERT INTO app_settings (`key`, value, updated_at_ms) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value=VALUES(value), updated_at_ms=VALUES(updated_at_ms)",
		3,
	); err != nil {
		return err
	}

	// 8. leaderboard opt-in & materialized stats
	if _, err := copyTable("user_leaderboard_optin",
		`SELECT user_id, opted_in, joined_at_ms, updated_at_ms FROM user_leaderboard_optin`,
		`INSERT INTO user_leaderboard_optin (user_id, opted_in, joined_at_ms, updated_at_ms) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE opted_in=VALUES(opted_in), joined_at_ms=VALUES(joined_at_ms), updated_at_ms=VALUES(updated_at_ms)`,
		4,
	); err != nil {
		return err
	}
	if _, err := copyTable("user_leaderboard_stats",
		`SELECT user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count, mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms FROM user_leaderboard_stats`,
		`INSERT INTO user_leaderboard_stats (user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count, mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE attempted_questions=VALUES(attempted_questions), total_attempts=VALUES(total_attempts), correct_count=VALUES(correct_count), wrong_count=VALUES(wrong_count), mastered_count=VALUES(mastered_count), mock_exam_count=VALUES(mock_exam_count), best_exam_score=VALUES(best_exam_score), last_study_at_ms=VALUES(last_study_at_ms), updated_at_ms=VALUES(updated_at_ms)`,
		11,
	); err != nil {
		return err
	}

	fmt.Fprintln(out, "迁移完成！可通过 `sizheng db check --mysql-dsn ...` 验证。")
	return nil
}
