/* The controls behind `useReportFilter`, for a `.cloud-toolbar` to hold. */

import { cx } from '@charlie/ui';
import { type RefObject } from 'react';

import { type Report } from '../../api/reports';
import { type ReportFilter } from './filter';
import { CATEGORY_TABS } from './report';

export function ReportFilters({
  reports,
  filter,
  boxRef,
}: {
  /** The whole list, which the module counts are of: that is the question
   *  the select answers - how many of these belong to each module. The
   *  category counts are of what the module has already left, so each says
   *  what pressing it would really give. */
  reports: Report[];
  filter: ReportFilter;
  boxRef?: RefObject<HTMLInputElement | null>;
}) {
  const { text, setText, moduleId, setModuleId, category, setCategory } = filter.controls;
  const unfiled = reports.filter((r) => r.moduleId === null).length;

  return (
    <>
      <input
        aria-label="Filter the reports"
        placeholder="Filter by name, path or table…"
        ref={boxRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {/* Module first after the box: it is the widest of the three, and the
          one a person usually knows before anything else about the report
          they are after. */}
      <select
        className="rl-module"
        aria-label="Module"
        value={moduleId === null ? '' : String(moduleId)}
        onChange={(e) => setModuleId(e.target.value === '' ? null : Number(e.target.value))}
      >
        <option value="">Every module</option>
        {filter.modules.map((m) => (
          <option key={m.id} value={String(m.id)}>
            {m.name} ({reports.filter((r) => r.moduleId === m.id).length})
          </option>
        ))}
        {unfiled > 0 && <option value="0">No module ({unfiled})</option>}
      </select>
      <div className="view-toggle rl-cats" role="group" aria-label="Category">
        {[{ id: null, label: 'All' }, ...CATEGORY_TABS].map((tab) => (
          <button
            type="button"
            key={tab.label}
            className={cx('view-opt', category === tab.id && 'active')}
            aria-pressed={category === tab.id}
            onClick={() => setCategory(tab.id)}
          >
            {tab.label}{' '}
            <span className="rl-cat-n">
              {tab.id === null ? filter.inModule.length : filter.inModule.filter((r) => r.category === tab.id).length}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}
