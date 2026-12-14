import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MIcon } from '../components/MIcon';
import { PageHeader } from '../components/PageHeader';
import { RelaySetup } from '../components/RelaySetup';
import { TablePager, usePager } from '../components/TablePager';
import { useApp } from '../store/app';
import { readNetwork, readRelay, useNetwork } from '../store/network';
import { isCarrierIp, isPrivateIp, rangeText, type NetworkFacts, type NetworkVerdictCode, type PortRange, type OutsideCheck } from '../../../shared/network';
import './system.css';
import './network.css';
import { fmtBytes } from '../lib/format';
import { fixed, t } from '../i18n';

const TONE: Record<NetworkVerdictCode, 'green' | 'yellow' | 'red' | 'off'> = {
  reachable: 'green', direct: 'green', ports: 'yellow', 'two-routers': 'yellow', carrier: 'red', closed: 'red', vpn: 'yellow', unknown: 'off', offline: 'red',
};
const ICON: Record<NetworkVerdictCode, string> = {
  reachable: 'check_circle', direct: 'check_circle', ports: 'router', 'two-routers': 'router', carrier: 'block', closed: 'block', vpn: 'vpn_lock', unknown: 'help', offline: 'cloud_off',
};

interface PortRow {
  id: string;
  name: string;
  /** A server's address; absent for a node on this computer. */
  host?: string;
  range: PortRange;
  viaRelay: boolean;
}

