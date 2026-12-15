/* The three ways a list of reports is narrowed: a module, a category, and
 * what was typed.
 *
 * One implementation, because there are three lists of reports - the Report
 * Library, the reports a pod has, and the library as a pod is choosing from
 * it - and narrowing them differently would be the kind of difference
 * nobody chose. The dialogs only ever had a search box and the category
 * tabs, so a module was a column you could read but not narrow by, which is
 * the first thing a customer running several of them wants to do.
 *
 * The controls are `ReportFilters`, in their own file so this one holds no
 * component: a module that exports both is rebuilt differently by the dev
 * server and loses its state on every edit.
 */

import { useMemo, useState } from 'react';

import { useCatalog } from '../../api/core';
import { type Report, type ReportCategory } from '../../api/reports';

export interface ReportFilter {
  /** What is left after all three narrowings. */
  shown: Report[];
  /** What the module alone left: what the category counts are of. */
  inModule: Report[];
  /** The HDL Library's modules, which the select offers. Fetched by the
   *  hook rather than by the controls: the hook is called at the top of a
   *  page, and the controls are often inside a branch that waits for the
   *  reports, which would leave the two requests queueing behind each other
   *  instead of going out together. */
  modules: { id: number; name: string }[];
  /** Whether anything is narrowing the list, for an empty note to say so. */
  narrowed: boolean;
  controls: {
    text: string;
    setText: (text: string) => void;
    moduleId: number | null;
    setModuleId: (id: number | null) => void;
    category: ReportCategory | null;
    setCategory: (category: ReportCategory | null) => void;
  };
}

/** `null` is every module; `0` is the reports filed under none, which is a
 *  question worth asking on its own - it is what still has to be filed. */
export function useReportFilter(reports: Report[]): ReportFilter {
  const catalog = useCatalog();
  const [text, setText] = useState('');
  const [moduleId, setModuleId] = useState<number | null>(null);
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const loaded = catalog.data;

  return useMemo(() => {
    const needle = text.trim().toLowerCase();
    const inModule = reports.filter(
      (r) => moduleId === null || (moduleId === 0 ? r.moduleId === null : r.moduleId === moduleId),
    );
    const shown = inModule.filter(
      (r) =>
        (category === null || r.category === category) &&
        (!needle || [r.name, r.catalogPath, r.tableName, r.moduleName].join(' ').toLowerCase().includes(needle)),
    );
    return {
      shown,
      inModule,
      modules: loaded ?? [],
      narrowed: moduleId !== null || category !== null || needle !== '',
      controls: { text, setText, moduleId, setModuleId, category, setCategory },
    };
  }, [reports, loaded, text, moduleId, category]);
}
