// Troubleshooting traces: lists the recorded trace files by date and lets
// each one be downloaded, shared, viewed or deleted (see trace.js).
import { $, esc, toast, download, confirmDialog } from '../dom.js';
import { listTraces, traceText, traceFileName, deleteTrace, startTrace, trace } from '../../trace.js';
import { panelShown, setPanelShown } from '../trace-panel.js';
import { cloudContext } from '../../cloud.js';
import { listCloudTraces, cloudTraceText, uploadTraces } from '../../cloud-traces.js';

const VIEW_LINES = 200;

export function render(view, ctx) {
  ctx.setTitle('Traces');
  let closed = false;
  view.innerHTML = `
    <div class="card">
      <div class="muted">Everything the app does with the robot is recorded: Bluetooth messages, drill uploads and the
        robot's replies, every shot, batch gaps, serve lab events, errors and messages shown on screen.
        A new file starts each time the app opens and each time you connect. The newest 25 are kept.</div>
      <div class="hint" style="margin-top:8px">To report a problem, download the file from when it happened
        (or Download all) and attach it in the chat.</div>
      <div class="row-between" style="margin-top:12px"><b>Live trace bar</b><button class="switch ${panelShown() ? 'on' : ''}" id="panel"></button></div>
      <div class="hint">Shows lines at the bottom of the screen as they're recorded. Hiding it doesn't stop recording.</div>
    </div>
    <div class="card" id="list"><div class="hint">Loading…</div></div>
    <div class="card" id="cloud-list"></div>`;

  $('#panel', view).addEventListener('click', e => {
    const on = !panelShown();
    setPanelShown(on);
    e.currentTarget.classList.toggle('on', on);
  });

  const list = $('#list', view);
  let files = [];

  async function paint() {
    files = await listTraces();
    if (closed) return;
    const dur = f => {
      const s = Math.round(((f.endedAt ?? f.startedAt) - f.startedAt) / 1000);
      return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
    };
    list.innerHTML = `
      <div class="row-between"><h3 style="margin:0">Trace files</h3>
        ${files.length ? '<button class="btn small" data-all="download">Download all</button>' : ''}</div>
      ${files.map(f => `
        <div class="timing-row" data-id="${f.id}">
          <div class="row-between">
            <div><b>${esc(new Date(f.startedAt).toLocaleString())}</b>
              <div class="hint">${esc(f.reason)} · ${f.count} lines · ${dur(f)}${f.current ? ' · <b>recording now</b>' : ''}</div></div>
          </div>
          <div class="lab-actions" style="flex-wrap:wrap">
            <button class="btn small" data-act="download">Download</button>
            ${navigator.canShare ? '<button class="btn small ghost" data-act="share">Share</button>' : ''}
            <button class="btn small ghost" data-act="view">View</button>
            ${f.current ? '' : '<button class="btn small danger" data-act="delete">Delete</button>'}
          </div>
          <pre class="trace-view" hidden style="max-height:50vh;overflow:auto;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all;background:var(--bg);padding:8px;border-radius:8px;margin:0"></pre>
        </div>`).join('') || '<div class="hint" style="margin-top:8px">No traces yet.</div>'}
      ${files.length > 1 ? '<div class="lab-actions"><button class="btn small danger" data-all="delete">Delete all</button></div>' : ''}`;
  }

  list.addEventListener('click', async e => {
    const all = e.target.closest('[data-all]')?.dataset.all;
    if (all === 'download') return downloadAll();
    if (all === 'delete') return deleteAll();
    const act = e.target.closest('[data-act]')?.dataset.act;
    const row = e.target.closest('[data-id]');
    if (!act || !row) return;
    const f = files.find(x => x.id === Number(row.dataset.id));
    if (!f) return;
    if (act === 'download') {
      download(traceFileName(f), await traceText(f.id), 'text/plain');
    } else if (act === 'share') {
      const file = new File([await traceText(f.id)], traceFileName(f), { type: 'text/plain' });
      if (!navigator.canShare({ files: [file] })) return toast('Sharing files is not supported here; use Download');
      navigator.share({ files: [file], title: traceFileName(f) }).catch(() => {});
    } else if (act === 'view') {
      const pre = $('.trace-view', row);
      if (!pre.hidden) { pre.hidden = true; return; }
      const lines = (await traceText(f.id)).split('\n');
      const body = lines.slice(4);
      pre.textContent = (body.length > VIEW_LINES ? `… last ${VIEW_LINES} of ${body.length - 1} lines (Download has all)\n` : '')
        + body.slice(-VIEW_LINES).join('\n');
      pre.hidden = false;
      pre.scrollTop = pre.scrollHeight;
    } else if (act === 'delete') {
      if (!await confirmDialog('Delete trace', `Delete the trace from ${new Date(f.startedAt).toLocaleString()}?`, 'Delete')) return;
      await deleteTrace(f.id);
      paint();
    }
  });

  async function downloadAll() {
    const parts = [];
    for (const f of [...files].reverse()) parts.push(`===== ${traceFileName(f)} =====\n${await traceText(f.id)}`);
    download(traceFileName({ startedAt: Date.now(), reason: 'all' }), parts.join('\n'), 'text/plain');
  }

  async function deleteAll() {
    if (!await confirmDialog('Delete all traces', 'Delete every trace file, including the one recording now?', 'Delete all')) return;
    for (const f of files) await deleteTrace(f.id);
    startTrace('traces cleared');
    trace('app', 'all trace files deleted');
    paint();
  }

  // Cloud copies from every signed-in device (cloud-traces.js).
  const cloudList = $('#cloud-list', view);
  let cloudFiles = [];
  async function paintCloud() {
    if (!cloudContext()) {
      cloudList.innerHTML = `<h3 style="margin:0">Cloud copies</h3>
        <div class="hint" style="margin-top:6px">Sign in under Settings → Cloud sync and trace files are uploaded
        automatically, so a trace from the phone can be downloaded on any device.</div>`;
      return;
    }
    cloudList.innerHTML = '<h3 style="margin:0">Cloud copies</h3><div class="hint" style="margin-top:6px">Loading…</div>';
    try {
      cloudFiles = await listCloudTraces() ?? [];
    } catch (e) {
      if (!closed) cloudList.innerHTML = `<h3 style="margin:0">Cloud copies</h3><div class="hint" style="margin-top:6px">Could not load: ${esc(e?.code ?? e?.message ?? e)}</div>`;
      return;
    }
    if (closed) return;
    cloudList.innerHTML = `
      <div class="row-between"><h3 style="margin:0">Cloud copies</h3>
        <button class="btn small ghost" data-cloud-all="upload">Upload now</button></div>
      <div class="hint" style="margin-top:6px">Trace files from all your signed-in devices, uploaded about once a minute
        and when the app goes to the background. The newest 40 are kept.</div>
      ${cloudFiles.map(f => `
        <div class="timing-row row-between" data-cloud-id="${esc(f.id)}">
          <div><b>${esc(new Date(f.startedAt).toLocaleString())}</b>
            <div class="hint">${esc(f.device)} · ${esc(f.reason)} · ${f.lines} lines</div></div>
          <button class="btn small" data-cloud-act="download">Download</button>
        </div>`).join('') || '<div class="hint" style="margin-top:8px">Nothing uploaded yet.</div>'}`;
  }
  cloudList.addEventListener('click', async e => {
    if (e.target.closest('[data-cloud-all]')) {
      toast('Uploading…');
      await uploadTraces();
      return paintCloud();
    }
    const row = e.target.closest('[data-cloud-id]');
    if (!row || !e.target.closest('[data-cloud-act]')) return;
    const f = cloudFiles.find(x => x.id === row.dataset.cloudId);
    if (!f) return;
    try {
      download(f.name.replace(/\.txt$/, `-${f.device.replace(/\W+/g, '-')}.txt`), await cloudTraceText(f), 'text/plain');
    } catch (err) {
      toast(`Download failed: ${err?.code ?? err?.message ?? err}`);
    }
  });

  paint();
  paintCloud();
  return () => { closed = true; };
}
