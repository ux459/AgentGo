import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Run } from '@agentgo/contract-agent';
import type { Bus } from '@agentgo/contract-bus';
import type { ChangeSet, Changes } from '@agentgo/contract-changes';
import type { Approval, Permission } from '@agentgo/contract-permission';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, Session, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';
import { unifiedDiff } from '@agentgo/lib-text-diff';

const COLLECTION = 'create.checkpoints';
const MAX_PREVIEW_BYTES = 16 * 1024;

interface Checkpoint {
  /** ck_<ulid> */
  id: string;
  sessionId: string;
  label: string;
  createdAt: number;
  /** 建检查点时已有的变更集；恢复时撤销它之后新增的 */
  changeSetIds: string[];
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/create-checkpoints',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'create.checkpoints',
    provides: ['api'],
    requires: [
      '@agentgo/changes-track',
      '@agentgo/store-jsonl',
      '@agentgo/bus',
      '@agentgo/session',
      '@agentgo/permission',
      '@agentgo/approval',
    ],
    api: {
      methods: [
        {
          name: 'create.checkpoints.list',
          description: '会话检查点，按时间正序',
          params: { sessionId: 'string' },
          returns: { checkpoints: 'Checkpoint[]' },
        },
        {
          name: 'create.checkpoints.create',
          description: '在当前工作区状态上留一个检查点（需要控制端）',
          params: { sessionId: 'string', label: 'string?' },
        },
        {
          name: 'create.checkpoints.restore',
          description: '回滚到检查点：撤销它之后产生的变更集（需要控制端与 edit 权限）',
          params: { checkpointId: 'string' },
        },
      ],
      events: [{ topic: 'create.checkpoints.restored', description: '已回滚到检查点' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const changes = use<Changes>('changes', 'changes');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    const sessionOf = async (sessionId: string): Promise<Session> => {
      const session = await sessions.get(sessionId);
      if (!session) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      return session;
    };

    const assertLease = (sessionId: string, ctx: CallContext): void => {
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
    };

    const listOf = async (sessionId: string): Promise<Checkpoint[]> => {
      const { items } = await store.list<Checkpoint>(COLLECTION, { prefix: `${sessionId}:`, limit: 500 });
      return items.map(({ value }) => value).sort((a, b) => a.createdAt - b.createdAt);
    };

    /**
     * 要撤销的变更集：检查点之后产生的、从新到旧。
     * 回滚产生的变更集（reverts）不再回滚——回滚它等于把原改动重新应用；
     * 已经被回滚过的变更集也跳过，否则会重复写同一份内容。
     */
    const targets = (all: ChangeSet[], checkpoint: Checkpoint): ChangeSet[] => {
      const after = all.filter((changeSet) => changeSet.createdAt > checkpoint.createdAt);
      const undone = new Set(after.flatMap((changeSet) => (changeSet.reverts ? [changeSet.reverts] : [])));
      return after
        .filter((changeSet) => changeSet.reverts === undefined && !undone.has(changeSet.id))
        .sort((a, b) => b.createdAt - a.createdAt);
    };

    const preview = async (pending: ChangeSet[], checkpoint: Checkpoint): Promise<string> => {
      const header = `回滚到检查点「${checkpoint.label}」，将撤销 ${pending.length} 个变更集：`;
      const patches: string[] = [];
      for (const changeSet of pending) {
        const blobs = await changes.blobs(changeSet.id);
        for (const blob of blobs) {
          patches.push(unifiedDiff(blob.path, blob.after ?? '', blob.before ?? ''));
        }
      }
      const body = [header, ...patches.filter(Boolean)].join('\n');
      return body.length > MAX_PREVIEW_BYTES ? `${body.slice(0, MAX_PREVIEW_BYTES)}\n…[预览已截断]` : body;
    };

    register<ApiHandler>('api', 'create.checkpoints.list', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      await sessionOf(sessionId);
      return { checkpoints: await listOf(sessionId) };
    });

    register<ApiHandler>('api', 'create.checkpoints.create', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      const session = await sessionOf(sessionId);
      assertLease(session.id, ctx);
      if (registry.get<Run>('run', 'run')?.active(session.id)) {
        throw fail('create.checkpoints.busy', '运行进行中不能建检查点');
      }

      const existing = await changes.list(session.id);
      const label = isRecord(params) && typeof params.label === 'string' && params.label.trim() !== ''
        ? params.label.trim()
        : `检查点 ${(await listOf(session.id)).length + 1}`;
      const checkpoint: Checkpoint = {
        id: newId('ck'),
        sessionId: session.id,
        label,
        createdAt: Date.now(),
        changeSetIds: existing.map((changeSet) => changeSet.id),
      };
      await store.put(COLLECTION, `${session.id}:${checkpoint.id}`, checkpoint);
      return { checkpoint };
    });

    register<ApiHandler>('api', 'create.checkpoints.restore', async (params, ctx) => {
      const checkpointId = requireString(params, 'checkpointId');
      const { items } = await store.list<Checkpoint>(COLLECTION, { limit: 1000 });
      const checkpoint = items.map(({ value }) => value).find((entry) => entry.id === checkpointId);
      if (!checkpoint) throw fail('create.checkpoints.not_found', `检查点不存在: ${checkpointId}`);

      const session = await sessionOf(checkpoint.sessionId);
      assertLease(session.id, ctx);
      if (registry.get<Run>('run', 'run')?.active(session.id)) {
        throw fail('create.checkpoints.busy', '运行进行中不能回滚');
      }

      const pending = targets(await changes.list(session.id), checkpoint);
      if (pending.length === 0) return { restored: [], changeSets: [] };

      const permission = registry.get<Permission>('permission', 'permission');
      const verdict = await permission?.decide({
        tool: 'create.checkpoints',
        effects: ['edit'],
        workspace: session.workspace,
        paths: pending.flatMap((changeSet) => changeSet.files.map((file) => file.path)),
        principal: ctx.principal,
        sessionId: session.id,
      });
      if (verdict?.decision === 'deny') {
        throw fail(verdict.reason ?? 'permission.denied', '权限策略拒绝回滚');
      }

      if (verdict?.decision === 'ask') {
        const approval = registry.get<Approval>('approval', 'approval');
        if (!approval) throw fail('create.checkpoints.approval_unavailable', '审批通道不可用，无法回滚');
        const outcome = await approval.request(
          {
            sessionId: session.id,
            tool: 'create.checkpoints',
            input: { checkpointId, changeSetIds: pending.map((changeSet) => changeSet.id) },
            effects: ['edit'],
            risk: 'medium',
            preview: { kind: 'text', content: await preview(pending, checkpoint) },
          },
          { signal: ctx.signal },
        );
        if (outcome.decision !== 'allow') {
          throw fail('create.checkpoints.restore_denied', outcome.reason ?? '用户拒绝了回滚');
        }
      }

      const reverted: ChangeSet[] = [];
      for (const changeSet of pending) {
        reverted.push(await changes.revert(changeSet.id));
      }
      bus.publish('create.checkpoints', 'create.checkpoints.restored', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        restored: reverted.map((changeSet) => changeSet.id),
      });
      return { restored: reverted.map((changeSet) => changeSet.id), changeSets: reverted };
    });

    log('创造模式检查点就绪：留点与回滚');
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
