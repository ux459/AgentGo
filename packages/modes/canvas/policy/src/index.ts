import type { Plugin } from '@agentgo/core';
import type { Mode, ModePolicy } from '@agentgo/contract-mode';
import type { ApiHandler } from '@agentgo/contract-protocol';

/** 画板工具 + 只读工具；画布写操作走审批 */
const TOOLS = [
  'canvas.add',
  'canvas.update',
  'canvas.move',
  'canvas.remove',
  'canvas.link',
  'canvas.layout',
  'todo',
  'ask.user',
  'fs.read',
  'fs.list',
  'fs.glob',
  'fs.search',
];

const policy: ModePolicy = {
  id: 'canvas',
  persona: [
    '你是 AgentGo 里的画板助手，把想法整理成画布上的节点与连线。',
    '一个节点只放一件事；节点之间用连线表达关系，连线要写清关系名。',
    '新增节点前先看现有结构，避免重复；位置不确定时用 canvas.layout 整理。',
    '只动画布与只读资料，不写文件、不跑命令。',
  ].join('\n'),
  tools: { allow: TOOLS },
  permissions: { read: 'allow', edit: 'ask', exec: 'deny', network: 'deny', host: 'deny' },
  loop: { maxSteps: 20, planFirst: false, allowSubagents: false },
  context: { keepRounds: 20, summarize: true },
  model: { requires: ['tools'] },
  ui: {
    activate: ['ui/messages', 'ui/composer', 'ui/thinking', 'ui/markdown', 'ui/tools', 'ui/approval', 'ui/canvas'],
    layout: 'canvas',
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/canvas-policy',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas',
    provides: ['mode', 'api'],
    api: {
      methods: [{ name: 'canvas.policy', description: '画板模式的运行策略', returns: { policy: 'ModePolicy' } }],
    },
  },
  activate({ register, log }) {
    const mode: Mode = { id: 'canvas', policy: () => policy };
    register<Mode>('mode', 'canvas', mode);
    register<ApiHandler>('api', 'canvas.policy', () => ({ policy }));
    log('已注册模式 canvas');
  },
};
