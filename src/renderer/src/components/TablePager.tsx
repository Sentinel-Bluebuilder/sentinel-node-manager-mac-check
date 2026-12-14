import { useState } from 'react';
import { MIcon } from './MIcon';
import { t } from '../i18n';

// ─── Table pagination (the My Nodes footer, shared) ───
// "Showing X to Y of Z", rows per page (remembered per table), previous / next.

export const PAGE_SIZES = [10, 25, 50, 100] as const;

function savedPageSize(storageKey: string): number {
  try {
    const v = Number(window.localStorage.getItem(storageKey));
    return (PAGE_SIZES as readonly number[]).includes(v) ? v : PAGE_SIZES[0];
  } catch (err) {
    console.warn(`${storageKey}: saved page size unavailable`, err);
    return PAGE_SIZES[0];
  }
}

export interface Pager {
  page: number;
  pageSize: number;
  pageCount: number;
  rowStart: number;
  rowEnd: number;
  total: number;
  setPage: (page: number) => void;
  changePageSize?: (size: number) => void;
}

/** Page state for `total` rows. The page is clamped, so a shrinking list never shows an empty page. */
export function usePager(total: number, preference: string | { pageSize: number }, initialPage = 0): Pager {
  const [savedSize, setPageSize] = useState<number>(() => typeof preference === 'string' ? savedPageSize(preference) : preference.pageSize);
  const pageSize = typeof preference === 'string' ? savedSize : preference.pageSize;
  const [page, setPage] = useState(initialPage);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  if (page !== safePage) setPage(safePage);
  const rowStart = safePage * pageSize;
  const rowEnd = Math.min(total, rowStart + pageSize);
  const changePageSize = typeof preference === 'string' ? (size: number) => {
    setPageSize(size);
    setPage(0);
    try {
      window.localStorage.setItem(preference, String(size));
    } catch (err) {
      console.warn(`${preference}: could not save page size`, err);
    }
  } : undefined;
  return { page: safePage, pageSize, pageCount, rowStart, rowEnd, total, setPage, changePageSize };
}

export function TablePager({ pager, allowJump = false, compact = false }: { pager: Pager; allowJump?: boolean; compact?: boolean }) {
  const { page, pageSize, pageCount, rowStart, rowEnd, total, setPage, changePageSize } = pager;
  return (
    <div
      className="flex items-center justify-between gap-4 flex-wrap"
      style={{ padding: 'var(--table-pager-padding, 10px 16px)', borderTop: '1px solid var(--border)' }}
    >
      {(!compact || pageCount > 1) && <span className="text-[12px]" style={{ color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums' }}>
        {/* One page: each table already shows its count at the top. */}
        {pageCount > 1 && (compact ? t('{rowStart}–{rowEnd} of {total}', { rowStart: rowStart + 1, rowEnd, total }) : t('Showing {rowStart} to {rowEnd} of {total}', { rowStart: rowStart + 1, rowEnd, total }))}
      </span>}
      <div className={compact ? 'flex flex-wrap items-center gap-2' : 'flex items-center gap-4'}>
        {changePageSize && (compact ? (
          <label className="flex items-center gap-1 text-xs">
            {t('Rows')}
            <select aria-label={t('Rows per page')} className="docker-page-size" value={pageSize}
              onChange={(event) => changePageSize(Number(event.target.value))}>
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
        ) : <div className="flex items-center gap-2">
          <span className="text-xs" style={{ color: 'var(--text-dim)' }}>{t('Rows per page')}</span>
          <div className="nd-hosting" role="group" aria-label={t('Rows per page')}>
            {PAGE_SIZES.map((size) => (
              <button type="button" key={size} aria-pressed={size === pageSize} onClick={() => changePageSize(size)}>
                {size}
              </button>
            ))}
          </div>
        </div>)}
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setPage(page - 1)}
            disabled={page === 0}
            aria-label={t('Previous page')}
            title={t('Previous page')}
          >
            <MIcon name="chevron_left" size={14} />
          </button>
          {allowJump && pageCount > 5 ? (
            <form className="flex items-center gap-1 text-xs" key={`${page}-${pageSize}`}
              onSubmit={(event) => {
                event.preventDefault();
                const value = Number(new FormData(event.currentTarget).get('page'));
                if (Number.isInteger(value) && value >= 1 && value <= pageCount) setPage(value - 1);
              }}>
              <label>{t('Page')}{' '}<input className="pager-jump" name="page" aria-label={t('Go to page')} title={t('Enter a page number and press Enter')}
                type="number" required min={1} max={pageCount} defaultValue={page + 1} /></label>
              <span>{t('of {pageCount}', { pageCount })}</span>
            </form>
          ) : <span
            className="text-[12px]"
            style={{ color: 'var(--text)', fontVariantNumeric: 'tabular-nums', minWidth: 76, textAlign: 'center' }}
          >
            {t('Page {page} of {pageCount}', { page: page + 1, pageCount })}
          </span>}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setPage(page + 1)}
            disabled={page >= pageCount - 1}
            aria-label={t('Next page')}
            title={t('Next page')}
          >
            <MIcon name="chevron_right" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
