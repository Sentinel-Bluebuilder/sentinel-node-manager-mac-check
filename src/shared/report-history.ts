import type { EarningsRange } from './types';
import type { UsageFilter } from './usage';

export type HistoryInterval = 'hour' | 'day' | 'week' | 'month';
export interface HistoryView {
  interval?: HistoryInterval;
  dates?: { from: string; through: string };
  breakdown?: boolean;
  search?: string;
  sort?: { col: number; desc: boolean };
}

export interface HistoryQuery {
  report: 'usage' | 'earnings';
  range: EarningsRange;
  interval: HistoryInterval;
  from?: string;
  through?: string;
  nodeId?: string;
  filter?: UsageFilter;
}
export interface HistoryTable {
  columns: string[];
  rows: Array<Array<string | number>>;
}

export interface HistorySelection {
  search: string;
  col: number;
  desc: boolean;
}
export function selectedHistoryRows(data: HistoryTable, selection: HistorySelection) {
  const col = Number.isInteger(selection.col) && selection.col >= 0 && selection.col < data.columns.length ? selection.col : 0;
  return data.rows
    .filter((row) => String(row[0]).includes(selection.search.trim()))
    .sort((a, b) => {
      const x = a[col],
        y = b[col];
      const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return selection.desc ? -order : order;
    });
}
