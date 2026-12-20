import { apiFetch, apiFetchWithETag, type ETagFetchResult } from './client';
import type {
  CommentCountsResponse,
  CreateCommentRequest,
  CreateCommentResponse,
  OkResponse,
  QuestionCommentsResponse,
  ToggleLikeResponse,
} from './types';

export function fetchCourseCommentCounts(
  courseId: string,
  etag?: string,
  signal?: AbortSignal,
): Promise<ETagFetchResult<CommentCountsResponse>> {
  return apiFetchWithETag<CommentCountsResponse>(
    `/api/v1/courses/${encodeURIComponent(courseId)}/comment-counts`,
    etag,
    signal,
  );
}

export function fetchQuestionComments(
  questionId: string,
  opts: { sort?: 'hot' | 'new'; limit?: number; offset?: number; signal?: AbortSignal } = {},
): Promise<QuestionCommentsResponse> {
  const params = new URLSearchParams();
  if (opts.sort) params.set('sort', opts.sort);
  if (opts.limit !== undefined) params.set('limit', String(opts.limit));
  if (opts.offset !== undefined) params.set('offset', String(opts.offset));
  const qs = params.toString();
  const path = `/api/v1/questions/${encodeURIComponent(questionId)}/comments${qs ? `?${qs}` : ''}`;
  return apiFetch<QuestionCommentsResponse>(path, {
    method: 'GET',
    signal: opts.signal,
  });
}

export function postQuestionComment(
  questionId: string,
  payload: CreateCommentRequest,
): Promise<CreateCommentResponse> {
  return apiFetch<CreateCommentResponse>(
    `/api/v1/questions/${encodeURIComponent(questionId)}/comments`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export function toggleCommentLike(commentId: number): Promise<ToggleLikeResponse> {
  return apiFetch<ToggleLikeResponse>(`/api/v1/comments/${commentId}/like`, {
    method: 'POST',
  });
}

export function deleteQuestionComment(commentId: number): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/comments/${commentId}`, {
    method: 'DELETE',
  });
}
