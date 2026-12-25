import type { SeasonalTheme } from '../features/seasonal/types';
import { ApiError, apiFetch } from './client';
import type {
  AdminAuditMode,
  AdminCommentsResponse,
  AdminPatchesResponse,
  AdminReportsResponse,
  AdminSiteSettingsDTO,
  AdminSiteSettingsResponse,
  AdminStatsResponse,
  AdminUserDetailResponse,
  AdminUsersResponse,
  AdminVaultKeysImportResponse,
  AdminVaultKeysResponse,
  AdminVaultPasscodeDTO,
  AdminVaultPasscodesResponse,
  CommentModerationAction,
  ErrataStatus,
  OkResponse,
  QuestionPatchFields,
  VaultScope,
} from './types';

/* -------------------------------------------------------------------------- */
/*  Comments Moderation                                                       */
/* -------------------------------------------------------------------------- */

export interface AdminCommentsQuery {
  status?: 'pending' | 'reported' | 'approved' | 'rejected' | 'all';
  course?: string;
  q?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export function fetchAdminStats(
  refresh = false,
  signal?: AbortSignal,
): Promise<AdminStatsResponse> {
  const qs = refresh ? '?refresh=1' : '';
  return apiFetch<AdminStatsResponse>(`/api/v1/admin/stats${qs}`, {
    method: 'GET',
    signal,
  });
}

export function fetchAdminComments(query: AdminCommentsQuery = {}): Promise<AdminCommentsResponse> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.course) params.set('course', query.course);
  if (query.q) params.set('q', query.q);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return apiFetch<AdminCommentsResponse>(`/api/v1/admin/comments${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    signal: query.signal,
  });
}

export function moderateAdminComment(
  commentId: number,
  action: CommentModerationAction,
): Promise<{ ok: true; updated: number }> {
  return apiFetch<{ ok: true; updated: number }>(
    `/api/v1/admin/comments/${commentId}/moderate`,
    {
      method: 'POST',
      body: { action },
    },
  );
}

export function batchModerateAdminComments(
  ids: number[],
  action: CommentModerationAction,
): Promise<{ ok: true; updated: number }> {
  return apiFetch<{ ok: true; updated: number }>('/api/v1/admin/comments', {
    method: 'POST',
    body: { ids, action },
  });
}

/* -------------------------------------------------------------------------- */
/*  Errata Reports & Live Hot Patches                                         */
/* -------------------------------------------------------------------------- */

export interface AdminReportsQuery {
  status?: 'open' | 'resolved_patched' | 'rejected' | 'all';
  course?: string;
  signal?: AbortSignal;
}

export function fetchAdminReports(query: AdminReportsQuery = {}): Promise<AdminReportsResponse> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.course) params.set('course', query.course);
  const qs = params.toString();
  return apiFetch<AdminReportsResponse>(`/api/v1/admin/reports${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    signal: query.signal,
  });
}

export interface ResolveAdminReportRequest {
  status: ErrataStatus;
  adminReply?: string;
  applyPatch?: boolean;
  patch?: QuestionPatchFields;
}

export function resolveAdminReport(
  reportId: number,
  payload: ResolveAdminReportRequest,
): Promise<{ ok: true; patchVersion?: number }> {
  return apiFetch<{ ok: true; patchVersion?: number }>(
    `/api/v1/admin/reports/${reportId}/resolve`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export function fetchAdminPatches(
  course?: string,
  signal?: AbortSignal,
): Promise<AdminPatchesResponse> {
  const qs = course ? `?course=${encodeURIComponent(course)}` : '';
  return apiFetch<AdminPatchesResponse>(`/api/v1/admin/patches${qs}`, {
    method: 'GET',
    signal,
  });
}

export interface PublishAdminPatchRequest {
  courseId: string;
  questionId: string;
  fields: QuestionPatchFields;
  sourceReportId?: number;
  resolveOpenReports?: boolean;
  adminReply?: string;
}

export function publishAdminPatch(
  payload: PublishAdminPatchRequest,
): Promise<{ ok: true; patchVersion: number }> {
  return apiFetch<{ ok: true; patchVersion: number }>('/api/v1/admin/patches', {
    method: 'POST',
    body: payload,
  });
}

export function revokeAdminPatch(questionId: string): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/admin/patches/${encodeURIComponent(questionId)}`, {
    method: 'DELETE',
  });
}

export function pruneAdminPatches(
  maxPatchVersion: number,
  courseId?: string,
): Promise<{ ok: true; deleted: number; maxPatchVersion: number }> {
  return apiFetch<{ ok: true; deleted: number; maxPatchVersion: number }>(
    '/api/v1/admin/patches/prune',
    {
      method: 'POST',
      body: {
        maxPatchVersion,
        ...(courseId ? { courseId } : {}),
      },
    },
  );
}

/* -------------------------------------------------------------------------- */
/*  Vault Passcodes                                                           */
/* -------------------------------------------------------------------------- */

export function listAdminVaultPasscodes(
  signal?: AbortSignal,
): Promise<AdminVaultPasscodesResponse> {
  return apiFetch<AdminVaultPasscodesResponse>('/api/v1/admin/vault/passcodes', {
    method: 'GET',
    signal,
  });
}

export interface CreateAdminPasscodeRequest {
  code: string;
  scope: VaultScope;
  label?: string;
  maxUses?: number;
  expiresAt?: number | null;
  enabled?: boolean;
}

export function createAdminVaultPasscode(
  payload: CreateAdminPasscodeRequest,
): Promise<{ ok: true; passcode?: AdminVaultPasscodeDTO; id?: number }> {
  return apiFetch<{ ok: true; passcode?: AdminVaultPasscodeDTO; id?: number }>(
    '/api/v1/admin/vault/passcodes',
    {
      method: 'POST',
      body: payload,
    },
  );
}

export interface UpdateAdminPasscodeRequest {
  enabled?: boolean;
  label?: string;
  scope?: VaultScope;
  maxUses?: number;
  expiresAt?: number | null;
}

export function updateAdminVaultPasscode(
  id: number,
  payload: UpdateAdminPasscodeRequest,
): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/admin/vault/passcodes/${id}`, {
    method: 'PATCH',
    body: payload,
  });
}

