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
  ChevronDown,
  CircleAlert,
  ClipboardCheck,
  ClipboardList,
  FileChartColumn,
  FileSpreadsheet,
  Gauge,
  History,
  Layers,
  LayoutDashboard,
  Library,
  X as LucideX,
  ScrollText,
  Server,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  Users,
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
/** A field that opens a list: the same mark a native select draws. */
export const ChevronIcon = icon(ChevronDown, 'ChevronIcon');
/** Dismiss. */
export const CloseIcon = icon(LucideX, 'CloseIcon');

/* ------------------------------------------------------------ navigation
 * One per page in the sidebar (`apps/web/src/app/pages.ts`). These were the
 * last glyphs in the app: ◷ ☁ ≡ ⚙ ▤ ◫ ▪ ✦, typed as text, so they were drawn
 * by whatever font had them - never the stroke of the icons beside them, and
 * ▤ stood for two different libraries at once. Each page now has one of its
 * own, from the same set as everything else. */

/** Where things stand across every pod and workspace. */
export const OverviewIcon = icon(LayoutDashboard, 'OverviewIcon');
/** What a customer's own loads did. */
export const DashboardIcon = icon(Gauge, 'DashboardIcon');
/** A pod paired with part of the HDL catalog. */
export const WorkspaceIcon = icon(Layers, 'WorkspaceIcon');
/** Validation runs, newest first. */
export const RunsIcon = icon(History, 'RunsIcon');
/** Every push to a pod, and how it went. */
export const AuditIcon = icon(ClipboardCheck, 'AuditIcon');
/** Every call made to a pod's instance. */
export const LogsIcon = icon(ScrollText, 'LogsIcon');
/** Checks that run before data loads. */
export const RulesIcon = icon(ShieldCheck, 'RulesIcon');
/** BI Publisher reports. */
export const ReportsIcon = icon(FileChartColumn, 'ReportsIcon');
/** Modules, business objects, components and their templates. */
export const HdlLibraryIcon = icon(Library, 'HdlLibraryIcon');
/** The workbook a business object is collected in: a form to fill in. */
export const CollectionIcon = icon(ClipboardList, 'CollectionIcon');
/** A customer environment. */
export const PodsIcon = icon(Server, 'PodsIcon');
/** Who may come in, and to what. */
export const UsersIcon = icon(Users, 'UsersIcon');
/** Plain English into verified SQL. */
export const AiIcon = icon(Sparkles, 'AiIcon');
