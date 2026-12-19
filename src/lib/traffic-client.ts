import { normalizeAttribution } from './tracking';

let current: { id: string; request: Promise<void> } | undefined;
const directKey = 'skinbump:direct-landing';

export function clearLanding() {
  try {
    sessionStorage.removeItem(directKey);
    sessionStorage.removeItem('upgrader-attribution');
  } catch { /* Tracking storage is optional. */ }
  const historyState = { ...window.history.state };
  delete historyState.skinbumpLanding;
  window.history.replaceState(historyState, '');
  current = undefined;
}

export function captureLanding() {
  const attribution = normalizeAttribution(new URLSearchParams(window.location.search));
  const paid = Object.keys(attribution).length > 0;
  const signature = `${window.location.pathname}:${JSON.stringify(attribution)}`;
  const saved = window.history.state?.skinbumpLanding as { id: string; signature: string; done?: boolean } | undefined;
  if (saved?.signature === signature && saved.done) return;
  try { if (!paid && sessionStorage.getItem(directKey)) return; } catch { /* Capture can still use the history entry. */ }
  const id = saved?.signature === signature ? saved.id : crypto.randomUUID();
  if (current?.id === id) return current.request;
  const entry = { id, signature };
  window.history.replaceState({ ...window.history.state, skinbumpLanding: entry }, '');
  const request = fetch('/api/traffic', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Upgrader-Request': '1' }, signal: AbortSignal.timeout(2000),
    body: JSON.stringify({ navigationId: id, path: window.location.pathname, attribution }),
  }).then(response => {
    if (!response.ok) return;
    if (window.history.state?.skinbumpLanding?.id === id) {
      window.history.replaceState({ ...window.history.state, skinbumpLanding: { ...entry, done: true } }, '');
    }
    try { sessionStorage.setItem(directKey, '1'); } catch { /* History still prevents a repeat. */ }
  }).catch(() => {}).finally(() => { if (current?.id === id) current = undefined; });
  current = { id, request };
  return request;
}
