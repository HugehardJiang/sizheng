export type VaultRunKind = 'b' | 'g' | 'blue' | 'red' | 'c' | 'bc';

export interface VaultRun {
  t: string;
  k?: VaultRunKind;
}

export interface VaultGuideBlock {
  heading: string;
  lines: string[];
}

export interface VaultGuide {
  title: string;
  subtitle?: string;
  blocks: VaultGuideBlock[];
}

export interface VaultComprehensiveSection {
  id: string;
  title: string;
  paragraphs: VaultRun[][];
}

export interface VaultComprehensiveChapter {
  id: string;
  title: string;
  sections: VaultComprehensiveSection[];
}

export interface VaultPredictedItem {
  id: string;
  number: number;
  title: string;
  tips: string[];
  paragraphs: VaultRun[][];
}

export interface VaultPredictedChapter {
  id: string;
  title: string;
  subtitle?: string;
  items: VaultPredictedItem[];
}

export interface VaultSprintPoint {
  id: string;
  title: string;
  lines: string[];
}

export interface VaultSprintChapter {
  id: string;
  title: string;
  mappingNote?: string;
  points: VaultSprintPoint[];
}

export type VaultBankId = 'vault_pred' | 'vault_sprint' | (string & {});

export interface VaultQuestionOption {
  key: string;
  text: string;
}

export interface VaultQuestion {
  id: string;
  bankId: VaultBankId;
  bankName: string;
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  sectionTitle: string;
  sourceItemId: string;
  examTip?: string;
  type: 'judge' | 'single' | 'multiple';
  number: number;
  stem: string;
  options: VaultQuestionOption[];
  answer: string[];
  answerStr: string;
  explanation?: string;
}

export interface VaultPayload {
  version: 1;
  courseId?: string;
  generatedAt: string;
  guide: VaultGuide;
  comprehensive: VaultComprehensiveChapter[];
  predicted: VaultPredictedChapter[];
  sprint: VaultSprintChapter[];
  predictedQuestions: VaultQuestion[];
  sprintQuestions: VaultQuestion[];
}

export interface VaultEnvelope {
  v: 1;
  alg: string;
  enc: 'gzip';
  iter?: number;
  salt?: string;
  iv: string;
  mac: string;
  ct: string;
}
