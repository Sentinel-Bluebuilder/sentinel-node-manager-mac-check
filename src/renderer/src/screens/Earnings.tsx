import { ReportExport } from '../components/ReportExport';
import { ReportLeaders } from '../components/ReportLeaders';
import { NodeEarningsFacts, NodePlans } from '../components/NodeEarnings';
import { ReportHistory } from '../components/ReportHistory';
import type { Route } from '../store/app';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  EARNINGS_RANGES,
  type DeployedNode,
  type EarningsExport,
  type EarningsNodeRow,
  type EarningsRange,
  type EarningsSplit,
  type EarningsSummary,
  type NodeLiveStatus,
  type Payout,
} from '../../../shared/types';
import { changeAgainst } from '../../../shared/earnings-range';
import { averageDays } from '../lib/on-record';
import { nodeHealth } from '../../../shared/node-health';
import { PageHeader } from '../components/PageHeader';
import { MIcon } from '../components/MIcon';
import { CountryFlag } from '../components/CountryFlag';
import { EarningsChart, seriesColor } from '../components/EarningsChart';
import { PAID_BY_COLOR, PAID_BY_LABEL } from '../lib/usage-view';
import { TablePager, usePager } from '../components/TablePager';
import { useApp } from '../store/app';
import { canWithdraw, claimFrom, hasWithdrawableAmount, claimableNodes, unreadRevenueText, withdrawable, withdrawableText } from '../lib/claim';
import { countryName } from '../lib/country-name';
import { fmtBytes, fmtDVPNExact, fmtTokenDetail, fmtShare, relativeTime, shortAddr } from '../lib/format';
import { StatusChip } from './Nodes';
import { type Msg, dateFormat, msg, numberFormat, t } from '../i18n';
import { P2PTab, RecentDirectPayments } from './earnings-tabs/P2PTab';
import { SubscriptionsTab } from './earnings-tabs/SubscriptionsTab';
import { ReceiptHistoryCheck } from './earnings-tabs/ReceiptHistoryCheck';
import { Figure, Segmented, Skeleton, TxLink } from './earnings-tabs/parts';
import './nodes.css';
import './earnings.css';

/**
 * Earnings: what the nodes earned, where it came from and where the money is now.
 *
 * The page follows the money: users pay with vouchers the node holds (not collected yet), the node
 * collects them on chain (ready to withdraw), and a withdrawal moves them to the wallet (withdrawn).
 * History comes from the earnings ledger (main/services/earnings.ts), which also keeps removed nodes;
 * the two "now" figures come from the live status of each node.
 *
 * Three tabs: everything together, what users paid directly (P2P), and what providers paid for having
 * the nodes in their subscription plans. The last two are in ./earnings-tabs and read only when opened.
 *
 * Design standard: capitals only on labels, figures in Outfit Light with the unit in the label,
 * no dot separators, one main action (Claim all).
 */

const TABS = ['all', 'nodes', 'p2p', 'subscriptions', 'withdrawals', 'history', 'details'] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = 'earnings.tab';

function savedTab(): Tab {
  try {
    const v = window.localStorage.getItem(TAB_KEY) as Tab | null;
    return v && TABS.includes(v) ? v : 'all';
  } catch (err) {
    console.warn('earnings: saved tab unavailable', err);
    return 'all';
  }
}

const RANGE_KEY = 'earnings.range';
const RANGE_LABEL: Record<EarningsRange, Msg> = { '24h': msg('24 hours'), '7d': msg('7 days'), '30d': msg('30 days'), '90d': msg('90 days'), all: msg('All time') };
const day = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const time = dateFormat({ hour: '2-digit', minute: '2-digit' });
const clock = dateFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** A local hour of the day as a clock time; the date is irrelevant. */
const hourLabel = (hour: number): string => clock.format(new Date(2024, 0, 1, hour % 24));
const percent = numberFormat({ style: 'percent', maximumFractionDigits: 0 });

function savedRange(): EarningsRange {
  try {
    const v = window.localStorage.getItem(RANGE_KEY) as EarningsRange | null;
    return v && EARNINGS_RANGES.includes(v) ? v : '30d';
  } catch (err) {
    console.warn('earnings: saved range unavailable', err);
    return '30d';
  }
}

// ─── Data ───

interface EarningsData {
  summary: EarningsSummary | null;
  rows: EarningsNodeRow[];
  payouts: Payout[];
  requestKey?: string;
  error?: string;
  state: 'loading' | 'ready' | 'error';
  reload: () => void;
}

/** Keep a completed result during refresh only when its query still matches the controls. */
function useEarningsData(range: EarningsRange, split: EarningsSplit,nodeId?:string): EarningsData {
  const requestKey = JSON.stringify([range,split,nodeId]);
  const [data, setData] = useState<Omit<EarningsData, 'reload'>>({ summary: null, rows: [], payouts: [], state: 'loading' });
  const request = useRef(0);
  const reload = useCallback(() => {
    const mine = ++request.current;
    async function read() {
      try {
        const summary = await window.api.earnings.summary({ range, split, ...(nodeId ? { nodeId } : {}) });
        if (mine !== request.current) return;
        // Use the ledger's cutoff for every part of this view, including subsequent exports.
        const [rows, payouts] = await Promise.all([
          window.api.earnings.nodes(range, summary.end),
          window.api.earnings.payouts(range, nodeId, summary.end),
        ]);
        if (mine === request.current) setData({ summary, rows: nodeId ? rows.filter(r => r.nodeId === nodeId) : rows, payouts, requestKey, state: 'ready' });
      } catch (err) {
        console.warn('earnings: read failed', err);
        if (mine !== request.current) return;
        const error = err instanceof Error ? err.message : undefined;
        setData(previous => ({
          ...(previous.requestKey === requestKey ? previous : { summary: null, rows: [], payouts: [] }),
          requestKey, state: 'error', error,
        }));
      }
    }
    void read();
  }, [range, split,nodeId,requestKey]);
  useEffect(() => {
    reload();
    const every = window.setInterval(reload, 60_000);
    // A withdrawal or a removal changes the payouts at once.
    let soon: number | undefined;
    const off = window.api.events.onChanged(() => {
      window.clearTimeout(soon);
      soon = window.setTimeout(reload, 600);
    });
    return () => {
      ++request.current;
      window.clearInterval(every);
      window.clearTimeout(soon);
      off();
    };
  }, [reload]);
  return data.requestKey === requestKey ? { ...data, reload } : {summary:null, rows:[], payouts:[], state:'loading', reload};
}

// ─── Where it comes from ───

type BreakdownBy = 'payment' | 'hosting' | 'country' | 'server';

interface Share {
  key: string;
  label: string;
  flag?: string;
  amount: number;
  color?: string;
}

