import { useEffect, useState } from 'react';
import { MIcon } from './MIcon';
import { useApp } from '../store/app';
import { t } from '../i18n';

type SavedLogin = Awaited<ReturnType<typeof window.api.nodes.savedLogins>>[number];

/**
 * NM032 Settings → "Saved server logins": logins kept by the "Remember logins" tick box in the
 * Reconnect window, encrypted by the OS keychain. Shows host, user and method only, never the secret.
 */
export function SavedLoginsCard() {
  const { pushToast } = useApp();
  const [logins, setLogins] = useState<SavedLogin[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);

  const load = async () => {
    try {
      setLogins(await window.api.nodes.savedLogins());
      setUnread(false);
    } catch (err) {
      // Not "No saved logins": the list was not read, and saying it is empty would be wrong.
      console.warn('saved logins unavailable', err);
      setLogins([]);
      setUnread(true);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const forget = async (l: SavedLogin) => {
    const k = `${l.host}:${l.port}`;
    setBusy(k);
    try {
      await window.api.nodes.forgetLogin(l.host, l.port);
      pushToast({ tone: 'success', title: t('Login for {host} forgotten', { host: l.host }), body: t('It is not saved any more. This session keeps using it until the app restarts; after that, reconnect the server to control its nodes.') });
      await load();
    } catch (err) {
      pushToast({ tone: 'error', title: t('Could not forget the login'), body: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card sy-card">
      <div className="card-header sy-head">
        <div className="sy-head-main">
          <MIcon name="key" size={16} />
          <h2 className="card-title">{t('Saved server logins')}</h2>
        </div>
        {logins && logins.length > 0 && <div className="sy-caption">{logins.length}</div>}
      </div>
      <div className="card-body flex flex-col gap-2">
        <div className="sy-caption">
          {t('Reconnect servers saves logins here when you choose Remember logins. Your operating system encrypts them.')}
        </div>
        {logins === null ? null : logins.length === 0 ? (
          <div className="sy-zone-idle sy-caption">
            <MIcon name="info" size={16} />
            {unread ? t('The saved logins could not be read.') : t('No saved logins.')}
          </div>
        ) : (
          <ul className="sy-saved">
            {logins.map((l) => {
              const k = `${l.host}:${l.port}`;
              return (
                <li key={k}>
                  <MIcon name={l.method === 'key' ? 'key' : 'password'} size={16} />
                  <span className="sy-mono flex-1 min-w-0" style={{ overflowWrap: 'anywhere' }} title={k}>
                    {l.username}@<wbr />
                    {l.host}
                    {l.port !== 22 ? <span style={{ whiteSpace: 'nowrap' }}>:{l.port}</span> : null}
                  </span>
                  <button className="btn btn-ghost btn-sm" disabled={busy === k} onClick={() => void forget(l)}>
                    {t('Forget')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
