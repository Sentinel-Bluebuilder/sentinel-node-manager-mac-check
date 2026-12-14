import { filterProviders, subscriptionsForNode } from '../../../../shared/payments';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EarningsExport, EarningsRange } from '../../../../shared/types';
import type { LeaseRow, LeaseState, PlanRow, ProviderRow, SubscriptionsView } from '../../../../shared/payments';
import { TablePager, usePager } from '../../components/TablePager';
import { MIcon } from '../../components/MIcon';
import { useApp } from '../../store/app';
import { fmtDVPNExact, fmtTokenDetail, relativeTime, shortAddr } from '../../lib/format';
import { type Msg, dateFormat, msg, numberFormat, t } from '../../i18n';
import { PaymentsCard } from './PaymentsCard';
import { Address, ChartCard, Figure, ReadFailed, Segmented, Skeleton, StaleLine, UnsortedLine, useRead, useTypeSummary } from './parts';

/**
 * Subscriptions: which plans have which nodes, and what the providers behind them pay.
 *
 * Income belongs to the lease between a provider and a node, so a node that is in two plans of one
 * provider is paid once. Plans are listed with their nodes; amounts are only on the leases.
 */

const STATE: Record<LeaseState, { label: Msg; tone: string; why: Msg }> = {
  paying: { label: msg('Paying'), tone: 'chip-ok', why: msg('The provider pays this node by the hour.') },
  closing: { label: msg('Closing'), tone: 'chip-warn', why: msg('The provider is ending the lease, for example because the node was removed from its plans or its lease price went up. No more income is expected.') },
  unfunded: { label: msg('Out of funds'), tone: 'chip-warn', why: msg('The money in the lease is used up. It pays again when the provider adds more.') },
  'node-down': { label: msg('Node is down'), tone: 'chip-danger', why: msg('A node that is down is not counted as income. Start it again.') },
  ended: { label: msg('Ended'), tone: 'chip-muted', why: msg('The lease is closed. What it paid stays in your record.') },
};

const when = dateFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const inDays = numberFormat({ style: 'unit', unit: 'day', unitDisplay: 'long', maximumFractionDigits: 1 });
const inHours = numberFormat({ style: 'unit', unit: 'hour', unitDisplay: 'long', maximumFractionDigits: 1 });

/** "30 days", or hours for a plan shorter than a day. */
const period = (seconds: number): string => (seconds >= 86_400 ? inDays.format(seconds / 86_400) : inHours.format(seconds / 3600));

function StateChip({ state }: { state: LeaseState }) {
  return <span className={`chip ${STATE[state].tone}`} title={t(STATE[state].why)}>{t(STATE[state].label)}</span>;
}

function NodeButton({ id, name }: { id: string; name: string }) {
  const navigate = useApp((s) => s.navigate);
  const managed = useApp((s) => s.nodes.some((n) => n.id === id));
  return managed ? (
    <button type="button" className="tbl-line er-name er-name-open" title={name} aria-label={t('Open {moniker}', { moniker: name })} onClick={() => navigate({ name: 'node-details', id })}>{name}</button>
  ) : (
    <span className="tbl-line er-name" title={name}>{name}</span>
  );
}

const expected = (l: LeaseRow, amount: number) => (l.state === 'paying' ? fmtDVPNExact(amount) : fmtDVPNExact(0));

// ─── By plan ───

function PlansTable({ provider, names }: { provider: ProviderRow; names: ReadonlyMap<string, string> }) {
  const pager=usePager(provider.plans.length,'earnings.plans.pageSize');
  return (
    <><table className="tbl tbl-tall er-table">
      <thead>
        <tr>
          <th scope="col" className="er-l">{t('Plan')}</th>
          <th scope="col" className="er-l">{t('Subscribers pay the provider')}</th>
          <th scope="col" className="er-r">{t('Active subscribers')}</th>
          <th scope="col" className="er-l">{t('Your nodes in this plan')}</th>
        </tr>
      </thead>
      <tbody>
        {provider.plans.slice(pager.rowStart,pager.rowEnd).map((p: PlanRow) => (
          <tr key={p.address}>
            <td className="er-l">
              <Address address={p.address} />
              {!p.open && <span className="tbl-sub">{t('Closed to new subscribers')}</span>}
            </td>
            <td className="er-l">
              <span className="tbl-line">{fmtDVPNExact(p.price)} tDVPN</span>
              <span className="tbl-sub">{t('for {period}', { period: period(p.durationSeconds) })}{p.dataCapGb>0&&' · '+p.dataCapGb+' GB'}</span>
            </td>
            <td className="er-r">{p.subscribers ?? '—'}</td>
            <td className="er-l er-nodes">
              <ul className="er-tags">
                {p.nodeIds.map((id) => <li key={id}><NodeButton id={id} name={names.get(id) ?? id.slice(0, 8)} /></li>)}
              </ul>
            </td>
          </tr>
        ))}
      </tbody>
    </table>{pager.pageCount>1&&<TablePager pager={pager} compact allowJump/>}</>
  );
}

