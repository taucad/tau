const N = 4 * 1024 * 1024;
const fill = (c) => { const b = new Uint8Array(N); b.fill(c); return b; };
const q = new URLSearchParams(self.location.search);
// E0: WebKit has only move(directory, name).
const mv = async (h, d, n) => { try { return await h.move(n); } catch (e) { if (e.name !== 'TypeError') throw e; return h.move(d, n); } };
(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('kill', { create: true });
  const kind = q.get('kind');
  if (q.get('mode') === 'check') {
    const names = []; for await (const [n] of dir.entries()) names.push(n);
    let verdict;
    try { const b = new Uint8Array(await (await (await dir.getFileHandle('target')).getFile()).arrayBuffer());
      const first = b[0]; let uniform = b.length === N; for (let i = 0; uniform && i < b.length; i += 4096) if (b[i] !== first) uniform = false; if (b[b.length - 1] !== first) uniform = false;
      verdict = b.length === 0 ? 'empty' : (uniform ? 'whole' : `torn(len=${b.length})`);
    } catch (e) { verdict = `absent:${e.name}`; }
    // E0: what each leftover sibling holds (a whole new version would let recovery finish the replace).
    const sib = {}; for (const n of names.filter((x) => x !== 'target')) { try { const b = new Uint8Array(await (await (await dir.getFileHandle(n)).getFile()).arrayBuffer()); let u = b.length === N; for (let i = 0; u && i < b.length; i += 4096) if (b[i] !== b[0]) u = false; sib[n] = b.length === 0 ? 'empty' : (u ? 'whole' : `partial(len=${b.length})`); } catch (e) { sib[n] = e.name; } }
    for (const n of names) await dir.removeEntry(n).catch(() => {});
    postMessage({ verdict, siblings: names.filter((n) => n !== 'target'), siblingContent: sib }); return;
  }
  const replace = {
    moveOver: async (bytes) => { const s = await dir.getFileHandle('target.stage', { create: true }); const a = await s.createSyncAccessHandle(); a.write(bytes, { at: 0 }); a.truncate(bytes.length); a.flush(); a.close(); await mv(s, dir, 'target'); },
    createWritable: async (bytes) => { const h = await dir.getFileHandle('target', { create: true }); const w = await h.createWritable(); await w.write(bytes); await w.close(); },
    syncInPlace: async (bytes) => { const h = await dir.getFileHandle('target', { create: true }); const a = await h.createSyncAccessHandle(); try { a.write(bytes, { at: 0 }); a.truncate(bytes.length); a.flush(); } finally { a.close(); } },
  };
  await replace.createWritable(fill(65));
  postMessage({ ready: true });
  for (let i = 0; ; i++) { await replace[kind](fill(66 + (i % 20))); }
})();
