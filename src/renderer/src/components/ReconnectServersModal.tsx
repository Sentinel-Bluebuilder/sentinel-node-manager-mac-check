import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MIcon } from './MIcon';
import { TrustServerKey } from './TrustServerKey';
import type { AdoptHostResultView, RecoveryServerView } from '../../../shared/types';
import { type Msg, msg, rich, t } from '../i18n';

/**
 * NM032 "Reconnect servers" (design: claude.ai/artifact/7UDp99AbBmwxeJ4VZyVPq6, screen 2).
 * One login, tried on every selected server in turn. Each server shows its own result; servers
 * with a different login show "Wrong login" and can be retried on their own. Nothing on a server
 * is changed: the app reads the node key and settings there and rebuilds its list.
 */

type RowState = { kind: 'waiting' } | { kind: 'checking' } | { kind: 'done'; result: AdoptHostResultView };

const OUTCOME_LABEL: Record<AdoptHostResultView['outcome'], { label: Msg; chip: string }> = {
  reconnected: { label: msg('Reconnected'), chip: 'chip-success' },
  'wrong-login': { label: msg('Wrong login'), chip: 'chip-danger' },
  'not-answering': { label: msg('Not answering'), chip: 'chip-warn' },
  'host-key-changed': { label: msg('Server key changed'), chip: 'chip-danger' },
  'no-node-found': { label: msg('No node found'), chip: 'chip-muted' },
  error: { label: msg('Failed'), chip: 'chip-danger' },
};

