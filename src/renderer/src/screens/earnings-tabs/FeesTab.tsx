import { useEffect, useState } from 'react';
import type { EarningsSummary, ReceiptFeeReport, ReceiptTotals } from '../../../../shared/types';
import { ReportExport } from '../../components/ReportExport';
import { numberFormat, t } from '../../i18n';
import { fmtTokenDetail } from '../../lib/format';
import { useApp } from '../../store/app';
import { Figure } from './parts';
import { ReceiptHistoryCheck } from './ReceiptHistoryCheck';
import { FeeBreakdown, feePercent } from './FeeBreakdown';

const count = numberFormat({});

/** Only read detail for an open Fees tab, at the same cutoff as the Earnings snapshot. */
export function useReceiptFeeReport(summary: EarningsSummary | null, nodeId?: string) {
  const walletEpoch = useApp(state => state.walletEpoch);
  const range = summary?.range;
  const end = summary?.end;
  const [retry, setRetry] = useState(0);
  const [reply, setReply] = useState<{ key: string; data: ReceiptFeeReport | null }>();
  const read = window.api.earnings.fees;
  const key = typeof read === 'function' && summary?.receipts ? JSON.stringify([walletEpoch, range, end, nodeId, retry]) : undefined;

  useEffect(() => {
    if (!key || range === undefined || end === undefined) return;
    let active = true;
    void Promise.resolve().then(() => read({ range, nodeId }, end)).then(
      data => { if (active) setReply({ key, data }); },
      (error: unknown) => {
        console.warn('receipt fee report could not be read', error);
        if (active) setReply({ key, data: null });
      },
    );
    return () => { active = false; };
  }, [key, range, end, nodeId, read]);

  const current = key && reply?.key === key ? reply : undefined;
  return { data: current?.data, loading: !!key && !current, retry: () => setRetry(value => value + 1) };
}

type FeeRead = ReturnType<typeof useReceiptFeeReport>;

export function FeesExport({ summary, nodeId, totals }: { summary: EarningsSummary | null; nodeId?: string; totals?: ReceiptTotals }) {
  const wallet = useApp((state) => state.wallet?.address);
  const receipts = totals ?? summary?.receipts;

  return (
    <ReportExport
      name={`recorded-fees-${nodeId ?? 'fleet'}-${summary?.range ?? ''}-${summary?.end ?? ''}`}
      disabled={!wallet || !receipts}
      compact={false}
      title={t('Export recorded fees')}
      table={() => {
        if (!summary || !receipts) return { columns: [], rows: [] };
        const reconciliation = summary.receiptReconciliation;
        return {
          columns: ['node_id', 'range', 'from_utc', 'through_exclusive_utc', 'paid_tdvpn', 'fee_tdvpn', 'net_tdvpn',
            'receipts', 'nodes_with_receipts', 'incomplete_logs_in_period', 'unavailable_undated_logs',
            'nodes_with_matching_recorded_totals', 'nodes_compared', 'effective_fee_rate_pct', 'current_protocol_fee_pct'],
          rows: [[
            nodeId ?? '', summary.range, summary.range === 'all' ? '' : new Date(summary.start).toISOString(),
            new Date(summary.end).toISOString(), receipts.paid, receipts.fee, receipts.net, receipts.count,
            receipts.nodes, receipts.gaps.inPeriod, receipts.gaps.undated, reconciliation?.matchedNodes ?? '',
            reconciliation?.nodes ?? '', receipts.paid > 0 ? (receipts.fee / receipts.paid) * 100 : '',
            summary.feeBps === undefined ? '' : summary.feeBps / 100,
          ]],
        };
      }}
    />
  );
}

export function FeesTab({ summary, nodeId, report, onPayment }: {
  summary: EarningsSummary;
  nodeId?: string;
  report: FeeRead;
  onPayment: (type: 'p2p' | 'subscriptions') => void;
}) {
  const walletEpoch = useApp((state) => state.walletEpoch);
  const receipts = report.data?.receipts ?? summary.receipts;
  const reconciliation = summary.receiptReconciliation;
  const title = t('Payment receipts');

  return (
    <>
      <section className="card er-card" aria-label={title}>
        <header className="card-header er-card-h"><h2 className="card-title">{title}</h2></header>
        {receipts ? (
          <>
            <div className="er-strip report-summary er-fee-figures">
              <Figure label={t('Paid')} value={receipts.count ? fmtTokenDetail(receipts.paid) : '—'} />
              <Figure label={t('Protocol fees')} value={receipts.count ? fmtTokenDetail(receipts.fee) : '—'} />
              <Figure label={t('Received')} value={receipts.count ? fmtTokenDetail(receipts.net) : '—'} />
            </div>
            {!receipts.count && <p className="er-none er-fee-empty">{t('No payment receipts were recorded in this period.')}</p>}
            <dl className="report-facts er-fee-coverage">
              <div><dt>{t('Payment receipts in period')}</dt><dd>{count.format(receipts.count)}</dd></div>
              <div><dt>{t('Nodes with receipts in period')}</dt><dd>{count.format(receipts.nodes)}</dd></div>
              <div><dt>{t('Effective fee rate')}</dt><dd>{receipts.paid > 0 ? feePercent.format(receipts.fee / receipts.paid) : '—'}</dd></div>
              <div><dt>{t('Current protocol fee')}</dt><dd>{summary.feeBps === undefined ? '—' : feePercent.format(summary.feeBps / 10_000)}</dd></div>
              {!!reconciliation?.nodes && (
                <div>
                  <dt>{t('Nodes with matching recorded totals')}</dt>
                  <dd>{count.format(reconciliation.matchedNodes)} / {count.format(reconciliation.nodes)}</dd>
                </div>
              )}
              {!!receipts.gaps.inPeriod && (
                <div className="er-fee-gap"><dt>{t('Incomplete transaction logs in period')}</dt><dd>{count.format(receipts.gaps.inPeriod)}</dd></div>
              )}
              {!!receipts.gaps.undated && (
                <div className="er-fee-gap"><dt>{t('Unavailable transaction logs without dates')}</dt><dd>{count.format(receipts.gaps.undated)}</dd></div>
              )}
            </dl>
          </>
        ) : <p className="er-none er-none-pad">{t('Payment receipts are unavailable.')}</p>}
      </section>
      {receipts && (
        <ReceiptHistoryCheck key={`${walletEpoch}:${nodeId ?? ''}:${summary.range}`} range={summary.range} end={summary.end} nodeId={nodeId} />
      )}
      <FeeBreakdown report={report.data} loading={report.loading} retry={report.retry}
        scope={{ range: summary.range, nodeId, end: summary.end }} onPayment={onPayment} />
    </>
  );
}
