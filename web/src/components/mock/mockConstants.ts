import type { CourseMockConfig } from '../../courses/registry';
import type { BankMeta } from '../../types';
import {
  MOCK_MULTIPLE_TARGET,
  MOCK_SINGLE_TARGET,
  type MockExamSource,
} from '../../utils/examGenerator';

export interface MockSourceOption {
  id: MockExamSource;
  label: string;
  badge?: string;
}

export function getMockSourceOptions(
  banks: readonly BankMeta[],
  mockConfig?: CourseMockConfig,
): MockSourceOption[] {
  const singleTarget = mockConfig?.singleTarget ?? MOCK_SINGLE_TARGET;
  const multipleTarget = mockConfig?.multipleTarget ?? MOCK_MULTIPLE_TARGET;
  const recommended = new Set(mockConfig?.recommendedBankIds ?? []);
  const newBadges = new Set(mockConfig?.newBadgeBankIds ?? []);
  const allDedupRecommended = (mockConfig?.defaultSource ?? 'all_dedup') === 'all_dedup';

  const optionsMap = new Map<string, MockSourceOption>();
  optionsMap.set('all_dedup', {
    id: 'all_dedup',
    label: allDedupRecommended ? '全库合并去重 (推荐)' : '全库合并去重',
  });

  for (const bank of banks) {
    if (bank.singleCount >= singleTarget && bank.multipleCount >= multipleTarget) {
      const isRec = recommended.has(bank.id);
      const isNew =
        newBadges.has(bank.id) ||
        bank.isCurated ||
        bank.virtualOnly ||
        bank.id.endsWith(':jingxuan') ||
        bank.id.endsWith(':curated') ||
        bank.id === 'jingxuan' ||
        bank.id === 'curated';
      optionsMap.set(bank.id, {
        id: bank.id,
        label: isRec ? `${bank.name} (推荐)` : bank.name,
        badge: isNew ? '新' : undefined,
      });
    }
  }

  const ordered: MockSourceOption[] = [];
  const added = new Set<string>();
  for (const id of mockConfig?.preferredSourceOrder ?? ['all_dedup']) {
    const opt = optionsMap.get(id);
    if (opt) {
      ordered.push(opt);
      added.add(id);
    }
  }
  for (const opt of optionsMap.values()) {
    if (!added.has(opt.id)) {
      ordered.push(opt);
    }
  }
  return ordered;
}

export function formatCountdown(sec: number): string {
  const s = Math.max(0, sec);
  const mm = Math.floor(s / 60)
    .toString()
    .padStart(2, '0');
  const ss = (s % 60).toString().padStart(2, '0');
  return `${mm}:${ss}`;
}
