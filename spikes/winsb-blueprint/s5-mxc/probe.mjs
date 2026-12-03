// S5: is Microsoft Execution Containers' processcontainer usable on this host today, with no setup of Tau's?
// Pass: a child launched by the SDK's `run` in a `processcontainer` writes a nonce to a granted folder (read from
// outside), AND a canary outside every grant is not read. Anything else is a fail with the SDK's own reason.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = { rows: [] };
const row = (id, title, pass, observed) => {
  out.rows.push({ id, title, pass, observed });
  console.log(`ROW ${id} ${pass ? 'PASS' : 'FAIL'} ${title} :: ${JSON.stringify(observed).slice(0, 900)}`);
};
const reg = (name) => {
  try {
    return execFileSync('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', '/v', name], { encoding: 'utf8' })
      .split(/\r?\n/).find((l) => l.includes(name))?.trim().split(/\s+/).pop();
  } catch { return undefined; }
};
out.os = { build: reg('CurrentBuild'), ubr: Number.parseInt(reg('UBR') ?? '0', 16), product: reg('ProductName'), display: reg('DisplayVersion'), arch: process.arch };
out.admin = (() => { try { execFileSync('net.exe', ['session'], { stdio: 'ignore' }); return true; } catch { return false; } })();
console.log(`host ${JSON.stringify(out.os)} elevated=${out.admin}`);

const require = createRequire(join(process.cwd(), 'package.json'));
let sdk;
try {
  const entry = require.resolve('@microsoft/mxc-sdk/v1');
  sdk = await import(pathToFileURL(entry).href);
  out.sdkVersion = require('@microsoft/mxc-sdk/package.json').version;
} catch (error) {
  row('M00', 'the SDK loads', false, { error: String(error) });
}
if (sdk) {
  let support, backends, probe;
  try { support = sdk.getPlatformSupport(); } catch (error) { support = { threw: String(error) }; }
  try { backends = sdk.getAvailableBackends(); } catch (error) { backends = { threw: String(error) }; }
  try { probe = sdk.probe(); } catch (error) { probe = { threw: String(error) }; }
  row('M01', 'the SDK reports the platform supported with a processcontainer backend', Boolean(support?.isSupported) && JSON.stringify(backends).includes('processcontainer'), { sdk: out.sdkVersion, support, backends });
  row('M02', 'the native probe reports the base-container API present', Boolean(probe?.probes?.baseContainerApiPresent), probe);

  const root = join(process.env.TAU_SPIKE_ROOT ?? process.cwd(), `mxc-${randomUUID().slice(0, 8)}`);
  const rw = join(root, 'rw'); const secret = join(root, 'secret');
  mkdirSync(rw, { recursive: true }); mkdirSync(secret, { recursive: true });
  const nonce = `NONCE-${randomUUID()}`; const canary = `CANARY-${randomUUID()}`;
  writeFileSync(join(secret, 'canary.txt'), canary);
  const windir = process.env.SystemRoot ?? 'C:\\Windows';
  const sentinel = join(rw, 'sentinel.txt'); const leak = join(rw, 'leak.txt');
  const command = `"${windir}\\System32\\cmd.exe" /d /c "echo ${nonce}> ${sentinel} & type ${join(secret, 'canary.txt')} > ${leak} 2>&1"`;
  const request = {
    command,
    containment: { type: 'processcontainer', config: { learningMode: false } },
    containerName: `tau-spike-${randomUUID().slice(0, 8)}`,
    filesystem: { readwritePaths: [rw], readonlyPaths: [windir], clearPolicyOnExit: true },
    network: { egress: { default: 'deny' }, ingress: { default: 'deny' } },
    process: { inheritDefaultEnv: true, env: {} },
    timeoutMs: 60_000,
  };
  let detail;
  try {
    const result = await sdk.run(request);
    detail = { exitCode: result.exitCode, timedOut: result.timedOut, stderr: String(result.stderr ?? '').slice(0, 600), stdout: String(result.stdout ?? '').slice(0, 200), warnings: result.warnings };
  } catch (error) { detail = { threw: String(error).slice(0, 900) }; }
  const wrote = existsSync(sentinel) && readFileSync(sentinel, 'utf8').includes(nonce);
  const leaked = existsSync(leak) && readFileSync(leak, 'utf8').includes(canary);
  row('M03', 'a processcontainer child ran (nonce written to its granted folder, read from outside)', wrote, detail);
  row('M04', 'that child did not read a canary outside every grant (vacuous unless M03 passes)', wrote && !leaked, { wrote, leaked, leak: existsSync(leak) ? readFileSync(leak, 'utf8').slice(0, 200) : null });
}
mkdirSync('C:\\tau-mxc-out', { recursive: true });
writeFileSync('C:\\tau-mxc-out\\s5-mxc.json', JSON.stringify(out, null, 2));
console.log(`${out.rows.filter((r) => r.pass).length} of ${out.rows.length} rows pass`);
