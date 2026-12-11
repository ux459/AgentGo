import { resolve, sep } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type {
  Decision,
  Permission,
  PermissionPolicy,
  PermissionQuery,
  PermissionVerdict,
} from '@agentgo/contract-permission';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Store } from '@agentgo/contract-store';
import type { Effect } from '@agentgo/contract-tool';

const COLLECTION = 'permission.policy';
const KEY = 'default';
const EFFECTS: Effect[] = ['read', 'edit', 'exec', 'network', 'host'];
const DECISIONS: Decision[] = ['allow', 'ask', 'deny'];

const DEFAULT_POLICY: PermissionPolicy = {
  defaults: { read: 'allow', edit: 'ask', exec: 'ask', network: 'ask', host: 'ask' },
  tools: {},
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/permission',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'permission',
    provides: ['permission', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'permission.get', description: '读取权限策略', returns: { policy: 'PermissionPolicy' } },
        { name: 'permission.set', description: '整份覆盖权限策略（仅本机）' },
      ],
      events: [{ topic: 'permission.updated', description: '权限策略变更' }],
    },
  },
  activate({ register, use, log }) {
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');
    const sessionGrants = new Map<string, Set<string>>();

    const load = async (): Promise<PermissionPolicy> => {
      const stored = await store.get<PermissionPolicy>(COLLECTION, KEY);
      return stored ? { defaults: { ...stored.defaults }, tools: { ...stored.tools } } : structuredClone(DEFAULT_POLICY);
    };

    const save = async (policy: PermissionPolicy): Promise<void> => {
      await store.put(COLLECTION, KEY, policy);
      bus.publish('permission', 'permission.updated', { policy });
    };

    const permission: Permission = {
      id: 'permission',
      get: load,
      async set(policy: PermissionPolicy): Promise<void> {
        await save(checkPolicy(policy));
      },
      async decide(query: PermissionQuery): Promise<PermissionVerdict> {
        for (const path of query.paths ?? []) {
          if (!insideWorkspace(query.workspace, path)) {
            return { decision: 'deny', reason: 'permission.outside_workspace' };
          }
        }
        if (query.effects.length === 0) return { decision: 'allow' };

        const policy = await load();
        const override = policy.tools[query.tool];
        let decision: Decision = override ?? 'allow';
        if (!override) {
          for (const effect of query.effects) {
            decision = stricter(decision, query.mode?.[effect] ?? policy.defaults[effect] ?? 'ask');
          }
        }
        if (decision === 'deny') return { decision, reason: 'permission.denied' };

        const remote = query.principal?.kind === 'device';
        const granted = query.sessionId !== undefined && sessionGrants.get(query.sessionId)?.has(query.tool);
        if (granted && !remote) return { decision: 'allow', reason: 'permission.session_grant' };
        if (remote && query.effects.some((effect) => effect !== 'read')) {
          return { decision: 'ask', reason: 'permission.remote' };
        }
        return { decision };
      },
      async grant({ scope, tool, sessionId }): Promise<void> {
        if (scope === 'always') {
          const policy = await load();
          policy.tools[tool] = 'allow';
          await save(policy);
          return;
        }
        if (!sessionId) return;
        const tools = sessionGrants.get(sessionId) ?? new Set<string>();
        tools.add(tool);
        sessionGrants.set(sessionId, tools);
      },
      async revokeSession(sessionId: string): Promise<void> {
        sessionGrants.delete(sessionId);
      },
    };

    register<Permission>('permission', 'permission', permission);

    register<ApiHandler>('api', 'permission.get', async () => ({ policy: await permission.get() }));
    register<ApiHandler>('api', 'permission.set', async (params, ctx) => {
      if (ctx.principal?.kind !== 'local') {
        throw fail('kernel.unauthorized', '该方法只允许本机身份调用');
      }
      if (!isRecord(params) || !isRecord(params.policy)) {
        throw fail('kernel.bad_request', 'params.policy 必须是对象');
      }
      await permission.set(params.policy as unknown as PermissionPolicy);
      return { policy: await permission.get() };
    });

    log('权限策略就绪：read 放行，edit / exec / network / host 需审批');
  },
};

function stricter(a: Decision, b: Decision): Decision {
  return DECISIONS.indexOf(a) >= DECISIONS.indexOf(b) ? a : b;
}

function insideWorkspace(workspace: string, candidate: string): boolean {
  const root = resolve(workspace);
  const target = resolve(root, candidate);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function checkPolicy(policy: PermissionPolicy): PermissionPolicy {
  if (!isRecord(policy) || !isRecord(policy.defaults) || !isRecord(policy.tools)) {
    throw fail('kernel.bad_request', '策略必须包含 defaults 与 tools');
  }
  const defaults = { ...DEFAULT_POLICY.defaults };
  for (const effect of EFFECTS) {
    const value = (policy.defaults as Record<string, unknown>)[effect];
    if (value === undefined) continue;
    if (!DECISIONS.includes(value as Decision)) {
      throw fail('kernel.bad_request', `defaults.${effect} 必须是 allow / ask / deny`);
    }
    defaults[effect] = value as Decision;
  }
  const tools: Record<string, Decision> = {};
  for (const [tool, value] of Object.entries(policy.tools as Record<string, unknown>)) {
    if (!DECISIONS.includes(value as Decision)) {
      throw fail('kernel.bad_request', `tools.${tool} 必须是 allow / ask / deny`);
    }
    tools[tool] = value as Decision;
  }
  return { defaults, tools };
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
