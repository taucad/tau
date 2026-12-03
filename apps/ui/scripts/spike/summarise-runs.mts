/**
 * SPIKE (offline-first course review R3). Not for merge.
 * Markdown tables from `measure-install.mts` results: node summarise-runs.mts <dir> [<dir> ...]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

type Result = Record<string, any>;
const results: Result[] = process.argv
  .slice(2)
  .flatMap((directory) =>
    readdirSync(directory)
      .filter((name) => name.endsWith('.json') && !name.startsWith('batch-'))
      .map((name) => JSON.parse(readFileSync(join(directory, name), 'utf8')) as Result),
  );
const s = (ms: number | undefined): string => (ms === undefined || Number.isNaN(ms) ? '—' : (ms / 1000).toFixed(1));
const mb = (bytes: number | undefined): string => (bytes === undefined ? '—' : (bytes / 1e6).toFixed(1));
const limit = 300_000;

console.log('| Run | Profile | Variant | DevTools | Outcome | Install (s) | Boot done | S1 done | S2 | S3 | S4 | Stored/failed | Wire down (MB) | Storage used (MB) | Fits 5 min |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of results.toSorted((a, b) => String(a.id).localeCompare(String(b.id)))) {
  if (r.devtoolsAttached === false) {
    const rep = r.report ?? {};
    for (const [index, a] of (rep.attempts ?? []).entries()) {
      const p = a.lastProgress ?? {};
      const g = p.groupsDone ?? {};
      const ms = a.installMs ?? a.workerInstallMs ?? (a.endedAt - a.startedAt);
      console.log(
        `| ${r.id} #${index + 1} | ${r.profile} | ${r.variant} | no | ${a.outcome} | ${s(ms)} | ${s(g.boot)} | ${s(g.S1)} | ${s(g.S2)} | ${s(g.S3)} | ${s(g.S4)} | ${p.stored ?? '—'}/${p.failed ?? '—'} of ${p.total ?? '—'} | ${mb(r.wire?.down)} | ${mb(rep.storage?.usage)} | ${a.outcome === 'activated' ? (ms < limit ? 'yes' : 'NO') : 'NO'} |`,
      );
    }
    continue;
  }
  for (const a of r.attempts ?? []) {
    const p = a.lastProgress ?? {};
    const g = p.groupsDone ?? {};
    const ms = a.installMs ?? a.workerInstallMs;
    console.log(
      `| ${r.id}${(r.attempts?.length ?? 0) > 1 ? ` #${String(a.attempt + 1)}` : ''} | ${r.profile} | ${r.variant} | yes | ${a.outcome} | ${s(ms)} | ${s(g.boot)} | ${s(g.S1)} | ${s(g.S2)} | ${s(g.S3)} | ${s(g.S4)} | ${p.stored ?? '—'}/${p.failed ?? '—'} of ${p.total ?? '—'} | ${mb(a.wire?.down)} | ${mb(r.storage?.usage ?? a.storageAfter?.usage)} | ${ms === undefined ? '—' : ms < limit ? 'yes' : 'NO'} |`,
    );
  }
}

console.log('\n| Run | Batch | Link cut | Asked | Stored | Failed | Batch (s) | Whole after |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of results) {
  const fills = r.fills ?? r.report?.fills ?? [];
  for (const f of fills) {
    console.log(`| ${r.id} | ${f.batch} | ${f.cutDuringBatch ? 'yes' : ''} | ${f.asked} | ${f.stored} | ${f.failed} | ${s(f.ms)} | ${f.after ? `${f.after.stored}/${f.after.total}` : (f.status ? `${f.status.stored}/${f.status.total}` : '—')} |`);
  }
  if (fills.length > 0) {
    console.log(`| ${r.id} | total fill | | | | | ${s(r.fillMs ?? r.report?.fillMs)} | |`);
  }
}

console.log('\n| Run | Check | Result | Detail | Module errors | From worker |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const r of results) {
  for (const c of r.offline?.checks ?? r.report?.checks ?? []) {
    const extra = c.editor === undefined ? '' : ` (file opened: ${String(c.entryOpened)}, editor: ${String(c.editor)}, typed: ${String(c.typed)})`;
    console.log(`| ${r.id} | ${c.name} | ${c.pass ? 'pass' : 'fail'} | ${String(c.detail).replaceAll('|', '/')}${extra} | ${(c.moduleErrors ?? []).length} | ${c.fromWorker ?? '—'} |`);
  }
}
