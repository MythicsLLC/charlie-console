/* The vocabulary of a report: its categories, the formats its attributes
 * come back in, and how its BI Publisher parameters are written as one line.
 *
 * Apart from the form that uses them, because a file that exports both a
 * component and a constant loses fast refresh for the component - and
 * because a pod's page reads the categories without rendering the form.
 */

import type { ReportAttributeFormat, ReportCategory } from '../../api/reports';

export const CATEGORIES: ReportCategory[] = ['lookup', 'mandatory', 'validation'];

/** The tabs use the plural; a report's type in a table, the singular. */
export const CATEGORY_TABS: Array<{ id: ReportCategory; label: string; one: string }> = [
  { id: 'validation', label: 'Validations', one: 'Validation' },
  { id: 'lookup', label: 'Lookups', one: 'Lookup' },
  { id: 'mandatory', label: 'Mandatory fields', one: 'Mandatory fields' },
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
