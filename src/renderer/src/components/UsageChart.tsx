import { useId, useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { EarningsBar } from '../../../shared/types';
import type { UsageSummary } from '../../../shared/usage';
import { inUnit, seriesColor, seriesName, unitFor, withUnit } from '../lib/usage-view';
import { barLabel } from './EarningsChart';
import { dateFormat, numberFormat, t } from '../i18n';

// ─── Usage over time ───
// Stacked bars, one per hour, day or week, in bytes or connected time. The figures above the plot
// carry the reading, so the chart is understood without hovering (design standard, "Chart").

const clock = dateFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayShort = dateFormat({ day: 'numeric', month: 'short' });
const axisAmount = numberFormat({ maximumSignificantDigits: 3 });

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

interface Props {
  summary: UsageSummary;
  /** The display name of a node id, for the split by node. */
  nodeName: (id: string) => string;
  height?: number;
  note?: string;
}

export function UsageChart({ summary, nodeName, height = 220, note }: Props) {
  const { bars, keys, bucket, split, measure } = summary;
  const id = useId().replace(/:/g, '');
  const totals = useMemo(() => keys.map((_, i) => sum(bars.map((b) => b.values[i]))), [bars, keys]);
  const total = sum(totals);
  const best = useMemo(() => bars.reduce<EarningsBar | undefined>((top, b) => (sum(b.values) > (top ? sum(top.values) : 0) ? b : top), undefined), [bars]);
  const unit = unitFor(measure, total);
  const plot = unitFor(measure, best ? sum(best.values) : 0);
  const data = useMemo(() => bars.map((b) => ({ ...b, ...Object.fromEntries(keys.map((_, i) => [`v${i}`, b.values[i] / plot.size])) })), [bars, keys, plot.size]);
  const anyGap = bars.some((b) => b.gap && sum(b.values) > 0);
  // Each category takes the same width. Shade only complete, empty buckets before the first record.
  const firstAt = summary.firstAt;
  const firstRecordedBucket = firstAt === undefined ? 0 : bars.findIndex(b => b.end > firstAt || sum(b.values) > 0);
  const unrecordedShare = firstRecordedBucket > 0 ? firstRecordedBucket / bars.length : 0;
  const axisTime = bucket === 'hour' ? clock : dayShort;
  const color = (i: number): string => seriesColor(split, keys[i], i);
  const name = (key: string): string => seriesName(split, key, nodeName);

  if (!(total > 0)) {
    return (
      <div className="er-chart-empty" style={{ height: height + 56 }}>
        {measure === 'data' ? t('No data was served in this range.') : t('Nobody was connected in this range.')}
      </div>
    );
  }

  const per = bucket === 'hour' ? t('{unit} per hour', { unit: plot.name }) : bucket === 'day' ? t('{unit} per day', { unit: plot.name }) : t('{unit} per week', { unit: plot.name });
  return (
    <div className="er-chart">
      <dl className="er-chart-summary">
        {keys.map((k, i) => (
          <div key={k}>
            <dt title={name(k)}><i style={{ background: color(i) }} />{name(k)}</dt>
            <dd>{withUnit(totals[i], unit)}</dd>
          </div>
        ))}
      </dl>
      <div style={{ width: '100%', height }} role="img" aria-label={measure === 'data' ? t('Data served over time') : t('Connected time over time')}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="18%">
            <defs>
              {unrecordedShare > 0 && <linearGradient id={`${id}-coverage`}>
                <stop offset={unrecordedShare} stopColor="var(--text-dim)" stopOpacity={0.08} />
                <stop offset={unrecordedShare} stopColor="var(--text-dim)" stopOpacity={0} />
              </linearGradient>}
              {keys.map((k, i) => (
                // Striped: part of this bar moved earlier, while the app was not reading the node.
                <pattern key={k} id={`${id}-gap-${i}`} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width={6} height={6} fill={color(i)} opacity={0.3} />
                  <rect width={3} height={6} fill={color(i)} />
                </pattern>
              ))}
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5"
              fill={unrecordedShare ? `url(#${id}-coverage)` : 'none'} />
            <XAxis dataKey="start" tickFormatter={(v: number) => axisTime.format(v)} minTickGap={28} tickMargin={6}
              tick={{ fontSize: 11, fill: 'var(--text-dim)' }} tickLine={false} axisLine={{ stroke: 'var(--border)' }} />
            <YAxis width={52} allowDecimals tickFormatter={(v: number) => axisAmount.format(v)}
              tick={{ fontSize: 11, fill: 'var(--text-dim)' }} tickLine={false} axisLine={false} />
            <Tooltip cursor={{ fill: 'var(--bg-card-hover)' }} isAnimationActive={false} content={({ active, payload }) => {
              const bar = payload?.[0]?.payload as EarningsBar | undefined;
              if (!active || !bar) return null;
              if (firstAt !== undefined && unrecordedShare > 0 && bar.start < bars[firstRecordedBucket].start) {
                return <div className="node-history-tooltip"><strong>{barLabel(bar, bucket)}</strong>
                  <span>{t('Tracked since {date}', { date: dayShort.format(firstAt) })}</span></div>;
              }
              return (
                <div className="node-history-tooltip">
                  <strong>{withUnit(sum(bar.values), plot)}</strong>
                  <span>{barLabel(bar, bucket)}</span>
                  {keys.length > 1 && keys.map((k, i) => (bar.values[i] > 0 ? <span key={k}>{name(k)}: {inUnit(bar.values[i], plot)}</span> : null))}
                  {bar.gap && sum(bar.values) > 0 && <span>{t('Includes data from before this time.')}</span>}
                </div>
              );
            }} />
            {keys.map((k, i) => (
              <Bar key={k} stackId="used" dataKey={`v${i}`} fill={color(i)} isAnimationActive={false} maxBarSize={36}
                radius={i === keys.length - 1 ? [3, 3, 0, 0] : undefined}>
                {data.map((b) => <Cell key={b.start} fill={b.gap ? `url(#${id}-gap-${i})` : color(i)} />)}
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="er-chart-caption">
        {per}
        {anyGap && <><i className="er-hatch" aria-hidden />{t('Striped bars include data from while the app was closed.')}</>}
        {note && <span className="er-chart-note">{note}</span>}
      </p>
    </div>
  );
}
