import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { EarningsRange, ReceiptAmounts, ReceiptFeeReport } from '../../../../shared/types';
import { barLabel, seriesColor } from '../../components/EarningsChart';
import { NodeReportLink } from '../../components/NodeReportLink';
import { ReportExport } from '../../components/ReportExport';
import { TablePager, usePager } from '../../components/TablePager';
import { dateFormat, numberFormat, t } from '../../i18n';
import { fmtTokenDetail } from '../../lib/format';
import { useApp } from '../../store/app';
import { Skeleton } from './parts';

type FeeScope = { range: EarningsRange; nodeId?: string; end: number };
type Payment = ReceiptFeeReport['keys'][number];
type OnPayment = (type: 'p2p' | 'subscriptions') => void;

const count = numberFormat({});
const axisAmount = numberFormat({ maximumSignificantDigits: 3 });
const clock = dateFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = dateFormat({ day: 'numeric', month: 'short' });
export const feePercent = numberFormat({ style: 'percent', maximumSignificantDigits: 4 });

function paymentName(type: Payment) {
  return type === 'p2p' ? t('Direct payments') : type === 'subscription' ? t('Subscriptions') : t('Unknown');
}

const totalsColumns = ['paid_tdvpn', 'fee_tdvpn', 'net_tdvpn', 'receipts', 'effective_fee_rate_pct', 'share_of_fees_pct'];
const totalFee = (values: readonly number[]) => values.reduce((sum, fee) => sum + Math.round(fee * 1_000_000), 0) / 1_000_000;

function tableValues(row: ReceiptAmounts, total: number) {
  return [row.paid, row.fee, row.net, row.count, row.paid > 0 ? row.fee / row.paid * 100 : '', total > 0 ? row.fee / total * 100 : ''];
}

function tableName(name: string, { range, nodeId, end }: FeeScope) {
  return `recorded-fees-${name}-${nodeId ?? 'fleet'}-${range}-${end}`;
}

function FeeColumns() {
  return <>
    <th scope="col" className="er-r">{t('Paid')}</th>
    <th scope="col" className="er-r">{t('Fee')}</th>
    <th scope="col" className="er-r">{t('Received')}</th>
    <th scope="col" className="er-r">{t('Receipts')}</th>
    <th scope="col" className="er-r">{t('Effective fee rate')}</th>
    <th scope="col" className="er-r">{t('Share of fees')}</th>
  </>;
}

function FeeCells({ row, total }: { row: ReceiptAmounts; total: number }) {
  return <>
    <td className="er-r">{fmtTokenDetail(row.paid)}</td>
    <td className="er-r er-fee-value">{fmtTokenDetail(row.fee)}</td>
    <td className="er-r">{fmtTokenDetail(row.net)}</td>
    <td className="er-r">{count.format(row.count)}</td>
    <td className="er-r">{row.paid > 0 ? feePercent.format(row.fee / row.paid) : '—'}</td>
    <td className="er-r">{total > 0 ? feePercent.format(row.fee / total) : '—'}</td>
  </>;
}

function FeeTrend({ report, scope }: { report: ReceiptFeeReport; scope: FeeScope }) {
  const { bars, keys, bucket } = report;
  const title = t('Recorded fees over time');
  const axisTime = bucket === 'hour' ? clock : day;
  const data = bars.map(bar => ({ ...bar, ...Object.fromEntries(keys.map((type, i) => [type, bar.values[i]])) }));
  return (
    <section className="card er-card er-fee-trend" aria-label={title}>
      <header className="card-header er-card-h">
        <h2 className="card-title">{title} <span className="er-unit">(tDVPN)</span></h2>
        <ReportExport name={tableName('trend', scope)} disabled={!bars.length} table={() => ({
          columns: ['bucket_start_utc', 'bucket_end_utc', 'fee_tdvpn', ...keys.map(key => `${key}_fee_tdvpn`)],
          rows: bars.map(bar => [new Date(bar.start).toISOString(), new Date(Math.min(bar.end, scope.end)).toISOString(), totalFee(bar.values), ...bar.values]),
        })} />
      </header>
      {report.receipts.fee > 0 ? (
        <div className="er-card-b">
          <div className="er-fee-plot" role="img" aria-label={title}>
            <ResponsiveContainer>
              <BarChart data={data} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="start" tickFormatter={value => axisTime.format(value)} minTickGap={28}
                  tick={{ fontSize: 11, fill: 'var(--text-dim)' }} tickLine={false} />
                <YAxis width={54} tickFormatter={value => axisAmount.format(value)}
                  tick={{ fontSize: 11, fill: 'var(--text-dim)' }} tickLine={false} axisLine={false} />
                <Tooltip isAnimationActive={false} cursor={{ fill: 'var(--bg-card-hover)' }} content={({ active, payload }) => {
                  const bar = payload?.[0]?.payload as ReceiptFeeReport['bars'][number] | undefined;
                  if (!active || !bar) return null;
                  return <div className="node-history-tooltip">
                    <strong>{fmtTokenDetail(totalFee(bar.values))} tDVPN</strong>
                    <span>{barLabel(bar, bucket)}</span>
                    {keys.map((type, i) => bar.values[i] > 0 && <span key={type}>{paymentName(type)} · {fmtTokenDetail(bar.values[i])}</span>)}
                  </div>;
                }} />
                {keys.map((type, i) => <Bar key={type} stackId="fees" dataKey={type} fill={seriesColor(i, type)} isAnimationActive={false} maxBarSize={30} />)}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="er-fee-legend">
            {keys.map((type, i) => <li key={type}><i aria-hidden style={{ background: seriesColor(i, type) }} />{paymentName(type)}</li>)}
          </ul>
        </div>
      ) : <p className="er-none er-none-pad">{t('No fees were recorded in this period.')}</p>}
    </section>
  );
}

