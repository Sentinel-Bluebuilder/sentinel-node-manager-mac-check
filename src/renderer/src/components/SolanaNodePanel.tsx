import { useEffect, useState } from 'react';
import { MIcon } from './MIcon';
import { ProtocolTiles } from '../screens/DeployLocal';
import { DeploymentProtocolPicker, useDeployCapabilities } from './DeploymentForm';
import { imageRunsMultiProtocol, prebuiltImageVersion } from '../../../shared/node-image';
import { fmtBytes, fmtDVPN, relativeTime, shortAddr } from '../lib/format';
import { useApp } from '../store/app';
import { listingState } from '../../../shared/node-health';
import { removalLabel, removalStep } from '../lib/removal';
import type { DeployedNode, NodeLiveStatus, NodeTestResult, VpnServiceType } from '../../../shared/types';
import { fixed, type Msg, intlLocale, numberFormat, msg, rich, t } from '../i18n';

const solAmount = numberFormat({ maximumFractionDigits: 9 });
const explorerAddr = (a: string) => `https://explorer.solana.com/address/${a}?cluster=devnet`;

/**
 * Solana-specific node controls: chain state, protocol switch, paid self-test,
 * redeem / re-list / inspect, and the removal stage machine.
 */
export function SolanaNodePanel({ node, status, view }: { node: DeployedNode; status: NodeLiveStatus | null; view: 'protocols' | 'general' }) {
  const { pushToast, refreshNodes, refreshStatus, confirm, navigate } = useApp();
  const [busy, setBusy] = useState<'' | 'test' | 'protocol' | 'redeem' | 'relist' | 'inspect' | 'bond' | 'specs'>('');
  const [protocol, setProtocol] = useState<VpnServiceType>(node.serviceType);
  const [test, setTest] = useState<NodeTestResult | null>(null);
  const [inspect, setInspect] = useState<Awaited<ReturnType<typeof window.api.nodes.inspect>> | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => setProtocol(node.serviceType), [node.serviceType]);
  // Several protocols at once (multi-protocol node image): the full set, main first.
  const caps = useDeployCapabilities();
  // Several protocols: a node on a prebuilt image (an older one is updated by the change), or one
  // already serving several. A source-built image cannot be judged, so it keeps single-select.
  const multiProtocol = caps.multiProtocol && (prebuiltImageVersion(node.imageTag) !== null || (node.serviceTypes?.length ?? 0) > 1);
  const nodeSet = (node.serviceTypes?.length ? node.serviceTypes : [node.serviceType]).join(',');
  const [protocols, setProtocols] = useState<VpnServiceType[]>(nodeSet.split(',') as VpnServiceType[]);
  useEffect(() => setProtocols(nodeSet.split(',') as VpnServiceType[]), [nodeSet]);
  const protocolsChanged = protocols.join(',') !== nodeSet;
  const [sshOk, setSshOk] = useState(true);
  const [sshUser, setSshUser] = useState(node.sshUser ?? 'root');
  const [sshPort, setSshPort] = useState(String(node.sshPort ?? 22));
  const [sshKey, setSshKey] = useState('');
  const [sshPassword, setSshPassword] = useState('');
  useEffect(() => {
    if (node.target !== 'remote') return;
    void window.api.nodes.sshConnected(node.id).then(setSshOk).catch(() => setSshOk(false));
  }, [node.id, node.target, busy]);
  const onlyCleanupLeft = node.removalStage === 'sweep' && Boolean(node.pendingHostCleanup);
  const forgetServer = async () => {
    const ok = await confirm({
      title: t('Finish without the server?'),
      body: onlyCleanupLeft
        ? t('Use this only if {host} no longer exists. The node is removed from this app, and nothing on the server is cleaned up.', { host: node.host ?? t('the server') })
        : t('Use this only if {host} no longer exists. The node is closed, and its bond and funds return to your wallet. Payments it had not collected yet are lost.', { host: node.host ?? t('the server') }),
      tone: 'danger',
      confirmLabel: t('Server is gone'),
    });
    if (!ok) return;
    const r = await window.api.nodes.forgetServer(node.id).catch((e: unknown) => ({ ok: false as const, error: (e instanceof Error ? e.message : String(e)) }));
    if (r.ok) {
      pushToast('continues' in r && r.continues
        ? { title: t('Continuing without the server'), body: t('The bond and funds return to your wallet automatically.'), tone: 'success' }
        : { title: t('Node removed'), body: t('Server cleanup skipped.'), tone: 'success' });
      void refreshNodes();
    } else pushToast({ title: t('Could not finish'), body: r.error, tone: 'error' });
  };
  const [retrying, setRetrying] = useState(false);
  const retryRemoval = async () => {
    setRetrying(true);
    try {
      const r = await window.api.nodes.retryRemoval(node.id).catch((e: unknown) => ({ ok: false as const, error: (e instanceof Error ? e.message : String(e)) }));
      pushToast(r.ok ? { title: t('Removal step done'), body: t('The removal moved on.'), tone: 'success' } : { title: t('Still failing'), body: r.error, tone: 'error' });
      void refreshNodes();
    } finally {
      setRetrying(false);
    }
  };
  const reconnectCard =
    node.target === 'remote' && !sshOk ? (
      <div className="node-access">
        <details open={node.removalStage ? true : undefined}>
          <summary>
            <MIcon name="key" size={16} />
            <strong>{status?.serverDown ? t('Server does not answer. Turn it on, then log in') : t('SSH login required')}</strong>
            <span>{node.host}</span>
            <span className="node-access-toggle">{t('Connection settings')}{' '}<MIcon name="expand_more" size={14} /></span>
          </summary>
          <div className="node-access-fields">
            <label>{t('SSH user')}<input className="field-input" value={sshUser} onChange={(e) => setSshUser(e.target.value)} /></label>
            <label>{t('Port')}<input className="field-input" value={sshPort} onChange={(e) => setSshPort(e.target.value)} /></label>
            <label>{t('SSH private key')}<textarea className="field-input mono-inline" rows={2} value={sshKey} onChange={(e) => setSshKey(e.target.value)} placeholder={t('Paste private key')} /></label>
            <label>{t('Password')}<input className="field-input" type="password" value={sshPassword} onChange={(e) => setSshPassword(e.target.value)} placeholder={t('If no key')} /></label>
            <button
              className="btn btn-primary btn-sm"
              disabled={!sshKey.trim() && !sshPassword}
              onClick={async () => {
                const r = await window.api.nodes
                  .reconnect({
                    host: node.host ?? '',
                    port: Number(sshPort) || 22,
                    username: sshUser,
                    privateKey: sshKey.trim() || undefined,
                    password: sshPassword || undefined,
                  })
                  // A call that breaks off is a failed reconnect with its reason, not silence.
                  .catch((e: unknown) => ({ ok: false as const, error: (e instanceof Error ? e.message : String(e)), nodes: [] as string[] }));
                if (r.ok) {
                  setSshOk(true);
                  setSshKey('');
                  setSshPassword('');
                  pushToast({ title: t('Reconnected'), body: t('{nodes} node(s) on {host}', { nodes: r.nodes.length, host: node.host }), tone: 'success' });
                } else pushToast({ title: t('Reconnect failed'), body: r.error, tone: 'error' });
              }}
            >
              {t('Reconnect')}
            </button>
          </div>
        </details>
        {node.removalStage === 'sweep' && node.pendingHostCleanup ? (
          <div className="flex items-center gap-2 flex-wrap">
            <span>
              {t('Server cleanup failed: {reason}. Your funds are already back in your wallet. If the server is gone, finish without it.', { reason: t(node.pendingHostCleanup.reason) })}
            </span>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void forgetServer()}
            >
              {t('Server is gone')}
            </button>
          </div>
        ) : null}
      </div>
    ) : null;
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  const run = async <T,>(kind: typeof busy, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(kind);
    try {
      return await fn();
    } catch (e) {
      pushToast({ title: t('Action failed'), body: (e as Error).message, tone: 'error' });
      return undefined;
    } finally {
      setBusy('');
      void refreshNodes();
      void refreshStatus(node.id).catch(() => undefined);
    }
  };

  // ── removal in progress ──
  if (node.removalStage) {
    const due = node.unbondsAt ? Date.parse(node.unbondsAt) : 0;
    const left = Math.max(0, due - now);
    const mm = Math.floor(left / 60_000);
    const ss = Math.floor((left % 60_000) / 1000);
    return (
      <div className="card">
        <div className="card-header">
          <div className="card-title flex items-center gap-2">
            <MIcon name="hourglass_top" size={14} />{' '}{t('Removing node')}
          </div>
          <span className="chip chip-warn">{[removalStep(node.removalStage), removalLabel(node.removalStage)].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="card-body flex flex-col gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          {reconnectCard}
          {node.removalError && (
            <div className="flex items-start gap-1" style={{ color: 'var(--red)' }} role="alert">
              <MIcon name="error" size={12} />
              <span>
                {t('Last attempt ({value}) failed: {removalError} The app keeps retrying.', { value: new Date(node.removalError.at).toLocaleTimeString(intlLocale()), removalError: t(node.removalError.message) })}
              </span>
            </div>
          )}
          {node.pendingHostCleanup && sshOk && (
            // T1: host cleanup failing with SSH connected used to show only "Working…": no reason, no action.
            <div className="flex flex-col gap-2" role="alert">
              <div style={{ color: 'var(--red)' }}>
                {t('Your funds are back in your wallet. Cleaning up {host} failed: {reason}', { host: node.host ?? t('the server'), reason: t(node.pendingHostCleanup.reason) })}
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-primary btn-sm" disabled={retrying} onClick={() => void retryRemoval()}>
                  <MIcon name="refresh" size={12} /> {retrying ? t('Retrying…') : t('Retry cleanup now')}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => void forgetServer()}>
                  {t('Server is gone')}
                </button>
              </div>
            </div>
          )}
          {node.removalError && (
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-secondary btn-sm" disabled={retrying} onClick={() => void retryRemoval()}>
                <MIcon name="refresh" size={12} /> {retrying ? t('Retrying…') : t('Retry now')}
              </button>
              {node.target === 'remote' && !node.serverGone && !node.pendingHostCleanup && (
                <button className="btn btn-secondary btn-sm" onClick={() => void forgetServer()}>
                  {t('Server is gone')}
                </button>
              )}
            </div>
          )}
          {node.removalError && /Docker|chain-call server|Chain-call server/i.test(node.removalError.message) && (
            // Never a dead end (T1): the two ways out of "no Docker here" are one click away.
            <div className="flex flex-wrap gap-2">
              <button
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  void window.api.docker.start().then((r) =>
                    pushToast(
                      r.started
                        ? { title: t('Starting Docker Desktop'), body: t('The removal continues once Docker is up (about 30 s).'), tone: 'info' }
                        : { title: t('Could not start Docker Desktop'), body: r.error ?? t('Start it by hand, or use a server instead.'), tone: 'error' },
                    ),
                    (e: unknown) => pushToast({ title: t('Could not start Docker Desktop'), body: (e instanceof Error ? e.message : String(e)), tone: 'error' }),
                  )
                }
              >
                <MIcon name="play_arrow" size={12} />{' '}{t('Start Docker Desktop')}
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => navigate({ name: 'settings', section: 'servers' })}>
                <MIcon name="cloud" size={12} />{' '}{t('Use a server instead')}
              </button>
            </div>
          )}
          {node.removalStage === 'unbonding' || node.removalStage === 'withdraw-bond' ? (
            <>
              <div>
                {rich('The node is closed. Its 1 tDVPN bond unlocks <0/>{value}. It then returns to your wallet automatically.', { value: node.unbondsAt ? ` (${new Date(node.unbondsAt).toLocaleTimeString(intlLocale())})` : '' }, [<b style={{ color: 'var(--text)' }}>{left > 0 ? t('in {mm}m {ss}s', { mm, ss: String(ss).padStart(2, '0') }) : t('now')}</b>])}
              </div>
              <div>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={left > 0 || !!busy}
                  onClick={() =>
                    void run('bond', async () => {
                      const r = await window.api.nodes.withdrawBond(node.id);
                      if (!r.ok) throw new Error(r.error);
                      pushToast({ title: t('Bond withdrawn'), body: t('Node key swept to your wallet.'), tone: 'success' });
                    })
                  }
                >
                  <MIcon name="payments" size={12} /> {busy === 'bond' ? t('Withdrawing…') : t('Withdraw bond')}
                </button>
              </div>
            </>
          ) : (
            <div>{t('Removing the node. This continues after an app restart.')}</div>
          )}
          {node.unbondingPda && (
            <a href={explorerAddr(node.unbondingPda)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
              {t('Unbonding account {unbondingPda}', { unbondingPda: shortAddr(node.unbondingPda, 6, 6) })}{' '}<MIcon name="open_in_new" size={10} />
            </a>
          )}
        </div>
      </div>
    );
  }

  if (view === 'protocols') {
    if (status?.chainStatus === 'not-found') return <div className="card card-body">{t('Node account closed')}</div>;
    return (
<section className="card workspace-protocols">
          {(() => {
            // Shown like a price difference: what the chain lists is what users can connect with.
            const saved = node.serviceTypes?.length ? node.serviceTypes : [node.serviceType];
            const onChain = status?.chainProtocols;
            if (!onChain || busy || (onChain.length === saved.length && saved.every((p) => onChain.includes(p)))) return null;
            return (
              <div className="text-[11px] mb-1" style={{ color: 'var(--yellow)' }}>
                {t('On chain: {protocols}. The node applies its protocols at its next start.', { protocols: onChain.length ? onChain.join(', ') : '—' })}
              </div>
            );
          })()}
          {multiProtocol ? (
            <>
              <DeploymentProtocolPicker value={protocols[0]} onChange={() => undefined} values={protocols} onChangeValues={setProtocols} />
              <div className="text-[11px] mt-1" style={{ color: 'var(--text-dim)' }}>
                {protocolsChanged && protocols.length > 1 && !imageRunsMultiProtocol(node.imageTag) && caps.imageTag ? t('Changing protocols restarts the node. It also updates the node image to {imageTag}.', { imageTag: caps.imageTag.split(':').pop() }) : t('Changing protocols restarts the node.')}
              </div>
              {protocolsChanged && (
                <div className="flex gap-2 mt-2">
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={!!busy}
                    onClick={() =>
                      void run('protocol', async () => {
                        const r = await window.api.nodes.setProtocols({ nodeId: node.id, serviceTypes: protocols });
                        if (!r.ok) throw new Error(r.error);
                        pushToast({ title: t('Now serving {protocols}', { protocols: protocols.join(', ') }), body: t('Updated on chain.'), tone: 'success' });
                      })
                    }
                  >
                    {busy === 'protocol' ? t('Applying…') : t('Apply protocols')}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setProtocols(nodeSet.split(',') as VpnServiceType[])} disabled={!!busy}>
                    {t('Cancel')}
                  </button>
                </div>
              )}
            </>
          ) : (
          <>
          <div className="field-label">{rich('Protocol <0>(switching restarts the node)</0>', undefined, [<span style={{ textTransform: 'none', letterSpacing: 0, color: 'var(--text-dim)' }} />])}</div>
          <ProtocolTiles value={protocol} onChange={setProtocol} />
          {protocol !== node.serviceType && (
            <div className="flex gap-2 mt-2">
              <button
                className="btn btn-primary btn-sm"
                disabled={!!busy}
                onClick={() =>
                  void run('protocol', async () => {
                    const r = await window.api.nodes.setProtocol({ nodeId: node.id, serviceType: protocol });
                    if (!r.ok) throw new Error(r.error);
                    pushToast({ title: t('Now serving {protocol}', { protocol }), body: t('Updated on chain.'), tone: 'success' });
                  })
                }
              >
                {busy === 'protocol' ? t('Switching…') : t('Switch to {protocol}', { protocol })}
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setProtocol(node.serviceType)} disabled={!!busy}>
                {t('Cancel')}
              </button>
            </div>
          )}
          </>
          )}
        </section>
    );
  }

  const listing = listingState(status ?? undefined);
  const expires = status?.listingExpiresAt ? Date.parse(status.listingExpiresAt) : 0;
  const hoursLeft = expires ? Math.max(0, (expires - now) / 3_600_000) : 0;

  return (
    <div className="card">
      <div className="card-header">
        <div className="card-title flex items-center gap-2">
          <MIcon name="link" size={14} />{' '}{t('On chain (Solana devnet)')}
        </div>
        <span className={`chip ${listing === 'listed' ? 'chip-success' : listing ? 'chip-warn' : 'chip-muted'}`}>
          {listing === 'listed' ? t('Listed') : listing ? (status?.chainStatus === 'not-found' ? t('Closed') : t('Not listed')) : status ? t('Not read') : t('Checking…')}
        </span>
      </div>
      <div className="card-body flex flex-col gap-3">
        {reconnectCard}
        <dl className="node-chain-facts">
          <Fact label={t('Node account')}>
            {node.nodePda ? (
              <a href={explorerAddr(node.nodePda)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
                {shortAddr(node.nodePda, 6, 6)} <MIcon name="open_in_new" size={10} />
              </a>
            ) : (
              '—'
            )}
          </Fact>
          <Fact label={t('Node ID')}>{node.chainNodeId ? <bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>{node.chainNodeId}</bdi> : '—'}</Fact>
          <Fact label={t('On-chain URI')}>{status?.chainUri ?? '—'}</Fact>
          <Fact label={t('Registration transaction')}>{node.openTx ? <a href={`https://explorer.solana.com/tx/${node.openTx}?cluster=devnet`} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{shortAddr(node.openTx, 6, 6)}</a> : '—'}</Fact>
          <Fact label={t('Node key SOL')}>{node.balanceSOL === undefined ? '—' : `${solAmount.format(node.balanceSOL)} SOL`}</Fact>
          <Fact label={t('Bond')}>{status?.bondDVPN === undefined ? '—' : `${fmtDVPN(status.bondDVPN, 6)} tDVPN`}</Fact>
          <Fact label={t('Revenue (unwithdrawn)')}>{status?.revenueDVPN === undefined ? '—' : `${fmtDVPN(status.revenueDVPN, 6)} tDVPN`}{status?.revenueReadAt ? t(', read {revenueReadAt}', { revenueReadAt: relativeTime(status.revenueReadAt) }) : ''}</Fact>
          <Fact label={t('Protocol fees')}>{status?.feesAccruedDVPN === undefined ? '—' : `${fmtDVPN(status.feesAccruedDVPN, 6)} tDVPN`}</Fact>
          <Fact label={t('Listing')}>{!expires ? '—' : hoursLeft > 0 ? (status?.lastStatusAt ? t('{hoursLeft} h left, renewed {lastStatusAt}', { hoursLeft: fixed(hoursLeft, 1), lastStatusAt: relativeTime(status.lastStatusAt) }) : t('{hoursLeft} h left', { hoursLeft: fixed(hoursLeft, 1) })) : t('Ended {value}', { value: relativeTime(status!.listingExpiresAt!) })}</Fact>
        </dl>

        {/* Nothing below can work on an account that no longer exists. */}
        {status?.chainStatus !== 'not-found' && <>


        <div className="flex flex-wrap gap-2">
          <button
            className="btn btn-secondary btn-sm"
            disabled={!!busy}
            title={t('Run a real paid session through this node')}
            onClick={async () => {
              const ok = await confirm({
                title: t('Run a paid test session?'),
                body: t('Your wallet locks 0.2 tDVPN and 1 MB passes through the node. What is not spent returns within about 2 hours.'),
                tone: 'info',
                confirmLabel: t('Run test'),
              });
              if (!ok) return;
              void run('test', async () => {
                setTest(null);
                const r = await window.api.nodes.test(node.id);
                setTest(r);
                pushToast({
                  title: r.ok ? t('Test session passed') : t('Test session failed'),
                  body: r.ok ? t('{value} through the tunnel', { value: fmtBytes(r.downloadedBytes ?? 0) }) : r.error?.split('\n')[0],
                  tone: r.ok ? 'success' : 'error',
                });
              });
            }}
          >
            <MIcon name="science" size={12} /> {busy === 'test' ? t('Testing… (≈1 min)') : t('Test node')}
          </button>
          {node.target === 'remote' && (
            <button
              className="btn btn-secondary btn-sm"
              disabled={!!busy}
              title={t('Connect from this computer to prove the node is reachable from outside')}
              onClick={async () => {
                const ok = await confirm({
                  title: t('Run a paid test from this computer?'),
                  body: t('This computer connects to the node like a real user. Your wallet locks 0.2 tDVPN; what is not spent returns.'),
                  tone: 'info',
                  confirmLabel: t('Run outside test'),
                });
                if (!ok) return;
                void run('test', async () => {
                  setTest(null);
                  const r = await window.api.nodes.test(node.id, { clientOn: 'here' });
                  setTest(r);
                  pushToast({
                    title: r.ok ? t('Outside client connected and paid') : r.blockedUpstream ? t('Blocked before reaching the server (nothing spent)') : t('Outside test failed'),
                    body: r.ok ? t('{value} through the tunnel from this computer', { value: fmtBytes(r.downloadedBytes ?? 0) }) : r.error?.split('\n')[0],
                    tone: r.ok ? 'success' : r.blockedUpstream ? 'warn' : 'error',
                  });
                });
              }}
            >
              <MIcon name="public" size={12} /> {busy === 'test' ? t('Testing…') : t('Test from here')}
            </button>
          )}
          <button
            className="btn btn-secondary btn-sm"
            disabled={!!busy}
            onClick={() =>
              void run('redeem', async () => {
                const r = await window.api.nodes.redeem(node.id);
                if (!r.ok) throw new Error(r.error);
                pushToast({ title: t('Vouchers redeemed'), tone: 'success' });
              })
            }
          >
            <MIcon name="redeem" size={12} /> {busy === 'redeem' ? t('Redeeming…') : t('Redeem now')}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!!busy}
            onClick={() =>
              void run('relist', async () => {
                const r = await window.api.nodes.relist(node.id);
                if (!r.ok) throw new Error(r.error);
                pushToast({ title: t('Listing extended 24 h'), tone: 'success' });
              })
            }
          >
            <MIcon name="campaign" size={12} /> {busy === 'relist' ? t('Re-listing…') : t('Re-list')}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!!busy}
            onClick={() =>
              void run('inspect', async () => {
                const r = await window.api.nodes.inspect(node.id);
                setInspect(r);
              })
            }
          >
            <MIcon name="fact_check" size={12} /> {busy === 'inspect' ? t('Inspecting…') : t('Inspect')}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!!busy}
            title={t('Publish this node\'s hardware on chain again')}
            onClick={() =>
              void run('specs', async () => {
                const r = await window.api.nodes.publishSpecs(node.id, { force: true });
                if (!r.ok) throw new Error(r.error);
                pushToast({ title: t('Specs published'), body: r.txHash, tone: 'success' });
              })
            }
          >
            <MIcon name="publish" size={12} /> {busy === 'specs' ? t('Publishing…') : t('Publish specs')}
          </button>
        </div>
        </>}

        {inspect && (
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {rich('Users can find it: <0/>, Reachable: <1/>', undefined, [<b style={{ color: inspect.discoverable ? 'var(--green)' : 'var(--red)' }}>{inspect.discoverable ? t('yes') : t('no')}</b>, <b style={{ color: inspect.reachable ? 'var(--green)' : 'var(--red)' }}>{inspect.reachable ? t('yes') : t('no')}</b>])}
            {inspect.reachable && (
              <>
                {rich(', TLS pin: <0/>', undefined, [<b style={{ color: inspect.tlsPinMatches === undefined ? 'var(--text-muted)' : inspect.tlsPinMatches ? 'var(--green)' : 'var(--red)' }}>{inspect.tlsPinMatches === undefined ? t('Not checked') : inspect.tlsPinMatches ? t('verified') : 'MISMATCH'}</b>])}
              </>
            )}
            {inspect.error && inspect.error !== inspect.guidance && <p>{inspect.error}</p>}
            {inspect.guidance && <div className="mt-1" style={{ color: inspect.blockedUpstream ? 'var(--yellow)' : 'var(--red)' }}>{inspect.blockedUpstream ? `${t('Blocked upstream (not the node):')} ` : ''}{inspect.guidance}</div>}
          </div>
        )}

        {test && (
          <details open className="text-xs">
            <summary>{test.ok ? t('Test session passed') : t('Test session failed')}</summary>
            {test.error && <p>{t(test.error)}</p>}
            <dl className="node-chain-facts">
              <Fact label={t('Protocol')}>{test.serviceType}</Fact>
              <Fact label={t('Duration')}>{fixed(test.durationMs / 1000, 1)} s</Fact>
              {test.channel && <Fact label={t('Channel')}><bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>{test.channel}</bdi></Fact>}
              {test.sessionId && <Fact label={t('Session')}><bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>{test.sessionId}</bdi></Fact>}
              {test.downloadedBytes !== undefined && <Fact label={t('Downloaded')}>{fmtBytes(test.downloadedBytes)}</Fact>}
              {test.clientBytes !== undefined && <Fact label={t('Metered')}>{fmtBytes(test.clientBytes)}</Fact>}
            </dl>
            <div
              className="text-[11px] px-3 py-2 mono-inline"
              style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', maxHeight: 160, overflowY: 'auto' }}
            >
              {test.steps.map((s, i) => (
                <div key={i}>{s}</div>
              ))}
            </div>
          </details>
        )}

      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{t(label)}</dt>
      <dd>{children}</dd>
    </div>
  );
}
