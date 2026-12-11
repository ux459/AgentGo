export interface ListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
}

export interface Store {
  readonly id: string;
  /** 键值型 */
  get<T>(collection: string, key: string): Promise<T | undefined>;
  put<T>(collection: string, key: string, value: T): Promise<void>;
  delete(collection: string, key: string): Promise<void>;
  list<T>(
    collection: string,
    options?: ListOptions,
  ): Promise<{ items: Array<{ key: string; value: T }>; cursor?: string }>;
  /** 日志型：追加与顺序读取 */
  append(collection: string, record: unknown): Promise<void>;
  read(collection: string, options?: ListOptions): AsyncIterable<unknown>;
}
