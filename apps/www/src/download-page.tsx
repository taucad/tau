import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@taucad/ui/components/badge';
import { Button } from '@taucad/ui/components/button';
import { ClientOnly } from '@taucad/ui/components/client-only';
import { CopyButton } from '@taucad/ui/components/copy-button';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PlatformLogo } from '@taucad/ui-kit/icons/platform-logos';
import { SiteLink } from '#www/site-link.js';
import { appHref } from '#www/environment.js';
import { archiveDownloads, channels, copy, downloadView } from '#www/downloads.js';
import type {
  DownloadInput,
  DownloadLink,
  DownloadView,
  MainAction,
  Note,
  PlatformId,
  PlatformView,
  QualifiedDesktopDownload,
  Variant,
} from '#www/downloads.js';
import { detectVisitor, openLinkedSection } from '#www/download-catalog.client.js';
import { probeFile, readAptSources, readInstallerCatalog } from '#www/installer-catalog.js';
import type { DownloadChannelState } from '#www/installer-catalog.js';
import { sourceUrl } from '#www/content.js';
import { out, down } from '#www/page-components.js';

function BetaBadge(): React.JSX.Element {
  return <Badge variant='secondary'>{copy.labels.beta}</Badge>;
}

function LinkLabel({ link }: { readonly link: DownloadLink }): React.JSX.Element {
  return (
    <>
      {link.icon ? <PlatformLogo platform={link.icon} /> : null}
      <span>{link.label}</span>
    </>
  );
}

/**
 * A block of commands with the shared copy control, as the home page's agent prompt field does for one line. Before
 * hydration the commands are selectable text and the control's slot holds its width.
 */
function CommandField({ text, label }: { readonly text: string; readonly label: string }): React.JSX.Element {
  return (
    <div className='command-field'>
      <pre tabIndex={0} aria-label={label}>
        <code>{text}</code>
      </pre>
      <ClientOnly fallback={<span className='command-field-slot' aria-hidden='true' />}>
        <TooltipProvider>
          <CopyButton
            getText={() => text}
            size='icon-dense'
            tooltip={copy.linux.copyCommands}
            aria-label={copy.linux.copyCommands}
            data-event='download'
            data-placement='download'
          />
        </TooltipProvider>
      </ClientOnly>
    </div>
  );
}

/** The analytics and test hooks a download link carries. */
const linkData = (link: DownloadLink): Record<string, string> => ({
  'data-event': 'download',
  'data-placement': 'download',
  ...(link.platform ? { 'data-download-platform': link.platform } : {}),
  ...(link.beta ? { 'data-download-beta': link.beta } : {}),
});

function VariantLine({ variant }: { readonly variant: Variant }): React.JSX.Element {
  return (
    <p className='fine download-variant' data-beta-route={variant.link.beta}>
      {variant.prompt}{' '}
      <a className='text-link' href={variant.link.href} {...linkData(variant.link)} rel='noreferrer'>
        {variant.link.label}
      </a>{' '}
      {variant.link.isBeta ? <BetaBadge /> : null}
    </p>
  );
}

function HeroAction({
  action,
  onRetry,
  isRetrying,
}: {
  readonly action: MainAction;
  readonly onRetry: () => void;
  readonly isRetrying: boolean;
}): React.JSX.Element | undefined {
  if (action.kind === 'none') {
    return undefined;
  }
  if (action.kind === 'commands') {
    return (
      <div className='command'>
        <p className='command-title'>
          {action.commands.title} {action.commands.isBeta ? <BetaBadge /> : null}
        </p>
        <CommandField text={action.commands.text} label={action.commands.title} />
      </div>
    );
  }
  if (action.kind === 'unavailable') {
    return (
      <>
        <p className='download-problem' role='alert'>
          {action.message}
        </p>
        <div className='actions'>
          <Button variant='outline' size='lg' onClick={onRetry} disabled={isRetrying} aria-busy={isRetrying}>
            {copy.failure.retry}
          </Button>
          <a className='text-link' href={`${sourceUrl}/releases`} rel='noreferrer'>
            {copy.failure.releases} {out}
          </a>
        </div>
      </>
    );
  }
  return (
    <div className='download-title'>
      <Button asChild size='lg'>
        <a
          href={action.link.href}
          rel='noreferrer'
          data-host-download='direct'
          data-event='download'
          data-placement='download'
        >
          <LinkLabel link={action.link} />
          {action.kind === 'jump' ? <> {down}</> : null}
        </a>
      </Button>
      {action.link.isBeta ? <BetaBadge /> : null}
    </div>
  );
}

