import { useEffect, useRef } from 'react';
import { useApp, type Route } from '../store/app';
import { readNetwork, readRelay, useNetworkBlocked } from '../store/network';
import { logoutText } from '../lib/logout-text';
import { MIcon } from './MIcon';
import { type Msg, msg, rich, t } from '../i18n';

interface Item {
  key: string;
  label: Msg;
  icon: string;
  route?: Route;
  comingSoon?: boolean;
}

const TOP: Item[][] = [
  [
    { key: 'overview', label: msg('Overview'), icon: 'dashboard', route: { name: 'overview' } },
    { key: 'nodes', label: msg('My Nodes'), icon: 'dns', route: { name: 'nodes' } },
    { key: 'activity', label: msg('Activity'), icon: 'history', route: { name: 'activity' } },
  ],
  [
    { key: 'deploy-local', label: msg('Deploy locally'), icon: 'desktop_windows', route: { name: 'deploy-local' } },
    { key: 'deploy-ssh', label: msg('Deploy via SSH'), icon: 'cloud', route: { name: 'deploy-ssh' } },
    { key: 'manage-docker', label: msg('Manage Docker'), icon: 'deployed_code', route: { name: 'manage-docker' } },
    { key: 'network', label: msg('Network'), icon: 'lan', route: { name: 'network' } },
  ],
  [
    { key: 'usage', label: msg('Usage'), icon: 'data_usage', route: { name: 'usage' } },
    { key: 'earnings', label: msg('Earnings'), icon: 'paid', route: { name: 'earnings' } },
    { key: 'wallet', label: msg('Wallet'), icon: 'account_balance_wallet', route: { name: 'wallet' } },
    { key: 'cli', label: msg('CLI'), icon: 'terminal', route: { name: 'cli' } },
  ],
];

const BOTTOM: Item[] = [
  { key: 'system', label: msg('System'), icon: 'memory', route: { name: 'system' } },
  { key: 'on-chain-specs', label: msg('On-Chain Specs'), icon: 'receipt_long', route: { name: 'on-chain-specs' } },
  { key: 'settings', label: msg('Settings'), icon: 'settings', route: { name: 'settings' } },
  { key: 'help', label: msg('Help'), icon: 'help', route: { name: 'help' } },
];

