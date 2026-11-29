// node kill.cjs <engine> [n]: SIGKILL the browser (every process naming the profile) during a replace loop
// of a 4 MiB file, relaunch on the same profile and check the target. Disk backend only.
const fs = require('fs');
const { serve, engine, gate, killByProfile, tmpProfile, host, save } = require('./common.cjs');
const [name, nArg] = process.argv.slice(2); const N = Number(nArg || 14);
const runWorker = (page, url) => page.evaluate((u) => new Promise((resolve, reject) => { const w = new Worker(u); w.onmessage = (e) => resolve(e.data); w.onerror = (e) => reject(new Error(e.message || 'worker error')); }), url);
(async () => {
  const { server, base } = await serve(); const { type, opts } = engine(name);
  const out = { engine: name, host: host(), kills: N, startedAt: new Date().toISOString(), results: {} };
  for (const kind of ['createWritable', 'moveOver', 'syncInPlace']) {
    const res = {}; const sib = {}; const errors = [];
    for (let i = 0; i < N; i++) {
      const profile = tmpProfile();
      try {
        await gate();
        let ctx = await type.launchPersistentContext(profile, opts); out.browserVersion ??= ctx.browser()?.version() ?? null;
        let page = ctx.pages()[0] ?? await ctx.newPage(); await page.goto(`${base}/index.html`);
        await runWorker(page, `worker3.js?kind=${kind}`); // resolves on { ready }
        await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 260)));
        killByProfile(profile); await ctx.close().catch(() => {});
        await new Promise((r) => setTimeout(r, 600));
        ctx = await type.launchPersistentContext(profile, opts); page = ctx.pages()[0] ?? await ctx.newPage(); await page.goto(`${base}/index.html`);
        const r = await runWorker(page, 'worker3.js?mode=check');
        res[r.verdict] = (res[r.verdict] || 0) + 1; for (const s of r.siblings) sib[s] = (sib[s] || 0) + 1; for (const [k, v] of Object.entries(r.siblingContent || {})) { const key = `${r.verdict} target, ${k} ${v}`; (res.combos ??= {})[key] = (res.combos[key] || 0) + 1; }
        await ctx.close().catch(() => {});
      } catch (e) { errors.push(String(e).slice(0, 300)); killByProfile(profile); }
      fs.rmSync(profile, { recursive: true, force: true });
    }
    out.results[kind] = { verdicts: res, leftoverSiblings: sib, errors };
    console.error(name, kind, JSON.stringify(out.results[kind]));
  }
  // Completed replaces, then a kill after a delay while another file is being rewritten.
  out.completed = {};
  for (const delay of [0, 50, 300, 1000]) {
    const tally = {}; const errors = [];
    for (let i = 0; i < Math.ceil(N / 2); i++) {
      const profile = tmpProfile();
      try {
        await gate();
        let ctx = await type.launchPersistentContext(profile, opts); let page = ctx.pages()[0] ?? await ctx.newPage(); await page.goto(`${base}/index.html`);
        await runWorker(page, 'worker5.js?mode=write'); await new Promise((r) => setTimeout(r, delay));
        killByProfile(profile); await ctx.close().catch(() => {}); await new Promise((r) => setTimeout(r, 600));
        ctx = await type.launchPersistentContext(profile, opts); page = ctx.pages()[0] ?? await ctx.newPage(); await page.goto(`${base}/index.html`);
        const r = await runWorker(page, 'worker5.js?mode=check'); for (const [k, v] of Object.entries(r)) tally[`${k}:${v}`] = (tally[`${k}:${v}`] || 0) + 1;
        await ctx.close().catch(() => {});
      } catch (e) { errors.push(String(e).slice(0, 300)); killByProfile(profile); }
      fs.rmSync(profile, { recursive: true, force: true });
    }
    out.completed[`killAfter${delay}ms`] = { tally, errors }; console.error(name, 'completed', delay, JSON.stringify(tally));
  }
  save(`${host().platform}-${name}-kill.json`, out); server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
