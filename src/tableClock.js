// Firebase RTDB supplies the difference between server and device time.
// Anchor each sample to a monotonic clock so adjusting the OS clock during service
// cannot fast-forward an already scheduled table.
const key = 'posTableClockOffset';
let anchor;
let offset = 0;
try {
  const cached = Number(localStorage.getItem(key));
  if (Number.isFinite(cached)) offset = cached;
} catch { /* Private mode. */ }

export function tableNow() {
  return anchor ? Math.round(anchor.server + performance.now() - anchor.tick) : Date.now() + offset;
}

export function calibrateTableClock(delta) {
  if (!Number.isFinite(delta)) return false;
  anchor = { server: Date.now() + delta, tick: performance.now() };
  offset = delta;
  try { localStorage.setItem(key, String(delta)); } catch { /* In-memory sample still works. */ }
  return true;
}

export const hasClockSample = () => !!anchor;
