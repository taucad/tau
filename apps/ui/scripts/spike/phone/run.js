// SPIKE (offline-first course review R3). Not for merge.
// The phone run: install Tau's spike worker the way the app does (Tau Home in a frame registers it), time the install,
// read the storage estimate, make a local project, then, with the device offline, open Home, the project with its
// editor, a never-visited route and Settings, and show every number on screen. `?auto=1` runs the install without a
// person and posts the report to the server (used for the desktop run with no DevTools attached).

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const auto = params.get('auto') === '1';
const storeKey = 'tau-spike-run';
const failedInstallsKey = 'tau-service-worker-failed-installs';
const moduleError = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Load failed/iu;
const failureText = /Something went wrong|did not finish loading|Checking for a newer version|You.re offline|could not be loaded/iu;

const load = () => {
  try {
    return JSON.parse(localStorage.getItem(storeKey) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
};
let run = load() ?? fresh();
function fresh() {
  return {
    version: 1,
    label: params.get('label') ?? '',
    variant: params.get('variant') ?? 'whole-c6',
    page: location.href,
    userAgent: navigator.userAgent,
    standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
    attempts: [],
    progress: undefined,
    fills: [],
    storage: undefined,
    status: undefined,
    project: undefined,
    checks: [],
    notes: [],
  };
}
const save = () => {
  try {
    localStorage.setItem(storeKey, JSON.stringify(run));
  } catch {
    // Quota or private mode: the screen still shows the numbers.
  }
  render();
};
const note = (text) => {
  run.notes.push(`${new Date().toISOString()} ${text}`);
  save();
};
const seconds = (ms) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} s`);
const mb = (bytes) => (bytes === undefined ? '—' : `${(bytes / 1e6).toFixed(1)} MB`);

function render() {
  $('env').textContent = `${location.origin} · ${run.standalone ? 'Home Screen app' : 'browser tab'} · ${navigator.onLine ? 'online' : 'offline'} · ${navigator.userAgent}`;
  $('label').value = run.label;
  $('variant').value = run.variant;
  const attempt = run.attempts.at(-1);
  const p = run.progress;
  if (attempt === undefined) {
    $('big').textContent = 'Not started';
  } else if (attempt.outcome === undefined) {
    $('big').textContent = `Installing… ${p ? `${p.stored}/${p.total}` : ''} ${seconds(Date.now() - attempt.startedAt)}`;
  } else {
    $('big').innerHTML = `${attempt.outcome === 'activated' ? '<span class="ok">Installed</span>' : `<span class="bad">${attempt.outcome}</span>`} in ${seconds(attempt.installMs ?? attempt.endedAt - attempt.startedAt)}`;
  }
  const rows = [
    ['Worker variant', run.variant],
    ['Attempts', run.attempts.map((a, i) => `#${i + 1} ${a.outcome ?? 'running'} ${seconds(a.installMs ?? (a.endedAt ?? Date.now()) - a.startedAt)} (failed-install count after: ${a.failedInstallsAfter ?? '—'})`).join('; ') || '—'],
    ['Files stored / total', p ? `${p.stored} / ${p.total} (${p.failed} failed)` : '—'],
    ['Group done at', p ? Object.entries(p.groupsDone).map(([g, ms]) => `${g} ${seconds(ms)}`).join(', ') : '—'],
    ['Fill batches (fallback)', run.fills.length ? run.fills.map((f) => `${f.stored}/${f.asked} in ${seconds(f.ms)}`).join('; ') : '—'],
    ['Storage used / quota', run.storage ? `${mb(run.storage.usage)} / ${mb(run.storage.quota)} (persisted: ${run.storage.persisted})` : '—'],
    ['Whole list stored', run.status ? `${run.status.stored} / ${run.status.total}` : '—'],
  ];
  $('progress').innerHTML = rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
  $('project-url').textContent = run.project?.url ?? 'No project yet.';
  $('checks').innerHTML = run.checks.length
    ? `<tr><th>Check</th><th>Result</th><th>Detail</th></tr>${run.checks
        .map((c) => `<tr><td>${c.name}</td><td class="${c.pass ? 'ok' : 'bad'}">${c.pass ? 'pass' : 'fail'}</td><td>${[c.detail, ...(c.moduleErrors ?? [])].filter(Boolean).join(' · ')}</td></tr>`)
        .join('')}`
    : '';
  $('json').textContent = JSON.stringify(run, undefined, 1);
}

