/* Thin React wrappers over the mockup's class names (§B4). The CSS is the
 * source of truth; these only make the variants typed. */

import type { ButtonHTMLAttributes, ReactNode } from 'react';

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

export function StatCard({ title, value, sub }: { title: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat-card">
      <h3>{title}</h3>
      <div className="val">{value}</div>
      {sub && <div className="sub">{sub}</div>}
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
