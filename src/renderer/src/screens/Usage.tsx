import { fmtBytes } from '../lib/format';
import { ReportExport } from '../components/ReportExport';
import { ReportHistory } from '../components/ReportHistory';
import type { Route } from '../store/app';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EARNINGS_RANGES, type DeployedNode, type EarningsBar, type EarningsRange, type NodeLiveStatus } from '../../../shared/types';
import { averageDays } from '../lib/on-record';
import { nodeHealth } from '../../../shared/node-health';
import {
  PAID_BY,
  usageBytes,
  type PaidBy,
  type UsageExport, type SessionSort, type UsageTableSelection,
  type UsageFilter,
  type UsageMeasure,
  type UsageNodeRow,
  type UsagePeople,
  type UsageQuery,
  type UsageSessionRow,
  type UsageSplit,
  type UsageSummary,
  type UsageUsers,
  type UserSort,
} from '../../../shared/usage';
import { PageHeader } from '../components/PageHeader';
import { NodeReportLink } from '../components/NodeReportLink';
import { MIcon } from '../components/MIcon';
import { CountryFlag } from '../components/CountryFlag';
import { barLabel } from '../components/EarningsChart';
import { UsageChart } from '../components/UsageChart';
import { connectedOf, unnamedText, usersText } from '../lib/users';
import { onNodeRead } from '../lib/node-read';
import { UsersChart } from '../components/UsersChart';
import { TablePager, usePager } from '../components/TablePager';
import { useApp } from '../store/app';
import { countryName } from '../lib/country-name';
import { relativeTime, shortAddr, fmtShare } from '../lib/format';
import {
  DEFAULT_VIEW,
  PAID_BY_COLOR,
  PAID_BY_LABEL,
  PAID_BY_SHORT,
  PROTOCOLS,
  PROTOCOL_IDS,
  clean,
  duration,
  inUnit,
  isFiltered,
  protocolName,
  saveView,
  savedView,
  unitFor,
  withUnit,
  type Unit,
} from '../lib/usage-view';
import { StatusChip } from './Nodes';
import { type Msg, dateFormat, msg, numberFormat, t } from '../i18n';
import { Figure } from './earnings-tabs/parts';
import './nodes.css';
import './earnings.css';
import './usage.css';

/**
 * Usage: how many people used the nodes, how much they used, how it was paid, and on which node.
 *
 * Three levels: how many and how much (the strip), how and when (users, then data and time), which
 * node, which user and which session (the tables and their opened rows). Data is the main figure; one switch turns the chart, the
 * payment card and the table to connected time. A filter applies to every figure on the page.
 * Everything comes from the usage ledger (main/services/usage.ts), which also keeps removed nodes.
 */

const RANGE_LABEL: Record<EarningsRange, Msg> = { '24h': msg('24 hours'), '7d': msg('7 days'), '30d': msg('30 days'), '90d': msg('90 days'), all: msg('All time') };
const day = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = dateFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const clock = dateFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const count = numberFormat({ maximumFractionDigits: 0 });
const perUser = numberFormat({ maximumFractionDigits: 1 });
const hourLabel = (hour: number): string => clock.format(new Date(2024, 0, 1, hour % 24));
const share = fmtShare;
const ago = (at: number): string => relativeTime(new Date(at).toISOString());

/** Every byte of a row, with those whose direction was not recorded. */
const served = (u: { rx: number; tx: number; mixed: number }): number => usageBytes(u) + u.mixed;

// ─── Data ───

interface UsageData {
  error?: string;
  summary: UsageSummary | null;
  rows: UsageNodeRow[];
  state: 'loading' | 'ready' | 'error';
  /** The view the figures are for; another one while the next answer loads, or when it failed. */
  shown: UsageQuery | null;
  /** Goes up with every answer, so opened rows and the user list are read again as well. */
  loads: number;
  reload: () => void;
}

/** The ledger's answer for a view; the last answer stays on screen while the next one loads. */
function useUsageData(q: UsageQuery): UsageData {
  const [data, setData] = useState<Omit<UsageData, 'reload'>>({ summary: null, rows: [], state: 'loading', shown: null, loads: 0 });
  const request = useRef(0);
  const reload = useCallback(() => {
    const mine = ++request.current;
    async function read() {
      try {
        const summary = await window.api.usage.summary(q);
        if (mine !== request.current) return;
        const rows = await window.api.usage.nodes(q, summary.end);
        if (mine === request.current) setData(d => ({ summary, rows, state: 'ready', shown: q, loads: d.loads + 1 }));
      } catch (err) {
        console.warn('usage: read failed', err);
        if (mine === request.current) setData(d => ({ ...d, state: 'error', error: err instanceof Error ? err.message : undefined }));
      }
    }
    void read();
  }, [q]);
  useEffect(() => {
    reload();
    const every = window.setInterval(reload, 60_000);
    // A node was read: the other pages show the new figures at once, so this one does as well.
    const stop = onNodeRead(reload);
    return () => {
      ++request.current;
      window.clearInterval(every);
      stop();
    };
  }, [reload]);
  return { ...data, reload };
}

// ─── Small parts ───

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T|undefined; options: ReadonlyArray<readonly [T, string, number?]>; onChange: (v: T) => void }) {
  return (
    <div className="nd-hosting" role="group" aria-label={label}>
      {options.map(([key, text, n]) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {text}
          {n !== undefined && <span>{n}</span>}
        </button>
      ))}
    </div>
  );
}

const Skeleton = ({ height }: { height: number }) => <div className="er-skeleton" style={{ height }} aria-hidden />;

function Protocol({ id }: { id: string }) {
  const p = PROTOCOLS[id as keyof typeof PROTOCOLS];
  return <span className="us-proto">{p && <img src={p.logo} alt="" />}{protocolName(id)}</span>;
}

/** Payment types as one bar. The amounts are always written beside or under it. */
function Mix({ parts }: { parts: ReadonlyArray<readonly [PaidBy, number]> }) {
  const total = parts.reduce((s, [, v]) => s + v, 0);
  const text = parts.filter(([, v]) => v > 0).map(([k, v]) => `${t(PAID_BY_LABEL[k])} ${share(v, total)}`).join(', ');
  if (!(total > 0)) return <span aria-hidden>—</span>;
  return (
    <div className="us-mix" role="img" aria-label={text} title={text}>
      {parts.map(([k, v]) => (v > 0 ? <i key={k} style={{ flexGrow: v, flexBasis: 0, background: PAID_BY_COLOR[k] }} /> : null))}
    </div>
  );
}

function ExportMenu({ onExport, disabled }: { onExport: (what: UsageExport) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open, disabled]);
  const item = (what: UsageExport, text: string) => (
    <button type="button" onClick={() => {
      setOpen(false);
      trigger.current?.focus();
      onExport(what);
    }}>{text}</button>
  );
  return (
    <div className="us-menu" ref={box}>
      <button type="button" ref={trigger} className="btn btn-secondary" disabled={disabled} aria-expanded={open && !disabled} onClick={() => setOpen(!open)} title={t('Save what this page shows as a CSV file')}>
        <MIcon name="download" size={15} />{t('Export CSV')}
      </button>
      {open && !disabled && (
        <div className="us-menu-list">
          {item('usage', t('Usage per node and day'))}
          {item('users', t('Users'))}
          {item('sessions', t('Sessions'))}
          {item('months', t('Months'))}
        </div>
      )}
    </div>
  );
}

// ─── Filter ───

interface Place {
  nodeId: string;
  moniker: string;
  country?: string;
}

function toggled<T extends string>(list: T[] | undefined, value: T): T[] {
  return list?.includes(value) ? list.filter((x) => x !== value) : [...(list ?? []), value];
}

