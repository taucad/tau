const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lm = async (h) => (await h.getFile()).lastModified;
const enc = new TextEncoder();
const out = {};
const step = async (name, fn) => { postMessage({ progress: name }); try { out[name] = await fn(); } catch (e) { out[name] = { error: `${e.name}: ${e.message}` }; } };
// E0: WebKit has only move(directory, name); fall back to it and say so.
const mv = async (h, d, n) => { if (typeof h.move !== 'function') return h.move(n); try { return await h.move(n); } catch (e) { if (e.name !== 'TypeError') throw e; const r = await h.move(d, n); out.moveOneArgumentFormUnsupported = true; return r; } };
(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('probe-' + Math.random().toString(36).slice(2), { create: true });
  out.userAgent = navigator.userAgent;

  await step('P1_createWritable', async () => {
    const h = await dir.getFileHandle('p1', { create: true });
    const created = await lm(h); const tCreated = Date.now();
    await sleep(60);
    const w = await h.createWritable();
    const t0 = Date.now(); await w.write(enc.encode('x'.repeat(4096))); const t1 = Date.now();
    const duringOpen = await lm(h);
    await sleep(80);
    const t2 = Date.now(); await w.close(); const t3 = Date.now();
    const m = await lm(h);
    await sleep(60); const mLater = await lm(h);
    return { tCreated, created, t0_beforeWrite: t0, t1_afterWrite: t1, lastModifiedWhileOpen: duringOpen, t2_beforeClose: t2, t3_afterClose: t3, lastModifiedAfterClose: m, stableLater: mLater === m,
      verdict: m >= t2 - 2 ? 'close time' : (m >= t0 - 2 && m <= t1 + 2 ? 'swap write time' : 'other') };
  });

  await step('P2_syncHandle', async () => {
    const h = await dir.getFileHandle('p2', { create: true });
    const created = await lm(h);
    await sleep(60);
    const a = await h.createSyncAccessHandle();
    const t0 = Date.now(); a.write(enc.encode('y'.repeat(4096)), { at: 0 }); const t1 = Date.now();
    let whileOpen; try { whileOpen = await lm(h); } catch (e) { whileOpen = `${e.name}`; }
    await sleep(60);
    const tf0 = Date.now(); a.flush(); const tf1 = Date.now();
    let afterFlush; try { afterFlush = await lm(h); } catch (e) { afterFlush = `${e.name}`; }
    await sleep(60);
    const tc = Date.now(); a.close();
    const afterClose = await lm(h);
    return { created, t0_beforeWrite: t0, t1_afterWrite: t1, lastModifiedWhileOpen: whileOpen, flushAt: [tf0, tf1], lastModifiedAfterFlush: afterFlush, closeAt: tc, lastModifiedAfterClose: afterClose,
      verdict: Math.abs(afterClose - t0) <= 3 ? 'write time' : (Math.abs(afterClose - tf0) <= 3 ? 'flush time' : (Math.abs(afterClose - tc) <= 3 ? 'close time' : 'other')) };
  });

  await step('P6_zeroByteAndTruncate', async () => {
    const h = await dir.getFileHandle('p6', { create: true });
    let a = await h.createSyncAccessHandle(); a.write(enc.encode('abcd'), { at: 0 }); a.flush(); a.close();
    const m0 = await lm(h); await sleep(60);
    a = await h.createSyncAccessHandle(); a.write(new Uint8Array(0), { at: 0 }); a.flush(); a.close();
    const mZero = await lm(h); await sleep(60);
    a = await h.createSyncAccessHandle(); a.truncate(4); a.flush(); a.close();
    const mTrunc = await lm(h); await sleep(60);
    a = await h.createSyncAccessHandle(); a.flush(); a.close();
    const mOpenClose = await lm(h); await sleep(60);
    a = await h.createSyncAccessHandle(); a.write(enc.encode('abcd'), { at: 0 }); a.flush(); a.close();
    const mSameBytes = await lm(h); await sleep(60);
    const w = await h.createWritable({ keepExistingData: true }); await w.close();
    const mWritableNoWrite = await lm(h);
    return { m0, zeroByteWriteChanged: mZero !== m0, truncateSameSizeChanged: mTrunc !== mZero, openCloseOnlyChanged: mOpenClose !== mTrunc, sameBytesRewriteChanged: mSameBytes !== mOpenClose, createWritableKeepNoWriteChanged: mWritableNoWrite !== mSameBytes };
  });

  await step('P3_move', async () => {
    const h = await dir.getFileHandle('p3', { create: true });
    const w = await h.createWritable(); await w.write(enc.encode('move-me')); await w.close();
    const m0 = await lm(h); await sleep(120);
    const t = Date.now(); await mv(h, dir, 'p3-renamed'); const mRename = await lm(h);
    const sub = await dir.getDirectoryHandle('sub', { create: true }); await sleep(120);
    const t2 = Date.now(); await h.move(sub, 'p3-moved'); const mMove = await lm(h);
    const again = await sub.getFileHandle('p3-moved'); const mViaNewHandle = await lm(again);
    return { m0, renameAt: t, lastModifiedAfterRename: mRename, moveAt: t2, lastModifiedAfterMoveToDir: mMove, viaNewHandle: mViaNewHandle, mtimeKeptOnRename: mRename === m0, mtimeKeptOnMove: mMove === m0 };
  });

  await step('P4_moveOverExisting', async () => {
    const dst = await dir.getFileHandle('p4-dst', { create: true });
    let w = await dst.createWritable(); await w.write(enc.encode('OLD-DESTINATION-CONTENT')); await w.close();
    const mDst = await lm(dst); await sleep(120);
    const src = await dir.getFileHandle('p4-src', { create: true });
    w = await src.createWritable(); await w.write(enc.encode('NEW')); await w.close();
    const mSrc = await lm(src); await sleep(120);
    const res = {};
    try { await mv(src, dir, 'p4-dst'); res.overwrite = 'succeeded'; } catch (e) { res.overwrite = `${e.name}: ${e.message}`; }
    const after = await dir.getFileHandle('p4-dst'); const f = await after.getFile();
    res.destinationText = await f.text(); res.destinationLastModified = f.lastModified; res.mSrc = mSrc; res.mDstBefore = mDst;
    res.destinationKeepsSourceMtime = f.lastModified === mSrc;
    try { await dir.getFileHandle('p4-src'); res.sourceStillExists = true; } catch (e) { res.sourceStillExists = false; }
    // destination locked by an open writable
    const d2 = await dir.getFileHandle('p4-dst2', { create: true });
    const s2 = await dir.getFileHandle('p4-src2', { create: true });
    const ww = await d2.createWritable();
    try { await mv(s2, dir, 'p4-dst2'); res.overwriteWhileDestWritableOpen = 'succeeded'; } catch (e) { res.overwriteWhileDestWritableOpen = `${e.name}`; }
    await ww.close().catch((e) => { res.writableCloseAfter = `${e.name}`; });
    const d3 = await dir.getFileHandle('p4-dst3', { create: true });
    const s3 = await dir.getFileHandle('p4-src3', { create: true });
    const sa = await d3.createSyncAccessHandle();
    try { await mv(s3, dir, 'p4-dst3'); res.overwriteWhileDestSyncHandleOpen = 'succeeded'; } catch (e) { res.overwriteWhileDestSyncHandleOpen = `${e.name}`; }
    sa.close();
    return res;
  });

  await step('P7_directoryMove', async () => {
    const d = await dir.getDirectoryHandle('p7', { create: true });
    await (await (await d.getFileHandle('inner', { create: true })).createWritable()).close();
    try { await mv(d, dir, 'p7-renamed'); const e = await dir.getDirectoryHandle('p7-renamed'); await e.getFileHandle('inner'); return 'supported'; } catch (e) { return `${e.name}: ${e.message}`; }
  });

  await step('P5_tick', async () => {
    // sequential small writes through sync handles, then createWritable
    const res = {};
    for (const mode of ['sync', 'writable']) {
      const stamps = []; const n = 1500; const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        const h = await dir.getFileHandle(`t-${mode}-${i}`, { create: true });
        if (mode === 'sync') { const a = await h.createSyncAccessHandle(); a.write(enc.encode('p' + i), { at: 0 }); a.close(); }
        else { const w = await h.createWritable(); await w.write(enc.encode('p' + i)); await w.close(); }
        stamps.push(await lm(h));
      }
      const elapsed = performance.now() - t0;
      const distinct = [...new Set(stamps)].sort((a, b) => a - b);
      let minDelta = Infinity; for (let i = 1; i < distinct.length; i++) minDelta = Math.min(minDelta, distinct[i] - distinct[i - 1]);
      const counts = new Map(); for (const s of stamps) counts.set(s, (counts.get(s) || 0) + 1);
      const maxShare = Math.max(...counts.values());
      const nonInteger = stamps.filter((s) => !Number.isInteger(s)).length;
      let nonMonotone = 0; for (let i = 1; i < stamps.length; i++) if (stamps[i] < stamps[i - 1]) nonMonotone++;
      res[mode] = { files: n, elapsedMs: Math.round(elapsed), perFileMs: +(elapsed / n).toFixed(3), distinctStamps: distinct.length, minPositiveDeltaMs: minDelta, maxFilesSharingOneStamp: maxShare, nonIntegerStamps: nonInteger, nonMonotoneSteps: nonMonotone, spanMs: distinct[distinct.length - 1] - distinct[0] };
    }
    return res;
  });

  await step('P5b_parallelBatch', async () => {
    // 8-way parallel createWritable of equal-size files, like a batch; how many share (size, stamp)?
    const n = 256; const handles = [];
    for (let i = 0; i < n; i++) handles.push(await dir.getFileHandle(`b-${i}`, { create: true }));
    const payload = enc.encode('version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 12345678\n');
    let next = 0; const t0 = performance.now();
    await Promise.all(Array.from({ length: 8 }, async () => { for (;;) { const i = next++; if (i >= n) return; const w = await handles[i].createWritable(); await w.write(payload); await w.close(); } }));
    const elapsed = performance.now() - t0;
    const stamps = []; for (const h of handles) stamps.push(await lm(h));
    const counts = new Map(); for (const s of stamps) counts.set(s, (counts.get(s) || 0) + 1);
    const shared = [...counts.values()].filter((c) => c > 1).reduce((a, c) => a + c, 0);
    return { files: n, elapsedMs: Math.round(elapsed), distinctStamps: counts.size, filesSharingAStampWithAnother: shared, maxFilesSharingOneStamp: Math.max(...counts.values()) };
  });

  await step('P8_statCost', async () => {
    const hs = []; for (let i = 0; i < 256; i++) hs.push(await dir.getFileHandle(`b-${i}`));
    const t0 = performance.now(); for (const h of hs) await h.getFile(); const seq = performance.now() - t0;
    const t1 = performance.now(); await Promise.all(hs.map((h) => h.getFile())); const par = performance.now() - t1;
    return { getFileSequentialMsPerEntry: +(seq / 256).toFixed(3), getFileParallel256Ms: +par.toFixed(1) };
  });

  await step('P9_atomicReplaceUnderReader', async () => {
    // one loop replaces dst by move-over; another reads dst; count absent or wrong-length reads
    const dst = await dir.getFileHandle('p9', { create: true });
    let w = await dst.createWritable(); await w.write(enc.encode('A'.repeat(65536))); await w.close();
    let stop = false; let reads = 0; let absent = 0; let torn = 0; let other = 0;
    const reader = (async () => { while (!stop) { try { const h = await dir.getFileHandle('p9'); const t = await (await h.getFile()).arrayBuffer(); reads++; const b = new Uint8Array(t); if (b.length !== 65536 || b[0] !== b[b.length - 1]) torn++; } catch (e) { if (e.name === 'NotFoundError') absent++; else other++; } } })();
    let moves = 0; let moveErrors = {};
    for (let i = 0; i < 300; i++) {
      const s = await dir.getFileHandle('p9-stage', { create: true });
      w = await s.createWritable(); await w.write(enc.encode((i % 2 ? 'B' : 'C').repeat(65536))); await w.close();
      try { await mv(s, dir, 'p9'); moves++; } catch (e) { moveErrors[e.name] = (moveErrors[e.name] || 0) + 1; }
    }
    stop = true; await reader;
    return { moves, moveErrors, reads, absentReads: absent, tornReads: torn, otherReadErrors: other };
  });

  await step('P10_idb', async () => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open('probe-' + Math.random(), 1); r.onupgradeneeded = () => { const s = r.result.createObjectStore('rows', { keyPath: ['root', 'path'] }); s.createIndex('version', 'version'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    const tx = (rows, durability) => new Promise((res, rej) => { const t = db.transaction('rows', 'readwrite', durability ? { durability } : undefined); const s = t.objectStore('rows'); for (const r of rows) s.put(r); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
    const row = (i, v) => ({ root: 'r', path: `src/dir${i % 50}/file-${i}.ts`, size: 1234 + i, mtime: 1700000000000 + i, blob: 'a'.repeat(40), sha: 'b'.repeat(64), dirty: false, version: v });
    const time = async (fn, n) => { const xs = []; for (let i = 0; i < n; i++) { const t0 = performance.now(); await fn(i); xs.push(performance.now() - t0); } xs.sort((a, b) => a - b); return { medianMs: +xs[Math.floor(n / 2)].toFixed(2), p90Ms: +xs[Math.floor(n * 0.9)].toFixed(2), maxMs: +xs[n - 1].toFixed(2) }; };
    const res = {};
    res.put1_relaxed = await time((i) => tx([row(i, i)]), 60);
    res.put1_strict = await time((i) => tx([row(i, i)], 'strict'), 30);
    res.markRecordNaming256Paths = await time((i) => new Promise((r2, rej) => { const t = db.transaction('rows', 'readwrite'); t.objectStore('rows').put({ root: 'r', path: `\u0000mark-${i}`, paths: Array.from({ length: 256 }, (_, k) => `src/dir${k % 50}/file-${k}.ts`), version: 9000 + i }); t.oncomplete = () => r2(); t.onerror = () => rej(t.error); }), 40);
    res.put256_relaxed = await time((i) => tx(Array.from({ length: 256 }, (_, k) => row(k, 1000 + i))), 15);
    res.put256_strict = await time((i) => tx(Array.from({ length: 256 }, (_, k) => row(k, 2000 + i)), 'strict'), 8);
    await tx(Array.from({ length: 2000 }, (_, k) => row(k, 5000 + k)));
    res.getAll2000 = await time(() => new Promise((r2, rej) => { const q = db.transaction('rows').objectStore('rows').getAll(); q.onsuccess = () => r2(q.result.length); q.onerror = () => rej(q.error); }), 10);
    res.rangeNewer20 = await time(() => new Promise((r2, rej) => { const q = db.transaction('rows').objectStore('rows').index('version').getAll(IDBKeyRange.lowerBound(6980, true)); q.onsuccess = () => r2(q.result.length); q.onerror = () => rej(q.error); }), 20);
    return res;
  });

  await step('P11_locksQuery', async () => {
    let release; const held = new Promise((r) => { release = r; });
    const name = 'tau-fs-staging-owner:probe-' + Math.random().toString(36).slice(2);
    const got = new Promise((r) => navigator.locks.request(name, () => { r(); return held; }));
    await got;
    const xs = []; let seen = false;
    for (let i = 0; i < 50; i++) { const t0 = performance.now(); const q = await navigator.locks.query(); xs.push(performance.now() - t0); seen = q.held.some((l) => l.name === name); }
    release(); xs.sort((a, b) => a - b);
    return { seenOwnLock: seen, queryMedianMs: +xs[25].toFixed(3), queryMaxMs: +xs[49].toFixed(3) };
  });

  postMessage(out);
})().catch((e) => postMessage({ fatal: `${e.name}: ${e.message}`, out }));