export function ReconnectServersModal({
  open,
  servers,
  downHosts = [],
  initialHost,
  onClose,
  onFinished,
}: {
  open: boolean;
  servers: RecoveryServerView[];
  /** Servers (lower case) that do not answer: shown as such and not ticked, a login cannot help. */
  downHosts?: string[];
  initialHost?: string;
  onClose: () => void;
  onFinished: () => void;
}) {
  const [username, setUsername] = useState('root');
  // Empty = each server's own SSH port (from its known host or node record), else 22.
  const [port, setPort] = useState('');
  const [method, setMethod] = useState<'password' | 'key'>('password');
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [keyName, setKeyName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [applyAll, setApplyAll] = useState(true);
  const [remember, setRemember] = useState(true);
  const [extraHosts, setExtraHosts] = useState<string[]>([]);
  const [newHost, setNewHost] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [running, setRunning] = useState(false);
  // A long list of servers that do not answer must not hold the window: stop after the one being checked.
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  const [touched, setTouched] = useState(false);
  const [notice, setNotice] = useState('');

  // Servers still to do, plus every server already tried in this window: a server that just
  // reconnected stays visible with its result instead of vanishing from the list.
  const list = useMemo(() => {
    const seen = new Set(servers.map((s) => s.host.toLowerCase()));
    const extra = extraHosts.filter((h) => !seen.has(h.toLowerCase())).map((host) => ({ host, port: 22, listedWaiting: 0, discovered: 0, connected: false }));
    return [...servers.filter((s) => !s.connected || rows[s.host] || s.host === initialHost), ...extra];
  }, [servers, extraHosts, rows, initialHost]);

  // What to tick by default: the servers that actually have nodes waiting, not every server this
  // app ever logged in to (those stay in the list, unticked).
  const defaultSelection = (): Set<string> => {
    if (initialHost) return new Set([initialHost]);
    const up = list.filter((s) => !s.connected && !downHosts.includes(s.host.toLowerCase()));
    const wanted = up.filter((s) => s.listedWaiting + s.discovered > 0);
    return new Set((wanted.length ? wanted : up).map((s) => s.host));
  };

  useEffect(() => {
    if (open) {
      setRows({});
      setTouched(false);
      setNotice('');
      setApplyAll(!initialHost);
      return;
    }
    // Closed: drop the secrets, so they are neither kept in memory nor shown again on reopen.
    setPassword('');
    setPrivateKey('');
    setKeyName('');
    setPassphrase('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialHost]);

  // The server list can arrive after the window opened (it loads with the page): select once it is
  // there, until the user picks servers themselves.
  const listKey = [...list.map((s) => s.host), '', ...downHosts].join('|');
  useEffect(() => {
    if (!open || touched || running) return;
    setSelected(defaultSelection());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, listKey, touched]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !running && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, running, onClose]);

  if (!open) return null;

  const toggle = (host: string) => {
    setTouched(true);
    setSelected((prev) => {
      if (!applyAll) return new Set([host]);
      const next = new Set(prev);
      if (next.has(host)) next.delete(host);
      else next.add(host);
      return next;
    });
  };
  const allSelected = list.length > 0 && list.every((s) => selected.has(s.host));
  const counts = Object.values(rows).reduce(
    (acc, r) => {
      if (r.kind === 'done') acc[r.result.outcome === 'reconnected' ? 'ok' : 'bad'] += 1;
      else acc.waiting += 1; // the one being checked is not finished either
      return acc;
    },
    { ok: 0, bad: 0, waiting: 0 },
  );
  const portNum = Number(port);
  const portValid = port === '' || (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535);
  const loginReady = !!username.trim() && portValid && (method === 'password' ? password.length > 0 : privateKey.trim().length > 0);
  const targets = list.filter((s) => selected.has(s.host));
  const tried = Object.values(rows).filter((r) => r.kind === 'done').length;
  // After a run, everything still ticked reconnected (or the user unticked what is left): the main
  // button becomes Done. Before, unticking the failed ones left a disabled "Try again 0 servers".
  const allDone = !running && tried > 0 && targets.every((s) => {
    const r = rows[s.host];
    return r?.kind === 'done' && r.result.outcome === 'reconnected';
  });
  const hint = !username.trim()
    ? t('Enter the server username.')
    : !portValid
      ? t('Port must be a number from 1 to 65535.')
      : method === 'password' && !password
        ? t('Enter the server password.')
        : method === 'key' && !privateKey.trim()
          ? t('Choose your SSH key file.')
          : targets.length === 0
            ? t('Select at least one server.')
            : t('Nothing on the server is changed.');

  const run = async () => {
    if (!loginReady || targets.length === 0 || running) return;
    setTouched(true);
    setNotice('');
    setRunning(true);
    setStopping(false);
    stopRef.current = false;
    setRows((prev) => {
      const next = { ...prev };
      for (const s of targets) next[s.host] = { kind: 'waiting' };
      return next;
    });
    const failed: string[] = [];
    for (const s of targets) {
      if (stopRef.current) {
        // Not tried: back to how it was, still ticked for the next try.
        failed.push(s.host);
        setRows((prev) => {
          const { [s.host]: _untried, ...rest } = prev;
          return rest;
        });
        continue;
      }
      setRows((prev) => ({ ...prev, [s.host]: { kind: 'checking' } }));
      const creds = {
        host: s.host,
        port: port ? portNum : s.port || 22,
        username: username.trim(),
        ...(method === 'password' ? { password } : { privateKey, ...(passphrase ? { passphrase } : {}) }),
      };
      let result: AdoptHostResultView;
      try {
        result = await window.api.nodes.adoptHost(creds, { remember });
      } catch (err) {
        result = { host: s.host, outcome: 'error', message: (err as Error).message, adopted: [], alreadyListed: [], skipped: [] };
      }
      if (result.outcome !== 'reconnected') failed.push(s.host);
      setRows((prev) => ({ ...prev, [s.host]: { kind: 'done', result } }));
    }
    // What is left to do is what failed: "Try again" then retries only those (a server that already
    // reconnected is not logged in to again); with none failed the button becomes Done.
    if (failed.length) setSelected(new Set(failed));
    setRunning(false);
    setStopping(false);
    onFinished();
  };

  const selectFailed = () => {
    setTouched(true);
    setApplyAll(true);
    setSelected(new Set(Object.entries(rows).filter(([, r]) => r.kind === 'done' && r.result.outcome !== 'reconnected').map(([h]) => h)));
  };

  const addHost = () => {
    const h = newHost.trim();
    if (!/^[A-Za-z0-9.\-:]{1,253}$/.test(h) || h.includes('..')) {
      setNotice(t('Enter an IP address or a host name.'));
      return;
    }
    setNotice('');
    setTouched(true);
    setExtraHosts((prev) => (prev.some((p) => p.toLowerCase() === h.toLowerCase()) ? prev : [...prev, h]));
    setSelected((prev) => new Set([...(applyAll ? prev : []), h]));
    setNewHost('');
  };

  const readKeyFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 32 * 1024) {
      setNotice(t('{name} is too large for an SSH key ({Math} KB). Choose the private key file.', { name: file.name, Math: Math.round(file.size / 1024) }));
      return;
    }
    try {
      const text = await file.text();
      // OpenSSH / PEM keys say PRIVATE KEY; PuTTY keys (.ppk) start with PuTTY-User-Key-File.
      if (!/PRIVATE KEY|PuTTY-User-Key-File/.test(text)) {
        setNotice(t('{name} is not a private key. Choose the file without .pub.', { name: file.name }));
        return;
      }
      setNotice('');
      setPrivateKey(text);
      setKeyName(file.name);
    } catch (err) {
      setNotice(t('Could not read {name}: {message}', { name: file.name, message: t((err as Error).message) }));
    }
  };

  // A portal: the page wrapper animates with a transform, which would make this fixed overlay
  // position itself inside the page instead of the window (cut off on the right at 1024 px).
  return createPortal(
    <div
      className="fixed inset-0 z-40 grid place-items-center no-drag"
      style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => e.target === e.currentTarget && !running && onClose()}
    >
      <div
        role="dialog"
        aria-label={t('Reconnect servers')}
        className="flex flex-col w-[900px] max-w-[94vw] h-[640px] max-h-[90vh]"
        style={{ background: 'var(--bg-card-solid)', border: '1px solid var(--border-hover)', borderRadius: 'var(--radius-lg)', boxShadow: 'var(--shadow-elev)' }}
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4" style={{ borderBottom: '1px solid var(--border)' }}>
          <div>
            <div className="text-lg font-medium" style={{ color: 'var(--text)' }}>{t('Reconnect servers')}</div>
            <div className="text-[13px] mt-1" style={{ color: 'var(--text-dim)', lineHeight: 1.45 }}>
              {t('Enter your server login. The app finds the nodes running there and restores control. Nothing on the server changes.')}
            </div>
          </div>
          <button className="btn btn-ghost" aria-label={t('Close')} onClick={onClose} disabled={running}>
            <MIcon name="close" size={18} />
          </button>
        </div>

        {/* Owner review (v0.3.2): on a small window the two panes stack and the dialog body did not scroll, so the
            Reconnect button was cut off. The body scrolls now and the button lives in a footer that is always shown. */}
        <div className="flex flex-1 min-h-0 flex-wrap overflow-y-auto">
          <form
            id="reconnect-servers-form"
            className="flex flex-col gap-3 px-6 py-5"
            style={{ flex: '1 1 300px', maxWidth: 340, borderInlineEnd: '1px solid var(--border)' }}
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <div className="flex gap-2">
              <label className="flex flex-col gap-1 flex-1">
                <span className="field-label">{t('Username')}</span>
                <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
              </label>
              <label className="flex flex-col gap-1" style={{ width: 80 }}>
                <span className="field-label">{t('Port')}</span>
                <input
                  className="input"
                  value={port}
                  placeholder="22"
                  title={t('Leave empty to use each server\'s own port, or 22.')}
                  onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  inputMode="numeric"
                />
              </label>
            </div>
            <div className="flex flex-col gap-1">
              <span className="field-label">{t('Sign in with')}</span>
              <div className="flex gap-1 p-1" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                {(['password', 'key'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={method === m ? 'btn btn-primary flex-1' : 'btn btn-ghost flex-1'}
                    onClick={() => setMethod(m)}
                  >
                    {m === 'password' ? t('Password') : t('SSH key file')}
                  </button>
                ))}
              </div>
            </div>
            {method === 'password' ? (
              <label className="flex flex-col gap-1">
                <span className="field-label">{t('Password')}</span>
                <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              </label>
            ) : (
              <>
                <label className="flex flex-col gap-1">
                  <span className="field-label">{t('Key file')}</span>
                  <input className="input" type="file" onChange={(e) => void readKeyFile(e.target.files?.[0])} />
                  {keyName ? <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>{t('{keyName} loaded', { keyName })}</span> : null}
                </label>
                <label className="flex flex-col gap-1">
                  <span className="field-label">{t('Key passphrase (if any)')}</span>
                  <input className="input" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
                </label>
              </>
            )}
            <label className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--text)', lineHeight: 1.4 }}>
              <input type="checkbox" checked={applyAll} onChange={(e) => setApplyAll(e.target.checked)} className="mt-0.5" />
              <span>
                {targets.length === 0
                  ? t('Use this login for every selected server')
                  : (targets.length === 1 ? t('Use this login for all {targets} selected server', { targets: targets.length }) : t('Use this login for all {targets} selected servers', { targets: targets.length }))}
                <span className="block text-[12px]" style={{ color: 'var(--text-dim)' }}>
                  {t('Servers with another login show "Wrong login". Select those and try again.')}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--text)', lineHeight: 1.4 }}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="mt-0.5" />
              <span>
                {rich('Remember logins on this computer<0>Encrypted on this computer. You are not asked again after a restart.</0>', undefined, [<span className="block text-[12px]" style={{ color: 'var(--text-dim)' }} />])}
              </span>
            </label>
          </form>

          <div className="flex flex-col min-w-0" style={{ flex: '999 1 420px' }}>
            <div className="flex items-center justify-between gap-2 px-5 py-3" style={{ borderBottom: '1px solid var(--border)' }}>
              <label className="flex items-center gap-2 font-medium text-[13px]" style={{ color: 'var(--text)' }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  disabled={!applyAll || running}
                  onChange={(e) => {
                    setTouched(true);
                    setSelected(e.target.checked ? new Set(list.map((s) => s.host)) : new Set());
                  }}
                />
                {targets.length === 1 ? t('{targets} server selected', { targets: targets.length }) : t('{targets} servers selected', { targets: targets.length })}
              </label>
              <span className="text-[12px]" style={{ color: 'var(--text-dim)' }}>
                {t('{ok} reconnected, {bad} need attention, {waiting} waiting', { ok: counts.ok, bad: counts.bad, waiting: counts.waiting })}
              </span>
            </div>
            <ul className="flex-1 min-h-0 overflow-auto m-0 p-0" style={{ listStyle: 'none' }}>
              {list.length === 0 ? (
                <li className="px-5 py-6 text-[13px]" style={{ color: 'var(--text-dim)' }}>
                  {t('No servers yet. Add an address below.')}
                </li>
              ) : null}
              {list.map((s) => {
                const r = rows[s.host];
                const done = r?.kind === 'done' ? r.result : null;
                const chip = done ? OUTCOME_LABEL[done.outcome] : r?.kind === 'checking' ? { label: t('Checking…'), chip: 'chip-accent' } : r?.kind === 'waiting' ? { label: t('Waiting'), chip: 'chip-muted' } : downHosts.includes(s.host.toLowerCase()) ? { label: t('Server down'), chip: 'chip-danger' } : null;
                return (
                  <li key={s.host} className="flex items-center gap-3 px-5 py-2.5" style={{ borderBottom: '1px solid var(--border)' }}>
                    <input type="checkbox" checked={selected.has(s.host)} onChange={() => toggle(s.host)} aria-label={t('Select {host}', { host: s.host })} disabled={running} />
                    <div className="flex-1 min-w-0">
                      <div className="mono-inline text-[12px]" style={{ color: 'var(--text)' }}>{s.host}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                        {done
                          ? t(done.message)
                          : s.discovered + s.listedWaiting > 0
                            ? (s.discovered + s.listedWaiting === 1 ? t('{discovered} node expected', { discovered: s.discovered + s.listedWaiting }) : t('{discovered} nodes expected', { discovered: s.discovered + s.listedWaiting }))
                            : t('Server used before')}
                        {done?.saveError ? t(', login not saved: {saveError}', { saveError: done.saveError }) : ''}
                      </div>
                    </div>
                    {done?.outcome === 'host-key-changed' ? (
                      <TrustServerKey host={s.host} port={port ? portNum : s.port || 22} disabled={running}
                        onTrusted={() => setRows(({ [s.host]: _tried, ...rest }) => rest)} />
                    ) : null}
                    {chip ? <span className={`chip ${chip.chip}`}>{t(chip.label)}</span> : null}
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center gap-2 px-5 py-3 flex-wrap" style={{ borderTop: '1px solid var(--border)' }}>
              <input
                className="input"
                style={{ flex: '1 1 160px' }}
                placeholder={t('Add a server address (e.g. 203.0.113.7)')}
                value={newHost}
                onChange={(e) => setNewHost(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addHost())}
                disabled={running}
              />
              <button type="button" className="btn btn-secondary" onClick={addHost} disabled={running || !newHost.trim()}>
                <MIcon name="add" size={14} />
                {t('Add')}
              </button>
              {counts.bad > 0 && !running ? (
                <button type="button" className="btn btn-secondary" onClick={selectFailed}>
                  <MIcon name="replay" size={14} />
                  {t('Select the ones that failed')}
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-3 flex-wrap" style={{ borderTop: '1px solid var(--border)' }}>
          <span
            className="text-[12px]"
            role={notice ? 'alert' : undefined}
            style={{ color: notice ? 'var(--warn)' : 'var(--text-dim)', flex: '1 1 220px', minWidth: 0 }}
          >
            {notice ||
              (running
                ? (targets.length === 1 ? t('Checking {targets} server, one at a time…', { targets: targets.length }) : t('Checking {targets} servers, one at a time…', { targets: targets.length }))
                : tried > 0
                  ? (counts.bad ? t('{ok} reconnected, {bad} need attention.', { ok: counts.ok, bad: counts.bad }) : t('{ok} reconnected.', { ok: counts.ok }))
                  : hint)}
          </span>
          <div className="flex items-center gap-2">
            {running ? (
              <button type="button" className="btn btn-ghost" disabled={stopping}
                onClick={() => {
                  stopRef.current = true;
                  setStopping(true);
                }}>
                {stopping ? t('Stopping…') : t('Stop')}
              </button>
            ) : (
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {tried > 0 ? t('Close') : t('Cancel')}
              </button>
            )}
            {allDone ? (
              <button type="button" className="btn btn-primary" onClick={onClose} style={{ height: 40, fontSize: 14, padding: '0 18px' }}>
                <MIcon name="check" size={16} />
                {t('Done')}
              </button>
            ) : (
              <button
                type="submit"
                form="reconnect-servers-form"
                className="btn btn-primary"
                disabled={!loginReady || targets.length === 0 || running}
                title={!loginReady || targets.length === 0 ? hint : undefined}
                style={{ height: 40, fontSize: 14, padding: '0 18px' }}
              >
                <MIcon name={running ? 'hourglass_top' : 'link'} size={16} />
                {running ? t('Reconnecting…') : (tried > 0 ? (targets.length === 1 ? t('Try again {targets} server', { targets: targets.length }) : t('Try again {targets} servers', { targets: targets.length })) : (targets.length === 1 ? t('Reconnect {targets} server', { targets: targets.length }) : t('Reconnect {targets} servers', { targets: targets.length })))}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