function FilterPanel({ filter, places, onChange,locked }: { locked?:boolean; filter: UsageFilter; places: readonly Place[]; onChange: (f: UsageFilter) => void }) {
  const countries = [...new Set([...places.map((p) => p.country?.toUpperCase() ?? ''), ...(filter.country ?? [])])].filter((c) => /^[A-Z]{2}$/.test(c))
    .sort((a, b) => countryName(a).localeCompare(countryName(b)));
  const nodes = [...places].sort((a, b) => a.moniker.localeCompare(b.moniker));
  const set = (patch: UsageFilter) => onChange(clean({ ...filter, ...patch }));
  const option = (key: string, on: boolean, toggle: () => void, text: ReactNode) => (
    <button type="button" key={key || 'none'} className="us-option" aria-pressed={on} onClick={toggle}>{text}</button>
  );
  return (
    <section className="card us-filters" id="us-filters" aria-label={t('Filter')}>
      <span>{t('Payment')}</span>
      <div className="us-options" role="group" aria-label={t('Payment')}>
        {PAID_BY.map((k) => option(k, Boolean(filter.paidBy?.includes(k)), () => set({ paidBy: toggled(filter.paidBy, k) }),
          <><i className="us-dot" style={{ background: PAID_BY_COLOR[k] }} />{t(PAID_BY_LABEL[k])}</>))}
      </div>
      <span>{t('Protocol')}</span>
      <div className="us-options" role="group" aria-label={t('Protocol')}>
        {[...PROTOCOL_IDS, ''].map((k) => option(k, Boolean(filter.protocol?.includes(k)), () => set({ protocol: toggled(filter.protocol, k) }), <Protocol id={k} />))}
      </div>
      {!locked&&<><span>{t('Hosting')}</span>
      <div className="us-options" role="group" aria-label={t('Hosting')}>
        {(['cloud', 'local', 'unknown'] as const).map((k) => option(k, Boolean(filter.hosting?.includes(k)), () => set({ hosting: toggled(filter.hosting, k) }), k === 'cloud' ? t('Cloud') : k === 'local' ? t('Local') : t('Unknown')))}
      </div>
      </>}{countries.length > 0 && <>
        <span>{t('Country')}</span>
        <div className="us-options" role="group" aria-label={t('Country')}>
          {countries.map((k) => option(k, Boolean(filter.country?.includes(k)), () => set({ country: toggled(filter.country, k) }), <><CountryFlag code={k} />{countryName(k)}</>))}
        </div>
      </>}
      {nodes.length > 1 && <>
        <span>{t('Node')}</span>
        <select className="field-input" aria-label={t('Node')} value={filter.nodeId?.[0] ?? ''} onChange={(e) => set({ nodeId: e.target.value ? [e.target.value] : undefined })}>
          <option value="">{t('All nodes')}</option>
          {nodes.map((n) => <option key={n.nodeId} value={n.nodeId}>{n.moniker}</option>)}
        </select>
      </>}
    </section>
  );
}

function FilterChips({ filter, nodeName, onChange }: { filter: UsageFilter; nodeName: (id: string) => string; onChange: (f: UsageFilter) => void }) {
  const chips: Array<{ key: string; text: string; remove: () => void }> = [];
  const add = <T extends string>(kind: keyof UsageFilter, list: T[] | undefined, text: (v: T) => string) => {
    for (const v of list ?? []) chips.push({ key: `${kind}:${v}`, text: text(v), remove: () => onChange(clean({ ...filter, [kind]: list!.filter((x) => x !== v) })) });
  };
  add('paidBy', filter.paidBy, (k) => t(PAID_BY_LABEL[k]));
  add('protocol', filter.protocol, (k) => (k ? protocolName(k) : t('Protocol not reported')));
  add('hosting', filter.hosting, (k) => (k === 'cloud' ? t('Cloud') : k === 'local' ? t('Local') : t('Unknown')));
  add('country', filter.country, countryName);
  add('nodeId', filter.nodeId, nodeName);
  return <>
    {chips.map((c) => (
      <span className="us-chip" key={c.key}>
        <span title={c.text}>{c.text}</span>
        <button type="button" onClick={c.remove} aria-label={t('Remove filter {name}', { name: c.text })} title={t('Remove filter {name}', { name: c.text })}><MIcon name="close" size={14} /></button>
      </span>
    ))}
    {chips.length > 0 && <button type="button" className="er-link" onClick={() => onChange({})}>{t('Clear filter')}</button>}
  </>;
}

// ─── How it is paid ───

function PaidCard({ summary, unit, filter, onFilter }: { summary: UsageSummary; unit: Unit; filter: UsageFilter; onFilter: (f: UsageFilter) => void }) {
  const { measure, byPayment } = summary;
  const main = (k: PaidBy): number => (measure === 'data' ? served(byPayment[k]) : byPayment[k].seconds);
  const total = PAID_BY.reduce((s, k) => s + main(k), 0);
  const only = filter.paidBy?.length === 1 ? filter.paidBy[0] : undefined;
  const bytes = served(summary);
  const dataUnit = unitFor('data', bytes);
  return (
    <section className="er-card" aria-labelledby="us-paid-title">
      <header className="card-header er-card-h"><h2 className="card-title" id="us-paid-title">{t('Usage by payment type')}</h2></header>
      <div className="er-card-b">
        {total > 0 && <Mix parts={PAID_BY.map((k) => [k, main(k)] as const)} />}
        <div className="us-payment-columns">
          <div className="us-payment-head">
            <span>{t('Payment')}</span>
            <span>{t(measure === 'data' ? 'Data served' : 'Connected time')}</span>
            <span>%</span>
          </div>
        <ul className="us-paid">
          {PAID_BY.filter(k => k !== 'unknown').map((k) => {
            const p = byPayment[k];
            return (
              <li key={k}>
                <button type="button" aria-pressed={only === k} onClick={() => onFilter(clean({ ...filter, paidBy: only === k ? undefined : [k] }))}
                  title={only === k ? t('Show all payment types') : t('Show only this payment type')}>
                  <i className="us-dot" style={{ background: PAID_BY_COLOR[k] }} />
                  <span className="us-paid-name">{t(PAID_BY_LABEL[k])}</span>
                  <span className="us-paid-main">{withUnit(main(k), unit)}</span>
                  <span className="us-paid-share">{share(main(k), total)}</span>
                  <small>
                    {measure === 'data' ? t('{time} connected', { time: duration(p.seconds) }) : withUnit(served(p), dataUnit)}
                    {', '}
                    {p.sessions === 1 ? t('{count} session', { count: 1 }) : t('{count} sessions', { count: count.format(p.sessions) })}
                  </small>
                </button>
              </li>
            );
          })}
        </ul>
        </div>
        {(byPayment.unknown.sessions > 0 || served(byPayment.unknown) > 0 || byPayment.unknown.seconds > 0) && (
          <div className="us-note">
            <button type="button" className="er-link" aria-pressed={only === 'unknown'}
              onClick={() => onFilter(clean({ ...filter, paidBy: only === 'unknown' ? undefined : ['unknown'] }))}>
              {t(PAID_BY_LABEL.unknown)} {withUnit(main('unknown'), unit)} · {share(main('unknown'), total)}
            </button>
            <p>{t('Nodes on an older image do not report per GB or per hour.')}</p>
          </div>
        )}

      </div>
    </section>
  );
}

