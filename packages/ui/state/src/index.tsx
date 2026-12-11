import type { BudgetPolicy, BudgetUsage, RunState } from '@agentgo/contract-agent';
import type { Principal } from '@agentgo/contract-auth';
import type { ChangeSet } from '@agentgo/contract-changes';
import type { ApprovalOutcome, ApprovalRequest, PermissionPolicy } from '@agentgo/contract-permission';
import type { EventFrame } from '@agentgo/contract-protocol';
import type { Message, Session } from '@agentgo/contract-session';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import type { ToolCallView } from '@agentgo/ui-kit';
import { createStore, useStore } from 'zustand';

export interface Notice {
  id: string;
  tone: 'info' | 'warn' | 'error';
  text: string;
  ts: number;
}

export interface LiveStream {
  runId?: string;
  text: string;
  thinking: string;
}

export interface AppState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  principal?: Principal;
  sessions: Session[];
  sessionId?: string;
  /** 当前会话是否由本连接控制 */
  leaseHeld: boolean;
  messages: Message[];
  live: LiveStream;
  run?: RunState;
  toolCalls: Record<string, ToolCallView>;
  approvals: ApprovalRequest[];
  changes: ChangeSet[];
  policy?: PermissionPolicy;
  budget?: { policy: BudgetPolicy; usage: BudgetUsage };
  notices: Notice[];

  refresh(): Promise<void>;
  selectSession(sessionId: string): Promise<void>;
  createSession(): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  renameSession(sessionId: string, title: string): Promise<void>;
  send(text: string): Promise<void>;
  cancel(): Promise<void>;
  resolveApproval(approvalId: string, outcome: ApprovalOutcome): Promise<void>;
  revert(changeSetId: string): Promise<void>;
  savePolicy(policy: PermissionPolicy): Promise<void>;
  saveBudget(policy: BudgetPolicy): Promise<void>;
  refreshBudget(): Promise<void>;
  dismissNotice(id: string): void;
}

export interface StateService {
  get(): AppState;
  use<T>(selector: (state: AppState) => T): T;
}

const EMPTY_LIVE: LiveStream = { text: '', thinking: '' };
const MAX_NOTICES = 5;
const HISTORY_LIMIT = 500;

let kernel: KernelService | undefined;
let noticeSeq = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function messageOf(error: unknown): string {
  if (isRecord(error) && typeof error.code === 'string') {
    return `${error.code}：${error instanceof Error ? error.message : String(error)}`;
  }
  return error instanceof Error ? error.message : String(error);
}

