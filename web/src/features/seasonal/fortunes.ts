export interface ChristmasBlessing {
  title: string;
  message: string;
  tag: string;
}

export interface NewYearFortune {
  rank: string;
  title: string;
  message: string;
}

export const CHRISTMAS_BLESSINGS: readonly ChristmasBlessing[] = [
  {
    tag: '马原平安夜',
    title: '实践出真知，今晚稳拿分',
    message: '愿你圣诞袜里装满单选全对、多选不漏，辩证法永远一眼看穿命题人套路。',
  },
  {
    tag: '冬日暖灯',
    title: '量变已到临界点',
    message: '你刷过的每一道错题都在悄悄积蓄能量，考场上那一刻，就是漂亮的质变飞跃。',
  },
  {
    tag: '圣诞彩蛋',
    title: '矛盾总有主要方面',
    message: '期末压力只是次要矛盾，你稳稳上岸的实力才是决定事物性质的主要方面。',
  },
  {
    tag: '暖雪寄语',
    title: '拒绝形而上学死记',
    message: '在普遍联系里串起知识点，热可可配背诵要点，今晚效率翻倍还不犯困。',
  },
  {
    tag: '习概心愿',
    title: '守正创新，直击核心',
    message: '愿所有“根本保证”“核心要义”“首要任务”在你眼里都像圣诞星一样闪亮。',
  },
  {
    tag: '平安顺遂',
    title: '考场零陷阱',
    message: '圣诞老人已替你把“绝对化表述”和“偷换主语”统统打包扔进了雪堆。',
  },
  {
    tag: '星光护体',
    title: '否定之否定，越刷越强',
    message: '第一次做错是螺旋的起点，第二次做对是稳固的扬弃，期末考场定是最高点。',
  },
  {
    tag: '松果好运',
    title: '多选题全员归位',
    message: '圣诞铃声一响，ABCDE 该选的都来报到，不该选的一个都不多点。',
  },
  {
    tag: '冬至余温',
    title: '规律站在你这边',
    message: '尊重客观规律，发挥主观能动性——好好睡觉也是备考战略的重要一环。',
  },
  {
    tag: '雪球好运',
    title: '题感在线不掉线',
    message: '祝你做模考像拆圣诞礼物一样顺手，翻一页就是一个会做的老熟人。',
  },
  {
    tag: '圣诞小憩',
    title: '理性认识回归实践',
    message: '背累了就抬头看两秒飘雪，深呼吸一次，再回来把下一节要点拿下。',
  },
  {
    tag: '暖冬必过',
    title: '思政满分在路上',
    message: '愿这盏冬日暖灯陪你稳稳走过期末周，平安夜平安，考试周轻松过关。',
  },
];

export const NEWYEAR_2027_FORTUNES: readonly NewYearFortune[] = [
  {
    rank: '上上签',
    title: '新年第一题，开门红',
    message: '2027 启新程，考场第一道到最后一道，题题顺眼、选项清晰、稳稳落袋。',
  },
  {
    rank: '大吉签',
    title: '多选零漏选，直冲高分',
    message: '新岁吉星照卷面，多选题纠结项一秒辨清，错题本清空指日可待。',
  },
  {
    rank: '鸿运签',
    title: '押中核心高频考点',
    message: '你今晚多看一眼的那句加粗关键词，正是考场上会心一笑的那道原题。',
  },
  {
    rank: '顺遂签',
    title: '思路通透，下笔如流',
    message: '概念不再打架，“根本 / 首要 / 关键 / 落脚点”各归其位，条理分明。',
  },
  {
    rank: '旺考签',
    title: '蒙的全对，会的全稳',
    message: '扎实复习打底，外加 2027 元旦好运 buff，两手抓、两手都要硬。',
  },
  {
    rank: '安稳签',
    title: '心态稳如磐石',
    message: '不慌不躁、不改错正确答案，读完题干再点选项，把每一分牢牢守住。',
  },
  {
    rank: '进阶签',
    title: '错题归零计划达成',
    message: '曾经让你头疼的章节，2027 年一月都将变成你的强项得分点。',
  },
  {
    rank: '锦鲤签',
    title: '卷面顺畅，提前交卷',
    message: '平时刷题积攒的肌肉记忆全面觉醒，留足检查时间，从容微笑交卷。',
  },
  {
    rank: '明朗签',
    title: '一战绩点节节高',
    message: '愿你 2027 的第一份喜报，就是思政期末成绩单上那串漂亮的数字。',
  },
  {
    rank: '元气签',
    title: '睡眠充足，精力满格',
    message: '新的一年拒绝无效熬夜，高效快刷 10 分钟，腾出时间吃顿好的。',
  },
  {
    rank: '澄明签',
    title: '一眼识破干扰项',
    message: '张冠李戴、偷换概念、绝对化用语在你的火眼金睛前无所遁形。',
  },
  {
    rank: '圆满签',
    title: '期末全科稳上岸',
    message: '烟花落幕之时，好运才刚刚开始；祝你 2027 顺遂喜乐、高分通过！',
  },
];

export interface NewYear2027Countdown {
  phase: 'before' | 'celebrating' | 'after';
  days: number;
  hours: number;
  minutes: number;
  label: string;
}

// 2027-01-01 00:00:00 Asia/Shanghai (UTC+8)
export const NEW_YEAR_2027_START_MS = Date.UTC(2026, 11, 31, 16, 0, 0);
// 2027-01-08 00:00:00 Asia/Shanghai (UTC+8)
export const NEW_YEAR_2027_CELEBRATE_END_MS = Date.UTC(2027, 0, 7, 16, 0, 0);

export function getNewYear2027Countdown(nowMs: number): NewYear2027Countdown {
  if (nowMs < NEW_YEAR_2027_START_MS) {
    const diff = NEW_YEAR_2027_START_MS - nowMs;
    const totalMinutes = Math.floor(diff / 60000);
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    const label =
      days > 0
        ? `距 2027 元旦还有 ${days} 天 ${hours} 小时`
        : `距 2027 元旦还有 ${hours} 小时 ${minutes} 分`;
    return { phase: 'before', days, hours, minutes, label };
  }
  if (nowMs < NEW_YEAR_2027_CELEBRATE_END_MS) {
    return {
      phase: 'celebrating',
      days: 0,
      hours: 0,
      minutes: 0,
      label: '2027 元旦快乐 · 新岁启封',
    };
  }
  return {
    phase: 'after',
    days: 0,
    hours: 0,
    minutes: 0,
    label: '2027 启新程 · 期末稳上岸',
  };
}

export function pickNextIndex(current: number, total: number, seed?: number): number {
  if (total <= 1) return 0;
  const r = seed !== undefined ? Math.abs(seed) % (total - 1) : Math.floor(Math.random() * (total - 1));
  const step = 1 + r;
  return (Math.max(0, current) + step) % total;
}
