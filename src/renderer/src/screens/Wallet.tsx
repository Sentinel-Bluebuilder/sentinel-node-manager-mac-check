import { canWithdraw, revenueUnread, unreadRevenueText, withdrawableText } from '../lib/claim';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PageHeader } from '../components/PageHeader';
import { QRCode } from '../components/QRCode';
import { MIcon } from '../components/MIcon';
import { TestEscrowCard } from '../components/TestEscrowCard';
import { useApp } from '../store/app';
import { logoutText } from '../lib/logout-text';
import { atLeast, fmtSpendable, shortAddr } from '../lib/format';
import { WalletHistory } from './WalletHistory';
import { WalletTransfer } from './WalletTransfer';
import './wallet.css';
import { intlLocale, numberFormat, t } from '../i18n';

const nodeToken = numberFormat({ maximumFractionDigits: 6 });

function CopyAddress({ address, compact = false }: { address: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const pushToast = useApp((s) => s.pushToast);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      pushToast({ title: t('Could not copy address'), body: t('Select the receiving address to copy it manually.'), tone: 'error' });
    }
  }
  return (
    <button className={compact ? 'wl-address-chip' : 'btn btn-primary'} onClick={copy}
      aria-label={copied ? t('Address copied') : t('Copy receiving address')} title={address}>
      {compact && <span>{shortAddr(address, 7, 5)}</span>}
      <MIcon name={copied ? 'check' : 'content_copy'} size={14} />
      {!compact && (copied ? t('Copied') : t('Copy address'))}
    </button>
  );
}

function WalletDialog({ title, dismiss, busy, children }: {
  title: string; dismiss: () => void; busy: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const previousTitle = useRef(title);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (previousTitle.current !== title) {
      ref.current?.querySelector<HTMLElement>('h2')?.focus();
      previousTitle.current = title;
    }
  }, [title]);
  return (
    <dialog ref={ref} aria-labelledby="wl-dialog-title" className="wl-dialog"
      onCancel={(e) => { e.preventDefault(); if (!busy) dismiss(); }}>
      <header className="wl-dialog-head">
        <h2 id="wl-dialog-title" tabIndex={-1}>{title}</h2>
        <button className="btn btn-ghost btn-sm" aria-label={t('Close dialog')} disabled={busy} onClick={dismiss}>
          <MIcon name="close" size={18} />
        </button>
      </header>
      {children}
    </dialog>
  );
}

interface NodeWalletScope {
  id: string;
  available: number;
  locked: boolean;
  onWithdraw: () => void;
}

