// What the program repaired or had to leave out since it started (GET /api/health), in its own words. A sentence stays
// until somebody has read it, and does not come back in this browser: a chat that cannot be opened also says so in the list.
import { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { useI18n } from '../../../lib/i18n';

const SEEN = 'dmw:notices:seen';
function seen(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SEEN) ?? '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  } catch { return []; }
}

export function ServerNotices() {
  const { t } = useI18n();
  const [notices, setNotices] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      api.get<{ notices?: string[] }>('/api/health', controller.signal)
        .then(health => { const old = seen(); setNotices((health.notices ?? []).filter(text => !old.includes(text))); })
        .catch(() => undefined);
    };
    load();
    window.addEventListener('focus', load);
    return () => { controller.abort(); window.removeEventListener('focus', load); };
  }, []);
  if (!notices.length) return null;
  const close = () => {
    try { localStorage.setItem(SEEN, JSON.stringify([...new Set([...seen(), ...notices])].slice(-100))); }
    catch { /* Without storage they are gone until the page is loaded again. */ }
    setNotices([]);
  };
  return <div className="conn-notice server-notices" role="status">
    <div>{notices.map(text => <p key={text}>{text}</p>)}</div>
    <button type="button" className="btn sm" onClick={close}>{t('知道了', 'Got it')}</button>
  </div>;
}
