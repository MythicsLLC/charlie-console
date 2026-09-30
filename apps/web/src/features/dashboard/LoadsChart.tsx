/* Loads per day: one series, a tooltip per column, and the same numbers as a
 * table. Drawn at the width it is shown at, so it redraws rather than
 * stretches when the sidebar collapses or the window resizes. */

import { useEffect, useRef, useState } from 'react';

import { cssVar } from '../../lib/css';
import { breakdown, CHART_H, chartBars, dayLabel, type Bar, type Day } from './model';

/** Half the widest tooltip: keeps it inside the card at either end. */
const TIP_EDGE = 90;

export function LoadsChart({ days }: { days: Day[] }) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [tip, setTip] = useState<Bar | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry?.contentRect.width ?? 0);
      if (w) setWidth((was) => (Math.abs(w - was) < 2 ? was : w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const chart = chartBars(days, width);
  const tipX = tip && Math.min(Math.max(tip.slotX + tip.slotWidth / 2, TIP_EDGE), chart.width - TIP_EDGE);

  return (
    <>
      <div className="dash-chart-wrap" onMouseLeave={() => setTip(null)}>
        <div className="dash-chart-host" ref={host}>
          <svg
            className="dash-chart"
            width={chart.width}
            height={CHART_H}
            viewBox={`0 0 ${chart.width} ${CHART_H}`}
            // A group, not an image: its columns take focus and speak for themselves.
            role="group"
            aria-label={`Loads per day over the last ${days.length} days`}
          >
            <line className="dash-gridline" x1={chart.left} x2={chart.width} y1={chart.top} y2={chart.top} />
            <text className="dash-tick" x={chart.left - 8} y={chart.top + 4} textAnchor="end">
              {chart.max}
            </text>
            <line className="dash-axis" x1={chart.left} x2={chart.width} y1={chart.baseline} y2={chart.baseline} />
            <text className="dash-tick" x={chart.left - 8} y={chart.baseline + 4} textAnchor="end">
              0
            </text>
            {chart.bars.map((bar) => [
              bar.path && <path key={`b${bar.slotX}`} className="dash-bar" d={bar.path} />,
              bar.label && (
                <text
                  key={`l${bar.slotX}`}
                  className="dash-tick"
                  x={bar.x + bar.width / 2}
                  y={CHART_H - 6}
                  textAnchor="middle"
                >
                  {bar.label}
                </text>
              ),
              // A hit target the full column tall, bigger than the mark.
              <rect
                key={`h${bar.slotX}`}
                className="dash-hit"
                x={bar.slotX}
                y={chart.top}
                width={bar.slotWidth}
                height={chart.baseline - chart.top}
                tabIndex={0}
                role="img"
                aria-label={bar.tip}
                onMouseEnter={() => setTip(bar)}
                onFocus={() => setTip(bar)}
                onBlur={() => setTip(null)}
              />,
            ])}
          </svg>
        </div>
        {tip && tipX !== null && (
          <div className="dash-tip" role="status" style={cssVar('--tip-x', `${tipX}px`)}>
            {tip.tip}
          </div>
        )}
      </div>
      <details className="dash-table-toggle">
        <summary>Show as a table</summary>
        <table className="table dash-table">
          <thead>
            <tr>
              <th>Day</th>
              <th className="num">Loads</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {days
              .slice()
              .reverse()
              .map((day) => (
                <tr key={day.date.getTime()}>
                  <td>{dayLabel(day.date)}</td>
                  <td className="num">{day.pushes.length}</td>
                  <td className="dim">{breakdown(day.pushes)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
