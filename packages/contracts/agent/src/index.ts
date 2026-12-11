import type { Principal } from '@agentgo/contract-auth';
import type { Decision } from '@agentgo/contract-permission';
import type { ContentBlock, ModelMessage } from '@agentgo/contract-provider';
import type { Effect } from '@agentgo/contract-tool';

export interface AgentInstance {
  id: string;
  role: string;
  persona?: string;
  tools: string[];
  model?: string;
  status: 'idle' | 'running' | 'suspended';
}

export interface AgentMessage {
  id: string;
  from: string;
  /** 缺省为频道内广播 */
  to?: string;
  thread: string;
  kind: 'finding' | 'question' | 'dispute' | 'blocker' | 'request' | 'conclusion';
  body: string;
  requiresReply: boolean;
  ts: number;
}

export type RunStatus = 'running' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed';

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  steps: number;
}

export interface RunState {
  /** run_<ulid> */
  id: string;
  sessionId: string;
  status: RunStatus;
  agentId?: string;
  /** 本次运行产出的 assistant 消息 id */
  messageId?: string;
  provider?: string;
  model?: string;
  startedAt: number;
  finishedAt?: number;
  error?: { code: string; message: string };
  usage: RunUsage;
}

export interface RunStartInput {
  sessionId: string;
  /** 用户输入的文本；与 content 二选一 */
  prompt?: string;
  content?: ContentBlock[];
  /** 续跑一次被中断的运行：上下文取自存储 */
  resumeRunId?: string;
  provider?: string;
  model?: string;
  agentId?: string;
}

export interface Run {
  readonly id: string;
  /** 立即返回运行状态；进度走事件流 */
  start(input: RunStartInput, ctx: { principal?: Principal; connectionId?: string }): Promise<RunState>;
  get(runId: string): Promise<RunState | undefined>;
  list(sessionId?: string): Promise<RunState[]>;
  cancel(runId: string, reason?: string): Promise<RunState>;
  /** 该会话是否有运行进行中 */
  active(sessionId: string): boolean;
}

export interface ToolCallInput {
  sessionId: string;
  runId: string;
  callId: string;
  agentId?: string;
  tool: string;
  input: unknown;
  principal?: Principal;
  signal: AbortSignal;
  /** 模式策略给出的副作用分档 */
  mode?: Partial<Record<Effect, Decision>>;
}

export interface ToolCallOutcome {
  ok: boolean;
  /** 回填给模型的文本，已截断 */
  output: string;
  changeIds?: string[];
  /** 审批超时：运行以 cancelled 收尾 */
  timedOut?: boolean;
}

export interface Dispatch {
  readonly id: string;
  call(input: ToolCallInput): Promise<ToolCallOutcome>;
}

export interface ContextInput {
  sessionId: string;
  system?: string;
  /** 保留最近多少轮；缺省不压缩 */
  keepRounds?: number;
  summarize: boolean;
}

export interface BuiltContext {
  system?: string;
  messages: ModelMessage[];
  compacted: boolean;
  /** 被压缩掉的消息条数 */
  dropped: number;
}

export interface Context {
  readonly id: string;
  build(input: ContextInput): Promise<BuiltContext>;
}

export interface BudgetPolicy {
  run: { maxTokens: number; maxToolCalls: number };
  agent: { maxTokens: number };
  global: { maxTokens: number; maxConcurrentRuns: number };
}

export interface BudgetUsage {
  run: Record<string, { inputTokens: number; outputTokens: number; toolCalls: number }>;
  agent: Record<string, { inputTokens: number; outputTokens: number }>;
  global: { inputTokens: number; outputTokens: number; activeRuns: number };
}

export interface Budget {
  readonly id: string;
  policy(): Promise<BudgetPolicy>;
  setPolicy(policy: BudgetPolicy): Promise<void>;
  /** 登记一次运行；超过并发上限抛 budget.exhausted */
  acquire(runId: string, agentId?: string): Promise<void>;
  release(runId: string): void;
  /** 记账；任一级超额抛 budget.exhausted */
  consume(runId: string, usage: { inputTokens?: number; outputTokens?: number; toolCalls?: number }): Promise<void>;
  snapshot(): Promise<{ policy: BudgetPolicy; usage: BudgetUsage }>;
}
