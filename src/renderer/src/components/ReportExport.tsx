import { useState } from 'react';
import type { HistoryTable } from '../../../shared/report-history';
import { useApp } from '../store/app';
import { t } from '../i18n';
import { MIcon } from './MIcon';

export function ReportExport({ name, table, disabled }: { name: string; table: () => HistoryTable; disabled: boolean }) {
  const [saving, setSaving] = useState(false);
  const pushToast = useApp((s) => s.pushToast);
  async function save() {
    const { wallet, walletEpoch } = useApp.getState();
    if (!wallet?.address) return;
    setSaving(true);
    const title = t('Export CSV');
    try {
      const result = await window.api.exportReportTable(name.replace(/[^a-z0-9_-]/gi, '_').slice(0, 180), table(), wallet.address);
      if (useApp.getState().walletEpoch !== walletEpoch) return;
      if (result.ok) pushToast({ title, body: result.path, tone: 'success' });
      else if (!result.cancelled) pushToast({ title, body: result.error, tone: 'error' });
    } catch (error) {
      if (useApp.getState().walletEpoch === walletEpoch) pushToast({ title, body: (error as Error).message, tone: 'error' });
    } finally {
      setSaving(false);
    }
  }
  return (
    <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || saving} onClick={save}>
      <MIcon name="download" size={14} />
      {t('Export CSV')}
    </button>
  );
}
