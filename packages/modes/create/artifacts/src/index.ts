import { open, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { ChangeFile, Changes } from '@agentgo/contract-changes';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, Session, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';

const COLLECTION = 'create.artifacts';
const MAX_PREVIEW_BYTES = 64 * 1024;

interface Snippet {
  id: string;
  sessionId: string;
  title: string;
  content: string;
  language?: string;
  createdAt: number;
}

interface Artifact {
  id: string;
  sessionId: string;
  kind: 'file' | 'snippet';
  title: string;
  path?: string;
  language?: string;
  changeSetId?: string;
  changeKind?: ChangeFile['kind'];
  tool?: string;
  runId?: string;
  additions?: number;
  deletions?: number;
  createdAt: number;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/create-artifacts',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'create.artifacts',
    provides: ['api'],
    requires: ['@agentgo/changes-track', '@agentgo/store-jsonl', '@agentgo/bus', '@agentgo/session'],
    api: {
      methods: [
        {
          name: 'create.artifacts.list',
          description: '会话产出物：变更集里的文件与收藏的代码片段',
          params: { sessionId: 'string' },
          returns: { artifacts: 'Artifact[]' },
        },
        {
          name: 'create.artifacts.preview',
          description: '产出物正文预览',
          params: { sessionId: 'string', artifactId: 'string' },
        },
        {
          name: 'create.artifacts.pin',
          description: '收藏一段代码片段（需要控制端）',
          params: { sessionId: 'string', title: 'string', content: 'string', language: 'string?' },
        },
        {
          name: 'create.artifacts.unpin',
          description: '取消收藏（需要控制端）',
          params: { sessionId: 'string', artifactId: 'string' },
        },
      ],
      events: [
        { topic: 'create.artifacts.pinned', description: '收藏了代码片段' },
        { topic: 'create.artifacts.unpinned', description: '取消了收藏' },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const changes = use<Changes>('changes', 'changes');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    const sessionOf = async (params: unknown): Promise<Session> => {
      const sessionId = requireString(params, 'sessionId');
      const session = await sessions.get(sessionId);
      if (!session) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      return session;
    };

    const assertLease = (sessionId: string, ctx: CallContext): void => {
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
    };

    const snippets = async (sessionId: string): Promise<Snippet[]> => {
      const { items } = await store.list<Snippet>(COLLECTION, { prefix: `${sessionId}:`, limit: 500 });
      return items.map(({ value }) => value);
    };

    const collect = async (sessionId: string): Promise<Artifact[]> => {
      // 同一路径被多次改动时只保留最新一次，产出物列表不重复
      const files = new Map<string, Artifact>();
      for (const changeSet of await changes.list(sessionId)) {
        for (const file of changeSet.files) {
          files.set(`file:${file.path}`, {
            id: `file:${file.path}`,
            sessionId,
            kind: 'file',
            title: file.path,
            path: file.path,
            changeSetId: changeSet.id,
            changeKind: file.kind,
            tool: changeSet.tool,
            runId: changeSet.runId,
            additions: file.additions,
            deletions: file.deletions,
            createdAt: changeSet.createdAt,
          });
        }
      }
      const pinned = (await snippets(sessionId)).map<Artifact>((snippet) => ({
        id: snippet.id,
        sessionId,
        kind: 'snippet',
        title: snippet.title,
        language: snippet.language,
        createdAt: snippet.createdAt,
      }));
      return [...files.values(), ...pinned].sort((a, b) => b.createdAt - a.createdAt);
    };

    register<ApiHandler>('api', 'create.artifacts.list', async (params) => {
      const session = await sessionOf(params);
      return { artifacts: await collect(session.id) };
    });

    register<ApiHandler>('api', 'create.artifacts.preview', async (params) => {
      const session = await sessionOf(params);
      const artifactId = requireString(params, 'artifactId');

      if (!artifactId.startsWith('file:')) {
        const snippet = (await snippets(session.id)).find((entry) => entry.id === artifactId);
        if (!snippet) throw fail('create.artifacts.not_found', `产出物不存在: ${artifactId}`);
        return { artifactId, kind: 'snippet', content: snippet.content, truncated: false };
      }

      const path = artifactId.slice('file:'.length);
      const target = resolve(session.workspace, path);
      if (target !== session.workspace && !target.startsWith(session.workspace + sep)) {
        throw fail('create.artifacts.outside_workspace', `路径越出工作区: ${path}`);
      }
      const info = await stat(target).catch(() => undefined);
      if (!info?.isFile()) {
        return { artifactId, kind: 'file', content: '（文件已不存在）', truncated: false, missing: true };
      }

      const truncated = info.size > MAX_PREVIEW_BYTES;
      const handle = await open(target, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(info.size, MAX_PREVIEW_BYTES));
        await handle.read(buffer, 0, buffer.byteLength, 0);
        if (buffer.includes(0)) {
          return { artifactId, kind: 'file', content: '（二进制文件，无法预览）', truncated: false, binary: true };
        }
        return { artifactId, kind: 'file', content: buffer.toString('utf8'), truncated };
      } finally {
        await handle.close();
      }
    });

    register<ApiHandler>('api', 'create.artifacts.pin', async (params, ctx) => {
      const session = await sessionOf(params);
      assertLease(session.id, ctx);
      const title = requireString(params, 'title').trim();
      const content = requireString(params, 'content');
      if (title === '') throw fail('kernel.bad_request', 'params.title 不能为空');
      const language = isRecord(params) && typeof params.language === 'string' ? params.language : undefined;

      const snippet: Snippet = { id: newId('art'), sessionId: session.id, title, content, language, createdAt: Date.now() };
      await store.put(COLLECTION, `${session.id}:${snippet.id}`, snippet);
      bus.publish('create.artifacts', 'create.artifacts.pinned', { sessionId: session.id, artifactId: snippet.id });
      return { artifact: { ...snippet, kind: 'snippet' as const } };
    });

    register<ApiHandler>('api', 'create.artifacts.unpin', async (params, ctx) => {
      const session = await sessionOf(params);
      assertLease(session.id, ctx);
      const artifactId = requireString(params, 'artifactId');
      const key = `${session.id}:${artifactId}`;
      const snippet = await store.get<Snippet>(COLLECTION, key);
      if (!snippet) throw fail('create.artifacts.not_found', `产出物不存在: ${artifactId}`);
      await store.delete(COLLECTION, key);
      bus.publish('create.artifacts', 'create.artifacts.unpinned', { sessionId: session.id, artifactId });
      return { removed: artifactId };
    });

    log('创造模式产出物就绪：变更文件与代码片段的收集与预览');
  },
};

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
