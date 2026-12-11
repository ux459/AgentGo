import type { ContentBlock } from '@agentgo/contract-provider';

export interface Session {
  /** ses_<ulid> */
  id: string;
  title: string;
  workspace: string;
  /** 当前模式（见 contract-mode），缺省为 chat */
  mode: string;
  createdAt: number;
  updatedAt: number;
}

export interface SessionInput {
  title?: string;
  workspace?: string;
  mode?: string;
}

export interface SessionPatch {
  title?: string;
  workspace?: string;
  mode?: string;
}

export interface SessionStore {
  readonly id: string;
  create(input?: SessionInput): Promise<Session>;
  get(id: string): Promise<Session | undefined>;
  list(): Promise<Session[]>;
  update(id: string, patch: SessionPatch): Promise<Session>;
  delete(id: string): Promise<void>;
}

/** 工具结果块可以额外携带它产生的变更集 id */
export type ToolResultBlock = {
  type: 'tool_result';
  toolUseId: string;
  content: string;
  isError?: boolean;
  changeIds?: string[];
};

export type SessionBlock = ContentBlock | ToolResultBlock;

export interface Message {
  /** msg_<ulid> */
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: SessionBlock[];
  runId?: string;
  ts: number;
}

export interface MessageInput {
  id?: string;
  role: 'user' | 'assistant';
  content: SessionBlock[];
  runId?: string;
}

export interface HistoryPage {
  items: Message[];
  /** 下一页游标；没有更多时缺省 */
  cursor?: string;
}

export interface History {
  readonly id: string;
  append(sessionId: string, input: MessageInput): Promise<Message>;
  /** 按时间正序分页 */
  list(sessionId: string, options?: { limit?: number; cursor?: string }): Promise<HistoryPage>;
}

export interface LeaseHolder {
  sessionId: string;
  connectionId: string;
  since: number;
}

/** 会话单写者租约：同一会话同一时刻只有一个控制端 */
export interface Lease {
  readonly id: string;
  acquire(sessionId: string, connectionId: string, options?: { force?: boolean }): Promise<LeaseHolder>;
  release(sessionId: string, connectionId: string): Promise<void>;
  holder(sessionId: string): LeaseHolder | undefined;
  /** 断言 connectionId 是控制端；无连接（内核内部调用）视为通过；否则抛 session.lease_required */
  assert(sessionId: string, connectionId?: string): void;
}
