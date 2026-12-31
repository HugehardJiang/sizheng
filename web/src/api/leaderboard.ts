import { apiFetch } from './client';
import type {
  LeaderboardCourseScope,
  LeaderboardOptInResponse,
  LeaderboardResponse,
  LeaderboardSortKey,
} from './types';

export interface FetchLeaderboardOptions {
  course?: LeaderboardCourseScope;
  sort?: LeaderboardSortKey;
  limit?: number;
  signal?: AbortSignal;
}

export function fetchLeaderboard(opts: FetchLeaderboardOptions = {}): Promise<LeaderboardResponse> {
  const params = new URLSearchParams();
  if (opts.course) params.set('course', opts.course);
  if (opts.sort) params.set('sort', opts.sort);
  if (opts.limit !== undefined) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return apiFetch<LeaderboardResponse>(`/api/v1/leaderboard${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    signal: opts.signal,
  });
}

export function setLeaderboardOptIn(optedIn: boolean): Promise<LeaderboardOptInResponse> {
  return apiFetch<LeaderboardOptInResponse>('/api/v1/leaderboard/opt-in', {
    method: 'POST',
    body: { optedIn },
  });
}