/** Can this network host a node, why, and what to do about it. */
export function Network() {
  const { nodes, navigate, pushToast, confirm, wallet } = useApp();
  const { status, relay } = useNetwork();
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState('');
  const [setup, setSetup] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [checked, setChecked] = useState<Record<string, OutsideCheck>>({});
  const [routerBusy, setRouterBusy] = useState(false);
  const [relayBusy, setRelayBusy] = useState(false);
  const live = useRef(true);

  const refreshRelay = useCallback(async () => {
    if (!wallet?.address) return;
    try {
      await readRelay();
    } catch (err) {
      console.warn('relay status not read', err);
    }
  }, [wallet?.address]);

  const read = useCallback(async (fresh: boolean) => {
    setReading(true);
    setFailed('');
    try {
      await readNetwork(fresh);
      // The verdict is on screen; cable or Wi-Fi, firewall and the rest follow.
      await readNetwork(false, true);
    } catch (err) {
      if (live.current) setFailed((err as Error).message);
    } finally {
      if (live.current) setReading(false);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void read(false);
    void refreshRelay();
    return () => { live.current = false; };
  }, [read, refreshRelay]);

  const locals = nodes.filter((n) => n.target === 'local' && !n.removalStage);
  const rowOf = (n: (typeof nodes)[number]): PortRow => ({
    id: n.id, name: n.moniker, host: n.target === 'remote' ? n.remoteUrl || n.host : undefined,
    range: { first: n.port, last: n.port + (n.portCount ?? 5) - 1 }, viaRelay: !!relay?.relay && n.target === 'local' && n.remoteUrl === relay.relay.publicIp,
  });
  const rows: PortRow[] = locals.length ? locals.map(rowOf) : [{ id: 'next', name: t('Next node'), range: { first: 20000, last: 20004 }, viaRelay: false }];
  const servers = nodes.filter((n) => n.target === 'remote' && !n.removalStage).map(rowOf);
  const portPager = usePager(rows.length + servers.length, { pageSize: 5 });
  const localPage = rows.slice(portPager.rowStart, portPager.rowEnd);
  const serverPage = servers.slice(Math.max(0, portPager.rowStart - rows.length), Math.max(0, portPager.rowEnd - rows.length));

  const checkPort = async (row: PortRow) => {
    setChecking(row.id);
    try {
      const r = row.id === 'next' ? await window.api.network.checkPort(row.range.first) : await window.api.network.checkNode(row.id);
      setChecked((c) => ({ ...c, [row.id]: r }));
      if (!row.host) await readNetwork(false, true);
    } catch (err) {
      pushToast({ tone: 'error', title: t('Could not check from outside'), body: (err as Error).message });
    } finally {
      setChecking(null);
    }
  };

  const openPorts = async (range: PortRange) => {
    setRouterBusy(true);
    try {
      const r = await window.api.network.openPorts(range);
      if (r.ok) {
        pushToast({ tone: 'success', title: t('Ports opened on the router'), body: t('Ports {ports}, TCP and UDP, now lead to this computer.', { ports: rangeText([range]) }) });
        await checkPort(rows[0]);
      } else pushToast({ tone: 'error', title: t('The router did not open the ports'), body: r.error && t(r.error) });
    } catch (err) {
      pushToast({ tone: 'error', title: t('The router did not open the ports'), body: (err as Error).message });
    } finally {
      setRouterBusy(false);
    }
  };

  const recheckRelay = async () => {
    setRelayBusy(true);
    try {
      const r = await window.api.relay.recheck();
      if (r.ok) pushToast({ tone: 'success', title: t('The relay works'), body: t('The tunnel is up and every node port is open.') });
      else pushToast({ tone: 'error', title: t('The relay does not work'), body: r.error && t(r.error) });
    } catch (err) {
      // No saved login: the window asks for it.
      console.warn('relay check needs the login', err);
      setSetup(true);
    } finally {
      setRelayBusy(false);
      void refreshRelay();
    }
  };

  const removeRelay = async (forgetServer = false): Promise<void> => {
    const users = relay?.nodeIds.length ?? 0;
    const ok = await confirm({
      title: forgetServer ? t('Remove the relay only here?') : t('Remove the relay?'),
      body: [
        forgetServer ? t('The server is not cleaned. Delete it at your provider.') : t('The tunnel is taken off the server and this computer. The server itself stays rented until you cancel it.'),
        users > 0 ? t('Your nodes on it get the public address of this connection back and restart. Users cannot reach them if your provider blocks incoming connections.') : '',
      ].filter(Boolean).join(' '),
      confirmLabel: t('Remove relay'),
      tone: 'danger',
    });
    if (!ok) return;
    setRelayBusy(true);
    try {
      const r = await window.api.relay.remove({ forgetServer });
      if (r.ok) pushToast({ tone: 'success', title: t('Relay removed') });
      else {
        pushToast({ tone: 'error', title: t('The relay was not removed'), body: r.error && t(r.error) });
        setRelayBusy(false);
        if (!forgetServer && (await window.api.relay.status()).relay) return await removeRelay(true);
      }
    } catch (err) {
      pushToast({ tone: 'error', title: t('The relay was not removed'), body: (err as Error).message });
    } finally {
      setRelayBusy(false);
      void refreshRelay();
    }
  };

  const f = status?.facts;
  const v = status?.verdict;
  const hasRelay = !!relay?.relay;
  const canOpen = v?.code === 'ports' && !!f?.router?.wanIp;
  const openRelaySetup = () => wallet?.address ? setSetup(true) : navigate({ name: 'wallet-setup' });

  return (
    <div className="sy-page nw-page">
      <PageHeader title={t('Network')} right={
        <button type="button" className="btn btn-secondary" disabled={reading} onClick={() => { void read(true); void refreshRelay(); }}>
          <MIcon name="refresh" size={14} />{reading ? t('Reading…') : t('Check again')}
        </button>
      } />

      {failed && <section className="card nw-verdict sy-tone-red"><MIcon name="error" size={26} /><div><h2>{t('The network could not be read')}</h2><p>{t(failed)}</p></div></section>}
      {!status && !failed && (
        <section className="card nw-verdict sy-tone-off" role="status">
          <span className="sy-spin" aria-hidden />
          <div><h2>{t('Reading your network')}</h2><p>{t('Asking the router and looking up the public address. This takes a few seconds.')}</p></div>
        </section>
      )}

      {f && v && (
        <>
          <section className={`card nw-verdict sy-tone-${TONE[v.code]}`}>
            <MIcon name={ICON[v.code]} size={26} />
            <div>
              <h2>{t(v.title)}</h2>
              <p>{t(v.body)}</p>
              {!v.sure && v.code !== 'unknown' && <p className="sy-caption">{t('This is the most likely reading. A check from outside proves it.')}</p>}
              {(v.code === 'carrier' || v.code === 'closed') && relay?.state === 'working' && <p className="nw-fixed"><MIcon name="check" size={14} />{t('Your relay gets around this.')}</p>}
              <div className="nw-actions">
                {canOpen && <button type="button" className="btn btn-primary" disabled={routerBusy} onClick={() => void openPorts(rows[0].range)}>{routerBusy ? t('Opening…') : t('Open ports on the router')}</button>}
                {(v.code === 'carrier' || v.code === 'closed' || v.code === 'two-routers' || v.code === 'unknown') && !hasRelay && (
                  <button type="button" className={`btn ${v.code === 'carrier' ? 'btn-primary' : 'btn-secondary'}`} onClick={openRelaySetup}>{t('Set up a relay')}</button>
                )}
                {v.code === 'carrier' && <button type="button" className="btn btn-secondary" onClick={() => navigate({ name: 'deploy-ssh' })}>{t('Deploy on a server instead')}</button>}
                {v.code !== 'offline' && v.code !== 'vpn' && v.code !== 'reachable' && (
                  <button type="button" className="btn btn-secondary" disabled={checking !== null} onClick={() => void checkPort(rows[0])}>
                    {checking !== null ? t('Checking from outside…') : t('Check from outside')}
                  </button>
                )}
                {(v.code === 'reachable' || v.code === 'direct' || v.code === 'ports') && locals.length === 0 && (
                  <button type="button" className="btn btn-secondary" onClick={() => navigate({ name: 'deploy-local' })}>{t('Deploy locally')}</button>
                )}
              </div>
            </div>
          </section>

          <PathCard f={f} code={v.code} />

          <div className="sy-grid sy-stretch nw-tools">
            <section className="card sy-card nw-tool" aria-labelledby="nw-node-ports-title">
              <header className="card-header sy-head"><div className="sy-head-main"><MIcon name="lan" size={16} /><h2 className="card-title" id="nw-node-ports-title">{t('Node ports')}</h2></div></header>
              <div>
                {servers.length > 0 && localPage.length > 0 && <div className="nw-group sy-label">{t('This computer')}</div>}
                <PortList rows={localPage} relayOk={relay?.state === 'working'} results={checked} checking={checking} onCheck={checkPort} />
                {serverPage.length > 0 && <div className="nw-group sy-label">{t('Servers')}</div>}
                <PortList rows={serverPage} results={checked} checking={checking} onCheck={checkPort} />
                {(v.code === 'ports' || v.code === 'two-routers') && f.gateway && (
                  <div className="sy-foot sy-caption">
                    {t('On the router, forward these ports, TCP and UDP, to {localIp}.', { localIp: f.localIp ?? t('this computer') })}{' '}
                    <a className="sy-link" href={`http://${f.gateway}/`} target="_blank" rel="noreferrer">{t('Open the router page')}</a>
                  </div>
                )}
                {portPager.pageCount > 1 && <TablePager pager={portPager} compact allowJump />}
              </div>
              <footer className="sy-foot nw-tool-foot sy-caption">{t('The check covers TCP. Test a connection on a node’s page also covers UDP.')}</footer>
            </section>

            <section className="card sy-card nw-tool" aria-labelledby="nw-relay-title">
              <header className="card-header sy-head">
                <div className="sy-head-main"><MIcon name="swap_calls" size={16} /><h2 className="card-title" id="nw-relay-title">{t('Relay')}</h2></div>
                {relay && <span className={`sy-tag sy-tone-${relay.state === 'working' ? 'green' : relay.state === 'none' ? 'off' : 'red'}`}>
                  {relay.state === 'working' ? t('Working') : relay.state === 'none' ? t('Not set') : relay.state === 'docker-off' ? t('Docker is off') : t('Not connected')}</span>}
              </header>
              {relay?.relay ? (
                <div>
                  <dl className="nw-facts nw-one">
                    <Fact label={t('Address')} value={relay.relay.publicIp} mono />
                    <Fact label={t('Nodes using it')} value={String(relay.nodeIds.length)} />
                    {!relay.otherNodes && relay.receivedBytes !== undefined && <Fact label={t('Traffic since it started')} value={fmtBytes(relay.receivedBytes + (relay.sentBytes ?? 0))} />}
                    <Fact label={t('Ports')} className="nw-relay-ports" value={relay.relay.ranges.length ? (
                      <bdi dir="ltr">{relay.relay.ranges.map((range, i, ranges) => (
                        <Fragment key={range.first}>
                          <span className="nw-range">{rangeText([range])}{i < ranges.length - 1 ? ',' : ''}</span>
                          {i < ranges.length - 1 && ' '}
                        </Fragment>
                      ))}</bdi>
                    ) : undefined} />
                  </dl>
                  <dl className="nw-relay-guide nw-relay-check">
                    <div>
                      <dt><MIcon name="check_circle" size={17} />{t('Check and repair')}</dt>
                      <dd>{t('Check tests the tunnel and the forwarded ports. Use Repair if the relay stops working.')}</dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <dl className="nw-relay-guide">
                  <div>
                    <dt><MIcon name="swap_calls" size={17} />{t('How the relay works')}</dt>
                    <dd>{t('A relay is a small server of yours with a public address. Users connect to it, and it passes their traffic to your node through a tunnel. Your node keeps running on this computer.')}</dd>
                  </div>
                  <div>
                    <dt><MIcon name="router" size={17} />{t('When to use a relay')}</dt>
                    <dd>{t('Use a relay when your provider blocks incoming connections or you cannot forward ports on your router.')}</dd>
                  </div>
                  <div>
                    <dt><MIcon name="cloud" size={17} />{t('Server and SSH access')}</dt>
                    <dd>{t('Have a Debian or Ubuntu server with a public IPv4 address and an SSH login ready. Keep Docker running on this computer.')}</dd>
                  </div>
                  <div>
                    <dt><MIcon name="dns" size={17} />{t('After setup')}</dt>
                    <dd>{t('Choose which local nodes use the relay. Each selected node restarts with the relay’s public address.')}</dd>
                  </div>
                </dl>
              )}
              <footer className="sy-foot nw-tool-foot nw-actions">
                {relay?.relay ? (
                  <>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={relayBusy} onClick={() => void recheckRelay()}>{relayBusy ? t('Working…') : t('Check')}</button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={relayBusy} onClick={() => setSetup(true)}>{t('Repair')}</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={relayBusy} onClick={() => void removeRelay()}>{t('Remove')}</button>
                  </>
                ) : (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={openRelaySetup}>{t('Set up a relay')}</button>
                )}
              </footer>
            </section>
          </div>

          <DetailsCard f={f} />
        </>
      )}

      {setup && <RelaySetup relay={relay?.relay} onClose={() => setSetup(false)} onChanged={() => void refreshRelay()} />}
    </div>
  );
}

// ─── Nodes and their ports ───

function PortList({ rows, relayOk = false, results, checking, onCheck }: { rows: PortRow[]; relayOk?: boolean; results: Record<string, OutsideCheck>; checking: string | null; onCheck: (row: PortRow) => Promise<void> }) {
  if (!rows.length) return null;
  return (
    <ul className="nw-ports">
      {rows.map((r) => {
        const o = results[r.id];
        return (
          <li key={r.id}>
            <div className="nw-port-detail">
              <div className="sy-text">{r.name}</div>
              <div className="sy-caption">
                {r.host && <><bdi>{r.host}</bdi>{', '}</>}
                <span className="nw-port-range">{t('Ports {ports}, TCP and UDP', { ports: rangeText([r.range]) })}</span>
              </div>
              {o?.error && <div className="sy-caption">{t(o.error)}</div>}
              {o?.state === 'closed' && r.host && <div className="sy-caption">{t('Open TCP and UDP {ports} in the firewall of your server provider.', { ports: rangeText([r.range]) })}</div>}
            </div>
            <div className="nw-port-actions">
              {r.viaRelay ? <span className={`sy-tag sy-tone-${relayOk ? 'green' : 'red'}`}>{relayOk ? t('Through the relay') : t('Relay not connected')}</span> : (
                <>
                  {o && <span className={`sy-tag sy-tone-${o.state === 'open' ? 'green' : o.state === 'closed' ? 'red' : 'off'}`} title={o.tried.join(', ')}>
                    {o.state === 'open' ? t('Open') : o.state === 'closed' ? t('Closed') : o.tried.length ? t('Not proven') : t('No answer')}</span>}
                  <button type="button" className="btn btn-secondary btn-sm" disabled={checking !== null} onClick={() => void onCheck(r)}>{checking === r.id ? t('Checking…') : t('Check')}</button>
                </>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ─── The way from this computer to the internet ───

function PathCard({ f, code }: { f: NetworkFacts; code: NetworkVerdictCode }) {
  const way = f.route.length ? f.route : f.ownRoute;
  const second = way.find((h) => h.ttl === 2)?.ip;
  const homeSecond = !!second?.startsWith('192.168.');
  const provider = way.filter((h) => h.ttl > (homeSecond ? 2 : 1) && (isPrivateIp(h.ip) || isCarrierIp(h.ip))).map((h) => h.ip!);
  const stops: { icon: string; label: string; detail?: string; blocked?: boolean }[] = [
    { icon: 'computer', label: t('This computer'), detail: f.localIp },
    ...(f.gateway && code !== 'direct' ? [{ icon: 'router', label: t('Router'), detail: f.gateway }] : []),
    ...(homeSecond ? [{ icon: 'router', label: t('Second router'), detail: second, blocked: code === 'two-routers' }] : []),
    { icon: 'cell_tower', label: t('Provider'), detail: f.provider ?? provider[0], blocked: code === 'carrier' },
    { icon: 'public', label: t('Internet'), detail: f.publicIp },
  ];
  return (
    <section className="card nw-path" aria-label={t('Way to the internet')}>
      {stops.map((s, i) => (
        <div key={i} className={`nw-stop${s.blocked ? ' is-blocked' : ''}`}>
          <MIcon name={s.icon} size={20} />
          <div className="sy-label">{s.label}</div>
          <div className="sy-caption truncate" title={s.detail}>{s.detail ?? '—'}</div>
          {s.blocked && <div className="nw-stop-note">{t('Incoming stops here')}</div>}
        </div>
      ))}
    </section>
  );
}

// ─── Everything that was read ───

function Fact({ label, value, mono, wait, className }: { label: string; value?: ReactNode; mono?: boolean; wait?: boolean; className?: string }) {
  return <div className={className}><dt className="sy-label">{label}</dt><dd className={mono ? 'sy-mono' : 'sy-text'}>{wait ? t('Reading…') : value || t('Not known')}</dd></div>;
}

function DetailsCard({ f }: { f: NetworkFacts }) {
  const d = f.details;
  const a = f.adapter;
  const kind = a && (a.kind === 'wired' ? t('Cable') : a.kind === 'wireless' ? t('Wi-Fi') : a.kind === 'tunnel' ? t('VPN') : a.name);
  const speed = a?.speedMbps ? (a.speedMbps >= 1000 ? `${fixed(a.speedMbps / 1000, 1)} Gbit/s` : `${a.speedMbps} Mbit/s`) : undefined;
  return (
    <section className="card sy-card">
      <div className="card-header sy-head"><div className="sy-head-main"><MIcon name="info" size={16} /><h2 className="card-title">{t('Details')}</h2></div></div>
      <dl className="nw-facts">
        <Fact label={t('Connection')} value={[kind, a?.wifiName].filter(Boolean).join(', ')} wait={!d} />
        <Fact label={t('Link speed')} value={speed} wait={!d} />
        {a?.signalPercent !== undefined && <Fact label={t('Wi-Fi signal')} value={`${a.signalPercent} %`} />}
        <Fact label={t('Local address')} value={f.localIp} mono />
        <Fact label={t('Router address')} value={f.gateway} mono />
        <Fact label={t('Router model')} value={f.router?.model ?? t('Does not answer (UPnP off)')} />
        {f.router?.wanIp && <Fact label={t('Router’s internet address')} value={f.router.wanIp} mono />}
        <Fact label={t('Public address')} value={f.publicIp} mono />
        <Fact label={t('Provider')} value={[f.provider, f.country].filter(Boolean).join(', ')} />
        <Fact label={t('DNS servers')} value={f.dns.slice(0, 3).join(', ')} mono />
        <Fact label={t('IPv6')} value={d?.ipv6 ? (d.ipv6Works ? t('Works') : t('Address, no connection')) : t('None')} wait={!d} />
        <Fact label={t('Outgoing UDP')} value={d?.udp === 'same' ? t('Works') : d?.udp === 'changes' ? t('Works, port changes per target') : d?.udp === 'blocked' ? t('Blocked') : undefined} wait={!d} />
        <Fact label={t('Delay to the internet')} value={f.latencyMs === undefined ? undefined : `${f.latencyMs} ms`} />
        <Fact label={t('Firewall')} value={d?.firewall ? `${d.firewall.name}, ${d.firewall.on ? t('on') : t('off')}` : undefined} wait={!d} />
        <Fact label="Docker" value={d?.docker ? t('Running') : t('Not running')} wait={!d} />
      </dl>
    </section>
  );
}
