import type { CSSProperties, ReactNode } from 'react';
import { create } from 'zustand';
import { msg, t } from '../i18n';
import './report-chart-legend.css';

const styles = {
  compact: msg('Compact'),
  inline: msg('Inline'),
  valueFirst: msg('Value first'),
  columns: msg('Equal columns'),
  dividers: msg('Dividers'),
  underline: msg('Underlined'),
  sideMarks: msg('Side marks'),
  rows: msg('Key-value rows'),
  pills: msg('Soft pills'),
  mono: msg('Monospaced'),
};
type Style = keyof typeof styles;
const preference = 'reports.legendStyle';
const validStyle = (value: string | null): value is Style => value !== null && Object.hasOwn(styles, value);
const useStyle = create<{ style: Style }>(() => {
  try {
    const saved = localStorage.getItem(preference);
    if (validStyle(saved)) return { style: saved };
  } catch (error) {
    console.warn('Chart legend preference unavailable', error);
  }
  return { style: 'compact' };
});

export function LegendStyleSelect() {
  const style = useStyle(s => s.style);
  function choose(value: string) {
    if (!validStyle(value)) return;
    useStyle.setState({ style: value });
    try {
      localStorage.setItem(preference, value);
    } catch (error) {
      console.warn('Chart legend preference could not be saved', error);
    }
  }
  return (
    <label className="report-legend-picker">
      {t('Legend style')}
      <select value={style} onChange={event => choose(event.target.value)}>
        {Object.entries(styles).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
      </select>
    </label>
  );
}

interface LegendEntry {
  id: string;
  label: string;
  value: ReactNode;
  color?: string;
}

export function ReportChartLegend({ entries, peak }: { entries: LegendEntry[]; peak?: LegendEntry }) {
  const style = useStyle(s => s.style);
  function item({ id, label, value, color }: LegendEntry) {
    return (
      <div key={id} style={color ? { '--legend-color': color } as CSSProperties : undefined}>
        <dt title={label}>{color && <i aria-hidden="true" />}<span>{label}</span></dt>
        <dd>{value}</dd>
      </div>
    );
  }
  return (
    <div className="report-chart-legend" data-style={style}>
      <dl className="er-chart-summary report-legend-series">{entries.map(item)}</dl>
      {peak && <dl className="er-chart-summary report-legend-peak">{item(peak)}</dl>}
    </div>
  );
}
