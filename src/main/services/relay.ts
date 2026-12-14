import { BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Client } from 'ssh2';
import { IPC, type SSHCredentials } from '../../shared/types';
import {
  RELAY_WG_PORT, cleanRanges, rangeText, reachMessage,
  type PortRange, type RelayPortCheck, type RelayProgress, type RelayServerCheck, type RelaySetupResult, type RelayState, type RelayStatus,
} from '../../shared/network';
import { nodeBlockSize } from './chain';
import { ensureImage, execInside, getClient, resolveImageTag, withDockerTimeout } from './docker';
import { log } from './logger';
import { nodeAnswersOnHost, setNodeHost } from './node-manager';
import { listNodes } from './nodes';
import { nodePageLoads, tcpProbe } from './host-liveness';
import { sendUdp } from './outside-check';
import { CONTAINER_SCRIPT, homeEnv, PROBE, SERVER_CHECK, SERVER_IP, SERVER_PROBES, serverRemove, serverSetup, TUNNEL_MTU } from './relay-scripts';
import { CONTAINER, forgetRelayState, readRelay, relayDir, relayFile, tunnel, tunnelAlive, type SavedRelay } from './relay-state';
import { runAsRoot, withSSH } from './ssh';
import { plainError } from './ssh-failure';
import { saveLogin, savedLoginFor } from './ssh-vault';
import { isPublicIPv4, validateHostPort, validateSSHCredentials } from './validate';
import { ownNodes, requireWalletNode, walletRead } from './wallet-scope';

// ─── Relay: a server of the user takes the nodes' ports and sends them here through a tunnel ───
// The relay belongs to this computer, like Docker does, not to one wallet. How it works: relay-scripts.ts.

/** Opened from the start, so nodes deployed later need no change on the server. */
export const DEFAULT_RANGE: PortRange = { first: 20000, last: 20100 };

const publicState = ({ serverPub: _pub, ...state }: SavedRelay): RelayState => state;

// ─── One change at a time ───

let busy: string | undefined;

async function exclusive<T>(what: string, fn: () => Promise<T>): Promise<T> {
  if (busy) throw new Error(`${busy} is still running. Wait for it to finish.`);
  busy = what;
  try {
    return await fn();
  } finally {
    busy = undefined;
    forgetRelayState();
  }
}

function step(progress: RelayProgress): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.RELAY_PROGRESS, progress);
  log.info('relay', progress);
}

// ─── Server ───

/** The login of this session, kept in memory; the saved one when the user chose to keep it. */
let session: SSHCredentials | undefined;

async function loginFor(relay: RelayState, given?: SSHCredentials): Promise<SSHCredentials> {
  const same = session && session.host === relay.host && (session.port || 22) === relay.sshPort ? session : undefined;
  const creds = given ?? same ?? (await savedLoginFor(relay.host, relay.sshPort));
  if (!creds) throw new Error(`Enter the login of the relay server ${relay.host} again: it is not saved on this computer.`);
  return creds;
}

/** A login typed in, or only the address of one that is saved or was used before. */
export async function relayLogin(raw: unknown): Promise<SSHCredentials> {
  const given = raw as Partial<SSHCredentials> | undefined;
  if (given?.password || given?.privateKey) return validateSSHCredentials(given);
  const { host, port } = validateHostPort(given?.host, given?.port);
  if (session && session.host === host && (session.port || 22) === port) return session;
  const saved = await savedLoginFor(host, port);
  if (!saved) throw new Error(`No login is saved for ${host}. Enter its password or private key.`);
  return saved;
}

const field = (out: string, key: string): string | undefined => new RegExp(`^${key} (.+)$`, 'm').exec(out)?.[1]?.trim() || undefined;

/** The address we log in on is proven to be reachable; the one the server reports is only used when that is private or a name. */
async function addressOf(host: string, reported: string | undefined): Promise<string | undefined> {
  if (isPublicIPv4(host)) return host;
  const found = await dns.resolve4(host).catch(() => [] as string[]);
  return found.find(isPublicIPv4) ?? (reported && isPublicIPv4(reported) ? reported : undefined);
}

