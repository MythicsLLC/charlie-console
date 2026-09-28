import type { CSSProperties } from 'react';

/** A CSS custom property for the `style` prop. React applies it through the
 *  CSSOM, which the strict CSP allows (it only forbids inline style markup). */
export function cssVar(name: string, value: number | string): CSSProperties {
  return { [name]: value } as CSSProperties;
}

/** A percentage width for meters, clamped to 0–100. */
export function widthPct(done: number, total: number): CSSProperties {
  return { width: `${total ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0}%` };
}
