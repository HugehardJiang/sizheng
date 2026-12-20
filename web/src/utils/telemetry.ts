import { DEFAULT_COURSE_ID, extractCourseId } from '../courses/registry';
import type {
  AnswerSource,
  CourseId,
  QuestionTelemetryStat,
  TelemetryStatsPayload,
  TelemetryValueModelMeta,
  TelemetryVoteMeta,
} from '../types';

const CLIENT_ID_KEY = 'sizheng_telemetry_client_v1';
const TELEMETRY_OPT_IN_KEY = 'sizheng_telemetry_enabled_v1';
const ALLOWED_TELEMETRY_SOURCES = new Set<AnswerSource>([
  'practice',
  'exam',
  'multi_drill',
  'judge_drill',
]);

export interface TelemetryQueuedEvent {
  courseId?: CourseId;
  questionId: string;
  selected: string[];
  durationMs: number;
  attemptNumber: number;
  source: AnswerSource;
  optionChangedCount?: number;
  tabHidden?: boolean;
}

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  }
  const rand = Math.random().toString(36).slice(2, 14);
  const ts = Date.now().toString(36);
  return `${ts}${rand}`.slice(0, 24);
}

export function getOrCreateTelemetryClientId(): string {
  try {
    const existing =
      localStorage.getItem(CLIENT_ID_KEY) ??
      localStorage.getItem('xigai_telemetry_client_v1') ??
      localStorage.getItem('mayuan_telemetry_client_v1');
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      localStorage.setItem(CLIENT_ID_KEY, existing);
      return existing;
    }
    const created = generateClientId();
    localStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return generateClientId();
  }
}

