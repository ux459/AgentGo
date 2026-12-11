export interface BusEvent {
  seq: number;
  /** 发布方命名空间 */
  plugin: string;
  topic: string;
  data: unknown;
  ts: number;
}

export interface Bus {
  readonly id: string;
  /** topic 必须等于发布方命名空间或以 `命名空间.` 开头 */
  publish(publisher: string, topic: string, data: unknown): BusEvent;
  subscribe(pattern: string, handler: (event: BusEvent) => void): () => void;
  /** seq > since 的缓冲事件；起点早于缓冲起点或大于 lastSeq 时返回 undefined（需要重同步） */
  replay(since: number): BusEvent[] | undefined;
  lastSeq(): number;
}

/** 精确匹配、`前缀.*`、`*` */
export function matchesTopic(pattern: string, topic: string): boolean {
  if (pattern === '*' || pattern === topic) return true;
  if (!pattern.endsWith('.*')) return false;
  return topic.startsWith(pattern.slice(0, -1));
}
