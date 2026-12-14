/* Thin React wrappers over the mockup's class names (§B4). The CSS is the
 * source of truth; these only make the variants typed. */

import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export type ButtonVariant = 'default' | 'primary' | 'tint' | 'ghost' | 'danger';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'md' | 'sm';
  block?: boolean;
  /** Why the action is blocked. Disables the button and becomes its tooltip. */
  blockedReason?: string;
}

export function Button({
  variant = 'default',
  size = 'md',
  block,
  blockedReason,
  className,
  type = 'button',
  disabled,
  title,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'btn',
        variant !== 'default' && `btn-${variant}`,
        size === 'sm' && 'btn-sm',
        block && 'btn-block',
        className,
      )}
      disabled={disabled || !!blockedReason}
      title={blockedReason ?? title}
      {...rest}
    />
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: icon buttons have no visible text. */
  label: string;
}

export function IconButton({ label, className, type = 'button', ...rest }: IconButtonProps) {
  return <button type={type} className={cx('icon-btn', className)} aria-label={label} title={label} {...rest} />;
}

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';

/** Status is never colour alone: always pass a word, and usually `dot`. */
export function Pill({ tone = 'neutral', dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span className={cx('pill', tone !== 'neutral' && tone)}>
      {dot && <span className="pill-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function Badge({ children }: { children: ReactNode }) {
  return <span className="badge">{children}</span>;
}

export function PodChip({ children }: { children: ReactNode }) {
  return <span className="pod-chip">{children}</span>;
}

export function Panel({ children, pad, className }: { children: ReactNode; pad?: boolean; className?: string }) {
  return <section className={cx('panel', pad && 'panel-pad', className)}>{children}</section>;
}

export function PanelHeader({ title, intro, actions }: { title: ReactNode; intro?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="panel-header">
      <div>
        <h2>{title}</h2>
        {intro && <p>{intro}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Page intros are one short sentence (§B5). */
export function PageHeader({ title, intro, actions }: { title: ReactNode; intro?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {intro && <p>{intro}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

/* A number with a word over it.
 *
 * The word is not a heading. It used to be an `h3`, which put four false
 * sections - "Workspaces", "Succeeded", "With errors", "Failed" - into the
 * outline of every page carrying tiles, and skipped a level getting there
 * (the page's own `h1` is the only heading above them). Somebody moving
 * by heading landed on four labels that led nowhere.
 *
 * It is a group named by its word instead, so the tile is read as the one
 * thing it is: "Workspaces, 4". */
export function StatCard({ title, value, sub }: { title: string; value: ReactNode; sub?: ReactNode }) {
  const label = useId();
  return (
    <div className="stat-card" role="group" aria-labelledby={label}>
      <p className="stat-title" id={label}>
        {title}
      </p>
      <div className="val">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

/** The centred line anything shows while it waits, with an arc turning
 *  above it. The mockup's `.loading` is the line; `.loading-arc` is the arc. */
export function Loading({ children = 'Loading…' }: { children?: ReactNode }) {
  return (
    <div className="loading loading-arc" role="status">
      {children}
    </div>
  );
}

export function EmptyNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-note">
      <div>{children}</div>
      {action}
    </div>
  );
}

/* ------------------------------------------------------------ status */

const TONES: Record<string, Tone> = {
  Connected: 'success',
  Passed: 'success',
  Succeeded: 'success',
  Approved: 'success',
  'Completed with errors': 'warning',
  // A rule that flagged records but does not stop the load.
  Warning: 'warning',
  'In progress': 'accent',
  Queued: 'accent',
  Configured: 'accent',
  Unreachable: 'danger',
  // Answered, but refused the service account: fixable by an administrator.
  Rejected: 'warning',
  Failed: 'danger',
  Cancelled: 'neutral',
  Error: 'danger',
};

/** The one status control: a dot plus a word, coloured by what the word means. */
export function StatePill({ label }: { label: string }) {
  return (
    <Pill tone={TONES[label] ?? 'neutral'} dot>
      {label}
    </Pill>
  );
}

export function UserChip({ name, admin }: { name: string; admin?: boolean }) {
  if (!name) return <span className="dim">—</span>;
  return (
    <span className={cx('user-chip', admin && 'admin')}>
      <span className="dot" aria-hidden="true">
        {name.charAt(0).toUpperCase()}
      </span>
      {name}
    </span>
  );
}

export function Tag({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return <span className={cx('tag', mono && 'mono')}>{children}</span>;
}

/* ------------------------------------------------------------ inputs */

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  indeterminate?: boolean;
}

/** `.checkbox`, with the indeterminate state HTML can only set from script. */
export function Checkbox({ indeterminate = false, className, ...rest }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" className={cx('checkbox', className)} {...rest} />;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx('switch', checked && 'on', disabled && 'is-locked')}
      onClick={() => onChange(!checked)}
    >
      <i aria-hidden="true" />
    </button>
  );
}

/** A horizontally scrollable table. Focusable and labelled, so keyboard users
 *  can scroll it even when it holds nothing else to focus (WCAG 2.1.1). */
export function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}
