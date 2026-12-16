/* The vocabulary of a report: its categories, the formats its attributes
 * come back in, and how its BI Publisher parameters are written as one line.
 *
 * Apart from the form that uses them, because a file that exports both a
 * component and a constant loses fast refresh for the component - and
 * because a pod's page reads the categories without rendering the form.
 */

import type { ReportAttributeFormat, ReportCategory } from '../../api/reports';

/** One name per category: the tabs, the form's picker and a report's type in
 *  a table all read it. (The tabs once held a plural and the table a singular;
 *  the names these were renamed to read the same in both places.) */
export const CATEGORY_TABS: Array<{ id: ReportCategory; label: string }> = [
  { id: 'validation', label: 'Configuration' },
  { id: 'lookup', label: 'Common Lookup and ValueSets' },
  { id: 'mandatory', label: 'Mandatory Fields' },
];

export const ATTRIBUTE_FORMATS: ReportAttributeFormat[] = ['xlsx', 'csv'];

/** "P_ACTIVE=Y, P_BG=Global" <-> {P_ACTIVE: 'Y', P_BG: 'Global'} */
export const paramsText = (params: Record<string, string>) =>
  Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');

export const parseParams = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split(',')
      .map((pair) => pair.split('='))
      .filter(([k]) => k?.trim())
      .map(([k, ...v]) => [k!.trim(), v.join('=').trim()]),
  );
