import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerFrame } from '@agentgo/contract-protocol';

export interface Transport {
  readonly name: string;
  send(connectionId: string, frame: ServerFrame): void;
  close(connectionId: string, code?: number, reason?: string): void;
  /** 替换该连接的订阅集合 */
  subscribe(connectionId: string, topics: string[]): void;
  connections(): string[];
}

/** 静态资源挂载点：由静态资源插件注册，传输按最长前缀分发 */
export interface HttpMount {
  readonly prefix: string;
  handle(req: IncomingMessage, res: ServerResponse): void;
}
