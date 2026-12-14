import { useCallback, useEffect, useRef, useState } from 'react';
import { ChainHostCard } from '../components/ChainHostCard';
import { SavedLoginsCard } from '../components/SavedLoginsCard';
import { PageHeader } from '../components/PageHeader';
import { LanguagePicker } from '../components/LanguagePicker';
import { MIcon } from '../components/MIcon';
import { PollSettings } from '../components/PollSettings';
import { useApp, type Route } from '../store/app';
import { Switch } from '../components/Switch';
import { POLL_JOBS } from '../../../shared/poll';
import { isValidRpcUrl, KEY_MASK } from '../../../shared/rpc-url';
import type { RpcServerUsage, RpcUsage } from '../../../shared/rpc-usage';
import type { AppSettings, ChainHealth } from '../../../shared/types';
import './system.css';
import './settings.css';
import { intlLocale, type Msg, msg, t } from '../i18n';

type SettingsSection = NonNullable<Extract<Route, { name: 'settings' }>['section']>;
const SECTIONS: { id: SettingsSection; label: Msg }[] = [
  { id: 'network', label: msg('Network') },
  { id: 'runtime', label: msg('Node runtime') },
  { id: 'app', label: msg('App preferences') },
  { id: 'servers', label: msg('Servers') },
];

const PRIORITY_FEE_MAX = 10_000_000;
const RPC_PER_SECOND_MAX = 50;
/** A masked line is one that is saved already; the main process puts its key back. */
const rpcValid = (url: string, saved: readonly string[]): boolean => (url.includes(KEY_MASK) ? saved.includes(url) : isValidRpcUrl(url));

/** The fields that differ: what a save sends, so it never puts back a value changed elsewhere meanwhile. */
function edits(base: AppSettings | null, draft: AppSettings): Partial<AppSettings> {
  return Object.fromEntries(
    Object.entries(draft).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(base?.[k as keyof AppSettings])),
  );
}

/** Unsaved Settings edits, kept while the person is on another screen (see the effect below). */
let kept: { base: AppSettings | null; draft: AppSettings | null } | null = null;

/** Drops the kept draft (logout, tests). */
export function forgetSettingsDraft(): void {
  kept = null;
}

