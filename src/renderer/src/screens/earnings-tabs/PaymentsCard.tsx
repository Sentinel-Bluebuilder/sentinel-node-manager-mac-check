import { useEffect, useMemo, useState } from 'react';
import type { EarningsRange, PaymentsAnswer } from '../../../../shared/types';
import type { PaymentType } from '../../../../shared/payments';
import { MIcon } from '../../components/MIcon';
import { TablePager, usePager } from '../../components/TablePager';
import { fmtTokenDetail } from '../../lib/format';
import { dateFormat, t } from '../../i18n';
import { Address, TxLink } from './parts';

const day = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const time = dateFormat({ hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Every payment a node collected on chain, one row per payment: who paid, the fee, and what the node received. */
export function PaymentsCard({ type, answer, onExport,range,scopeId,viewAll }: {viewAll?:()=>void; range:EarningsRange; scopeId?:string; type: PaymentType; answer: PaymentsAnswer; onExport: (node?: string, search?: string, endAt?: number) => void }) {
  const [search, setSearch] = useState('');
  const [nodeId, setNodeId] = useState('');
  const names = useMemo(() => new Map((answer.nodes??answer.rows).map((r) => [r.nodeId, r.moniker])), [answer]);
  // A node that has no payment in a newly chosen range is no longer in the list.
  const only = names.has(nodeId) ? nodeId : '';
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return answer.rows.filter((r) => (!only || r.nodeId === only) && (!q || [r.moniker, r.payer ?? '', r.signature, r.position].some((v) => v.toLowerCase().includes(q))));
  }, [answer, only, search]);
  const remote=!viewAll && answer.total>answer.rows.length;
  const [reply,setReply]=useState<{key:string;answer?:PaymentsAnswer;failed?:boolean}>();
  const [retry,setRetry]=useState(0);
  const query=useMemo(()=>({range,type,nodeId:scopeId??(only||undefined),search:search.trim()}),[range,type,scopeId,only,search]);
  const queryKey = JSON.stringify([query, answer.end]);
  const total=remote?(reply?.key.startsWith(queryKey+'|')&&reply.answer?reply.answer.total:answer.total):shown.length;
  const pager = usePager(total, `earnings.${type}.pageSize`);
  const pageKey=queryKey+'|'+pager.rowStart+'|'+pager.pageSize;
  useEffect(()=>{
    if(!remote)return;
    let active=true;
    window.api.earnings.payments({ ...query, offset: pager.rowStart, limit: pager.pageSize }, answer.end).then(answer=>{
      if(active)setReply({key:pageKey,answer});
    },()=>{if(active)setReply({key:pageKey,failed:true})});
    return ()=>{active=false};
  },[query,remote,answer,pageKey,pager.rowStart,pager.pageSize,retry]);
  const visible=remote?(reply?.key===pageKey?reply.answer?.rows:undefined):shown.slice(pager.rowStart,pager.rowEnd);
  const title = type === 'p2p' ? t('Payments from users') : t('Payments from providers');
  return (
    <section className="card er-card" aria-label={title}>
      <header className="card-header er-card-h">
        <h2 className="card-title">{title}</h2>
        {viewAll?<button className="er-link" onClick={viewAll}>{t('View all payments')} ›</button>:<div className="er-tools">
          {names.size > 1 && (
            <select className="field-input er-select" value={only} onChange={(e) => {setNodeId(e.target.value);pager.setPage(0)}} aria-label={t('Filter by node')}>
              <option value="">{t('All nodes')}</option>
              {[...names].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
          <div className="act-search er-search">
            <span className="act-search-ic" aria-hidden><MIcon name="search" size={16} /></span>
            <input className="field-input" value={search} onChange={(e) => {setSearch(e.target.value);pager.setPage(0)}}
              placeholder={t('Search payments')} aria-label={t('Search payments')} />
            {search && (
              <button type="button" className="act-clear" onClick={() => setSearch('')} title={t('Clear search')} aria-label={t('Clear search')}>
                <MIcon name="close" size={14} />
              </button>
            )}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onExport(query.nodeId, query.search || undefined, answer.end)} disabled={!visible?.length}>
            <MIcon name="download" size={14} />{t('Export this table')}
          </button>
        </div>}
      </header>
      {!visible?(reply?.key===pageKey&&reply.failed?<button onClick={()=>setRetry(n=>n+1)}>{t('Retry')}</button>:<p className="er-none">{t('Loading…')}</p>):visible.length===0?(
        <p className="er-none er-none-pad">
          {answer.rows.length > 0 ? t('No payments match.') : type === 'p2p' ? t('No payment from a user was collected in this range.') : t('No payment from a provider was collected in this range.')}
        </p>
      ) : (
        <>
          <table className="tbl tbl-tall er-table er-payouts">
            <thead>
              <tr>
                <th scope="col" className="er-l">{t('Date & time')}</th>
                <th scope="col" className="er-l">{t('Node')}</th>
                <th scope="col" className="er-l">{type === 'p2p' ? t('User') : t('Provider')}</th>
                <th scope="col" className="er-r">{t('Paid')}</th>
                <th scope="col" className="er-r er-c-fee">{t('Fee')}</th>
                <th scope="col" className="er-r">{t('Received')}</th>
                <th scope="col" className="er-l">{t('Transaction')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id}>
                  <td className="er-l">
                    <details className="report-session"><summary><time dateTime={new Date(p.at).toISOString()}>
                      <span className="tbl-line">{day.format(p.at)}</span>
                      <span className="tbl-sub">{time.format(p.at)}</span>
                    </time></summary><dl>
                      <div><dt>{type==='p2p'?t('Channel'):t('Lease')}</dt><dd><Address address={p.position}/></dd></div>
                      <div><dt>{t('Fee')}</dt><dd>{fmtTokenDetail(p.fee)} tDVPN</dd></div>
                    </dl></details>
                  </td>
                  <td className="er-l"><span className="tbl-line er-name" title={p.moniker}>{p.moniker}</span></td>
                  <td className="er-l">{p.payer ? <Address address={p.payer} /> : '—'}</td>
                  <td className="er-r">{fmtTokenDetail(p.paid)}</td>
                  <td className="er-r er-c-fee">{fmtTokenDetail(p.fee)}</td>
                  <td className="er-r"><bdi dir="ltr" className="er-credit">+{fmtTokenDetail(p.net)}</bdi></td>
                  <td className="er-l"><TxLink hash={p.signature} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!viewAll&&<TablePager pager={pager} allowJump />}
        </>
      )}
    </section>
  );
}
