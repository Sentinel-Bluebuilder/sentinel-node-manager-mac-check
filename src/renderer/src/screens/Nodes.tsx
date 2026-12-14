import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { PageHeader } from '../components/PageHeader';
import { MIcon } from '../components/MIcon';
import { CountryFlag } from '../components/CountryFlag';
import { InfoTip } from '../components/InfoTip';
import { useApp } from '../store/app';
import { claimFrom, claimableNodes, withdrawable as withdrawableOf, withdrawableText } from '../lib/claim';
import { removalLabel, removalStep } from '../lib/removal';
import { fmtDVPN, relativeTime } from '../lib/format';
import { ReconnectServersModal } from '../components/ReconnectServersModal';
import { RecoverNodesHelp } from '../components/RecoverNodesHelp';
import { nodeHealth, serverAttention, type NodeHealth, type NodeHealthTone } from '../../../shared/node-health';
import type { DeployedNode, DiscoveredNodeView, RecoveryServerView, RemovalStage, VpnServiceType, NodeDeployTarget } from '../../../shared/types';

import './nodes.css';
import { intlLocale, t } from '../i18n';
import { countryName } from '../lib/country-name';

type TargetFilter = 'all' | NodeDeployTarget;
type ProtocolFilter = 'all' | VpnServiceType;

/** Official logo and full name per protocol (same files the deploy form uses). */
const PROTOCOLS: Record<VpnServiceType, { name: string; logo: string }> = {
  wireguard: { name: 'WireGuard', logo: './brand/protocols/wireguard.svg' },
  amneziawg: { name: 'AmneziaWG', logo: './brand/protocols/amneziawg.svg' },
  v2ray: { name: 'V2Ray', logo: './brand/protocols/v2ray.png' },
  xray: { name: 'Xray', logo: './brand/protocols/xray.svg' },
  openvpn: { name: 'OpenVPN', logo: './brand/protocols/openvpn.svg' },
  hysteria2: { name: 'Hysteria2', logo: './brand/protocols/hysteria2.svg' },
};

function inventoryProtocols(node: DeployedNode) {
  return [...new Set(node.serviceTypes?.length ? node.serviceTypes : [node.serviceType])];
}

function ProtocolCell({ node }: { node: DeployedNode }) {
  const protocols = inventoryProtocols(node);
  const single = protocols.length === 1;
  return (
    <ul className="nd-protocol-summary" aria-label={t('Served protocols')}>
      {protocols.map(type => {
        const protocol = PROTOCOLS[type];
        const name = protocol?.name ?? type;
        return (
          <li key={type}>
            {protocol && (
              <InfoTip text={name} placement="above">
                <span className="nd-protocol-logo"><img src={protocol.logo} alt="" /></span>
              </InfoTip>
            )}
            {(single || !protocol) && <span>{name}</span>}
          </li>
        );
      })}
    </ul>
  );
}

const BULK_CONCURRENCY = 8;

// ─── Pagination ───
const PAGE_SIZES = [10, 25, 50, 100] as const;
const PAGE_SIZE_KEY = 'nodes.pageSize';
function savedPageSize(): number {
  try {
    const v = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
    return (PAGE_SIZES as readonly number[]).includes(v) ? v : PAGE_SIZES[0];
  } catch (err) {
    console.warn('nodes: saved page size unavailable', err);
    return PAGE_SIZES[0];
  }
}

