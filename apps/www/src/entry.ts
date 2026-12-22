/**
 * Runs in the document head before marketing can paint. Keep self-contained:
 * the template serializes this function into a CSP-nonced inline script.
 */
export const bootEntry = async (): Promise<void> => {
  const root = document.documentElement;
  const preference = () => {
    try {
      return document.cookie
        .split(';')
        .find((part) => part.trim().startsWith('tau-entry='))
        ?.trim()
        .slice(10);
    } catch {
      return undefined;
    }
  };
  const writeApp = () => {
    try {
      // oxlint-disable-next-line unicorn/no-document-cookie -- Synchronous head routing must read back persistence before first paint; this script has no imports.
      document.cookie = `tau-entry=app; Path=/; Max-Age=2592000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
      return preference() === 'app';
    } catch {
      return false;
    }
  };
  const initialPreference = preference();
  const api =
    location.hostname === 'taucad.dev'
      ? 'https://api.taucad.dev'
      : location.hostname === 'tau.new'
        ? 'https://api.tau.new'
        : undefined;
  // A real link remains usable without JavaScript or cookie persistence.
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[data-open-app]') : null;
    if (
      !api ||
      (initialPreference === 'app' &&
        location.pathname === '/' &&
        !new URLSearchParams(location.search).has('website')) ||
      !link ||
      !(event instanceof MouseEvent) ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (writeApp()) {
      event.preventDefault();
      location.assign('/');
    }
  });
  // The hero composer's hand-off (`heroIdeaStorageKey` and `heroIdeaTextLimit` in environment.ts; the entry test
  // holds the literals equal). The form itself navigates to the app, so this works before hydration and the idea
  // never enters an address; a blank or over-long idea clears the key and the app opens with an empty composer.
  const heroField = (target: unknown) => {
    const form = target instanceof Element ? target.closest('form[data-hero-composer]') : null;
    return form?.querySelector('textarea') ?? undefined;
  };
  document.addEventListener('submit', (event) => {
    const field = heroField(event.target);
    if (!field) {
      return;
    }
    try {
      const idea = field.value.trim();
      if (idea === '' || idea.length > 4000) {
        sessionStorage.removeItem('tau-hero-idea');
      } else {
        sessionStorage.setItem('tau-hero-idea', idea);
      }
    } catch {
      // Blocked storage: the app still opens, with an empty composer.
    }
  });
  // Return sends, as it does in the app's composer; Shift+Return, an open composition and a touch keyboard break lines.
  document.addEventListener('keydown', (event) => {
    const field = heroField(event.target);
    if (
      !field ||
      event.target !== field ||
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing ||
      matchMedia('(pointer: coarse)').matches
    ) {
      return;
    }
    event.preventDefault();
    const form = field.closest('form');
    form?.requestSubmit(form.querySelector('button[type=submit]'));
  });
  if (
    !api ||
    location.pathname !== '/' ||
    preference() !== undefined ||
    new URLSearchParams(location.search).has('website')
  ) {
    return;
  }
  root.classList.add('entry-pending');
  const controller = new AbortController();
  const reveal = () => {
    root.classList.remove('entry-pending');
    controller.abort();
  };
  // Milliseconds. A slow auth service must never trap visitors behind a cover.
  const sessionTimeout = setTimeout(reveal, 1500);
  let isContinuing = false;
  try {
    const response = await fetch(`${api}/v1/auth/get-session`, {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      return;
    }

    const session: unknown = await response.json();
    if (
      !controller.signal.aborted &&
      session !== null &&
      typeof session === 'object' &&
      'session' in session &&
      session.session &&
      'user' in session &&
      session.user &&
      preference() === undefined &&
      writeApp()
    ) {
      isContinuing = true;
      clearTimeout(sessionTimeout);
      // A stale edge sees the existing marker and cannot reload again.
      location.replace(location.href);
    }
  } catch {
    // Null, unavailable and blocked sessions leave the public site usable.
  } finally {
    if (!isContinuing) {
      clearTimeout(sessionTimeout);
      reveal();
    }
  }
};
