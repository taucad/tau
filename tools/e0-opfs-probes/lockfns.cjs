// Page functions shared by locks.cjs and hidden.cjs.
const pageA = () => {
  const s = window.st = { events: [], main: [], start: Date.now() };
  const ev = (k) => s.events.push([Date.now() - s.start, k, document.visibilityState]);
  for (const k of ['visibilitychange', 'freeze', 'resume', 'pagehide', 'pageshow']) document.addEventListener(k, () => ev(k));
  window.addEventListener('blur', () => ev('blur'));
  setInterval(() => s.main.push(Date.now()), 1000);
  return new Promise((resolve) => {
    navigator.locks.request('e0-hold', () => { s.mainGranted = Date.now(); resolve(); return new Promise(() => {}); }).catch((e) => { s.mainRejected = e.name; s.mainRejectedAt = Date.now(); });
    const w = s.w = new Worker('worker-lock.js'); s.workerMsgs = [];
    w.onmessage = (e) => { s.workerMsgs.push(e.data); };
  });
};
const gaps = (xs, from, to) => { const ys = xs.filter((t) => t >= from && t <= to); let max = 0; for (let i = 1; i < ys.length; i++) max = Math.max(max, ys[i] - ys[i - 1]); return { beats: ys.length, maxGapMs: max, expectedBeats: Math.round((to - from) / 1000) }; };
const fromB = async () => {
    const r = {};
    const q = await navigator.locks.query(); r.heldNames = q.held.map((l) => `${l.name}:${l.mode}`); r.pendingNames = q.pending.map((l) => l.name);
    r.ifAvailableWhileHeld = await navigator.locks.request('e0-hold', { ifAvailable: true }, (l) => (l === null ? 'null (not granted)' : 'granted'));
    // K2: shared held; exclusive ifAvailable; queued exclusive; later shared ifAvailable.
    let rel; const held = new Promise((x) => { rel = x; });
    await new Promise((g) => navigator.locks.request('k2', { mode: 'shared' }, () => { g(); return held; }));
    r.exclusiveIfAvailableWhileSharedHeld = await navigator.locks.request('k2', { ifAvailable: true }, (l) => (l === null ? 'null' : 'granted'));
    r.pendingAfterIfAvailable = (await navigator.locks.query()).pending.filter((l) => l.name === 'k2').length;
    let exclusiveGranted = false; const ex = navigator.locks.request('k2', () => { exclusiveGranted = true; });
    await new Promise((x) => setTimeout(x, 50));
    r.laterSharedIfAvailableBehindQueuedExclusive = await navigator.locks.request('k2', { mode: 'shared', ifAvailable: true }, (l) => (l === null ? 'null (would wait)' : 'granted'));
    rel(); await ex; r.queuedExclusiveGrantedAfterRelease = exclusiveGranted;
    // steal
    r.stealMain = await navigator.locks.request('e0-hold', { steal: true }, (l) => (l ? 'granted' : 'null'));
    r.stealWorker = await navigator.locks.request('e0-hold-worker', { steal: true }, (l) => (l ? 'granted' : 'null'));
    await new Promise((x) => setTimeout(x, 1500));
    return r;
  };
const readA = () => new Promise((res) => { const s = window.st; s.w.onmessage = (e) => { if (e.data.beats) res({ ...s, w: undefined, workerBeats: e.data.beats }); else s.workerMsgs.push(e.data); }; s.w.postMessage("beats"); setTimeout(() => res({ ...s, w: undefined, workerBeats: null }), 5000); });
module.exports = { pageA, fromB, readA, gaps };