function UsageChartFacts({ summary, unfilteredLeases, underChart = false }: { summary: UsageSummary; unfilteredLeases: boolean; underChart?: boolean }) {
  const bytes = served(summary);
  const total = summary.measure === 'data' ? bytes : summary.seconds;
  const unit = unitFor(summary.measure, total);
  const dataUnit = unitFor('data', bytes);
  const days = averageDays(summary);
  const barTotal = (b: EarningsBar): number => b.values.reduce((s, v) => s + v, 0);
  const best = summary.bars.reduce<EarningsBar | undefined>((top, b) => (barTotal(b) > (top ? barTotal(top) : 0) ? b : top), undefined);
  const hasDirectionLegend = underChart && summary.split === 'direction' && best !== undefined;

  return (
    <div className="us-chart-facts">
      {!hasDirectionLegend && (
        <dl className="er-chart-summary" aria-label={t('Selected period')}>
          <div><dt>{t('Downloaded by users')}</dt><dd>{withUnit(summary.tx, dataUnit)}</dd></div>
          <div><dt>{t('Uploaded by users')}</dt><dd>{withUnit(summary.rx, dataUnit)}</dd></div>
          {summary.mixed > 0 && <div><dt>{t('Direction not recorded')}</dt><dd>{withUnit(summary.mixed, dataUnit)}</dd></div>}
        </dl>
      )}
      <dl className="er-chart-summary">
        <div><dt>{t('Average per day')}</dt><dd>{days === undefined ? '—' : withUnit(total / days, unit)}</dd></div>
        <div><dt>{t('Previous period')}</dt><dd>{summary.previous === undefined ? '—' : withUnit(summary.previous, unit)}</dd></div>
        {best && !underChart && (
          <div>
            <dt>{summary.bucket === 'hour' ? t('Best hour') : summary.bucket === 'day' ? t('Best day') : t('Best week')}</dt>
            <dd title={withUnit(barTotal(best), unit)}>{barLabel(best, summary.bucket)}</dd>
          </div>
        )}
        {/* Over 30 days this would repeat the total. */}
        {days !== undefined && summary.coversRange && summary.range !== '24h' && summary.range !== '30d' && bytes > 0 && (
          <div><dt>{t('Estimate for 30 days, at the rate of this range')}</dt><dd>{withUnit((bytes / days) * 30, dataUnit)}</dd></div>
        )}
      </dl>
      <dl className="er-chart-summary">
        <div><dt>{t('Sessions')}</dt><dd>{count.format(summary.sessions)}</dd></div>
        <div><dt>{t('Average per session')}</dt><dd>{summary.sessions > 0 ? duration(summary.seconds / summary.sessions) : '—'}</dd></div>
        <div>
          <dt>{t('Provider leases')}</dt>
          <dd>{summary.leaseProviders === 0 ? t('No provider leases') : summary.leaseProviders === 1 ? t('{count} leasing provider', { count: 1 }) : t('{count} leasing providers', { count: count.format(summary.leaseProviders) })}
            {unfilteredLeases && <small className="er-detail-note">{t('All payment types and protocols')}</small>}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** By local hour of day, 24 cells, midnight first. Read without hovering from the line under it. */
function BusiestHours({ hours, measure }: { hours: readonly number[]; measure: UsageMeasure }) {
  const [selected, setSelected] = useState<number | null>(null);
  const top = Math.max(...hours);
  if (!(top > 0)) return null;
  const best = hours.indexOf(top);
  const hour = selected ?? best;
  const sum = hours.reduce((a,b)=>a+b,0);
  const unit = unitFor(measure, top);
  return (
    <div className="er-hours">
      <div className="er-hours-title">{t('Busiest hours')}</div>
      <div className="er-hours-cells" role="group" aria-label={t('Usage by hour of the day')}>
        {hours.map((v, h) => (
          <button type="button" key={h} onClick={()=>setSelected(h)} aria-pressed={hour===h} aria-label={`${hourLabel(h)} – ${hourLabel(h+1)}: ${withUnit(v,unit)}`} style={{background:'var(--accent)',border:0,cursor:'pointer',opacity: v > 0 ? 0.18 + 0.82 * (v / top) : 0.06 }} title={`${hourLabel(h)} – ${hourLabel(h + 1)}: ${withUnit(v, unit)}`} />
        ))}
      </div>
      <div className="er-hours-axis" aria-hidden>{[0, 6, 12, 18].map((h) => <span key={h}>{hourLabel(h)}</span>)}</div>
      <p className="er-hours-note">{hourLabel(hour)}–{hourLabel(hour+1)} · {withUnit(hours[hour],unit)} · {fmtShare(hours[hour],sum)} {t('of selected period')}</p>
    </div>
  );
}

// ─── Users ───
// One user is one wallet. Sessions whose user the node did not name are never shown as users: they
// turn a count into "at least" and are written out beside it.

function UsageTabStats({ tab, summary }: { tab: 'Users' | 'Sessions'; summary: UsageSummary }) {
  const { people, sessions, seconds } = summary;
  const bytes = served(summary);
  const data = unitFor('data', bytes);
  const time = unitFor('time', seconds);
  const figures = tab === 'Users' ? [
    [t('Users'), usersText(people.users, people.unnamed), people.unnamed ? t('Minimum users this period') : t('Unique wallets this period')],
    [t('New'), count.format(people.fresh), t('Their first session on record started in this range.')],
    [t('Returning'), count.format(people.returning), t('They were connected before this range as well.')],
    [t('Sessions per user'), people.users ? perUser.format((sessions - people.unnamed) / people.users) : '—', t('Identified users')],
  ] : [
    [t('Sessions'), count.format(sessions), t(RANGE_LABEL[summary.range])],
    [t('Connected time'), withUnit(seconds, time), t(sessions === 1 ? '{count} session' : '{count} sessions', { count: count.format(sessions) })],
    [t('Average per session'), sessions ? duration(seconds / sessions) : '—', t('Connected time')],
    [t('Data served'), withUnit(bytes, data), t('Uploads and downloads')],
  ];
  return (
    <dl className="er-strip us-tab-stats" aria-label={t('Selected period')}>
      {figures.map(([label, value, hint]) => (
        <div className="er-kpi" key={label}>
          <dt className="er-label">{label}</dt>
          <dd className="er-figure" title={hint}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function UsersCard({ summary, filter, onFilter }: { summary: UsageSummary; filter: UsageFilter; onFilter: (f: UsageFilter) => void }) {
  const { people } = summary;
  const types = PAID_BY.filter((k) => k !== 'unknown' || people.byPayment.unknown > 0 || summary.byPayment.unknown.sessions > 0);
  const only = filter.paidBy?.length === 1 ? filter.paidBy[0] : undefined;
  const best = people.bars.reduce<EarningsBar | undefined>((top, b) => (b.values[0] + b.values[1] > (top ? top.values[0] + top.values[1] : 0) ? b : top), undefined);
  return (
    <div className="er-grid">
      <section className="card er-card" aria-labelledby="us-users-title">
        <header className="card-header er-card-h us-trend-header">
          <h2 className="card-title" id="us-users-title">{t('Users over time')}</h2>
        </header>
        <div className="er-card-b">
          <UsersChart people={people} bucket={summary.bucket} showLegend />
          {people.unnamed > 0 && <p className="us-trend-note" title={t('Unnamed sessions')}><MIcon name="info" size={14} />{unnamedText(people.unnamed)}</p>}
        </div>
      </section>
      <section className="card er-card us-payment-users" aria-labelledby="us-who-title">
        <header className="card-header er-card-h">
          <h2 className="card-title" id="us-who-title">{t('Users by payment type')}</h2>
          <dl className="us-payment-total"><dt>{t('Identified users')}</dt><dd>{count.format(people.users)}</dd></dl>
        </header>
        <div className="us-payment-body">
          <div className="us-payment-labels" aria-hidden="true">
            <span>{t('Payment')}</span><span>{t('Users')}</span><span>%</span>
          </div>
          <ul className="us-payment-rows">
            {types.map(k => {
              const users = people.byPayment[k];
              const unreported = users === 0 && summary.byPayment[k].sessions > 0;
              const hasShare = people.users > 0 && !unreported;
              return (
                <li key={k}>
                  <button type="button" aria-pressed={only === k}
                    onClick={() => onFilter(clean({ ...filter, paidBy: only === k ? undefined : [k] }))}
                    title={only === k ? t('Show all payment types') : t('Show only this payment type')}>
                    <span>{t(PAID_BY_LABEL[k])}</span>
                    <span className="us-method-count">{unreported ? '—' : count.format(users)}</span>
                    <span className="us-method-share">{hasShare ? share(users, people.users) : ''}</span>
                    <span className="us-method-track" aria-hidden="true">
                      {hasShare && users > 0 && <i style={{ width: `${users / people.users * 100}%`, background: PAID_BY_COLOR[k] }} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="us-note">{t('One wallet counts as one user. Someone who pays in two ways counts in both lines.')}
            {people.unnamed > 0 && <> {unnamedText(people.unnamed)} {t('Nodes on an older image do not report it for subscriptions.')}</>}
          </p>
        </div>
        <dl className="us-payment-stats">
          <div><dt>{summary.bucket === 'hour' ? t('Most users in an hour') : summary.bucket === 'day' ? t('Most users in a day') : t('Most users in a week')}</dt>
            <dd title={best ? barLabel(best, summary.bucket) : undefined}>{best ? count.format(best.values[0] + best.values[1]) : '—'}</dd></div>
          {people.previous !== undefined && <div><dt>{t('Users in the period before')}</dt><dd title={people.previousUnnamed ? unnamedText(people.previousUnnamed) : undefined}>{usersText(people.previous, people.previousUnnamed ?? 0)}</dd></div>}
        </dl>
      </section>
    </div>
  );
}

function UsersTable({ query, end, version, people, onExport }: { onExport:(selection:UsageTableSelection)=>void; query: UsageQuery; end: number; version: number; people: UsagePeople }) {
  const { measure } = query;
  const connected = connectedOf(people);
  const [chosen, setChosen] = useState<{ key: UserSort; up: boolean } | null>(null);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [list, setList] = useState<UsageUsers | null>(null);
  const [failed, setFailed] = useState(false);
  const pager = usePager(list?.total ?? 0, 'usage.users.pageSize');
  const by = chosen ?? { key: measure, up: false };
  // Another search starts on its first page.
  const find = (text: string): void => {
    setSearch(text);
    pager.setPage(0);
  };
  const typed = search.replace(/[^0-9A-Za-z]/g, '').slice(0, 44);
  const page = useMemo(() => ({ limit: pager.pageSize, offset: pager.rowStart, sort: by.key, up: by.up, search: typed || undefined }), [pager.pageSize, pager.rowStart, by.key, by.up, typed]);
  const request = useMemo(() => ({ query, page, end, version }), [query, page, end, version]);
  const [completed, setCompleted] = useState<typeof request>();
  useEffect(() => {
    let live = true;
    window.api.usage.users(request.query, request.page, request.end).then(
      (u) => {
        if (!live) return;
        setList(u);
        setCompleted(request);
        setFailed(false);
      },
      (err: unknown) => {
        console.warn('usage: users not read', err);
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [request]);
  const rows = list?.rows ?? [];
  const data = unitFor('data', rows.reduce((m, u) => Math.max(m, usageBytes(u)), 0));
  const time = unitFor('time', rows.reduce((m, u) => Math.max(m, u.seconds), 0));
  const head = (key: UserSort, label: string, className: string, unit?: string) => (
    <th scope="col" className={className} aria-sort={by.key === key ? (by.up ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="er-sort" onClick={() => setChosen({ key, up: by.key === key ? !by.up : false })}>
        <span>{label}{unit && <> <span className="er-unit">({unit})</span></>}</span>
        {by.key === key && <MIcon name={by.up ? 'arrow_upward' : 'arrow_downward'} size={12} />}
      </button>
    </th>
  );
  return (
    <section className="card er-card us-user-list" aria-labelledby="us-userlist-title">
      <header className="us-users-h">
        <div className="us-users-intro">
          <h2 id="us-userlist-title">{t('Users')} <span>{usersText(people.users, people.unnamed)}</span></h2>
          <p>{t('Traffic and duration cover the full sessions that overlapped this period.')}</p>
        </div>
        <dl className="us-live-reading">
          <div><dt>{t('Connected now')}</dt><dd className={connected ? undefined : 'us-reading-unknown'} title={connected ? undefined : t('Not known who is connected now')}>{connected ? usersText(connected.users, connected.unnamed) : t('Unknown')}</dd></div>
          <div><dt>{t('Open sessions')}</dt><dd>{connected ? count.format(connected.sessions) : '—'}</dd></div>
          <div><dt>{t('Reporting nodes')}</dt><dd>{count.format(people.nowNodes)}</dd></div>
        </dl>
      </header>
      <div className="us-user-actions">
        <div className="act-search er-search">
          <span className="act-search-ic" aria-hidden><MIcon name="search" size={16} /></span>
          <input className="field-input" value={search} onChange={(e) => find(e.target.value)} placeholder={t('Search wallet address')} aria-label={t('Search users')} />
          {search && <button type="button" className="act-clear" onClick={() => find('')} title={t('Clear search')} aria-label={t('Clear search')}><MIcon name="close" size={14} /></button>}
        </div>
        <button className="btn btn-ghost btn-sm" disabled={!list?.total || failed || completed !== request} onClick={() => onExport({ search: page.search, sort: page.sort, up: page.up })}><MIcon name="download" size={14}/>{t('Export this table')}</button>
      </div>
      {people.unnamed > 0 && list && list.unnamed.sessions > 0 && (
        <p className="er-attention"><MIcon name="info" size={15} /><span>{unnamedText(list.unnamed.sessions)} {t('They are not in this list: {data} in {time}.', { data: withUnit(usageBytes(list.unnamed), unitFor('data', usageBytes(list.unnamed))), time: duration(list.unnamed.seconds) }).replace(/\.\.$/, '.')}</span></p>
      )}
      {failed ? <p className="er-none er-none-pad">{t('The users could not be read.')}</p>
        : !list ? <Skeleton height={160} />
          : rows.length === 0 ? <p className="er-none er-none-pad">{typed ? t('No user matches.') : people.unnamed > 0 ? t('No user is known by name in this range.') : t('No users in this range.')}</p>
            : (
              <table className="tbl er-table us-users">
                <thead>
                  <tr>
                    <th scope="col" className="er-l">{t('User')}</th>
                    {head('last', t('Last seen'), 'er-l')}
                    {head('nodes', t('Nodes'), 'er-r')}
                    <th scope="col" className="er-l">{t('Paid by')}</th>
                    {head('data', t('Data'), 'er-r', data.name)}
                    {head('time', t('Connected time'), 'er-r', time.name)}
                    {head('sessions', t('Sessions'), 'er-r')}
                  </tr>
                </thead>
                {rows.map((u) => {
                  const isOpen = open === u.user;
                  const toggle = () => setOpen(isOpen ? null : u.user);
                  return (
                    <tbody key={u.user}>
                      <tr className="er-open" onClick={toggle}>
                        <td className="er-l">
                          <div className="us-node">
                            <MIcon name={isOpen ? 'expand_more' : 'chevron_right'} size={18} />
                            <button type="button" className="tbl-line er-name er-name-open" title={u.user} aria-expanded={isOpen}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggle();
                              }}>{shortAddr(u.user, 5, 4)}</button>
                          </div>
                        </td>
                        <td className="er-l" title={dateTime.format(u.lastAt)}>{u.connected ? <span className="us-live">{t('Connected now')}</span> : ago(u.lastAt)}</td>
                        <td className="er-r">{count.format(u.nodes)}</td>
                        <td className="er-l"><span className="us-pays" title={u.paidBy.map((k) => t(PAID_BY_LABEL[k])).join(', ')}>{u.paidBy.map((k) => <span key={k}><i className="us-dot" style={{ background: PAID_BY_COLOR[k] }} />{t(PAID_BY_SHORT[k])}</span>)}</span></td>
                        <td className={`er-r${measure === 'data' ? ' er-strong' : ''}`}>{inUnit(usageBytes(u), data)}</td>
                        <td className={`er-r${measure === 'time' ? ' er-strong' : ''}`}>{inUnit(u.seconds, time)}</td>
                        <td className="er-r">{count.format(u.sessions)}</td>
                      </tr>
                      {isOpen && <tr className="us-detail-row"><td colSpan={7}><div className="us-detail">
                        <div className="us-detail-head"><h3 className="us-address">{u.user}</h3><span className="er-count" title={dateTime.format(u.firstAt)}>{t('First seen on {date}', { date: day.format(u.firstAt) })}</span></div>
                        <Sessions user={u.user} query={query} end={end} version={version} />
                      </div></td></tr>}
                    </tbody>
                  );
                })}
              </table>
            )}
      {rows.length > 0 && !failed && <TablePager pager={pager} allowJump />}
    </section>
  );
}

// ─── Usage by node ───

interface Row extends UsageNodeRow {
  /** The managed node; undefined once it is removed. */
  node?: DeployedNode;
  status?: NodeLiveStatus;
  bytes: number;
}

type SortKey = 'moniker' | 'users' | 'bytes' | 'tx' | 'rx' | 'seconds' | 'sessions' | 'lastUsedAt';
type NodeFilter = 'all' | 'local' | 'cloud' | 'removed';

const NO_MIX = Object.fromEntries(PAID_BY.map((k) => [k, { bytes: 0, seconds: 0 }])) as UsageNodeRow['byPayment'];

function buildRows(ledger: readonly UsageNodeRow[], nodes: readonly DeployedNode[], statuses: Record<string, NodeLiveStatus>, filtered: boolean): Row[] {
  const managed = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const out: Row[] = [];
  const add = (base: UsageNodeRow, node?: DeployedNode) => out.push({
    ...base,
    moniker: node?.moniker || node?.name || base.moniker,
    country: (node?.country ?? base.country)?.toUpperCase(),
    target: node?.target ?? base.target,
    host: node?.host ?? base.host,
    removedAt: node ? undefined : base.removedAt,
    node,
    status: node ? statuses[node.id] : undefined,
    bytes: served(base),
  });
  for (const r of ledger) {
    seen.add(r.nodeId);
    add(r, managed.get(r.nodeId));
  }
  // Nodes without any use yet belong in the list, but not in a filtered one: they match nothing.
  if (!filtered) {
    for (const n of nodes) {
      if (!seen.has(n.id)) add({ nodeId: n.id, moniker: n.moniker || n.name, rx: 0, tx: 0, mixed: 0, seconds: 0, sessions: 0, byPayment: NO_MIX, trend: [], leasedSeconds: 0, users: 0, unnamed: 0, incomplete: false }, n);
    }
  }
  return out;
}

const place = (r: Row): string => (r.target === 'local' ? t('This computer') : (r.host ?? (r.target === 'remote' ? t('Remote server') : '')));

/** The sessions of one node, or of one user on all nodes. */
function Sessions({ nodeId, user, query, end, version, onExport }: { onExport?:(selection:UsageTableSelection)=>void; nodeId?: string; user?: string; query: UsageQuery; end: number; version: number }) {
  const [list, setList] = useState<{ total: number; rows: UsageSessionRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const pager = usePager(list?.total ?? 0, 'usage.sessions.pageSize');
  const [search,setSearch]=useState('');
  const [sort,setSort]=useState<SessionSort>('started');
  const [up,setUp]=useState(false);
  const selection=useMemo(()=>({search:search.trim()||undefined,sort,up}),[search,sort,up]);
  const exportable = Boolean(onExport);
  const request = useMemo(() => ({
    query: nodeId ? { ...query, filter: { ...query.filter, nodeId: [nodeId] } } : query,
    page: { limit: pager.pageSize, offset: pager.rowStart, user, ...(exportable ? selection : {}) },
    end,
    version,
  }), [nodeId, query, pager.pageSize, pager.rowStart, user, exportable, selection, end, version]);
  const [completed, setCompleted] = useState<typeof request>();

  useEffect(() => {
    let live = true;
    window.api.usage.sessions(request.query, request.page, request.end).then(
      (r) => {
        if (!live) return;
        setList(r);
        setCompleted(request);
        setFailed(false);
      },
      (err: unknown) => {
        console.warn('usage: sessions not read', nodeId ?? user, err);
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [request, nodeId, user]);
  const unit = unitFor('data', Math.max(0,...(list?.rows??[]).map(usageBytes)));
  return (
    <div className="us-sessions">
      {onExport && <header className="card-header er-card-h">
        <div><h2 className="card-title">{t('Sessions')}</h2><small>{t('Traffic and duration cover the full sessions that overlapped this period.')}</small></div>
        <div className="er-tools">
          <input type="search" className="field-input er-search" aria-label={t('Search sessions')} placeholder={t('Search sessions')} value={search} maxLength={160} onChange={e=>{setSearch(e.target.value);pager.setPage(0)}}/>
          <select className="field-input er-select" aria-label={t('Sort by')} value={sort} onChange={e=>{setSort(e.target.value as SessionSort);pager.setPage(0)}}>
            <option value="started">{t('Started')}</option><option value="time">{t('Connected time')}</option><option value="data">{t('Data served')}</option>
          </select>
          <button className="btn btn-ghost btn-sm" aria-label={up?t('Ascending'):t('Descending')} onClick={()=>{setUp(!up);pager.setPage(0)}}><MIcon name={up?'arrow_upward':'arrow_downward'} size={16}/></button>
          <button className="btn btn-ghost btn-sm" disabled={!list?.total || failed || completed !== request} onClick={() => onExport(selection)}><MIcon name="download" size={14}/>{t('Export this table')}</button>
        </div></header>}
      {failed?<p className="er-none">{t('The sessions could not be read.')}</p>:!list?<Skeleton height={120}/>:!list.total?<p className="er-none">{search?t('No matching sessions.'):t('No sessions on record in this range.')}</p>:<>
      <table className="tbl er-table">
        <thead>
          <tr>
            <th scope="col">{t('Started')}</th>
            <th scope="col">{t('Full session duration')}</th>
            <th scope="col">{t('Paid by')}</th>
            <th scope="col">{t('Protocol')}</th>
            {onExport&&!nodeId&&<th scope="col">{t('Node')}</th>}
            <th scope="col" className={user ? undefined : 'us-c-user'}>{user ? t('Node') : t('User')}</th>
            <th scope="col">{t('Downloaded')} <span className="er-unit">({unit.name})</span></th>
            <th scope="col">{t('Uploaded')} <span className="er-unit">({unit.name})</span></th>
          </tr>
        </thead>
        <tbody>
          {list.rows.map((s) => (
            <tr key={`${s.nodeId}:${s.id}`}>
              <td><details className="report-session"><summary>{dateTime.format(s.startedAt)}</summary><dl>
                {[[t('Session'),s.id],[t('Node'),s.moniker],[t('User'),s.user],[t('Provider'),s.provider],[t('Lease'),s.lease],[t('Channel'),s.channel],[t('Ended'),s.endedAt?dateTime.format(s.endedAt):undefined],[t('Status'),s.closeReason??(s.lost?t('Last seen'):s.endedAt?t('Closed'):t('Open'))]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'—'}</dd></div>)}
              </dl></details></td>
              <td title={s.lost ? t('The node stopped listing this session before its end was read.') : s.closeReason || undefined}>
                {duration(s.seconds)}{s.endedAt === undefined && <span className="us-live">{` ${t('open')}`}</span>}{s.lost && <small>{` ${t('last seen')}`}</small>}
              </td>
              <td title={t(PAID_BY_LABEL[s.paidBy])}><span className="us-proto"><i className="us-dot" style={{ background: PAID_BY_COLOR[s.paidBy] }} />{t(PAID_BY_SHORT[s.paidBy])}</span></td>
              <td><Protocol id={s.protocol} /></td>
              {onExport&&!nodeId&&<td title={s.nodeId}>{s.moniker}</td>}
              {user ? <td title={s.moniker}>{s.moniker}</td> : <td className="us-c-user" title={s.user ?? t('The node did not report the user of this session.')}>{shortAddr(s.user, 4, 4)}</td>}
              <td>{inUnit(s.tx, unit)}</td>
              <td>{inUnit(s.rx, unit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <TablePager pager={pager} /></>}
    </div>
  );
}

function NodeDetail({ row, query, end, version, insideNode }: { insideNode?: boolean; row: Row; query: UsageQuery; end: number; version: number }) {
  const navigate = useApp((s) => s.navigate);
  const [protocols, setProtocols] = useState<UsageSummary['byProtocol'] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    window.api.usage.summary({ ...query, split: 'none', filter: { ...query.filter, nodeId: [row.nodeId] } }, end).then(
      (s) => {
        if (!live) return;
        setProtocols(s.byProtocol);
        setFailed(false);
      },
      (err: unknown) => {
        console.warn('usage: protocols not read', row.nodeId, err);
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [row.nodeId, query, end, version]);
  const data = unitFor('data', row.bytes);
  const unit = query.measure === 'data' ? data : unitFor('time', row.seconds);
  const main = (p: { bytes: number; seconds: number }): number => (query.measure === 'data' ? p.bytes : p.seconds);
  return (
    <div className="us-detail">
      <div className="us-detail-top">
        <div>
          <h3>{t('Traffic')}</h3>
          <dl className="er-facts">
            <div><dt>{t('Downloaded by users')}</dt><dd>{withUnit(row.tx, data)}</dd></div>
            <div><dt>{t('Uploaded by users')}</dt><dd>{withUnit(row.rx, data)}</dd></div>
            {row.mixed > 0 && <div><dt>{t('Direction not recorded')}</dt><dd>{withUnit(row.mixed, data)}</dd></div>}
            <div><dt>{t('Reserved by providers')}</dt><dd>{duration(row.leasedSeconds)}</dd></div>
            {row.readAt !== undefined && <div><dt>{t('Last read')}</dt><dd title={dateTime.format(row.readAt)}>{ago(row.readAt)}</dd></div>}
          </dl>
        </div>
        <div>
          <h3>{t('How it is paid')}</h3>
          <dl className="er-facts">
            {PAID_BY.filter((k) => k !== 'unknown' || main(row.byPayment[k]) > 0).map((k) => (
              <div key={k}><dt><i className="us-dot" style={{ background: PAID_BY_COLOR[k] }} />{t(PAID_BY_LABEL[k])}</dt><dd>{withUnit(main(row.byPayment[k]), unit)}</dd></div>
            ))}
          </dl>
        </div>
        <div>
          <h3>{t('Protocols')}</h3>
          {failed ? <p className="us-note">{t('The protocols could not be read.')}</p>
            : protocols?.length === 0 ? <p className="us-note">{t('No protocol used in this range.')}</p>
              : (
                <dl className="er-facts">
                  {protocols?.map((p) => <div key={p.protocol}><dt><Protocol id={p.protocol} /></dt><dd>{withUnit(main(p), unit)}</dd></div>)}
                </dl>
              )}
        </div>
      </div>
      <div className="us-detail-head">
        <h3>{t('Sessions')}</h3>
        {!insideNode && row.node && <button type="button" className="er-link" onClick={() => navigate({ name: 'node-details', id: row.nodeId })}>{t('Open node')}</button>}
      </div>
      <Sessions nodeId={row.nodeId} query={query} end={end} version={version} />
    </div>
  );
}

function NodeUsagePreview({ row, onOpen }: { row: Row; onOpen: () => void }) {
  const unit = unitFor('data', row.bytes);
  return (
    <div className="us-node-preview">
      <dl className="us-preview-metrics">
        <div><dt>{t('Reserved by providers')}</dt><dd>{duration(row.leasedSeconds)}</dd></div>
        <div><dt>{t('Last read')}</dt><dd title={row.readAt ? dateTime.format(row.readAt) : undefined}>{row.readAt ? ago(row.readAt) : '—'}</dd></div>
        {row.mixed > 0 && <div><dt>{t('Direction not recorded')}</dt><dd>{withUnit(row.mixed, unit)}</dd></div>}
      </dl>
      <button type="button" className="btn btn-sm us-preview-report" onClick={onOpen}>
        {t('View full usage report')}<MIcon name="arrow_forward" size={15} />
      </button>
    </div>
  );
}

function NodesCard({ initial, rows, summary, query, onReport }: { initial?: UsageRoute['list']; onReport:(row:Row)=>void; rows: readonly Row[]; summary: UsageSummary; query: UsageQuery }) {
  const { measure } = query;
  const [filter, setFilter] = useState<NodeFilter>(initial?.filter ?? 'all');
  const [search, setSearch] = useState(initial?.search ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; down: boolean } | null>(initial?.sort ?? null);
  // Until a column is chosen, the table follows the Data / Time switch.
  const by = sort ?? { key: measure === 'data' ? ('bytes' as const) : ('seconds' as const), down: true };
  const counts = useMemo(() => ({
    all: rows.length,
    local: rows.filter((r) => r.node && r.target === 'local').length,
    cloud: rows.filter((r) => r.node && r.target !== 'local').length,
    removed: rows.filter((r) => !r.node).length,
  }), [rows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (filter === 'removed' ? r.node : filter === 'local' ? !r.node || r.target !== 'local' : filter === 'cloud' ? !r.node || r.target === 'local' : false) return false;
      return !q || r.moniker.toLowerCase().includes(q) || (r.host ?? '').toLowerCase().includes(q) || (r.country ? countryName(r.country).toLowerCase().includes(q) : false);
    });
    const value = (r: Row): number | string => (by.key === 'moniker' ? r.moniker.toLowerCase() : (r[by.key] ?? -1));
    return list.sort((a, b) => {
      const x = value(a);
      const y = value(b);
      const order = typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x - y;
      return (by.down ? -order : order) || a.moniker.localeCompare(b.moniker);
    });
  }, [rows, filter, search, by.key, by.down]);
  const pager = usePager(shown.length, 'usage.nodes.pageSize', initial?.page);
  useEffect(() => {
    const main=document.querySelector('main');
    if(main) main.scrollTop=initial?.scroll ?? 0;
  }, []);
  function rememberList() {
    const route=useApp.getState().route;
    if(route.name==='usage') useApp.setState({route:{...route,list:{filter,search,sort,page:pager.page,scroll:document.querySelector('main')?.scrollTop ?? 0}}});
  }
  const data = unitFor('data', rows.reduce((m, r) => Math.max(m, r.bytes), 0));
  const time = unitFor('time', rows.reduce((m, r) => Math.max(m, r.seconds), 0));
  const main = (r: Row): number => (measure === 'data' ? r.bytes : r.seconds);
  const top = rows.reduce((m, r) => Math.max(m, main(r)), 0);
  const total = measure === 'data' ? served(summary) : summary.seconds;
  const head = (key: SortKey, label: string, className: string, unit?: string, fullLabel?: string) => (
    <th scope="col" className={className} aria-sort={by.key === key ? (by.down ? 'descending' : 'ascending') : 'none'}>
      <button type="button" className="er-sort" title={fullLabel} aria-label={fullLabel}
        onClick={() => setSort({ key, down: by.key === key ? !by.down : key !== 'moniker' })}>
        <span>{label}{unit && <> <span className="er-unit">({unit})</span></>}</span>
        {by.key === key && <MIcon name={by.down ? 'arrow_downward' : 'arrow_upward'} size={12} />}
      </button>
    </th>
  );
  const amount = (r: Row, key: UsageMeasure) => (
    <td className={`er-r${key === measure ? ' er-amount' : ''}`}>
      <span className="tbl-line">{key === 'data' ? inUnit(r.bytes, data) : inUnit(r.seconds, time)}</span>
      {key === measure && <>
        <span className="er-share-track" aria-hidden><i style={{ width: top > 0 && main(r) > 0 ? `${Math.max(2, (main(r) / top) * 100)}%` : 0 }} /></span>
        <span className="sr-only">{total > 0 ? t('{share} of the total', { share: share(main(r), total) }) : ''}</span>
      </>}
    </td>
  );
  return (
    <section className="card er-card" aria-labelledby="us-nodes-title">
      <header className="card-header er-card-h">
        <div><h2 className="card-title" id="us-nodes-title">{t('Usage by node')}</h2>
          <p className="node-report-hint">{t('Select a node to open its report.')}</p></div>
        <div className="er-tools">
          <ReportExport disabled={!shown.length} name={'usage-nodes-'+query.range} table={()=>({
            columns:'node_id node host country users unnamed_sessions data_bytes downloaded_bytes uploaded_bytes unknown_direction_bytes connected_seconds sessions leased_seconds last_used_at'.split(' '),
            rows:shown.map(r=>[r.nodeId,r.moniker,r.host??'',r.country??'',r.users,r.unnamed,r.bytes,r.tx,r.rx,r.mixed,r.seconds,r.sessions,r.leasedSeconds,r.lastUsedAt?new Date(r.lastUsedAt).toISOString():''])
          })}/>
          <Segmented label={t('Filter by hosting')} value={filter} onChange={setFilter}
            options={[['all', t('All'), counts.all], ['local', t('Local'), counts.local], ['cloud', t('Cloud'), counts.cloud], ['removed', t('Removed'), counts.removed]]} />
          <div className="act-search er-search">
            <span className="act-search-ic" aria-hidden><MIcon name="search" size={16} /></span>
            <input className="field-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search node, server or country')} aria-label={t('Search nodes')} />
            {search && (
              <button type="button" className="act-clear" onClick={() => setSearch('')} title={t('Clear search')} aria-label={t('Clear search')}><MIcon name="close" size={14} /></button>
            )}
          </div>
        </div>
      </header>
      {summary.incompleteNodes > 0 && (
        <p className="er-attention">
          <MIcon name="info" size={15} />
          <span>{summary.incompleteNodes === 1
            ? t('{count} node lists only its newest 500 sessions, so its totals may be low. Restart it to update its image.', { count: 1 })
            : t('{count} nodes list only their newest 500 sessions, so their totals may be low. Restart them to update their image.', { count: summary.incompleteNodes })}</span>
        </p>
      )}
      {shown.length === 0 ? (
        <p className="er-none er-none-pad">{rows.length === 0 && !isFiltered(query.filter) ? t('No nodes yet.') : t('No nodes match.')}</p>
      ) : (
        <div className="us-node-scroll">
        <table className="tbl tbl-tall er-table us-nodes">
          <thead>
            <tr>
              {head('moniker', t('Node'), 'er-l')}
              <th scope="col" className="er-l">{t('Status')}</th>
              {head('users', t('Users'), 'er-r')}
              {head('bytes', t('Data'), 'er-r', data.name)}
              {head('seconds', t('Time'), 'er-r', time.size === 3600 ? 'h' : 'min', `${t('Connected time')} (${time.name})`)}
              {head('tx', 'DL', 'er-r', data.name, `${t('Downloaded')} (${data.name})`)}
              {head('rx', 'UL', 'er-r', data.name, `${t('Uploaded')} (${data.name})`)}
              {head('sessions', t('Sessions'), 'er-r')}
              {head('lastUsedAt', t('Last used'), 'er-r us-c-last')}
            </tr>
          </thead>
          {shown.slice(pager.rowStart, pager.rowEnd).map((r) => {
            const where = [r.country ? countryName(r.country) : '', place(r)].filter(Boolean).join(', ');
            const isOpen = open === r.nodeId;
            const toggle = () => setOpen(isOpen ? null : r.nodeId);
            const openReport = () => {
              rememberList();
              onReport(r);
            };
            return (
              <tbody key={r.nodeId}>
                <tr onClick={openReport} className="er-open">
                  <td className="er-l er-node">
                    <div className="us-node"><button type="button" className="er-link" aria-expanded={isOpen} aria-label={t('Details')+' · '+r.moniker} onClick={e=>{e.stopPropagation();toggle()}}><MIcon name={isOpen ? 'expand_more' : 'chevron_right'} size={18} /></button>
                      <div>
                        <NodeReportLink name={r.moniker} label={`${t('View full usage report')} · ${r.moniker}`} onOpen={openReport} />
                        <span className="tbl-sub er-where" title={where}>{r.country && <CountryFlag code={r.country} />}<span>{where || '—'}</span></span>
                      </div>
                    </div>
                  </td>
                  <td className="er-l">
                    {r.node ? <StatusChip health={nodeHealth(r.node, r.status)} removalStage={r.node.removalStage} unbondsAt={r.node.unbondsAt} pendingHostCleanup={r.node.pendingHostCleanup} />
                      : <span className="chip chip-muted" title={r.removedAt ? t('Removed {when}', { when: day.format(r.removedAt) }) : undefined}>{t('Removed')}</span>}
                  </td>
                  <td className="er-r er-strong" title={r.unnamed > 0 ? unnamedText(r.unnamed) : undefined}>{usersText(r.users, r.unnamed)}</td>
                  {amount(r, 'data')}
                  {amount(r, 'time')}
                  <td className="er-r" title={withUnit(r.tx, data)}>{inUnit(r.tx, data)}</td>
                  <td className="er-r" title={withUnit(r.rx, data)}>{inUnit(r.rx, data)}</td>
                  <td className="er-r">{count.format(r.sessions)}</td>
                  <td className="er-r us-c-last" title={r.lastUsedAt ? dateTime.format(r.lastUsedAt) : undefined}>{r.lastUsedAt ? ago(r.lastUsedAt) : '—'}</td>
                </tr>
                {isOpen && <tr className="us-detail-row"><td colSpan={9}><NodeUsagePreview row={r} onOpen={openReport} /></td></tr>}
              </tbody>
            );
          })}
        </table>
        </div>
      )}
      {shown.length > 0 && <TablePager pager={pager} allowJump />}
    </section>
  );
}

// ─── Page ───

const SPLITS: ReadonlyArray<readonly [UsageSplit, Msg]> = [
  ['payment', msg('Payment')], ['protocol', msg('Protocol')], ['node', msg('Node')], ['hosting', msg('Hosting')], ['country', msg('Country')], ['direction', msg('Direction')],
];

type UsageRoute = Extract<Route,{name:'usage'}>;
export function Usage({ report, onReportChange }: {
  report?: UsageRoute;
  onReportChange?: (next: UsageRoute) => void;
} = {}) {
  const nodeId = report?.nodeId;
  function updateReport(patch: Partial<UsageRoute>) {
    if (!report) return;
    if (onReportChange) onReportChange({ ...report, ...patch });
    else {
      const current = useApp.getState().route;
      if (current.name === 'usage') useApp.setState({ route: { ...current, ...patch } });
    }
  }
  const [historyView, setHistoryView] = useState<import('../../../shared/report-history').HistoryView>(report?.historyView ?? {});
  function updateHistory(next: typeof historyView) {
    setHistoryView(next);
    updateReport({ historyView: next });
  }
  const [tab,setTabState]=useState<NonNullable<UsageRoute['tab']>>(report?.tab??'Overview');
  function setTab(next:NonNullable<UsageRoute['tab']>) {
    setTabState(next);
    updateReport({ tab: next });
  }
  const { nodes, liveStatuses, refreshStatus, refreshNodes, navigate, pushToast, wallet } = useApp();
  const [view, setViewState] = useState<UsageQuery>(()=>{const initial=report?.view??savedView();return nodeId?{...initial,filter:{paidBy:initial.filter.paidBy,protocol:initial.filter.protocol,nodeId:[nodeId]}}:initial});
  const [filtering, setFiltering] = useState(false);
  const [known, setKnown] = useState<UsageNodeRow[]>([]);
  const { summary, rows: ledger, state, shown, loads, reload, error } = useUsageData(view);
  const { range, measure, split, filter } = view;
  const shownQuery = shown ?? view;
  const shownFiltered = isFiltered(shownQuery.filter);

  const setView = (patch: Partial<UsageQuery>) => {
    const next = { ...view, ...patch };
    if (next.measure === 'time' && next.split === 'direction') next.split = 'payment';
    if (nodeId) next.filter={...next.filter,nodeId:[nodeId]};
    setViewState(next);
    const nextHistory=patch.range ? {...historyView, dates:undefined} : historyView;
    setHistoryView(nextHistory);
    updateReport({ view: next, tab, historyView: nextHistory });
    if(!nodeId)saveView(next);
  };

  // The live status is what files usage; it runs once a minute, and is asked here for nodes this window has not seen yet.
  const ids = useMemo(() => nodes.filter(n=>!nodeId||n.id===nodeId).map((n) => n.id).sort().join(','), [nodes,nodeId]);
  useEffect(() => {
    const seen = useApp.getState().liveStatuses;
    for (const id of ids.split(',').filter(Boolean)) {
      if (!seen[id]) void refreshStatus(id).catch((err: unknown) => console.warn('usage: status read failed', id, err));
    }
  }, [ids, refreshStatus]);

  // Names and countries to choose from, removed nodes included, whatever the filter hides.
  const wantNames = !nodeId && (filtering || Boolean(filter.nodeId?.length));
  useEffect(() => {
    if (!wantNames) return;
    Promise.resolve().then(() => window.api.usage.nodes({ range: 'all' })).then(setKnown, (err: unknown) => console.warn('usage: node names not read', err));
  }, [wantNames, ids]);

  const rows = useMemo(() => buildRows(ledger, nodes, liveStatuses, shownFiltered), [ledger, nodes, liveStatuses, shownFiltered]);
  const places = useMemo(() => {
    const all = new Map<string, Place>();
    for (const r of [...known, ...ledger]) all.set(r.nodeId, r);
    for (const n of nodes) all.set(n.id, { nodeId: n.id, moniker: n.moniker || n.name, country: n.country ?? all.get(n.id)?.country });
    return all;
  }, [known, ledger, nodes]);
  const nodeName = useCallback((id: string) => places.get(id)?.moniker ?? shortAddr(id), [places]);

  const refresh = () => {
    void refreshNodes();
    void Promise.allSettled(nodes.filter(n=>!nodeId||n.id===nodeId).map((n) => refreshStatus(n.id, true))).then((done) => {
      for (const r of done) if (r.status === 'rejected') console.warn('usage: status read failed', r.reason);
      reload();
    });
  };

  const exportCsv = async (what: UsageExport, selection?:UsageTableSelection) => {
    if (!summary || !shown || (!selection && shown !== view)) return;
    if (!wallet?.address) {
      navigate({ name: 'wallet-setup' });
      return;
    }
    const { walletEpoch } = useApp.getState();
    try {
      const res = await window.api.usage.exportCsv(shown, what, selection, summary.end);
      if (useApp.getState().walletEpoch !== walletEpoch) return;
      if (res.ok) pushToast({ title: t('Usage exported'), body: res.path, tone: 'success' });
      else if (!res.cancelled) pushToast({ title: t('Could not export the usage'), body: res.error, tone: 'error' });
    } catch (err) {
      if (useApp.getState().walletEpoch === walletEpoch) pushToast({ title: t('Could not export the usage'), body: (err as Error).message, tone: 'error' });
    }
  };

  const header = (
    <PageHeader toolbarOnly={!!onReportChange} title={onReportChange ? t('Usage') : nodeId?(places.get(nodeId)?.moniker??report?.moniker??nodeId):t('Usage')} breadcrumb={nodeId?<><button className="er-link" onClick={()=>navigate({name:'usage',tab:'Nodes'})}>{t('Usage')}</button>{ledger.some(r=>r.nodeId===nodeId&&r.removedAt) && ' · '+t('Removed')}</>:undefined} right={<>
      {!onReportChange&&nodeId&&nodes.some(n=>n.id===nodeId)&&<button className="btn btn-secondary" onClick={()=>navigate({name:'node-details',id:nodeId})}>{t('Open node')}</button>}
      <Segmented label={t('Time range')} value={tab === 'History' && historyView.dates ? undefined : range}
        onChange={r => setView({ range: r })}
        options={EARNINGS_RANGES.map(r => [r, t(RANGE_LABEL[r])] as const)} />
      <button type="button" className="btn btn-secondary" onClick={refresh} title={t('Read the nodes again')}><MIcon name="refresh" size={15} />{t('Refresh')}</button>
      <ExportMenu onExport={(what) => void exportCsv(what)} disabled={shown !== view} />
    </>} />
  );

  if (!summary) {
    return (
      <div className="er-page us-page">
        {header}
        {state === 'error' ? (
          <div className="card"><div className="empty-state">
            <MIcon name="error" size={24} />
            <div className="empty-state-title">{t('The usage could not be read')}</div>
            {error && <div className="empty-state-body">{t(error)}</div>}
            <button type="button" className="btn btn-secondary" onClick={reload}>{t('Retry')}</button>
          </div></div>
        ) : <><Skeleton height={104} /><Skeleton height={320} /><Skeleton height={240} /></>}
      </div>
    );
  }

  if (tab==='Overview' && !nodeId && nodes.length === 0 && rows.length === 0 && !shownFiltered && !summary.firstAt) {
    return (
      <div className="er-page us-page">
        {header}
        <div className="card"><div className="empty-state">
          <span className="er-empty-icon"><MIcon name="data_usage" size={24} /></span>
          <div className="empty-state-title">{t('No usage yet')}</div>
          <div className="empty-state-body">{t('Deploy a node to start serving users. Their data and time are recorded here from the first session.')}</div>
          <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'deploy-local' })}>{t('Deploy node')}</button>
        </div></div>
      </div>
    );
  }

  const bytes = served(summary);
  const data = unitFor('data', bytes);
  const time = unitFor('time', summary.seconds);
  const lease = unitFor('time', summary.leasedSeconds);
  const now = summary.measure === 'data' ? bytes : summary.seconds;
  const unfilteredLeases = Boolean(shown?.filter.paidBy || shown?.filter.protocol);
  const visibleFilter = nodeId ? { ...filter, nodeId: undefined } : filter;
  const hasChips = isFiltered(visibleFilter);
  const changed = range !== DEFAULT_VIEW.range || measure !== DEFAULT_VIEW.measure || split !== DEFAULT_VIEW.split || hasChips;
  const resetView = changed && <button type="button" className="er-link" onClick={() => setView(DEFAULT_VIEW)}>{t('Reset view')}</button>;

  return (
    <div className={tab === 'Overview' && !nodeId ? 'er-page us-page report-overview-page us-overview' : 'er-page us-page'}>
      {header}

      {state === 'error' && (
        <p className="er-stale" role="status">
          <MIcon name="error" size={15} />
          <span>{shown !== view ? t('This view could not be read. The figures below are still those of the view before.') : summary.updatedAt ? t('The usage could not be read again. These figures are from {when}.', { when: ago(summary.updatedAt) }) : t('The usage could not be read again.')} {error && t(error)}</span>
          <button type="button" className="er-link" onClick={reload}>{t('Retry')}</button>
        </p>
      )}

      <div className="us-report-toolbar">
        <nav className="workspace-nav report-nav" aria-label={t('Usage')}>{(['Overview',...(!nodeId?['Nodes' as const]:[]),'Users','Sessions','History'] as const).map(name=><button key={name} aria-current={tab===name?'page':undefined} onClick={()=>setTab(name)}>{name==='History'?t('History'):t(name)}</button>)}</nav>
        <div className="us-view">
          {!hasChips && resetView}
          {(tab==='Overview'||tab==='Nodes'||tab==='Users')&&<Segmented label={t('Show')} value={measure} onChange={(m) => setView({ measure: m })} options={[['data', t('Data')], ['time', t('Connected time')]]} />}
          <button type="button" className="btn btn-secondary btn-sm" aria-expanded={filtering} aria-controls="us-filters" onClick={() => setFiltering(!filtering)}>
            <MIcon name="filter_list" size={15} />{t('Filter')}
          </button>
        </div>
      </div>
      {hasChips && <div className="us-active-filters">
        <FilterChips filter={visibleFilter} nodeName={nodeName} onChange={(f) => setView({ filter: f })} />
        {resetView}
      </div>}
      {filtering && <FilterPanel filter={filter} locked={!!nodeId} places={nodeId?[]:[...places.values()]} onChange={(f) => setView({ filter: f })} />}

      {tab==='Overview'&&<>
      <section className="er-strip report-summary" aria-label={t('Usage summary')}>
        <Figure label={t('Users')} unit={null} value={usersText(summary.people.users, summary.people.unnamed)}
          hint={summary.people.unnamed > 0 ? t('Minimum users this period') : t('Unique wallets this period')} />
        <Figure label={t('Data served')} unit={data.name} value={inUnit(bytes, data)} hint={t('Uploads and downloads')} />
        <Figure label={t('Connected time')} unit={time.name} value={inUnit(summary.seconds, time)} />
        <Figure label={t('Leased time')} unit={lease.name} value={inUnit(summary.leasedSeconds, lease)} />
      </section>



      <div className={nodeId ? 'er-grid' : 'er-grid report-overview-grid'}>
        <section className="card er-card" aria-labelledby="us-chart-title">
          <header className="card-header er-card-h">
            <h2 className="card-title us-chart-intro" id="us-chart-title">{t(summary.measure === 'data' ? 'Data served over time' : 'Connected time over time')}</h2>
            <Segmented label={t('Split the chart by')} value={split} onChange={s => setView({ split: s })}
              options={SPLITS.filter(([s]) => s !== 'direction' || measure === 'data').map(([s, label]) => [s, t(label)] as const)} />
          </header>
          <div className="er-card-b">
            <UsageChart summary={summary} nodeName={nodeName} note={summary.updatedAt ? t('Updated {when}', { when: ago(summary.updatedAt) }) : undefined} />
            {nodeId && <UsageChartFacts summary={summary} unfilteredLeases={unfilteredLeases} underChart />}
          </div>
          <BusiestHours hours={summary.hours} measure={summary.measure} />
        </section>
        <div className="card report-overview-side">
          <PaidCard summary={summary} unit={unitFor(summary.measure, now)} filter={filter} onFilter={(f) => setView({ filter: f })} />
          {!nodeId && (
            <section className="er-card report-top-nodes us-top-nodes" aria-labelledby="us-top-title">
              <header className="card-header er-card-h">
                <h2 className="card-title" id="us-top-title">{t('Top nodes')}</h2>
                <button className="er-link" onClick={() => setTab('Nodes')}>{t('View all nodes')} ›</button>
              </header>
              {rows.length ? (
                <div className="report-top-scroll">
                  <table aria-labelledby="us-top-title">
                    <thead><tr>
                      <th scope="col">{t('Node')}</th>
                      <th scope="col" aria-sort={shownQuery.measure === 'data' ? 'descending' : undefined}>{t('Data')} <span className="er-unit">({data.name})</span></th>
                      <th scope="col" aria-sort={shownQuery.measure === 'time' ? 'descending' : undefined}>{t('Connected time')} <span className="er-unit">({time.name})</span></th>
                      <th scope="col">{t('Users')}</th>
                      <th scope="col">{t('Sessions')}</th>
                    </tr></thead>
                    <tbody>
                      {[...rows]
                        .sort((a, b) => shownQuery.measure === 'time' ? b.seconds - a.seconds : b.bytes - a.bytes)
                        .slice(0, 5)
                        .map(r => {
                          const open = () => navigate({ name: 'usage', nodeId: r.nodeId, moniker: r.moniker, view });
                          return (
                            <tr key={r.nodeId} onClick={open}>
                              <th scope="row">
                                <button type="button" title={[r.moniker, r.country && countryName(r.country)].filter(Boolean).join(' · ')}
                                  onClick={e => { e.stopPropagation(); open(); }}>
                                  {r.country && <CountryFlag code={r.country} />}
                                  <span className="tbl-line">{r.moniker}</span>
                                </button>
                              </th>
                              <td title={fmtBytes(r.bytes, 2)}>{inUnit(r.bytes, data)}</td>
                              <td title={duration(r.seconds)}>{inUnit(r.seconds, time)}</td>
                              <td title={r.unnamed ? unnamedText(r.unnamed) : undefined}>{usersText(r.users, r.unnamed)}</td>
                              <td>{count.format(r.sessions)}</td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              ) : <p className="er-none er-none-pad">{t('No nodes match.')}</p>}
            </section>
          )}
        </div>
      </div>
      </>}
      {tab==='Nodes'&&!nodeId&&<NodesCard initial={report?.list} rows={rows} summary={summary} query={shownQuery} onReport={r=>navigate({name:'usage',nodeId:r.nodeId,moniker:r.moniker,view:shownQuery})}/>}

      {tab==='Overview'&&nodeId&&rows.find(r=>r.nodeId===nodeId)&&<section className="card er-card"><NodeDetail insideNode={!!onReportChange} row={rows.find(r=>r.nodeId===nodeId)!} query={shownQuery} end={summary.end} version={loads}/></section>}
      {(tab === 'Users' || tab === 'Sessions') && <UsageTabStats tab={tab} summary={summary} />}
      {tab==='Users'&&<>
      <UsersCard summary={summary} filter={filter} onFilter={(f) => setView({ filter: f })} />
      <UsersTable onExport={selection=>void exportCsv('users',selection)} query={shownQuery} end={summary.end} version={loads} people={summary.people} />
      </>}
      {tab==='Sessions'&&<section className="card er-card"><Sessions onExport={selection=>void exportCsv('sessions',selection)} key={JSON.stringify(shownQuery)} query={shownQuery} end={summary.end} nodeId={nodeId} version={loads}/></section>}
      {tab === 'History' && <>
        <ReportHistory view={historyView} onChange={updateHistory} report="usage" nodeId={nodeId} filter={view.filter} range={range} refresh={loads}
          context={
            <div className="us-history-coverage" role="group" aria-label={t('Record coverage')}>
              <div className="us-history-start">
                <MIcon name="history" size={16} />
                {summary.firstAt !== undefined ? (
                  <dl><dt>{t('On record since')}</dt><dd><time dateTime={new Date(summary.firstAt).toISOString()}>{day.format(summary.firstAt)}</time></dd></dl>
                ) : <span>{t('No usage yet')}</span>}
              </div>
              {summary.incompleteNodes > 0 && (
                <p className="us-history-warning"><MIcon name="info" size={15} /><span>{summary.incompleteNodes === 1
                  ? t('1 node reported partial session history. Usage totals may be low.')
                  : t('{count} nodes reported partial session history. Usage totals may be low.', { count: count.format(summary.incompleteNodes) })}</span></p>
              )}
            </div>
          }
        />
        {!nodeId && (
          <details className="card us-history-details">
            <summary>{t('Details')} · {t(RANGE_LABEL[summary.range])}</summary>
            <UsageChartFacts summary={summary} unfilteredLeases={unfilteredLeases} />
          </details>
        )}
      </>}

    </div>
  );
}
