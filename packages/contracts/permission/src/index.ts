import type { Principal } from '@agentgo/contract-auth';
import type { Effect, PreviewKind } from '@agentgo/contract-tool';

export type Decision = 'allow' | 'ask' | 'deny';

export interface PermissionPolicy {
  defaults: Record<Effect, Decision>;
  /** 按工具名覆盖 */
  tools: Record<string, Decision>;
}

export interface PermissionQuery {
  tool: string;
  effects: Effect[];
  workspace: string;
  /** 本次调用会碰到的路径；越出工作区即拒绝 */
  paths?: string[];
  principal?: Principal;
  sessionId?: string;
  /** 模式策略给出的分档，覆盖 defaults */
  mode?: Partial<Record<Effect, Decision>>;
}

export interface PermissionVerdict {
  decision: Decision;
  /** 判定依据，例如 permission.outside_workspace */
  reason?: string;
}

export interface Permission {
  readonly id: string;
  get(): Promise<PermissionPolicy>;
  set(policy: PermissionPolicy): Promise<void>;
  decide(query: PermissionQuery): Promise<PermissionVerdict>;
  /** 审批通过后登记放行：session 只在本会话有效，always 写入策略 */
  grant(input: { scope: 'session' | 'always'; tool: string; sessionId?: string }): Promise<void>;
  revokeSession(sessionId: string): Promise<void>;
}

export interface ApprovalPreview {
  kind: PreviewKind;
  content: string;
}

export type ApprovalKind = 'permission' | 'question';

export interface ApprovalRequestInput {
  sessionId: string;
  runId?: string;
  callId?: string;
  agentId?: string;
  tool: string;
  input: unknown;
  effects: Effect[];
  preview: ApprovalPreview;
  kind?: ApprovalKind;
  risk?: 'low' | 'medium' | 'high';
}

export interface ApprovalRequest extends ApprovalRequestInput {
  /** apr_<ulid> */
  approvalId: string;
  kind: ApprovalKind;
  createdAt: number;
  expiresAt: number;
}

export type ApprovalScope = 'once' | 'session' | 'always';

export interface ApprovalOutcome {
  decision: 'allow' | 'deny';
  scope: ApprovalScope;
  reason?: string;
  /** kind 为 question 时用户的回答 */
  answer?: string;
}

export interface Approval {
  readonly id: string;
  /** 挂起直到决定、超时或 signal 中止；超时与中止一律 deny */
  request(input: ApprovalRequestInput, ctx: { signal: AbortSignal }): Promise<ApprovalOutcome>;
  /** 同一 approvalId 重复决定幂等；冲突决定抛 approval.conflict */
  resolve(
    approvalId: string,
    outcome: ApprovalOutcome,
    ctx: { connectionId?: string; principal?: Principal },
  ): Promise<ApprovalRequest>;
  list(sessionId?: string): Promise<ApprovalRequest[]>;
  cancelForRun(runId: string, reason: string): Promise<void>;
}