export function Sidebar() {
  const { route, navigate, wallet, logoutWallet, confirm, pushToast } = useApp();
  const activeKey = activeKeyFor(route);
  const blocked = useNetworkBlocked();
  const relayDown = useApp((s) => Object.values(s.liveStatuses).some((l) => l.relayDown));

  // Once at the start and when the connection comes back; the Network page keeps it current after that.
  useEffect(() => {
    const read = () => {
      readNetwork().catch((err: unknown) => console.warn('network not read', err));
      if (wallet?.address) readRelay().catch((err: unknown) => console.warn('relay not read', err));
    };
    read();
    window.addEventListener('online', read);
    return () => window.removeEventListener('online', read);
  }, [wallet?.address]);

  // One message per start, when a node here is affected and the page does not say it itself; the triangle stays.
  const strandedNode = useApp((s) => s.nodes.some((n) => n.target === 'local' && !n.removalStage && s.liveStatuses[n.id]?.usersBlocked));
  const told = useRef(false);
  useEffect(() => {
    if (!strandedNode || told.current) return;
    told.current = true;
    if (['deploy-local', 'progress', 'network', 'node-details'].includes(route.name)) return;
    pushToast({ tone: 'warn', title: t('Users cannot reach your local node'), body: t('This network lets nobody in. Open Network to fix it.') });
  }, [strandedNode, pushToast, route.name]);

  // The node checks notice a network that opens or closes, and a relay that goes or comes back.
  const strandedWas = useRef(strandedNode);
  useEffect(() => {
    if (strandedWas.current === strandedNode) return;
    strandedWas.current = strandedNode;
    readNetwork().catch((err: unknown) => console.warn('network not read', err));
  }, [strandedNode]);
  const relayWas = useRef(relayDown);
  useEffect(() => {
    if (relayWas.current === relayDown) return;
    relayWas.current = relayDown;
    readRelay().catch((err: unknown) => console.warn('relay not read', err));
  }, [relayDown]);

  const onLogout = async () => {
    const ok = await confirm({
      title: t('Log out of this wallet?'),
      body: logoutText(wallet, useApp.getState().nodes),
      tone: 'danger',
      confirmLabel: t('Log out'),
      requireType: 'LOGOUT',
    });
    if (!ok) return;
    try {
      await logoutWallet(wallet?.address ?? null);
      pushToast({
        title: t('Logged out'),
        body: t('The wallet was removed from this device.'),
        tone: 'success',
      });
    } catch (err) {
      pushToast({
        title: t('Logout failed'),
        body: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    }
  };

  const renderItem = (it: Item) => {
    if (it.comingSoon || !it.route) {
      return (
        <button
          key={it.key}
          disabled
          className="no-drag nav-item w-full justify-between"
          style={{ opacity: 0.55, cursor: 'not-allowed' }}
          title={t('Coming soon')}
        >
          <span className="flex items-center gap-2">
            <MIcon name={it.icon} size={18} />
            <span>{t(it.label)}</span>
          </span>
          <span
            className="text-[11px] uppercase tracking-wider px-1.5 py-0.5 rounded"
            style={{
              background: 'var(--bg-input)',
              border: '1px solid var(--border)',
              color: 'var(--text-dim)',
              letterSpacing: '0.06em',
            }}
          >
            {t('Soon')}
          </span>
        </button>
      );
    }
    const active = it.key === activeKey;
    const route = it.route;
    return (
      <button
        key={it.key}
        onClick={() => navigate(route)}
        aria-current={active ? 'page' : undefined}
        className={`no-drag nav-item w-full ${active ? 'active' : ''}`}
      >
        <MIcon name={it.icon} size={18} filled={active} />
        <span>{t(it.label)}</span>
        {it.key === 'network' && blocked && (
          <span className="ms-auto flex" role="img" aria-label={t('Users cannot reach this computer')} title={t('Users cannot reach this computer')} style={{ color: 'var(--red)' }}>
            <MIcon name="warning" size={16} />
          </span>
        )}
      </button>
    );
  };

  const platform = window.api.platform;
  const isMac = platform === 'darwin';
  const isWin = platform === 'win32';
  const headerPad = isMac ? 'pt-10' : 'pt-6';

  return (
    <aside
      className="flex-shrink-0 flex flex-col h-full overflow-y-auto"
      style={{
        width: 'var(--sidebar-w)',
        background: 'var(--bg)',
        borderInlineEnd: '1px solid var(--border)',
      }}
    >
      <div className={`drag-region px-5 ${headerPad} pb-5 flex items-center gap-3 flex-shrink-0`}>
        <img
          src="./brand/sentinel-shield-transparent.png"
          alt="Sentinel"
          width={34}
          height={34}
          style={{ display: 'block', flexShrink: 0 }}
        />
        <div className="leading-tight min-w-0 flex-1">
          <div
            className="font-medium text-[20px] flex items-center gap-2.5"
            style={{ color: 'var(--text)' }}
          >
            {/* Standard 1.8.0 lockup. The row keeps its 20 px box (25 px line), so the shield and the Windows mark stay where they were. */}
            <span style={{ fontSize: 15, lineHeight: '25px', letterSpacing: '0.12em', marginInlineEnd: '-0.12em', textTransform: 'uppercase' }}>Sentinel</span>
            {isWin && (
              <svg
                aria-label="Windows"
                role="img"
                width={17}
                height={17}
                viewBox="0 0 16 16"
                style={{
                  flexShrink: 0,
                  color: '#0078D4',
                  display: 'block',
                  transform: 'translateY(0.5px)',
                }}
              >
                <path
                  fill="currentColor"
                  d="M0 2.25 6.546 1.36v6.39H0V2.25Zm0 11.5L6.546 14.64v-6.39H0v5.5Zm7.273.89L16 16V8.25H7.273v6.39ZM7.273 1.36V7.75H16V0L7.273 1.36Z"
                />
              </svg>
            )}
          </div>
          <div
            className="text-[11px] font-medium uppercase"
            style={{ color: 'var(--text-dim)', letterSpacing: '0.11em' }}
          >
            {t('Node Manager')}
          </div>
        </div>
      </div>

      <nav aria-label={t('Main navigation')} className="mx-3 mt-2 mb-2 grow">
        {TOP.map((group) => (
          <div key={group[0].key} className="sidebar-group space-y-1">
            {group.map(renderItem)}
          </div>
        ))}
      </nav>
      <nav aria-label={t('Utilities')} className="sidebar-divider mx-3 space-y-1">
        {BOTTOM.map(renderItem)}
      </nav>
      {wallet?.address ? (
        <div
          className="sidebar-divider mx-3 pb-4 mt-2"
        >
          <button
            onClick={() => void onLogout()}
            className="no-drag nav-item w-full justify-between"
            title={wallet.address}
          >
            <span className="flex items-center gap-2 min-w-0">
              <MIcon name="logout" size={18} />
              <span className="flex flex-col items-start min-w-0">
                <span>{t('Log out')}</span>
                <span
                  className="mono-inline truncate text-[11px]"
                  style={{ color: 'var(--text-dim)', maxWidth: '140px' }}
                >
                  {wallet.address.slice(0, 10)}…{wallet.address.slice(-4)}
                </span>
              </span>
            </span>
          </button>
        </div>
      ) : (
        <div
          className="sidebar-divider mx-3 pb-4 mt-2"
        >
          <button
            onClick={() => navigate({ name: 'wallet-setup' })}
            className="no-drag w-full flex flex-col items-stretch gap-1.5 px-3 py-2.5 text-start"
            style={{
              background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
              border: '1px solid color-mix(in srgb, var(--accent) 38%, transparent)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text)',
            }}
            title={t('Create or restore a wallet')}
          >
            <span
              className="flex items-center gap-2 text-[11px] uppercase tracking-wider font-medium"
              style={{ color: 'var(--accent)' }}
            >
              <MIcon name="account_balance_wallet" size={14} />
              {t('No wallet yet')}
            </span>
            <span className="text-[12px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              {t('Create or restore a wallet to deploy nodes.')}
            </span>
            <span
              className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium"
              style={{ color: 'var(--accent)' }}
            >
              {t('Create / Restore wallet')}
              <MIcon name="arrow_forward" size={12} />
            </span>
          </button>
        </div>
      )}
      {/* Attribution required by the Sentinel dVPN License §4. The link opens in the OS browser (setWindowOpenHandler). */}
      <footer className="flex items-center gap-0.5 ps-3 pb-3 text-[12px] leading-[16.5px]" style={{ color: 'var(--text-dim)' }}>
        <span>
          {rich('Built on <0>Sentinel</0>. <1>sentinel.co</1>', undefined, [
            <strong className="text-[14px] leading-none tracking-[-0.025em]" style={{ color: 'var(--text)' }} />,
            <a className="no-drag text-[11px] underline" style={{ color: 'var(--text-muted)' }} href="https://sentinel.co" target="_blank" rel="noreferrer" />,
          ])}
        </span>
        <a
          className="no-drag relative inline-flex w-4 shrink-0 justify-center after:absolute after:-inset-y-1 after:inset-x-0 hover:text-[var(--text)]"
          href="https://github.com/Sentinel-Bluebuilder/sentinel-solana-node-manager"
          target="_blank"
          rel="noreferrer"
          aria-label={`${t('Node Manager')} · GitHub`}
          title={`${t('Node Manager')} · GitHub`}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.42 7.42 0 0 1 8 3.86c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
          </svg>
        </a>
      </footer>
    </aside>
  );
}

function activeKeyFor(route: Route): Route['name'] {
  if (route.name === 'wallet-setup') return 'wallet';
  if (route.name === 'node-details') return 'nodes';
  if (route.name === 'deploy-ssh-batch') return 'deploy-ssh';
  if (route.name === 'progress') return route.origin === 'ssh' ? 'deploy-ssh' : 'deploy-local';
  return route.name;
}
