export type TopicLevel = 'basic' | 'intermediate' | 'advanced';

export interface Topic {
  /** top_<ulid> */
  id: string;
  title: string;
  summary?: string;
  level: TopicLevel;
  order: number;
  /** 先修知识点 id */
  prereqs?: string[];
}

export type ProgressStatus = 'new' | 'learning' | 'review' | 'mastered';

export interface ProgressItem {
  topicId: string;
  /** 0..1 */
  mastery: number;
  status: ProgressStatus;
  attempts: number;
  correct: number;
  updatedAt: number;
}

export interface ProgressPatch {
  /** 直接给掌握度；缺省按 correct 增减 */
  mastery?: number;
  status?: ProgressStatus;
  /** 本次作答是否正确；给定时 attempts 加一 */
  correct?: boolean;
}

/** 学习进度能力：由 educate-progress 提供 */
export interface Progress {
  readonly id: string;
  get(sessionId: string): Promise<ProgressItem[]>;
  update(sessionId: string, topicId: string, patch: ProgressPatch): Promise<ProgressItem>;
}

export interface Quiz {
  /** qz_<ulid> */
  id: string;
  sessionId: string;
  topicId: string;
  question: string;
  options?: string[];
  answer: string;
  explanation?: string;
  createdAt: number;
  answeredAt?: number;
  given?: string;
  correct?: boolean;
}

export interface QuizInput {
  topicId: string;
  question: string;
  options?: string[];
  answer: string;
  explanation?: string;
}

export type ExplainLevel = 'intro' | 'standard' | 'deep';

export interface ExplainStep {
  kind: 'question' | 'analogy' | 'example' | 'check';
  text: string;
}

export interface ExplainPlan {
  topic: string;
  level: ExplainLevel;
  steps: ExplainStep[];
  /** 可直接拼进系统提示词的讲解要求 */
  prompt: string;
}

/** 讲解策略能力：由 educate-explain 提供 */
export interface Explain {
  readonly id: string;
  strategy(level: ExplainLevel): string;
  plan(topic: string, level: ExplainLevel): ExplainPlan;
}