async function runWithLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<PromiseSettledResult<void>[]> {
  const results: PromiseSettledResult<void>[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      try {
        await worker(items[idx]!);
        results[idx] = { status: 'fulfilled', value: undefined };
      } catch (err) {
        results[idx] = { status: 'rejected', reason: err };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

export function Nodes() {
  const {
    nodes,
    navigate,
    refreshStatus,
    liveStatuses,
    refreshNodes,
    reapStuckNodes,
    confirm,
    pushToast,
    dismissToast,
  } = useApp();
  const [targetFilter, setTargetFilter] = useState<TargetFilter>('all');
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>('all');
  const [bulkRunning, setBulkRunning] = useState<'start' | 'stop' | 'claim' | null>(null);

  // ─── NM032: nodes found from the wallet + servers waiting for a login ───
  const [discovered, setDiscovered] = useState<DiscoveredNodeView[]>([]);
  const [servers, setServers] = useState<RecoveryServerView[]>([]);
  const [reconnectOpen, setReconnectOpen] = useState(false);
  const [reconnectHost, setReconnectHost] = useState<string | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const loadRecovery = async () => {
    try {
      const [d, s] = await Promise.all([window.api.nodes.discovered(), window.api.nodes.recoveryServers()]);
      setDiscovered(d);
      setServers(s);
    } catch (err) {
      console.warn('recovery state unavailable', err);
    }
  };
  useEffect(() => {
    void loadRecovery();
  }, [nodes]);
  // Only nodes already checked count: a server that does not answer must not be offered a login.
  const attention = useMemo(() => serverAttention(nodes, liveStatuses), [nodes, liveStatuses]);
  const downHosts = useMemo(
    () => [...new Set(nodes.filter((n) => n.host && liveStatuses[n.id]?.serverDown).map((n) => n.host!.toLowerCase()))],
    [nodes, liveStatuses],
  );
  const openReconnect = (host?: string) => {
    setReconnectHost(host);
    setReconnectOpen(true);
  };
  const findMyNodes = async () => {
    setScanning(true);
    try {
      const r = await window.api.nodes.discover();
      await loadRecovery();
      if (r.incomplete) {
        pushToast({ tone: 'warn', title: t('The search did not finish'), body: t('Solana could not be read completely, so nodes may be missing. Try again in a moment.') });
      }
      const back = r.recovered?.length ?? 0;
      const finishing = r.finishing?.length ?? 0;
      if (back) pushToast({ tone: 'success', title: back === 1 ? t('1 node is back, with its key') : t('{back} nodes are back, with their keys', { back }), body: r.recovered!.join(', ').slice(0, 160) });
      if (finishing) pushToast({ tone: 'success', title: finishing === 1 ? t('1 removal continues') : t('{finishing} removals continue', { finishing }), body: t('The money on it returns to your wallet.') });
      if (!r.found.length && (r.incomplete || back || finishing)) return;
      pushToast({
        tone: r.found.length ? 'success' : 'info',
        title: r.found.length ? (r.found.length === 1 ? t('Found {found} node from your wallet', { found: r.found.length }) : t('Found {found} nodes from your wallet', { found: r.found.length })) : t('No missing nodes found'),
        body: (r.alreadyManaged ? t('Checked {scannedTxs} wallet transactions, {alreadyManaged} already listed{value}.', { scannedTxs: r.scannedTxs, alreadyManaged: r.alreadyManaged, value: r.fundedOnly ? (r.fundedOnly === 1 ? t(', {fundedOnly} cancelled deploy skipped', { fundedOnly: r.fundedOnly }) : t(', {fundedOnly} cancelled deploys skipped', { fundedOnly: r.fundedOnly })) : '' }) : t('Checked {scannedTxs} wallet transactions{value}.', { scannedTxs: r.scannedTxs, value: r.fundedOnly ? (r.fundedOnly === 1 ? t(', {fundedOnly} cancelled deploy skipped', { fundedOnly: r.fundedOnly }) : t(', {fundedOnly} cancelled deploys skipped', { fundedOnly: r.fundedOnly })) : '' })),
      });
    } catch (err) {
      pushToast({ tone: 'error', title: t('Could not search for your nodes'), body: (err as Error).message });
    } finally {
      setScanning(false);
    }
  };

  // Withdrawable = tDVPN already on the node key + revenue still held on chain
  // (withdraw moves the revenue to the key first). Revenue comes from the live status.
  const withdrawable = (n: (typeof nodes)[number]) => withdrawableOf(n, liveStatuses);
  const claimable = useMemo(() => claimableNodes(nodes, liveStatuses), [nodes, liveStatuses]);
  const totalClaimable = useMemo(() => withdrawableText(claimable, liveStatuses), [claimable, liveStatuses]);

  // Tick while any node is unbonding so its countdown chip stays honest between polls.
  const [, setNowTick] = useState(0);
  const anyUnbonding = nodes.some((n) => n.removalStage === 'unbonding');
  useEffect(() => {
    if (!anyUnbonding) return;
    const iv = setInterval(() => setNowTick((t) => t + 1), 30_000);
    return () => clearInterval(iv);
  }, [anyUnbonding]);

  const nodeIdsKey = useMemo(() => nodes.map((n) => n.id).sort().join(','), [nodes]);
  useEffect(() => {
    for (const id of nodeIdsKey.split(',').filter(Boolean)) void refreshStatus(id).catch((err: unknown) => console.warn('node status not read', err));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeIdsKey]);

  const stoppable = useMemo(
    () =>
      nodes.filter(
        (n) =>
          !n.removalStage &&
          (n.status === 'offline' || n.status === 'error') &&
          // Start cannot help these: the server is gone, the deploy never finished, or it is closed on chain.
          !liveStatuses[n.id]?.serverDown &&
          !['deploy-failed', 'closed'].includes(nodeHealth(n, liveStatuses[n.id]).state),
      ),
    [nodes, liveStatuses],
  );
  const running = useMemo(
    () => nodes.filter((n) => !n.removalStage && (n.status === 'online' || n.status === 'loading')),
    [nodes],
  );
  // A node whose deploy is running is not stuck (the main process skips it too).
  const deployingId = useApp((s) => (s.progress && !['done', 'error', 'cancelled'].includes(s.progress.phase) ? s.progress.nodeId : undefined));
  const stuckCount = useMemo(
    () => nodes.filter((n) => n.target === 'local' && n.status === 'loading' && !n.removalStage && n.registeredOnChain === false && n.id !== deployingId).length,
    [nodes, deployingId],
  );

  const handleReapStuck = async () => {
    const ok = await confirm({
      title: stuckCount > 0 ? (stuckCount === 1 ? t('Clear {stuckCount} stuck node?', { stuckCount }) : t('Clear {stuckCount} stuck nodes?', { stuckCount })) : t('Clear stuck nodes?'),
      body:
        t('Removes nodes stuck on "Starting" that never ran, along with their files on this computer.'),
      tone: 'warning',
      confirmLabel: t('Clear stuck'),
    });
    if (!ok) return;
    await reapStuckNodes();
  };

  const bulkAction = async (mode: 'start' | 'stop') => {
    let targets = mode === 'start' ? stoppable : running;
    if (targets.length === 0) return;
    const ok = await confirm({
      title: mode === 'start' ? t('Start {targets} nodes?', { targets: targets.length }) : t('Stop {targets} nodes?', { targets: targets.length }),
      body:
        mode === 'start'
          ? t('Starts every stopped node, on this computer and on your servers.')
          : t('Stops every running node. Their data is kept, and Start all brings them back.'),
      tone: mode === 'stop' ? 'warning' : 'info',
      confirmLabel: mode === 'start' ? t('Start all') : t('Stop all'),
    });
    if (!ok) return;

    if (mode === 'start' && targets.some((n) => n.target === 'local')) {
      const report = await window.api.system.report().catch(() => null);
      if (!report?.dockerReachable) {
        pushToast({
          title: t('Docker is not running'),
          body:
            report?.dockerError?.slice(0, 140) ??
            t('Start Docker Desktop first. You can do that in Manage Docker.'),
          tone: 'error',
        });
        // Docker is only needed on this computer: the nodes on servers are still started.
        targets = targets.filter((n) => n.target !== 'local');
        if (targets.length === 0) return;
      }
    }

    setBulkRunning(mode);
    const progressId = pushToast({
      title: mode === 'start' ? t('Starting {targets} nodes…', { targets: targets.length }) : t('Stopping {targets} nodes…', { targets: targets.length }),
      tone: 'info',
      durationMs: 60_000,
    });

    const results = await runWithLimit(targets, BULK_CONCURRENCY, async (n) => {
      if (mode === 'start') await window.api.nodes.start(n.id);
      else await window.api.nodes.stop(n.id);
    });

    dismissToast(progressId);
    const fulfilled = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.length - fulfilled;
    if (failed === 0) {
      pushToast({
        title: mode === 'start' ? t('Started {nodes}', { nodes: nodeCount(fulfilled) }) : t('Stopped {nodes}', { nodes: nodeCount(fulfilled) }),
        tone: 'success',
      });
    } else {
      // Each failed node by name with its own reason (the first three; the rest are counted).
      const lines = results.flatMap((r, i) =>
        r.status === 'rejected' ? [`${targets[i].moniker || targets[i].name}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`] : [],
      );
      pushToast({
        title: mode === 'start' ? t('Started {fulfilled}, {failed} failed', { fulfilled, failed }) : t('Stopped {fulfilled}, {failed} failed', { fulfilled, failed }),
        body: lines.slice(0, 3).join(' · ').slice(0, 300) + (lines.length > 3 ? ` · +${lines.length - 3}` : ''),
        tone: 'warn',
      });
    }

    await refreshNodes();
    for (const n of targets) void refreshStatus(n.id).catch((err: unknown) => console.warn('node status not read', err));
    setBulkRunning(null);
  };

  const removeDownNodes = async () => {
    const targets = attention.down.nodes;
    if (targets.length === 0) return;
    const many = targets.length > 1;
    const ok = await confirm({
      title: (many ? t('Remove {targets} nodes?', { targets: targets.length }) : t('Remove {targets} node?', { targets: targets.length })),
      body: (many ? t('{targets}. They are closed on chain and cannot be started again. The 1 tDVPN bond of each node and any earnings return to your wallet after about 1 hour.', { targets: targets.map((n) => n.moniker).join(', ') }) : t('{targets}. It is closed on chain and cannot be started again. The 1 tDVPN bond and any earnings return to your wallet after about 1 hour.', { targets: targets.map((n) => n.moniker).join(', ') })),
      tone: 'danger',
      confirmLabel: (many ? t('Remove {targets} nodes', { targets: targets.length }) : t('Remove {targets} node', { targets: targets.length })),
    });
    if (!ok) return;
    const results = await runWithLimit(targets, BULK_CONCURRENCY, (n) => window.api.nodes.remove(n.id));
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    pushToast({
      title: failed.length ? t('Removing {targets}, {failed} failed', { targets: targets.length - failed.length, failed: failed.length }) : (many ? t('Removing {targets} nodes', { targets: targets.length }) : t('Removing {targets} node', { targets: targets.length })),
      body: failed.length ? String(failed[0].reason?.message ?? failed[0].reason) : t('Each row shows its progress.'),
      tone: failed.length ? 'warn' : 'info',
    });
    await refreshNodes();
  };

  const bulkClaim = async () => {
    setBulkRunning('claim');
    try {
      await claimFrom(claimable);
    } finally {
      setBulkRunning(null);
    }
  };

  const counts = useMemo(() => {
    let local = 0;
    let ssh = 0;
    for (const n of nodes) {
      if (n.target === 'local') local++;
      else ssh++;
    }
    return { local, ssh };
  }, [nodes]);

  const filtered = useMemo(() => {
    return nodes.filter((n) => {
      if (targetFilter !== 'all' && n.target !== targetFilter) return false;
      if (protocolFilter !== 'all' && !inventoryProtocols(n).includes(protocolFilter)) return false;
      return true;
    });
  }, [nodes, targetFilter, protocolFilter]);
  // Nodes found from the wallet are server nodes of unknown protocol: they follow the Target filter
  // and only show under "all" protocols (they used to show under every filter, e.g. Local).
  const shownDiscovered = targetFilter !== 'local' && protocolFilter === 'all' ? discovered : [];

  // Pages run over the managed nodes first, then the view-only ones found from the wallet.
  const [pageSize, setPageSize] = useState<number>(savedPageSize);
  const [page, setPage] = useState(0);
  const totalRows = filtered.length + shownDiscovered.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const rowStart = safePage * pageSize;
  const rowEnd = Math.min(totalRows, rowStart + pageSize);
  const pageNodes = filtered.slice(rowStart, rowEnd);
  const pageDiscovered = shownDiscovered.slice(
    Math.max(0, rowStart - filtered.length),
    Math.max(0, rowEnd - filtered.length),
  );
  useEffect(() => {
    setPage(0);
  }, [targetFilter, protocolFilter, pageSize]);
  const changePageSize = (size: number) => {
    setPageSize(size);
    try {
      window.localStorage.setItem(PAGE_SIZE_KEY, String(size));
    } catch (err) {
      console.warn('nodes: could not save page size', err);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title={t('Nodes')}
        subtitle={
          nodes.length === 0 && discovered.length === 0
            ? t('No nodes deployed yet')
            : (discovered.length ? t('{local} local, {ssh} SSH, {nodes} total, {discovered} view only', { local: counts.local, ssh: counts.ssh, nodes: nodes.length, discovered: discovered.length }) : t('{local} local, {ssh} SSH, {nodes} total', { local: counts.local, ssh: counts.ssh, nodes: nodes.length }))
        }
        right={
          <>
            <span className="nd-recovery-actions">
              <button
                className="btn btn-secondary"
                onClick={() => void findMyNodes()}
                disabled={scanning || bulkRunning !== null}
                title={t('Find nodes your wallet funded that are missing from this list.')}
              >
                <MIcon name={scanning ? 'hourglass_top' : 'restore'} size={14} />
                {scanning ? t('Searching…') : t('Recover nodes')}
              </button>
              <RecoverNodesHelp align="right" />
            </span>
            <button
              className="btn btn-secondary"
              onClick={() => {
                void refreshNodes();
                for (const n of nodes) void refreshStatus(n.id, true).catch((err: unknown) => console.warn('node status not read', err));
              }}
              disabled={bulkRunning !== null}
            >
              <MIcon name="refresh" size={14} />
              {t('Refresh')}
            </button>
          </>
        }
      />

      {discovered.length > 0 ? (
        <NodesBanner
          label={t('Nodes to reconnect')}
          icon="link"
          tone="accent"
          title={t('{discovered} restored from your wallet', { discovered: nodeCount(discovered.length) })}
          body={t('Reconnect a server to restart, reprice or remove its node.')}
          action={<BannerButton primary icon="link" label={t('Reconnect servers')} onClick={() => openReconnect()} />}
        />
      ) : attention.login.nodes > 0 ? (
        <NodesBanner
          label={t('Servers that need a login')}
          icon="link"
          tone="accent"
          title={(attention.login.hosts.length === 1 ? t('Log in to your server to manage {nodes}', { nodes: nodeCount(attention.login.nodes) }) : t('Log in to {hosts} servers to manage {nodes}', { hosts: attention.login.hosts.length, nodes: nodeCount(attention.login.nodes) }))}
          body={(attention.login.hosts.length === 1 ? t('The app no longer has the login for this server. Without it you cannot restart or stop the nodes there.') : t('The app no longer has the login for these servers. Without it you cannot restart or stop the nodes there.'))}
          action={<BannerButton primary icon="link" label={t('Reconnect servers')} onClick={() => openReconnect()} />}
        />
      ) : null}
      {attention.down.nodes.length > 0 ? (
        <NodesBanner
          label={t('Servers that are down')}
          icon="cloud_off"
          tone="red"
          title={(attention.down.nodes.length === 1 ? (attention.down.hosts.length === 1 ? t('{nodes} is down because a server does not answer', { nodes: nodeCount(attention.down.nodes.length) }) : t('{nodes} is down because {hosts} servers do not answer', { nodes: nodeCount(attention.down.nodes.length), hosts: attention.down.hosts.length })) : (attention.down.hosts.length === 1 ? t('{nodes} are down because a server does not answer', { nodes: nodeCount(attention.down.nodes.length) }) : t('{nodes} are down because {hosts} servers do not answer', { nodes: nodeCount(attention.down.nodes.length), hosts: attention.down.hosts.length })))}
          body={(attention.down.hosts.length === 1 ? (attention.down.nodes.length === 1 ? t('{hosts}. Turn the server back on, or remove the node to get its bond back.', { hosts: attention.down.hosts.join(', ') }) : t('{hosts}. Turn the server back on, or remove the nodes to get their bonds back.', { hosts: attention.down.hosts.join(', ') })) : (attention.down.nodes.length === 1 ? t('{hosts}. Turn the servers back on, or remove the node to get its bond back.', { hosts: attention.down.hosts.join(', ') }) : t('{hosts}. Turn the servers back on, or remove the nodes to get their bonds back.', { hosts: attention.down.hosts.join(', ') })))}
          action={<BannerButton icon="delete" label={t('Remove {nodes}', { nodes: nodeCount(attention.down.nodes.length) })} onClick={() => void removeDownNodes()} />}
        />
      ) : null}

      <ReconnectServersModal
        open={reconnectOpen}
        servers={servers}
        downHosts={downHosts}
        initialHost={reconnectHost}
        onClose={() => setReconnectOpen(false)}
        onFinished={() => {
          void refreshNodes();
          void loadRecovery();
        }}
      />

      {nodes.length === 0 && discovered.length === 0 ? (
        <div className="card">
          <div className="card-body">
            <div
              className="flex flex-col items-center text-center"
              style={{ padding: '28px 24px', gap: 10 }}
            >
              <div
                className="rounded-2xl grid place-items-center"
                style={{
                  height: 64,
                  width: 64,
                  background:
                    'color-mix(in srgb, var(--accent) 14%, transparent)',
                  border:
                    '1px solid color-mix(in srgb, var(--accent) 35%, transparent)',
                  color: 'var(--accent)',
                }}
              >
                <MIcon name="dns" size={32} />
              </div>
              <div
                className="font-medium"
                style={{
                  color: 'var(--text)',
                  fontSize: 'clamp(18px, 2vw, 24px)',
                  lineHeight: 1.2,
                  letterSpacing: '-0.01em',
                }}
              >
                {t('No nodes deployed yet')}
              </div>
              <p
                className="max-w-lg"
                style={{
                  color: 'var(--text-muted)',
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                {t('Deploy your first node to start earning tDVPN: on this computer, or on your own server.')}
              </p>
              <div className="flex items-center gap-2 flex-wrap justify-center mt-1">
                <button
                  className="btn btn-primary"
                  onClick={() => navigate({ name: 'deploy-local' })}
                  style={{ fontSize: 14, padding: '10px 18px', height: 'auto' }}
                >
                  <MIcon name="desktop_windows" size={16} />
                  {t('Deploy locally')}
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => navigate({ name: 'deploy-ssh' })}
                  style={{ fontSize: 14, padding: '10px 18px', height: 'auto' }}
                >
                  <MIcon name="cloud" size={16} />
                  {t('Deploy via SSH')}
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={() => navigate({ name: 'deploy-ssh-batch' })}
                  style={{ fontSize: 14, padding: '10px 18px', height: 'auto' }}
                >
                  <MIcon name="grid_view" size={16} />
                  {t('Batch deploy')}
                </button>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <button
                    className="btn btn-ghost"
                    onClick={() => void findMyNodes()}
                    disabled={scanning}
                    style={{ fontSize: 14, padding: '10px 18px', height: 'auto' }}
                    title={t('Had nodes before? Find them from your wallet.')}
                  >
                    <MIcon name={scanning ? 'hourglass_top' : 'restore'} size={16} />
                    {scanning ? t('Searching…') : t('Recover nodes')}
                  </button>
                  <RecoverNodesHelp align="center" />
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="nd-filters nd-toolbar">
            <span className="sr-only" role="status">{t('{totalRows} of {nodes} nodes shown', { totalRows, nodes: nodes.length + discovered.length })}</span>
            <div className="nd-filter-controls">
              <div className="nd-hosting" role="group" aria-label={t('Filter by hosting')}>
                {([
                  ['all', t('All'), nodes.length + discovered.length],
                  ['local', t('Local'), counts.local],
                  ['remote', 'SSH', counts.ssh + discovered.length],
                ] as const).map(([target, label, count]) => (
                  <button type="button" key={target} aria-pressed={targetFilter === target}
                    onClick={() => setTargetFilter(target)}>
                    {label}<span>{count}</span>
                  </button>
                ))}
              </div>
              <label className="nd-protocol">
                <span>{t('Protocol')}</span>
                <select className="field-input" value={protocolFilter} onChange={(e) => setProtocolFilter(e.target.value as ProtocolFilter)}>
                  <option value="all">{t('All protocols')}</option>
                  {Object.entries(PROTOCOLS).map(([key, protocol]) => <option key={key} value={key}>{protocol.name}</option>)}
                </select>
              </label>
            </div>
            <div className="nd-fleet-actions" role="group" aria-label={t('Fleet actions')}>
              <button
                className="btn btn-secondary nd-start"
                onClick={() => void bulkAction('start')}
                disabled={stoppable.length === 0 || bulkRunning !== null}
                title={stoppable.length === 0 ? t('No stopped nodes.') : (stoppable.length === 1 ? t('Start {stoppable} stopped node', { stoppable: stoppable.length }) : t('Start {stoppable} stopped nodes', { stoppable: stoppable.length }))}
              >
                <MIcon name={bulkRunning === 'start' ? 'hourglass_top' : 'play_arrow'} size={15} filled />
                {bulkRunning === 'start' ? t('Starting…') : t('Start all')}
                {bulkRunning !== 'start' && stoppable.length > 0 && <span className="nd-action-count">{stoppable.length}</span>}
              </button>
              <button
                className="btn btn-danger nd-stop"
                onClick={() => void bulkAction('stop')}
                disabled={running.length === 0 || bulkRunning !== null}
                title={running.length === 0 ? t('No running nodes.') : (running.length === 1 ? t('Stop {running} running node', { running: running.length }) : t('Stop {running} running nodes', { running: running.length }))}
              >
                <MIcon name={bulkRunning === 'stop' ? 'hourglass_top' : 'stop'} size={15} filled />
                {bulkRunning === 'stop' ? t('Stopping…') : t('Stop all')}
                {bulkRunning !== 'stop' && running.length > 0 && <span className="nd-action-count">{running.length}</span>}
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => void bulkClaim()}
                disabled={claimable.length === 0 || bulkRunning !== null}
                title={
                  claimable.length === 0
                    ? t('Nothing to withdraw yet.')
                    : (claimable.length === 1 ? t('Withdraw about {totalClaimable} tDVPN from {claimable} node.', { totalClaimable: totalClaimable, claimable: claimable.length }) : t('Withdraw about {totalClaimable} tDVPN from {claimable} nodes.', { totalClaimable: totalClaimable, claimable: claimable.length }))
                }
              >
                <MIcon
                  name={bulkRunning === 'claim' ? 'hourglass_top' : 'payments'}
                  size={14}
                />
                {bulkRunning === 'claim'
                  ? t('Withdrawing…')
                  : claimable.length
                    ? t('Claim all ({totalClaimable})', { totalClaimable: totalClaimable })
                    : t('Claim all')}
              </button>
              {stuckCount > 0 ? (
                <button
                  className="btn btn-secondary"
                  onClick={() => void handleReapStuck()}
                  disabled={bulkRunning !== null}
                  title={(stuckCount === 1 ? t('Clear {stuckCount} node stuck on "Starting".', { stuckCount }) : t('Clear {stuckCount} nodes stuck on "Starting".', { stuckCount }))}
                  style={{ color: 'var(--yellow)' }}
                >
                  <MIcon name="cleaning_services" size={14} />
                  {t('Clear stuck ({stuckCount})', { stuckCount })}
                </button>
              ) : null}
            </div>
          </div>
          {filtered.length === 0 && shownDiscovered.length === 0 ? (
            <div className="card-body">
              <div className="empty-state">
                <MIcon name="filter_alt" size={24} />
                <div className="text-sm" style={{ color: 'var(--text-muted)' }}>
                  {t('No nodes match.')}
                </div>
              </div>
            </div>
          ) : (
            <div className="overflow-auto nd-inventory-scroll">
              <table className="tbl nd-inventory-table">
                <thead>
                  <tr>
                    <th scope="col">{t('Moniker')}</th>
                    <th scope="col">{t('Location')}</th>
                    <th scope="col" className="nd-compact-column">{t('Hosting')}</th>
                    <th scope="col">{t('Address')}</th>
                    <th scope="col">{t('Status')}</th>
                    <th scope="col" className="nd-protocol-column">{t('Protocols')}</th>
                    <th scope="col">{t('Withdrawable')}</th>
                    <th scope="col" className="nd-compact-column">{t('Created')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pageNodes.map((n) => {
                    const s = liveStatuses[n.id];
                    const address = n.target === 'local' ? `:${n.port}` : `${n.host}:${n.port}`;
                    const location = n.country ? countryName(n.country.toUpperCase()) : (n.countryName ?? t('Unknown'));
                    return (
                      <tr
                        key={n.id}
                        onClick={() => navigate({ name: 'node-details', id: n.id })}
                        style={{ cursor: 'pointer' }}
                      >
                        <td style={{ color: 'var(--text)', fontWeight: 500 }}>
                          <div className="nd-cell-content">
                            <MIcon name="dns" size={16} />
                            <span
                              className="truncate"
                              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                              title={n.moniker}
                            >
                              {n.moniker}
                            </span>
                          </div>
                          <small className="nd-compact-meta mono-inline" title={address}>{address}</small>
                        </td>
                        <td>
                          {n.target === 'local' ? (
                            <span className="nd-cell-content text-[11px]" style={{ color: 'var(--text)' }}>
                              <MIcon name="desktop_windows" size={14} />
                              <span className="truncate">{t('This device')}</span>
                            </span>
                          ) : (
                            <span className="nd-cell-content text-[11px]" style={{ color: 'var(--text)' }}>
                              <CountryFlag code={n.country} />
                              <span className="truncate" title={location}>{location}</span>
                            </span>
                          )}
                          <small className="nd-compact-meta">{n.target === 'local' ? t('Local') : 'SSH'}</small>
                        </td>
                        <td>
                          <span className={`chip ${n.target === 'local' ? 'chip-accent' : 'chip-success'}`}>
                            <MIcon name={n.target === 'local' ? 'desktop_windows' : 'cloud'} size={12} />
                            {n.target === 'local' ? t('Local') : 'SSH'}
                          </span>
                        </td>
                        <td>
                          <span
                            className="mono-inline text-[11px] block"
                            style={{ color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                            title={address}
                          >
                            {address}
                          </span>
                        </td>
                        <td>
                          <StatusChip
                            health={nodeHealth(n, s)}
                            removalStage={n.removalStage}
                            unbondsAt={n.unbondsAt}
                            pendingHostCleanup={n.pendingHostCleanup}
                          />
                        </td>
                        <td>
                          <ProtocolCell node={n} />
                        </td>
                        <td
                          className="mono-inline"
                          style={{ color: 'var(--text-muted)' }}
                          title={
                            n.pendingHostCleanup
                              ? t('The bond and node funds are back in your wallet. Only server cleanup is left.')
                              : n.removalStage
                                ? t('{balanceDVPN} on the node key, {value} revenue on chain, plus the 1 tDVPN bond', { balanceDVPN: fmtDVPN(n.balanceDVPN, 6), value: s?.revenueDVPN === undefined ? '—' : fmtDVPN(s.revenueDVPN, 6) })
                                : (s?.revenueReadAt ? t('{balanceDVPN} on the node key, {value} revenue on chain, read {revenueReadAt}', { balanceDVPN: fmtDVPN(n.balanceDVPN, 6), value: s?.revenueDVPN === undefined ? '—' : fmtDVPN(s.revenueDVPN, 6), revenueReadAt: relativeTime(s.revenueReadAt) }) : t('{balanceDVPN} on the node key, {value} revenue on chain', { balanceDVPN: fmtDVPN(n.balanceDVPN, 6), value: s?.revenueDVPN === undefined ? '—' : fmtDVPN(s.revenueDVPN, 6) }))
                          }
                        >
                          {withdrawableText([n], liveStatuses)} tDVPN
                          {n.removalStage && !n.pendingHostCleanup ? (
                            <span style={{ color: 'var(--text-dim)' }}>{t('+ 1 bond')}</span>
                          ) : null}
                        </td>
                        <td style={{ color: 'var(--text-muted)' }}>
                          {relativeTime(n.createdAt)}
                        </td>
                      </tr>
                    );
                  })}
                  {pageDiscovered.map((d) => (
                    <tr key={`found-${d.operatorAddress}`}>
                      <td style={{ color: 'var(--text)', fontWeight: 500 }}>
                        <div className="nd-cell-content">
                          <MIcon name="dns" size={16} />
                          <span className="truncate" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={d.moniker}>
                            {d.moniker}
                          </span>
                        </div>
                        <small className="nd-compact-meta mono-inline" title={d.host}>{d.host ?? t('server not known yet')}</small>
                      </td>
                      <td className="text-[11px]" style={{ color: 'var(--text-dim)' }}>—<small className="nd-compact-meta">SSH</small></td>
                      <td>
                        <span className="chip chip-success">
                          <MIcon name="cloud" size={12} />
                          SSH
                        </span>
                      </td>
                      <td>
                        <span
                          className="mono-inline text-[11px] block"
                          style={{ color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={d.host ?? undefined}
                        >
                          {d.host ?? t('server not known yet')}
                        </span>
                      </td>
                      <td>
                        {d.unverified ? (
                          <span
                            className="chip chip-warn"
                            title={t('Could not read this node on chain. Use Recover nodes to check again. Node key {operatorAddress}', { operatorAddress: d.operatorAddress })}
                          >
                            {t('Not verified')}
                          </span>
                        ) : (
                          <span className={`chip ${d.chainStatus === 0 ? 'chip-muted' : 'chip-accent'}`} title={d.nodePda ? t('Node account {nodePda}', { nodePda: d.nodePda }) : t('Node key {operatorAddress}', { operatorAddress: d.operatorAddress })}>
                            {d.chainStatus === 1 ? t('Listed on chain') : d.chainStatus === 0 ? t('Delisted') : t('On chain')}
                          </span>
                        )}
                      </td>
                      <td className="uppercase text-[11px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        —
                      </td>
                      <td>
                        <span className="chip chip-warn" title={t('Found from your wallet. Reconnect its server to manage it.')}>{t('View only')}</span>{' '}
                        <button className="btn btn-ghost" style={{ height: 26, padding: '0 8px', fontSize: 12 }} onClick={() => openReconnect(d.host)}>
                          {t('Reconnect')}
                        </button>
                      </td>
                      <td style={{ color: 'var(--text-muted)' }}>{relativeTime(d.fundedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div
                className="flex items-center justify-between gap-4 flex-wrap"
                style={{ padding: '10px 16px', borderTop: '1px solid var(--border)' }}
              >
                <span className="text-[12px]" style={{ color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums' }}>
                  {/* One page: the filter above already shows the count. */}
                  {pageCount > 1 ? t('Showing {rowStart} to {rowEnd} of {totalRows}', { rowStart: rowStart + 1, rowEnd, totalRows }) : null}
                </span>
                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-2">
                    <span className="text-xs" style={{ color: 'var(--text-dim)' }}>{t('Rows per page')}</span>
                    <div className="nd-hosting" role="group" aria-label={t('Rows per page')}>
                      {PAGE_SIZES.map((size) => (
                        <button type="button" key={size} aria-pressed={size === pageSize} onClick={() => changePageSize(size)}>{size}</button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPage(safePage - 1)}
                      disabled={safePage === 0}
                      aria-label={t('Previous page')}
                      title={t('Previous page')}
                    >
                      <MIcon name="chevron_left" size={14} />
                    </button>
                    <span
                      className="text-[12px]"
                      style={{ color: 'var(--text)', fontVariantNumeric: 'tabular-nums', minWidth: 76, textAlign: 'center' }}
                    >
                      {t('Page {safePage} of {pageCount}', { safePage: safePage + 1, pageCount })}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPage(safePage + 1)}
                      disabled={safePage >= pageCount - 1}
                      aria-label={t('Next page')}
                      title={t('Next page')}
                    >
                      <MIcon name="chevron_right" size={14} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function nodeCount(count: number): string {
  return count === 1 ? t('{count} node', { count }) : t('{count} nodes', { count });
}

function NodesBanner({ label, icon, tone, title, body, action }: { label: string; icon: string; tone: 'accent' | 'red'; title: string; body: string; action: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="flex items-center gap-4 flex-wrap"
      style={{
        padding: '16px 18px',
        borderRadius: 'var(--radius)',
        border: `1px solid color-mix(in srgb, var(--${tone}) 45%, transparent)`,
        background: `color-mix(in srgb, var(--${tone}) 10%, transparent)`,
      }}
    >
      <MIcon name={icon} size={32} />
      <div className="flex flex-col gap-1" style={{ flex: '1 1 320px', minWidth: 0 }}>
        <span className="font-medium" style={{ color: 'var(--text)', fontSize: 15 }}>{title}</span>
        <span className="text-[13px]" style={{ color: 'var(--text-dim)', lineHeight: 1.45, overflowWrap: 'anywhere' }}>{body}</span>
      </div>
      {action}
    </section>
  );
}

function BannerButton({ icon, label, primary, onClick }: { icon: string; label: string; primary?: boolean; onClick: () => void }) {
  return (
    <button className={primary ? 'btn btn-primary' : 'btn btn-danger'} onClick={onClick} style={{ height: 40, padding: '0 18px' }}>
      <MIcon name={icon} size={16} />
      {label}
    </button>
  );
}

export function StatusChip({
  health,
  removalStage,
  unbondsAt,
  pendingHostCleanup,
}: {
  health: NodeHealth;
  removalStage?: RemovalStage;
  unbondsAt?: string;
  pendingHostCleanup?: { reason: string };
}) {
  if (removalStage) {
    // Everything on chain is already settled here and the funds are back in the wallet;
    // only the remote box still holds our firewall rules and node directory, and that
    // needs SSH. Say so, or it reads as a hung removal.
    if (pendingHostCleanup) {
      return (
        <span
          className="chip chip-warn"
          title={t('The node is closed and its funds are back in your wallet. Firewall rules and files remain on the server. Reconnect to remove them. Last attempt: {reason}', { reason: t(pendingHostCleanup.reason) })}
        >
          {t('Reconnect to finish')}
        </span>
      );
    }
    // The unbonding stage is gated by the program (1 h), not by the app: say until when,
    // so a node waiting for its bond doesn't read as a hung removal.
    const due = removalStage === 'unbonding' && unbondsAt ? Date.parse(unbondsAt) : 0;
    const left = due ? due - Date.now() : 0;
    const label =
      removalStage === 'unbonding'
        ? left > 0
          ? t('Bond unlocks in {Math}m', { Math: Math.max(1, Math.round(left / 60_000)) })
          : t('Bond unlocked, finishing')
        : removalLabel(removalStage);
    return (
      <span
        className="chip chip-warn"
        title={
          removalStage === 'unbonding'
            ? t('The node is closed. Its 1 tDVPN bond unlocks at {value} and returns to your wallet automatically.', { value: unbondsAt ? new Date(unbondsAt).toLocaleTimeString(intlLocale()) : t('the end of the waiting period') })
            : [removalStep(removalStage), t('Removing the node. This continues after an app restart.')].filter(Boolean).join(' · ')
        }
      >
        {label}
      </span>
    );
  }
  const look = HEALTH_CHIP[health.tone];
  return (
    <span className={`chip ${look.chip}`} title={t(health.detail)}>
      {t(health.label)}
    </span>
  );
}

/** Chip colours per health tone; the words come from nodeHealth, shared with every other screen. */
export const HEALTH_CHIP: Record<NodeHealthTone, { chip: string; dot: string }> = {
  good: { chip: 'chip-success', dot: 'var(--green)' },
  busy: { chip: 'chip-warn', dot: 'var(--yellow)' },
  bad: { chip: 'chip-danger', dot: 'var(--red)' },
  neutral: { chip: 'chip-muted uppercase tracking-[0.06em]', dot: 'var(--text-muted)' },
};
