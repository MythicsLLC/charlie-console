/* Icons: Lucide, under product names, with the house defaults in one place.
 *
 * Why a library and not hand-drawn paths: an icon set is only an icon set if
 * every glyph was drawn on the same grid by the same hand. Lucide is 24-unit,
 * 2-unit stroke, round caps and joins, and it has a glyph for everything this
 * product will ever need, so the twentieth icon still matches the first. What
 * it replaced was emoji - a colour folder on Windows and a grey tray on
 * macOS, unable to take a colour and never the weight of the text beside it.
 *
 * Everything goes through `icon()` so the defaults are set once: 20px, which
 * is one line of 13px body text, and stroke 1.75, which sits with IBM Plex
 * Sans at the weights this app uses (Lucide's own 2 is heavy beside it).
 * Colour is inherited, so an icon is coloured by the thing it sits in.
 *
 * Decorative by default: the sentence beside an icon carries the meaning, so
 * the glyph is hidden from screen readers. Pass `title` only where the icon
 * is the whole control, and it becomes a labelled image instead.
 */

import {
  CalendarDays,
  CircleAlert,
  FileSpreadsheet,
  Check as LucideCheck,
  X as LucideX,
  UploadCloud,
  type LucideIcon,
  type LucideProps,
} from 'lucide-react';

export interface IconProps extends Omit<LucideProps, 'ref'> {
  /** Names the icon for screen readers. Omit for decoration. */
  title?: string;
}

function icon(Glyph: LucideIcon, name: string) {
  function Icon({ size = 20, strokeWidth = 1.75, title, ...rest }: IconProps) {
    return (
      <Glyph
        size={size}
        strokeWidth={strokeWidth}
        focusable="false"
        {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
        {...rest}
      />
    );
  }
  Icon.displayName = name;
  return Icon;
}

/** A workbook. */
export const SheetIcon = icon(FileSpreadsheet, 'SheetIcon');
/** How this customer writes dates. */
export const CalendarIcon = icon(CalendarDays, 'CalendarIcon');
/** Hand a file over. */
export const UploadIcon = icon(UploadCloud, 'UploadIcon');
/** Something to know before pressing the button, or a refusal. */
export const AlertIcon = icon(CircleAlert, 'AlertIcon');
/** Matched, landed, done. */
export const CheckIcon = icon(LucideCheck, 'CheckIcon');
/** Dismiss. */
export const CloseIcon = icon(LucideX, 'CloseIcon');
