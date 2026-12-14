import { useEffect, useRef, useState } from 'react';
import type { EarningsRange, ReceiptCheckProgress, ReceiptVerification, ReceiptVerificationNode } from '../../../../shared/types';
import { ReportExport } from '../../components/ReportExport';
import { TablePager, usePager } from '../../components/TablePager';
import { dateFormat, msg, numberFormat, t } from '../../i18n';
import { fmtTokenDetail } from '../../lib/format';
import { useApp } from '../../store/app';

const dateTime = dateFormat({ dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const count = numberFormat({});
const status = {
  checked: msg('History checked'),
  unlinked: msg('Node address unavailable'),
  'opening-missing': msg('Start of history unverified'),
  'logs-missing': msg('Transaction logs incomplete'),
  'rpc-unavailable': msg('Transaction history unavailable'),
} satisfies Record<ReceiptVerificationNode['history'], ReturnType<typeof msg>>;

const hasFeeReading = (node: ReceiptVerificationNode) =>
  node.history === 'checked' || node.matched > 0 || node.chainOnly > 0 || node.different > 0;

export function ReceiptHistoryCheck({ range, end, nodeId }: { range: EarningsRange; end: number; nodeId?: string }) {
  const wallet = useApp((state) => state.wallet?.address);
  const request = useRef<string>();
  const [progress, setProgress] = useState<ReceiptCheckProgress>();
  const [result, setResult] = useState<ReceiptVerification>();
  const [failed, setFailed] = useState(false);
  const page = usePager(result?.nodes.length ?? 0, 'earnings.receiptCheck.pageSize');
  const api = window.api.earnings;

  function cancel(id: string) {
    void api.cancelReceiptCheck(id).catch((error: unknown) => console.warn('receipt check could not be stopped', error));
  }

  useEffect(() => {
    const unsubscribe = api.onReceiptCheckProgress?.(({ id, ...current }) => {
      if (request.current === id) setProgress(current);
    });
    return () => {
      unsubscribe?.();
      const id = request.current;
      request.current = undefined;
      if (id) cancel(id);
    };
  }, [api]);

  async function start() {
    if (!wallet || request.current) return;
    const id = crypto.randomUUID();
    const { walletEpoch } = useApp.getState();
    request.current = id;
    setResult(undefined);
    setFailed(false);
    setProgress({ checked: 0, total: 0 });
    try {
      const answer = await api.verifyReceipts({ range, nodeId }, end, id, wallet);
      if (request.current !== id || useApp.getState().walletEpoch !== walletEpoch) return;
      if (answer) setResult(answer);
      else setFailed(true);
    } catch {
      if (request.current === id && useApp.getState().walletEpoch === walletEpoch) setFailed(true);
    } finally {
      if (request.current === id) {
        request.current = undefined;
        setProgress(undefined);
      }
    }
  }

  function stop() {
    const id = request.current;
    if (!id) return;
    request.current = undefined;
    setProgress(undefined);
    cancel(id);
  }

  const checked = result?.nodes.filter((node) => node.history === 'checked').length ?? 0;
  const discrepancies = result?.nodes.reduce((sum, node) => sum + node.chainOnly + node.recordOnly + node.different, 0) ?? 0;
  const hasIssues = !!result && (checked !== result.nodes.length || discrepancies > 0);
  const checkedFees = result?.nodes.some(hasFeeReading) ? result.nodes.reduce((sum, node) => sum + node.fees, 0) : undefined;
  const stamp = (at: number) => dateTime.format(at);

  return (
    <section className="card er-card er-receipt-check" aria-label={t('Historical fee coverage')}>
      <header className="card-header er-card-h">
        <div>
          <h2 className="card-title">{t('Historical fee coverage')}</h2>
          {progress ? <p role="status">{progress.total
            ? t('Checking node {count} of {total}', { count: count.format(Math.min(progress.checked + 1, progress.total)), total: count.format(progress.total) })
            : t('Checking receipt history…')}
            {progress.transactions && <small className="tbl-sub">{t('{read} of {total} transaction logs checked', {
              read: count.format(progress.transactions.read), total: count.format(progress.transactions.total),
            })}</small>}
          </p>
            : failed ? <p role="status">{t('Receipt history could not be checked. Try again.')}</p>
              : !result && <p>{t('Recorded receipts only. Full history is unverified.')}</p>}
        </div>
        {progress
          ? <button type="button" className="btn btn-secondary btn-sm" onClick={stop}>{t('Stop check')}</button>
          : <button type="button" className="btn btn-secondary btn-sm" disabled={!wallet} onClick={() => void start()}>{t('Check receipt history')}</button>}
      </header>
      {result && <div className="er-receipt-results">
        <p role="status">{!result.nodes.length ? t('No nodes to check')
          : hasIssues ? t('Review incomplete histories and receipt differences below.')
            : t('All receipts returned for this period match the ledger.')}</p>
        <p>{result.from
          ? t('{from} to {through} UTC', { from: stamp(result.from), through: stamp(result.through) })
          : t('All time through {through} UTC', { through: stamp(result.through) })}</p>
        {!!result.nodes.length && <>
          <dl className="report-facts">
            <div><dt>{t('Nodes with history checked')}</dt><dd>{count.format(checked)} / {count.format(result.nodes.length)}</dd></div>
            <div><dt>{t('Fees in checked transactions')}</dt><dd>{checkedFees === undefined ? '—' : fmtTokenDetail(checkedFees / 1_000_000) + ' tDVPN'}</dd></div>
          </dl>
          <details open={hasIssues}>
            <summary>{t('View results by node')}</summary>
            <ReportExport name={`receipt-check-${nodeId ?? 'fleet'}-${result.through}`} disabled={false} table={() => ({
              columns: ['node_id', 'node', 'from_utc', 'through_exclusive_utc', 'history', 'unreadable_logs', 'matched', 'missing_from_ledger', 'not_confirmed', 'different', 'fee_base_units'],
              rows: result.nodes.map((node) => [node.nodeId, node.name, new Date(result.from).toISOString(), new Date(result.through).toISOString(), node.history, node.unreadable, node.matched, node.chainOnly, node.recordOnly, node.different, node.fees]),
            })} />
            <div className="report-scroll">
              <table className="tbl er-table">
                <thead><tr>
                  <th scope="col">{t('Node')}</th>
                  <th scope="col">{t('History')}</th>
                  <th scope="col" className="er-r">{t('Matching receipts')}</th>
                  <th scope="col" className="er-r">{t('Missing from ledger')}</th>
                  <th scope="col" className="er-r">{t('Stored receipts not confirmed')}</th>
                  <th scope="col" className="er-r">{t('Different receipts')}</th>
                  <th scope="col" className="er-r">{t('Fee')} <span className="er-unit">(tDVPN)</span></th>
                </tr></thead>
                <tbody>{result.nodes.slice(page.rowStart, page.rowEnd).map((node) => (
                  <tr key={node.nodeId}>
                    <th scope="row">{node.name}</th>
                    <td>{t(status[node.history])}{!!node.unreadable && <small className="tbl-sub">
                      {t('Unreadable transactions')} {count.format(node.unreadable)}
                    </small>}</td>
                    <td className="er-r">{count.format(node.matched)}</td>
                    <td className="er-r">{count.format(node.chainOnly)}</td>
                    <td className="er-r">{count.format(node.recordOnly)}</td>
                    <td className="er-r">{count.format(node.different)}</td>
                    <td className="er-r">{hasFeeReading(node) ? fmtTokenDetail(node.fees / 1_000_000) : '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {page.pageCount > 1 && <TablePager pager={page} compact allowJump />}
          </details>
        </>}
      </div>}
    </section>
  );
}