export function Settings() {
  const {
    settings,
    refreshSettings,
    saveSettings,
    chainHealth,
    refreshChainHealth,
    route,
    walletEpoch,
    nodes,
  } = useApp();
  const requestedSection = route.name === 'settings' ? route.section : undefined;
  const [section, setSection] = useState<SettingsSection>(requestedSection ?? 'network');
  useEffect(() => {
    setSection(requestedSection ?? 'network');
  }, [requestedSection]);
  // Kept edits go on top of the settings as they are now: these can change meanwhile (command line).
  // Where the same field changed there too, the newer saved value is shown.
  const keptDraft = kept?.draft && settings
    ? { ...settings, ...edits(kept.base, kept.draft), ...edits(kept.base, settings) }
    : null;
  const [draft, setDraft] = useState<AppSettings | null>(keptDraft ?? settings);
  const [saving, setSaving] = useState(false);
  /** Why the last save was refused. On the page, not in a pop-up: that one covered the Save button. */
  const [refused, setRefused] = useState<string | null>(null);
  const [savedNow, setSavedNow] = useState(false);
  const [checking, setChecking] = useState(false);

  const [usage, setUsage] = useState<RpcUsage | null>(null);
  const [oldRpc, setOldRpc] = useState<{ walletEpoch: number; nodes: number }>();
  const checkEndpoints = useCallback(async (now = false) => {
    await refreshChainHealth(now);
    try {
      const [calls, old] = await Promise.all([window.api.settings.rpcUsage(), window.api.settings.nodesOnOldRpc()]);
      if (useApp.getState().walletEpoch !== walletEpoch) return;
      setUsage(calls);
      setOldRpc({ walletEpoch, nodes: old.nodes });
    } catch (err) {
      console.warn('settings: RPC figures not read', err);
    }
  }, [refreshChainHealth, walletEpoch]);

  useEffect(() => {
    if (!settings) void refreshSettings();
    void checkEndpoints();
  }, [settings, refreshSettings, checkEndpoints]);

  const checkEverySec = settings?.rpcCheckIntervalSec ?? POLL_JOBS.rpc.def;
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) void checkEndpoints();
    }, checkEverySec * 1000);
    return () => clearInterval(id);
  }, [checkEndpoints, checkEverySec]);

  // Saved settings can change while this page is open (command line, another screen): the new values
  // show at once and only the fields edited here stay as edited.
  const baseRef = useRef(settings);
  useEffect(() => {
    const base = baseRef.current;
    baseRef.current = settings;
    setDraft((d) => (d && settings && dirtyRef.current ? { ...settings, ...edits(base, d) } : settings));
  }, [settings]);
  const dirtyRef = useRef(keptDraft !== null && JSON.stringify(keptDraft) !== JSON.stringify(settings));
  // An unsaved change survives a visit to another screen: it is kept on leaving and shown again
  // ("Not saved yet") on return, never dropped without a word.
  const draftRef = useRef({ base: settings, draft });
  draftRef.current = { base: settings, draft };
  useEffect(
    () => () => {
      kept = dirtyRef.current ? draftRef.current : null;
    },
    [],
  );

  if (!draft) {
    return (
      <div className="sy-page">
        <PageHeader title={t('Settings')} />
        <div className="card skeleton" style={{ height: 280 }} />
      </div>
    );
  }

  const update = (patch: Partial<AppSettings>) => {
    dirtyRef.current = true;
    setRefused(null);
    setSavedNow(false);
    setDraft({ ...draft, ...patch });
  };

  const save = async () => {
    setSaving(true);
    setRefused(null);
    try {
      await saveSettings(edits(settings, draft));
      dirtyRef.current = false;
      setSavedNow(true);
      await checkEndpoints();
    } catch (err) {
      // The main process refuses a bad value (wrong folder, bad RPC URL) instead of storing it.
      setRefused((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);

  const gasPriceValid = Number.isInteger(Number(draft.priorityFeeMicroLamports)) && Number(draft.priorityFeeMicroLamports) >= 0 && Number(draft.priorityFeeMicroLamports) <= PRIORITY_FEE_MAX;
  const perSecond = draft.rpcMaxPerSecond ?? 0;
  const perSecondValid = Number.isInteger(perSecond) && perSecond >= 0 && perSecond <= RPC_PER_SECOND_MAX;
  const savedRpc = settings?.rpcUrls ?? [];
  const trimmedRpc = draft.rpcUrls.map((u) => u.trim()).filter((u) => u.length > 0);
  const rpcInvalid = trimmedRpc.filter((u) => !rpcValid(u, savedRpc));
  const rpcAllValid = trimmedRpc.length > 0 && rpcInvalid.length === 0;
  const canSave = dirty && !saving && gasPriceValid && perSecondValid && rpcAllValid;

  const checkRpc = async () => {
    setChecking(true);
    try {
      await checkEndpoints(true);
    } finally {
      setChecking(false);
    }
  };

  const saveBlocked = !gasPriceValid
    ? t('The priority fee must be a whole number from 0 to {max}.', { max: PRIORITY_FEE_MAX.toLocaleString(intlLocale()) })
    : !perSecondValid
      ? t('The most calls per second must be a whole number from 0 to {max}.', { max: RPC_PER_SECOND_MAX })
      : !rpcAllValid
        ? t('Every RPC endpoint must be an https address. Plain http works only for this computer and private networks.')
        : undefined;

  return (
    <div className="sy-page settings-page">
      <PageHeader
        title={t('Settings')}
        subtitle={t('How this app reaches Solana, gets the node software and behaves on this computer.')}
        right={
          <>
            {savedNow && !dirty && <span className="sy-tag sy-tone-green" role="status">{t('Settings saved')}</span>}
            {dirty && <span className="sy-tag sy-tone-yellow">{t('Not saved yet')}</span>}
            {dirty && (
              <button
                className="btn btn-ghost"
                onClick={() => {
                  dirtyRef.current = false;
                  setRefused(null);
                  setDraft(settings);
                }}
              >
                {t('Discard')}
              </button>
            )}
            <button className="btn btn-primary" onClick={save} disabled={!canSave} title={saveBlocked}>
              <MIcon name="check" size={14} />
              {saving ? t('Saving…') : t('Save changes')}
            </button>
          </>
        }
      />

      <nav className="settings-nav" aria-label={t('Settings sections')}>
        {SECTIONS.map((item) => (
          <button key={item.id} type="button" aria-pressed={section === item.id}
            aria-controls={`settings-${item.id}`} onClick={() => setSection(item.id)}>
            {t(item.label)}
          </button>
        ))}
      </nav>
      {refused && <div className="settings-refused" role="alert">{t('Settings not saved')}: {t(refused)}</div>}
      {dirty && saveBlocked && section !== 'network' && (
        <div className="settings-validation" role="status">
          {saveBlocked}
          <button className="btn btn-secondary btn-sm" onClick={() => setSection('network')}>{t('Review network settings')}</button>
        </div>
      )}
      <div id="settings-network" className="settings-panel" hidden={section !== 'network'}>
        <section className="card sy-card sy-in">
          <div className="card-header sy-head">
            <div className="sy-head-main">
              <MIcon name="hub" size={16} />
              <h2 className="card-title">{t('Solana network')}</h2>
            </div>
            <span className="sy-tag sy-tone-accent">Solana devnet</span>
          </div>
          <RpcEndpoints
            urls={draft.rpcUrls}
            onChange={(rpcUrls) => update({ rpcUrls })}
            chainHealth={chainHealth}
            rpcAllValid={rpcAllValid}
            trimmedCount={trimmedRpc.length}
            savedUrls={savedRpc}
            usage={usage?.servers ?? []}
            oldRpcNodes={oldRpc?.walletEpoch === walletEpoch ? oldRpc.nodes : 0}
            checking={checking}
            onCheck={() => void checkRpc()}
          />
          <div className="sy-set">
            <div className="sy-set-main">
              <div className="sy-row-title">{t('Most calls per second')}</div>
              <div className={`sy-caption${perSecondValid ? '' : ' sy-err'}`}>
                {perSecondValid
                  ? t('For each endpoint. 0 sets it automatically to fit free plans. On a paid plan, enter up to {max}.', { max: RPC_PER_SECOND_MAX })
                  : t('Enter a whole number from 0 to {max}.', { max: RPC_PER_SECOND_MAX })}
              </div>
            </div>
            <div className="sy-set-ctl">
              <input
                className={`field-input${perSecondValid ? '' : ' sy-bad'}`}
                inputMode="numeric"
                value={String(perSecond)}
                onChange={(e) => update({ rpcMaxPerSecond: Number(e.target.value.replace(/[^0-9]/g, '') || 0) })}
                aria-label={t('Most calls per second to each endpoint')}
                aria-invalid={!perSecondValid}
              />
            </div>
          </div>
          <div className="sy-set">
            <div className="sy-set-main">
              <div className="sy-row-title">{t('Priority fee')}</div>
              <div className={`sy-caption${gasPriceValid ? '' : ' sy-err'}`}>
                {gasPriceValid
                  ? t('Extra paid to go first, in micro-lamports per compute unit. 0 is fine on devnet: wallet payments then pay nothing extra, and node transactions at most 0.0001 SOL.')
                  : t('Enter a whole number from 0 to {max}.', { max: PRIORITY_FEE_MAX.toLocaleString(intlLocale()) })}
              </div>
            </div>
            <div className="sy-set-ctl">
              <input
                className={`field-input${gasPriceValid ? '' : ' sy-bad'}`}
                value={String(draft.priorityFeeMicroLamports)}
                onChange={(e) =>
                  update({ priorityFeeMicroLamports: Number(e.target.value.replace(/[^0-9]/g, '') || 0) })
                }
                aria-label={t('Priority fee in micro-lamports per compute unit')}
                aria-invalid={!gasPriceValid}
              />
            </div>
          </div>
          <div className="sy-set">
            <div className="sy-set-main">
              <div className="sy-row-title">{t('Program')}</div>
              <div className="sy-caption">{t('The Sentinel program every node is listed on.')}</div>
            </div>
            <span className="sy-mono">{t('J52dyXW3…TBXs')}</span>
          </div>
        </section>
      </div>
      <div id="settings-runtime" className="settings-panel" hidden={section !== 'runtime'}>
        <section className="card sy-card">
          <div className="card-header sy-head">
            <div className="sy-head-main">
              <MIcon name="package_2" size={16} />
              <h2 className="card-title">{t('Node software')}</h2>
            </div>
          </div>
          <div className="sy-set">
            <div className="sy-set-main">
              <div className="sy-row-title">{t('Image source')}</div>
              <div className="sy-caption">
                {draft.nodeImageSource === 'source'
                  ? t('Each server builds it from the folder below. Takes 10 to 20 minutes and needs Docker buildx.')
                  : t('Each server downloads the published version once and checks it is genuine.')}
              </div>
            </div>
            <div className="sy-seg" role="group" aria-label={t('Where the node software comes from')}>
              <button
                type="button"
                className={draft.nodeImageSource === 'prebuilt' ? 'is-on' : ''}
                aria-pressed={draft.nodeImageSource === 'prebuilt'}
                onClick={() => update({ nodeImageSource: 'prebuilt' })}
              >
                {t('Download')}
              </button>
              <button
                type="button"
                className={draft.nodeImageSource === 'source' ? 'is-on' : ''}
                aria-pressed={draft.nodeImageSource === 'source'}
                onClick={() => update({ nodeImageSource: 'source' })}
              >
                {t('Build from source')}
              </button>
            </div>
          </div>
          {draft.nodeImageSource === 'source' && (
            <div className="sy-set settings-path">
              <div className="sy-set-main">
                <div className="sy-row-title">{t('Source folder')}</div>
                <div className="sy-caption">{t('Local source tree used to build the node image.')}</div>
              </div>
              <input
                className="field-input mono-inline"
                value={draft.upstreamDir}
                onChange={(e) => update({ upstreamDir: e.target.value })}
                aria-label={t('Source folder')}
              />
            </div>
          )}
        </section>
        <section className="card sy-card">
          <div className="card-header sy-head">
            <div className="sy-head-main">
              <MIcon name="deployed_code" size={16} />
              <h2 className="card-title">{t('Docker socket')}</h2>
            </div>
            <span className="sy-tag sy-tone-off">{draft.dockerSocket.trim() ? t('Custom') : t('Automatic')}</span>
          </div>
          <div className="sy-set settings-path">
            <div className="sy-set-main">
              <div className="sy-row-title">{t('Socket path')}</div>
              <div className="sy-caption">{t('Leave empty for automatic detection. Set a path for Colima, Podman or rootless Docker.')}</div>
            </div>
            <input
              value={draft.dockerSocket}
              onChange={(e) => update({ dockerSocket: e.target.value })}
              placeholder="/var/run/docker.sock"
              className="field-input mono-inline"
              aria-label={t('Docker socket path')}
            />
          </div>
        </section>
      </div>
      <div id="settings-app" className="settings-panel" hidden={section !== 'app'}>
        <section className="card sy-card">
          <div className="card-header sy-head">
            <div className="sy-head-main">
              <MIcon name="tune" size={16} />
              <h2 className="card-title">{t('Window and shutdown')}</h2>
            </div>
          </div>
          <div className="sy-set">
            <div className="sy-set-main">
              <div className="sy-row-title">{t('Language')}</div>
              <div className="sy-caption">{t('Applies at once. The command line and logs stay in English.')}</div>
            </div>
            <LanguagePicker wide />
          </div>
          <ToggleRow
            title={t('Keep running in the tray')}
            line={t('Closing the window hides it, so the app keeps watching your nodes. Quit from the tray menu.')}
            checked={draft.minimizeToTrayOnClose}
            onChange={(v) => update({ minimizeToTrayOnClose: v })}
          />
          <ToggleRow
            title={t('Stop nodes when the app quits')}
            line={t('Off, nodes keep running in Docker and keep earning.')}
            checked={draft.stopNodesOnQuit}
            onChange={(v) => update({ stopNodesOnQuit: v })}
          />
        </section>
        <PollSettings draft={draft} nodes={nodes.length} onChange={update} />
      </div>
      <div id="settings-servers" className="settings-panel" hidden={section !== 'servers'}>
        <ChainHostCard key={`host-${walletEpoch}`} />
        <SavedLoginsCard key={`logins-${walletEpoch}`} />
      </div>
    </div>
  );
}

function ToggleRow({
  title,
  line,
  checked,
  onChange,
}: {
  title: string;
  line: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="sy-set">
      <div className="sy-set-main">
        <div className="sy-row-title">{t(title)}</div>
        <div className="sy-caption">{t(line)}</div>
      </div>
      <Switch checked={checked} onChange={onChange} label="" title={title} />
    </div>
  );
}

/** "1,234 calls today, 2 refused", and until when the app leaves the endpoint alone. */
function usageLine(u: RpcServerUsage): string {
  const n = (v: number) => v.toLocaleString(intlLocale());
  const line = u.refused > 0
    ? t('{calls} calls today, {refused} refused', { calls: n(u.calls), refused: n(u.refused) })
    : t('{calls} calls today', { calls: n(u.calls) });
  if (!u.resting) return line;
  const time = new Date(u.resting.until).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return u.resting.kind === 'credits'
    ? t('{line}. Its plan has no calls left; tried again at {time}', { line, time })
    : t('{line}. Paused until {time}', { line, time });
}

interface RpcEndpointsProps {
  urls: string[];
  onChange: (next: string[]) => void;
  chainHealth: ChainHealth[];
  rpcAllValid: boolean;
  trimmedCount: number;
  savedUrls: string[];
  usage: RpcServerUsage[];
  oldRpcNodes: number;
  checking: boolean;
  onCheck: () => void;
}

function RpcEndpoints({
  urls,
  onChange,
  chainHealth,
  rpcAllValid,
  trimmedCount,
  savedUrls,
  usage,
  oldRpcNodes,
  checking,
  onCheck,
}: RpcEndpointsProps) {
  const healthByUrl = new Map(chainHealth.map((h) => [h.rpcUrl.trim(), h]));
  const updateUrl = (idx: number, value: string) => {
    const next = [...urls];
    next[idx] = value;
    onChange(next);
  };
  const removeUrl = (idx: number) => {
    if (urls.length <= 1) return;
    onChange(urls.filter((_, i) => i !== idx));
  };
  const reachable = urls.reduce((n, u) => n + (healthByUrl.get(u.trim())?.reachable ? 1 : 0), 0);

  return (
    <div className="sy-set-block">
      <div className="sy-rpc-head">
        <div className="sy-set-main">
          <div className="sy-row-title">{t('RPC endpoints')}</div>
          <div className="sy-caption">
            {t('The servers this app talks to Solana through. It uses the first one that answers.')}
          </div>
        </div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={onCheck}
          disabled={checking}
          title={t('Ask each endpoint whether it answers')}
        >
          <MIcon name="network_check" size={14} />
          {checking ? t('Checking…') : t('Check now')}
        </button>
      </div>
      <div className="sy-rpc-list">
        {urls.map((url, idx) => {
          const trimmed = url.trim();
          const valid = trimmed.length === 0 || rpcValid(trimmed, savedUrls);
          const calls = usage[savedUrls.indexOf(trimmed)];
          const h = healthByUrl.get(trimmed);
          const state = !trimmed
            ? { tone: 'off', text: t('Empty') }
            : !valid
              ? { tone: 'red', text: t('Not valid') }
              : !h
                ? { tone: 'off', text: t('Not checked') }
                : h.reachable
                  ? { tone: 'green', text: t('Reachable') }
                  : { tone: 'red', text: t('Down') };
          const note = !trimmed || !valid
            ? ''
            : h?.reachable
              ? t('{latencyMs} ms, slot {blockHeight}', { latencyMs: h.latencyMs, blockHeight: h.blockHeight ?? '—' })
              : h
                ? h.error ?? t('No answer')
                : // Only saved addresses are checked: a new one says so, rather than looking skipped.
                  chainHealth.length > 0
                  ? t('Checked after saving')
                  : '';
          return (
            <div key={idx} className="sy-rpc">
              <span className={`sy-tag sy-tone-${state.tone}`}>{t(state.text)}</span>
              <input
                className={`field-input mono-inline${valid ? '' : ' sy-bad'}`}
                value={url}
                onChange={(e) => updateUrl(idx, e.target.value)}
                placeholder="https://rpc.example.com"
                aria-label={t('RPC endpoint {idx}', { idx: idx + 1 })}
                aria-invalid={!valid}
              />
              <span className={`sy-caption sy-rpc-note${h && !h.reachable ? ' sy-err' : ''}`} title={note}>
                {note}
              </span>
              {calls && <span className="sy-caption sy-rpc-usage">{usageLine(calls)}</span>}
              <button
                type="button"
                className="sy-icon-btn"
                onClick={() => removeUrl(idx)}
                disabled={urls.length === 1}
                title={urls.length === 1 ? t('At least one endpoint is needed') : t('Remove this endpoint')}
                aria-label={t('Remove endpoint {idx}', { idx: idx + 1 })}
                style={urls.length === 1 ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
              >
                <MIcon name="close" size={16} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="sy-rpc-head">
        <div className={`sy-caption${rpcAllValid ? '' : ' sy-err'}`}>
          {!rpcAllValid
            ? trimmedCount === 0
              ? t('At least one endpoint is needed.')
              : t('An endpoint must be an https address. Plain http works only for this computer and private networks.')
            : chainHealth.length > 0
              ? t('{reachable} of {urls} reachable', { reachable, urls: urls.length })
              : ''}
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => onChange([...urls, ''])}>
          <MIcon name="add" size={14} />
          {t('Add endpoint')}
        </button>
      </div>
      {oldRpcNodes > 0 && (
        <div className="sy-caption settings-old-rpc" role="status">
          {oldRpcNodes === 1
            ? t('1 node still uses the endpoints it was started with. Restart it to give it the new ones.')
            : t('{count} nodes still use the endpoints they were started with. Restart them to give them the new ones.', { count: oldRpcNodes })}
        </div>
      )}
    </div>
  );
}
