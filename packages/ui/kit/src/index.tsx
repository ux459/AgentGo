import type {
  ButtonHTMLAttributes,
  ComponentType,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import type { ApprovalPreview, ApprovalRequest } from '@agentgo/contract-permission';
import type { ContentBlock } from '@agentgo/contract-provider';
import type { SessionBlock, ToolResultBlock } from '@agentgo/contract-session';
import type { PreviewKind } from '@agentgo/contract-tool';
import styles from './kit.module.css';

/* ---------- 工具函数 ---------- */

type Triple = [number, number, number];

function parse(version: string): Triple {
  const [major = 0, minor = 0, patch = 0] = version
    .trim()
    .replace(/^v/, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10));
  return [major, minor, patch];
}

function compare(a: Triple, b: Triple): number {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 与内核 semver 一致：支持 ^、~ 和精确版本 */
export function satisfies(version: string, range: string): boolean {
  const target = range.trim();
  const current = parse(version);

  if (target.startsWith('^')) {
    const base = parse(target.slice(1));
    const upper: Triple =
      base[0] > 0 ? [base[0] + 1, 0, 0] : base[1] > 0 ? [0, base[1] + 1, 0] : [0, 0, base[2] + 1];
    return compare(current, base) >= 0 && compare(current, upper) < 0;
  }

  if (target.startsWith('~')) {
    const base = parse(target.slice(1));
    return compare(current, base) >= 0 && compare(current, [base[0], base[1] + 1, 0]) < 0;
  }

  return compare(current, parse(target)) === 0;
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function formatTime(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60_000)}min`;
}

export function formatCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(2)}M`;
}

export function shortId(id: string): string {
  const tail = id.split('_').pop() ?? id;
  return tail.slice(-6);
}

export function clip(text: string, max = 120): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/* ---------- 插槽贡献类型 ---------- */

export interface SlotEntry {
  id: string;
  contribution: unknown;
}

/** 读插槽的最小宿主接口；插件用 ctx.use<SlotReader>('host') 取它 */
export interface SlotReader {
  slots(slot: string): SlotEntry[];
  useSlots(slot: string): SlotEntry[];
}

/** 国际化服务的最小接口；插件用 ctx.tryUse<I18nLike>('i18n') 取它，缺失时用 fallback 文案 */
export interface I18nLike {
  t(key: string, fallback?: string, params?: Record<string, string | number>): string;
}

export type Region = 'header' | 'sider' | 'main' | 'composer' | 'approval';

export interface RouteContribution {
  /** 精确路径；'*' 为兜底 */
  path: string;
  component: ComponentType;
  nav?: { label: string; order?: number };
  /** chat 布局带输入区 */
  chrome?: 'chat' | 'plain';
}

export interface ToolCallView {
  callId: string;
  name: string;
  input: unknown;
  status: 'pending' | 'running' | 'ok' | 'error';
  output?: string;
  progress?: string;
  durationMs?: number;
  changeIds?: string[];
  /** 流式期间尚未落库的调用 */
  live?: boolean;
}

export interface BlockRenderProps {
  block: SessionBlock;
  messageId?: string;
  /** 流式期间的临时块 */
  live?: boolean;
  /** tool_use 配对的 tool_result */
  result?: ToolResultBlock;
  /** 工具调用的实时状态 */
  call?: ToolCallView;
}

export interface BlockContribution {
  type: ContentBlock['type'] | string;
  render(props: BlockRenderProps): ReactNode;
}

export interface ToolCardContribution {
  /** 工具名；'*' 为兜底 */
  tool: string;
  render(view: ToolCallView): ReactNode;
}

export interface ApprovalPreviewProps {
  request: ApprovalRequest;
  preview: ApprovalPreview;
}

export interface ApprovalPreviewContribution {
  kind: PreviewKind;
  render(props: ApprovalPreviewProps): ReactNode;
}

export interface HeaderActionContribution {
  order?: number;
  component: ComponentType;
}

export interface SettingsSectionContribution {
  id: string;
  title: string;
  order?: number;
  component: ComponentType;
}

/* ---------- 基础组件 ---------- */

export type ButtonVariant = 'default' | 'primary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  busy?: boolean;
  block?: boolean;
}

export function Button({
  variant = 'default',
  size = 'md',
  busy = false,
  block = false,
  className,
  disabled,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={cx(
        styles.btn,
        variant === 'primary' && styles.primary,
        variant === 'ghost' && styles.ghost,
        variant === 'danger' && styles.danger,
        size === 'sm' && styles.sm,
        size === 'lg' && styles.lg,
        block && styles.block,
        className,
      )}
    >
      {busy ? <span className={styles.spinner} /> : null}
      {children}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cx(styles.spinner, className)} />;
}

export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent';

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  const toneClass =
    tone === 'ok'
      ? styles.ok
      : tone === 'warn'
        ? styles.warn
        : tone === 'danger'
          ? styles.danger
          : tone === 'info'
            ? styles.info
            : tone === 'accent'
              ? styles.accent
              : undefined;
  return <span className={cx(styles.badge, toneClass)}>{children}</span>;
}

export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className={styles.empty}>
      <div className={styles.emptyTitle}>{title}</div>
      {hint ? <div>{hint}</div> : null}
      {action}
    </div>
  );
}

export function Panel({
  title,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx(styles.panel, className)}>
      {title === undefined ? null : (
        <header className={styles.panelHead}>
          <span>{title}</span>
          {actions}
        </header>
      )}
      <div className={styles.panelBody}>{children}</div>
    </section>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange(next: boolean): void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx(styles.switch, checked && styles.switchOn)}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.thumb} />
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      {children}
      {hint ? <span className={styles.fieldHint}>{hint}</span> : null}
    </label>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cx(styles.input, className)} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={cx(styles.select, className)}>
      {children}
    </select>
  );
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cx(styles.textarea, className)} />;
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx(styles.row, className)}>{children}</div>;
}

export function Stack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx(styles.stack, className)}>{children}</div>;
}
