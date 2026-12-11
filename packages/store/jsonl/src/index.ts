import { createReadStream } from 'node:fs';
import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Plugin, KernelConfig } from '@agentgo/core';
import type { ListOptions, Store } from '@agentgo/contract-store';

const COLLECTION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

class JsonlStore implements Store {
  readonly id = 'store';
  private readonly root: string;
  private readonly cache = new Map<string, Map<string, unknown>>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(root: string) {
    this.root = root;
  }

  async get<T>(collection: string, key: string): Promise<T | undefined> {
    return (await this.snapshot(collection)).get(key) as T | undefined;
  }

  async put<T>(collection: string, key: string, value: T): Promise<void> {
    const entries = await this.snapshot(collection);
    entries.set(key, value);
    await this.flush(collection, entries);
  }

  async delete(collection: string, key: string): Promise<void> {
    const entries = await this.snapshot(collection);
    if (!entries.delete(key)) return;
    await this.flush(collection, entries);
  }

  async list<T>(
    collection: string,
    options?: ListOptions,
  ): Promise<{ items: Array<{ key: string; value: T }>; cursor?: string }> {
    const entries = await this.snapshot(collection);
    const keys = [...entries.keys()]
      .sort()
      .filter((key) => !options?.prefix || key.startsWith(options.prefix));
    const limit = options?.limit ?? 100;
    const start = options?.cursor ? keys.findIndex((key) => key > options.cursor!) : 0;
    const from = start < 0 ? keys.length : start;
    const page = keys.slice(from, from + limit).map((key) => ({ key, value: entries.get(key) as T }));
    const last = page.at(-1)?.key;
    return from + limit < keys.length && last !== undefined ? { items: page, cursor: last } : { items: page };
  }

  async append(collection: string, record: unknown): Promise<void> {
    const path = this.logPath(collection);
    await mkdir(dirname(path), { recursive: true });
    await this.serialized(path, () => appendFile(path, `${JSON.stringify(record)}\n`, 'utf8'));
  }

  async *read(collection: string, options?: ListOptions): AsyncIterable<unknown> {
    const path = this.logPath(collection);
    if (!(await stat(path).catch(() => undefined))) return;
    const skip = options?.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0;
    const limit = options?.limit ?? Number.POSITIVE_INFINITY;

    const stream = createReadStream(path, { encoding: 'utf8' });
    stream.on('error', () => undefined);
    const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });

    let seen = 0;
    let yielded = 0;
    for await (const line of lines) {
      if (!line.trim()) continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      seen += 1;
      if (seen <= skip) continue;
      if (options?.prefix && !hasKeyPrefix(record, options.prefix)) continue;
      yield record;
      yielded += 1;
      if (yielded >= limit) break;
    }
    lines.close();
    stream.destroy();
  }

  private async snapshot(collection: string): Promise<Map<string, unknown>> {
    const cached = this.cache.get(collection);
    if (cached) return cached;

    const path = this.kvPath(collection);
    const raw = await readFile(path, 'utf8').catch(() => undefined);
    const entries = new Map<string, unknown>();
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) entries.set(key, value);
    }
    this.cache.set(collection, entries);
    return entries;
  }

  private async flush(collection: string, entries: Map<string, unknown>): Promise<void> {
    const path = this.kvPath(collection);
    await mkdir(dirname(path), { recursive: true });
    const body = JSON.stringify(Object.fromEntries(entries), null, 2);
    await this.serialized(path, async () => {
      const temporary = `${path}.tmp`;
      await writeFile(temporary, `${body}\n`, 'utf8');
      await rename(temporary, path);
    });
  }

  private kvPath(collection: string): string {
    return join(this.root, `${checkCollection(collection)}.json`);
  }

  private logPath(collection: string): string {
    return join(this.root, `${checkCollection(collection)}.jsonl`);
  }

  /** 同一文件的写入串行化，避免快照互相覆盖 */
  private serialized<T>(path: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(path) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.locks.set(
      path,
      next.catch(() => undefined),
    );
    return next;
  }
}

function checkCollection(collection: string): string {
  if (!COLLECTION.test(collection)) {
    throw Object.assign(new Error(`非法集合名: ${collection}`), { code: 'store.bad_collection' });
  }
  return collection;
}

function hasKeyPrefix(record: unknown, prefix: string): boolean {
  return (
    typeof record === 'object' &&
    record !== null &&
    typeof (record as { key?: unknown }).key === 'string' &&
    (record as { key: string }).key.startsWith(prefix)
  );
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/store-jsonl',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'store',
    provides: ['store'],
  },
  activate({ register, use, log }) {
    const config = use<KernelConfig>('config', 'config');
    const store = new JsonlStore(join(config.dataDir, 'store'));
    register<Store>('store', 'store', store);
    log(`存储就绪: ${join(config.dataDir, 'store')}`);
  },
};
