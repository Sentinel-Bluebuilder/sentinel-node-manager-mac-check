import { t } from '../i18n';
import { CountryFlag } from './CountryFlag';

interface Props {
  title: string;
  rows: Array<{ id: string; name: string; country?: string; place: string; values: string[]; open: () => void }>;
  viewAll: () => void;
}
export function ReportLeaders({ title, rows, viewAll }: Props) {
  return (
    <section className="er-card report-top-nodes" aria-label={title}>
      <header className="card-header er-card-h">
        <h2 className="card-title">{title} <small className="er-unit">(tDVPN)</small></h2>
        <button className="er-link" onClick={viewAll}>
          {t('View all nodes')} ›
        </button>
      </header>
      {rows.length ? (
        <div className="report-top-scroll">
          <table className="er-leaders" aria-label={`${title} (tDVPN)`}>
            <colgroup><col className="er-leader-node" /><col /></colgroup>
            <colgroup span={2} />
            <colgroup span={2} />
            <thead>
              <tr>
                <th rowSpan={2} scope="col">{t('Node')}</th>
                <th rowSpan={2} scope="col" aria-sort="descending">{t('Earned')}</th>
                <th colSpan={2} scope="colgroup" title={t('Direct payments')}>P2P</th>
                <th rowSpan={2} scope="col" title={t('Subscriptions')}>{t('Leases')}</th>
                <th rowSpan={2} scope="col" title={t('Ready to withdraw')}>{t('Ready')}</th>
              </tr>
              <tr>
                <th scope="col">{t('Per GB')}</th>
                <th scope="col">{t('Per hour')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="er-open" onClick={r.open}>
                  <th scope="row">
                    <button
                      className="er-name er-name-open"
                      title={[r.name, r.place].filter(Boolean).join(' · ')}
                      onClick={(e) => {
                        e.stopPropagation();
                        r.open();
                      }}
                    >
                      {r.country && <CountryFlag code={r.country} />}
                      <span className="tbl-line">{r.name}</span>
                    </button>
                  </th>
                  {r.values.map((v, i) => (
                    <td key={i} title={v}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="er-none er-none-pad">{t('No nodes match.')}</p>
      )}
    </section>
  );
}