function typeShares(rows: readonly Row[], byType: EarningsSummary['byType']): Share[] {
  const amounts = { gb: 0, hour: 0, subscription: byType.subscription };
  for (const row of rows) {
    amounts.gb += row.directBilling?.gb ?? 0;
    amounts.hour += row.directBilling?.hour ?? 0;
  }
  return (['gb', 'hour', 'subscription'] as const).map(key => ({
    key, label: t(PAID_BY_LABEL[key]), amount: amounts[key], color: PAID_BY_COLOR[key],
  }));
}

function billingAmount(amount: number, partial: boolean): string {
  if (!partial) return fmtDVPNExact(amount);
  return amount > 0 ? fmtDVPNExact(amount) + '+' : '—';
}

function shares(rows: readonly Row[], by: Exclude<BreakdownBy, 'payment'>): Share[] {
  const groups = new Map<string, Share>();
  for (const r of rows) {
    if (!(r.earned > 0)) continue;
    let key: string;
    let label: string;
    let flag: string | undefined;
    if (by === 'hosting') {
      key = r.target === 'local' ? 'local' : r.target === 'remote' ? 'cloud' : 'unknown';
      label = key === 'local' ? t('Local') : key === 'cloud' ? t('Cloud') : t('Unknown');
    } else if (by === 'country') {
      key = r.country && /^[A-Z]{2}$/.test(r.country) ? r.country : '??';
      label = key === '??' ? t('Unknown') : countryName(key);
      flag = key;
    } else {
      key = r.target === 'local' ? 'local' : (r.host ?? '??');
      label = r.target === 'local' ? t('This computer') : (r.host ?? t('Unknown'));
    }
    const g = groups.get(key) ?? { key, label, flag, amount: 0 };
    g.amount += r.earned;
    groups.set(key, g);
  }
  const sorted = [...groups.values()].sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
  if (by === 'hosting' || sorted.length <= 6) return sorted;
  const rest = sorted.slice(5).reduce((sum, s) => sum + s.amount, 0);
  return [...sorted.slice(0, 5), { key: 'other', label: t('Other'), amount: rest }];
}

/** Earnings by local hour of day, 24 cells: when users pay. Read without hovering from the line under it. */
function BusiestHours({ hours }: { hours: readonly number[] }) {
  const top = Math.max(...hours);
  if (!(top > 0)) return null;
  const best = hours.indexOf(top);
  return (
    <div className="er-hours">
      <div className="er-hours-title">{t('Earnings by hour')}</div>
      <div className="er-hours-cells" role="img" aria-label={t('Earnings by hour of the day')}>
        {hours.map((v, h) => (
          <i key={h} style={{ opacity: v > 0 ? 0.18 + 0.82 * (v / top) : 0.06 }} title={`${hourLabel(h)} – ${hourLabel(h + 1)}: ${fmtDVPNExact(v)} tDVPN`} />
        ))}
      </div>
      <div className="er-hours-axis" aria-hidden>
        {[0, 6, 12, 18].map((h) => <span key={h}>{hourLabel(h)}</span>)}
      </div>
      <p className="er-hours-note">{t('Most is earned between {from} and {to}.', { from: hourLabel(best), to: hourLabel(best + 1) })}</p>
    </div>
  );
}

