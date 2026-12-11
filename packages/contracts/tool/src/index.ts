import type { Principal } from '@agentgo/contract-auth';

export type Effect = 'read' | 'edit' | 'exec' | 'network' | 'host';
export type PreviewKind = 'diff' | 'command' | 'text' | 'none';

export interface JsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolContext {
  /** 会话工作区根目录；相对路径以它为基准 */
  workspace: string;
  signal: AbortSignal;
  /** 长任务进度，进事件流 */
  emit(progress: { message: string; percent?: number }): void;
  principal?: Principal;
}

export interface ToolResult {
  ok: boolean;
  output?: string;
  failure?: { code: string; message: string };
  artifacts?: Array<{ kind: 'file' | 'change' | 'url'; ref: string }>;
}

export interface Tool {
  /** 工具名，等于插件命名空间 */
  name: string;
  description: string;
  input: JsonSchema;
  /** 副作用档，permission 与 approval 只按它判定，不写死工具名 */
  effects: Effect[];
  /** 审批预览类型 */
  preview: PreviewKind;
  /** safe：可与同类并行；exclusive：独占工作区 */
  concurrency: 'safe' | 'exclusive';
  run(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}