const frames = $('frames');
const openFrame = (src) => {
  const frame = document.createElement('iframe');
  frame.src = src;
  frames.append(frame);
  return frame;
};

const setCookies = () => {
  document.cookie = `tau-spike-sw=${run.variant}; path=/; max-age=604800; SameSite=Lax`;
  document.cookie = 'tau-entry=app; path=/; max-age=604800; SameSite=Lax';
};

async function reset() {
  for (const registration of await navigator.serviceWorker.getRegistrations()) {
    await registration.unregister();
  }
  for (const name of await caches.keys()) {
    await caches.delete(name);
  }
  localStorage.removeItem(failedInstallsKey);
  frames.replaceChildren();
  const keep = { label: $('label').value, variant: $('variant').value };
  run = { ...fresh(), ...keep };
  save();
}

const postToWorker = (worker, message, timeout = 600_000) =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve({ timedOut: true }), timeout);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.postMessage(message, [channel.port2]);
  });

async function readStorage() {
  const estimate = await navigator.storage.estimate();
  run.storage = {
    usage: estimate.usage,
    quota: estimate.quota,
    caches: estimate.usageDetails?.caches,
    persisted: (await navigator.storage.persisted?.()) ?? 'unknown',
  };
}

navigator.serviceWorker.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type === 'tau-spike-progress') {
    run.progress = data;
    const attempt = run.attempts.at(-1);
    if (attempt !== undefined && data.phase === 'install') {
      attempt.workerStartedAt ??= data.startedAt;
      attempt.lastProgress = data;
    }
    save();
  }
});
navigator.serviceWorker.startMessages?.();

/** Watch the registration's workers until the install ends: `activated` or `redundant`. */
function watchInstall(attempt) {
  return new Promise((resolve) => {
    const seen = new WeakSet();
    const watch = (worker) => {
      if (worker === null || worker === undefined || seen.has(worker)) {
        return;
      }
      seen.add(worker);
      attempt.states.push({ state: worker.state, at: Date.now() - attempt.startedAt });
      attempt.registeredAt ??= Date.now() - attempt.startedAt;
      const onState = () => {
        attempt.states.push({ state: worker.state, at: Date.now() - attempt.startedAt });
        if (worker.state === 'installed' && attempt.installedAt === undefined) {
          attempt.installedAt = Date.now() - attempt.startedAt;
        }
        if (worker.state === 'activated' || worker.state === 'redundant') {
          if (worker.state === 'activated' && attempt.installedAt === undefined) {
            attempt.installedAt = Date.now() - attempt.startedAt;
          }
          clearInterval(poller);
          resolve(worker.state);
        }
        save();
      };
      worker.addEventListener('statechange', onState);
      if (worker.state === 'activated') {
        onState();
      }
    };
    const poller = setInterval(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/');
      if (registration !== undefined) {
        watch(registration.installing);
        watch(registration.waiting);
        watch(registration.active);
      } else if (attempt.registeredAt === undefined && Date.now() - attempt.startedAt > 45_000 && !attempt.directRegister) {
        // The app did not register within 45 s (no idle period in a hidden frame): register as the app would.
        attempt.directRegister = true;
        note('the frame had not registered the worker after 45 s; registered it directly');
        navigator.serviceWorker.register('/service-worker.js').catch((error) => note(`register failed: ${error}`));
      }
      render();
    }, 250);
  });
}