function FeesByPayment({ report, scope, onPayment }: { report: ReceiptFeeReport; scope: FeeScope; onPayment: OnPayment }) {
  const title = t('Fees by payment type');
  const rows = report.keys.flatMap(type => report.byPayment.filter(row => row.type === type));
  return (
    <section className="card er-card" aria-label={title}>
      <header className="card-header er-card-h">
        <h2 className="card-title">{title} <span className="er-unit">(tDVPN)</span></h2>
        <ReportExport name={tableName('payment-type', scope)} disabled={!rows.length} table={() => ({
          columns: ['payment_type', ...totalsColumns],
          rows: rows.map(row => [row.type, ...tableValues(row, report.receipts.fee)]),
        })} />
      </header>
      <div className="report-scroll">
        <table className="tbl er-table er-fee-table">
          <thead><tr><th scope="col">{t('Payment')}</th><FeeColumns /></tr></thead>
          <tbody>{rows.map(row => (
            <tr key={row.type}>
              <th scope="row">
                {row.type === 'unknown' ? paymentName(row.type) : (
                  <button type="button" className="er-link" onClick={() => onPayment(row.type === 'p2p' ? 'p2p' : 'subscriptions')}>{paymentName(row.type)}</button>
                )}
              </th>
              <FeeCells row={row} total={report.receipts.fee} />
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function FeesByNode({ report, scope, search, onSearch }: {
  report: ReceiptFeeReport;
  scope: FeeScope;
  search: string;
  onSearch: (search: string) => void;
}) {
  const navigate = useApp(state => state.navigate);
  const needle = search.trim().toLocaleLowerCase();
  const rows = report.byNode.filter(row => [row.moniker, row.nodeId].some(text => text.toLocaleLowerCase().includes(needle)));
  const pager = usePager(rows.length, 'earnings.fees.pageSize');
  const title = t('Fees by node');
  return (
    <section className="card er-card" aria-label={title}>
      <header className="card-header er-card-h">
        <h2 className="card-title">{title} <span className="er-unit">(tDVPN)</span></h2>
        <div className="er-tools">
          <input className="field-input er-search" type="search" value={search} placeholder={t('Search nodes')} aria-label={t('Search nodes')}
            onChange={event => { onSearch(event.target.value); pager.setPage(0); }} />
          <ReportExport name={tableName('nodes', scope)} disabled={!rows.length} table={() => ({
            columns: ['node_id', 'node', ...totalsColumns, 'removed_at_utc'],
            rows: rows.map(row => [row.nodeId, row.moniker, ...tableValues(row, report.receipts.fee), row.removedAt === undefined ? '' : new Date(row.removedAt).toISOString()]),
          })} />
        </div>
      </header>
      {rows.length > 0 ? <>
        <div className="report-scroll">
          <table className="tbl er-table er-fee-table">
            <thead><tr><th scope="col">{t('Node')}</th><FeeColumns /></tr></thead>
            <tbody>{rows.slice(pager.rowStart, pager.rowEnd).map(row => (
              <tr key={row.nodeId}>
                <th scope="row">
                  <NodeReportLink name={row.moniker} label={t('Fees for {name}', { name: row.moniker })}
                    onOpen={() => navigate({ name: 'earnings', nodeId: row.nodeId, moniker: row.moniker, range: scope.range, tab: 'fees' })} />
                  {row.removedAt !== undefined && <small className="tbl-sub">{t('Removed')}</small>}
                </th>
                <FeeCells row={row} total={report.receipts.fee} />
              </tr>
            ))}</tbody>
          </table>
        </div>
        {pager.pageCount > 1 && <TablePager pager={pager} compact allowJump />}
      </> : <p className="er-none er-none-pad">{t('No nodes match.')}</p>}
    </section>
  );
}

export function FeeBreakdown({ report, loading, retry, scope, onPayment }: {
  report?: ReceiptFeeReport | null;
  loading: boolean;
  retry: () => void;
  scope: FeeScope;
  onPayment: OnPayment;
}) {
  const [nodeSearch, setNodeSearch] = useState('');
  if (report === null) return (
    <p className="er-stale" role="status">
      <span>{t('The fee breakdown could not be loaded.')}</span>
      <button type="button" className="er-link" onClick={retry}>{t('Retry')}</button>
    </p>
  );
  if (!report?.receipts.count) return loading ? <Skeleton height={240} /> : null;
  return (
    <div className="er-fee-analysis">
      <div className="er-fee-analysis-grid">
        <FeeTrend report={report} scope={scope} />
        <FeesByPayment report={report} scope={scope} onPayment={onPayment} />
      </div>
      {!scope.nodeId && <FeesByNode report={report} scope={scope} search={nodeSearch} onSearch={setNodeSearch} />}
    </div>
  );
}
