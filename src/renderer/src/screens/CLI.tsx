import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { MIcon } from '../components/MIcon';
import { useApp } from '../store/app';
import { GROUP_LABEL, type CliCommand } from '../lib/cli';
import { msg, t } from '../i18n';

const WINDOWS = window.api?.platform === 'win32';

const INTRO = msg('Sentinel Node Manager — built-in CLI. Type `help` for the full command list, or click any command on the left to insert it. Use the arrow keys to recall previous commands.');

export function CLI() {
  const {
    navigate,
    pushToast,
    cliOutput: output,
    cliHistory: history,
    cliServerState: serverState,
    appendCliOutput,
    clearCliOutput,
    pushCliHistory,
    setCliServerState,
  } = useApp();
  const [filter, setFilter] = useState('');
  const [input, setInput] = useState('');
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [running, setRunning] = useState(false);
  const [serverBusy, setServerBusy] = useState(false);
  const [hidePollSpam, setHidePollSpam] = useState(true);
  // The registry lives in main; fetch its metadata once.
  const [COMMANDS, setCommands] = useState<CliCommand[]>([]);
  useEffect(() => {
    void window.api.cli
      .commands()
      .then((c) => setCommands(c as CliCommand[]))
      .catch((err: unknown) => pushToast({ title: t('Could not load CLI commands'), body: (err as Error).message, tone: 'error' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const outRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Preload may be missing in dev after HMR on preload-side edits. Surface a
  // synthetic state so the screen renders something useful instead of crashing.
  useEffect(() => {
    if (!window.api?.cli && !serverState) {
      setCliServerState({
        status: 'off',
        endpoint: null,
        sessionStartedAt: null,
        discoveryPath: null,
        error: t('Preload bridge missing window.api.cli — reload the app window.'),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const status = serverState?.status ?? 'off';
  const promptEnabled = status === 'off' || status === 'app-active';
  const isRemoteHolder = status === 'shell-active' || status === 'agent-active';

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? COMMANDS.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            c.summary.toLowerCase().includes(q) ||
            c.group.includes(q),
        )
      : COMMANDS;
    const out = new Map<CliCommand['group'], CliCommand[]>();
    for (const c of filtered) {
      const arr = out.get(c.group) ?? [];
      arr.push(c);
      out.set(c.group, arr);
    }
    return out;
  }, [filter, COMMANDS]);

  const visibleOutput = useMemo(
    () => (hidePollSpam ? output.filter((e) => !e.poll) : output),
    [output, hidePollSpam],
  );
  const hiddenPollCount = output.length - visibleOutput.length;

  useEffect(() => {
    if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight;
  }, [visibleOutput.length]);

  const startServer = async () => {
    setServerBusy(true);
    try {
      const s = await window.api.cli.start();
      setCliServerState(s);
      if (s.error) {
        pushToast({ title: t('CLI server failed to start'), body: s.error, tone: 'error' });
      } else {
        pushToast({ title: t('CLI server started'), tone: 'success' });
      }
    } catch (err) {
      pushToast({
        title: t('CLI server failed to start'),
        body: (err as Error).message,
        tone: 'error',
      });
    } finally {
      setServerBusy(false);
    }
  };

  const stopServer = async () => {
    setServerBusy(true);
    try {
      const s = await window.api.cli.stop();
      setCliServerState(s);
      pushToast({ title: t('CLI server stopped'), tone: 'info' });
    } finally {
      setServerBusy(false);
    }
  };

  const openInPowerShell = async () => {
    if (status === 'off') {
      pushToast({
        title: t('Start the CLI server first'),
        body: WINDOWS ? t('PowerShell connects to the same server the in-app CLI uses.') : undefined,
        tone: 'warn',
      });
      return;
    }
    setServerBusy(true);
    try {
      const r = await window.api.cli.openPowerShell();
      if (!r.ok) {
        pushToast({
          title: t('Could not open PowerShell'),
          body: r.error,
          tone: 'error',
        });
      } else if (r.command) {
        await navigator.clipboard.writeText(r.command);
        pushToast({ title: t('Copied. Paste it into your terminal.'), body: r.command, tone: 'success' });
      }
    } catch (err) {
      pushToast({ title: t('Could not copy'), body: (err as Error).message, tone: 'error' });
    } finally {
      setServerBusy(false);
    }
  };

  // ─── command execution ─────────────────────────────────────────────────────

  const runLocally = async (line: string, trimmed: string) => {
    // Path used when the CLI server is off — keeps the screen functional
    // even before the user starts the server.
    setRunning(true);
    const walletEpoch = useApp.getState().walletEpoch;
    try {
      const r = await window.api.cli.exec(trimmed);
      if (useApp.getState().walletEpoch !== walletEpoch) return;
      appendCliOutput(r.ok ? { kind: 'ok', text: r.text } : { kind: 'err', text: r.error ?? t('Unknown error') });
    } catch (err) {
      if (useApp.getState().walletEpoch !== walletEpoch) return;
      appendCliOutput({ kind: 'err', text: (err as Error).message });
    } finally {
      setRunning(false);
    }
    void line;
  };

  const runViaServer = async (line: string) => {
    setRunning(true);
    try {
      // Output is streamed via cli.onStream — we don't need to append here
      // for input/ok/err; the stream event arrives for both this client and
      // any other watcher.
      // The server broadcasts input/ok/err events for this run; nothing to append here.
      await window.api.cli.run(line);
    } catch (err) {
      appendCliOutput({ kind: 'err', text: (err as Error).message });
    } finally {
      setRunning(false);
    }
  };

  const run = async (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed === 'wallet.create') {
      navigate({ name: 'wallet-setup' });
      return;
    }
    pushCliHistory(trimmed);
    setHistoryIdx(-1);

    if (trimmed === 'clear' || trimmed === 'cls') {
      clearCliOutput();
      return;
    }
    if (trimmed === 'help') {
      appendCliOutput({ kind: 'input', text: `$ ${trimmed}` });
      const lines = [
        t('Available commands:'),
        ...COMMANDS.map((c) => `  ${c.name.padEnd(28)} ${c.summary}`),
        '',
        t('Built-in:'),
        `  ${'help'.padEnd(28)} ${t('Print this help.')}`,
        `  ${'clear, cls'.padEnd(28)} ${t('Clear the output.')}`,
        '',
        t('Tip: click any command on the left to insert its usage; ↑/↓ recalls history.'),
      ].join('\n');
      appendCliOutput({ kind: 'info', text: lines });
      return;
    }

    if (status === 'app-active') {
      // The server will broadcast input/ok/err events back to us — no local append.
      await runViaServer(trimmed);
      return;
    }

    // Server off → run in renderer (legacy fallback path).
    appendCliOutput({ kind: 'input', text: `$ ${trimmed}` });
    await runLocally(line, trimmed);
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (running || !promptEnabled) return;
    void run(input);
    setInput('');
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(next);
      setInput(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx === -1) return;
      const next = historyIdx + 1;
      if (next >= history.length) {
        setHistoryIdx(-1);
        setInput('');
      } else {
        setHistoryIdx(next);
        setInput(history[next]);
      }
    }
  };

  const insertCommand = (c: CliCommand) => {
    setInput(c.usage);
    inputRef.current?.focus();
  };

  const copyCommand = async (c: CliCommand) => {
    try {
      await navigator.clipboard.writeText(c.usage);
      pushToast({ title: t('Copied to clipboard'), body: c.name, tone: 'success' });
    } catch {
      pushToast({ title: t('Could not copy'), tone: 'error' });
    }
  };

  const copyEndpoint = async () => {
    const endpoint = serverState?.endpoint;
    if (!endpoint) return;
    try {
      await navigator.clipboard.writeText(endpoint);
      pushToast({ title: t('Address copied'), tone: 'success' });
    } catch (err) {
      console.warn('[cli] clipboard unavailable', (err as Error).message);
      pushToast({ title: t('Could not copy'), tone: 'error' });
    }
  };

  const runCommand = (c: CliCommand) => {
    if (running || !promptEnabled) return;
    void run(c.name);
  };

  // ─── server status display ────────────────────────────────────────────────

  const statusLabel =
    status === 'off'
      ? t('Server off')
      : status === 'app-active'
        ? t('Active in app')
        : status === 'shell-active'
          ? WINDOWS
            ? t('Active in PowerShell — read-only here')
            : t('Active in a terminal — read-only here')
          : t('Active in AI agent — read-only here');

  const statusTone =
    status === 'off'
      ? { color: 'var(--text-dim)', dot: 'var(--text-dim)' }
      : status === 'app-active'
        ? { color: 'var(--green)', dot: 'var(--green)' }
        : { color: 'var(--yellow)', dot: 'var(--yellow)' };

  return (
    <div className="flex flex-col gap-3" style={{ height: 'calc(100vh - 96px)' }}>
      <PageHeader
        title="CLI"
        subtitle={t('Every IPC handler the GUI uses, callable from here, PowerShell, or an AI agent.')}
      />

      {/* Server control bar */}
      <div className="card grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-4 shrink-0" style={{ padding: '14px 16px' }}>
        <div
          className="grid place-items-center shrink-0"
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            background: 'var(--bg-input)',
            border: '1px solid var(--border)',
            color: status === 'off' ? 'var(--text-dim)' : 'var(--accent)',
          }}
        >
          {/* Command prompt: a chevron and a cursor line. */}
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M5 7.5 10 12l-5 4.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path d="M12.5 17H19" stroke="var(--text)" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
        <div className="grid grid-rows-[20px_24px] items-center min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[14px] font-medium shrink-0" style={{ color: 'var(--text)' }}>
              {t('CLI server')}
            </span>
            <span
              className={`chip min-w-0 ${status === 'off' ? 'chip-muted' : status === 'app-active' ? 'chip-success' : 'chip-warn'}`}
              title={statusLabel}
            >
              <span className="truncate">{statusLabel}</span>
            </span>
          </div>
          {serverState?.endpoint ? (
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[12px] shrink-0" style={{ color: 'var(--text-dim)' }}>
                {t('Listening on')}
              </span>
              <button
                type="button"
                onClick={() => void copyEndpoint()}
                title={t('Copy the address')}
                className="flex items-center gap-2 min-w-0 h-6"
                style={{
                  padding: '0 8px',
                  borderRadius: 6,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                <span className="text-[12px] truncate" style={{ fontFamily: 'var(--font-mono)' }}>
                  {serverState.endpoint}
                </span>
                <MIcon name="content_copy" size={12} />
              </button>
            </div>
          ) : (
            <div className="text-[12px] truncate" style={{ color: 'var(--text-dim)' }} title={t('Start the server so PowerShell or an AI agent can share this session.')}>
              {t('Start the server so PowerShell or an AI agent can share this session.')}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {status === 'off' ? (
            <button className="btn btn-primary" onClick={() => void startServer()} disabled={serverBusy}>
              <MIcon name="play_arrow" size={14} />
              {t('Start server')}
            </button>
          ) : (
            <>
              <button
                className="btn btn-secondary"
                onClick={() => void openInPowerShell()}
                disabled={serverBusy}
                title={WINDOWS ? t('Open a PowerShell window connected to this server') : t('Copy the command that connects your terminal to this server')}
              >
                <MIcon name="terminal" size={14} />
                {WINDOWS ? t('Open in PowerShell') : t('Copy terminal command')}
              </button>
              <button
                className="btn btn-danger"
                style={{ color: 'color-mix(in srgb, var(--red) 80%, var(--text))' }}
                onClick={() => void stopServer()}
                disabled={serverBusy}
              >
                <MIcon name="stop" size={16} filled />
                {t('Stop server')}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-12 gap-4 flex-1 min-h-0">
        {/* Reference panel */}
        <div className="col-span-12 lg:col-span-5 flex flex-col min-h-0">
          <div className="card flex flex-col overflow-hidden flex-1 min-h-0">
            <div className="card-header">
              <div className="card-title flex items-center gap-2">
                <MIcon name="menu_book" size={14} />
                {t('Command reference')}
              </div>
              <div
                className="flex items-center gap-1 px-2 py-1 rounded"
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  flex: '0 1 180px',
                  minWidth: 0,
                }}
              >
                <MIcon name="search" size={12} />
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={t('Filter…')}
                  className="flex-1 min-w-0 bg-transparent text-xs outline-none"
                  style={{ color: 'var(--text)' }}
                />
              </div>
            </div>
            <div className="overflow-y-auto overflow-x-hidden flex-1 min-h-0">
              {[...groups.entries()].map(([group, cmds]) => (
                <div key={group}>
                  <div
                    className="text-[11px] uppercase tracking-wider px-4 py-2 sticky top-0"
                    style={{
                      color: 'var(--text-dim)',
                      background: 'var(--bg)',
                      borderBottom: '1px solid var(--border)',
                    }}
                  >
                    {GROUP_LABEL[group]}
                  </div>
                  <ul>
                    {cmds.map((c) => (
                      <li
                        key={c.name}
                        className="px-4 py-3 flex flex-col gap-1.5"
                        style={{ borderBottom: '1px solid var(--border)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <code
                            className="text-[12px] font-medium min-w-0"
                            style={{ color: 'var(--accent)', fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}
                          >
                            {c.name}
                          </code>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              className="btn btn-ghost btn-sm"
                              title={t('Insert into prompt')}
                              onClick={() => insertCommand(c)}
                              disabled={!promptEnabled}
                            >
                              <MIcon name="input" size={12} />
                            </button>
                            <button
                              className="btn btn-ghost btn-sm"
                              title={t('Copy usage line')}
                              onClick={() => void copyCommand(c)}
                            >
                              <MIcon name="content_copy" size={12} />
                            </button>
                            {c.args.length === 0 && (
                              <button
                                className="btn btn-ghost btn-sm"
                                title={t('Run now')}
                                onClick={() => runCommand(c)}
                                disabled={running || !promptEnabled}
                              >
                                <MIcon name="play_arrow" size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                        <div
                          className="text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {t(c.summary)}
                        </div>
                        <pre
                          className="text-[11px] px-2 py-1 overflow-x-auto whitespace-pre"
                          style={{
                            background: 'var(--bg-input)',
                            border: '1px solid var(--border)',
                            borderRadius: 'var(--radius-md)',
                            color: 'var(--text)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          {c.usage}
                        </pre>
                        {c.args.length > 0 && (
                          <ul className="flex flex-col gap-0.5 ps-1">
                            {c.args.map((a) => (
                              <li
                                key={a.name}
                                className="text-[11px] flex items-start gap-2"
                                style={{ color: 'var(--text-dim)' }}
                              >
                                <code
                                  className="shrink-0"
                                  style={{
                                    color: a.required
                                      ? 'var(--text)'
                                      : 'var(--text-muted)',
                                    fontFamily: 'var(--font-mono)',
                                  }}
                                >
                                  {a.kind === 'positional'
                                    ? `<${a.name}>`
                                    : `--${a.name}`}
                                </code>
                                <span className="min-w-0" style={{ overflowWrap: 'anywhere' }}>
                                  {a.required ? '' : '(optional) '}
                                  {a.describe}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {groups.size === 0 && (
                <div
                  className="text-xs text-center py-8"
                  style={{ color: 'var(--text-dim)' }}
                >
                  {t('No commands match "{filter}".', { filter })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Terminal panel */}
        <div className="col-span-12 lg:col-span-7 flex flex-col min-h-0">
          <div className="card flex flex-col overflow-hidden flex-1 min-h-0">
            <div className="card-header flex-wrap gap-y-2">
              <div className="card-title flex items-center gap-2">
                <MIcon name="terminal" size={14} />
                {t('Terminal')}
                {isRemoteHolder && (
                  <span
                    className="text-[11px] px-2 py-0.5 rounded"
                    style={{
                      background: 'rgba(245, 200, 66, 0.15)',
                      color: 'var(--yellow)',
                      border: '1px solid var(--yellow)',
                    }}
                  >
                    {t('READ-ONLY')}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`chip ${running ? 'chip-warn' : 'chip-success'}`}
                  style={{ fontSize: 10 }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ background: running ? 'var(--yellow)' : 'var(--green)' }}
                  />
                  {running ? t('Running…') : t('Ready')}
                </span>
                <button
                  className="btn btn-ghost btn-sm"
                  title={
                    hidePollSpam
                      ? t('Show every command, including repeated polling reads.')
                      : t('Hide repeated polling reads (deploy.status, system.report, nodes.list, etc.) plus shell connect/disconnect chatter.')
                  }
                  onClick={() => setHidePollSpam((v) => !v)}
                  aria-pressed={hidePollSpam}
                  style={
                    hidePollSpam
                      ? { color: 'var(--accent)', borderColor: 'var(--accent)' }
                      : undefined
                  }
                >
                  <MIcon
                    name={hidePollSpam ? 'visibility_off' : 'visibility'}
                    size={12}
                  />
                  {hidePollSpam ? t('Polls hidden') : t('Hide polls')}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  title={t('Clear output')}
                  onClick={() => clearCliOutput()}
                >
                  <MIcon name="delete_sweep" size={12} />
                  {t('Clear')}
                </button>
              </div>
            </div>
            <div
              ref={outRef}
              className="overflow-auto px-4 py-3 flex-1 min-h-0"
              style={{
                background: 'var(--bg-input)',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                lineHeight: 1.55,
              }}
            >
              {visibleOutput.map((e) => (
                <pre
                  key={e.id}
                  className={e.id === 0 ? 'cli-intro whitespace-pre-wrap' : 'whitespace-pre-wrap'}
                  style={{
                    color:
                      e.kind === 'input'
                        ? 'var(--accent)'
                        : e.kind === 'err'
                          ? 'var(--red)'
                          : e.kind === 'info'
                            ? 'var(--text-muted)'
                            : 'var(--text)',
                    margin: '4px 0',
                  }}
                >
                  {e.source && e.source !== 'app' && e.source !== 'system'
                    ? `[${e.source}] ${e.text}`
                    : e.id === 0 ? t(INTRO) : e.text}
                </pre>
              ))}
              {hidePollSpam && hiddenPollCount > 0 && (
                <div
                  className="text-[11px] mt-2 italic"
                  style={{ color: 'var(--text-dim)' }}
                >
                  {hiddenPollCount === 1 ? t('{hiddenPollCount} poll line hidden · click "Polls hidden" above to show them.', { hiddenPollCount }) : t('{hiddenPollCount} poll lines hidden · click "Polls hidden" above to show them.', { hiddenPollCount })}
                </div>
              )}
            </div>
            <form
              onSubmit={onSubmit}
              className="flex items-center gap-2 px-4 py-3"
              style={{ borderTop: '1px solid var(--border)' }}
            >
              <span
                style={{
                  color: 'var(--accent)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 13,
                }}
              >
                $
              </span>
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                disabled={running || !promptEnabled}
                placeholder={
                  isRemoteHolder
                    ? (status === 'shell-active' ? (WINDOWS ? t('Locked — PowerShell is the active client') : t('Locked — a terminal is the active client')) : t('Locked — AI agent is the active client'))
                    : running
                      ? t('Running…')
                      : t('Type a command, e.g. nodes.list')
                }
                className="flex-1 bg-transparent outline-none"
                style={{
                  color: 'var(--text)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 13,
                }}
                autoFocus
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={running || !promptEnabled || !input.trim()}
              >
                <MIcon name="keyboard_return" size={12} />
                {t('Run')}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
