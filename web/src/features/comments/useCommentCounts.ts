import { useCallback, useEffect, useState } from 'react';
import { fetchCourseCommentCounts } from '../../api';

export interface CommentCountsState {
  counts: Record<string, number>;
  refresh: () => Promise<void>;
  adjustCount: (questionId: string, delta: number) => void;
}

const etagByCourse = new Map<string, string>();
const cacheByCourse = new Map<string, Record<string, number>>();

export function useCommentCounts(courseId: string): CommentCountsState {
  const [countsByCourse, setCountsByCourse] = useState<Record<string, Record<string, number>>>(() =>
    cacheByCourse.has(courseId) ? { [courseId]: cacheByCourse.get(courseId)! } : {},
  );

  const refresh = useCallback(async () => {
    if (!courseId) return;
    try {
      const res = await fetchCourseCommentCounts(courseId, etagByCourse.get(courseId));
      if (res.etag) etagByCourse.set(courseId, res.etag);
      if (!res.notModified && res.data?.counts) {
        const fresh = res.data.counts;
        cacheByCourse.set(courseId, fresh);
        setCountsByCourse((prev) => ({ ...prev, [courseId]: fresh }));
      }
    } catch {
      // Offline or endpoint unavailable: silently keep cached counts
    }
  }, [courseId]);

  useEffect(() => {
    if (!courseId) return;
    const controller = new AbortController();
    fetchCourseCommentCounts(courseId, etagByCourse.get(courseId), controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.etag) etagByCourse.set(courseId, res.etag);
        if (!res.notModified && res.data?.counts) {
          const fresh = res.data.counts;
          cacheByCourse.set(courseId, fresh);
          setCountsByCourse((prev) => ({ ...prev, [courseId]: fresh }));
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [courseId]);

  const adjustCount = useCallback(
    (questionId: string, delta: number) => {
      setCountsByCourse((prev) => {
        const curCourse = prev[courseId] ?? cacheByCourse.get(courseId) ?? {};
        const nextVal = Math.max(0, (curCourse[questionId] ?? 0) + delta);
        const nextCourse = { ...curCourse, [questionId]: nextVal };
        cacheByCourse.set(courseId, nextCourse);
        return { ...prev, [courseId]: nextCourse };
      });
    },
    [courseId],
  );

  const counts = countsByCourse[courseId] ?? cacheByCourse.get(courseId) ?? {};
  return { counts, refresh, adjustCount };
}
