import { useCallback } from 'react';
import type { EarningsExport, EarningsRange } from '../../../../shared/types';
import { fmtDVPNExact } from '../../lib/format';
import { t } from '../../i18n';
import { PaymentsCard } from './PaymentsCard';
import { ChartCard, Figure, ReadFailed, Skeleton, StaleLine, UnsortedLine, useRead, useTypeSummary } from './parts';

/** What is at the nodes now, after the fee; undefined when no node could be asked. */
export interface NowFigures {
  waiting?: number;
  payers?: number;
  coverage?: string;
  voucherCaption?: string;
}

export function RecentDirectPayments({nodeId,range,refresh,viewAll}:{nodeId:string;range:EarningsRange;refresh:number;viewAll:()=>void}) {
  const read=useRead(useCallback(()=>window.api.earnings.payments({nodeId,range,type:'p2p',limit:5}),[nodeId,range,refresh]));
  if(!read.data) return read.failed?<ReadFailed onRetry={read.reload} error={read.error}/>:<Skeleton height={120}/>;
  return <>{read.failed&&<StaleLine text={t('The earnings could not be read again. These figures may be old.')} onRetry={read.reload} error={read.error}/>}
    <PaymentsCard type="p2p" scopeId={nodeId} range={range} answer={read.data} viewAll={viewAll} onExport={viewAll}/></>;
}

/** P2P payments: money users paid the nodes directly, payment by payment. */
export function P2PTab({ range, nodeId, refresh, now, onExport }: { range: EarningsRange; nodeId?:string; refresh: number; now: NowFigures; onExport: (what: EarningsExport, node?: string, search?: string, endAt?: number) => void }) {
  const summary = useTypeSummary('p2p', range, refresh,nodeId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a Refresh click must read again
  const payments = useRead(useCallback(() => window.api.earnings.payments({ range, type: 'p2p', ...(nodeId?{nodeId}:{}) }), [range, refresh,nodeId]));
  const retry = () => {
    summary.reload();
    payments.reload();
  };
  if (!summary.data || !payments.data) {
    if (summary.failed || payments.failed) return <ReadFailed onRetry={retry} error={summary.error ?? payments.error} />;
    return <><Skeleton height={104} /><Skeleton height={240} /><Skeleton height={240} /></>;
  }
  const s = summary.data;
  const { total } = payments.data;
  return (
    <>
      {(summary.failed || payments.failed) && <StaleLine text={t('The earnings could not be read again. These figures may be old.')} onRetry={retry} error={summary.error ?? payments.error} />}
      <section className="er-strip report-summary" aria-label={t('P2P payments summary')}>
        <Figure label={t('Earned')} value={fmtDVPNExact(s.earned)} hint={t('Paid by users, after the fee')} />
        <Figure label={t('Not collected yet')} value={now.waiting === undefined ? '—' : fmtDVPNExact(now.waiting)} hint={now.voucherCaption ?? t('Paid by users, still at the nodes')} />
        <Figure label={t('Payments')} unit={null} value={String(total)} hint={t('Collected in this range')} />
        <Figure label={t('Users')} unit={null} value={now.payers === undefined ? '—' : String(now.payers)} hint={[t('With an open payment channel'), now.coverage].filter(Boolean).join(' · ')} />
      </section>
      {s.byType.unsorted > 0 && <UnsortedLine amount={fmtDVPNExact(s.byType.unsorted)} />}
      <ChartCard title={t('P2P earnings over time')} summary={s} />
      <PaymentsCard range={range} scopeId={nodeId} type="p2p" answer={payments.data} onExport={(node, search, endAt) => onExport('p2p', node, search, endAt)} />
    </>
  );
}
