import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { ChangeBlob, ChangeCapture, ChangeFile, ChangeSet, Changes } from '@agentgo/contract-changes';
import type { Approval, Permission } from '@agentgo/contract-permission';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Lease, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';
import { countChanges, unifiedDiff } from '@agentgo/lib-text-diff';

const SETS = 'changes.sets';
const BLOBS = 'changes.files';
/** v0.2.0 引入共享工作区快照后换成快照 id */
const BASE = 'working-tree';
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const CAPTURE_TTL_MS = 10 * 60 * 1000;
const MAX_CAPTURES = 200;
const MAX_PREVIEW_BYTES = 16 * 1024;

interface Pending {
  workspace: string;
  paths: string[];
  /** undefined 表示写入前文件不存在 */
  before: Map<string, string | undefined>;
  createdAt: number;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/changes-track',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'changes',
    provides: ['changes', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'changes.list', description: '变更集列表，按时间正序', returns: { changeSets: 'ChangeSet[]' } },
        { name: 'changes.get', description: '读取变更集及其前后正文', returns: { changeSet: 'ChangeSet', blobs: 'ChangeBlob[]' } },
        { name: 'changes.revert', description: '把变更集反向应用到工作区（需要控制端与 edit 权限）' },
      ],
      events: [
        { topic: 'changes.created', description: '产生变更集' },
        { topic: 'changes.reverted', description: '变更集被回滚' },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');
    const captures = new Map<string, Pending>();

    const purge = (): void => {
      const deadline = Date.now() - CAPTURE_TTL_MS;
      for (const [token, pending] of captures) {
        if (pending.createdAt < deadline) captures.delete(token);
      }
      while (captures.size > MAX_CAPTURES) {
        const oldest = captures.keys().next().value;
        if (oldest === undefined) break;
        captures.delete(oldest);
      }
    };

    const workspaceOf = async (sessionId: string | undefined): Promise<string> => {
      const sessions = registry.get<SessionStore>('session', 'session');
      const session = sessionId ? await sessions?.get(sessionId) : undefined;
      if (!session) throw fail('changes.session_unknown', `变更集所属会话不存在: ${sessionId ?? '（无）'}`);
      return session.workspace;
    };

    const record = async (changeSet: ChangeSet, blobs: ChangeBlob[]): Promise<void> => {
      await store.put(SETS, changeSet.id, changeSet);
      await store.put(BLOBS, changeSet.id, blobs);
      bus.publish('changes', 'changes.created', { changeSet });
    };

    const changes: Changes = {
      id: 'changes',

      async capture({ workspace, paths }): Promise<ChangeCapture | undefined> {
        if (paths.length === 0) return undefined;
        purge();
        const before = new Map<string, string | undefined>();
        for (const path of paths) {
          const content = await readText(resolve(workspace, path));
          if (content === null) return undefined;
          before.set(path, content);
        }
        const token = newId('cap');
        captures.set(token, { workspace, paths: [...paths], before, createdAt: Date.now() });
        return { token, workspace, paths: [...paths] };
      },

      async commit({ capture, sessionId, runId, owner, tool }): Promise<ChangeSet | undefined> {
        const pending = captures.get(capture.token);
        if (!pending) throw fail('changes.capture_expired', `捕获令牌已失效: ${capture.token}`);
        captures.delete(capture.token);

        const files: ChangeFile[] = [];
        const blobs: ChangeBlob[] = [];
        for (const path of pending.paths) {
          const before = pending.before.get(path);
          const after = await readText(resolve(pending.workspace, path));
          if (after === null || before === after) continue;
          const kind = before === undefined ? 'create' : after === undefined ? 'delete' : 'modify';
          const stat = countChanges(before ?? '', after ?? '');
          files.push({
            path,
            kind,
            additions: stat.additions,
            deletions: stat.deletions,
            beforeHash: before === undefined ? undefined : hash(before),
            afterHash: after === undefined ? undefined : hash(after),
          });
          blobs.push({ path, kind, before, after });
        }
        if (files.length === 0) return undefined;

        const changeSet: ChangeSet = {
          id: newId('chg'),
          owner,
          base: BASE,
          files,
          createdAt: Date.now(),
          sessionId,
          runId,
          tool,
        };
        await record(changeSet, blobs);
        return changeSet;
      },

      async list(sessionId?: string): Promise<ChangeSet[]> {
        const { items } = await store.list<ChangeSet>(SETS, { limit: 1000 });
        return items
          .map(({ value }) => value)
          .filter((changeSet) => sessionId === undefined || changeSet.sessionId === sessionId)
          .sort((a, b) => a.createdAt - b.createdAt);
      },

      get(id: string): Promise<ChangeSet | undefined> {
        return store.get<ChangeSet>(SETS, id);
      },

      async blobs(changeSetId: string): Promise<ChangeBlob[]> {
        return (await store.get<ChangeBlob[]>(BLOBS, changeSetId)) ?? [];
      },

      async revert(changeSetId: string): Promise<ChangeSet> {
        const target = await store.get<ChangeSet>(SETS, changeSetId);
        if (!target) throw fail('changes.not_found', `变更集不存在: ${changeSetId}`);
        const blobs = (await store.get<ChangeBlob[]>(BLOBS, changeSetId)) ?? [];
        const workspace = await workspaceOf(target.sessionId);

        const files: ChangeFile[] = [];
        const reversed: ChangeBlob[] = [];
        for (const blob of blobs) {
          const path = resolve(workspace, blob.path);
          try {
            if (blob.before === undefined) {
              await rm(path, { force: true });
            } else {
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, blob.before, 'utf8');
            }
          } catch (error) {
            throw fail('changes.revert_failed', `回滚 ${blob.path} 失败：${message(error)}`);
          }
          const kind = blob.kind === 'create' ? 'delete' : blob.kind === 'delete' ? 'create' : 'modify';
          const stat = countChanges(blob.after ?? '', blob.before ?? '');
          files.push({
            path: blob.path,
            kind,
            additions: stat.additions,
            deletions: stat.deletions,
            beforeHash: blob.after === undefined ? undefined : hash(blob.after),
            afterHash: blob.before === undefined ? undefined : hash(blob.before),
          });
          reversed.push({ path: blob.path, kind, before: blob.after, after: blob.before });
        }

        const changeSet: ChangeSet = {
          id: newId('chg'),
          owner: target.owner,
          base: BASE,
          files,
          createdAt: Date.now(),
          sessionId: target.sessionId,
          runId: target.runId,
          tool: target.tool,
          reverts: changeSetId,
        };
        await record(changeSet, reversed);
        bus.publish('changes', 'changes.reverted', { changeSet, reverts: changeSetId });
        return changeSet;
      },
    };

    register<Changes>('changes', 'changes', changes);

    const preview = async (changeSetId: string): Promise<string> => {
      const blobs = await changes.blobs(changeSetId);
      const patches = blobs.map((blob) => unifiedDiff(blob.path, blob.after ?? '', blob.before ?? ''));
      const body = patches.filter(Boolean).join('\n');
      return body.length > MAX_PREVIEW_BYTES ? `${body.slice(0, MAX_PREVIEW_BYTES)}\n…[预览已截断]` : body;
    };

    register<ApiHandler>('api', 'changes.list', async (params) => {
      const sessionId = isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined;
      return { changeSets: await changes.list(sessionId) };
    });

    register<ApiHandler>('api', 'changes.get', async (params) => {
      const changeSetId = requireString(params, 'changeSetId');
      const changeSet = await changes.get(changeSetId);
      if (!changeSet) throw fail('changes.not_found', `变更集不存在: ${changeSetId}`);
      return { changeSet, blobs: await changes.blobs(changeSetId) };
    });

    register<ApiHandler>('api', 'changes.revert', async (params, ctx) => {
      const changeSetId = requireString(params, 'changeSetId');
      const changeSet = await changes.get(changeSetId);
      if (!changeSet) throw fail('changes.not_found', `变更集不存在: ${changeSetId}`);
      if (!changeSet.sessionId) throw fail('changes.session_unknown', '变更集没有归属会话，无法回滚');

      registry.get<Lease>('lease', 'session.lease')?.assert(changeSet.sessionId, ctx.connectionId);

      const permission = registry.get<Permission>('permission', 'permission');
      const workspace = await workspaceOf(changeSet.sessionId);
      const verdict = await permission?.decide({
        tool: 'changes.revert',
        effects: ['edit'],
        workspace,
        paths: changeSet.files.map((file) => file.path),
        principal: ctx.principal,
        sessionId: changeSet.sessionId,
      });
      if (verdict?.decision === 'deny') {
        throw fail(verdict.reason ?? 'permission.denied', '权限策略拒绝回滚');
      }

      if (verdict?.decision === 'ask') {
        const approval = registry.get<Approval>('approval', 'approval');
        if (!approval) throw fail('changes.approval_unavailable', '审批通道不可用，无法回滚');
        const outcome = await approval.request(
          {
            sessionId: changeSet.sessionId,
            runId: changeSet.runId,
            tool: 'changes.revert',
            input: { changeSetId },
            effects: ['edit'],
            risk: 'medium',
            preview: { kind: 'diff', content: await preview(changeSetId) },
          },
          { signal: ctx.signal },
        );
        if (outcome.decision !== 'allow') {
          throw fail('changes.revert_denied', outcome.reason ?? '用户拒绝了回滚');
        }
      }

      return { changeSet: await changes.revert(changeSetId) };
    });

    log('变更跟踪就绪：写入前后比对，产出可回滚的变更集');
  },
};

/** undefined：文件不存在；null：不可跟踪（二进制、过大或读失败） */
async function readText(target: string): Promise<string | undefined | null> {
  try {
    const info = await stat(target);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    const buffer = await readFile(target);
    if (buffer.includes(0)) return null;
    return buffer.toString('utf8');
  } catch (error) {
    return (error as { code?: string }).code === 'ENOENT' ? undefined : null;
  }
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function fail(code: string, text: string): Error {
  return Object.assign(new Error(text), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
