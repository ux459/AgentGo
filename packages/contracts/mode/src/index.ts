import type { Effect } from '@agentgo/contract-tool';

export interface ModePolicy {
  id: string;
  /** 人设与目标提示词 */
  persona: string;
  /** 暴露给模型的工具 */
  tools: { allow?: string[]; deny?: string[] };
  /** 各副作用档的默认权限 */
  permissions: Partial<Record<Effect, 'allow' | 'ask' | 'deny'>>;
  loop: { maxSteps: number; planFirst: boolean; allowSubagents: boolean };
  context: { keepRounds?: number; summarize: boolean };
  /** 模型能力要求 */
  model: { requires: Array<'thinking' | 'tools' | 'long-context'> };
  /** 激活的 UI 插件与布局 */
  ui: { activate: string[]; layout: string };
}

export interface Mode {
  readonly id: string;
  policy(): ModePolicy;
}
