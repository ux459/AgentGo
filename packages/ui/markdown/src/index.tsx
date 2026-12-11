import type { ReactNode } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { BlockContribution } from '@agentgo/ui-kit';
import styles from './markdown.module.css';

export interface MarkdownService {
  /** 纯 React 元素渲染，不使用 dangerouslySetInnerHTML */
  render(text: string): ReactNode;
}

type Segment =
  | { kind: 'code'; lang?: string; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' }
  | { kind: 'paragraph'; text: string };

const FENCE = /^```(\w*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^(---|\*\*\*|___)\s*$/;
const QUOTE = /^>\s?/;
const BULLET = /^[-*+]\s+(.*)$/;
const ORDERED = /^\d+[.)]\s+(.*)$/;
const INLINE =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\))|(https?:\/\/[^\s<)]+)/g;

function isBlockStart(line: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    BULLET.test(line) ||
    ORDERED.test(line)
  );
}

function parse(text: string): Segment[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const segments: Segment[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '');
        index += 1;
      }
      index += 1;
      segments.push({ kind: 'code', lang: fence[1] || undefined, text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      segments.push({ kind: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' });
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      segments.push({ kind: 'rule' });
      index += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] ?? '')) {
        body.push((lines[index] ?? '').replace(QUOTE, ''));
        index += 1;
      }
      segments.push({ kind: 'quote', text: body.join('\n') });
      continue;
    }

    const ordered = ORDERED.test(line);
    if (ordered || BULLET.test(line)) {
      const pattern = ordered ? ORDERED : BULLET;
      const items: string[] = [];
      while (index < lines.length) {
        const item = pattern.exec(lines[index] ?? '');
        if (!item) break;
        items.push(item[1] ?? '');
        index += 1;
      }
      segments.push({ kind: 'list', ordered, items });
      continue;
    }

    const body: string[] = [];
    while (index < lines.length && (lines[index] ?? '').trim() && !isBlockStart(lines[index] ?? '')) {
      body.push(lines[index] ?? '');
      index += 1;
    }
    segments.push({ kind: 'paragraph', text: body.join('\n') });
  }

  return segments;
}

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let count = 0;

  INLINE.lastIndex = 0;
  let match = INLINE.exec(text);
  while (match) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    count += 1;
    const key = `${keyPrefix}-${count}`;

    if (token.startsWith('`')) {
      nodes.push(
        <code key={key} className={styles.inlineCode}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{inline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{inline(token.slice(1, -1), key)}</em>);
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (link) {
        nodes.push(
          <a key={key} href={link[2]} target="_blank" rel="noreferrer noopener">
            {inline(link[1] ?? '', key)}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(
        <a key={key} href={token} target="_blank" rel="noreferrer noopener">
          {token}
        </a>,
      );
    }

    last = match.index + token.length;
    match = INLINE.exec(text);
  }

  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function render(text: string): ReactNode {
  const segments = parse(text);
  return (
    <div className={styles.markdown}>
      {segments.map((segment, index) => {
        const key = `md-${index}`;
        switch (segment.kind) {
          case 'code':
            return (
              <pre key={key} className={styles.code} data-lang={segment.lang}>
                <code>{segment.text}</code>
              </pre>
            );
          case 'heading': {
            const Tag = `h${Math.min(segment.level + 1, 6)}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
            return (
              <Tag key={key} className={styles.heading}>
                {inline(segment.text, key)}
              </Tag>
            );
          }
          case 'list': {
            const items = segment.items.map((item, itemIndex) => (
              <li key={`${key}-${itemIndex}`}>{inline(item, `${key}-${itemIndex}`)}</li>
            ));
            return segment.ordered ? (
              <ol key={key} className={styles.list}>
                {items}
              </ol>
            ) : (
              <ul key={key} className={styles.list}>
                {items}
              </ul>
            );
          }
          case 'quote':
            return (
              <blockquote key={key} className={styles.quote}>
                {inline(segment.text, key)}
              </blockquote>
            );
          case 'rule':
            return <hr key={key} className={styles.rule} />;
          default:
            return (
              <p key={key} className={styles.paragraph}>
                {inline(segment.text, key)}
              </p>
            );
        }
      })}
    </div>
  );
}

const service: MarkdownService = { render };

const textBlock: BlockContribution = {
  type: 'text',
  render({ block }) {
    return block.type === 'text' ? render(block.text) : null;
  },
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-markdown',
    version: '0.1.0',
    uiApi: '^1.0.0',
    slots: ['message.block'],
  },
  activate(ctx: UiHostContext) {
    ctx.provide('markdown', service);
    ctx.register('message.block', 'markdown.text', textBlock);
    ctx.log('Markdown 渲染就绪');
  },
};