async function installAttempt() {
  setCookies();
  const attempt = { startedAt: Date.now(), states: [] };
  run.attempts.push(attempt);
  save();
  frames.replaceChildren();
  const frame = openFrame('/');
  frame.addEventListener('load', () => {
    attempt.homeLoadedAt ??= Date.now() - attempt.startedAt;
  });
  const outcome = await watchInstall(attempt);
  attempt.outcome = outcome;
  attempt.endedAt = Date.now();
  const lastProgress = attempt.lastProgress;
  attempt.installMs =
    outcome === 'activated' && attempt.installedAt !== undefined && attempt.registeredAt !== undefined
      ? attempt.installedAt - attempt.registeredAt
      : undefined;
  attempt.workerInstallMs = lastProgress ? lastProgress.at - lastProgress.startedAt : undefined;
  attempt.failedInstallsAfter = localStorage.getItem(failedInstallsKey);
  attempt.registrationAfter = (await navigator.serviceWorker.getRegistration('/')) !== undefined;
  attempt.cachesAfter = await caches.keys();
  save();
  return outcome;
}

async function finishInstall() {
  await readStorage();
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (registration?.active) {
    run.status = await postToWorker(registration.active, { type: 'tau-spike-status' }, 30_000);
    if (run.variant.startsWith('fallback')) {
      await runFills(registration.active);
      run.status = await postToWorker(registration.active, { type: 'tau-spike-status' }, 30_000);
      await readStorage();
    }
  }
  save();
}

async function runFills(worker) {
  const fillStart = Date.now();
  for (let batch = 0; batch < 100; batch += 1) {
    const answer = await postToWorker(worker, { type: 'tau-spike-fill', maxFiles: 400, maxMs: 120_000 });
    run.fills.push({ batch, asked: answer.asked, stored: answer.stored, failed: answer.failed, ms: answer.ms, after: answer.stored === undefined ? undefined : answer.storedTotal, total: answer.total, wholeStored: answer.stored !== undefined ? answer['stored'] : undefined, status: { stored: answer.stored, total: answer.total }, raw: { ...answer, complete: undefined, byGroup: answer.byGroup } });
    save();
    if (answer.timedOut || answer.asked === 0 || (answer.stored === 0 && answer.failed > 0)) {
      break;
    }
  }
  run.fillMs = Date.now() - fillStart;
}

async function start() {
  run.label = $('label').value;
  run.variant = $('variant').value;
  save();
  const retries = Number(params.get('retries') ?? (auto ? '0' : '0'));
  let outcome = await installAttempt();
  for (let retry = 0; outcome === 'redundant' && retry < retries; retry += 1) {
    note(`install ended redundant; next visit (retry ${retry + 1})`);
    outcome = await installAttempt();
  }
  if (outcome === 'activated') {
    await finishInstall();
  } else {
    await readStorage();
    save();
  }
}

const frameDocument = (frame) => {
  try {
    return frame.contentDocument ?? undefined;
  } catch {
    return undefined;
  }
};