export function loadTelemetryEnabled(): boolean {
  try {
    const raw = localStorage.getItem(TELEMETRY_OPT_IN_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveTelemetryEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(TELEMETRY_OPT_IN_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export interface TelemetryStatsFetchResult {
  questions: Record<string, QuestionTelemetryStat>;
  enabled: boolean;
  valueModel?: TelemetryValueModelMeta;
}

export async function fetchTelemetryStatsPayload(
  courseId: CourseId,
): Promise<TelemetryStatsFetchResult | null> {
  if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) {
    return null;
  }
  try {
    const res = await fetch(`/api/v1/courses/${encodeURIComponent(courseId)}/telemetry/stats`, {
      method: 'GET',
      cache: 'default',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as TelemetryStatsPayload;
    if (payload && payload.questions && typeof payload.questions === 'object') {
      return {
        questions: payload.questions,
        enabled: payload.enabled !== false,
        valueModel: payload.valueModel,
      };
    }
  } catch {
    // Silent fallback when offline or telemetry backend disabled
  }
  return null;
}

export async function fetchTelemetryStats(
  courseId: CourseId,
): Promise<Record<string, QuestionTelemetryStat> | null> {
  const res = await fetchTelemetryStatsPayload(courseId);
  return res ? res.questions : null;
}

export class TelemetryCollector {
  private queuesByCourse = new Map<CourseId, TelemetryQueuedEvent[]>();
  private voteQueuesByCourse = new Map<CourseId, Map<string, TelemetryVoteMeta>>();
  private flushTimer: number | null = null;
  private voteTimer: number | null = null;
  private disabledUntil = 0;
  private enabled = true;
  private listenersBound = false;
  private currentCourseId: CourseId = DEFAULT_COURSE_ID;

  constructor(initialEnabled = true) {
    this.enabled = initialEnabled;
  }

  public setCourseId(courseId: CourseId): void {
    this.currentCourseId = courseId;
  }

  public setEnabled(next: boolean): void {
    this.enabled = next;
    if (!next) {
      this.queuesByCourse.clear();
      this.voteQueuesByCourse.clear();
      this.clearTimer();
      this.clearVoteTimer();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public bindLifecycle(): () => void {
    if (typeof window === 'undefined' || this.listenersBound) {
      return () => {};
    }
    this.listenersBound = true;
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        this.flush(true);
        this.flushVotes(true);
      }
    };
    const onPageHide = () => {
      this.flush(true);
      this.flushVotes(true);
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      this.listenersBound = false;
    };
  }

  public record(ev: TelemetryQueuedEvent): void {
    if (!this.enabled) return;
    if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) return;
    if (Date.now() < this.disabledUntil) return;
    if (!ALLOWED_TELEMETRY_SOURCES.has(ev.source) || ev.attemptNumber !== 1) return;
    if (!ev.selected.length) return;

    const cid = ev.courseId ?? extractCourseId(ev.questionId) ?? this.currentCourseId;
    let queue = this.queuesByCourse.get(cid);
    if (!queue) {
      queue = [];
      this.queuesByCourse.set(cid, queue);
    }

    queue.push({
      questionId: ev.questionId,
      selected: [...ev.selected],
      durationMs: Math.max(0, Math.round(ev.durationMs)),
      attemptNumber: 1,
      source: ev.source,
      optionChangedCount: ev.optionChangedCount,
      tabHidden: ev.tabHidden,
    });

    const totalQueued = Array.from(this.queuesByCourse.values()).reduce(
      (sum, q) => sum + q.length,
      0,
    );
    if (totalQueued >= 6) {
      this.flush(false);
    } else if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        this.flush(false);
      }, 15_000);
    }
  }

  public flush(useBeacon = false): void {
    this.clearTimer();
    if (!this.enabled || this.queuesByCourse.size === 0) return;
    if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) {
      this.queuesByCourse.clear();
      return;
    }
    if (Date.now() < this.disabledUntil) {
      this.queuesByCourse.clear();
      return;
    }

    for (const [courseId, queue] of this.queuesByCourse.entries()) {
      if (queue.length === 0) continue;
      const events = queue.splice(0, 20);
      const url = `/api/v1/courses/${encodeURIComponent(courseId)}/telemetry/events`;
      const body = JSON.stringify({
        clientId: getOrCreateTelemetryClientId(),
        events,
      });

      if (
        useBeacon &&
        typeof navigator !== 'undefined' &&
        typeof navigator.sendBeacon === 'function'
      ) {
        try {
          const blob = new Blob([body], { type: 'application/json' });
          if (navigator.sendBeacon(url, blob)) {
            continue;
          }
        } catch {
          // Fallback to keepalive fetch
        }
      }

      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body,
        keepalive: true,
      })
        .then((res) => {
          if (res.status === 404 || res.status === 503) {
            this.disabledUntil = Date.now() + 10 * 60_000;
          }
        })
        .catch(() => {
          // ignore network drops
        });
    }

    const hasRemaining = Array.from(this.queuesByCourse.values()).some((q) => q.length > 0);
    if (useBeacon && hasRemaining) {
      this.flush(true);
    }
  }

  public recordVote(ev: TelemetryVoteMeta, courseId?: CourseId): void {
    if (!this.enabled) return;
    if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) return;
    if (Date.now() < this.disabledUntil) return;
    if (ev.vote !== 'gem' && ev.vote !== 'trash' && ev.vote !== 'none') return;

    const cid = courseId ?? extractCourseId(ev.questionId) ?? this.currentCourseId;
    let voteMap = this.voteQueuesByCourse.get(cid);
    if (!voteMap) {
      voteMap = new Map();
      this.voteQueuesByCourse.set(cid, voteMap);
    }
    voteMap.set(ev.questionId, {
      questionId: ev.questionId,
      vote: ev.vote,
      durationMs:
        typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs)
          ? Math.max(0, Math.round(ev.durationMs))
          : undefined,
    });

    const totalVotes = Array.from(this.voteQueuesByCourse.values()).reduce(
      (sum, m) => sum + m.size,
      0,
    );
    if (totalVotes >= 4) {
      this.flushVotes(false);
    } else if (this.voteTimer === null) {
      this.voteTimer = window.setTimeout(() => {
        this.voteTimer = null;
        this.flushVotes(false);
      }, 1500);
    }
  }

  public flushVotes(useBeacon = false): void {
    this.clearVoteTimer();
    if (!this.enabled || this.voteQueuesByCourse.size === 0) return;
    if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) {
      this.voteQueuesByCourse.clear();
      return;
    }
    if (Date.now() < this.disabledUntil) {
      this.voteQueuesByCourse.clear();
      return;
    }

    const hasEvents = Array.from(this.queuesByCourse.values()).some((q) => q.length > 0);
    if (hasEvents) {
      this.flush(useBeacon);
    }

    for (const [courseId, voteMap] of this.voteQueuesByCourse.entries()) {
      if (voteMap.size === 0) continue;
      const votes = Array.from(voteMap.values()).slice(0, 20);
      for (const v of votes) voteMap.delete(v.questionId);
      const url = `/api/v1/courses/${encodeURIComponent(courseId)}/telemetry/votes`;
      const body = JSON.stringify({
        clientId: getOrCreateTelemetryClientId(),
        votes,
      });

      if (
        useBeacon &&
        typeof navigator !== 'undefined' &&
        typeof navigator.sendBeacon === 'function'
      ) {
        try {
          const blob = new Blob([body], { type: 'application/json' });
          if (navigator.sendBeacon(url, blob)) {
            continue;
          }
        } catch {
          // Fallback to keepalive fetch
        }
      }

      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body,
        keepalive: true,
      })
        .then((res) => {
          if (res.status === 404 || res.status === 503) {
            this.disabledUntil = Date.now() + 10 * 60_000;
          }
        })
        .catch(() => {
          // ignore
        });
    }
  }

  private clearTimer(): void {
    if (this.flushTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private clearVoteTimer(): void {
    if (this.voteTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.voteTimer);
      this.voteTimer = null;
    }
  }
}

export const telemetryCollector = new TelemetryCollector(loadTelemetryEnabled());