export function readServerCheck(out: string, publicIp: string | undefined, homePub: string | undefined, ranges: readonly PortRange[]): RelayServerCheck {
  const peer = field(out, 'PEER');
  const ours = !!peer && peer === homePub;
  const used = [...out.matchAll(/^USED (\d+)$/gm)].map((m) => Number(m[1]));
  const taken = used.filter((p) => ranges.some((r) => p >= r.first && p <= r.last));
  const tunnelPortTaken = used.includes(RELAY_WG_PORT) && !peer;
  const checks: RelayServerCheck['checks'] = [
    { id: 'linux', title: 'Linux with systemd', ok: field(out, 'KERNEL') === 'Linux' && !!field(out, 'SYSTEMD') && !!field(out, 'PKG'), detail: field(out, 'OS') },
    { id: 'address', title: 'Public IPv4 address', ok: !!publicIp, detail: publicIp },
    { id: 'wireguard', title: 'WireGuard in the kernel', ok: !!field(out, 'WIREGUARD') },
    { id: 'ports', title: 'Ports free on the server', ok: !taken.length && !tunnelPortTaken, detail: tunnelPortTaken ? `${RELAY_WG_PORT}` : taken.join(', ') || rangeText(ranges) },
  ];
  return { ok: checks.every((c) => c.ok), os: field(out, 'OS'), publicIp, checks, otherRelay: !!peer && !ours };
}

/** Logs in and looks; changes nothing on the server. */
export async function checkRelayServer(creds: SSHCredentials, ranges: readonly PortRange[]): Promise<RelayServerCheck> {
  const wanted = cleanRanges(ranges);
  try {
    const out = await withSSH(creds, (c) => runAsRoot(c, SERVER_CHECK, 60_000));
    const homePub = await homeKey().then((k) => k.pub, () => undefined);
    return readServerCheck(out, await addressOf(creds.host, field(out, 'IP')), homePub, wanted);
  } catch (err) {
    return { ok: false, checks: [], error: plainError(err) };
  }
}

// ─── This computer ───