export function Wallet({ scope }: { scope?: NodeWalletScope } = {}) {
  const { wallet, nodes, liveStatuses, refreshWallet, refreshNodes, refreshStatus, confirm, pushToast, logoutWallet, navigate } = useApp();
  const [selection, setSelection] = useState('app');
  const [panel, setPanel] = useState<'send' | 'receive' | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [transferTitle, setTransferTitle] = useState(t('Send funds'));
  useEffect(() => {
    setPanel(null);
    setSending(false);
  }, [wallet?.address]);

  const node = nodes.find((item) => item.id === (scope?.id ?? selection));
  const scopeUnread = node !== undefined && revenueUnread(node, liveStatuses);
  const address = node ? node.operatorAddress : wallet?.address;
  // A wallet whose balance was never read from chain shows a dash, not 0.
  const balance = node ? node.balanceDVPN : wallet?.balanceReadAt === undefined ? undefined : wallet.balanceDVPN;
  const sol = node ? node.balanceSOL : wallet?.balanceReadAt === undefined ? undefined : wallet.balanceSOL;
  const feeBalance = sol === undefined ? '—' : sol.toLocaleString(intlLocale(), { maximumFractionDigits: 9 });
  const displayBalance = balance === undefined ? '—' : node ? nodeToken.format(balance) : fmtSpendable(balance);
  const secret = wallet?.secretKind === 'keyfile' ? t('key file') : t('recovery phrase');
  // Some of the sum is a remembered value (the chain did not answer): marked with a star and a title.
  // The count beside the sum covers the same nodes as the sum.
  const payingNodes = nodes.filter(canWithdraw).length;
  const revenueRemembered = nodes.some((n) => canWithdraw(n) && liveStatuses[n.id]?.revenueReadAt);
  // The same nodes and the same sum as Claim all on My Nodes and Earnings (lib/claim.ts).
  const totalNodeBalance = withdrawableText(nodes.filter(canWithdraw), liveStatuses);
  const totalUnread = unreadRevenueText(nodes.filter(canWithdraw), liveStatuses);

  async function refresh() {
    setRefreshing(true);
    // Node balances and revenue come from the status read, not from the stored list.
    try { await Promise.all([refreshWallet(true), refreshNodes(), ...nodes.map((n) => refreshStatus(n.id, true).catch((err: unknown) => console.warn('wallet: node status not read', n.id, err)))]); }
    finally { setRefreshing(false); }
  }

  async function logout() {
    const ok = await confirm({
      title: t('Log out of this wallet?'),
      body: logoutText(wallet, nodes),
      tone: 'danger', confirmLabel: t('Log out'), requireType: 'LOGOUT',
    });
    if (!ok) return;
    try {
      await logoutWallet(wallet?.address ?? null);
      pushToast({ title: t('Logged out'), body: t('The wallet was removed from this device.'), tone: 'success' });
    } catch (err) {
      pushToast({ title: t('Logout failed'), body: err instanceof Error ? err.message : String(err), tone: 'error' });
    }
  }

  return (
    <div className="wl-page">
      {!scope && <PageHeader title={t('Wallet')} right={<>
        <button className="btn btn-secondary" onClick={refresh} disabled={refreshing}>
          <MIcon name="refresh" size={15} />{refreshing ? t('Refreshing…') : t('Refresh balances')}
        </button>
        {wallet?.address
          ? <button className="btn btn-ghost" onClick={logout}><MIcon name="logout" size={15} />{t('Log out')}</button>
          : <button className="btn btn-primary" onClick={() => navigate({ name: 'wallet-setup' })}><MIcon name="add" size={15} />{t('Create or restore a wallet')}</button>}
      </>} />}

      <div className="wl-overview">
        <section className="card wl-account" aria-label={t('Selected wallet')}>
          <div className="wl-account-top">
            {scope ? <span className="wl-select-wrap wl-node-title"><MIcon name="account_balance_wallet" size={17}/>{t('Node wallet')}</span> : <div className="wl-select-wrap">
              <MIcon name="account_balance_wallet" size={17} />
              <select aria-label={t('Wallet to view')} value={node?.id ?? 'app'} onChange={(e) => setSelection(e.target.value)}>
                <option value="app">{t('App wallet')}</option>
                {nodes.length > 0 && <optgroup label={t('Node wallets')}>{nodes.map((n) => (
                  <option value={n.id} key={n.id}>{n.moniker || n.name}</option>
                ))}</optgroup>}
              </select>
              <MIcon name="expand_more" size={15} />
            </div>}
            <span className="wl-network"><img alt="" src="./brand/solana-mark.svg" />Solana devnet</span>
          </div>
          <div className="wl-balance">
            <h2>{scope ? t('Ready to withdraw') : node ? t('Node wallet balance') : t('Wallet balance')}</h2>
            <p>{!scope ? displayBalance : !scopeUnread ? nodeToken.format(scope.available) : scope.available > 0 ? atLeast(nodeToken.format(scope.available)) : '—'} <small>tDVPN</small></p>
            {scope && liveStatuses[scope.id]?.revenueDVPN === undefined && (
              <small>{t('Revenue (unwithdrawn)')} · {t('Could not be read just now')}</small>
            )}
            {scope && liveStatuses[scope.id]?.revenueReadAt && (
              <small title={new Date(liveStatuses[scope.id].revenueReadAt!).toLocaleString(intlLocale())}>{t('Solana could not be read, last known value')}</small>
            )}
            {address && <CopyAddress key={address} address={address} compact />}
          </div>
          <div className="wl-actions">
            {scope ? (
              <button className="btn btn-primary" disabled={scope.locked || scope.available < 0.000001} onClick={scope.onWithdraw}><MIcon name="payments" size={16}/>{t('Withdraw')}</button>
            ) : node ? (
              <button className="btn btn-primary" onClick={() => navigate({ name: 'node-details', id: node.id })}>
                <MIcon name="dns" size={16} />{t('Open node')}
              </button>
            ) : (
              <button className="btn btn-primary" disabled={!address} onClick={() => { setTransferTitle(t('Send funds')); setPanel('send'); }}>
                <MIcon name="north_east" size={16} />{t('Send')}
              </button>
            )}
            <button className="btn btn-secondary" disabled={!address} onClick={() => setPanel('receive')}>
              <MIcon name="south_west" size={16} />{t('Receive')}
            </button>
          </div>
        </section>

        <section className="card wl-assets">
          <header className="wl-panel-head"><h2>{t('Assets')}</h2><span>{t('Balance')}</span></header>
          <div className="wl-asset-row">
            <span className="wl-coin"><img alt="" src="./brand/sentinel-shield-transparent.png" /></span>
            <div><h3>Sentinel</h3><p>tDVPN</p></div>
            <strong>{displayBalance}</strong>
          </div>
          <div className="wl-asset-row">
            <span className="wl-coin"><img alt="" src="./brand/solana-mark.svg" /></span>
            <div><h3>Solana</h3><p>SOL</p></div>
            <strong>{feeBalance}</strong>
          </div>
          {scope ? <div className="wl-asset-row"><span className="wl-coin"><MIcon name="payments" size={16}/></span><div><h3>{t('Revenue (unwithdrawn)')}</h3><p>tDVPN</p></div><strong>{liveStatuses[scope.id]?.revenueDVPN == null ? '—' : nodeToken.format(liveStatuses[scope.id]!.revenueDVPN!)}{liveStatuses[scope.id]?.revenueReadAt && ' *'}</strong></div> : node ? <p className="wl-asset-note"><MIcon name="lock" size={15} />{t('Manage withdrawals from the node’s details.')}</p> :
            <button className="wl-fleet" onClick={() => navigate({ name: 'nodes' })}>
              <MIcon name="dns" size={16} /><span>{payingNodes === 1 ? t('To withdraw from {nodes} node', { nodes: payingNodes }) : t('To withdraw from {nodes} nodes', { nodes: payingNodes })}</span>
              <strong title={revenueRemembered ? t('Solana could not be read, last known value') : totalUnread}>{totalNodeBalance} tDVPN{revenueRemembered ? ' *' : ''}</strong><MIcon name="chevron_right" size={16} />
            </button>}
        </section>
      </div>

      {!node && <TestEscrowCard />}
      <WalletHistory nodeId={node?.id} />

      {panel === 'receive' && address && <WalletDialog title={t('Receive funds')} busy={false} dismiss={() => setPanel(null)}>
        <div className="wl-receive">
          <p>{t('Send SOL or tDVPN to this address on Solana devnet.')}</p>
          <div className="wl-qr"><QRCode key={address} value={address} size={160} /></div>
          <h3>{node?.moniker || t('App wallet')}</h3>
          <p className="wl-full-address">{address}</p>
          <CopyAddress address={address} />
        </div>
      </WalletDialog>}
      {panel === 'send' && !node && wallet?.address && <WalletDialog title={transferTitle} busy={sending} dismiss={() => setPanel(null)}>
        <WalletTransfer wallet={wallet} onBusy={setSending} onTitle={setTransferTitle} onDone={() => setPanel(null)} />
      </WalletDialog>}
    </div>
  );
}
