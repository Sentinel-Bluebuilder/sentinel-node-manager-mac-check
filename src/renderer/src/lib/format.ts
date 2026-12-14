import { numberFormat, t } from '../i18n';
/**
 * UI-side formatters. tDVPN is the Token-2022 mint on Solana devnet (6 decimals):
 * chain amounts are base units, the UI shows display units. `fmtDVPN` renders the
 * number only; call sites add the "tDVPN" label.
 */

/** One formatter per number of decimals: making one costs far more than using it, and long lists use thousands (W47). */
const amounts = new Map<number, { format: (value: number) => string }>();

export const fmtAmount = (n: number, digits = 2): string => {
  let formatter = amounts.get(digits);
  if (!formatter) amounts.set(digits, (formatter = numberFormat({ minimumFractionDigits: digits, maximumFractionDigits: digits })));
  return formatter.format(n);
};

export const fmtDVPN = fmtAmount;

/**
 * An amount that can be spent or withdrawn: cut, never rounded up, so the figure is never more than there is
 * (5.996 reads 5.99). Below 0.01 it shows all 6 decimals: 115 base units reads "0.000115" (FLX2, Q0410).
 * `digits` = decimals of a normal amount, `unitDigits` = decimals of the token's smallest unit.
 */
export const fmtSpendable = (n: number, digits = 2, unitDigits = 6): string => {
  // Whole base units first: 0.29 * 100 is 28.999999999999996.
  const base = Math.round(n * 10 ** unitDigits);
  const step = 10 ** (unitDigits - digits);
  return base > 0 && base < step ? fmtAmount(base / 10 ** unitDigits, unitDigits) : fmtAmount(Math.trunc(base / step) / 10 ** digits, digits);
};

/** SOL in full: a fee of 5,000 lamports reads "0.000005", where JavaScript itself prints "5e-6". */
const solAmount = numberFormat({ maximumFractionDigits: 9 });
export const fmtSol = (n: number): string => solAmount.format(n);

/** An amount already moved or held: a real but tiny one never reads as 0.00 (signs kept). */
const tokenPrecision = numberFormat({minimumFractionDigits:2,maximumFractionDigits:6});
export const fmtTokenDetail = (value:number):string => tokenPrecision.format(value);
export const fmtDVPNExact = (n: number): string => fmtAmount(n, n !== 0 && Math.abs(n) < 0.01 ? 6 : 2);

/**
 * "0.25+": at least this much, the rest was not read. In a right-to-left window the plus would move to the
 * front and read as an amount received, so the two are held together by left-to-right marks.
 */
export const atLeast = (figure: string): string => (document.documentElement.dir === 'rtl' ? `\u200e${figure}+\u200e` : `${figure}+`);

const percent = numberFormat({ style: 'percent', maximumFractionDigits: 0 });

/** A part of a total: a real but small one reads "< 1%", and one that is not everything never reads 100%. */
export const fmtShare = (part: number, total: number): string => {
  if (!(part > 0) || !(total > 0)) return percent.format(0);
  const ratio = part / total;
  if (ratio < 0.01) return `< ${percent.format(0.01)}`;
  return ratio > 0.99 && ratio < 1 - 1e-9 ? `> ${percent.format(0.99)}` : percent.format(ratio);
};

/** Decimal units: the program bills 1 GB as 1,000,000,000 bytes, and Docker counts the same way. */
export const fmtBytes = (bytes: number, digits = 1): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let n = bytes;
  // The unit is chosen after rounding: 999,960 bytes are "1.0 MB", not "1,000.0 KB".
  while (i < units.length - 1 && Number(n.toFixed(i === 0 ? 0 : digits)) >= 1000) {
    n /= 1000;
    i += 1;
  }
  return `${fmtAmount(n, i === 0 ? 0 : digits)} ${units[i]}`;
};

export const shortAddr = (addr: string | null | undefined, head = 8, tail = 6): string => {
  if (!addr) return '—';
  if (addr.length <= head + tail + 1) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
};

export const relativeTime = (iso: string): string => {
  const then = new Date(iso).getTime();
  const diff = Math.max(0, Date.now() - then);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return t('just now');
  if (minutes < 60) return t('{minutes}m ago', { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('{hours}h ago', { hours });
  const days = Math.floor(hours / 24);
  return t('{days}d ago', { days });
};
