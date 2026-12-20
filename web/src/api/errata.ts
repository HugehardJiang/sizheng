import { apiFetch, apiFetchWithETag, type ETagFetchResult } from './client';
import type {
  CoursePatchesResponse,
  ErrataCategory,
  ErrataReportDTO,
  ErrataVoteChoice,
  QuestionErrataResponse,
  VoteErrataResponse,
} from './types';

export interface SubmitErrataRequest {
  courseId: string;
  questionId: string;
  category: ErrataCategory;
  suggestedAnswer?: string;
  detail: string;
}

export interface SubmitErrataResponse {
  ok: true;
  report: ErrataReportDTO;
}

export interface MyErrataReportsResponse {
  ok: true;
  reports: ErrataReportDTO[];
}

export function submitErrataReport(payload: SubmitErrataRequest): Promise<SubmitErrataResponse> {
  return apiFetch<SubmitErrataResponse>('/api/v1/errata/reports', {
    method: 'POST',
    body: payload,
  });
}

export function fetchMyErrataReports(signal?: AbortSignal): Promise<MyErrataReportsResponse> {
  return apiFetch<MyErrataReportsResponse>('/api/v1/errata/my-reports', {
    method: 'GET',
    signal,
  });
}

export function fetchCoursePatches(
  courseId: string,
  etag?: string,
  signal?: AbortSignal,
): Promise<ETagFetchResult<CoursePatchesResponse>> {
  return apiFetchWithETag<CoursePatchesResponse>(
    `/api/v1/courses/${encodeURIComponent(courseId)}/patches`,
    etag,
    signal,
  );
}

export function fetchQuestionErrata(
  questionId: string,
  signal?: AbortSignal,
): Promise<QuestionErrataResponse> {
  return apiFetch<QuestionErrataResponse>(
    `/api/v1/questions/${encodeURIComponent(questionId)}/errata`,
    {
      method: 'GET',
      signal,
    },
  );
}

export function voteErrataReport(
  reportId: number,
  vote: ErrataVoteChoice,
): Promise<VoteErrataResponse> {
  return apiFetch<VoteErrataResponse>(`/api/v1/errata/reports/${reportId}/vote`, {
    method: 'POST',
    body: { vote },
  });
}
