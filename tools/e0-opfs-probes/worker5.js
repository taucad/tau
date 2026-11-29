// E0: does a replace that has completed (its promise resolved) survive a browser kill that lands later, while
// other writes are in flight? mode=write: replace done-cw (createWritable) and done-mv (staged + move) with 4 MiB of
// 'C', post ready, then rewrite busy in a loop. mode=check: report each file.
const N = 4 * 1024 * 1024;
const fill = (c) => { const b = new Uint8Array(N); b.fill(c); return b; };
const q = new URLSearchParams(self.location.search);
const mv = async (h, d, n) => { try { return await h.move(n); } catch (e) { if (e.name !== 'TypeError') throw e; return h.move(d, n); } };
(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('kill2', { create: true });
  const cw = async (name, bytes) => { const h = await dir.getFileHandle(name, { create: true }); const w = await h.createWritable(); await w.write(bytes); await w.close(); };
  const staged = async (name, bytes) => { const s = await dir.getFileHandle(name + '.stage', { create: true }); const a = await s.createSyncAccessHandle(); a.write(bytes, { at: 0 }); a.truncate(bytes.length); a.flush(); a.close(); await mv(s, dir, name); };
  if (q.get('mode') === 'check') {
    const res = {};
    for (const n of ['done-cw', 'done-mv']) {
      try { const b = new Uint8Array(await (await (await dir.getFileHandle(n)).getFile()).arrayBuffer()); let ok = b.length === N; for (let i = 0; ok && i < N; i += 4096) if (b[i] !== 67) ok = false; if (b[N - 1] !== 67) ok = false; res[n] = b.length === 0 ? 'empty' : ok ? 'whole' : `other(len=${b.length},first=${b[0]})`; }
      catch (e) { res[n] = `absent:${e.name}`; }
    }
    const names = []; for await (const [n] of dir.entries()) names.push(n);
    for (const n of names) await dir.removeEntry(n).catch(() => {});
    postMessage(res); return;
  }
  await cw('done-cw', fill(65)); await staged('done-mv', fill(65)); // earlier versions
  await cw('done-cw', fill(67)); await staged('done-mv', fill(67)); // the completed replaces under test
  postMessage({ ready: true });
  for (let i = 0; ; i++) await cw('busy', fill(70 + (i % 10)));
})();
