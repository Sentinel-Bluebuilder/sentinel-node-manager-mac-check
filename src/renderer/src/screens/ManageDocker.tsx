import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { MIcon } from '../components/MIcon';
import { PAGE_SIZES, TablePager, usePager } from '../components/TablePager';
import { useApp } from '../store/app';
import { fmtAmount, fmtBytes } from '../lib/format';
import type { DeployedNode, DockerOverview } from '../../../shared/types';
import { ContainerIllustration } from './ContainerIllustration';
import './system.css';
import { rich, t } from '../i18n';

const REFRESH_MS = 5000;

export function ManageDocker() {
  const { pushToast, confirm } = useApp();
  const nodes = useApp((st) => st.nodes);
  const [overview, setOverview] = useState<DockerOverview | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const pendingCheck = useRef<symbol | null>(null);

  const load = useCallback(async (manual = false) => {
    if (pendingCheck.current && !manual) return;
    const check = Symbol();
    pendingCheck.current = check;
    if (manual) setLoading(true);
    try {
      const o = await window.api.docker.overview();
      if (pendingCheck.current === check) setOverview(o);
    } catch (e) {
      if (pendingCheck.current !== check) return;
      setOverview({
        reachable: false,
        error: (e as Error).message,
        containers: { total: 0, running: 0, paused: 0, stopped: 0 },
        images: { count: 0, sizeBytes: 0 },
        sentinelContainers: [],
        sentinelImages: [],
      });
    } finally {
      if (pendingCheck.current === check) {
        pendingCheck.current = null;
        setLoaded(true);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const onForceQuit = async () => {
    const ok = await confirm({
      title: t('Force-quit Docker Desktop?'),
      body: window.api.platform === 'win32'
        ? t('This ends Docker processes and shuts down all WSL distributions. Running containers stop immediately.')
        : t('This ends Docker Desktop and its helper processes. Running containers stop immediately.'),
      tone: 'danger',
      confirmLabel: t('Force-quit'),
    });
    if (!ok) return;
    setBusy('force-quit');
    try {
      const r = await window.api.docker.forceQuit();
      const failed = r.steps.filter((s) => !s.ok);
      if (r.quit && failed.length === 0) {
        pushToast({
          title: t('Docker Desktop terminated'),
          body: t('{steps} steps completed. Wait ~10 seconds before restarting Docker.', { steps: r.steps.length }),
          tone: 'success',
        });
      } else {
        const failedNames = failed.map((s) => s.name).join(', ') || r.error || 'unknown';
        pushToast({
          title: t('Force-quit finished with errors'),
          body: t('Some steps did not succeed: {failedNames}.', { failedNames }),
          tone: 'warn',
        });
      }
    } catch (e) {
      pushToast({
        title: t('Force-quit failed'),
        body: (e as Error).message,
        tone: 'error',
      });
    } finally {
      setBusy(null);
      void load();
    }
  };

  const onStopSentinel = async () => {
    const ok = await confirm({
      title: t('Stop all Sentinel containers?'),
      body: t('Takes every local Sentinel node offline. Earnings pause until you restart them from My Nodes. Container data stays on disk.'),
      tone: 'warning',
      confirmLabel: t('Stop containers'),
    });
    if (!ok) return;
    setBusy('stop-sentinel');
    try {
      const r = await window.api.docker.stopAllSentinel();
      pushToast({
        title: r.failed > 0 ? t('Stopped with errors') : t('Sentinel containers stopped'),
        body:
          r.stopped === 0 && r.failed === 0
            ? t('No running Sentinel containers found.')
            : (r.stopped === 1 ? (r.failed > 0 ? t('{stopped} container stopped, {failed} failed.', { stopped: r.stopped, failed: r.failed }) : t('{stopped} container stopped.', { stopped: r.stopped })) : (r.failed > 0 ? t('{stopped} containers stopped, {failed} failed.', { stopped: r.stopped, failed: r.failed }) : t('{stopped} containers stopped.', { stopped: r.stopped }))),
        tone: r.failed > 0 ? 'warn' : 'success',
      });
    } catch (e) {
      pushToast({ title: t('Unable to stop containers'), body: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(null);
      void load(true);
    }
  };

  const onPrune = async () => {
    const ok = await confirm({
      title: t('Prune dangling images?'),
      body: t('Removes unused, untagged images across this Docker engine. Tagged node images stay on disk.'),
      tone: 'info',
      confirmLabel: t('Prune now'),
    });
    if (!ok) return;
    setBusy('prune');
    try {
      const r = await window.api.docker.prune();
      pushToast({
        title: r.removed === 0 ? t('Nothing to prune') : t('Prune complete'),
        body:
          r.removed === 0
            ? t('No dangling images found.')
            : (r.removed === 1 ? t('{removed} image removed, {reclaimedBytes} reclaimed.', { removed: r.removed, reclaimedBytes: fmtBytes(r.reclaimedBytes) }) : t('{removed} images removed, {reclaimedBytes} reclaimed.', { removed: r.removed, reclaimedBytes: fmtBytes(r.reclaimedBytes) })),
        tone: 'success',
      });
    } catch (e) {
      pushToast({ title: t('Unable to prune images'), body: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(null);
      void load(true);
    }
  };

  const onOpenSettings = async () => {
    const r = await window.api.docker.openSettings().catch((e: unknown) => ({ ok: false as const, error: (e instanceof Error ? e.message : String(e)) }));
    if (r.ok) {
      pushToast({
        title: t('Opening Docker Desktop'),
        body: t('In Docker Desktop, click the gear icon and choose Resources to change memory and cores.'),
        tone: 'info',
      });
    } else {
      pushToast({
        title: t('Unable to open Docker Desktop'),
        body: r.error ?? t('Open Docker Desktop yourself and go to Settings, Resources.'),
        tone: 'warn',
      });
    }
  };

  const reachable = loaded && !!overview?.reachable;
  const canForceQuit = loaded && !!overview?.desktop?.installed;

  const refresh = (
    <button className="btn btn-secondary" onClick={() => void load(true)} disabled={loading}>
      <MIcon name="refresh" size={14} />
      {loading ? t('Refreshing…') : t('Refresh')}
    </button>
  );

  if (loaded && !reachable) {
    return (
      <div className="sy-page docker-page">
        <PageHeader title={t('Manage Docker')} subtitle={t('Docker runs the nodes on this computer.')} right={refresh} />
        <DockerOff
          overview={overview}
          busy={busy}
          nodes={nodes.filter((node) => node.target === 'local')}
          checking={loading}
          onRefresh={() => void load(true)}
          onForceQuit={onForceQuit}
        />
      </div>
    );
  }

  return (
    <div className="sy-page docker-console">
      <PageHeader title={t('Manage Docker')} subtitle={t('Docker runs the nodes on this computer.')} right={refresh} />

      <StatusCard overview={overview} loaded={loaded} />

      {!loaded || !overview ? (
        <div className="sy-cols">
          <div className="card skeleton" style={{ height: 220 }} />
          <div className="card skeleton" style={{ height: 220 }} />
        </div>
      ) : (
        <>
          <div className="docker-inventories">
            <ContainersCard overview={overview} busy={busy} onStopAll={onStopSentinel} />
            <ImagesCard overview={overview} busy={busy} onPrune={onPrune} />
          </div>
          <EngineCard overview={overview} onOpenSettings={() => void onOpenSettings()} />
          {canForceQuit && <RecoveryCard busy={busy} onForceQuit={onForceQuit} />}
        </>
      )}
    </div>
  );
}

// ─── Docker off ───

function dockerRecovery(overview: DockerOverview | null, customSocket: boolean) {
  const error = overview?.error ?? '';
  const reason = overview?.reason;
  const disconnected = /ENOENT|ECONNREFUSED|ECONNRESET|socket hang up/i.test(error);
  if (/EACCES|EPERM|permission denied|access (?:is )?denied|status code 403/i.test(error)) {
    return { title: t('Docker access denied'), body: t('Check that your account has permission to use the Docker socket, then check again.'), action: 'check' };
  }
  if (/ETIMEDOUT|timed? out|ESOCKETTIMEDOUT/i.test(error)) {
    return { title: t('Docker took too long to respond'), body: t('If the engine is starting, give it a moment. This page checks again automatically.'), action: 'check' };
  }
  if (customSocket && (disconnected || reason)) {
    return { title: t('Check the Docker socket'), body: t('Check the socket path in Settings, or clear it to let Node Manager find Docker automatically.'), action: 'settings' };
  }
  if (reason === 'desktop-not-installed') {
    return { title: t('Docker Desktop is needed'), body: t('Install Docker Desktop and open it to run nodes on this computer.'), action: 'install' };
  }
  if (reason === 'desktop-not-running' || (disconnected && overview?.desktop?.installed)) {
    return { title: t('Docker Desktop isn’t ready'), body: t('Open Docker Desktop to bring the local engine online. Your containers will appear here when it’s ready.'), action: overview?.desktop?.startable ? 'start' : 'check' };
  }
  if (reason === 'engine-not-running' || (disconnected && window.api.platform === 'linux')) {
    return { title: t('Docker Engine is offline'), body: t('Start the Docker service on this computer. Node Manager will reconnect automatically.'), action: 'check' };
  }
  return { title: t('Couldn’t read Docker status'), body: t('Check that the engine is running, then try again.'), action: 'check' };
}

function DockerOff({
  overview,
  busy,
  nodes,
  checking,
  onRefresh,
  onForceQuit,
}: {
  overview: DockerOverview | null;
  busy: string | null;
  nodes: DeployedNode[];
  checking: boolean;
  onRefresh: () => void;
  onForceQuit: () => void;
}) {
  const navigate = useApp((state) => state.navigate);
  const customSocket = useApp((state) => Boolean(state.settings?.dockerSocket?.trim()));
  const recovery = dockerRecovery(overview, customSocket);
  const [launch, setLaunch] = useState<'idle' | 'requesting' | 'waiting' | 'slow' | 'failed'>('idle');
  const [launchError, setLaunchError] = useState('');
  const starting = launch === 'requesting' || launch === 'waiting';
  useEffect(() => {
    if (launch !== 'waiting') return;
    const timer = window.setTimeout(() => setLaunch('slow'), 60_000);
    return () => window.clearTimeout(timer);
  }, [launch]);
  const start = async () => {
    setLaunchError('');
    setLaunch('requesting');
    try {
      const result = await window.api.docker.start();
      if (!result.started) throw new Error(result.error || t('The launcher did not start.'));
      setLaunch('waiting');
    } catch (error) {
      setLaunchError(error instanceof Error ? error.message : String(error));
      setLaunch('failed');
    }
    onRefresh();
  };
  const launchStatus = recovery.action === 'start' ? launch : 'idle';
  let { title, body } = recovery;
  if (launchStatus === 'requesting' || launchStatus === 'waiting') {
    title = t('Starting Docker Desktop');
    body = t('Waiting for the local engine. This page checks every five seconds and shows your containers when Docker is ready.');
  } else if (launchStatus === 'slow') {
    title = t('Still waiting for Docker');
    body = t('Open Docker Desktop and check its startup status. Node Manager is still checking for the engine.');
  } else if (launchStatus === 'failed') {
    title = t('Docker Desktop didn’t open');
    body = t('Open Docker Desktop from your applications, or try starting it again here.');
  }
  const details = launchStatus === 'failed' ? launchError : overview?.error;
  return (
    <>
      <section className="card docker-hero sy-in">
        <div className="docker-intro">
          <div role="status"><h2>{t(title)}</h2><p className="docker-lead">{t(body)}</p></div>
          <div className="docker-actions">
            {recovery.action === 'start' ? (
              <button className="btn btn-primary" onClick={() => void start()} disabled={busy !== null || starting}>
                <MIcon name="play_arrow" size={16} />
                {starting ? t('Starting…') : launchStatus === 'failed' ? t('Try again') : t('Start Docker Desktop')}
              </button>
            ) : recovery.action === 'settings' ? (
              <button className="btn btn-secondary" onClick={() => navigate({ name: 'settings' })}>{t('Open Settings')}</button>
            ) : recovery.action === 'install' ? (
              <a
                className="btn btn-primary"
                href="https://www.docker.com/products/docker-desktop/"
                target="_blank"
                rel="noreferrer"
              >
                <MIcon name="open_in_new" size={16} />
                {t('Install Docker Desktop')}
              </a>
            ) : (
              <button className="btn btn-secondary" onClick={onRefresh} disabled={checking}>
                <MIcon name="refresh" size={16} />
                {checking ? t('Checking…') : t('Check again')}
              </button>
            )}
          </div>
          {details && <details className="docker-error-detail"><summary>{t('Technical details')}</summary><p>{details}</p></details>}
        </div>
        <ContainerIllustration />
      </section>

      <section className="card docker-nodes">
        <header>
          <h2>{rich('Local nodes <0/>', undefined, [<span className="docker-count">{nodes.length}</span>])}</h2>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate({ name: 'nodes' })}>
            {t('My Nodes')}{' '}<MIcon name="arrow_forward" size={14} />
          </button>
        </header>
        {nodes.length ? (
          <ul>
            {nodes.map((node) => (
              <li key={node.id}>
                <button className="docker-node" onClick={() => navigate({ name: 'node-details', id: node.id })}>
                  <span className="docker-node-icon"><MIcon name="dns" size={20} /></span>
                  <span className="docker-node-name">
                    <strong>{node.moniker || node.name}</strong>
                    <span>{t('Port {port}', { port: node.port })}</span>
                  </span>
                  <span className="docker-node-state">
                    <MIcon name="pause_circle" size={14} />
                    {overview?.reason ? t('Waiting for Docker') : t('Status unavailable')}
                  </span>
                  <MIcon name="chevron_right" size={16} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="docker-empty">{t('No nodes deployed on this computer.')}</p>
        )}
      </section>

      {overview?.desktop?.installed && (
        <div className="docker-recovery">
          <MIcon name="build" size={18} />
          <div>
            <h2>{t('Docker recovery')}</h2>
            <p>{t('Force-quit if Docker is stuck starting and the tray menu won’t respond.')}</p>
          </div>
          <button
            className="btn btn-danger btn-sm"
            onClick={onForceQuit}
            disabled={busy !== null || starting}
            title={t('Force Docker Desktop to quit if it has stopped responding.')}
          >
            {busy === 'force-quit' ? t('Force-quitting…') : t('Force-quit Docker')}
          </button>
        </div>
      )}
    </>
  );
}

// ─── Status ───

function StatusCard({ overview, loaded }: { overview: DockerOverview | null; loaded: boolean }) {
  const reachable = loaded && !!overview?.reachable;
  const line = reachable
    ? [overview?.version ? t('Engine {version}', { version: overview.version }) : null, overview?.os ?? null, overview?.arch ?? null]
        .filter(Boolean)
        .join(', ')
    : t('Asking the Docker engine on this computer.');
  const nodes = overview?.sentinelContainers ?? [];
  const nodesRunning = nodes.filter((c) => c.state === 'running').length;
  return (
    <section className="card sy-card sy-in docker-overview">
      <div className="sy-hero">
        <img src="./brand/docker.svg" width="46" height="46" alt="" />
        <div className="sy-hero-main">
          <div className="sy-hero-title">
            {reachable ? t('Docker is running') : t('Checking Docker…')}
          </div>
          <div className="sy-caption">{t(line)}</div>
        </div>
      </div>
      {reachable && overview && (
        <div className="sy-strip sy-strip-top">
          <StripCell
            label={t('Nodes running')}
            value={`${nodesRunning}`}
            caption={t('of {nodes} on this computer', { nodes: nodes.length })}
          />
          <StripCell
            label={t('Containers running')}
            value={`${overview.containers.running}`}
            caption={t('of {total} in Docker', { total: overview.containers.total })}
            title={t('{paused} paused, {stopped} stopped', { paused: overview.containers.paused, stopped: overview.containers.stopped })}
          />
          <StripCell
            label={t('Container memory')}
            value={overview.totalMemoryMb ? fmtAmount(overview.totalMemoryMb / 1024, 1) : '—'}
            caption="GiB"
            title={t('The memory Docker gives its containers. On Windows this is usually less than the computer has.')}
          />
          <StripCell
            label={t('Container CPU')}
            value={overview.ncpu ? `${overview.ncpu}` : '—'}
            caption={t('Logical cores')}
            title={t('The processor cores Docker gives its containers.')}
          />
        </div>
      )}
    </section>
  );
}

function StripCell({
  label,
  value,
  caption,
  title,
}: {
  label: string;
  value: string;
  caption: string;
  title?: string;
}) {
  return (
    <div className="sy-cell" title={title}>
      <div className="sy-label">{t(label)}</div>
      <div className="sy-figure">{value}</div>
      <div className="sy-caption">{t(caption)}</div>
    </div>
  );
}

// ─── Lists ───

function newestFirst(a: { createdUnix: number; id: string }, b: { createdUnix: number; id: string }) {
  return b.createdUnix - a.createdUnix || a.id.localeCompare(b.id);
}

function ContainersCard({
  overview,
  busy,
  onStopAll,
}: {
  overview: DockerOverview;
  busy: string | null;
  onStopAll: () => void;
}) {
  const list = useMemo(() => [...overview.sentinelContainers].sort(newestFirst), [overview.sentinelContainers]);
  const pager = usePager(list.length, 'docker-containers-page-size');
  const anyRunning = list.some((c) => c.state === 'running');
  return (
    <section aria-label={t('Node containers')} className="card sy-card sy-in" style={{ animationDelay: '40ms' }}>
      <div className="card-header sy-head">
        <div className="sy-head-main">
          <MIcon name="dns" size={16} />
          <div className="card-title">{t('Node containers')}</div>
          <div className="sy-caption">{list.length}</div>
        </div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={onStopAll}
          disabled={busy !== null || !anyRunning}
          title={
            anyRunning
              ? t('Takes every node on this computer offline. Start them again from My Nodes.')
              : t('No node is running.')
          }
        >
          <MIcon name="stop" size={14} />
          {busy === 'stop-sentinel' ? t('Stopping…') : t('Stop all')}
        </button>
      </div>
      {list.length === 0 ? (
        <div className="sy-quiet sy-caption">
          <MIcon name="info" size={16} />
          {t('No node containers yet. Deploy a node on this computer to create one.')}
        </div>
      ) : (
        <ul className="sy-list" key={`${pager.page}-${pager.pageSize}`}>
          {list.slice(pager.rowStart, pager.rowEnd).map((c) => (
            <li key={c.id} className="sy-item">
              <span className="sy-item-state">
                <span className={`sy-tag sy-tone-${c.state === 'running' ? 'green' : 'off'}`}>
                  {c.state === 'running' ? t('Running') : c.state === 'exited' ? t('Stopped') : c.state}
                </span>
              </span>
              <span className="sy-text sy-item-name">{c.name}</span>
              <span className="sy-caption">{c.status}</span>
            </li>
          ))}
        </ul>
      )}
      {list.length > PAGE_SIZES[0] && <TablePager pager={pager} compact allowJump />}
    </section>
  );
}

function ImagesCard({
  overview,
  busy,
  onPrune,
}: {
  overview: DockerOverview;
  busy: string | null;
  onPrune: () => void;
}) {
  const list = useMemo(() => [...overview.sentinelImages].sort(newestFirst), [overview.sentinelImages]);
  const pager = usePager(list.length, 'docker-images-page-size');
  return (
    <section aria-label={t('Node images')} className="card sy-card sy-in" style={{ animationDelay: '80ms' }}>
      <div className="card-header sy-head">
        <div className="sy-head-main">
          <MIcon name="layers" size={16} />
          <div className="card-title">{t('Node images')}</div>
          <div className="sy-caption sy-head-note">
            {list.length}
          </div>
        </div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={onPrune}
          disabled={busy !== null}
          title={t('Removes leftover layers from old builds. Node images are kept.')}
        >
          <MIcon name="cleaning_services" size={14} />
          {busy === 'prune' ? t('Cleaning…') : t('Clean up')}
        </button>
      </div>
      {list.length === 0 ? (
        <div className="sy-quiet sy-caption">
          <MIcon name="info" size={16} />
          {t('No node images yet. The first deploy downloads one.')}
        </div>
      ) : (
        <ul className="sy-list" key={`${pager.page}-${pager.pageSize}`}>
          {list.slice(pager.rowStart, pager.rowEnd).map((img) => (
            <li key={img.id} className="sy-item">
              <span className="sy-mono sy-item-name">{img.tag}</span>
              <span className="sy-caption sy-num">{fmtBytes(img.sizeBytes)}</span>
            </li>
          ))}
        </ul>
      )}
      {list.length > PAGE_SIZES[0] && <TablePager pager={pager} compact allowJump />}
      <div className="docker-image-total sy-caption">
        {rich('Docker total <0/>', undefined, [<strong>{overview.images.count} {overview.images.count === 1 ? t('image') : t('images')} · {fmtBytes(overview.images.sizeBytes)}</strong>])}
      </div>
    </section>
  );
}

// ─── Side column ───

function EngineCard({
  overview,
  onOpenSettings,
}: {
  overview: DockerOverview;
  onOpenSettings: () => void;
}) {
  const isLinux = window.api.platform === 'linux';
  return (
    <section className="card docker-engine sy-in" style={{ animationDelay: '40ms' }}>
      <header className="docker-engine-heading">
        <MIcon name="settings_suggest" size={21} />
        <h2>{t('Engine')}</h2>
        <dl className="docker-engine-versions">
          <KeyValue k={t('Version')} v={overview.version} />
          <KeyValue k="API" v={overview.apiVersion} />
        </dl>
      </header>
      <div className="docker-engine-details">
        <dl>
          <KeyValue k={t('System')} v={overview.os} />
          <KeyValue k={t('Processor type')} v={overview.arch} mono />
        </dl>
        <dl>
          <KeyValue k={t('Kernel')} v={overview.kernel} mono />
          <KeyValue k={t('Data folder')} v={overview.rootDir} mono />
        </dl>
      </div>
      <div className="docker-engine-footer">
        <div className="sy-caption">
          {isLinux
            ? t('Adjust CPU and memory in /etc/docker/daemon.json, then restart Docker.')
            : t('Adjust CPU and memory in Settings → Resources.')}
        </div>
        {!isLinux && (
          <button
            className="btn btn-secondary btn-sm"
            onClick={onOpenSettings}
            title={t('Changing these restarts Docker, which stops running nodes.')}
          >
            <MIcon name="open_in_new" size={14} />
            {t('Open Docker Desktop')}
          </button>
        )}
      </div>
    </section>
  );
}

function KeyValue({ k, v, mono }: { k: string; v?: string; mono?: boolean }) {
  return (
    <div>
      <dt className="sy-caption">{k}</dt>
      <dd className={mono ? 'sy-mono' : 'sy-text'}>{v || '—'}</dd>
    </div>
  );
}

function RecoveryCard({ busy, onForceQuit }: { busy: string | null; onForceQuit: () => void }) {
  return (
    <section className="card docker-recovery sy-in">
      <MIcon name="build" size={18} />
      <div>
        <h2>{t('Recovery')}</h2>
        <p>{t('Force-quit if Docker stops responding. Local nodes stop until Docker restarts.')}</p>
      </div>
        <button
          className="btn btn-danger btn-sm"
          onClick={onForceQuit}
          disabled={busy !== null}
          title={t('Ends every Docker process, shuts WSL down and stops the Docker service.')}
        >
          <MIcon name="power_settings_new" size={14} />
          {busy === 'force-quit' ? t('Force-quitting…') : t('Force-quit Docker')}
        </button>
    </section>
  );
}