function LeasesTable({ leases }: { leases: readonly LeaseRow[] }) {
  const pager=usePager(leases.length,'earnings.leases.pageSize');
  return (
    <><table className="tbl tbl-tall er-table">
      <thead>
        <tr>
          <th scope="col" className="er-l">{t('Node the provider pays')}</th>
          <th scope="col" className="er-l">{t('Status')}</th>
          <th scope="col" className="er-r">{t('Per hour')}</th>
          <th scope="col" className="er-r">{t('Earned so far')}</th>
          <th scope="col" className="er-r">{t('Expected a day')}</th>
          <th scope="col" className="er-r">{t('Expected in 30 days')}</th>
          <th scope="col" className="er-r">{t('Funded until')}</th>
        </tr>
      </thead>
      <tbody>
        {leases.slice(pager.rowStart,pager.rowEnd).map((l) => (
          <tr key={l.address}>
            <td className="er-l"><NodeButton id={l.nodeId} name={l.moniker} /></td>
            <td className="er-l"><details className="report-session"><summary><StateChip state={l.state}/></summary>
              <dl><div><dt>{t('Lease')}</dt><dd><Address address={l.address}/></dd></div>
              <div><dt>{t('Opened')}</dt><dd>{when.format(l.openedAt)}</dd></div>
              <div><dt>{t('Rate source')}</dt><dd>{l.rateSource === 'unknown' ? t('Unknown') : l.rateSource === 'contract' ? t('Lease contract') : l.measured ? t('Payment receipts') : t('First observed node price')}
                {l.rateObservedAt && <small className="tbl-sub"><time dateTime={new Date(l.rateObservedAt).toISOString()}>{when.format(l.rateObservedAt)}</time></small>}</dd></div>
              <div><dt>{t('Remaining lease funding')}</dt><dd>{fmtTokenDetail(l.funded)} tDVPN</dd></div></dl></details></td>
            <td className="er-r" title={l.rateSource === 'unknown' ? t('Unreported') : l.rateSource === 'contract' ? t('Rate stored in the lease') : l.measured ? t('Estimated from payment receipts') : t('Node price when first observed')}>{l.rateSource === 'unknown' ? '—' : fmtTokenDetail(l.perHour)}</td>
            <td className="er-r er-strong">{fmtTokenDetail(l.earned)}</td>
            <td className="er-r">{expected(l, l.perDay)}</td>
            <td className="er-r er-strong">{expected(l, l.next30Days)}</td>
            <td className="er-r">
              {l.fundedUntil === undefined || l.state === 'ended' ? '—' : (
                <>
                  <span className="tbl-line">{when.format(l.fundedUntil)}</span>
                  <span className="tbl-sub">{t('{amount} tDVPN left', { amount: fmtDVPNExact(l.funded) })}</span>
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>{pager.pageCount>1&&<TablePager pager={pager} compact allowJump/>}</>
  );
}

function ProviderBlock({ provider, names, onIsolate }: { provider: ProviderRow; names: ReadonlyMap<string, string>; onIsolate?: () => void }) {
  const seen = provider.plans.reduce<number | undefined>((last, p) => (p.confirmedAt && (!last || p.confirmedAt > last) ? p.confirmedAt : last), undefined);
  const now = provider.leases.filter((l) => l.state !== 'ended');
  const nodes = new Set(now.filter((l) => l.state !== 'closing').map((l) => l.nodeId)).size;
  return (
    <section className="er-provider" aria-label={t('Provider {address}', { address: shortAddr(provider.address, 4, 4) })}>
      <header className="er-provider-h">
        <span className="er-provider-name">{t('Provider')} <Address address={provider.address} /></span>
        {onIsolate && <button type="button" className="btn btn-ghost btn-sm er-provider-only" onClick={onIsolate}>
          <MIcon name="filter_alt" size={14} />{t('Only this provider')}
        </button>}
        <span className="er-provider-count">{t('Plans: {plans}, your nodes: {nodes}', { plans: provider.plans.length, nodes })}</span>
        <span className="er-provider-sum">{t('Expected in 30 days')} <strong>{fmtDVPNExact(provider.next30Days)}</strong> tDVPN</span>
      </header>
      {provider.answered === false && now.length > 0 && (
        <p className="er-attention">
          <MIcon name="info" size={15} />
          <span>{seen
            ? t('The provider could not confirm its plans. They are shown as last seen {when}. The income is read from the chain.', { when: relativeTime(new Date(seen).toISOString()) })
            : t('The provider could not confirm its plans, so they are not shown. The income is read from the chain.')}</span>
        </p>
      )}
      {provider.plans.length > 0 && <PlansTable provider={provider} names={names} />}
      {provider.answered && provider.plans.length === 0 && now.length > 0 && <p className="er-attention">{t('The provider pays for your nodes but has them in no plan right now.')}</p>}
      <LeasesTable leases={provider.leases} />
    </section>
  );
}

// ─── By node ───

function ByNode({ providers, names, nodeId }: { nodeId?:string; providers: ProviderRow[]; names: ReadonlyMap<string, string> }) {
  const rows = useMemo(() => {
    const out = new Map<string, { id: string; leases: LeaseRow[]; plans: PlanRow[] }>();
    for (const p of providers) {
      for (const l of p.leases) {
        const row = out.get(l.nodeId) ?? { id: l.nodeId, leases: [], plans: [] };
        row.leases.push(l);
        out.set(l.nodeId, row);
      }
      for (const plan of p.plans) for (const id of plan.nodeIds) {
        if(nodeId && id!==nodeId) continue;
        const row=out.get(id)??{id,leases:[],plans:[]};
        row.plans.push(plan);
        out.set(id,row);
      }
    }
    return [...out.values()].sort((a, b) => (names.get(a.id) ?? '').localeCompare(names.get(b.id) ?? ''));
  }, [providers, names,nodeId]);
  const sum = (leases: readonly LeaseRow[], key: 'earned' | 'next30Days') => leases.reduce((s, l) => s + l[key], 0);
  const pager=usePager(rows.length,'earnings.leasedNodes.pageSize');
  return (
    <><table className="tbl tbl-tall er-table">
      <thead>
        <tr>
          <th scope="col" className="er-l">{t('Node')}</th>
          <th scope="col" className="er-l">{t('In these plans')}</th>
          <th scope="col" className="er-l">{t('Paid by provider')}</th>
          <th scope="col" className="er-r">{t('Earned so far')}</th>
          <th scope="col" className="er-r">{t('Expected in 30 days')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.slice(pager.rowStart,pager.rowEnd).map((r) => (
          <tr key={r.id}>
            <td className="er-l"><NodeButton id={r.id} name={names.get(r.id) ?? r.id.slice(0, 8)} /></td>
            <td className="er-l er-nodes">
              {r.plans.length ? <ul className="er-tags">{r.plans.map((p) => <li key={p.address}><Address address={p.address} copy={false} /></li>)}</ul> : '—'}
            </td>
            <td className="er-l er-nodes">
              <ul className="er-stack">
                {r.leases.map((l) => <li key={l.address}><Address address={l.provider} copy={false} /> <StateChip state={l.state} /></li>)}
              </ul>
            </td>
            <td className="er-r er-strong">{fmtDVPNExact(sum(r.leases, 'earned'))}</td>
            <td className="er-r er-strong">{fmtDVPNExact(sum(r.leases, 'next30Days'))}</td>
          </tr>
        ))}
      </tbody>
    </table>{pager.pageCount>1&&<TablePager pager={pager} compact allowJump/>}</>
  );
}

/** Nodes nobody leases: what a provider needs to add them, and what that would bring. */
function Unleased({ view, keep }: { view: SubscriptionsView; keep?: number }) {
  const pager=usePager(view.unleased.length,'earnings.unleased.pageSize');
  return (
    <section className="card er-card" aria-labelledby="er-unleased-title">
      <header className="card-header er-card-h"><h2 className="card-title" id="er-unleased-title">{t('Nodes without a provider lease')}</h2></header>
      <p className="er-attention">{t('To earn from subscriptions, give a provider the address of your node. The provider adds it to a plan and pays your lease price every hour.')}</p>
      <table className="tbl tbl-tall er-table">
        <thead>
          <tr>
            <th scope="col" className="er-l">{t('Node')}</th>
            <th scope="col" className="er-l">{t('Address for the provider')}</th>
            <th scope="col" className="er-r">{t('Lease price per hour')}</th>
            <th scope="col" className="er-r">{t('Would bring in 30 days')}</th>
          </tr>
        </thead>
        <tbody>
          {view.unleased.slice(pager.rowStart,pager.rowEnd).map((n) => (
            <tr key={n.nodeId}>
              <td className="er-l"><NodeButton id={n.nodeId} name={n.moniker} /></td>
              <td className="er-l"><Address address={n.address} /></td>
              <td className="er-r">{fmtDVPNExact(n.perHour)}</td>
              <td className="er-r">{keep===undefined?'—':fmtDVPNExact(n.perHour * 720 * keep)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pager.pageCount>1&&<TablePager pager={pager} compact allowJump/>}
    </section>
  );
}

// ─── The tab ───

type View = 'plan' | 'node';

export function SubscriptionsTab({ range, nodeId, refresh, waiting, voucherCaption, onExport }: { range: EarningsRange; nodeId?:string; refresh: number; waiting?: number; voucherCaption?:string; onExport: (what: EarningsExport, node?: string, search?: string, endAt?: number) => void }) {
  const [section,setSection]=useState<'leases'|'payments'>('leases');
  const [by, setBy] = useState<View>('plan');
  const [search, setSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const nodes = useApp((s) => s.nodes);
  const summary = useTypeSummary('subscription', range, refresh,nodeId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a Refresh click must read again
  const payments = useRead(useCallback(() => window.api.earnings.payments({ range, type: 'subscription', ...(nodeId?{nodeId}:{}) }), [range, refresh,nodeId]));
  // A Refresh click reads the chain again even if that was done a moment ago; the minute timer does not.
  const forced = useRef(refresh);
  const view = useRead(useCallback(() => {
    const force = forced.current !== refresh;
    forced.current = refresh;
    return window.api.earnings.subscriptions(force).then(view=>nodeId?subscriptionsForNode(view,nodeId):view);
  }, [refresh,nodeId]));
  const providers = useMemo(() => filterProviders(view.data?.providers ?? [], search), [view.data, search]);
  const providerPager = usePager(providers.length, 'earnings.providers.pageSize');
  function changeSearch(value: string) {
    providerPager.setPage(0);
    setSearch(value);
  }
  function clearSearch() {
    changeSearch('');
    searchInput.current?.focus();
  }
  const { reload } = view;
  // The answer can be what is on record while the chain is still being read: look again soon.
  const reading = view.data?.reading;
  useEffect(() => {
    if (!reading) return undefined;
    const soon = window.setTimeout(reload, 4000);
    return () => window.clearTimeout(soon);
  }, [reading, reload, view.data]);
  const names = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of view.data?.providers ?? []) for (const l of p.leases) out.set(l.nodeId, l.moniker);
    for (const n of nodes) out.set(n.id, n.moniker || n.name);
    return out;
  }, [view.data, nodes]);
  const retry = () => {
    summary.reload();
    payments.reload();
    view.reload();
  };
  const sections=<Segmented label={t('Subscriptions')} value={section} onChange={setSection} options={[['leases',t('Provider leases')],['payments',t('Subscription payments')]]}/>;
  const paymentsTable=payments.data
    ? <PaymentsCard range={range} scopeId={nodeId} type="subscription" answer={payments.data} onExport={(node, search, endAt) => onExport('subscription', node, search, endAt)}/>
    : !payments.failed&&<Skeleton height={180}/>;
  if (!summary.data || !view.data) {
    if (summary.failed || view.failed) return <>{sections}<ReadFailed onRetry={retry} error={summary.error ?? view.error}/>{section==='payments'&&paymentsTable}</>;
    return <><Skeleton height={104} /><Skeleton height={320} /><Skeleton height={240} /></>;
  }
  const s = summary.data;
  const v = view.data;
  const feeBasis = v.feeBps === undefined ? t('Before fees') : t('Estimated after fee');
  const forecast = v.paying === 0 ? t('No provider is paying now')
    : v.paying === 1 ? t('If {count} lease keeps paying', { count: v.paying })
    : t('If {count} leases keep paying', { count: v.paying });
  const readWhen = v.readAt ? relativeTime(new Date(v.readAt).toISOString()) : undefined;
  return (
    <>
      {v.stale ? (
        <StaleLine text={readWhen ? t('Solana could not be read now. Plans and leases are from {when}.', { when: readWhen }) : t('Solana could not be read, so plans and leases are missing.')} onRetry={retry} />
      ) : (summary.failed || view.failed) && <StaleLine text={t('The earnings could not be read again. These figures may be old.')} onRetry={retry} error={summary.error ?? view.error} />}
      <section className="er-strip report-summary" aria-label={t('Subscriptions summary')}>
        <Figure label={t('Earned')} value={fmtDVPNExact(s.earned)} hint={t('Paid by providers, after the fee')} />
        <Figure label={t('Not collected yet')} value={waiting === undefined ? '—' : fmtDVPNExact(waiting)} hint={voucherCaption ?? t('Paid by providers, still at the nodes')} />
        <Figure label={t('Expected in 30 days')} value={fmtDVPNExact(v.next30Days)} hint={forecast + ' · ' + feeBasis} />
        <Figure label={t('Remaining lease funding')} value={fmtDVPNExact(v.funded)} hint={feeBasis} />
      </section>
      {s.byType.unsorted > 0 && <UnsortedLine amount={fmtDVPNExact(s.byType.unsorted)} />}

      {sections}
      {section==='leases'&&<><section className="card er-card" aria-labelledby="er-plans-title">
        <header className="card-header er-card-h">
          <h2 className="card-title" id="er-plans-title">{t('Plans with your nodes')}</h2>
          <div className="er-tools">
            {v.providers.length > 0 && <div className="act-search er-provider-search">
              <span className="act-search-ic" aria-hidden="true"><MIcon name="search" size={16} /></span>
              <input ref={searchInput} className="field-input" value={search} spellCheck={false}
                placeholder={t('Search provider, plan or node')} aria-label={t('Search provider, plan or node')}
                onChange={event => changeSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') clearSearch(); }} />
              {search && <button type="button" className="act-clear" aria-label={t('Clear search')} onClick={clearSearch}><MIcon name="close" size={14} /></button>}
            </div>}
            <Segmented label={t('Group plans by')} value={by} onChange={setBy} options={[['plan', t('Provider')], ['node', t('By node')]]} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onExport('leases', nodeId, search.trim() || undefined)} disabled={providers.length === 0}>
              <MIcon name="download" size={14} />{t('Export this table')}
            </button>
          </div>
        </header>
        <p className="er-attention">
          <MIcon name="info" size={15} />
          <span>{t('Providers pay your node per hour, once, however many of their plans have it. Subscribers pay the provider.')}</span>
        </p>
        {v.providers.length === 0 ? (
          <div className="empty-state">
            <span className="er-empty-icon"><MIcon name="group" size={24} /></span>
            <div className="empty-state-title">{v.reading && !v.readAt ? t('Reading the plans from Solana…') : t('Your nodes are in no subscription plan')}</div>
            <div className="empty-state-body">{t('A provider sells plans to subscribers and pays the nodes in them. Once a provider adds your node, the plan and its income show up here.')}</div>
          </div>
        ) : providers.length === 0 ? <p className="er-none er-none-pad" role="status">{t('No matching providers')}</p>
          : by === 'node' ? <ByNode key={search.trim()} providers={providers} names={names} nodeId={nodeId} />
          : <>{providers.slice(providerPager.rowStart, providerPager.rowEnd).map(p =>
            <ProviderBlock key={p.address} provider={p} names={names} onIsolate={providers.length > 1 ? () => {
              changeSearch(p.address);
              searchInput.current?.focus();
            } : undefined} />
          )}{providerPager.pageCount > 1 && <TablePager pager={providerPager} compact allowJump />}</>}
      </section>

      {!search.trim() && v.unleased.length > 0 && <Unleased view={v} keep={s.feeBps === undefined ? undefined : 1 - s.feeBps / 10_000} />}
      </>}
      {section==='payments'&&<>
      {(s.earned > 0 || v.providers.length > 0) && <ChartCard title={t('Subscription earnings over time')} summary={s} />}
      {payments.failed&&<ReadFailed onRetry={payments.reload} error={payments.error}/>}
      {paymentsTable}
      </>}
    </>
  );
}
