// Quota behaviour of each replace primitive at a near-full origin.
// Per case: wipe the origin, write a 4 MiB target of 'A' in place, fill 256 KiB chunks until a write
// fails, free 8 chunks (about 2 MiB of headroom), then replace the target with 3, 5 or 7 MiB of 'B'.
const MiB = 1 << 20; const CH = 256 * 1024; const MAX_CHUNKS = Number(new URLSearchParams(self.location.search).get('maxChunks') || 4096);
const fill = (c, n) => { const b = new Uint8Array(n); b.fill(c); return b; };
const err = (e) => `${e.name}: ${e.message}`;
(async () => {
  const root = await navigator.storage.getDirectory();
  const wipe = async () => { const ns = []; for await (const [n] of root.entries()) ns.push(n); for (const n of ns) await root.removeEntry(n, { recursive: true }).catch(() => {}); };
  const syncWrite = async (h, bytes) => { const a = await h.createSyncAccessHandle(); try { const n = a.write(bytes, { at: 0 }); if (n !== bytes.length) { const e = new Error(`short write: returned ${n} of ${bytes.length}`); e.name = 'ShortWrite'; e.ret = n; throw e; } a.truncate(bytes.length); a.flush(); return n; } finally { a.close(); } };
  const setup = async () => {
    await wipe();
    const d = await root.getDirectoryHandle('q', { create: true }); const st = await root.getDirectoryHandle('q-stage', { create: true });
    const h = await d.getFileHandle('target', { create: true }); await syncWrite(h, fill(65, 4 * MiB));
    const f = await root.getDirectoryHandle('filler', { create: true }); let n = 0; let stopError = null;
    for (; n < MAX_CHUNKS; n++) { const fh = await f.getFileHandle('c' + n, { create: true }); try { await syncWrite(fh, fill(70, CH)); } catch (e) { stopError = err(e); await f.removeEntry('c' + n).catch(() => {}); break; } }
    const freed = Math.min(8, n); for (let i = 0; i < freed; i++) await f.removeEntry('c' + (n - 1 - i));
    let estimate; try { estimate = await navigator.storage.estimate(); } catch { estimate = null; }
    return { d, st, h, info: { fillerChunksWritten: n, fillStoppedBy: stopError, chunksFreed: freed, reachedQuota: stopError !== null, estimateAfterSetup: estimate } };
  };
  const inspect = async (d, st, newSize) => {
    const f = await (await d.getFileHandle('target')).getFile(); const b = new Uint8Array(await f.arrayBuffer());
    let a = 0, bb = 0; for (let i = 0; i < b.length; i++) { if (b[i] === 65) a++; else if (b[i] === 66) bb++; }
    const left = async (dh) => { const xs = []; for await (const [n, e] of dh.entries()) { xs.push(n + (e.kind === 'file' ? `:${(await e.getFile()).size}` : '/')); } return xs; };
    const verdict = (b.length === 4 * MiB && a === b.length) ? 'untouched' : ((bb === b.length && b.length === newSize) ? "new" : "part way");
    return { size: b.length, bytesA: a, bytesB: bb, verdict, inTargetDir: await left(d), inStagingDir: await left(st) };
  };
  const prim = {
    staged: async ({ d, st }, bytes) => { const s = await st.getFileHandle('target', { create: true }); await syncWrite(s, bytes); await s.move(d, 'target'); },
    createWritable: async ({ h }, bytes) => { const w = await h.createWritable(); try { await w.write(bytes); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; } },
    inPlace: async ({ h }, bytes) => { await syncWrite(h, bytes); },
  };
  const out = { userAgent: navigator.userAgent, chunkBytes: CH, cases: {} };
  try { out.estimateBefore = await navigator.storage.estimate(); } catch { }
  for (const [kind, fn] of Object.entries(prim)) {
    for (const mib of [3, 5, 7]) {
      const key = `${kind}_4to${mib}MiB`;
      try {
        const ctx = await setup(); const r = { setup: ctx.info };
        try { await fn(ctx, fill(66, mib * MiB)); r.result = 'succeeded'; } catch (e) { r.result = err(e); if (e.ret !== undefined) r.writeReturned = e.ret; }
        r.after = await inspect(ctx.d, ctx.st, mib * MiB);
        out.cases[key] = r;
      } catch (e) { out.cases[key] = { error: err(e) }; }
    }
  }
  await wipe();
  postMessage(out);
})().catch((e) => postMessage({ fatal: `${e.name}: ${e.message}` }));
