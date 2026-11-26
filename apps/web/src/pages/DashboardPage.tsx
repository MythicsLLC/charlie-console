/* The customer dashboard (Phase 5): the only page a Customer account sees.
 * Everything on it is that customer's own pods' pushes — the API sends
 * nothing else — laid out to answer at a glance: is our data landing, how
 * much, and what went wrong. Read-only: customers never see files, logs or
 * credentials.
 *
 * It speaks to the customer: a greeting and one plain sentence on how their
 * data is doing, the people loading it, each pod's health, and the loads as
 * a day-by-day story. Outcome colours never carry meaning alone: every
 * outcome also has an icon and words. */

import { Badge, cx, EmptyNote } from '@charlie/ui';
import { Fragment, useRef, useState } from 'react';

import { uploadsCsvUrl, useDashboard, type DashboardPod } from '../api/audit';
import { useSignedIn } from '../api/auth';
import type { Upload } from '../api/uploads';
import { LoadsChart } from '../features/dashboard/LoadsChart';
import {
  byDay,
  clock,
  dayHeading,
  greeting,
  headline,
  landing,
  objects,
  outcome,
  podHealth,
  RANGES,
  sum,
  summary,
  team,
  type Range,
} from '../features/dashboard/model';
import { useIntro } from '../features/dashboard/useIntro';
import { resultLine } from '../features/journey/pushText';
import { UploadModal } from '../features/pushes/UploadModal';
import { plural, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';

const RING_R = 52;
const RING_C = 2 * Math.PI * RING_R;
const FEED_LENGTH = 12;

const fmt = (n: number): string => n.toLocaleString();

function Ring({ pct }: { pct: number }) {
  return (
    <svg className="dash-ring" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r={RING_R} className="dash-ring-track" />
      <circle
        cx="60"
        cy="60"
        r={RING_R}
        className="dash-ring-fill"
        strokeDasharray={`${((pct / 100) * RING_C).toFixed(1)} ${RING_C.toFixed(1)}`}
      />
    </svg>
  );
}

function Feed({ uploads, onOpen }: { uploads: Upload[]; onOpen: (id: number) => void }) {
  const shown = uploads.slice(0, FEED_LENGTH);
  return (
    <ol className="dash-feed" aria-label="What's been happening">
      {shown.map((u, i) => {
        // Activity, as a story grouped by day.
        const day = dayHeading(u.startedAt);
        const earlier = shown[i - 1];
        const newDay = !earlier || dayHeading(earlier.startedAt) !== day;
        const { verb, tail } = landing(u);
        const { icon, tone } = outcome(u);
        return (
          <Fragment key={u.id}>
            {newDay && <li className="dash-day">{day}</li>}
            <li>
              <button type="button" className={cx('dash-event', tone)} onClick={() => onOpen(u.id)}>
                <span className="dash-event-icon" aria-hidden="true">
                  {icon}
                </span>
                <span className="dash-event-text">
                  <span>
                    <b className="mono">{u.fileName}</b> {verb} <b>{u.podName}</b>
                    {tail}
                  </span>
                  <span className="dim">
                    {u.module} › {u.businessObject} · {resultLine(u)} · by {u.startedBy}
                  </span>
                </span>
                <span className="dash-event-time">{clock(u.startedAt)}</span>
              </button>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

function PodCard({
  pod,
  uploads,
  focus,
  onPick,
}: {
  pod: DashboardPod;
  uploads: Upload[];
  focus: number | null;
  onPick: (id: number | null) => void;
}) {
  const last = uploads[0];
  const health = podHealth(last);
  const on = focus === pod.id;
  return (
    <button
      type="button"
      className={cx('dash-pod', health.tone, on && 'is-focus', focus !== null && !on && 'is-dim')}
      aria-pressed={on}
      title={on ? 'Show all your pods' : `Show only ${pod.name}`}
      onClick={() => onPick(on ? null : pod.id)}
    >
      <div className="dash-pod-head">
        <b>{pod.name}</b>
        <Badge>{pod.env}</Badge>
      </div>
      <div className="dash-health">
        <span className="dash-health-dot" aria-hidden="true" />
        <b>{health.label}</b>
      </div>
      <div className="dim dash-health-note">
        {health.note}
        {last && ` · ${relTime(last.startedAt)}`}
      </div>
      <dl className="dash-pod-facts">
        <div>
          <dt>Loads</dt>
          <dd>{pod.pushes}</dd>
        </div>
        <div>
          <dt>Records in</dt>
          <dd>{fmt(sum(uploads, 'loaded'))}</dd>
        </div>
        <div>
          <dt>In error</dt>
          <dd>{fmt(sum(uploads, 'errors'))}</dd>
        </div>
      </dl>
    </button>
  );
}

export function DashboardPage() {
  const me = useSignedIn();
  const board = useDashboard();
  const [podId, setPodId] = useState<number | null>(null);
  const [range, setRange] = useState<Range>(14);
  const [open, setOpen] = useState<number | null>(null);
  const ease = useIntro(`${podId}|${range}`);
  // The link `x` follows: the download belongs to the anchor, so the key
  // presses it rather than building the same URL again.
  const csv = useRef<HTMLAnchorElement | null>(null);

  /* The page's own keys. Read-only page, so they are the three things on it
   * that change what is being shown. The range turns rather than taking a
   * key each: three lengths, one key. */
  const turn = RANGES[(RANGES.indexOf(range) + 1) % RANGES.length]!;
  usePageShortcuts([
    { key: 'x', label: 'Export CSV', run: () => csv.current?.click() },
    { key: 'r', label: `Loads per day: show ${turn} days`, run: () => setRange(turn) },
    {
      key: 'a',
      label: podId === null ? 'Show every pod — already showing them all' : 'Show every pod',
      disabled: podId === null,
      run: () => setPodId(null),
    },
  ]);

  if (!board.data) return <PageState error={board.error} />;

  const pods = board.data.pods;
  const all = board.data.uploads;
  const focus = pods.find((p) => p.id === podId) ?? null;
  const uploads = focus ? all.filter((u) => u.podId === focus.id) : all;
  const totals = summary(uploads);
  const people = team(uploads);
  const groups = objects(uploads);
  const last = uploads[0];
  const count = (n: number) => fmt(Math.round(n * ease));

  return (
    <div className="page">
      <div className="dash">
        <header className="dash-hero">
          <div className="dash-hero-text">
            <div className="dash-kicker">
              {greeting(new Date().getHours())}, {pods[0]?.customer ?? me.displayName}
            </div>
            <h1>{headline(uploads)}</h1>
            <div className="dash-hero-meta">
              {totals.running > 0 && (
                <span className="dash-live">
                  <span className="push-dot" />
                  Live — updating as it lands
                </span>
              )}
              <span>
                {focus ? (
                  <>
                    Showing <b>{focus.name}</b> only
                  </>
                ) : (
                  `${plural(pods.length, 'pod')}: ${pods.map((p) => p.name).join(', ')}`
                )}
              </span>
              {last && <span>Last load {relTime(last.startedAt)}</span>}
              <a ref={csv} href={uploadsCsvUrl(null, focus?.id ?? null)} download>
                Export CSV
              </a>
            </div>
            {pods.length > 1 && (
              <div className="dash-filter" role="group" aria-label="Show">
                <button
                  type="button"
                  className={cx('dash-chip', !focus && 'is-on')}
                  aria-pressed={!focus}
                  onClick={() => setPodId(null)}
                >
                  All pods
                </button>
                {pods.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    className={cx('dash-chip', focus?.id === p.id && 'is-on')}
                    aria-pressed={focus?.id === p.id}
                    onClick={() => setPodId(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="dash-hero-ring" role="img" aria-label={`${totals.rate}% of finished loads went in cleanly`}>
            <Ring pct={ease > 0 ? totals.rate : 0} />
            <div className="dash-ring-label">
              <b>
                {count(totals.rate)}
                <i>%</i>
              </b>
              <span>landed cleanly</span>
            </div>
          </div>
        </header>

        <section className="dash-kpis" aria-label="Totals">
          <div className="dash-kpi">
            <span>Loads</span>
            <b>{count(uploads.length)}</b>
            <small>{totals.week} this week</small>
          </div>
          <div className="dash-kpi">
            <span>Records loaded</span>
            <b>{count(totals.loaded)}</b>
            <small>into {focus ? focus.name : 'your pods'}</small>
          </div>
          <div className="dash-kpi">
            <span>Records in error</span>
            <b>{count(totals.errors)}</b>
            <small>{totals.attention ? `across ${plural(totals.attention, 'load')}` : 'none — nicely done'}</small>
          </div>
          <div className="dash-kpi">
            <span>Your team</span>
            <b>{count(people.length)}</b>
            <small>{people.length === 1 ? 'person' : 'people'} loading your data</small>
          </div>
        </section>

        <div className="dash-grid">
          <section className="dash-card">
            <div className="dash-card-head">
              <h2>Loads per day</h2>
              <div className="dash-range" role="group" aria-label="Range">
                {RANGES.map((n) => (
                  <button
                    type="button"
                    key={n}
                    className={cx('dash-range-btn', n === range && 'is-on')}
                    aria-pressed={n === range}
                    onClick={() => setRange(n)}
                  >
                    {n} days
                  </button>
                ))}
              </div>
            </div>
            <LoadsChart days={byDay(uploads, range)} />
          </section>
          <section className="dash-card">
            <div className="dash-card-head">
              <h2>Your team</h2>
              <span className="dim">Who's loading your data</span>
            </div>
            {people.length ? (
              <ul className="dash-team" aria-label="Your team">
                {people.map((p) => (
                  <li className="dash-person" key={p.name}>
                    <span className="dash-avatar" aria-hidden="true">
                      {p.name.charAt(0).toUpperCase()}
                    </span>
                    <div className="dash-person-text">
                      <b>{p.name}</b>
                      <span className="dim">
                        {plural(p.loads, 'load')} · {fmt(p.records)} {p.records === 1 ? 'record' : 'records'} · last{' '}
                        {relTime(p.last)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyNote>No one has loaded anything yet.</EmptyNote>
            )}
          </section>
        </div>

        <section className="dash-pods" aria-label="Your pods">
          {pods.length ? (
            pods.map((pod) => (
              <PodCard
                key={pod.id}
                pod={pod}
                uploads={all.filter((u) => u.podId === pod.id)}
                focus={focus?.id ?? null}
                onPick={setPodId}
              />
            ))
          ) : (
            <EmptyNote>No pods are linked to your account yet. Ask your Mythics contact.</EmptyNote>
          )}
        </section>

        <div className="dash-grid dash-grid-even">
          <section className="dash-card">
            <div className="dash-card-head">
              <h2>What's been happening</h2>
              <span className="dim">Open one to see every step</span>
            </div>
            {uploads.length ? (
              <Feed uploads={uploads} onOpen={setOpen} />
            ) : (
              <EmptyNote>Nothing has been loaded yet.</EmptyNote>
            )}
          </section>
          <section className="dash-card">
            <div className="dash-card-head">
              <h2>By business object</h2>
              <span className="dim">What's gone in</span>
            </div>
            {groups.length ? (
              <ul className="dash-objects">
                {groups.map((g) => {
                  const { icon, tone } = outcome(g.latest);
                  return (
                    <li className="dash-object" key={g.key}>
                      <span className={cx('dash-event-icon', tone)} aria-hidden="true">
                        {icon}
                      </span>
                      <div className="dash-object-text">
                        <b>{g.businessObject}</b>
                        <span className="dim">
                          {g.podName} · {plural(g.loads, 'load')} · last {relTime(g.latest.startedAt)}
                        </span>
                      </div>
                      <div className="dash-object-nums">
                        <b>{fmt(g.loaded)}</b>
                        <span>in</span>
                        {g.errors > 0 && (
                          <>
                            <b className="is-bad">{fmt(g.errors)}</b>
                            <span>errors</span>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyNote>Nothing yet.</EmptyNote>
            )}
          </section>
        </div>
      </div>
      {open !== null && <UploadModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