async function waitFor(predicate, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = predicate();
    if (value) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

const hookErrors = (frame, sink) => {
  try {
    const win = frame.contentWindow;
    const push = (text) => {
      if (moduleError.test(String(text))) {
        sink.push(String(text).slice(0, 200));
      }
    };
    win.addEventListener('error', (event) => push(event.message ?? event.error));
    win.addEventListener('unhandledrejection', (event) => push(event.reason?.message ?? event.reason));
    const original = win.console.error.bind(win.console);
    win.console.error = (...args) => {
      push(args.map(String).join(' '));
      original(...args);
    };
  } catch {
    // A browser error page: nothing to hook.
  }
};

async function createProject() {
  setCookies();
  frames.classList.remove('hidden');
  frames.replaceChildren();
  const frame = openFrame('/projects/new');
  const input = await waitFor(() => frameDocument(frame)?.querySelector('input#project-name'), 60_000);
  if (!input) {
    note('project form did not appear');
    return;
  }
  // Wait for hydration: a value set on the server-rendered input before React attaches is lost.
  await waitFor(() => frame.contentWindow?.__reactRouterDataRouter, 60_000);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const field = frameDocument(frame).querySelector('input#project-name');
  const setter = Object.getOwnPropertyDescriptor(frame.contentWindow.HTMLInputElement.prototype, 'value').set;
  setter.call(field, `Offline spike ${new Date().toISOString().slice(11, 19)}`);
  field.dispatchEvent(new frame.contentWindow.Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const button = [...frameDocument(frame).querySelectorAll('button')].find((b) => /Create Project/u.test(b.textContent ?? ''));
  button?.click();
  setTimeout(() => {
    if (frame.contentWindow?.location.pathname === '/projects/new') {
      const form = field.closest('form');
      if (form) {
        form.requestSubmit();
      } else {
        field.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }
    }
  }, 5000);
  const workspace = await waitFor(() => {
    const path = frame.contentWindow?.location.pathname ?? '';
    return /^\/w\/[^/]+\/[^/?]+$/u.test(path) && frameDocument(frame)?.querySelector('[data-project-workspace], [data-mobile-workspace]') ? path : undefined;
  }, 90_000);
  if (workspace) {
    run.project = { url: workspace, createdAt: new Date().toISOString() };
    // Let the workspace finish its own loads online before going offline.
    await new Promise((resolve) => setTimeout(resolve, 8000));
  } else {
    note('project workspace did not open');
  }
  frames.classList.add('hidden');
  save();
}

/** Open the new project's entry file as a person would: Files (through Search, "Open files"), then main.ts. */
async function openEntry(frame) {
  const doc = () => frameDocument(frame);
  const paneSelector = '[data-testid="file-tree-item"]';
  const buttonNamed = (root, name) =>
    [...(root?.querySelectorAll('button') ?? [])].find((element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name);
  const workbenchNav = doc()?.querySelector('nav[aria-label="Workbench"]');
  if (!doc()?.querySelector(paneSelector) && workbenchNav) {
    // The phone layout: Workbench, All, then Files in the "All surfaces" sheet.
    buttonNamed(workbenchNav, 'All')?.click();
    const sheet = await waitFor(() => [...(doc()?.querySelectorAll('[role="dialog"]') ?? [])].find((dialog) => buttonNamed(dialog, 'Files')), 15_000);
    buttonNamed(sheet, 'Files')?.click();
    await waitFor(() => doc()?.querySelector(paneSelector), 15_000);
  }
  if (!doc()?.querySelector(paneSelector)) {
    doc()?.querySelector('button[aria-label="Search"]')?.click();
    const input = await waitFor(() => doc()?.querySelector('input[placeholder^="Search projects, chats, and actions"]'), 15_000);
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(frame.contentWindow.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Open files');
      input.dispatchEvent(new frame.contentWindow.Event('input', { bubbles: true }));
      const item = await waitFor(
        () => [...(doc()?.querySelectorAll('[role="option"], [cmdk-item], button, div') ?? [])].find((element) => element.textContent?.trim() === 'Open files'),
        15_000,
      );
      item?.click();
    }
  }
  const entry = await waitFor(() => doc()?.querySelector('[data-testid="file-tree-item"][data-file-tree-path="main.ts"]'), 20_000);
  entry?.click();
  const tab = await waitFor(() => [...(doc()?.querySelectorAll('[role="tab"]') ?? [])].filter((element) => element.textContent?.trim() === 'main.ts').at(-1), 20_000);
  tab?.click();
  return entry;
}

async function check(name, url, ready, extra) {
  const errors = [];
  frames.classList.remove('hidden');
  frames.replaceChildren();
  const started = Date.now();
  const frame = openFrame(url);
  frame.addEventListener('load', () => hookErrors(frame, errors));
  const ok = await waitFor(() => {
    const doc = frameDocument(frame);
    return doc && doc.location.href !== 'about:blank' && ready(doc) ? doc : undefined;
  }, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const doc = frameDocument(frame);
  const text = doc?.body?.innerText ?? '';
  const failure = failureText.exec(text)?.[0];
  const result = {
    name,
    url,
    pass: Boolean(ok) && failure === undefined && errors.length === 0,
    ms: Date.now() - started,
    detail: !doc || doc.location.href === 'about:blank' ? 'no document (browser error page)' : !ok ? 'did not become ready in 30 s' : failure ? `shows "${failure}"` : 'opened',
    moduleErrors: errors,
    ...(extra && doc ? extra(doc) : {}),
  };
  run.checks.push(result);
  save();
  return frame;
}

async function navigateInApp(name, from, to, ready) {
  const errors = [];
  frames.classList.remove('hidden');
  frames.replaceChildren();
  const frame = openFrame(from);
  frame.addEventListener('load', () => hookErrors(frame, errors));
  const router = await waitFor(() => {
    try {
      return frame.contentWindow?.__reactRouterDataRouter;
    } catch {
      return undefined;
    }
  }, 30_000);
  if (!router) {
    run.checks.push({ name, url: `${from} → ${to}`, pass: false, detail: `${from} did not open, so no in-app navigation`, moduleErrors: errors });
    save();
    return;
  }
  const started = Date.now();
  await router.navigate(to);
  const ok = await waitFor(() => (ready(frameDocument(frame)) ? true : undefined), 30_000);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const text = frameDocument(frame)?.body?.innerText ?? '';
  const failure = failureText.exec(text)?.[0];
  run.checks.push({
    name,
    url: `${from} → ${to}`,
    pass: Boolean(ok) && failure === undefined && errors.length === 0,
    ms: Date.now() - started,
    detail: !ok ? 'did not become ready in 30 s' : failure ? `shows "${failure}"` : 'opened',
    moduleErrors: errors,
  });
  save();
}

async function offlineChecks() {
  run.checks = [];
  run.offlineChecksAt = new Date().toISOString();
  run.onLineDuringChecks = navigator.onLine;
  if (navigator.onLine) {
    note('navigator.onLine was true during the offline checks: the results may come from the network');
  }
  const main = (doc) => doc?.querySelector('main');
  await check('Home', '/', main);
  if (run.project?.url) {
    const frame = await check('Local project with the editor', run.project.url, (doc) => doc.querySelector('[data-project-workspace], [data-mobile-workspace]'));
    // A new project opens no file: open its entry from Files, then look for the editor.
    const last = run.checks.at(-1);
    const entry = await openEntry(frame);
    const editor = await waitFor(() => frameDocument(frame)?.querySelector('.cm-editor .cm-content[contenteditable="true"]'), 30_000);
    last.entryOpened = Boolean(entry);
    last.editor = Boolean(editor);
    last.pass = last.pass && last.editor;
    if (!last.editor) {
      last.detail = `${last.detail}; editor did not open`;
    }
    save();
  } else {
    run.checks.push({ name: 'Local project with the editor', pass: false, detail: 'no project was made in step 2' });
  }
  await check('Never-visited route, document open (/projects)', '/projects', main);
  await check('Settings, document open (/settings)', '/settings', main);
  await navigateInApp('Never-visited route, in-app from Home (/projects)', '/', '/projects', (doc) => doc?.location.pathname === '/projects' && main(doc));
  await navigateInApp('Settings, in-app from Home (/settings)', '/', '/settings', (doc) => doc?.location.pathname.startsWith('/settings') && main(doc));
  frames.classList.add('hidden');
  await readStorage();
  save();
}

async function report() {
  const response = await fetch('/__spike/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(run),
  });
  const answer = await response.json();
  $('saved').textContent = `Saved on the server: ${answer.saved}`;
  return answer;
}

$('reset').addEventListener('click', () => void reset());
$('start').addEventListener('click', () => void start());
$('project').addEventListener('click', () => void createProject());
$('offline').addEventListener('click', () => void offlineChecks());
$('save').addEventListener('click', () => void report().catch((error) => ($('saved').textContent = `Not saved: ${error}`)));
$('copy').addEventListener('click', () => {
  void navigator.clipboard.writeText(JSON.stringify(run, undefined, 1)).then(
    () => ($('saved').textContent = 'Copied.'),
    () => ($('saved').textContent = 'Copy refused: select the text below instead.'),
  );
});
$('label').addEventListener('change', () => {
  run.label = $('label').value;
  save();
});
$('variant').addEventListener('change', () => {
  run.variant = $('variant').value;
  save();
});
setInterval(render, 1000);
render();

if (auto) {
  (async () => {
    await reset();
    run.label = params.get('label') ?? 'auto';
    run.variant = params.get('variant') ?? 'whole-c6';
    $('variant').value = run.variant;
    save();
    await start();
    await report();
    document.title = 'DONE';
  })().catch(async (error) => {
    note(`auto run failed: ${error}`);
    await report().catch(() => undefined);
    document.title = 'DONE';
  });
}
