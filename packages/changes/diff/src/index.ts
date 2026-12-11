import type { Plugin } from '@agentgo/core';
import type { Changes } from '@agentgo/contract-changes';
import type { ApiHandler } from '@agentgo/contract-protocol';
import { countChanges, unifiedDiff } from '@agentgo/lib-text-diff';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/changes-diff',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'changes',
    provides: ['api'],
    requires: ['@agentgo/changes-track'],
    api: {
      methods: [
        {
          name: 'changes.diff',
          description: '变更集的统一补丁，可按 path 过滤',
          params: { changeSetId: 'string', path: 'string?' },
          returns: { files: 'Array<{ path, kind, additions, deletions, patch }>' },
        },
      ],
    },
  },
  activate({ register, use, log }) {
    const changes = use<Changes>('changes', 'changes');

    register<ApiHandler>('api', 'changes.diff', async (params) => {
      if (!isRecord(params) || typeof params.changeSetId !== 'string') {
        throw fail('kernel.bad_request', 'params.changeSetId 必须是字符串');
      }
      const path = typeof params.path === 'string' ? params.path : undefined;
      const blobs = await changes.blobs(params.changeSetId);
      const files = blobs
        .filter((blob) => path === undefined || blob.path === path)
        .map((blob) => {
          const before = blob.before ?? '';
          const after = blob.after ?? '';
          const stat = countChanges(before, after);
          return {
            path: blob.path,
            kind: blob.kind,
            additions: stat.additions,
            deletions: stat.deletions,
            patch: unifiedDiff(blob.path, before, after),
          };
        });
      return { files };
    });

    log('已注册 changes.diff');
  },
};

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
