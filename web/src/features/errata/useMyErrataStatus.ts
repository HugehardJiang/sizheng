import { useCallback, useEffect, useMemo, useState } from 'react';
import { type ErrataReportDTO, fetchMyErrataReports } from '../../api';

const STORAGE_PREFIX = 'sizheng_errata_seen_v1:';

function readSeenAt(userId: number): number {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${userId}`);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeSeenAt(userId: number, tsMs: number): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${userId}`, String(tsMs));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function reportEventTime(rep: ErrataReportDTO): number {
  return rep.resolvedAt && rep.resolvedAt > 0 ? rep.resolvedAt : rep.createdAt;
}

export interface MyErrataStatusState {
  reports: ErrataReportDTO[];
  adoptedCount: number;
  totalAgrees: number;
  unreadReports: ErrataReportDTO[];
  unreadIds: Set<number>;
  unreadAdoptedCount: number;
  markAllSeen: () => void;
  refresh: () => void;
}

/**
 * Fetches the logged-in user's errata reports and tracks unread resolution updates
 * so the app can proactively notify contributors instead of hiding outcomes.
 */
export function useMyErrataStatus(userId: number | null): MyErrataStatusState {
  const [reports, setReports] = useState<ErrataReportDTO[]>([]);
  const [seenAtByUser, setSeenAtByUser] = useState<Record<number, number>>({});
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    fetchMyErrataReports(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setReports(res.reports ?? []);
        }
      })
      .catch(() => {
        // Silent background check; drawer handles explicit errors
      });
    return () => controller.abort();
  }, [userId, nonce]);

  const effectiveReports = useMemo(() => (userId ? reports : []), [userId, reports]);

  const lastSeenAt = useMemo(() => {
    if (!userId) return 0;
    return seenAtByUser[userId] ?? readSeenAt(userId);
  }, [userId, seenAtByUser]);

  const { adoptedCount, totalAgrees, unreadReports, unreadIds, unreadAdoptedCount } = useMemo(() => {
    let adopted = 0;
    let agrees = 0;
    const unread: ErrataReportDTO[] = [];
    const ids = new Set<number>();
    let unreadAdopted = 0;

    for (const rep of effectiveReports) {
      if (rep.status === 'resolved_patched') adopted++;
      agrees += rep.agreeCount ?? 0;
      if (rep.status !== 'open' && reportEventTime(rep) > lastSeenAt) {
        unread.push(rep);
        ids.add(rep.id);
        if (rep.status === 'resolved_patched') unreadAdopted++;
      }
    }
    return {
      adoptedCount: adopted,
      totalAgrees: agrees,
      unreadReports: unread,
      unreadIds: ids,
      unreadAdoptedCount: unreadAdopted,
    };
  }, [effectiveReports, lastSeenAt]);

  const markAllSeen = useCallback(() => {
    if (!userId) return;
    let maxTs = Date.now();
    for (const rep of effectiveReports) {
      if (rep.status !== 'open') {
        const t = reportEventTime(rep);
        if (t > maxTs) maxTs = t;
      }
    }
    writeSeenAt(userId, maxTs);
    setSeenAtByUser((prev) => ({ ...prev, [userId]: maxTs }));
  }, [userId, effectiveReports]);

  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  return {
    reports: effectiveReports,
    adoptedCount,
    totalAgrees,
    unreadReports,
    unreadIds,
    unreadAdoptedCount,
    markAllSeen,
    refresh,
  };
}
