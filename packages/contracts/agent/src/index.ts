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
