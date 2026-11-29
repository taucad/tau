// E0 additions: worker API presence, name sensitivity, cross-directory move() over an existing file.
const enc = new TextEncoder(); const out = {};
const step = async (name, fn) => { postMessage({ progress: name }); try { out[name] = await fn(); } catch (e) { out[name] = { error: `${e.name}: ${e.message}` }; } };
const cps = (s) => [...s].map((c) => c.codePointAt(0).toString(16)).join(' ');
const write = async (h, text) => { if (h.createWritable) { const w = await h.createWritable(); await w.write(enc.encode(text)); await w.close(); } else { const a = await h.createSyncAccessHandle(); a.truncate(0); a.write(enc.encode(text), { at: 0 }); a.flush(); a.close(); } };
const mvAny = async (h, d, n) => { try { return await h.move(n); } catch (e) { if (e.name !== 'TypeError') throw e; return h.move(d, n); } };
(async () => {
  out.userAgent = navigator.userAgent;
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('probe-misc-' + Math.random().toString(36).slice(2), { create: true });

  await step('F_workerApis', async () => {
    const h = await dir.getFileHandle('feat', { create: true });
    const res = { createWritableIsFunction: typeof h.createWritable === 'function', createSyncAccessHandleIsFunction: typeof h.createSyncAccessHandle === 'function', moveIsFunction: typeof h.move === 'function', locks: typeof navigator.locks?.request === 'function', storageEstimate: typeof navigator.storage?.estimate === 'function' };
    try { const w = await h.createWritable(); await w.write(enc.encode('w')); await w.close(); res.createWritableWorks = (await (await h.getFile()).text()) === 'w'; } catch (e) { res.createWritableWorks = `${e.name}: ${e.message}`; }
    try { const a = await h.createSyncAccessHandle(); a.write(enc.encode('s'), { at: 0 }); a.flush(); a.close(); res.createSyncAccessHandleWorks = (await (await h.getFile()).text()) === 's'; } catch (e) { res.createSyncAccessHandleWorks = `${e.name}: ${e.message}`; }
    try { await h.move('feat-renamed'); res.moveOneArgumentForm = 'works'; } catch (e) { res.moveOneArgumentForm = `${e.name}: ${e.message}`; }
    try { await h.move(dir, 'feat-renamed2'); res.moveDirectoryNameForm = 'works'; } catch (e) { res.moveDirectoryNameForm = `${e.name}: ${e.message}`; }
    try { res.estimate = await navigator.storage.estimate(); } catch (e) { res.estimate = `${e.name}`; }
    try { res.persisted = await navigator.storage.persisted(); } catch (e) { res.persisted = `${e.name}`; }
    return res;
  });

  const pair = async (label, a, b) => {
    const d = await dir.getDirectoryHandle('names-' + label, { create: true });
    await write(await d.getFileHandle(a, { create: true }), 'first');
    const res = { a: cps(a), b: cps(b) };
    try { await d.getFileHandle(b); res.lookupOfOtherSpelling = 'found'; } catch (e) { res.lookupOfOtherSpelling = e.name; }
    try { await write(await d.getFileHandle(b, { create: true }), 'second'); res.createOtherSpelling = 'ok'; } catch (e) { res.createOtherSpelling = `${e.name}: ${e.message}`; }
    const listed = []; for await (const [n] of d.entries()) listed.push(cps(n));
    res.entriesListed = listed;
    try { res.contentOfFirstAfter = await (await (await d.getFileHandle(a)).getFile()).text(); } catch (e) { res.contentOfFirstAfter = e.name; }
    res.distinct = listed.length === 2 && res.contentOfFirstAfter === 'first';
    return res;
  };
  await step('N_case', () => pair('case', 'Part.step', 'part.step'));
  await step('N_unicode', () => pair('nfc', 'café.txt', 'café.txt'));
  await step('N_directoryCase', async () => {
    const d = await dir.getDirectoryHandle('names-dir', { create: true });
    await d.getDirectoryHandle('Src', { create: true });
    try { await d.getDirectoryHandle('src'); return { lookupOfOtherSpelling: 'found' }; } catch (e) { return { lookupOfOtherSpelling: e.name }; }
  });

  await step('T_secondScale', async () => {
    // The Chromium timestamp probes pause 60–120 ms; an engine with whole-second stamps needs pauses over a second.
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const lm = async (h) => (await h.getFile()).lastModified;
    const h = await dir.getFileHandle('sec', { create: true }); await write(h, 'aaaa');
    const res = { resolutionMsSeen: null }; let m = await lm(h); const seq = [];
    const sync = async (txt, at = 0) => { const a = await h.createSyncAccessHandle(); a.write(enc.encode(txt), { at: at === -1 ? a.getSize() : at }); a.flush(); a.close(); };
    const ops = {
      syncSameSizeNewBytes: () => sync('bbbb'), syncSameBytes: () => sync('bbbb'), syncOpenCloseOnly: async () => { const a = await h.createSyncAccessHandle(); a.close(); },
      writableNewBytes: async () => { const w = await h.createWritable(); await w.write(enc.encode('cccc')); await w.close(); },
      writableKeepNoWrite: async () => { const w = await h.createWritable({ keepExistingData: true }); await w.close(); },
      syncAppend: () => sync('dd', -1), rename: () => mvAny(h, dir, 'sec-renamed'),
    };
    for (const [k, fn] of Object.entries(ops)) { await sleep(1100); const t0 = Date.now(); await fn(); const t1 = Date.now(); const m2 = await lm(h); res[k] = { changed: m2 !== m, lastModified: m2, opStartedAt: t0, opEndedAt: t1 }; seq.push(m2); m = m2; }
    res.allWholeSeconds = seq.every((x) => x % 1000 === 0);
    return res;
  });

  await step('P4b_moveOverExistingAcrossDirectories', async () => {
    const a = await dir.getDirectoryHandle('xa', { create: true }); const b = await dir.getDirectoryHandle('xb', { create: true });
    const dst = await b.getFileHandle('dst', { create: true }); await write(dst, 'OLD');
    const src = await a.getFileHandle('src', { create: true }); await write(src, 'NEW');
    const mSrc = (await src.getFile()).lastModified;
    const res = {};
    try { await src.move(b, 'dst'); res.overwrite = 'succeeded'; } catch (e) { res.overwrite = `${e.name}: ${e.message}`; }
    const f = await (await b.getFileHandle('dst')).getFile(); res.destinationText = await f.text(); res.destinationKeepsSourceMtime = f.lastModified === mSrc;
    try { await a.getFileHandle('src'); res.sourceStillExists = true; } catch { res.sourceStillExists = false; }
    return res;
  });
  postMessage(out);
})().catch((e) => postMessage({ fatal: `${e.name}: ${e.message}`, out }));
