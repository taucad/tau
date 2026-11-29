// node hidden.cjs <chromium|chrome|firefox>: a tab holding a Web Lock (main thread and dedicated worker) is put in the
// background by opening a second tab in the same window, outside Playwright (which keeps its pages visible):
// Chromium and Chrome through raw DevTools protocol, Firefox through WebDriver BiDi. Is it suspended, does it keep
// its locks, and do ifAvailable and steal behave from the other tab? HOLD_MS (default 330 s) spans Chromium's
// five-minute intensive-throttling threshold.
const { spawn } = require('child_process'); const fs = require('fs'); const path = require('path');
const pw = require('playwright');
const { serve, gate, tmpProfile, killByProfile, host, save } = require('./common.cjs');
const { pageA, fromB, readA, gaps } = require('./lockfns.cjs');
const [name] = process.argv.slice(2); const HOLD = Number(process.env.HOLD_MS || 330000);
const exe = () => {
  if (name === 'chromium') return pw.chromium.executablePath();
  if (name === 'chrome') return process.env.CHROME_EXE || { darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' }[process.platform] || 'google-chrome';
  return process.env.FIREFOX_EXE || { darwin: '/Applications/Firefox.app/Contents/MacOS/firefox', win32: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe' }[process.platform] || 'firefox';
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expr = (fn) => `(async () => (JSON.stringify(await (${fn.toString()})()) ?? "null"))()`;
const rpc = (ws) => { let id = 0; const wait = new Map(); const events = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const { res, rej } = wait.get(d.id); wait.delete(d.id); (d.error ? rej(new Error(JSON.stringify(d.error).slice(0, 300) + (d.message ? ' ' + d.message : ''))) : res(d.result)); } else events.push(d); };
  return (method, params = {}, extra = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, { res, rej }); setTimeout(() => { if (wait.has(i)) { wait.delete(i); rej(new Error(`timeout: ${method}`)); } }, method === "script.evaluate" || method === "Runtime.evaluate" ? 60000 : 30000); ws.send(JSON.stringify({ id: i, method, params, ...extra })); }); };
const launch = (args, re, profile) => new Promise((resolve, reject) => {
  const p = spawn(exe(), args, { stdio: ['ignore', 'pipe', 'pipe'] }); let buf = '';
  const on = (d) => { buf += d; const m = buf.match(re); if (m) resolve({ p, url: m[1] }); };
  p.stdout.on('data', on); p.stderr.on('data', on); p.on('error', reject);
  setTimeout(() => reject(new Error('no debugging url: ' + buf.slice(0, 400))), 30000);
});
const openWs = (url) => new Promise((res, rej) => { const ws = new WebSocket(url); ws.onopen = () => res(ws); ws.onerror = (e) => rej(new Error('ws error ' + url)); });
(async () => {
  const { server, base } = await serve(); const url = `${base}/index.html`;
  await gate();
  const profile = tmpProfile(); const out = { engine: name, host: host(), holdMs: HOLD, executable: exe(), startedAt: new Date().toISOString() };
  let drv;
  if (name === 'firefox') {
    const port = 9300 + Math.floor(Math.random() * 500);
    const { p, url: wsBase } = await launch(['-profile', profile, '-no-remote', '-new-instance', `--remote-debugging-port=${port}`, 'about:blank'], /WebDriver BiDi listening on (ws:\/\/\S+)/, profile);
    const ws = await openWs(wsBase.replace(/\/$/, '') + '/session'); const call = rpc(ws);
    const sess = await call('session.new', { capabilities: {} }); out.browserVersion = sess.capabilities?.browserVersion;
    const tree = await call('browsingContext.getTree', {}); const first = tree.contexts[0].context;
    drv = { p, kill: () => { ws.close(); p.kill('SIGKILL'); },
      tab: async (fresh) => {
        if (!fresh) { await call('browsingContext.navigate', { context: first, url, wait: 'complete' }); return first; }
        try { const c = (await call('browsingContext.create', { type: 'tab' })).context; await call('browsingContext.navigate', { context: c, url, wait: 'complete' }); out.secondTabBy = 'browsingContext.create'; return c; } catch (e) { out.createError = String(e); }
        // browsingContext.create did not answer in Playwright's Firefox build; window.open with user activation opens a tab.
        out.secondTabBy = 'window.open';
        await call('script.evaluate', { expression: `window.open(${JSON.stringify(url)}); 1`, target: { context: first }, awaitPromise: false, userActivation: true });
        for (let i = 0; i < 100; i++) { const t = await call('browsingContext.getTree', {}); const c = t.contexts.find((x) => x.context !== first); if (c && c.url === url) { await sleep(1000); return c.context; } await sleep(100); }
        throw new Error('second tab did not open');
      },
      activate: (ctx) => call('browsingContext.activate', { context: ctx }).catch((e) => { (out.activateErrors ??= []).push(String(e)); }),
      ev: async (ctx, fn) => { const r = await call('script.evaluate', { expression: expr(fn), target: { context: ctx }, awaitPromise: true }); if (r.type !== 'success') throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return JSON.parse(r.result.value); } };
  } else {
    const { p, url: wsUrl } = await launch([`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank'], /DevTools listening on (ws:\/\/\S+)/, profile);
    const ws = await openWs(wsUrl); const call = rpc(ws);
    out.browserVersion = (await call('Browser.getVersion')).product;
    const sessions = new Map();
    drv = { p, kill: () => { ws.close(); p.kill('SIGKILL'); },
      tab: async () => { const { targetId } = await call('Target.createTarget', { url }); const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true }); sessions.set(targetId, sessionId); for (let i = 0; i < 100; i++) { const r = await call('Runtime.evaluate', { expression: 'location.href + "|" + document.readyState', returnByValue: true }, { sessionId }); if (r.result?.value === url + '|complete') break; await sleep(100); } return targetId; },
      activate: (t) => call('Target.activateTarget', { targetId: t }),
      ev: async (t, fn) => { const r = await call('Runtime.evaluate', { expression: expr(fn), awaitPromise: true, returnByValue: true }, { sessionId: sessions.get(t) }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return JSON.parse(r.result.value); } };
  }
  try {
    const A = await drv.tab(false); out.aContext = await drv.ev(A, () => [location.href, isSecureContext, typeof navigator.locks, document.readyState]); await drv.ev(A, pageA); await sleep(1500);
    const B = await drv.tab(true); await drv.activate(B); await sleep(2000);
    out.hideMethod = 'second tab in the same window, activated';
    out.aVisibilityAfterB = await drv.ev(A, () => document.visibilityState);
    const hiddenFrom = Date.now(); await sleep(HOLD); const hiddenTo = Date.now();
    out.aVisibilityAtEnd = await drv.ev(A, () => document.visibilityState);
    out.fromB = await drv.ev(B, fromB);
    await drv.activate(A); await sleep(2000);
    const a = await drv.ev(A, readA);
    out.a = { events: a.events, mainRejected: a.mainRejected ?? null, workerMsgs: a.workerMsgs, mainThreadDuringHidden: gaps(a.main, hiddenFrom, hiddenTo), workerDuringHidden: a.workerBeats ? gaps(a.workerBeats, hiddenFrom, hiddenTo) : null };
  } catch (e) { out.error = String(e).slice(0, 500); }
  out.finishedAt = new Date().toISOString();
  drv.kill(); killByProfile(profile); await sleep(500); fs.rmSync(profile, { recursive: true, force: true });
  save(`${host().platform}-${name}-hidden.json`, out); server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
