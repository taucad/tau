// Holds an exclusive lock in a dedicated worker and posts a heartbeat each second.
const beats = [];
navigator.locks.request('e0-hold-worker', () => { postMessage({ granted: Date.now() }); return new Promise(() => {}); })
  .catch((e) => postMessage({ rejected: e.name, at: Date.now() }));
setInterval(() => { beats.push(Date.now()); }, 1000);
onmessage = (e) => { if (e.data === 'beats') postMessage({ beats }); };
