import { app } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearAccounts } from './account-cache';
import { log } from './logger';
import { startPoller, stopPoller } from './node-manager';
import { restoreUsage, rpcUsage, setMaxPerSecond, usageByHost, type RpcDay, type RpcUsage } from './rpc-gateway';
import { registerJob, setPaces, startScheduler } from './scheduler';
import { getSettings, onSettingsChanged } from './settings';
import { invalidateHealthCache } from './solana-client';
import { refreshWalletBalance } from './wallet';
import type { AppSettings } from '../../shared/types';

/** Starts everything that reads the chain by itself, and passes changed settings on to it at once. */

const USAGE_EVERY_MS = 60_000;
const usageFile = (): string => path.join(app.getPath('userData'), 'rpc-usage.json');
let last: AppSettings | undefined;
let stopListening: (() => void) | undefined;
let usageTimer: NodeJS.Timeout | undefined;
let saved = '';

function apply(next: AppSettings): void {
  setPaces(next);
  setMaxPerSecond(next.rpcMaxPerSecond);
  if (last && JSON.stringify(last.rpcUrls) !== JSON.stringify(next.rpcUrls)) {
    invalidateHealthCache();
    clearAccounts();
  }
  last = next;
}

async function loadUsage(urls: readonly string[]): Promise<void> {
  try {
    restoreUsage(JSON.parse(await fs.readFile(usageFile(), 'utf8')) as Record<string, RpcDay>, urls);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.debug('RPC counts of earlier today not read', { err: (err as Error).message });
  }
}

export async function saveUsage(): Promise<void> {
  const text = JSON.stringify(usageByHost());
  if (text === saved) return;
  await fs.writeFile(usageFile(), text, 'utf8').then(
    () => void (saved = text),
    (err: unknown) => log.debug('RPC counts not saved', { err: (err as Error).message }),
  );
}

export async function startBackground(opts: { online?: () => boolean; idleSec?: () => number } = {}): Promise<void> {
  const settings = await getSettings();
  apply(settings);
  stopListening ??= onSettingsChanged(apply);
  await loadUsage(settings.rpcUrls);
  registerJob('wallet', () => refreshWalletBalance());
  startPoller();
  startScheduler(opts);
  usageTimer ??= setInterval(() => void saveUsage(), USAGE_EVERY_MS);
}

export function stopBackground(): void {
  stopPoller();
  clearInterval(usageTimer);
  usageTimer = undefined;
  stopListening?.();
  stopListening = undefined;
}

/** What each RPC server was asked today, in the order of Settings. Hosts only. */
export async function rpcUsageToday(): Promise<RpcUsage> {
  return rpcUsage((await getSettings()).rpcUrls);
}
