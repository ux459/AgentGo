import type { JsonSchema } from '@agentgo/contract-tool';

export interface ModelInfo {
  id: string;
  displayName?: string;
  contextWindow?: number;
  supportsThinking: boolean;
  supportsTools: boolean;
}

export type StopReason = 'end_turn' | 'max_tokens' | 'tool_use' | 'refusal';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface ModelMessage {
  role: 'user' | 'assistant';
  content: ContentBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  input: JsonSchema;
}

export interface ModelRequest {
  model: string;
  system?: string;
  messages: ModelMessage[];
  tools?: ToolSpec[];
  thinking?: boolean;
  maxTokens?: number;
}

export type ModelEvent =
  | { type: 'message_start'; model: string }
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; thinking: string }
  /** 思考块结束；带签名时内核原样回传给 provider */
  | { type: 'thinking_stop'; signature?: string }
  /** 原子下发：携带完整 input，不使用增量 JSON */
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'message_stop'; stopReason: StopReason };

export interface Provider {
  readonly id: string;
  listModels(): Promise<ModelInfo[]>;
  stream(request: ModelRequest, ctx: { signal: AbortSignal }): AsyncIterable<ModelEvent>;
}