const store = createStore<AppState>((set, get) => {
  const loadSession = async (sessionId: string): Promise<void> => {
    if (!kernel) return;
    set({ status: 'loading', sessionId, messages: [], approvals: [], changes: [], run: undefined, live: EMPTY_LIVE });

    const [history, approvals, changes, runs] = await Promise.all([
      kernel.call<{ items: Message[] }>('history', 'list', { sessionId, limit: HISTORY_LIMIT }).catch(() => ({ items: [] })),
      kernel.call<{ requests: ApprovalRequest[] }>('approval', 'list', { sessionId }).catch(() => ({ requests: [] })),
      kernel.call<{ changeSets: ChangeSet[] }>('changes', 'list', { sessionId }).catch(() => ({ changeSets: [] })),
      kernel.call<{ runs: RunState[] }>('run', 'list', { sessionId }).catch(() => ({ runs: [] })),
    ]);

    const active = runs.runs.find((run) => run.finishedAt === undefined);
    set({
      status: 'ready',
      messages: history.items,
      approvals: approvals.requests,
      changes: changes.changeSets,
      run: active,
      live: active ? { runId: active.id, text: '', thinking: '' } : EMPTY_LIVE,
    });

    try {
      await kernel.call('session', 'lease.acquire', { sessionId });
      set({ leaseHeld: true });
    } catch (error) {
      set({ leaseHeld: false });
      if (isRecord(error) && error.code === 'session.lease_held') {
        pushNotice('warn', '该会话正由其它控制端操作，当前只读');
      }
    }
  };

  const sync = async (): Promise<void> => {
    if (!kernel || kernel.status !== 'ready') return;
    set({ status: 'loading', principal: kernel.principal });
    const [sessions, policy, budget] = await Promise.all([
      kernel.call<{ sessions: Session[] }>('session', 'list').catch(() => ({ sessions: [] as Session[] })),
      kernel.call<{ policy: PermissionPolicy }>('permission', 'get').catch(() => ({ policy: undefined })),
      kernel.call<{ policy: BudgetPolicy; usage: BudgetUsage }>('budget', 'get').catch(() => ({
        policy: undefined,
        usage: undefined,
      })),
    ]);

    set({
      sessions: sessions.sessions,
      policy: policy.policy,
      budget: budget.policy && budget.usage ? { policy: budget.policy, usage: budget.usage } : undefined,
    });

    const current = get().sessionId;
    const next = sessions.sessions.some((session) => session.id === current) ? current : sessions.sessions[0]?.id;
    if (next) await loadSession(next);
    else set({ status: 'ready', sessionId: undefined, messages: [], approvals: [], changes: [] });
  };

  return {
    status: 'idle',
    leaseHeld: false,
    sessions: [],
    messages: [],
    live: EMPTY_LIVE,
    toolCalls: {},
    approvals: [],
    changes: [],
    notices: [],

    refresh: sync,

    async selectSession(sessionId: string) {
      if (sessionId === get().sessionId) return;
      await loadSession(sessionId);
    },

    async createSession() {
      if (!kernel) return;
      try {
        const { session } = await kernel.call<{ session: Session }>('session', 'create', {});
        set((state) => ({
          sessions: [session, ...state.sessions.filter((entry) => entry.id !== session.id)],
        }));
        await loadSession(session.id);
      } catch (error) {
        pushNotice('error', `创建会话失败：${messageOf(error)}`);
      }
    },

    async deleteSession(sessionId: string) {
      if (!kernel) return;
      try {
        await kernel.call('session', 'delete', { sessionId });
      } catch (error) {
        pushNotice('error', `删除会话失败：${messageOf(error)}`);
        return;
      }
      const remaining = get().sessions.filter((session) => session.id !== sessionId);
      set({ sessions: remaining });
      if (get().sessionId === sessionId) {
        const next = remaining[0]?.id;
        if (next) await loadSession(next);
        else set({ sessionId: undefined, messages: [], approvals: [], changes: [], run: undefined, live: EMPTY_LIVE });
      }
    },

    async renameSession(sessionId: string, title: string) {
      if (!kernel) return;
      try {
        const { session } = await kernel.call<{ session: Session }>('session', 'update', { sessionId, title });
        set((state) => ({
          sessions: state.sessions.map((entry) => (entry.id === session.id ? session : entry)),
        }));
      } catch (error) {
        pushNotice('error', `重命名失败：${messageOf(error)}`);
      }
    },

    async send(text: string) {
      const prompt = text.trim();
      const sessionId = get().sessionId;
      if (!kernel || !prompt || !sessionId) return;
      try {
        const { run } = await kernel.call<{ run: RunState }>('run', 'start', { sessionId, prompt });
        set({ run, live: { runId: run.id, text: '', thinking: '' } });
      } catch (error) {
        pushNotice('error', `启动运行失败：${messageOf(error)}`);
      }
    },

    async cancel() {
      const run = get().run;
      if (!kernel || !run) return;
      try {
        await kernel.call('run', 'cancel', { runId: run.id, reason: 'user' });
      } catch (error) {
        pushNotice('error', `取消失败：${messageOf(error)}`);
      }
    },

    async resolveApproval(approvalId: string, outcome: ApprovalOutcome) {
      if (!kernel) return;
      try {
        await kernel.call('approval', 'resolve', {
          approvalId,
          decision: outcome.decision,
          scope: outcome.scope,
          reason: outcome.reason,
          answer: outcome.answer,
        });
      } catch (error) {
        pushNotice('error', `审批提交失败：${messageOf(error)}`);
      }
    },

    async revert(changeSetId: string) {
      if (!kernel) return;
      try {
        await kernel.call('changes', 'revert', { changeSetId });
        pushNotice('info', '已回滚该变更集');
      } catch (error) {
        pushNotice('error', `回滚失败：${messageOf(error)}`);
      }
    },

    async savePolicy(policy: PermissionPolicy) {
      if (!kernel) return;
      try {
        const result = await kernel.call<{ policy: PermissionPolicy }>('permission', 'set', { policy });
        set({ policy: result.policy });
        pushNotice('info', '权限策略已保存');
      } catch (error) {
        pushNotice('error', `保存权限失败：${messageOf(error)}`);
      }
    },

    async saveBudget(policy: BudgetPolicy) {
      if (!kernel) return;
      try {
        const snapshot = await kernel.call<{ policy: BudgetPolicy; usage: BudgetUsage }>('budget', 'set', { policy });
        set({ budget: { policy: snapshot.policy, usage: snapshot.usage } });
        pushNotice('info', '配额已保存');
      } catch (error) {
        pushNotice('error', `保存配额失败：${messageOf(error)}`);
      }
    },

    async refreshBudget() {
      if (!kernel) return;
      const snapshot = await kernel
        .call<{ policy: BudgetPolicy; usage: BudgetUsage }>('budget', 'get')
        .catch(() => undefined);
      if (snapshot?.policy && snapshot.usage) {
        set({ budget: { policy: snapshot.policy, usage: snapshot.usage } });
      }
    },

    dismissNotice(id: string) {
      set((state) => ({ notices: state.notices.filter((notice) => notice.id !== id) }));
    },
  };
});