function Breakdown({ rows, summary, by, setBy }: { rows: readonly Row[]; summary: EarningsSummary; by:BreakdownBy; setBy:(value:BreakdownBy)=>void }) {
  const list = useMemo(() => (by === 'payment' ? typeShares(rows, summary.byType) : shares(rows, by)), [rows, by, summary]);
  const classified = list.reduce((sum, s) => sum + s.amount, 0);
  const total = by === 'payment' ? summary.earned : classified;
  const unknown = Math.round((total - classified) * 1e6) / 1e6;
  const missingBasis = by === 'payment' && Math.round((unknown - summary.byType.unsorted) * 1e6) > 0;
  return (
    <section className="er-card" aria-labelledby="er-from-title">
      <header className="card-header er-card-h">
        <h2 className="card-title" id="er-from-title">{t(({payment:msg('Earnings by payment type'),hosting:msg('Earnings by hosting type'),country:msg('Earnings by country'),server:msg('Earnings by server')})[by])}</h2>
        <Segmented label={t('Group earnings by')} value={by} onChange={setBy}
          options={[['payment', t('Payment')], ['hosting', t('Hosting')], ['country', t('Country')], ['server', t('Server')]]} />
      </header>
      <div className="er-card-b">
        {by === 'payment' || total > 0 ? (
          <ul className="er-shares">
            {list.map((s, i) => (
              <li key={s.key}>
                <span className="er-share-name" title={s.label}>
                  {s.flag !== undefined && <CountryFlag code={s.flag} />}
                  <span>{s.label}</span>
                </span>
                <span className="er-share-amount">{billingAmount(s.amount, missingBasis && (s.key === 'gb' || s.key === 'hour'))} <small>{missingBasis && !s.amount && s.key !== 'subscription' ? '' : fmtShare(s.amount, total)}</small></span>
                <span className="er-share-track" aria-hidden>
                  <i style={{ width: total > 0 && s.amount > 0 ? `${Math.max(1, (s.amount / total) * 100)}%` : 0, background: s.color ?? (by === 'hosting' ? seriesColor(s.key === 'cloud' ? 0 : 1) : seriesColor(0)), opacity: by === 'hosting' || by === 'payment' ? 1 : Math.max(0.35, 1 - i * 0.13) }} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="er-none">{t('Nothing was earned in this range.')}</p>
        )}
        {by === 'payment' && unknown > 0 && <p className="er-basis-unknown">{t('Not sorted yet')} · {fmtTokenDetail(unknown)} tDVPN</p>}
      </div>
    </section>
  );
}

// ─── Earnings by node ───

interface Row extends EarningsNodeRow {
  /** The managed node; undefined once it is removed. */
  node?: DeployedNode;
  status?: NodeLiveStatus;
  /** Payments not collected yet, after the fee; undefined when the node could not be asked. */
  waiting?: number;
  ready: number;
  /** The same, as shown: "—" or "0.25+" when the revenue on chain was not read. */
  readyText: string;
  readyUnread?: string;
  /** tDVPN per GB sold in the range; undefined under 1 MB, where the rate means nothing. */
  perGb?: number;
}

function EarningsDetailCard({ title, children, fullWidth, footer }: { title: string; children: ReactNode; fullWidth?: boolean; footer?: ReactNode }) {
  return (
    <section className={`card${fullWidth ? ' er-detail-wide' : ''}`} aria-label={title}>
      <header className="card-header"><h2 className="card-title">{title}</h2></header>
      <dl className="er-detail-list">{children}</dl>
      {footer}
    </section>
  );
}

function EarningsDetails({ rows, summary, nodeId, payers, comparison, uncollectedNote, withdrawableNote }: {
  rows: readonly Row[];
  summary: EarningsSummary;
  nodeId?: string;
  payers?: number;
  comparison: string;
  uncollectedNote: string;
  withdrawableNote: string;
}) {
  const earning = rows.filter((r) => r.earned > 0).length;
  const days = averageDays(summary);
  const gb = summary.bytes / 1e9;
  const receipts = summary.receipts;
  const reconciliation = summary.receiptReconciliation;
  // An estimate is fair only when the record covers the range and the range is long enough to average.
  const monthly = days !== undefined && summary.coversRange && summary.range !== '24h' && summary.earned > 0 ? (summary.earned / days) * 30 : undefined;
  return (
    <section className="er-detail-grid" aria-label={t('Earnings details')}>
      {receipts && (
        <EarningsDetailCard title={t('Payment receipts')}>
          <div><dt>{t('Paid on recorded receipts')}</dt><dd>{receipts.count ? fmtTokenDetail(receipts.paid) + ' tDVPN' : '—'}</dd></div>
          <div><dt>{t('Fees on recorded receipts')}</dt><dd>{receipts.count ? fmtTokenDetail(receipts.fee) + ' tDVPN' : '—'}</dd></div>
          <div><dt>{t('Net on recorded receipts')}</dt><dd>{receipts.count ? fmtTokenDetail(receipts.net) + ' tDVPN' : '—'}</dd></div>
          <div><dt>{t('Payment receipts in period')}</dt><dd>{receipts.count}</dd></div>
          <div><dt>{t('Nodes with receipts in period')}</dt><dd>{receipts.nodes}</dd></div>
        </EarningsDetailCard>
      )}
      <EarningsDetailCard title={t('Traffic')}>
        <div><dt>{t('Data sold')}</dt><dd>{summary.bytes > 0 ? fmtBytes(summary.bytes) : '—'}</dd></div>
        <div><dt>{t('Recorded earnings per GB')}</dt><dd>{gb > 0 && summary.earnedWithData !== undefined ? `${fmtTokenDetail(summary.earnedWithData / gb)} tDVPN` : '—'}</dd></div>
        {summary.earnedWithData !== undefined && (
          <div title={t('Only earnings recorded in quarter hours with traffic on the same node enter the average.')}>
            <dt>{t('Earnings outside traffic intervals')}</dt><dd>{fmtTokenDetail(summary.earned - summary.earnedWithData)} tDVPN</dd>
          </div>
        )}
        <div><dt>{t('Average per earning node per day')}</dt><dd>{earning > 0 && days !== undefined ? `${fmtDVPNExact(summary.earned / earning / days)} tDVPN` : '—'}</dd></div>
      </EarningsDetailCard>
      <EarningsDetailCard title={t('Comparison and forecast')}>
        <div>
          <dt>{t('Previous period')}</dt>
          <dd>{summary.previousEarned === undefined ? '—' : fmtDVPNExact(summary.previousEarned) + ' tDVPN'}<small className="er-detail-note">{comparison}</small></dd>
        </div>
        {monthly !== undefined && <div><dt>{t('Estimate for 30 days, at the rate of this range')}</dt><dd>{t('About {amount} tDVPN', { amount: fmtDVPNExact(monthly) })}</dd></div>}
      </EarningsDetailCard>
      <EarningsDetailCard title={t('Latest reading')}>
        <div><dt>{t('Users with an open payment channel')}</dt><dd>{payers ?? '—'}</dd></div>
        <div><dt>{t('Not collected yet')}</dt><dd className="er-detail-note">{uncollectedNote}</dd></div>
        <div><dt>{t('Ready to withdraw')}</dt><dd className="er-detail-note">{withdrawableNote}</dd></div>
      </EarningsDetailCard>
      <EarningsDetailCard title={t('Record coverage')} fullWidth footer={receipts && (
        <ReceiptHistoryCheck key={`${nodeId ?? 'fleet'}:${summary.range}`} range={summary.range} end={summary.end} nodeId={nodeId} />
      )}>
        <div><dt>{t('On record since')}</dt><dd>{summary.firstAt ? day.format(summary.firstAt) : '—'}</dd></div>
        <div><dt>{t('Earned in total')}</dt><dd>{fmtDVPNExact(summary.lifetime)} tDVPN</dd></div>
        {!!reconciliation?.nodes && <div><dt>{t('Nodes with matching recorded totals')}</dt><dd>{reconciliation.matchedNodes} / {reconciliation.nodes}</dd></div>}
        {!!receipts?.gaps?.inPeriod && <div><dt>{t('Incomplete transaction logs in period')}</dt><dd>{receipts.gaps.inPeriod}</dd></div>}
        {!!receipts?.gaps?.undated && <div><dt>{t('Unavailable transaction logs without dates')}</dt><dd>{receipts.gaps.undated}</dd></div>}
      </EarningsDetailCard>
    </section>
  );
}

function RemovalBalances({ nodes, statuses }: { nodes: readonly DeployedNode[]; statuses: Record<string, NodeLiveStatus> }) {
  const pager = usePager(nodes.length, 'earnings.removal.pageSize');
  const observed = (stamp?: number | string) => typeof stamp === 'string' ? Date.parse(stamp) : stamp;
  const when = (stamp?: number) => stamp && Number.isFinite(stamp) ? (
    <time className="tbl-sub" dateTime={new Date(stamp).toISOString()}>{day.format(stamp)}, {time.format(stamp)}</time>
  ) : <small className="tbl-sub">{t('Reading time unavailable')}</small>;
  if (!nodes.length) return null;
  return <details className="card er-card er-removal">
    <summary>{t('Node balances in removal (excluding bond): {amount} tDVPN', { amount: withdrawableText(nodes, statuses) })}</summary>
    <div className="report-scroll">
      <table className="tbl er-table">
        <thead><tr><th scope="col">{t('Node')}</th><th scope="col" className="er-r">{t('On the node key')}</th>
          <th scope="col" className="er-r">{t('Revenue (unwithdrawn)')}</th></tr></thead>
        <tbody>{nodes.slice(pager.rowStart, pager.rowEnd).map((node) => {
          const status = statuses[node.id];
          const closed = status?.chainStatus === 'not-found';
          const revenue = closed ? 0 : status?.revenueDVPN;
          const revenueAt = observed(status?.revenueReadAt ?? status?.chainCheckedAt);
          return <tr key={node.id}>
            <th scope="row">{node.moniker || node.name}</th>
            <td className="er-r">{fmtTokenDetail(node.balanceDVPN)} tDVPN{when(node.keyBalanceReadAt)}</td>
            <td className="er-r">{revenue === undefined ? '—' : <>{fmtTokenDetail(revenue)} tDVPN{when(revenueAt)}</>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {pager.pageCount > 1 && <TablePager pager={pager} compact allowJump />}
  </details>;
}

type SortKey = 'moniker' | 'earned' | 'p2p' | 'subscription' | 'bytes' | 'perGb' | 'waiting' | 'ready';
type NodeFilter = 'all' | 'local' | 'cloud' | 'removed' | 'unknown' | 'idle';

/** A node that is up and earned nothing in the range: worth a look at its price or its place. */
const idle = (r: Row): boolean => Boolean(r.node && !r.node.removalStage && !(r.earned > 0) && nodeHealth(r.node, r.status).tone === 'good');

/** What a node earned across the range, as a small line. The numbers are in the other columns. */
function Trend({ values }: { values: readonly number[] }) {
  const top = Math.max(0, ...values);
  if (!(top > 0) || values.length < 2) return <span aria-hidden>—</span>;
  const W = 72;
  const H = 20;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${(H - 2 - (v / top) * (H - 4)).toFixed(1)}`).join(' ');
  return (
    <svg className="er-trend" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <polyline points={points} fill="none" stroke="var(--series-2)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function buildRows(ledger: readonly EarningsNodeRow[], nodes: readonly DeployedNode[], statuses: Record<string, NodeLiveStatus>, keep: number): Row[] {
  const managed = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const out: Row[] = [];
  const add = (base: EarningsNodeRow, node?: DeployedNode) => {
    const status = node ? statuses[node.id] : undefined;
    out.push({
      ...base,
      // The store is the newest word on a managed node; the ledger is all that is left of a removed one.
      moniker: node?.moniker || node?.name || base.moniker,
      country: (node?.country ?? base.country)?.toUpperCase(),
      target: node?.target ?? base.target,
      host: node?.host ?? base.host,
      removedAt: node ? undefined : base.removedAt,
      node,
      status,
      waiting: status?.uncollectedDVPN === undefined ? undefined : status.uncollectedDVPN * keep,
      ready: node && canWithdraw(node) ? withdrawable(node, statuses) : 0,
      readyText: node && canWithdraw(node) ? withdrawableText([node], statuses) : '—',
      readyUnread: node && canWithdraw(node) ? unreadRevenueText([node], statuses) : undefined,
      perGb: base.bytes > 0 && base.earnedWithData !== undefined ? base.earnedWithData / (base.bytes / 1e9) : undefined,
    });
  };
  for (const r of ledger) {
    seen.add(r.nodeId);
    add(r, managed.get(r.nodeId));
  }
  // A node the ledger has no reading of yet (just deployed, or the ledger could not be opened).
  for (const n of nodes) {
    if (!seen.has(n.id)) add({ nodeId: n.id, moniker: n.moniker || n.name, earned: 0, p2p: 0, subscription: 0, bytes: 0, lifetime: 0, trend: [] }, n);
  }
  return out;
}

function place(r: Row): string {
  if (r.target === 'local') return t('This computer');
  return r.host ?? (r.target === 'remote' ? t('Remote server') : t('Unknown'));
}

function NodesCard({ initial, rows, summary, busy, onWithdraw }: { initial?: EarningsRoute['list']; summary: EarningsSummary; rows: readonly Row[]; busy: boolean; onWithdraw: (n: DeployedNode) => void }) {
  const { range, earned: total } = summary;
  // Bars compare the nodes with each other: the best earner fills the track.
  const top = useMemo(() => rows.reduce((max, r) => Math.max(max, r.earned), 0), [rows]);
  const navigate = useApp((s) => s.navigate);
  const [filter, setFilter] = useState<NodeFilter>(initial?.filter ?? 'all');
  const [search, setSearch] = useState(initial?.search ?? '');
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>(initial?.sort ?? { key: 'earned', down: true });
  const counts = useMemo(() => ({
    all: rows.length,
    local: rows.filter((r) => !r.removedAt && r.target === 'local').length,
    cloud: rows.filter((r) => !r.removedAt && r.target === 'remote').length,
    unknown: rows.filter(r=>r.target === undefined).length,
    removed: rows.filter((r) => r.removedAt).length,
  }), [rows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (filter === 'unknown' ? r.target !== undefined : filter === 'idle' ? !idle(r) : filter === 'removed' ? !r.removedAt : filter === 'local' ? r.removedAt || r.target !== 'local' : filter === 'cloud' ? r.removedAt || r.target !== 'remote' : false) return false;
      return !q || r.moniker.toLowerCase().includes(q) || (r.host ?? '').toLowerCase().includes(q) || (r.country ? countryName(r.country).toLowerCase().includes(q) : false);
    });
    const value = (r: Row): number | string => (sort.key === 'moniker' ? r.moniker.toLowerCase() : (r[sort.key] ?? -1));
    return list.sort((a, b) => {
      const x = value(a);
      const y = value(b);
      const order = typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x - y;
      return (sort.down ? -order : order) || a.moniker.localeCompare(b.moniker);
    });
  }, [rows, filter, search, sort]);
  const idleCount = useMemo(() => rows.filter(idle).length, [rows]);
  const pager = usePager(shown.length, 'earnings.nodes.pageSize', initial?.page);
  useEffect(() => {
    const main=document.querySelector('main');
    if(main) main.scrollTop=initial?.scroll ?? 0;
  }, []);
  function rememberList() {
    const route=useApp.getState().route;
    if(route.name==='earnings') useApp.setState({route:{...route,list:{filter,search,sort,page:pager.page,scroll:document.querySelector('main')?.scrollTop ?? 0}}});
  }
  const exportNodes = () => ({
    columns: 'node_id node host country earned_tdvpn p2p_tdvpn subscriptions_tdvpn data_bytes tdvpn_per_gb waiting_tdvpn ready_to_withdraw_tdvpn lifetime_tdvpn ready_status hosting removed_at range from_utc through_exclusive_utc waiting_fee_basis waiting_observed_at_utc'.split(' '),
    rows: shown.map((r) => {
      const readyStatus = r.readyText === '—' ? 'unavailable' : r.readyUnread ? 'partial' : r.status?.revenueReadAt ? 'last_known' : 'known';
      const voucherAt = r.status?.vouchersReadAt ?? r.status?.checkedAt;
      return [r.nodeId, r.moniker, r.host ?? '', r.country ?? '', r.earned, r.p2p, r.subscription, r.bytes, r.perGb ?? '',
        r.waiting ?? '', r.readyText === '—' ? '' : r.ready, r.lifetime, readyStatus,
        r.target === 'remote' ? 'cloud' : r.target ?? 'unknown', r.removedAt ? new Date(r.removedAt).toISOString() : '',
        range, new Date(range === 'all' ? 0 : summary.start).toISOString(), new Date(summary.end).toISOString(),
        r.waiting === undefined ? '' : summary.feeBps === undefined ? 'before_fees' : 'estimated_after_fee',
        r.waiting !== undefined && voucherAt ? new Date(voucherAt).toISOString() : ''];
    }),
  });
  const head = (key: SortKey, label: string, className = '') => (
    <th scope="col" className={className} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : 'none'}>
      <button type="button" className="er-sort" onClick={() => setSort((s) => ({ key, down: s.key === key ? !s.down : key !== 'moniker' }))}>
        {label}
        <MIcon name={sort.key === key ? (sort.down ? 'arrow_downward' : 'arrow_upward') : 'unfold_more'} size={13} />
      </button>
    </th>
  );
  return (
    <section className="card er-card" aria-labelledby="er-nodes-title">
      <header className="card-header er-card-h">
        <h2 className="card-title" id="er-nodes-title">{t('Earnings by node')}</h2>
        <div className="er-tools">
          <ReportExport disabled={!shown.length} name={'earnings-nodes-'+range} table={exportNodes} />
          <Segmented label={t('Filter by hosting')} value={filter} onChange={setFilter}
            options={[['all', t('All'), counts.all], ['local', t('Local'), counts.local], ['cloud', t('Cloud'), counts.cloud], ['removed', t('Removed'), counts.removed], ...(counts.unknown ? [['unknown', t('Unknown'), counts.unknown] as ['unknown',string,number]] : [])]} />
          <div className="act-search er-search">
            <span className="act-search-ic" aria-hidden><MIcon name="search" size={16} /></span>
            <input className="field-input" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder={t('Search node, server or country')} aria-label={t('Search nodes')} />
            {search && (
              <button type="button" className="act-clear" onClick={() => setSearch('')} title={t('Clear search')} aria-label={t('Clear search')}>
                <MIcon name="close" size={14} />
              </button>
            )}
          </div>
        </div>
      </header>
      {(idleCount > 0 || filter === 'idle') && (
        <p className="er-attention">
          <MIcon name="info" size={15} />
          <span>{idleCount === 1 ? t('{count} running node earned nothing in this range.', { count: idleCount }) : t('{count} running nodes earned nothing in this range.', { count: idleCount })}</span>
          <button type="button" className="er-link" onClick={() => setFilter(filter === 'idle' ? 'all' : 'idle')}>
            {filter === 'idle' ? t('Show all nodes') : idleCount === 1 ? t('Show it') : t('Show them')}
          </button>
        </p>
      )}
      {shown.length === 0 ? (
        <p className="er-none er-none-pad">{rows.length === 0 ? t('No nodes yet.') : t('No nodes match.')}</p>
      ) : (
        <table className="tbl tbl-tall er-table">
          <thead>
            <tr>
              {head('moniker', t('Node'), 'er-l')}
              <th scope="col" className="er-l">{t('Status')}</th>
              {head('earned', t('Earned'), 'er-r')}
              {head('p2p', t('P2P'), 'er-r')}
              {head('subscription', t('Subscriptions'), 'er-r')}
              <th scope="col" className="er-l er-c-trend">{t('Trend')}</th>
              {head('bytes', t('Data sold'), 'er-r er-c-data')}
              {head('perGb', t('Per GB'), 'er-r er-c-rate')}
              {head('waiting', t('Not collected yet'), 'er-r er-c-waiting')}
              {head('ready', t('Ready to withdraw'), 'er-r')}
              <th scope="col"><span className="sr-only">{t('Actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(pager.rowStart, pager.rowEnd).map((r) => {
              const where = [r.country ? countryName(r.country) : '', place(r)].filter(Boolean).join(', ');
              const open = () => {
                rememberList();
                navigate({name:'earnings',nodeId:r.nodeId,moniker:r.moniker,range,tab:'all'});
              };
              return (
                <tr key={r.nodeId} onClick={open} className="er-open">
                  <td className="er-l er-node">
                    {(
                      // The row opens by mouse; this button is the same action for the keyboard.
                      <button type="button" className="tbl-line er-name er-name-open" title={r.moniker} aria-label={t('Open {moniker}', { moniker: r.moniker })}
                        onClick={(e) => {
                          e.stopPropagation();
                          open();
                        }}>
                        {r.moniker}
                      </button>
                    )}
                    <span className="tbl-sub er-where" title={where}>
                      {r.country && <CountryFlag code={r.country} />}
                      <span>{where || '—'}</span>
                    </span>
                  </td>
                  <td className="er-l">
                    {r.node ? (
                      <StatusChip health={nodeHealth(r.node, r.status)} removalStage={r.node.removalStage} unbondsAt={r.node.unbondsAt} pendingHostCleanup={r.node.pendingHostCleanup} />
                    ) : (
                      <span className="chip chip-muted" title={r.removedAt ? t('Removed {when}', { when: day.format(r.removedAt) }) : undefined}>{t('Removed')}</span>
                    )}
                  </td>
                  <td className="er-r er-amount" title={r.lastEarnedAt ? t('Last payment collected {when}', { when: relativeTime(new Date(r.lastEarnedAt).toISOString()) }) : undefined}>
                    <span className="tbl-line">{fmtDVPNExact(r.earned)}</span>
                    <span className="er-share-track" aria-hidden>
                      <i style={{ width: top > 0 && r.earned > 0 ? `${Math.max(2, (r.earned / top) * 100)}%` : 0 }} />
                    </span>
                    <span className="sr-only">{total > 0 ? t('{share} of all earnings', { share: fmtShare(r.earned, total) }) : ''}</span>
                  </td>
                  <td className="er-r">{r.p2p > 0 ? fmtDVPNExact(r.p2p) : '—'}</td>
                  <td className="er-r">{r.subscription > 0 ? fmtDVPNExact(r.subscription) : '—'}</td>
                  <td className="er-l er-c-trend"><Trend values={r.trend} /></td>
                  <td className="er-r er-c-data">{r.bytes > 0 ? fmtBytes(r.bytes) : '—'}</td>
                  <td className="er-r er-c-rate">{r.perGb === undefined ? '—' : fmtTokenDetail(r.perGb)}</td>
                  <td className="er-r er-c-waiting" title={r.node && r.waiting === undefined ? t('The node could not be asked. Log in to its server, or start it.') : undefined}>
                    {r.waiting === undefined ? '—' : fmtDVPNExact(r.waiting)}
                  </td>
                  <td className="er-r" title={r.status?.revenueReadAt ? t('Read {when}', { when: relativeTime(r.status.revenueReadAt) }) : r.readyUnread}>
                    {r.readyText}
                  </td>
                  <td className="er-r er-act">
                    {r.node && canWithdraw(r.node) && (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !(hasWithdrawableAmount(r.ready))}
                        title={hasWithdrawableAmount(r.ready) ? t('Withdraw {amount} tDVPN to your wallet', { amount: r.readyText }) : r.readyUnread ?? t('Nothing to withdraw yet.')}
                        onClick={(e) => {
                          e.stopPropagation();
                          onWithdraw(r.node!);
                        }}>
                        {t('Withdraw')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {shown.length > 0 && <TablePager pager={pager} allowJump />}
    </section>
  );
}

// ─── Payouts ───

function HistoryCard({ payouts, countLabel, onExport }: { payouts: readonly Payout[]; countLabel: string; onExport: (what: EarningsExport) => void }) {

  const pager = usePager(payouts.length, 'earnings.payouts.pageSize');
  return (
    <section className="card er-card" aria-label={t('Withdrawals')}>
      <header className="card-header er-card-h">
        <h2 className="card-title">{t('Withdrawals')} <span className="er-count">{countLabel}</span></h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={()=>onExport('payouts')} disabled={!payouts.length}>
          <MIcon name="download" size={14} />{t('Export this table')}
        </button>
      </header>
      {payouts.length === 0 ? (
        <p className="er-none er-none-pad">{t('No earnings were withdrawn in this range.')}</p>
      ) : (
        <table className="tbl tbl-tall er-table er-payouts">
          <thead>
            <tr>
              <th scope="col" className="er-l">{t('Date & time')}</th>
              <th scope="col" className="er-l">{t('Node')}</th>
              <th scope="col" className="er-l">{t('Kind')}</th>
              <th scope="col" className="er-r">{t('Amount')}</th>
              <th scope="col" className="er-l">{t('Transaction')}</th>
            </tr>
          </thead>
          <tbody>
            {payouts.slice(pager.rowStart, pager.rowEnd).map((p) => (
              <tr key={p.id}>
                <td className="er-l">
                  <time dateTime={new Date(p.at).toISOString()}>
                    <span className="tbl-line">{day.format(p.at)}</span>
                    <span className="tbl-sub">{time.format(p.at)}</span>
                  </time>
                </td>
                <td className="er-l"><span className="tbl-line er-name" title={p.moniker}>{p.moniker}</span><small className="tbl-sub" title={p.destination}>{p.destination ? t('To {address}',{address:shortAddr(p.destination,6,4)}) : t('Destination unrecorded')}</small></td>
                <td className="er-l">{p.kind === 'sweep' ? t('Returned when the node was removed') : t('Withdrawal')}</td>
                <td className="er-r"><bdi dir="ltr">{fmtTokenDetail(p.amount)}</bdi> <small>tDVPN</small></td>
                <td className="er-l">
                  {p.txHash ? <TxLink hash={p.txHash} /> : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {payouts.length > 0 && <TablePager pager={pager} />}
    </section>
  );
}

// ─── Page ───

type EarningsRoute=Extract<Route,{name:"earnings"}>;
export function Earnings({ report, onReportChange }: {
  report?: EarningsRoute;
  onReportChange?: (next: EarningsRoute) => void;
} = {}) {
  const nodeId = report?.nodeId;
  function updateReport(patch: Partial<EarningsRoute>) {
    if (!report) return;
    if (onReportChange) onReportChange({ ...report, ...patch });
    else {
      const current = useApp.getState().route;
      if (current.name === 'earnings') useApp.setState({ route: { ...current, ...patch } });
    }
  }
  const [historyView, setHistoryView] = useState<import('../../../shared/report-history').HistoryView>(report?.historyView ?? {});
  function updateHistory(next: typeof historyView) {
    setHistoryView(next);
    updateReport({ historyView: next });
  }
  const { nodes:allNodes, liveStatuses, refreshStatus, refreshNodes, navigate, pushToast, wallet } = useApp();
  const nodes=useMemo(()=>nodeId?allNodes.filter(n=>n.id===nodeId):allNodes,[allNodes,nodeId]);
  const [range, setRangeState] = useState<EarningsRange>(()=>report?.range??savedRange());
  const [breakdown, setBreakdown] = useState<BreakdownBy>('payment');
  const [split, setSplit] = useState<EarningsSplit>('payment');
  const [tab, setTabState] = useState<Tab>(()=>report?.tab??(nodeId?"all":savedTab()));
  const [refreshes, setRefreshes] = useState(0);
  const [busy, setBusy] = useState(false);
  const { summary, rows: ledger, payouts, state, reload, error } = useEarningsData(range, split,nodeId);

  const setTab = (next: Tab) => {
    setTabState(next);
    updateReport({ tab: next, range });
    if(nodeId)return;
    try {
      window.localStorage.setItem(TAB_KEY, next);
    } catch (err) {
      console.warn('earnings: could not save the tab', err);
    }
  };
  const setRange = (next: EarningsRange) => {
    setRangeState(next);
    const nextHistory={...historyView,dates:undefined};
    setHistoryView(nextHistory);
    updateReport({ range: next, tab, historyView: nextHistory });
    if(nodeId)return;
    try {
      window.localStorage.setItem(RANGE_KEY, next);
    } catch (err) {
      console.warn('earnings: could not save the range', err);
    }
  };

  // The live status carries what is at the nodes now; it is pushed once a minute, and read here for
  // nodes this window has not seen yet.
  const ids = useMemo(() => nodes.map((n) => n.id).sort().join(','), [nodes]);
  useEffect(() => {
    const seen = useApp.getState().liveStatuses;
    for (const id of ids.split(',').filter(Boolean)) {
      if (!seen[id]) void refreshStatus(id).catch((err: unknown) => console.warn('earnings: status read failed', id, err));
    }
  }, [ids, refreshStatus]);

  /** The share of a payment the node keeps; 1 while the fee rate is unknown. */
  const keep = summary?.feeBps === undefined ? 1 : 1 - summary.feeBps / 10_000;
  const rows = useMemo(() => buildRows(ledger, nodes, liveStatuses, keep), [ledger, nodes, liveStatuses, keep]);
  const now = useMemo(() => {
    const active = nodes.filter((n) => n.registeredOnChain && !n.removalStage);
    const asked = active.filter((n) => liveStatuses[n.id]?.uncollectedDVPN !== undefined);
    return {
      active: active.length,
      asked: asked.length,
      payers: asked.length ? new Set(asked.flatMap((n) => liveStatuses[n.id]?.payers ?? [])).size : undefined,
      waiting: asked.reduce((sum, n) => sum + (liveStatuses[n.id]?.uncollectedDVPN ?? 0), 0) * keep,
      /** The part of `waiting` that providers pay, after the fee. */
      leases: asked.reduce((sum, n) => sum + (liveStatuses[n.id]?.uncollectedLeaseDVPN ?? 0), 0) * keep,
      ready: nodes.filter(canWithdraw).reduce((sum, n) => sum + withdrawable(n, liveStatuses), 0),
      readyText: withdrawableText(nodes.filter(canWithdraw), liveStatuses),
      unread: unreadRevenueText(nodes.filter(canWithdraw), liveStatuses),
      holding: nodes.filter((n) => canWithdraw(n) && hasWithdrawableAmount(withdrawable(n, liveStatuses))).length,
      remembered: nodes.filter(canWithdraw).some((n) => liveStatuses[n.id]?.revenueReadAt),
      observed: asked.flatMap((n) => {
        const at = liveStatuses[n.id]?.vouchersReadAt ?? liveStatuses[n.id]?.checkedAt;
        return at ? [at] : [];
      }),
    };
  }, [nodes, liveStatuses, keep]);
  const removing = nodes.filter(n => n.removalStage);
  const feeBasis = summary?.feeBps === undefined ? t('Before fees') : t('Estimated after fee');
  const reporting = t('{read} of {total} nodes reporting', {read:now.asked,total:now.active});
  const oldest = now.observed.length ? Math.min(...now.observed) : undefined;
  const latest = now.observed.length ? Math.max(...now.observed) : undefined;
  const stamp = (at: number) => time.format(at) + ', ' + day.format(at);
  const readingCoverage = oldest && latest
    ? reporting + ' · ' + (oldest === latest ? t('Read {when}', { when: stamp(latest) })
      : t('Readings from {from} to {through}', { from: stamp(oldest), through: stamp(latest) }))
    : reporting;
  const voucherCaption = feeBasis + ' · ' + readingCoverage;
  const withdrawableNote = now.remembered ? t('Solana could not be read, last known value')
    : now.unread ?? (now.holding === 0 ? t('Nothing to withdraw yet.')
      : now.holding === 1 ? t('On {count} node', { count: now.holding }) : t('On {count} nodes', { count: now.holding }));
  const claimable = useMemo(() => claimableNodes(nodes, liveStatuses), [nodes, liveStatuses]);
  const claimTotal = withdrawableText(claimable, liveStatuses);

  const withdraw = async (targets: readonly DeployedNode[]) => {
    setBusy(true);
    try {
      if (await claimFrom(targets)) reload();
    } finally {
      setBusy(false);
    }
  };

  const refresh = () => {
    reload();
    setRefreshes((n) => n + 1);
    void refreshNodes();
    for (const n of nodes) void refreshStatus(n.id, true).catch((err: unknown) => console.warn('earnings: status read failed', n.id, err));
  };

  const exportCsv = async (what: EarningsExport = 'earnings', selectedNode?: string, search?: string, endAt = summary?.end) => {
    if (!summary) return;
    if (!wallet?.address) {
      navigate({ name: 'wallet-setup' });
      return;
    }
    const { walletEpoch } = useApp.getState();
    try {
      const res = await window.api.earnings.exportCsv(range, what, nodeId ?? selectedNode, search, endAt);
      if (useApp.getState().walletEpoch !== walletEpoch) return;
      if (res.ok) pushToast({ title: t('Earnings exported'), body: res.path, tone: 'success' });
      else if (!res.cancelled) pushToast({ title: t('Could not export the earnings'), body: res.error, tone: 'error' });
    } catch (err) {
      if (useApp.getState().walletEpoch === walletEpoch) pushToast({ title: t('Could not export the earnings'), body: (err as Error).message, tone: 'error' });
    }
  };

  const header = (
    <PageHeader toolbarOnly={!!onReportChange} title={onReportChange ? t('Earnings') : nodeId?(nodes[0]?.moniker??report?.moniker??nodeId):t('Earnings')} breadcrumb={nodeId?<><button className="er-link" onClick={()=>navigate({name:'earnings',tab:'nodes'})}>{t('Earnings')}</button>{rows.some(r=>r.nodeId===nodeId&&r.removedAt) && ' · '+t('Removed')}</>:undefined} right={<>
      {!onReportChange&&nodeId&&nodes.length>0&&<button className="btn btn-secondary" onClick={()=>navigate({name:'node-details',id:nodeId})}>{t('Open node')}</button>}
      <Segmented label={t('Time range')} value={tab==='history'&&historyView.dates?undefined:range} onChange={setRange} options={EARNINGS_RANGES.map((r) => [r, t(RANGE_LABEL[r])] as const)} />
      <button type="button" className="btn btn-secondary" onClick={refresh} title={t('Read the nodes and the chain again')}>
        <MIcon name="refresh" size={15} />{t('Refresh')}
      </button>
      <button type="button" className="btn btn-secondary" disabled={!summary} onClick={() => void exportCsv()} title={t('Save earnings per node per day as a CSV file')}>
        <MIcon name="download" size={15} />{t('Export CSV')}
      </button>
      {/* With no nodes the page's one main action is Deploy node. */}
      {nodes.length > 0 && (
        <button type="button" className="btn btn-primary" disabled={busy || claimable.length === 0} onClick={() => void withdraw(claimable)}
          title={claimable.length === 0 ? t('Nothing to withdraw yet.') : undefined}>
          <MIcon name={busy ? 'hourglass_top' : 'payments'} size={15} />
          {busy ? t('Withdrawing…') : nodeId ? t('Withdraw') : claimable.length ? t('Claim all ({totalClaimable})', { totalClaimable: claimTotal }) : t('Claim all')}
        </button>
      )}
    </>} />
  );

  const tabs = (
    <nav className="workspace-nav report-nav" aria-label={t('Earnings')}>{TABS.filter(name=>!nodeId||name!=='nodes').map(name=><button key={name} aria-current={tab===name?'page':undefined} onClick={()=>setTab(name)}>{t(({all:'Overview',nodes:'Nodes',p2p:'Direct payments',subscriptions:'Subscriptions',withdrawals:'Withdrawals',history:'History',details:'Details'})[name])}</button>)}</nav>
  );
  if (!summary) {
    return (
      <div className="er-page">
        {header}
        <div className="er-tabs">{tabs}</div>
        {state === 'error' ? (
          <div className="card">
            <div className="empty-state">
              <MIcon name="error" size={24} />
              <div className="empty-state-title">{t('The earnings could not be read')}</div>
              {error && <div className="empty-state-body">{t(error)}</div>}
              <button type="button" className="btn btn-secondary" onClick={reload}>{t('Retry')}</button>
            </div>
          </div>
        ) : (
          <>
            <Skeleton height={104} />
            <Skeleton height={320} />
            <Skeleton height={240} />
          </>
        )}
        {nodeId && state === 'error' && <NodeEarningsFacts nodeId={nodeId} />}
      </div>
    );
  }

  if (!nodeId && tab === 'all' && nodes.length === 0 && rows.length === 0 && payouts.length === 0 && !(summary.lifetime > 0)) {
    return (
      <div className="er-page">
        {header}
        <div className="er-tabs">{tabs}</div>
        <div className="card">
          <div className="empty-state">
            <span className="er-empty-icon"><MIcon name="paid" size={24} /></span>
            <div className="empty-state-title">{t('No earnings yet')}</div>
            <div className="empty-state-body">{t('Deploy a node to start earning tDVPN. What it earns is recorded here from its first payment.')}</div>
            <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'deploy-local' })}>{t('Deploy node')}</button>
          </div>
        </div>
      </div>
    );
  }

  const change = changeAgainst(summary.earned, summary.previousEarned);
  const comparison =
    change === undefined
      ? summary.previousEarned === 0 && summary.earned > 0
        ? t('Nothing in the period before')
        : summary.firstAt
          ? t('On record since {date}', { date: day.format(summary.firstAt) })
          : t('No reading yet')
      : Math.abs(change) < 0.005
        ? t('Same as the period before')
        : change > 0
          ? t('{change} more than the period before', { change: percent.format(change) })
          : t('{change} less than the period before', { change: percent.format(-change) });

  const withdrawals = summary.payouts === 1 ? t('{count} withdrawal', { count: 1 }) : t('{count} withdrawals', { count: summary.payouts });
  const stale = state === 'error' && (
    <p className="er-stale" role="status">
      <MIcon name="error" size={15} />
      <span>{summary.updatedAt ? t('The earnings could not be read again. These figures are from {when}.', { when: relativeTime(new Date(summary.updatedAt).toISOString()) }) : t('The earnings could not be read again. These figures may be old.')} {error && t(error)}</span>
      <button type="button" className="er-link" onClick={reload}>{t('Retry')}</button>
    </p>
  );
  if (tab === 'details') {
    return (
      <div className="er-page">
        {header}
        {tabs}
        {stale}
        <EarningsDetails rows={rows} summary={summary} nodeId={nodeId} payers={now.payers}
          comparison={comparison} uncollectedNote={voucherCaption} withdrawableNote={withdrawableNote} />
      </div>
    );
  }
  if (tab === 'withdrawals') {
    return (
      <div className="er-page">
        {header}
        {tabs}
        {stale}
        <RemovalBalances nodes={removing} statuses={liveStatuses} />
        <HistoryCard payouts={payouts} countLabel={withdrawals} onExport={what => void exportCsv(what)} />
      </div>
    );
  }
  if (tab==='history'||tab==='nodes') return <div className="er-page">{header}{tabs}{tab==='history'?<ReportHistory exportMonthly={()=>void exportCsv('months')} view={historyView} onChange={updateHistory} report="earnings" range={range} nodeId={nodeId} refresh={refreshes}/>:<NodesCard initial={report?.list} rows={rows} summary={summary} busy={busy} onWithdraw={n=>void withdraw([n])}/>}</div>;
  if (tab !== 'all') {
    const asked = now.asked > 0;
    return (
      <div className="er-page">
        {header}
        <div className="er-tabs">{tabs}</div>
        {tab === 'p2p' ? (
          <P2PTab nodeId={nodeId} key={range} range={range} refresh={refreshes} now={{ waiting: asked ? Math.max(0, now.waiting - now.leases) : undefined, payers: now.payers, coverage:readingCoverage, voucherCaption }} onExport={(what, node, search, endAt) => void exportCsv(what, node, search, endAt)} />
        ) : (
          <SubscriptionsTab nodeId={nodeId} key={range} range={range} refresh={refreshes} waiting={asked ? now.leases : undefined} voucherCaption={voucherCaption} onExport={(what, node, search, endAt) => void exportCsv(what, node, search, endAt)} />
        )}
      </div>
    );
  }

  return (
    <div className={nodeId ? 'er-page' : 'er-page report-overview-page'}>
      {header}
      <div className="er-tabs">{tabs}</div>

      {stale}

      <section className="er-strip report-summary" aria-label={t('Earnings summary')}>
        <Figure label={t('Earned')} value={fmtDVPNExact(summary.earned)} />
        <Figure label={t('Not collected yet')} value={now.asked > 0 ? fmtDVPNExact(now.waiting) : '—'} hint={voucherCaption} />
        <Figure label={t('Ready to withdraw')} value={nodes.length ? now.readyText + (now.remembered ? ' *' : '') : '—'} hint={withdrawableNote} />
        <Figure label={t('Withdrawn')} value={fmtDVPNExact(summary.paid)} />
      </section>

      <div className={nodeId ? 'er-grid' : 'er-grid report-overview-grid'}>
        <section className="card er-card" aria-labelledby="er-chart-title">
          <header className="card-header er-card-h">
            <h2 className="card-title" id="er-chart-title">{t('Earnings over time')}</h2>
            <Segmented label={t('Split the chart by')} value={split} onChange={setSplit}
              options={[['payment', t('Payment')], ['hosting', t('Hosting')], ['country', t('Country')], ['none', t('Total')]]} />
          </header>
          <div className="er-card-b">
            <EarningsChart summary={summary} note={summary.updatedAt ? t('Updated {when}', { when: relativeTime(new Date(summary.updatedAt).toISOString()) }) : undefined} />
          </div>
          <BusiestHours hours={summary.hours} />
        </section>
        <div className="card report-overview-side">
          <Breakdown rows={rows} summary={summary} by={breakdown} setBy={setBreakdown} />
          {!nodeId && (
            <ReportLeaders
              title={t('Top nodes')}
              viewAll={() => setTab('nodes')}
              rows={[...rows].sort((a, b) => b.earned - a.earned).slice(0, 5).map(r => ({
                id: r.nodeId,
                name: r.moniker,
                place: [r.country && countryName(r.country), place(r)].filter(Boolean).join(' · '),
                values: [
                  fmtDVPNExact(r.earned),
                  ...(['gb', 'hour'] as const).map(basis => {
                    const value = r.directBilling?.[basis] ?? 0;
                    const unmatched = Math.round((r.p2p - (r.directBilling?.gb ?? 0) - (r.directBilling?.hour ?? 0)) * 1e6) > 0;
                    return billingAmount(value, unmatched);
                  }),
                  fmtDVPNExact(r.subscription), r.readyText,
                ],
                open: () => navigate({ name: 'earnings', nodeId: r.nodeId, moniker: r.moniker, range, tab: 'all' }),
              }))}
            />
          )}
        </div>
      </div>

      {nodeId&&<><RecentDirectPayments key={range} nodeId={nodeId} range={range} refresh={refreshes} viewAll={()=>setTab('p2p')}/><NodePlans nodeId={nodeId} refresh={refreshes}/></>}
    </div>
  );
}
