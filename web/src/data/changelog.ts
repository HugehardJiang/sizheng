export type ChangelogTag = '新增' | '优化' | '题库';

export interface ChangelogHighlight {
  tag: ChangelogTag;
  text: string;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  highlights: ChangelogHighlight[];
}

/**
 * 面向同学的累计更新日志（按版本倒序排列，只保留历史、永不删除旧条目）。
 * 严禁写入管理后台、数据库运维、部署向导等仅管理员可见的内容。
 */
export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    version: '1.13.2',
    date: '2027-01-02',
    title: '错题复习支持按题库全局筛选',
    highlights: [
      {
        tag: '新增',
        text: '「错题复习」顶部新增全局题库筛选器（支持按科目自动记忆），切换单库后立即覆盖整个复习模块：待攻克与已掌握错题列表、薄弱小节诊断、考前红榜、艾宾浩斯到期复习、多选/判断/易错榜专项突击、收藏夹以及全部重刷做题页面。',
      },
      {
        tag: '优化',
        text: '进入复习刷题页面后顶部同样保留题库范围切换条，可随时切换题库或一键恢复「全部题库」，且支持精选库等虚拟题库完整识别。',
      },
    ],
  },
  {
    version: '1.13.1',
    date: '2027-01-02',
    title: '马原新增「核心母题·210精编」新题库',
    highlights: [
      {
        tag: '题库',
        text: '马原新增「核心母题·210精编」题库（155 单选 + 55 多选，共 210 题），覆盖导论至第六章（考纲第一、二节）核心考点，全部采用教材原文挖空、定义对位与易混概念切分题型。',
      },
      {
        tag: '题库',
        text: '每道题目均配备【教材原话】+【四项对位】+【防混排雷】深度解析，并自动关联对应小节背诵要点；可在左侧目录切换单库按节精刷，也可在全真模考大厅直接选择该题库进行 40 单 + 10 多仿真模考。',
      },
    ],
  },
  {
    version: '1.13.0',
    date: '2026-12-31',
    title: '新增全局「选项乱序」防位置记忆模式',
    highlights: [
      {
        tag: '新增',
        text: '刷题、错题本、收藏夹、冲刺资料与全真模考均新增全局同步的「选项乱序」开关（默认关闭，开启后跨模块自动记忆）。每次开启或重新开始练习/模考会自动重排单选与多选选项，避免靠固定位置记忆答案。',
      },
      {
        tag: '优化',
        text: '智能识别逻辑依赖：判断题、含字母引用（如「A和B」「A项正确」）及「前两项」的题目自动保持原序；结尾为「以上都是 / 以上都不是 / 全选」的题目会将其固定在末尾，仅打乱前面选项。',
      },
      {
        tag: '优化',
        text: '提交判分或揭晓答案前绝不泄露原题字母；作答后会在选项旁柔和标注「原 X」并在解析与答题统计中同步对应显示字母与原题字母；模考逐题复盘同时列出你所选的选项原文，错题纠错弹窗也清晰标注原题编号。',
      },
    ],
  },
  {
    version: '1.12.1',
    date: '2026-12-31',
    title: '云同步防丢、多标签页合并与模考榜公平性升级',
    highlights: [
      {
        tag: '优化',
        text: '加固离线退出保护：断网退出时立即隐藏本机内容并在联网后自动完成注销；未上传的本地进度按账号安全封存，本账号重新登录后自动续传，其他账号不可读取。',
      },
      {
        tag: '优化',
        text: '修复多标签页交替刷题互相覆盖的问题，并为重度用户的首次全量云同步启用自动分片上传；超长单节笔记（>128 KiB）会在保存前提前提醒并避免静默丢弃。',
      },
      {
        tag: '优化',
        text: '全真模考期间从全局搜题、快刷、冲刺入口跳转统一弹出离开确认；排行榜切换或退出账号后立即清空旧视图，模考榜统一按百分制折算并仅统计 ≥30 题试卷以保证公平。',
      },
    ],
  },
  {
    version: '1.12.0',
    date: '2026-12-31',
    title: '新增可选互惠刷题排行榜',
    highlights: [
      {
        tag: '新增',
        text: '顶部导航新增「排行榜」入口，采用严格互惠隐私机制：默认不加入，只有自愿加入的同学才能看到榜单与彼此数据；不加入则完全隐身，别人看不到你的数据，你也看不到他人数据。',
      },
      {
        tag: '新增',
        text: '支持「马原 / 习概 / 全科总榜」与「刷题榜 / 掌握榜 / 精准榜（满 50 题入榜）/ 模考榜」多维度排名，随时可一键退出并立即从全站榜单移除。',
      },
    ],
  },
  {
    version: '1.11.3',
    date: '2026-12-29',
    title: '挖空自测支持二次点击重新遮挡默背',
    highlights: [
      {
        tag: '优化',
        text: '在「背诵要点」与「冲刺资料」开启挖空模糊模式后，点击已揭晓的关键词可随时重新变回粒子遮罩，方便看懂记忆后再次挡住进行默写自测（拖选复制文字时不会误触发遮挡）。',
      },
    ],
  },
  {
    version: '1.11.2',
    date: '2026-12-26',
    title: '马原模考默认 40 单 + 10 多，支持自由定制卷面',
    highlights: [
      {
        tag: '优化',
        text: '马原全真模考默认题型贴合期末考纲调整为 40 道单选（2 分/题）+ 10 道多选（2 分/题），满分 100 分，时长 30 分钟。',
      },
      {
        tag: '新增',
        text: '全真模考大厅新增「题量与时长」自定义设置（按科目自动记忆），支持一键切换考纲默认、多选强化（20单+20多）、纯多选冲刺（0单+30多）等预设或手动微调单选/多选题数与考试时长，方便定向刷透未做多选题。',
      },
      {
        tag: '优化',
        text: '模考答题卡与成绩复盘同步适配任意自定义题量，按实际单选/多选题号区间动态分组展示。',
      },
    ],
  },
  {
    version: '1.11.1',
    date: '2026-12-26',
    title: '马原与习概题库集中勘误及粘连错题修复',
    highlights: [
      {
        tag: '题库',
        text: '将近期已核实的 24 处马原与习概题目勘误（含答案更正、选项错字与权威解析补充）全量合入离线基础题库，离线刷题也能直接获取最新标准版本。',
      },
      {
        tag: '题库',
        text: '全面排查并修复习概题库中 8 道原题解析粘连导致的重复选项与串题答案错误（含导论「十四个坚持」基本方略、第一章、第八章、第九章、第十六章与第十七章相关题目）。',
      },
    ],
  },
  {
    version: '1.11.0',
    date: '2026-12-25',
    title: '限定节日氛围装扮与互动彩蛋',
    highlights: [
      {
        tag: '新增',
        text: '新增可按需开启的圣诞「暖灯飘雪」与 2027 元旦「烟花启新程」限定节日装扮，开启时自动展现顶部饰带与轻盈粒子动效。',
      },
      {
        tag: '新增',
        text: '右下角限定彩蛋支持互动摇雪、放烟花与抽取专属思政备考祝福 / 2027 上岸签；元旦主题内含实时倒计时。',
      },
      {
        tag: '优化',
        text: '节日装扮完全独立按需加载，默认关闭时不占用额外流量；同学可随时暂停粒子动效或暂时隐藏装扮，全真模考期间也会自动暂停，保证专注作答。',
      },
    ],
  },
  {
    version: '1.10.2',
    date: '2026-12-22',
    title: '顶部导航排布与窄屏滑块框优化',
    highlights: [
      {
        tag: '优化',
        text: '桌面端顶部导航栏将液态模式切换胶囊移至科目选择器右侧靠左排布，整体视觉更紧凑协调。',
      },
      {
        tag: '优化',
        text: '修复窄屏与手机端横向滑动选项卡时外层胶囊底框随内容移出屏幕或被截断的显示问题，滑动时自动聚焦当前选中项。',
      },
    ],
  },
  {
    version: '1.10.1',
    date: '2026-12-22',
    title: '导航亮色适配与交互细节全站统一',
    highlights: [
      {
        tag: '优化',
        text: '液态胶囊导航栏在亮色模式下适配为「白底黑块」清爽风格，暗色模式保持深底白块高对比显示。',
      },
      {
        tag: '优化',
        text: '题库选择、错题章节筛选与笔记小节选择全面升级为形态展开菜单（Share Sheet），展开即可清晰浏览各套题库说明与题量；模考大厅、模考复盘与错题本内全部选项卡统一升级为悬浮弹性按钮组。',
      },
      {
        tag: '优化',
        text: '修复悬浮弹性按钮组选中滑块纵向偏移、液态导航展开抖动及 OTP 输入校验摇晃时焦点偶发丢失等显示细节。',
      },
    ],
  },
  {
    version: '1.10.0',
    date: '2026-12-22',
    title: '全新弹性交互动效与导航升级',
    highlights: [
      {
        tag: '优化',
        text: '主导航升级为「液态胶囊栏（Liquid Tab Bar）」，支持滑动光晕跟随、当前标签平滑展开与错题角标弹跳动效，手机与桌面端均更清晰易点。',
      },
      {
        tag: '优化',
        text: '科目切换升级为「形态展开菜单（Share Sheet）」，点击顶部科目胶囊即可优雅展开查看马原 / 习概全称、快捷键与机考倒计时，同时释放手机端顶部栏空间。',
      },
      {
        tag: '优化',
        text: '全站选项卡切换升级为「悬浮弹性按钮组（Floating Button Group）」，支持悬停预览与双速弹性拉伸跟随动效。',
      },
      {
        tag: '优化',
        text: '6 位同步码与 8 位冲刺口令输入全面升级为全新「OTP 胶囊输入框」，支持逐格滑移聚焦框、粘贴逐字落入、校验折叠与绿色通过反馈，冲刺口令同时保留其他长度自由输入无缝切换。',
      },
    ],
  },
  {
    version: '1.9.0',
    date: '2026-12-22',
    title: '模考计时防误退与数据同步加固',
    highlights: [
      {
        tag: '优化',
        text: '优化全真模考倒计时机制，彻底解决切题时倒计时偶发停顿的问题；考试进行中切换页面、科目或刷新浏览器时新增确认提醒，避免误触丢卷。',
      },
      {
        tag: '优化',
        text: '完善进度备份与恢复体验：导出 JSON 现完整包含双科自定义笔记，通过备份文件或 6 位同步码恢复进度后将自动排队上传云端。',
      },
      {
        tag: '优化',
        text: '加强退出登录与多账号切换时的本地进度及私密资料隔离，并改善浏览器缓存满载时的本地进度合并一致性。',
      },
    ],
  },
  {
    version: '1.8.1',
    date: '2026-12-21',
    title: '章节屏蔽细化到小节',
    highlights: [
      {
        tag: '优化',
        text: '考试范围屏蔽支持精确到「节」：在章节目录每一节及模考大厅「按节细选」中均可单独屏蔽或恢复具体小节，整章支持三态联动（全选 / 部分屏蔽 / 整章屏蔽）并自动云同步。',
      },
    ],
  },
  {
    version: '1.8.0',
    date: '2026-12-21',
    title: '章节屏蔽、错题一键掌握与更新日志',
    highlights: [
      {
        tag: '新增',
        text: '章节范围屏蔽：支持按科目屏蔽不考章节，全真模考组卷、3 分钟智能快刷、错题复习与目录进度自动跳过已屏蔽章节，登录后支持多端云同步。',
      },
      {
        tag: '新增',
        text: '错题一键标为已掌握：刷题与错题重刷页题干顶部、答题解析区及错题列表卡片均支持一键标为「已掌握」（仍保留在历史错题档案中，随时可复盘）。',
      },
      {
        tag: '新增',
        text: '累计更新日志弹窗：每次版本更新后自动弹出一次，累计保留历史版本记录，隔几个版本回来也能一眼看清新增变化；随时可点击页脚版本号再次查看。',
      },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-12-21',
    title: '全尺寸自适应顶部栏',
    highlights: [
      {
        tag: '优化',
        text: '重构平板与半屏桌面端的顶部导航布局，彻底解决中等宽度下导航重叠与按钮裁切问题，机考倒计时常驻可见。',
      },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-12-21',
    title: '马原哲学题库与要点全面核校',
    highlights: [
      {
        tag: '题库',
        text: '全面审查马原导论至第三章 1,219 道题，批量修正 125 道题的错答、跨库冲突、重复选项、错别字与串题解析，同步订正 10 处背诵要点与口诀。',
      },
    ],
  },
  {
    version: '1.5.2',
    date: '2026-12-21',
    title: '关键词护眼高亮配色',
    highlights: [
      {
        tag: '新增',
        text: '背诵要点、挖空自测与解析支持 5 套高对比度关键词高亮预设（暖黄荧光笔、薄荷绿、晴空蓝、柔玫粉、黑白极简），缓解长时间刷题视觉疲劳。',
      },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-12-21',
    title: '我的纠错进度追踪',
    highlights: [
      {
        tag: '新增',
        text: '提交错题报错后，处理结果（采纳修复 / 回复说明）自动在顶部横幅与账号抽屉提醒，支持「我的反馈」列表查看并一键重刷已修正题目。',
      },
    ],
  },
  {
    version: '1.4.0',
    date: '2026-12-20',
    title: '题目讨论与错题投票',
    highlights: [
      {
        tag: '新增',
        text: '答完题后可查看或发表本题讨论、对已有错题反馈投票赞成/反对、举报不良评论，共同维护清爽学习氛围。',
      },
      {
        tag: '优化',
        text: '从旧版马原 / 习概 6 位同步码或备份迁入进度后，支持一键注册登录开启跨设备云同步。',
      },
    ],
  },
  {
    version: '1.3.0',
    date: '2026-12-20',
    title: '移动端体验重构',
    highlights: [
      {
        tag: '优化',
        text: '精简手机端顶栏，新增底部「学习控制中心」抽屉与拇指友好型底部刷题操作栏。',
      },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-12-20',
    title: '马原 + 习概统一备考平台上线',
    highlights: [
      {
        tag: '新增',
        text: '合并马原与习概为一站式离线优先备考平台，支持账号多端实时云同步、全真 30 分钟分层模考、艾宾浩斯智能错题本与 ⌘K 全局搜题。',
      },
    ],
  },
];

export const CURRENT_APP_VERSION: string = (
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__
    ? __APP_VERSION__
    : CHANGELOG_ENTRIES[0].version
)
  .trim()
  .replace(/^v/i, '');

export const LAST_SEEN_CHANGELOG_KEY = 'sizheng_v1_last_seen_changelog_version';

function parseSemverParts(version: string): [number, number, number] {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0] ?? '';
  const parts = cleaned.split('.').map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function loadLastSeenChangelogVersion(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_SEEN_CHANGELOG_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveLastSeenChangelogVersion(version: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_SEEN_CHANGELOG_KEY, version.trim().replace(/^v/i, ''));
  } catch {
    // ignore storage errors in private mode
  }
}

export function isChangelogEntryNew(
  entryVersion: string,
  lastSeenVersion: string | null,
  isFirstEntry: boolean,
): boolean {
  if (!lastSeenVersion) return isFirstEntry;
  return compareSemver(entryVersion, lastSeenVersion) > 0;
}