function Steps({ steps }: { readonly steps: readonly string[] }): React.JSX.Element | undefined {
  return steps.length === 0 ? undefined : (
    <ol className='install-steps'>
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

function Notes({ notes }: { readonly notes: readonly Note[] }): React.JSX.Element | undefined {
  return notes.length === 0 ? undefined : (
    <dl className='install-notes'>
      {notes.map((note) => (
        <div key={note.label}>
          <dt>{note.label}</dt>
          <dd>{note.body}</dd>
        </div>
      ))}
    </dl>
  );
}

function BrowserLink({ label }: { readonly label: string }): React.JSX.Element {
  return (
    <SiteLink
      className='text-link'
      href={appHref('/')}
      isAppLink
      data-open-app=''
      data-event='cta'
      data-placement='download-web'
    >
      {label} {out}
    </SiteLink>
  );
}

/** A platform's entry in the list: its action as a link, its facts line, its quiet variants. */
function PlatformEntry({ platform }: { readonly platform: PlatformView }): React.JSX.Element {
  const { action } = platform;
  // The list never repeats the commands block: on Linux it links to the Linux section, as it does for other visitors.
  const link: DownloadLink | undefined =
    action.kind === 'commands'
      ? {
          label: copy.linux.aptLink,
          href: '#linux',
          icon: 'linux',
          isBeta: platform.isBeta,
        }
      : action.kind === 'unavailable' || action.kind === 'none'
        ? undefined
        : action.link;
  return (
    <li data-platform-entry={platform.id}>
      {link ? (
        <div className='download-title'>
          <a className='text-link' href={link.href} {...linkData(link)} rel='noreferrer'>
            <LinkLabel link={link} />
          </a>
          {link.isBeta ? <BetaBadge /> : null}
        </div>
      ) : action.kind === 'unavailable' ? (
        <p className='download-problem'>{action.message}</p>
      ) : null}
      {platform.meta ? <p className='fine'>{platform.meta}</p> : null}
      {platform.variants.map((variant) => (
        <VariantLine key={variant.link.href} variant={variant} />
      ))}
      {link && platform.help ? <p className='fine download-help'>{platform.help}</p> : null}
    </li>
  );
}

/** A platform's reference section: install again in full, then update, uninstall and how to check the file. */
function PlatformReference({ platform }: { readonly platform: PlatformView }): React.JSX.Element {
  const { reference, install } = platform;
  const hasVerify = reference.verify.length > 0 || reference.digests.length > 0 || reference.fingerprint !== undefined;
  const download = platform.action.kind === 'download' ? platform.action.link : undefined;
  return (
    // `open` is left to the browser and to `openLinkedSection`: every section starts closed. The fragment target is
    // inside the disclosure, so a browser opens it for `#linux` on its own, without JavaScript.
    <details data-platform-reference={platform.id}>
      <summary>
        {platform.name} {platform.isBeta ? <BetaBadge /> : null}
      </summary>
      <div className='installer-guide-body' id={platform.id}>
        <section>
          <h3>{copy.labels.install}</h3>
          {platform.aptCommands ? (
            <>
              <p className='fine'>{platform.meta}</p>
              <CommandField text={platform.aptCommands} label={copy.linux.aptTitle} />
            </>
          ) : null}
          <Steps steps={install.steps} />
          {install.notes
            .filter((note) => note.label !== copy.labels.update)
            .map((note) => (
              <p key={note.label}>
                <b>{note.label}.</b> {note.body}
              </p>
            ))}
          {reference.installCommands && download ? (
            <>
              <a className='text-link' href={download.href} {...linkData(download)} rel='noreferrer'>
                {copy.linux.appImage}
              </a>
              <CommandField text={reference.installCommands} label={copy.linux.appImageTitle} />
            </>
          ) : null}
          {reference.extraInstall.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
        {reference.alternative ? (
          <section>
            <h3>{reference.alternative.title}</h3>
            <p>{reference.alternative.body}</p>
            <a
              className='text-link'
              href={reference.alternative.link.href}
              rel='noreferrer'
              data-event='download'
              data-placement='download'
            >
              {reference.alternative.link.label}
            </a>
            <CommandField text={reference.alternative.commands} label={reference.alternative.title} />
            <p>{reference.alternative.update}</p>
          </section>
        ) : null}
        {reference.update.length > 0 ? (
          <section>
            <h3>{copy.labels.update}</h3>
            {reference.update.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {reference.updateCommand ? (
              <CommandField text={reference.updateCommand} label={copy.labels.update} />
            ) : null}
          </section>
        ) : null}
        {reference.uninstall.length > 0 ? (
          <section>
            <h3>{copy.labels.uninstall}</h3>
            {reference.uninstall.slice(0, 1).map((line) => (
              <p key={line}>{line}</p>
            ))}
            {reference.uninstallCommands ? (
              <CommandField text={reference.uninstallCommands} label={copy.labels.uninstall} />
            ) : null}
            {reference.uninstall.slice(1).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </section>
        ) : null}
        {hasVerify ? (
          <section>
            <h3>{copy.labels.verify}</h3>
            {reference.verify.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {reference.fingerprint ? (
              <p>
                {reference.fingerprint.label}: <span className='digest'>{reference.fingerprint.value}</span>
              </p>
            ) : null}
            {reference.digests.map((digest) => (
              <div key={digest.file} className='installer-guide-digest'>
                <p>
                  SHA-256 of {digest.file}: <span className='digest'>{digest.sha256}</span>
                </p>
                <CommandField text={digest.command} label={`SHA-256 of ${digest.file}`} />
              </div>
            ))}
          </section>
        ) : null}
      </div>
    </details>
  );
}

/** The page for one view: the same markup on the server (the unknown visitor) and after the client applies its own. */
export function DownloadPage({
  view,
  onRetry = () => undefined,
  isRetrying = false,
  state = 'pending',
}: {
  readonly view: DownloadView;
  readonly onRetry?: () => void;
  readonly isRetrying?: boolean;
  /** `settled` once the browser has applied the visitor's own view: a hook for tests and live evidence. */
  readonly state?: 'pending' | 'settled';
}): React.JSX.Element {
  return (
    <section className='band' data-download-host={view.host ?? 'unknown'} data-download-state={state}>
      <header className='cell page-intro'>
        <div>
          <p className='kicker'>{copy.hero.kicker}</p>
          <h1>{copy.hero.title}</h1>
          <p className='lead'>{copy.hero.lead}</p>
        </div>
        <div className='download-hero'>
          <HeroAction action={view.hero.action} onRetry={onRetry} isRetrying={isRetrying} />
          {view.hero.meta ? <p className='fine'>{view.hero.meta}</p> : null}
          {view.hero.action.kind === 'unavailable'
            ? null
            : view.hero.variants.map((variant) => <VariantLine key={variant.link.href} variant={variant} />)}
        </div>
      </header>
      <div className='download-grid'>
        <article className='cell'>
          <p className='kicker'>{copy.labels.install}</p>
          <h2>{view.install.title}</h2>
          {view.install.body ? <p>{view.install.body}</p> : null}
          {view.install.hasBrowserLink ? <BrowserLink label={copy.unknown.browser} /> : null}
          <Steps steps={view.install.steps} />
          <Notes notes={view.install.notes} />
        </article>
        <article className='cell' id='downloads'>
          <p className='kicker'>{copy.list.kicker}</p>
          <h2>{copy.list.title}</h2>
          <ul className='download-list'>
            {view.platforms.map((platform) => (
              <PlatformEntry key={platform.id} platform={platform} />
            ))}
          </ul>
          <div className='download-links'>
            <BrowserLink label={copy.list.browser} />
            <a className='text-link' href={`${sourceUrl}/releases`} rel='noreferrer'>
              {copy.list.releaseNotes} {out}
            </a>
          </div>
        </article>
      </div>
      <div className='cell installer-guide'>
        <h2>{copy.reference.title}</h2>
        {view.platforms.map((platform) => (
          <PlatformReference key={platform.id} platform={platform} />
        ))}
      </div>
    </section>
  );
}

const beta = {
  windows: archiveDownloads.windows.beta,
  linux: archiveDownloads.linux.beta,
} as const;

/**
 * The view input before the browser applies the visitor's own: the server cannot see their system, so the visitor is
 * unknown; everything else is what the server read from the channel.
 * @param state - The channel's catalog and published files, as the route loader read them.
 * @returns The view input for the first paint.
 */
export const serverInput = (state: DownloadChannelState): DownloadInput => ({
  host: undefined,
  architecture: undefined,
  channel: state.channel,
  isCatalogEnabled: state.catalog !== 'off',
  catalog: state.catalog === 'off' ? 'failed' : state.catalog,
  // Until a probe answers, the line offers the DMG, as a channel normally publishes it.
  hasIntelDmg: state.hasIntelDmg ?? true,
  hasAptSources: state.hasAptSources,
  aptFingerprint: state.aptFingerprint,
  beta,
});

/** The state a page with the catalog switched off renders: nothing read, nothing published that the page depends on. */
export const catalogOff: DownloadChannelState = {
  channel: 'production',
  catalog: 'off',
  hasIntelDmg: undefined,
  hasAptSources: false,
  aptFingerprint: undefined,
};

/**
 * The download page. The server reads the channel's installer catalog, so the page is complete on first paint and
 * without JavaScript; after hydration the browser applies the visitor's own system. The browser reads the catalog
 * itself only to retry a failure, or when the server could not tell the channel the visitor is on.
 *
 * Each loader result renders a fresh page state (the key), so a file a later read withdraws is never still linked.
 */
export function DownloadContent({ state }: { readonly state: DownloadChannelState }): React.JSX.Element {
  return <ChannelDownload key={JSON.stringify(state)} state={state} />;
}

function ChannelDownload({ state }: { readonly state: DownloadChannelState }): React.JSX.Element {
  const [input, setInput] = useState<DownloadInput>(() => serverInput(state));
  const [visitor, setVisitor] = useState<{ host: PlatformId | undefined } | undefined>(undefined);
  const [isRetrying, setIsRetrying] = useState(false);
  const [shouldFocusDownload, setShouldFocusDownload] = useState(false);

  const read = useCallback(
    async (channel: keyof typeof channels, signal: AbortSignal): Promise<DownloadInput['catalog']> => {
      try {
        const catalog: readonly QualifiedDesktopDownload[] = await readInstallerCatalog(channel, signal);
        return catalog;
      } catch {
        return 'failed';
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const cleanup = openLinkedSection(signal);
    const channel = location.hostname === 'taucad.dev' ? 'staging' : state.channel;
    const { origin, sources } = channels[channel];
    // The server read the right channel unless the page is served from somewhere it did not expect. Then nothing it
    // read applies: the catalog, the APT source file and the Intel DMG are read again for the channel the page is on.
    const isOtherChannel = channel !== state.channel && state.catalog !== 'off';
    // async-iife: bootstrap -- The effect's signal owns the visitor detection and any channel read.
    void (async () => {
      const [detected, catalog, aptSources, hasIntelDmg] = await Promise.all([
        detectVisitor(navigator),
        isOtherChannel ? read(channel, signal) : Promise.resolve(undefined),
        isOtherChannel ? readAptSources(`${origin}/apt/${sources}`, signal) : Promise.resolve(undefined),
        isOtherChannel ? probeFile(`${origin}/latest/Tau-macos-x64.dmg`, signal) : Promise.resolve(undefined),
      ]);
      if (signal.aborted) {
        return;
      }
      setVisitor({ host: detected.host });
      setInput((previous) => ({
        ...previous,
        channel,
        architecture: detected.architecture,
        ...(catalog === undefined ? {} : { catalog }),
        ...(aptSources === undefined
          ? {}
          : { hasAptSources: aptSources.published, aptFingerprint: aptSources.fingerprint }),
        ...(isOtherChannel ? { hasIntelDmg: hasIntelDmg ?? true } : {}),
      }));
    })();
    // The server could not tell whether the Intel DMG is published, and the page reads the catalog at all.
    if (!isOtherChannel && state.hasIntelDmg === undefined && state.catalog !== 'off') {
      // async-iife: bootstrap -- The server could not tell whether the Intel DMG is published; the browser asks once.
      void (async () => {
        const hasIntelDmg = await probeFile(`${channels[channel].origin}/latest/Tau-macos-x64.dmg`, signal);
        if (!signal.aborted && hasIntelDmg !== undefined) {
          setInput((previous) => ({ ...previous, hasIntelDmg }));
        }
      })();
    }
    return () => {
      controller.abort();
      cleanup();
    };
  }, [read, state]);

  useEffect(() => {
    if (shouldFocusDownload) {
      document.querySelector<HTMLElement>('[data-host-download="direct"]')?.focus();
      setShouldFocusDownload(false);
    }
  }, [shouldFocusDownload]);

  const retry = useCallback(() => {
    setIsRetrying(true);
    // async-iife: bootstrap -- One bounded retry; the button stays busy until it settles.
    void (async () => {
      const catalog = await read(input.channel, AbortSignal.timeout(10_000));
      setIsRetrying(false);
      if (catalog !== 'failed') {
        setInput((previous) => ({ ...previous, catalog }));
        setShouldFocusDownload(true);
      }
    })();
  }, [input.channel, read]);

  const view = downloadView({ ...input, host: visitor?.host });
  return (
    <DownloadPage
      view={view}
      onRetry={retry}
      isRetrying={isRetrying}
      state={visitor === undefined ? 'pending' : 'settled'}
    />
  );
}
