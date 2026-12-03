// Floating live view of the trace (all categories), docked at the bottom of
// the screen. Tap the title to open or close it. It can be hidden from the
// Traces screen; recording to trace files carries on either way.
import { onLine, recentLines, formatLive } from '../trace.js';

const SHOW_KEY = 'tracePanel';   // 'off' hides the bar
const OPEN_KEY = 'bleLogOpen';   // '1' = expanded (name kept from the old BLE panel)

const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

export const panelShown = () => get(SHOW_KEY) !== 'off';

let wrap = null, unsubscribe = null;

export function setPanelShown(show) {
  set(SHOW_KEY, show ? 'on' : 'off');
  if (show) mountTracePanel(); else unmount();
}

function unmount() {
  unsubscribe?.();
  unsubscribe = null;
  wrap?.remove();
  wrap = null;
  document.documentElement.style.setProperty('--trace-h', '0px');
}

export function mountTracePanel() {
  if (wrap || !panelShown()) return;
  wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;background:#111;padding-bottom:env(safe-area-inset-bottom)';
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;background:#111;color:#4ade80;padding:5px 10px';
  const title = document.createElement('span');
  title.style.cssText = 'flex:1;font-weight:bold';
  const body = document.createElement('div');
  body.style.cssText = 'max-height:42vh;overflow:auto;background:rgba(0,0,0,.92);color:#e5e7eb;padding:6px 10px;white-space:pre-wrap;word-break:break-all';
  const files = document.createElement('button');
  files.textContent = 'Files';
  files.style.cssText = 'background:#333;color:#fff;border:0;border-radius:4px;padding:3px 8px';
  files.onclick = () => { location.hash = '#/traces'; };

  let open = get(OPEN_KEY) === '1';
  let count = 0;
  const lines = [];
  const refresh = () => { title.textContent = `Trace (${count}) ${open ? '▼' : '▲'}`; };
  const setOpen = o => { open = o; body.style.display = o ? 'block' : 'none'; set(OPEN_KEY, o ? '1' : '0'); refresh(); };
  const show = line => {
    lines.push(formatLive(line));
    if (lines.length > 300) lines.shift();
    count++;
    if (open) { body.textContent = lines.join('\n'); body.scrollTop = body.scrollHeight; }
    refresh();
  };
  title.onclick = () => {
    setOpen(!open);
    body.textContent = lines.join('\n');
    body.scrollTop = body.scrollHeight;
  };
  bar.append(title, files);
  wrap.append(bar, body);
  document.body.appendChild(wrap);
  recentLines().forEach(show);
  unsubscribe = onLine(show);
  // Publish the panel height so app.css lifts the bottom bar above it
  // instead of the panel covering the app's buttons.
  const syncHeight = () => { if (wrap) document.documentElement.style.setProperty('--trace-h', `${wrap.offsetHeight}px`); };
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncHeight).observe(wrap);
  setOpen(open);
  syncHeight();
}
