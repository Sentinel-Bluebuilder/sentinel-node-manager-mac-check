import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { EarningsRange, EarningsSummary } from '../../../../shared/types';
import type { PaymentType } from '../../../../shared/payments';
import { MIcon } from '../../components/MIcon';
import { EarningsChart } from '../../components/EarningsChart';
import { relativeTime, shortAddr } from '../../lib/format';
import { t } from '../../i18n';

// ─── Parts shared by the tabs of the Earnings page ───

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T|undefined; options: ReadonlyArray<readonly [T, string, number?]>; onChange: (v: T) => void }) {
  return (
    <div className="nd-hosting" role="group" aria-label={label}>
      {options.map(([key, text, count]) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {text}
          {count !== undefined && <span>{count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Figure({ label, value, caption, hint, unit = 'tDVPN' }: { label: string; value: string; caption?: ReactNode; hint?: string; unit?: string | null }) {
  return (
    <div className="er-kpi">
      <div className="er-label">
        {label}{unit && <> <span className="er-unit">({unit})</span></>}
      </div>
      <div className="er-figure" title={hint}>{value}</div>
      {caption != null && <div className="er-caption">{caption}</div>}
    </div>
  );
}

export function Skeleton({ height }: { height: number }) {
  return <div className="er-skeleton" style={{ height }} aria-hidden />;
}

/** Copies an address or a signature; the tick shows for a moment. */
export function CopyButton({ text, title, label }: { text: string; title: string; label: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      (err: unknown) => console.warn('earnings: copy failed', err),
    );
  };
  return (
    <button type="button" className="er-copy" onClick={copy} title={copied ? t('Copied') : title} aria-label={label}>
      <MIcon name={copied ? 'check' : 'content_copy'} size={13} />
    </button>
  );
}

/** A transaction: opens the explorer, and can be copied. */
export function TxLink({ hash }: { hash: string }) {
  const short = shortAddr(hash, 5, 4);
  return (
    <span className="er-tx-cell">
      <a className="er-tx" title={hash} href={`https://explorer.solana.com/tx/${encodeURIComponent(hash)}?cluster=devnet`} target="_blank" rel="noreferrer"
        aria-label={t('View transaction {hash} on Solana Explorer', { hash: short })}>
        <span>{short}</span><MIcon name="open_in_new" size={13} />
      </a>
      <CopyButton text={hash} title={t('Copy the transaction signature')} label={t('Copy transaction signature {hash}', { hash: short })} />
    </span>
  );
}

/** An account on chain: opens the explorer, and can be copied. */
export function Address({ address, copy = true }: { address: string; copy?: boolean }) {
  const short = shortAddr(address, 4, 4);
  return (
    <span className="er-tx-cell">
      <a className="er-tx" title={address} href={`https://explorer.solana.com/address/${encodeURIComponent(address)}?cluster=devnet`} target="_blank" rel="noreferrer"
        aria-label={t('View {address} on Solana Explorer', { address: short })}>
        <span>{short}</span>
      </a>
      {copy && <CopyButton text={address} title={t('Copy the address')} label={t('Copy address {address}', { address: short })} />}
    </span>
  );
}

// ─── Reading ───

export interface Read<T> {
  data: T | null;
  failed: boolean;
  error?: string;
  reload: () => void;
}

/** Reads now, once a minute, and after changes. The last answer stays on screen while the next one loads. `read` must be stable. */
export function useRead<T>(read: () => Promise<T>): Read<T> {
  const [state, setState] = useState<Omit<Read<T>, 'reload'>>({ data: null, failed: false });
  const request = useRef(0);
  const reload = useCallback(() => {
    const mine = ++request.current;
    Promise.resolve()
      .then(read)
      .then(
        (data) => {
          if (mine === request.current) setState({ data, failed: false });
        },
        (err: unknown) => {
          console.warn('earnings: read failed', err);
          if (mine === request.current) setState((s) => ({ ...s, failed: true, error: err instanceof Error ? err.message : undefined }));
        },
      );
  }, [read]);
  useEffect(() => {
    reload();
    const every = window.setInterval(reload, 60_000);
    let soon: number | undefined;
    const off = window.api.events.onChanged(() => {
      window.clearTimeout(soon);
      soon = window.setTimeout(reload, 600);
    });
    return () => {
      request.current++;
      window.clearInterval(every);
      window.clearTimeout(soon);
      off();
    };
  }, [reload]);
  return { ...state, reload };
}

/** The ledger's answer for one payment type. `refresh` counts the page's Refresh clicks. */
export function useTypeSummary(type: PaymentType, range: EarningsRange, refresh: number, nodeId?:string): Read<EarningsSummary> {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a Refresh click must read again
  return useRead(useCallback(() => window.api.earnings.summary({ range, split: 'payment', payment: type, ...(nodeId?{nodeId}:{}) }), [type, range, refresh, nodeId]));
}

export function ReadFailed({ onRetry, error }: { onRetry: () => void; error?: string }) {
  return (
    <div className="card">
      <div className="empty-state">
        <MIcon name="error" size={24} />
        <div className="empty-state-title">{t('The earnings could not be read')}</div>
        {error && <div className="empty-state-body">{t(error)}</div>}
        <button type="button" className="btn btn-secondary" onClick={onRetry}>{t('Retry')}</button>
      </div>
    </div>
  );
}

export function StaleLine({ text, onRetry, error }: { text: string; onRetry: () => void; error?: string }) {
  return (
    <p className="er-stale" role="status">
      <MIcon name="error" size={15} />
      <span>{text}{error && <span> {t(error)}</span>}</span>
      <button type="button" className="er-link" onClick={onRetry}>{t('Retry')}</button>
    </p>
  );
}

export function ChartCard({ title, summary }: { title: string; summary: EarningsSummary }) {
  return (
    <section className="card er-card" aria-label={title}>
      <header className="card-header er-card-h"><h2 className="card-title">{title}</h2></header>
      <div className="er-card-b">
        <EarningsChart summary={summary} height={180} note={summary.updatedAt ? t('Updated {when}', { when: relativeTime(new Date(summary.updatedAt).toISOString()) }) : undefined} />
      </div>
    </section>
  );
}

/** Amounts of this range that no known payment explains yet. Said, never guessed. */
export function UnsortedLine({ amount }: { amount: string }) {
  return (
    <p className="er-stale er-info" role="status">
      <MIcon name="hourglass_top" size={15} />
      <span>{t('{amount} tDVPN of this range is not sorted yet. It is in All earnings, and moves to P2P payments or Subscriptions when its transactions are read.', { amount })}</span>
    </p>
  );
}
