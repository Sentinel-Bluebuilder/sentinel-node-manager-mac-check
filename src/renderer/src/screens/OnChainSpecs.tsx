import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import type React from 'react';
import { ProcessorIdentity, NodeShare } from '../components/HardwareSnapshot';
import { PageHeader } from '../components/PageHeader';
import { MIcon } from '../components/MIcon';
import { useApp } from '../store/app';
import { KIND_ICON } from '../lib/events';
import { relativeTime, shortAddr } from '../lib/format';
import type {
  AppEvent,
  DockerOverview,
  LocalSystemReport,
} from '../../../shared/types';
import './system.css';
import { fixed, intlLocale, rich, t } from '../i18n';

export function OnChainSpecs() {
  const pushToast = useApp((s) => s.pushToast);
  const nodes = useApp((s) => s.nodes);
  const navigate = useApp((s) => s.navigate);

  const [report, setReport] = useState<LocalSystemReport | null>(null);
  const [docker, setDocker] = useState<DockerOverview | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [events, setEvents] = useState<AppEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const firstLoadRef = useRef(true);
  const cancelledRef = useRef(false);

  const loadSystem = useCallback(async () => {
    setRefreshing(true);
    try {
      const [r, d] = await Promise.all([
        window.api.system.report(),
        window.api.docker.overview().catch(() => null),
      ]);
      setReport(r);
      setDocker(d);
    } catch (e) {
      pushToast({
        title: t('Could not read this computer'),
        body: e instanceof Error ? e.message : String(e),
        tone: 'error',
      });
    } finally {
      setRefreshing(false);
    }
  }, [pushToast]);

  const [eventsFailed, setEventsFailed] = useState(false);
  const loadEvents = useCallback(async () => {
    if (firstLoadRef.current) setLoadingEvents(true);
    try {
      const next = await window.api.events.list(5000);
      if (!cancelledRef.current) {
        setEvents(next);
        setEventsFailed(false);
      }
    } catch (err) {
      // Said on the page: an unreadable record must not look like "No specs posted yet".
      console.warn('specs list could not be read', err);
      if (!cancelledRef.current) setEventsFailed(true);
    } finally {
      if (firstLoadRef.current && !cancelledRef.current) setLoadingEvents(false);
      firstLoadRef.current = false;
    }
  }, []);

  useEffect(() => {
    void loadSystem();
  }, [loadSystem]);

  useEffect(() => {
    cancelledRef.current = false;
    void loadEvents();
    const off = window.api.events.onChanged(() => void loadEvents());
    return () => {
      cancelledRef.current = true;
      off();
    };
  }, [loadEvents]);

  const specsEvents = useMemo(
    () => events.filter((e) => e.kind === 'specs-reported'),
    [events],
  );
  const nodeNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of nodes) m.set(n.id, n.moniker);
    return m;
  }, [nodes]);

  const publishPending = nodes.some((n) => n.specsPublishPending);

  return (
    <div className="sy-page sy-specs-page">
      <PageHeader
        title={t('On-chain specs reporting')}
        right={
          <>
            {publishPending ? (
              <span className="sy-tag sy-tone-accent" title={t('A node is publishing its specs now.')}>
                <span className="sy-spin" aria-hidden="true" />
                {t('Publishing')}
              </span>
            ) : (
              <span
                className="sy-tag sy-tone-green"
                title={t('Every deploy publishes the node\'s specs. Publish again from the node\'s page.')}
              >
                {t('Enabled')}
              </span>
            )}
            <button
              className="btn btn-secondary"
              onClick={() => void loadSystem()}
              disabled={refreshing}
              title={t('Read this computer and Docker again')}
            >
              <MIcon name="refresh" size={14} />
              {refreshing ? t('Refreshing…') : t('Refresh')}
            </button>
          </>
        }
      />

      {report ? (
        <SnapshotCard report={report} docker={docker} />
      ) : (
        <div className="card skeleton" style={{ minHeight: 150 }} />
      )}
      <div className="sy-split">
        <div className="sy-stack">
          <ExplainerCard />
          {report && <MemoCard report={report} docker={docker} />}
        </div>

        <section className="card sy-card sy-specs-feed">
          <div className="card-header sy-head">
            <div className="sy-head-main">
              <MIcon name="history" size={16} />
              <h2 className="card-title">{t('On-chain specs feed')}</h2>
            </div>
            <div className="sy-caption">
              {specsEvents.length === 0
                ? t('No posts yet')
                : (specsEvents.length === 1 ? t('{specsEvents} post', { specsEvents: specsEvents.length }) : t('{specsEvents} posts', { specsEvents: specsEvents.length }))}
            </div>
          </div>
          <div className="sy-scroll flex-1">
            {loadingEvents && events.length === 0 ? (
              <div className="loading-state">{t('Loading…')}</div>
            ) : eventsFailed && events.length === 0 ? (
              <div className="sy-empty" role="alert">
                <div className="sy-empty-icon">
                  <MIcon name="error" size={24} />
                </div>
                <div className="empty-state-title">{t('The activity record could not be read')}</div>
                <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => void loadEvents()}>
                  {t('Retry')}
                </button>
              </div>
            ) : specsEvents.length === 0 ? (
              <div className="sy-empty">
                <div className="sy-empty-icon">
                  <MIcon name="receipt_long" size={24} />
                </div>
                <div className="empty-state-title">{t('No specs posted yet')}</div>
                <div className="sy-text" style={{ color: 'var(--text-dim)' }}>
                  {t('Deploy a node and its specs post appears here.')}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ marginTop: 8 }}
                  onClick={() => navigate({ name: 'deploy-local' })}
                >
                  {t('Deploy a node')}
                </button>
              </div>
            ) : (
              <ul className="sy-feed">
                {specsEvents.map((e) => {
                  const Icon = KIND_ICON[e.kind];
                  const moniker = e.relatedNodeId ? nodeNameById.get(e.relatedNodeId) : null;
                  return (
                    <li key={e.id} className="sy-post">
                      <div className="sy-post-icon">
                        <Icon size={16} weight="regular" />
                      </div>
                      <div className="min-w-0">
                        <div className="sy-row-title">{postTitle(e.title)}</div>
                        {e.subtitle && <div className="sy-caption">{postDetail(e.subtitle)}</div>}
                        <div className="sy-post-meta">
                          <span title={new Date(e.timestamp).toLocaleString(intlLocale())}>
                            {relativeTime(e.timestamp)}
                          </span>
                          {moniker && e.relatedNodeId && (
                            <button
                              type="button"
                              className="sy-link"
                              onClick={() => navigate({ name: 'node-details', id: e.relatedNodeId! })}
                              title={t('Open this node')}
                            >
                              <MIcon name="dns" size={14} />
                              {t('Open node')}
                            </button>
                          )}
                          {e.txHash && (
                            <a
                              className="sy-link"
                              href={`https://explorer.solana.com/tx/${e.txHash}?cluster=devnet`}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={t('Open transaction {txHash} on Solana Explorer', { txHash: e.txHash })}
                            >
                              <span className="sy-mono" style={{ color: 'inherit' }}>
                                {shortAddr(e.txHash, 6, 4)}
                              </span>
                              <MIcon name="open_in_new" size={14} />
                            </a>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

/** The stored title names the event; in this list every row is one, so only the node name is shown. */
function postTitle(title: string): string {
  return title.replace(/^Specs reported on-chain:\s*/i, '') || title;
}

/** Memory in GiB, as on the rest of the screen (stored events carry MiB). */
function postDetail(subtitle: string): string {
  return subtitle.replace(/(\d+) MiB RAM/, (_, mb: string) => t('{mb} GiB memory', { mb: fixed(Number(mb) / 1024, 1) }));
}

function ExplainerCard() {
  return (
    <section className="card sy-card sy-in" style={{ flexShrink: 0 }}>
      <div className="card-header sy-head">
        <div className="sy-head-main">
          <MIcon name="receipt_long" size={16} />
          <h2 className="card-title">{t('What gets published')}</h2>
        </div>
        <div className="sy-caption">{t('Once per deploy, signed by the node')}</div>
      </div>
      <div className="sy-facts">
        <Fact icon="memory" title={t('Processor')} text={t('The model name.')} />
        <Fact icon="developer_board" title={t('Cores')} text={t('In the computer, and how many the node can use.')} />
        <Fact icon="memory_alt" title={t('Memory')} text={t('In the computer, and how much the node can use.')} />
        <Fact
          icon="search"
          title={t('How it is found')}
          text={
            <>
              {rich('A memo starting <0/> on a transfer the node sends itself.', undefined, [<span className="sy-mono">{t('specs:v1:')}</span>])}
            </>
          }
        />
      </div>
    </section>
  );
}

function Fact({ icon, title, text }: { icon: string; title: string; text: React.ReactNode }) {
  return (
    <div className="sy-fact">
      <div className="sy-post-icon">
        <MIcon name={icon} size={16} />
      </div>
      <div className="min-w-0">
        <div className="sy-row-title">{t(title)}</div>
        <div className="sy-caption">{text}</div>
      </div>
    </div>
  );
}

/** This computer's hardware, and the share of it Docker gives a node. */
function SnapshotCard({
  report,
  docker,
}: {
  report: LocalSystemReport;
  docker: DockerOverview | null;
}) {
  const { snapshot, crProbed, rrProbed } = buildSpecsPreview(report, docker);
  const probed = crProbed && rrProbed;
  const gb = (mb: number) => (mb > 0 ? fixed(mb / 1024, 1) : '—');
  return (
    <section className="card sy-card sy-in sy-specs-snapshot">
      <div className="card-header sy-head">
        <div className="sy-head-main">
          <MIcon name="memory" size={16} />
          <h2 className="card-title">{t('Snapshot for this machine')}</h2>
        </div>
        {probed ? (
          <div className="sy-caption">{t('Available to the node, of the total')}</div>
        ) : (
          <span className="sy-tag sy-tone-yellow">{t('Estimate')}</span>
        )}
      </div>
      <div className="sy-section">
        <ProcessorIdentity model={snapshot.cpu} />
        <div className="sy-meters">
          <NodeShare
            icon="developer_board"
            name={t('Cores')}
            available={String(snapshot.cr)}
            total={String(snapshot.c)}
            ratio={snapshot.c > 0 ? snapshot.cr / snapshot.c : 0}
          />
          <NodeShare
            icon="memory_alt"
            name={t('Memory')}
            available={gb(snapshot.rr)}
            total={`${gb(snapshot.r)} GiB`}
            ratio={snapshot.r > 0 ? snapshot.rr / snapshot.r : 0}
          />
        </div>
        {!probed && (
          <div className="sy-notice sy-tone-yellow">
            <MIcon name="warning" size={16} />
            <div className="sy-caption">
              {t('Docker is not running, so these show the whole computer. Start Docker and refresh for the real limit, which is usually lower.')}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/** The exact memo a node on this computer would post, field by field. */
function MemoCard({
  report,
  docker,
}: {
  report: LocalSystemReport;
  docker: DockerOverview | null;
}) {
  const { snapshot, memo, bytes } = buildSpecsPreview(report, docker);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(memo);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch (err) {
      console.warn('[specs] clipboard unavailable', (err as Error).message);
    }
  };
  return (
    <section className="card sy-card sy-memo-card sy-in" style={{ flexShrink: 0, animationDelay: '80ms' }}>
      <div className="card-header sy-head">
        <div className="sy-head-main">
          <MIcon name="data_object" size={16} />
          <h2 className="card-title">{t('On-chain memo preview')}</h2>
        </div>
        <div className="sy-caption">
          {rich('<0/> of 240 bytes', undefined, [<span className="sy-num">{bytes}</span>])}
        </div>
      </div>
      <div className="sy-section">
        <div className="sy-memo-code">
          <pre className="sy-code" dir="ltr"><code>{memo}</code></pre>
          <button
            type="button"
            className="sy-icon-btn"
            onClick={() => void copy()}
            title={copied ? t('Copied') : t('Copy')}
            aria-label={t('Copy the memo')}
          >
            <MIcon name={copied ? 'check' : 'content_copy'} size={16} />
          </button>
        </div>
        <dl className="sy-fields">
          <Field k="cpu" desc={t('Processor model')} v={snapshot.cpu} />
          <Field k="c" desc={t('Cores in the computer')} v={String(snapshot.c)} />
          <Field k="cr" desc={t('Cores the node can use')} v={String(snapshot.cr)} />
          <Field k="r" desc={t('Memory in the computer (MiB)')} v={String(snapshot.r)} />
          <Field k="rr" desc={t('Memory the node can use (MiB)')} v={String(snapshot.rr)} />
        </dl>
      </div>
    </section>
  );
}

function Field({ k, desc, v }: { k: string; desc: string; v: string }) {
  return (
    <div className="sy-field">
      <dt><code className="sy-field-key">{k}</code><span>{desc}</span></dt>
      <dd className="sy-text sy-num sy-field-val">{v}</dd>
    </div>
  );
}

function buildSpecsPreview(
  report: LocalSystemReport,
  docker: DockerOverview | null,
): {
  snapshot: { cpu: string; c: number; cr: number; r: number; rr: number };
  memo: string;
  bytes: number;
  /** True only when cr/rr came from a live Docker engine probe. When false,
   *  they fall back to the host totals — an UPPER BOUND, not the real WSL2 VM
   *  ceiling, which we can't measure while the engine is down. */
  crProbed: boolean;
  rrProbed: boolean;
} {
  const cpu = (report.cpuModel ?? t('Unknown CPU')).replace(/\s+/g, ' ').trim().slice(0, 64);
  const c = Number.isFinite(report.cpuCores) ? report.cpuCores : 0;
  const r = Number.isFinite(report.memoryMb) ? report.memoryMb : 0;
  const dockerOk = !!docker && docker.reachable;
  const crProbed =
    dockerOk && Number.isFinite(docker!.ncpu) && docker!.ncpu! > 0;
  const rrProbed =
    dockerOk &&
    Number.isFinite(docker!.totalMemoryMb) &&
    docker!.totalMemoryMb! > 0;
  const cr = crProbed ? docker!.ncpu! : c;
  const rr = rrProbed ? docker!.totalMemoryMb! : r;
  const snapshot = { cpu, c, cr, r, rr };
  const memo = `specs:v1:${JSON.stringify(snapshot)}`;
  return {
    snapshot,
    memo,
    bytes: new TextEncoder().encode(memo).length,
    crProbed,
    rrProbed,
  };
}
