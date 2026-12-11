import { Fragment, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { Message, SessionBlock, ToolResultBlock } from '@agentgo/contract-session';
import {
  Badge,
  Empty,
  Spinner,
  cx,
  formatCount,
  type BlockContribution,
  type I18nLike,
  type RouteContribution,
  type SlotReader,
  type ToolCallView,
  type ToolCardContribution,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './messages.module.css';

let host: SlotReader;
let state: StateService;
let i18n: I18nLike | undefined;

function t(key: string, fallback: string): string {
  return i18n?.t(key, fallback) ?? fallback;
}

function pickBlock(entries: BlockContribution[], type: string): BlockContribution | undefined {
  return entries.filter((entry) => entry.type === type).pop();
}

function pickTool(entries: ToolCardContribution[], name: string): ToolCardContribution | undefined {
  return entries.filter((entry) => entry.tool === name).pop() ?? entries.filter((entry) => entry.tool === '*').pop();
}

interface RenderContext {
  messageId?: string;
  live?: boolean;
  result?: ToolResultBlock;
  call?: ToolCallView;
  blocks: BlockContribution[];
  tools: ToolCardContribution[];
}

function renderBlock(block: SessionBlock, key: string, context: RenderContext): ReactNode {
  if (block.type === 'tool_use') {
    const view: ToolCallView = context.call ?? {
      callId: block.id,
      name: block.name,
      input: block.input,
      status: context.result ? (context.result.isError ? 'error' : 'ok') : 'pending',
      output: context.result?.content,
      changeIds: context.result?.changeIds,
    };
    const card = pickTool(context.tools, view.name);
    if (card) return <Fragment key={key}>{card.render(view)}</Fragment>;
    return (
      <pre key={key} className={styles.fallback}>
        {JSON.stringify(block.input, null, 2)}
      </pre>
    );
  }

  const contribution = pickBlock(context.blocks, block.type);
  if (contribution) {
    return (
      <Fragment key={key}>
        {contribution.render({
          block,
          messageId: context.messageId,
          live: context.live,
          result: context.result,
          call: context.call,
        })}
      </Fragment>
    );
  }

  if (block.type === 'text') {
    return (
      <p key={key} className={styles.plain}>
        {block.text}
      </p>
    );
  }
  if (block.type === 'thinking') {
    return (
      <pre key={key} className={styles.fallback}>
        {block.thinking}
      </pre>
    );
  }
  return (
    <pre key={key} className={styles.fallback}>
      {JSON.stringify(block, null, 2)}
    </pre>
  );
}

function MessageView({
  message,
  results,
  toolCalls,
  blocks,
  tools,
}: {
  message: Message;
  results: Map<string, ToolResultBlock>;
  toolCalls: Record<string, ToolCallView>;
  blocks: BlockContribution[];
  tools: ToolCardContribution[];
}) {
  // 纯 tool_result 消息由对应的工具卡片呈现，不单独成条
  const visible = message.content.filter((block) => block.type !== 'tool_result');
  if (visible.length === 0) return null;

  return (
    <article className={cx(styles.message, message.role === 'user' ? styles.user : styles.assistant)}>
      <div className={styles.role}>{message.role === 'user' ? '你' : 'AgentGo'}</div>
      <div className={styles.content}>
        {visible.map((block, index) => {
          const key = `${message.id}-${index}`;
          if (block.type !== 'tool_use') {
            return renderBlock(block, key, { messageId: message.id, blocks, tools });
          }
          const result = results.get(block.id);
          const live = toolCalls[block.id];
          const call: ToolCallView | undefined = live
            ? {
                ...live,
                output: live.output ?? result?.content,
                changeIds: live.changeIds ?? result?.changeIds,
              }
            : undefined;
          return renderBlock(block, key, { messageId: message.id, result, call, blocks, tools });
        })}
      </div>
    </article>
  );
}

function RunBar() {
  const run = state.use((snapshot) => snapshot.run);
  if (!run) return null;
  return (
    <div className={styles.runBar}>
      <Spinner />
      <span>{run.status === 'waiting_approval' ? '等待审批' : '运行中'}</span>
      <span className={styles.runMeta}>
        第 {run.usage.steps} 步 · 工具 {run.usage.toolCalls} 次 · {formatCount(run.usage.inputTokens)} /{' '}
        {formatCount(run.usage.outputTokens)} tokens
      </span>
      {run.model ? <Badge tone="neutral">{run.model}</Badge> : null}
    </div>
  );
}

function Messages() {
  const messages = state.use((snapshot) => snapshot.messages);
  const live = state.use((snapshot) => snapshot.live);
  const toolCalls = state.use((snapshot) => snapshot.toolCalls);
  const status = state.use((snapshot) => snapshot.status);
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const blockEntries = host.useSlots('message.block');
  const toolEntries = host.useSlots('message.tool');
  const scroller = useRef<HTMLDivElement>(null);

  const blocks = blockEntries.map((entry) => entry.contribution as BlockContribution);
  const tools = toolEntries.map((entry) => entry.contribution as ToolCardContribution);

  const results = useMemo(() => {
    const map = new Map<string, ToolResultBlock>();
    for (const message of messages) {
      for (const block of message.content) {
        if (block.type === 'tool_result') map.set(block.toolUseId, block);
      }
    }
    return map;
  }, [messages]);

  const liveBlocks: SessionBlock[] = [];
  if (live.thinking) liveBlocks.push({ type: 'thinking', thinking: live.thinking });
  if (live.text) liveBlocks.push({ type: 'text', text: live.text });

  useEffect(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages.length, live.text, live.thinking]);

  if (!sessionId) {
    return (
      <div className={styles.scroller}>
        <Empty title="还没有会话" hint="在左侧新建一个会话开始。" />
      </div>
    );
  }

  return (
    <div className={styles.scroller} ref={scroller}>
      <div className={styles.stream}>
        {messages.length === 0 && liveBlocks.length === 0 && status !== 'loading' ? (
          <Empty
            title={t('messages.empty.title', '开始一段对话')}
            hint={t('messages.empty.hint', '直接说要做什么，工具调用会在这里展开。')}
          />
        ) : null}

        {messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            results={results}
            toolCalls={toolCalls}
            blocks={blocks}
            tools={tools}
          />
        ))}

        {liveBlocks.length > 0 ? (
          <article className={cx(styles.message, styles.assistant, styles.streaming)}>
            <div className={styles.role}>AgentGo</div>
            <div className={styles.content}>
              {liveBlocks.map((block, index) =>
                renderBlock(block, `live-${index}`, { live: true, blocks, tools }),
              )}
            </div>
          </article>
        ) : null}

        <RunBar />
      </div>
    </div>
  );
}

const route: RouteContribution = {
  path: '/',
  component: Messages,
  nav: { label: '对话', order: 10 },
  chrome: 'chat',
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-messages',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: ['@agentgo/history'],
    slots: ['route'],
  },
  activate(ctx: UiHostContext) {
    host = ctx.use<SlotReader>('host');
    state = ctx.use<StateService>('state');
    i18n = ctx.tryUse<I18nLike>('i18n');
    ctx.register('route', 'messages', route);
    ctx.log('消息流就绪');
  },
};
