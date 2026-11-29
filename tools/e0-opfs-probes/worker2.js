const enc = new TextEncoder(); const out = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = async (name, fn) => { postMessage({ progress: name }); try { out[name] = await fn(); } catch (e) { out[name] = { error: `${e.name}: ${e.message}` }; } };
const fill = (ch, n) => { const b = new Uint8Array(n); b.fill(ch.charCodeAt(0)); return b; };
// E0: WebKit has only move(directory, name); fall back to it and say so.
const mv = async (h, d, n) => { if (typeof h.move !== 'function') return h.move(n); try { return await h.move(n); } catch (e) { if (e.name !== 'TypeError') throw e; const r = await h.move(d, n); out.moveOneArgumentFormUnsupported = true; return r; } };
(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('probe2-' + Math.random().toString(36).slice(2), { create: true });
  const N = 65536;
  const replace = {
    moveOver: async (name, bytes) => { const s = await dir.getFileHandle(name + '.stage', { create: true }); const a = await s.createSyncAccessHandle(); a.write(bytes, { at: 0 }); a.truncate(bytes.length); a.flush(); a.close(); await mv(s, dir, name); },
    createWritable: async (name, bytes) => { const h = await dir.getFileHandle(name, { create: true }); const w = await h.createWritable(); await w.write(bytes); await w.close(); },
    syncInPlace: async (name, bytes) => { const h = await dir.getFileHandle(name, { create: true }); let a; for (let i = 0; i < 50 && !a; i++) { try { a = await h.createSyncAccessHandle(); } catch { await sleep(0); } } if (!a) throw new Error('no handle'); try { a.write(bytes, { at: 0 }); a.truncate(bytes.length); a.flush(); } finally { a.close(); } },
  };
  for (const [kind, fn] of Object.entries(replace)) {
    await step('reader_' + kind, async () => {
      const name = 'r-' + kind; await fn(name, fill('A', N));
      let stop = false; const errs = {}; let reads = 0, torn = 0;
      const note = (op, e) => { const k = `${op}:${e.name}`; errs[k] = (errs[k] || 0) + 1; };
      const reader = (async () => { while (!stop) { let h, f; try { h = await dir.getFileHandle(name); } catch (e) { note('getFileHandle', e); continue; } try { f = await h.getFile(); } catch (e) { note('getFile', e); continue; } try { const b = new Uint8Array(await f.arrayBuffer()); reads++; if (b.length !== N || b[0] !== b[N - 1] || b[0] !== b[N >> 1]) torn++; } catch (e) { note('read', e); } } })();
      let ok = 0; const werrs = {};
      for (let i = 0; i < 300; i++) { try { await fn(name, fill(i % 2 ? 'B' : 'C', N)); ok++; } catch (e) { werrs[e.name] = (werrs[e.name] || 0) + 1; } }
      stop = true; await reader;
      return { replaces: ok, writerErrors: werrs, completeReads: reads, tornReads: torn, readerErrors: errs };
    });
  }
  await step('saveCost', async () => {
    const res = {};
    for (const size of [16 * 1024, 1024 * 1024]) {
      for (const [kind, fn] of Object.entries(replace)) {
        const name = `c-${kind}-${size}`; await fn(name, fill('A', size)); const xs = [];
        for (let i = 0; i < 40; i++) { const b = fill(i % 2 ? 'B' : 'C', size); const t0 = performance.now(); await fn(name, b); xs.push(performance.now() - t0); }
        xs.sort((a, b) => a - b); res[`${kind}_${size >> 10}KiB`] = { medianMs: +xs[20].toFixed(2), p90Ms: +xs[36].toFixed(2) };
      }
    }
    return res;
  });
  await step('append', async () => {
    const h = await dir.getFileHandle('ap', { create: true });
    let a = await h.createSyncAccessHandle(); a.write(enc.encode('head'), { at: 0 }); a.flush(); a.close();
    const m0 = (await h.getFile()).lastModified; await sleep(60);
    a = await h.createSyncAccessHandle(); a.write(enc.encode('tail'), { at: a.getSize() }); a.flush(); a.close();
    const f = await h.getFile(); return { mtimeChangedByAppend: f.lastModified !== m0, sizeAfter: f.size };
  });
  postMessage(out);
})().catch((e) => postMessage({ fatal: `${e.name}: ${e.message}`, out }));
