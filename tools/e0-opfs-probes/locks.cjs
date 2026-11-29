// node locks.cjs <engine>: Web Lock semantics across two Playwright pages (ifAvailable, steal, a shared request behind a queued
// exclusive one). Playwright keeps every page visible, so the hidden-tab probe is hidden.cjs.
const { serve, open, host, save } = require('./common.cjs');
const [name] = process.argv.slice(2); const HOLD = Number(process.env.HOLD_MS || 10000);
const headless = process.env.HEADED === '0';
const { pageA, fromB, readA, gaps } = require("./lockfns.cjs");
(async () => {
  const { server, base } = await serve();
  const extra = { headless };
  if (name === 'chromium' || name === 'chrome') extra.ignoreDefaultArgs = ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
  const s = await open(name, 'memory', extra);
  const out = { engine: name, host: host(), headless, holdMs: HOLD, browserVersion: s.context.browser()?.version() ?? null, ignoredDefaultArgs: extra.ignoreDefaultArgs ?? null, startedAt: new Date().toISOString() };
  const A = await s.context.newPage(); await A.goto(`${base}/index.html`); await A.evaluate(pageA);
  await A.waitForTimeout(1500);
  const B = await s.context.newPage(); await B.goto(`${base}/index.html`); await B.bringToFront();
  await B.waitForTimeout(2000);
  out.hideMethod = 'second page opened and brought to front';
  out.aVisibilityAfterB = await A.evaluate(() => document.visibilityState);
  if (out.aVisibilityAfterB !== 'hidden' && (name === 'chromium' || name === 'chrome')) {
    const cdp = await s.context.newCDPSession(A);
    try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}); const { windowId } = await cdp.send('Browser.getWindowForTarget'); await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } }); await B.waitForTimeout(2000); out.hideMethod += '; A window minimized by DevTools'; out.aVisibilityAfterMinimize = await A.evaluate(() => document.visibilityState); } catch (e) { out.minimizeError = e.message; }
  }
  const hiddenFrom = Date.now();
  await B.waitForTimeout(HOLD);
  const hiddenTo = Date.now();
  // From B, while A is still hidden.
  out.fromB = await B.evaluate(fromB);
  await A.bringToFront(); await A.waitForTimeout(2000);
  const a = await A.evaluate(readA);
  out.a = { events: a.events, mainRejected: a.mainRejected ?? null, workerMsgs: a.workerMsgs, mainThreadDuringHidden: gaps(a.main, hiddenFrom, hiddenTo), workerDuringHidden: a.workerBeats ? gaps(a.workerBeats, hiddenFrom, hiddenTo) : null };
  out.finishedAt = new Date().toISOString();
  save(`${host().platform}-${name}-locks${headless ? '-headless' : ''}.json`, out);
  await s.close(); server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
