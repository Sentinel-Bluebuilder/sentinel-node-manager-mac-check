import { app } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RelayState, RelayStatus } from '../../shared/network';
import type { DeployedNode } from '../../shared/types';
import { execInside, getClient, withDockerTimeout } from './docker';
import { addEvent } from './events';
import { log } from './logger';

// ─── What the relay is and whether its tunnel lives ───
// Apart from relay.ts so the node timer can ask without importing the setup, which imports the node manager.

export const CONTAINER = 'sentinel-relay';

export interface SavedRelay extends RelayState {
  serverPub: string;
}

export const relayDir = (): string => path.join(app.getPath('userData'), 'relay');
export const relayFile = (): string => path.join(relayDir(), 'relay.json');

export async function readRelay(): Promise<SavedRelay | null> {
  try {
    return JSON.parse(await fs.readFile(relayFile(), 'utf8')) as SavedRelay;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('relay settings not read', { err: (err as Error).message });
    return null;
  }
}

/** `wg show dump`: the peer line holds handshake time and the two byte counts. */
export function readTunnel(out: string, now = Date.now()): Pick<RelayStatus, 'handshakeAgeSec' | 'receivedBytes' | 'sentBytes'> {
  const peer = out.split(/\r?\n/).map((l) => l.split('\t')).find((p) => p.length >= 8);
  const at = Number(peer?.[4]);
  if (!peer || !(at > 0)) return {};
  return { handshakeAgeSec: Math.max(0, Math.round(now / 1000 - at)), receivedBytes: Number(peer[5]), sentBytes: Number(peer[6]) };
}

export async function tunnel(): Promise<{ running: boolean } & ReturnType<typeof readTunnel>> {
  const c = await getClient();
  const info = await withDockerTimeout(() => c.getContainer(CONTAINER).inspect(), 10_000, 'inspect relay').catch((err: unknown) => {
    if (/no such container|404/i.test((err as Error).message)) return undefined;
    throw err;
  });
  if (!info?.State?.Running) return { running: false };
  const r = await withDockerTimeout(() => execInside(CONTAINER, ['wg', 'show', 'nmrelay0', 'dump']), 10_000, 'relay state');
  const iface = r.output.trim().split(/\r?\n/, 1)[0]?.split('\t');
  if (r.exitCode !== 0 || iface?.length !== 4) throw new Error('The relay handshake could not be read.');
  return { running: true, ...readTunnel(r.output) };
}

/** The two sides renew their keys every two minutes while the tunnel is alive. */
export const tunnelAlive = (t: { handshakeAgeSec?: number }): boolean => t.handshakeAgeSec !== undefined && t.handshakeAgeSec < 180;

let seen: { at: number; down: Promise<boolean> } | undefined;
const downNodes = new Set<string>();

async function readDown(): Promise<boolean> {
  const t = await tunnel();
  return !t.running || !tunnelAlive(t);
}

/**
 * Whether the node publishes the relay's address and the tunnel is down. One look serves all nodes of a check.
 * A change is written to Activity per node: an entry without one belongs to no wallet and would never be shown.
 */
export async function relayDownFor(node: Pick<DeployedNode, 'id' | 'moniker' | 'remoteUrl'>): Promise<boolean | undefined> {
  if (!node.remoteUrl || (await readRelay())?.publicIp !== node.remoteUrl) return false;
  if (!seen || Date.now() - seen.at > 20_000) seen = { at: Date.now(), down: readDown() };
  let down: boolean;
  try {
    down = await seen.down;
  } catch (err) {
    log.debug('relay state not read', { err: (err as Error).message });
    return undefined;
  }
  if (down !== downNodes.has(node.id)) {
    if (down) downNodes.add(node.id);
    else downNodes.delete(node.id);
    await addEvent(down
      ? { kind: 'node-unreachable', title: `Relay not connected: ${node.moniker}`, subtitle: 'Users cannot reach this node. Open Network to repair the relay.', relatedNodeId: node.id }
      : { kind: 'node-online', title: `Relay connected again: ${node.moniker}`, subtitle: 'Users reach this node again.', relatedNodeId: node.id })
      .catch((err: unknown) => log.warn('relay status event could not be saved', { id: node.id, err: (err as Error).message }));
  }
  return down;
}

/** After a change: the next check looks again instead of repeating the old answer. */
export const forgetRelayState = (): void => {
  seen = undefined;
};
