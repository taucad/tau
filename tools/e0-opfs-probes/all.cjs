// node all.cjs: every probe, one browser at a time. ENGINES=chromium,firefox,webkit[,chrome] PARTS=run,kill,locks,hidden
const { spawnSync } = require('child_process'); const path = require('path'); const fs = require('fs');
const engines = (process.env.ENGINES || 'chromium,firefox,webkit').split(',');
const parts = (process.env.PARTS || 'run,kill,locks,hidden').split(',');
const log = [];
const go = (args, timeoutMs) => { const t0 = Date.now(); const r = spawnSync(process.execPath, args, { cwd: __dirname, stdio: 'inherit', timeout: timeoutMs }); log.push({ args, status: r.status, signal: r.signal, error: r.error?.message ?? null, ms: Date.now() - t0 }); };
for (const e of engines) {
  if (parts.includes('run')) for (const b of (e === 'firefox' ? ['disk', 'memory', 'private'] : ['disk', 'memory'])) go(['run.cjs', e, b], 45 * 60000);
  if (parts.includes('kill')) go(['kill.cjs', e, process.env.KILLS || '14'], 45 * 60000);
  if (parts.includes('locks')) go(['locks.cjs', e], 10 * 60000);
  if (parts.includes('hidden') && e !== 'webkit') go(['hidden.cjs', e], 20 * 60000); // ponytail: no way found to background a Playwright WebKit page
}
fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'results', `${process.platform}-runlog.json`), JSON.stringify(log, null, 1));
console.log(JSON.stringify(log, null, 1));
