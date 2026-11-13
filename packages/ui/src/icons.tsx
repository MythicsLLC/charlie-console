/* Icons: real vector glyphs, not emoji.
 *
 * An emoji is a font, and every OS ships its own. 🗂 was a colour folder on
 * Windows, a grey tray on macOS and a different grey tray on Android - three
 * pictures for one idea, none of them the weight of the text beside them, and
 * none of them able to take a colour. These are drawn on one 24-unit grid at
 * one stroke weight, inherit `currentColor`, and scale with the type they sit
 * next to (§HIG Icons: one visual language, weight-matched to adjacent text).
 *
 * Each is decorative by default: the sentence beside an icon carries the
 * meaning, so the glyph is `aria-hidden` and a screen reader skips it. Pass a
 * `title` only where the icon is the whole control, and the wrapper gives it
 * `role="img"` and a label.
 */

import type { SVGProps } from 'react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  /** Edge length in px. Default 20: one line of 13px body text. */
  size?: number;
  /** Names the icon for screen readers. Omit for decoration. */
  title?: string;
}

function Glyph({ size = 20, title, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** A workbook: a sheet with the ruled grid that makes it a spreadsheet. */
export function SheetIcon(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="3.25" y="3.25" width="17.5" height="17.5" rx="2.75" />
      <path d="M3.25 9h17.5M3.25 15h17.5M9.5 3.25v17.5" />
    </Glyph>
  );
}

/** A calendar: the month block, with the day the date format decides marked. */
export function CalendarIcon(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="3.25" y="5" width="17.5" height="15.75" rx="2.75" />
      <path d="M3.25 9.75h17.5M8 3.25v3.5M16 3.25v3.5" />
      <path d="M7.75 14h2.5" />
    </Glyph>
  );
}

/** Choosing a file: into the workbook, from above. */
export function UploadIcon(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M12 15.25V3.75M8.25 7.5 12 3.75l3.75 3.75" />
      <path d="M4 14.5v3.75a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V14.5" />
    </Glyph>
  );
}

/** Something to know before pressing the button. */
export function AlertIcon(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M12 7.5v5.25" />
      <circle cx="12" cy="16.25" r="0.9" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

/** Matched, landed, done. */
export function CheckIcon(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M4.75 12.5 9.5 17.25 19.25 7" />
    </Glyph>
  );
}

/** Dismiss. Drawn, so it is the same cross at every size and weight. */
export function CloseIcon(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M6.25 6.25 17.75 17.75M17.75 6.25 6.25 17.75" />
    </Glyph>
  );
}
