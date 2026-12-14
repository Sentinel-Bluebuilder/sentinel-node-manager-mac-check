import { createUpnpClient, type UpnpClient } from '@xmcl/nat-api';
import type { NetworkFacts, PortRange, RouterPorts } from '../../shared/network';
import { log } from './logger';

// ─── The home router: its internet address, and the node's ports on it (UPnP) ───

/** Marks the entries this app made, so it never removes anybody else's. */
const TAG = 'Sentinel node';

/** A failed search keeps its answer inside the client, so every call starts with a new one. */
async function withRouter<T>(fn: (client: UpnpClient) => Promise<T>): Promise<T> {
  const client = await createUpnpClient();
  try {
    return await fn(client);
  } finally {
    client.destroy();
  }
}

export async function readRouter(): Promise<NonNullable<NetworkFacts['router']>> {
  return withRouter(async (client) => {
    const { device } = await client.findGateway();
    const [info, wanIp] = await Promise.all([
      device.connectDevice().catch((err: unknown) => {
        log.debug('router description not read', { err: (err as Error).message });
        return undefined;
      }),
      client.externalIp().catch((err: unknown) => {
        log.debug('router address not read', { err: (err as Error).message });
        return undefined;
      }),
    ]);
    const name = (v: unknown): string | undefined => (typeof v === 'string' || typeof v === 'number') && `${v}`.trim() ? `${v}`.trim().slice(0, 60) : undefined;
    return { model: name(info?.friendlyName) ?? name(info?.modelName), wanIp: wanIp || undefined };
  });
}

const portsOf = (r: PortRange): number[] => Array.from({ length: r.last - r.first + 1 }, (_, i) => r.first + i);
const PROTOCOLS = ['tcp', 'udp'] as const;

/** Forward every port of the range, TCP and UDP, to this computer. Undone when one of them fails. */
export async function openRouterPorts(range: PortRange): Promise<RouterPorts> {
  return withRouter(async (client) => {
    const opened: string[] = [];
    const made: { protocol: 'tcp' | 'udp'; public: number }[] = [];
    try {
      const existing = await client.getMappings();
      const { address } = await client.findGateway();
      const taken = existing.find((m) => m.public.port >= range.first && m.public.port <= range.last && m.private.host !== address.address);
      if (taken) throw new Error(`Port ${taken.public.port} on the router already leads to ${taken.private.host}. Remove that entry on the router, or give the node other ports.`);
      for (const port of portsOf(range)) {
        for (const protocol of PROTOCOLS) {
          const entry = { protocol, public: port, private: port, description: TAG };
          // Permanent first; some routers only accept a limited time (a week is their maximum).
          await client.map({ ...entry, ttl: 0 }).catch(() => client.map({ ...entry, ttl: 604_800 }));
          made.push({ protocol, public: port });
          opened.push(`${port}/${protocol}`);
        }
      }
      log.info('router ports opened', { first: range.first, last: range.last });
      return { ok: true, opened };
    } catch (err) {
      for (const m of made) await client.unmap(m).catch((e: unknown) => log.warn('router entry not taken back', { ...m, err: (e as Error).message }));
      return { ok: false, opened: [], error: plain(err) };
    }
  }).catch((err: unknown) => ({ ok: false, opened: [], error: plain(err) }));
}

/** Remove the entries this app made for these ports. */
export async function closeRouterPorts(range: PortRange): Promise<{ ok: boolean; closed: number; error?: string }> {
  try {
    return await withRouter(async (client) => {
      const ours = (await client.getMappings({ description: TAG })).filter((m) => m.public.port >= range.first && m.public.port <= range.last);
      for (const m of ours) await client.unmap({ protocol: m.protocol, public: m.public.port });
      return { ok: true, closed: ours.length };
    });
  } catch (err) {
    return { ok: false, closed: 0, error: plain(err) };
  }
}

function plain(err: unknown): string {
  const e = err as { message?: string; error?: string };
  if (e.error === 'GatewayNotFound') return 'The router does not answer. Turn on UPnP in its settings, or forward the ports there by hand.';
  if (/^Port \d/.test(e.message ?? '')) return e.message!;
  log.warn('router port change refused', { err: e.message });
  return 'The router refused to open the ports. Forward them by hand in its settings.';
}