function onEvent(event: EventFrame): void {
  const data = isRecord(event.data) ? event.data : {};
  const state = store.getState();
  const sessionId = state.sessionId;

  switch (event.topic) {
    case 'session.created': {
      const session = data.session as Session | undefined;
      if (!session) return;
      store.setState({
        sessions: [session, ...state.sessions.filter((entry) => entry.id !== session.id)],
      });
      return;
    }
    case 'session.updated': {
      const session = data.session as Session | undefined;
      if (!session) return;
      store.setState({
        sessions: state.sessions.map((entry) => (entry.id === session.id ? session : entry)),
      });
      return;
    }
    case 'session.deleted': {
      const deleted = data.sessionId;
      if (typeof deleted !== 'string') return;
      store.setState({ sessions: state.sessions.filter((entry) => entry.id !== deleted) });
      return;
    }
    case 'session.lease.changed': {
      const holder = data.holder;
      if (typeof data.sessionId !== 'string' || data.sessionId !== sessionId) return;
      store.setState({ leaseHeld: isRecord(holder) && typeof holder.connectionId === 'string' });
      return;
    }
    case 'session.lease.lost': {
      if (data.sessionId !== sessionId) return;
      store.setState({ leaseHeld: false });
      pushNotice('warn', '会话控制端已被抢占');
      return;
    }
    case 'history.appended': {
      if (data.sessionId !== sessionId) return;
      const message = data.message as Message | undefined;
      if (!message) return;
      if (state.messages.some((entry) => entry.id === message.id)) return;
      const messages = [...state.messages, message];
      // assistant 消息落库后，流式缓冲作废
      const live = message.role === 'assistant' ? EMPTY_LIVE : state.live;
      store.setState({ messages, live });
      return;
    }
    case 'run.started': {
      const run = data.run as RunState | undefined;
      if (!run || run.sessionId !== sessionId) return;
      store.setState({ run, live: { runId: run.id, text: '', thinking: '' } });
      return;
    }
    case 'run.delta': {
      if (data.sessionId !== sessionId || data.runId !== state.live.runId) return;
      const text = typeof data.text === 'string' ? data.text : '';
      const live =
        data.kind === 'thinking'
          ? { ...state.live, thinking: state.live.thinking + text }
          : { ...state.live, text: state.live.text + text };
      store.setState({ live });
      return;
    }
    case 'run.status': {
      const run = data.run as RunState | undefined;
      if (!run || run.sessionId !== sessionId) return;
      store.setState({ run });
      return;
    }
    case 'run.finished': {
      const run = data.run as RunState | undefined;
      if (!run || run.sessionId !== sessionId) return;
      store.setState({ run: undefined, live: EMPTY_LIVE });
      if (run.status === 'failed' && run.error) {
        pushNotice('error', `运行失败：${run.error.code} ${run.error.message}`);
      }
      void store.getState().refreshBudget();
      return;
    }
    case 'run.timeout': {
      pushNotice('warn', '运行超过上限，已自动取消');
      return;
    }
    case 'tool.started': {
      if (data.sessionId !== sessionId || typeof data.callId !== 'string') return;
      const view: ToolCallView = {
        callId: data.callId,
        name: typeof data.tool === 'string' ? data.tool : 'tool',
        input: data.input,
        status: 'running',
        live: true,
      };
      store.setState({ toolCalls: { ...state.toolCalls, [view.callId]: view } });
      return;
    }
    case 'tool.progress': {
      if (typeof data.callId !== 'string') return;
      const current = state.toolCalls[data.callId];
      if (!current) return;
      const progress = typeof data.message === 'string' ? data.message : current.progress;
      store.setState({ toolCalls: { ...state.toolCalls, [data.callId]: { ...current, progress } } });
      return;
    }
    case 'tool.finished': {
      if (typeof data.callId !== 'string') return;
      const current = state.toolCalls[data.callId];
      if (!current) return;
      const view: ToolCallView = {
        ...current,
        status: data.ok === true ? 'ok' : 'error',
        output: typeof data.output === 'string' ? data.output : current.output,
        durationMs: typeof data.durationMs === 'number' ? data.durationMs : current.durationMs,
        changeIds: Array.isArray(data.changeIds) ? (data.changeIds as string[]) : current.changeIds,
      };
      store.setState({ toolCalls: { ...state.toolCalls, [data.callId]: view } });
      return;
    }
    case 'approval.requested': {
      const request = data.request as ApprovalRequest | undefined;
      if (!request || request.sessionId !== sessionId) return;
      if (state.approvals.some((entry) => entry.approvalId === request.approvalId)) return;
      store.setState({ approvals: [...state.approvals, request] });
      return;
    }
    case 'approval.resolved': {
      if (typeof data.approvalId !== 'string') return;
      store.setState({ approvals: state.approvals.filter((entry) => entry.approvalId !== data.approvalId) });
      return;
    }
    case 'changes.created':
    case 'changes.reverted': {
      const changeSet = data.changeSet as ChangeSet | undefined;
      if (!changeSet) return;
      if (changeSet.sessionId && changeSet.sessionId !== sessionId) return;
      if (state.changes.some((entry) => entry.id === changeSet.id)) return;
      store.setState({ changes: [...state.changes, changeSet] });
      return;
    }
    case 'permission.updated': {
      const policy = data.policy as PermissionPolicy | undefined;
      if (policy) store.setState({ policy });
      return;
    }
    case 'budget.exhausted': {
      pushNotice('warn', `配额耗尽（${String(data.level ?? 'run')} 级）`);
      return;
    }
    case 'context.compacted': {
      if (data.sessionId !== sessionId) return;
      pushNotice('info', `上下文已压缩，丢弃 ${String(data.dropped ?? 0)} 条历史消息`);
      return;
    }
    default:
      return;
  }
}

function pushNotice(tone: Notice['tone'], text: string): void {
  noticeSeq += 1;
  const notice: Notice = { id: `nt_${noticeSeq}`, tone, text, ts: Date.now() };
  store.setState((state) => ({ notices: [notice, ...state.notices].slice(0, MAX_NOTICES) }));
}

const service: StateService = {
  get: () => store.getState(),
  use: <T,>(selector: (state: AppState) => T): T => useStore(store, selector),
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-state',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: ['@agentgo/session', '@agentgo/history'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    ctx.provide('state', service);

    kernel.on('*', onEvent);
    kernel.onStatus((status) => {
      if (status === 'ready') void store.getState().refresh();
      else if (status === 'unauthorized') {
        store.setState({
          status: 'idle',
          sessions: [],
          sessionId: undefined,
          messages: [],
          approvals: [],
          changes: [],
          run: undefined,
          live: EMPTY_LIVE,
          principal: undefined,
        });
      }
    });

    if (kernel.status === 'ready') void store.getState().refresh();
    ctx.log('状态仓库就绪');
  },
};