export function deleteAdminVaultPasscode(id: number): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/admin/vault/passcodes/${id}`, {
    method: 'DELETE',
  });
}

export function listAdminVaultKeys(signal?: AbortSignal): Promise<AdminVaultKeysResponse> {
  return apiFetch<AdminVaultKeysResponse>('/api/v1/admin/vault/keys', {
    method: 'GET',
    signal,
  });
}

export function importAdminVaultKeys(rawJsonText: string): Promise<AdminVaultKeysImportResponse> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return Promise.reject(new ApiError(400, 'invalid_dek_payload', '所选文件不是有效的 JSON 格式'));
  }
  return apiFetch<AdminVaultKeysImportResponse>('/api/v1/admin/vault/keys/import', {
    method: 'POST',
    body: parsed,
  });
}

/* -------------------------------------------------------------------------- */
/*  Site Settings                                                             */
/* -------------------------------------------------------------------------- */

export async function fetchAdminSettings(signal?: AbortSignal): Promise<AdminSiteSettingsDTO> {
  const res = await apiFetch<AdminSiteSettingsResponse>('/api/v1/admin/settings', {
    method: 'GET',
    signal,
  });
  if (res.settings) return res.settings;
  return {
    auditMode: res.auditMode ?? 'auto_trust',
    legacyMayuanUrl: res.legacyMayuanUrl ?? '',
    legacyXigaiUrl: res.legacyXigaiUrl ?? '',
    seasonalTheme: res.seasonalTheme ?? 'none',
  };
}

export interface UpdateAdminSettingsRequest {
  auditMode?: AdminAuditMode;
  legacyMayuanUrl?: string;
  legacyXigaiUrl?: string;
  seasonalTheme?: SeasonalTheme;
}

export function updateAdminSettings(
  payload: UpdateAdminSettingsRequest,
): Promise<AdminSiteSettingsResponse> {
  return apiFetch<AdminSiteSettingsResponse>('/api/v1/admin/settings', {
    method: 'PATCH',
    body: payload,
  });
}

/* -------------------------------------------------------------------------- */
/*  Users Management (Strictly NO role-promotion endpoint!)                   */
/* -------------------------------------------------------------------------- */

export interface AdminUsersQuery {
  q?: string;
  filter?: 'all' | 'vault' | 'banned';
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export function fetchAdminUsers(query: AdminUsersQuery = {}): Promise<AdminUsersResponse> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.filter && query.filter !== 'all') params.set('filter', query.filter);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return apiFetch<AdminUsersResponse>(`/api/v1/admin/users${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    signal: query.signal,
  });
}

export function fetchAdminUserDetail(
  userId: number,
  signal?: AbortSignal,
): Promise<AdminUserDetailResponse> {
  return apiFetch<AdminUserDetailResponse>(`/api/v1/admin/users/${userId}/stats`, {
    method: 'GET',
    signal,
  });
}

export function setAdminUserBan(userId: number, banned: boolean): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/admin/users/${userId}/ban`, {
    method: 'POST',
    body: { banned },
  });
}

export function resetAdminUserPassword(userId: number, newPassword: string): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/admin/users/${userId}/reset-password`, {
    method: 'POST',
    body: { newPassword },
  });
}
