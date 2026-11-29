// Shared harness: static server, engine launch, gate file, kill by profile.
const http = require('http'); const fs = require('fs'); const path = require('path'); const os = require('os'); const { execSync } = require('child_process');
const pw = require('playwright');
const dir = __dirname;
const serve = () => new Promise((resolve) => {
  const server = http.createServer((req, res) => { const f = req.url.split('?')[0].slice(1) || 'index.html'; try { const b = fs.readFileSync(path.join(dir, path.basename(f))); res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); } catch { res.writeHead(404); res.end(); } });
  server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
});
// ENGINE: chromium | chrome (Google Chrome channel) | firefox | webkit
const engine = (name) => name === 'chrome' ? { type: pw.chromium, opts: { channel: 'chrome' } } : { type: pw[name], opts: {} };
const GATE = process.env.GATE_FILE || '/private/tmp/claude-501/tau-e0-measuring';
const gate = async () => { let said = false; while (fs.existsSync(GATE)) { if (!said) { console.error(`gate: ${GATE} exists, waiting`); said = true; } await new Promise((r) => setTimeout(r, 5000)); } };
const tmpProfile = () => fs.mkdtempSync(path.join(os.tmpdir(), 'e0p-'));
// Open a context. backend 'disk' = persistent profile; 'memory' = non-persistent context.
const open = async (name, backend, extra = {}) => {
  await gate();
  const { type, opts } = engine(name); const o = { ...opts, ...extra };
  if (backend === 'disk') { const profile = tmpProfile();
    // Firefox: Playwright's firefoxUserPrefs did not reach the quota manager on a persistent profile; user.js does.
    if (o.firefoxUserPrefs) fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(o.firefoxUserPrefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n'); const context = await type.launchPersistentContext(profile, o); return { context, profile, close: async () => { await context.close().catch(() => {}); fs.rmSync(profile, { recursive: true, force: true }); } }; }
  if (backend === 'private') o.firefoxUserPrefs = { ...o.firefoxUserPrefs, 'browser.privatebrowsing.autostart': true }; // Firefox only: every window private
  const browser = await type.launch(o); const context = await browser.newContext(); return { context, browser, close: () => browser.close().catch(() => {}) };
};
const killByProfile = (profile) => {
  if (process.platform === 'win32') {
    const p = profile.replace(/'/g, "''");
    try { execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${p}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`, { stdio: 'ignore' }); } catch {}
  } else { try { execSync(`pkill -9 -f ${JSON.stringify(profile)}`, { stdio: 'ignore' }); } catch {} }
};
const host = () => ({ platform: process.platform, release: os.release(), arch: process.arch, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, ci: !!process.env.CI });
const save = (file, obj) => { fs.mkdirSync(path.join(dir, 'results'), { recursive: true }); fs.writeFileSync(path.join(dir, 'results', file), JSON.stringify(obj, null, 1)); console.log('wrote results/' + file); };
module.exports = { serve, engine, gate, open, killByProfile, host, save, dir, tmpProfile };