/** This side's key pair, made once. The private key never leaves this computer. */
async function homeKey(): Promise<{ pub: string }> {
  const file = path.join(relayDir(), 'home.key');
  const spki = Buffer.from('302e020100300506032b656e04220420', 'hex');
  let raw: Buffer;
  try {
    raw = Buffer.from((await fs.readFile(file, 'utf8')).trim(), 'base64');
    if (raw.length !== 32) throw new Error('relay key file damaged');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const made = crypto.generateKeyPairSync('x25519').privateKey.export({ format: 'der', type: 'pkcs8' });
    raw = made.subarray(made.length - 32);
    await fs.mkdir(relayDir(), { recursive: true });
    await fs.writeFile(file, `${raw.toString('base64')}\n`, { mode: 0o600 });
  }
  const key = crypto.createPrivateKey({ key: Buffer.concat([spki, raw]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' });
  return { pub: pub.subarray(pub.length - 32).toString('base64') };
}

/** Port blocks of every node on this computer, of any wallet: the relay serves the computer. */
async function localBlocks(): Promise<PortRange[]> {
  const nodes = (await listNodes()).filter((n) => n.target === 'local' && (!n.removalStage || n.removalStage === 'redeem' || n.removalStage === 'stop'));
  return nodes.map((n) => ({ first: n.port, last: n.port + nodeBlockSize(n) - 1 }));
}

async function writeHome(relay: SavedRelay, nodes: PortRange[]): Promise<void> {
  const text = homeEnv({ serverPub: relay.serverPub, serverIp: relay.publicIp, nodes });
  const file = path.join(relayDir(), 'relay.env');
  if (text !== (await fs.readFile(file, 'utf8').catch(() => ''))) await fs.writeFile(file, text, { mode: 0o600 });
}

async function removeContainer(): Promise<void> {
  const c = await getClient();
  await withDockerTimeout(() => c.getContainer(CONTAINER).remove({ force: true }), 30_000, 'remove relay').catch((err: unknown) => {
    if (!/no such container|404/i.test((err as Error).message)) throw err;
  });
}

async function startContainer(): Promise<void> {
  const image = await resolveImageTag();
  if (!image) throw new Error('The node image is not known.');
  step({ step: 'container', label: 'Preparing the relay on this computer' });
  await ensureImage(image, (line) => log.debug('relay image', { line }));
  await fs.writeFile(path.join(relayDir(), 'relay.sh'), CONTAINER_SCRIPT, 'utf8');
  await removeContainer();
  const c = await getClient();
  const container = await withDockerTimeout(() => c.createContainer({
    name: CONTAINER,
    Image: image,
    Entrypoint: ['bash', '/relay/relay.sh'],
    Cmd: [],
    HostConfig: {
      RestartPolicy: { Name: 'unless-stopped' },
      Binds: [`${relayDir()}:/relay:ro`],
      CapAdd: ['NET_ADMIN'],
      // The tunnel brings packets from every address: the kernel must not drop them for coming the "wrong" way.
      Sysctls: { 'net.ipv4.ip_forward': '1', 'net.ipv4.conf.all.rp_filter': '0', 'net.ipv4.conf.default.rp_filter': '0' },
      Devices: [{ PathOnHost: '/dev/net/tun', PathInContainer: '/dev/net/tun', CgroupPermissions: 'rwm' }],
      LogConfig: { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } },
    },
  }), 30_000, 'create relay');
  await withDockerTimeout(() => container.start(), 60_000, 'start relay');
}

async function waitForHandshake(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const now = await tunnel().catch((err: unknown) => {
      log.debug('relay tunnel not read', { err: (err as Error).message });
      return undefined;
    });
    if (now && tunnelAlive(now)) return true;
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return false;
}

// ─── Are the server's ports open? ───

/** Every port of the nodes, and the ends of each wide range: a cloud firewall rule covers a range or it does not. */
export function samplePorts(ranges: readonly PortRange[], nodes: readonly PortRange[]): number[] {
  const all = (r: PortRange): number[] => Array.from({ length: r.last - r.first + 1 }, (_, i) => r.first + i);
  const picked = [...nodes.filter((n) => ranges.some((r) => n.first >= r.first && n.last <= r.last)).flatMap(all), ...ranges.flatMap((r) => (r.last - r.first < 8 ? all(r) : [r.first, r.last]))];
  return [...new Set(picked)].sort((a, b) => a - b).slice(0, 60);
}

/** Small packets say nothing about large ones: a full one must get to the server and back. */
async function fullPacketsPass(): Promise<boolean> {
  const ping = async (size: number): Promise<boolean> =>
    (await withDockerTimeout(() => execInside(CONTAINER, ['ping', '-c', '3', '-W', '3', '-s', String(size), SERVER_IP]), 15_000, 'relay packets')).exitCode === 0;
  // A server that answers no ping at all cannot be judged this way.
  return (await ping(TUNNEL_MTU - 28)) || !(await ping(56));
}

/** From this computer to the server's public address: the same way a user comes. Needs a working tunnel. */
async function checkPorts(creds: SSHCredentials, relay: SavedRelay): Promise<RelayPortCheck> {
  if (!(await fullPacketsPass())) throw new Error('The tunnel connects, but large packets get lost between this computer and the server, so a node would not work. Try a server at another provider.');
  const ports = samplePorts(relay.ranges, await localBlocks());
  step({ step: 'ports', label: 'Checking the ports on the server' });
  const tcp = await Promise.all(ports.map(async (p) => (await tcpProbe(relay.publicIp, p, 6_000)).state !== 'silent'));
  const udpBlocked = await withSSH(creds, async (client) => {
    const count = async (): Promise<number> => Number(field(await runAsRoot(client, SERVER_PROBES, 20_000), 'PROBES') ?? NaN);
    const arrived = async (some: number[]): Promise<number> => {
      const before = await count();
      await sendUdp(relay.publicIp, some, PROBE);
      await new Promise((r) => setTimeout(r, 800));
      return (await count()) - before;
    };
    if ((await arrived(ports)) >= ports.length) return [];
    const blocked: number[] = [];
    // One by one, twice each: a single lost packet is not a closed port.
    for (const p of ports) if ((await arrived([p])) < 1 && (await arrived([p])) < 1) blocked.push(p);
    return blocked;
  });
  const tcpBlocked = ports.filter((_, i) => !tcp[i]);
  return { ok: !tcpBlocked.length && !udpBlocked.length, tunnel: true, tcpBlocked, udpBlocked };
}

// ─── Actions ───

export interface RelaySetupOptions {
  ranges?: PortRange[];
  /** Keep the login, encrypted by the operating system. */
  remember?: boolean;
  /** Take the server over from another computer's relay. */
  replace?: boolean;
}

async function applyServer(client: Client, ranges: PortRange[]): Promise<string> {
  step({ step: 'tunnel', label: 'Setting up the tunnel on the server' });
  const out = await runAsRoot(client, serverSetup((await homeKey()).pub, ranges), 300_000);
  const pub = field(out, 'PUB');
  if (!pub || !/^[A-Za-z0-9+/]{43}=$/.test(pub)) throw new Error('The relay server did not report its key. Try again.');
  return pub;
}

/** Sets the relay up, or repairs it. A first setup that fails takes back what it made. */
export function setupRelay(creds: SSHCredentials, opts: RelaySetupOptions = {}): Promise<RelaySetupResult> {
  return exclusive('The relay setup', async () => {
    const before = await readRelay();
    const sameServer = !!before && before.host === creds.host && before.sshPort === (creds.port || 22);
    if (before && !sameServer) throw new Error(`This computer already uses the relay ${before.publicIp}. Remove it first.`);
    const blocks = await localBlocks();
    const ranges = cleanRanges([...(opts.ranges ?? (sameServer ? before.ranges : [DEFAULT_RANGE])), ...blocks]);
    let touched = false;
    try {
      step({ step: 'server', label: 'Checking the server' });
      const found = await checkRelayServer(creds, sameServer ? [] : ranges);
      if (found.error) throw new Error(found.error);
      if (found.otherRelay && !opts.replace) throw new Error('This server already relays for another computer. Use another server, or confirm that this computer takes it over.');
      const missing = found.checks.find((c) => !c.ok);
      if (missing) throw new Error(`The server cannot be used as a relay. Missing: ${missing.title}${missing.detail ? ` (${missing.detail})` : ''}.`);
      touched = true;
      const serverPub = await withSSH(creds, (c) => applyServer(c, ranges));
      const relay: SavedRelay = {
        publicIp: found.publicIp!, host: creds.host, sshPort: creds.port || 22, username: creds.username, ranges, serverPub,
        setupAt: sameServer ? before.setupAt : new Date().toISOString(),
      };
      await writeHome(relay, blocks);
      await startContainer();
      // Saved before the check: with a closed provider firewall it stays, the user opens the ports and checks again.
      await saveRelay(relay, creds, opts.remember);
      return await verify(creds, relay);
    } catch (err) {
      const error = plainError(err);
      if (touched && !before) {
        step({ step: 'undo', label: 'Taking back what was set up' });
        await withSSH(creds, (c) => runAsRoot(c, serverRemove(ranges), 60_000)).catch((e: unknown) => log.warn('relay server not cleaned', { err: (e as Error).message }));
        await removeContainer().catch((e: unknown) => log.warn('relay container not removed', { err: (e as Error).message }));
      }
      log.warn('relay setup failed', { err: error });
      return { ok: false, error };
    }
  });
}

/** Tunnel, large packets, every port and the nodes themselves, seen from the server's public address. */
async function verify(creds: SSHCredentials, relay: SavedRelay): Promise<RelaySetupResult> {
  const result = (ports: RelayPortCheck, error?: string): RelaySetupResult => ({ ok: !error, relay: publicState(relay), ports, ...(error ? { error } : {}) });
  step({ step: 'handshake', label: 'Connecting this computer to the server' });
  if (!(await waitForHandshake(30_000))) {
    return result({ ok: false, tunnel: false, tcpBlocked: [], udpBlocked: [RELAY_WG_PORT] }, `The tunnel does not connect. Open UDP ${RELAY_WG_PORT} in the firewall of your server provider, then check again.`);
  }
  const ports = await checkPorts(creds, relay);
  const range = rangeText(relay.ranges);
  if (!ports.ok) return result(ports, `The tunnel works, but the server does not let the node ports in. Open TCP and UDP ${range} in the firewall of your server provider, then check again.`);
  for (const node of await listNodes()) {
    if (node.target !== 'local' || node.remoteUrl !== relay.publicIp || !(await nodeAnswersOnHost(node))) continue;
    // A fresh helper needs a few seconds to find the node.
    let answers = false;
    for (let i = 0; i < 5 && !answers; i++) {
      if (i) await new Promise((r) => setTimeout(r, 3_000));
      answers = await nodePageLoads(relay.publicIp, node.port, undefined, node.tlsSha256);
    }
    if (!answers) return { ...result(ports), ok: false, error: `The relay is up, but node "${node.moniker}" does not answer through it. Press Repair, or restart the node.` };
  }
  step({ step: 'done', label: 'The relay works' });
  return result(ports);
}

async function saveRelay(relay: SavedRelay, creds: SSHCredentials, remember?: boolean): Promise<void> {
  session = creds;
  await fs.mkdir(relayDir(), { recursive: true });
  await fs.writeFile(relayFile(), JSON.stringify(relay, null, 2), { mode: 0o600 });
  if (remember) await saveLogin(creds).catch((err: unknown) => log.warn('relay login not saved', { err: (err as Error).message }));
}

async function mustRelay(): Promise<SavedRelay> {
  const relay = await readRelay();
  if (!relay) throw new Error('No relay is set up on this computer.');
  return relay;
}

/** Runs the setup again with the same ports: fixes a server that was reinstalled or restarted badly. */
export async function repairRelay(login?: SSHCredentials): Promise<RelaySetupResult> {
  const relay = await mustRelay();
  return setupRelay(await loginFor(relay, login), { ranges: relay.ranges });
}

/** Checks the tunnel and the ports again, for instance after a firewall rule was added. Changes nothing. */
export function recheckRelay(login?: SSHCredentials): Promise<RelaySetupResult> {
  return exclusive('The relay check', async () => {
    const relay = await mustRelay();
    const creds = await loginFor(relay, login);
    return verify(creds, relay);
  });
}

export function readRelayStatus(): Promise<RelayStatus> {
  return walletRead<RelayStatus>(relayStatus, () => ({ relay: null, state: 'none', nodeIds: [], otherNodes: 0 }));
}

/** This computer's relay, whichever wallet is open: the address it serves and whether its tunnel is up. */
export async function relayHere(): Promise<{ publicIp: string; working: boolean } | undefined> {
  const { relay, state } = await relayStatus();
  return relay ? { publicIp: relay.publicIp, working: state === 'working' } : undefined;
}

async function relayStatus(): Promise<RelayStatus> {
  const relay = await readRelay();
  if (!relay) return { relay: null, state: 'none', nodeIds: [], otherNodes: 0 };
  const uses = (n: { target: string; remoteUrl?: string }): boolean => n.target === 'local' && n.remoteUrl === relay.publicIp;
  const mine = (await ownNodes()).filter(uses).map((n) => n.id);
  const all = (await listNodes()).filter(uses).length;
  if (!busy) await writeHome(relay, await localBlocks()).catch((err: unknown) => log.warn('relay node list not written', { err: (err as Error).message }));
  const base = { relay: publicState(relay), nodeIds: mine, otherNodes: all - mine.length };
  try {
    const { running, ...now } = await tunnel();
    const alive = tunnelAlive(now);
    return { ...base, state: !running ? 'stopped' : alive ? 'working' : 'no-tunnel', ...now };
  } catch (err) {
    log.debug('relay state not read', { err: (err as Error).message });
    return { ...base, state: 'docker-off' };
  }
}

/** Makes sure the relay carries this block; asks the server only when its ports do not cover it yet. */
async function carry(relay: SavedRelay, block: PortRange): Promise<void> {
  if (!relay.ranges.some((r) => block.first >= r.first && block.last <= r.last)) {
    const ranges = cleanRanges([...relay.ranges, block]);
    const creds = await loginFor(relay);
    relay = { ...relay, ranges, serverPub: await withSSH(creds, (c) => applyServer(c, ranges)) };
    await saveRelay(relay, creds);
  }
  await writeHome(relay, [...(await localBlocks()).filter((b) => b.first !== block.first), block]);
}

/** Give one of this wallet's nodes the relay's address. The node restarts and the chain follows. */
export function useRelayFor(nodeId: string): Promise<{ ok: boolean; error?: string }> {
  return exclusive('A relay change', async () => {
    try {
      const relay = await mustRelay();
      const node = (await ownNodes()).find((n) => n.id === nodeId);
      if (!node) throw new Error('Node not found in the connected wallet.');
      if (node.target !== 'local') throw new Error('Only a node on this computer needs the relay.');
      await carry(relay, { first: node.port, last: node.port + nodeBlockSize(node) - 1 });
      return await setNodeHost(await requireWalletNode(nodeId), relay.publicIp);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
}

/**
 * A local deploy that publishes the relay's address: the relay must work and carry the ports before
 * anything is paid. Any other address is none of the relay's business.
 */
export async function relayForDeploy(host: string, block: PortRange, skipPortCheck = false): Promise<string | undefined> {
  const relay = await readRelay();
  if (!relay || relay.publicIp !== host) return undefined;
  const { state } = await relayStatus();
  if (state !== 'working') throw new Error('The relay is not connected. Open the Network page and repair it, then deploy again.');
  await exclusive('A relay change', () => carry(relay, block));
  // A tunnel that works says nothing about the firewall of the server's provider.
  if (!skipPortCheck) {
    const ports = Array.from({ length: block.last - block.first + 1 }, (_, i) => block.first + i);
    const silent = async (some: number[]): Promise<number[]> =>
      (await Promise.all(some.map(async (p) => ((await tcpProbe(host, p, 5_000)).state === 'silent' ? p : 0)))).filter(Boolean);
    const shut = await silent(await silent(ports));
    if (shut.length) throw new Error(`${reachMessage({ ok: false, address: host, ports, tcpBlocked: shut, udpBlocked: shut, busy: [] })} Nothing was paid.`);
  }
  return `relay ${relay.publicIp} carries ports ${block.first}-${block.last}`;
}

/** Takes the relay down on both sides. Nodes that used it get `newHost`, or keep an address nobody answers on. */
export function removeRelay(opts: { login?: SSHCredentials; newHost?: string; forgetServer?: boolean } = {}): Promise<{ ok: boolean; moved: number; error?: string; serverCleaned: boolean }> {
  return exclusive('The relay removal', async () => {
    let moved = 0;
    let serverCleaned = false;
    try {
      const relay = await mustRelay();
      const usesRelay = (node: { target: string; remoteUrl?: string }) => node.target === 'local' && node.remoteUrl === relay.publicIp;
      const users = (await ownNodes()).filter(usesRelay);
      const owned = new Set(users.map((node) => node.id));
      if ((await listNodes()).some((node) => usesRelay(node) && !owned.has(node.id))) {
        return { ok: false, moved, serverCleaned: false, error: 'The relay is still used by other nodes on this computer. Move those nodes off the relay first.' };
      }
      // Asked before anything is taken down: the nodes would be left at an address nobody answers on.
      if (users.length && !opts.newHost) throw new Error('The public address of this connection is not known. Check the internet connection, then try again.');
      if (!opts.forgetServer) {
        const creds = await loginFor(relay, opts.login);
        await withSSH(creds, (c) => runAsRoot(c, serverRemove(relay.ranges), 60_000));
        serverCleaned = true;
      }
      await removeContainer();
      for (const f of ['relay.json', 'relay.env', 'relay.sh', 'home.key']) await fs.rm(path.join(relayDir(), f), { force: true });
      session = undefined;
      log.info('relay removed', { publicIp: relay.publicIp, serverCleaned });
      if (opts.newHost) {
        for (const n of users) {
          const r = await setNodeHost(n.id, opts.newHost);
          if (!r.ok) throw new Error(`The relay is removed, but node "${n.moniker}" kept its address: ${r.error}`);
          moved += 1;
        }
      }
      return { ok: true, moved, serverCleaned };
    } catch (err) {
      return { ok: false, moved, serverCleaned, error: plainError(err) };
    }
  });
}
