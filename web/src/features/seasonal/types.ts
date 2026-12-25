export type SeasonalTheme = 'none' | 'christmas' | 'newyear2027';

export function normalizeSeasonalTheme(raw: unknown): SeasonalTheme {
  if (typeof raw !== 'string') return 'none';
  const v = raw.trim().toLowerCase();
  if (v === 'christmas' || v === 'newyear2027') return v;
  return 'none';
}

export interface SeasonalThemeOption {
  id: SeasonalTheme;
  title: string;
  subtitle: string;
  badge: string;
  previewColors: [string, string, string];
}

export const SEASONAL_THEME_OPTIONS: readonly SeasonalThemeOption[] = [
  {
    id: 'none',
    title: '关闭（默认纯净版）',
    subtitle: '零节日脚本、零画布、零样式注入，保持极简备考界面',
    badge: '默认',
    previewColors: ['#09090b', '#71717a', '#f4f4f5'],
  },
  {
    id: 'christmas',
    title: '圣诞限定 · 暖灯飘雪',
    subtitle: '顶部松枝暖灯花环、轻柔飘雪画布与可摇雪圣诞祝福球',
    badge: 'Christmas',
    previewColors: ['#14532d', '#b91c1c', '#f59e0b'],
  },
  {
    id: 'newyear2027',
    title: '2027 元旦限定 · 烟花启新程',
    subtitle: '顶部红金灯笼丝带、可交互 2027 烟花画布与思政上岸签',
    badge: '2027',
    previewColors: ['#b91c1c', '#d97706', '#fde68a'],
  },
];
