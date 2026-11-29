// node run.cjs <engine> <disk|memory>: the ported Chromium probes, the E0 additions and the quota cases.
const fs = require('fs'); const path = require('path');
const { serve, open, host, save } = require('./common.cjs');
const [name, backend] = process.argv.slice(2);
const MiB = 1 << 20;
const STEP_MS = Number(process.env.STEP_TIMEOUT_MS || 600000);
// A worker that never answers is recorded with the last step it started, not waited on forever.
const withTimeout = (page, p) => Promise.race([p.catch((e) => ({ error: String(e) })), new Promise((r) => setTimeout(r, STEP_MS)).then(async () => ({ timeout: STEP_MS, lastStepStarted: await page.evaluate(() => window.lastProgress).catch(() => null) }))]);
(async () => {
  const { server, base } = await serve();
  const out = { engine: name, backend, host: host(), startedAt: new Date().toISOString() };
  const s = await open(name, backend);
  out.browserVersion = s.context.browser()?.version() ?? null;
  const page = s.context.pages()[0] ?? await s.context.newPage();
  page.setDefaultTimeout(600000);
  await page.goto(`${base}/index.html`);
  out.mainThreadApis = await page.evaluate(() => window.mainThreadApis()).catch((e) => ({ error: String(e) }));
  for (const w of ['worker-misc.js', 'worker.js', 'worker2.js']) { const t0 = Date.now(); out[w] = await withTimeout(page, page.evaluate((x) => window.run(x), w)); console.error(name, backend, w, Date.now() - t0, 'ms'); }
  // Quota. Chromium: DevTools quota override. Others: see below.
  let quota = null;
  if (name === 'chromium' || name === 'chrome') {
    const cdp = await s.context.newCDPSession(page);
    try { await cdp.send('Storage.overrideQuotaForOrigin', { origin: base, quotaSize: 24 * MiB }); out.quotaMethod = 'DevTools Storage.overrideQuotaForOrigin, 24 MiB'; quota = await withTimeout(page, page.evaluate(() => window.run("worker-quota.js"))); }
    catch (e) { out.quotaMethod = 'override failed: ' + e.message; }
  }
  if (s.profile) {
    // where did OPFS put the files?
    const walk = (d, acc = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, acc); else acc.push(p); } return acc; };
    try { out.profileFileCount = walk(s.profile).length; } catch {}
  }
  await s.close();
  if (name === 'firefox') {
    // Firefox: fixed temporary-storage limit pref; the group limit follows from it.
    const f = await open(name, backend, { firefoxUserPrefs: { 'dom.quotaManager.temporaryStorage.fixedLimit': 51200 } });
    const p = f.context.pages()[0] ?? await f.context.newPage(); p.setDefaultTimeout(600000);
    await p.goto(`${base}/index.html`); out.quotaMethod = 'pref dom.quotaManager.temporaryStorage.fixedLimit = 51200 KiB';
    quota = await withTimeout(p, p.evaluate(() => window.run('worker-quota.js'))); await f.close();
  }
  if (name === 'webkit') {
    // WebKit: no quota control from Playwright; fill only when the origin quota is small enough.
    const f = await open(name, backend); const p = f.context.pages()[0] ?? await f.context.newPage(); p.setDefaultTimeout(600000);
    await p.goto(`${base}/index.html`);
    const est = await p.evaluate(() => navigator.storage.estimate()).catch((e) => ({ error: String(e) }));
    out.quotaEstimate = est;
    const cap = Number(process.env.WEBKIT_FILL_CAP_MIB || 1024);
    if (est.quota && est.quota <= cap * MiB) { out.quotaMethod = `fill to the reported quota (${est.quota} bytes)`; quota = await withTimeout(p, p.evaluate(() => window.run('worker-quota.js?maxChunks=8192'))); }
    else out.quotaMethod = `not run: reported quota ${est.quota} bytes exceeds the ${cap} MiB fill cap`;
    await f.close();
  }
  out.quota = quota; out.finishedAt = new Date().toISOString();
  save(`${host().platform}-${name}-${backend}.json`, out);
  server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
