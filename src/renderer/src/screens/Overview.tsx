import { useCallback, useEffect, useMemo, useState } from 'react';
import type { NetworkSnapshot } from '../../../shared/types';
import { GetStarted } from '../components/GetStarted';
import { useApp } from '../store/app';
import { usageBytes } from '../../../shared/usage';
import { nodeHealth } from '../../../shared/node-health';
import { relativeTime } from '../lib/format';
import type { HomeData } from './overview/shared';
import { Horizon } from './overview/horizon';
import { connectedToAll } from '../lib/users';
import { onNodeRead } from '../lib/node-read';

export function Overview() {
  const {
    nodes,
    events,
    wallet,
    navigate,
    refreshWallet,
    refreshNodes,
    refreshEvents,
    liveStatuses,
    refreshStatus,
  } = useApp();

  useEffect(() => {
    for (const n of nodes) {
      if (!liveStatuses[n.id]) void refreshStatus(n.id).catch((err: unknown) => console.warn('node status not read', err));
    }
    // Push updates via onLiveStatus keep liveStatuses fresh; we only prime
    // entries that have never been seen. Intentionally exclude liveStatuses
    // from deps — its identity changes on every push and would re-trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, refreshStatus]);

  const totals = useMemo(() => {
    let online = 0;
    let pending = 0;
    let earned: number | null = null;
    for (const n of nodes) {
      const s = liveStatuses[n.id];
      if (s && nodeHealth(n, s).state === 'online') {
        online++;
      }
      pending += s?.revenueDVPN ?? 0;
      if (s?.earnedDVPN !== undefined) earned = (earned ?? 0) + s.earnedDVPN;
    }
    const earnings = nodes.reduce((sum, n) => sum + n.balanceDVPN, 0);
    // Undefined when no node's sessions could be read: the count is unknown, not 0.
    return { connected: connectedToAll(nodes, liveStatuses), online, pending, earnings, earned };
  }, [nodes, liveStatuses]);

  // The figure on this page is the same as on Earnings: everything on record, nodes that were
  // removed included. The sum over the nodes still managed (above) would fall when a node is
  // removed; it is only the fallback while the record has not answered. Read again when it moves.
  const [recorded, setRecorded] = useState<number | null>(null);
  useEffect(() => {
    let stale = false;
    Promise.resolve()
      .then(() => window.api.earnings.summary({ range: 'all', split: 'none' }))
      .then(
        (sum) => {
          if (!stale) setRecorded(sum.lifetime);
        },
        (err: unknown) => console.warn('home: earnings record not read', err),
      );
    return () => {
      stale = true;
    };
  }, [totals.earned, nodes.length]);
  // Data of the last 24 hours from the usage record, as on the Usage page; read again when a node was read.
  const [dayBytes, setDayBytes] = useState<Record<string, number> | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    const load = () =>
      Promise.resolve()
        .then(() => window.api.usage.nodes({ range: '24h' }))
        .then(
          (rows) => {
            if (!stale) setDayBytes(Object.fromEntries(rows.map((r) => [r.nodeId, usageBytes(r)])));
          },
          (err: unknown) => console.warn('home: usage record not read', err),
        );
    void load();
    const stop = onNodeRead(() => void load());
    return () => {
      stale = true;
      stop();
    };
  }, [nodes.length]);

  const earnedShown = recorded !== null ? Math.max(recorded, totals.earned ?? 0) : totals.earned;

  const [lastRefreshed, setLastRefreshed] = useState<number>(() => Date.now());
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // The public network snapshot is kept only while this page is open.
  const [network, setNetwork] = useState<NetworkSnapshot | null>(null);
  const [networkState, setNetworkState] = useState<HomeData['networkState']>('loading');
  const loadNetwork = useCallback((force = false) => {
    window.api.nodes.network(force).then(
      (snap) => {
        setNetwork(snap);
        setNetworkState('ready');
      },
      (err: unknown) => {
        console.warn('home: network read failed', err);
        setNetworkState((prev) => (prev === 'ready' ? 'ready' : 'unavailable'));
      },
    );
  }, []);
  useEffect(() => {
    loadNetwork();
  }, [loadNetwork]);

  const data: HomeData = {
    nodes,
    events,
    wallet,
    statuses: liveStatuses,
    network: network?.nodes ?? null,
    networkAt: network?.fetchedAt ?? null,
    networkState,
    ...totals,
    dayBytes,
    earned: earnedShown,
    total: nodes.length,
    hasNodes: nodes.length > 0,
    stale: Math.floor((now - lastRefreshed) / 1000) > 90,
    updated: relativeTime(new Date(lastRefreshed).toISOString()),
    refresh: () => {
      void refreshWallet();
      void refreshNodes();
      void refreshEvents();
      for (const n of nodes) void refreshStatus(n.id, true).catch((err: unknown) => console.warn('node status not read', err));
      loadNetwork(true);
      setLastRefreshed(Date.now());
    },
    go: navigate,
  };

  return (
    <div className="flex flex-col" style={{ gap: 16, minHeight: 'calc(100vh - var(--header-h) - 42px)' }}>
      <GetStarted />

      <Horizon d={data} />
    </div>
  );
}
