import { Heading } from '@taucad/ui/components/heading';
import { SharedProjectPassword } from '@taucad/publish-ui/components/share/shared-project-password';
import { useEffect, useMemo, useState } from 'react';
import type { MetaFunction } from 'react-router';
import { useLoaderData, useLocation, useParams } from 'react-router';
import {
  getActiveGroupValues,
  parameterEntryPath,
  parseProjectManifestBytes,
  convertLegacyProjectManifestBytes,
  serializeProjectManifest,
} from '@taucad/types';
import type { ProjectManifest } from '@taucad/types';
import { findBuiltinProject } from '#lib/builtin-projects.js';
import { requireParameterRecord } from '@taucad/parameters';
import type { ShareOpenedArtifact } from '@taucad/share/artifact';
import { parseShareSlug, parseShareUrl } from '@taucad/share/locator';
import { isShareError, ShareError } from '@taucad/share/provider';
import type { ShareProtection } from '@taucad/share/provider';
import type { ShareProjectSnapshot, ShareSnapshotFileRole } from '@taucad/share/snapshot';
import { ShareOpeningScreen, useShareOpen } from '#components/share/share-opening.js';
import { openWaitContext } from '#hooks/use-wait-start.js';
import type { Handle } from '#types/matches.types.js';
import PublicationViewRoute, {
  ErrorBoundary as PublicationErrorBoundary,
  PublicationInteractiveSurface,
  loadPublication as publicationLoader,
} from '#components/share/tau-publication.js';
import { publicationMeta, sharedProjectMeta } from '@taucad/publish-ui/components/share/tau-publication';
import { builtinCardPath, cardVersion, genericCardImage, socialMeta } from '@taucad/share-card';
import { siteOriginOf } from '#lib/site-origin.js';
import type { PublicationRouteLoaderData } from '@taucad/publish-ui/components/share/tau-publication';
import type { ParsedPublication } from '@taucad/publish-ui/components/share/parsed-publication';
import { GithubGistManagement } from '@taucad/publish-ui/components/share/github-gist-management';
import { GithubGistServicesProvider } from '@taucad/publish-ui/components/share/github-gist-services';
import { githubGistServices } from '#components/share/github-gist-services.js';
import { OpenInDesktop } from '#components/desktop/open-in-desktop.js';
import { shareProviderRegistry, withBrowserShareProviderContext } from '#lib/share-providers.js';
import type { Route } from './+types/route.js';

export const handle: Handle = { enablePageWrapper: false };

type ShareRouteLoaderData =
  | { readonly kind: 'tau' }
  | {
      readonly kind: 'portable';
      readonly builtin?: {
        readonly title: string;
        readonly description: string;
        /** Its card, from the site's root; absent when it has no thumbnail to make one from. */
        readonly cardPath?: string;
      };
    };

const sha256 = async (content: Uint8Array<ArrayBuffer>): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

const snapshotRole = (path: string, entryPath: string): ShareSnapshotFileRole => {
  if (path === entryPath) {
    return 'entry';
  }
  if (path === 'tau.json' || path === 'package.json' || path.startsWith('.tau/parameters/')) {
    return 'project-metadata';
  }
  return 'kernel-dependency';
};

const collectOpenedSnapshot = async (
  files: Readonly<Record<string, Readonly<{ content: Uint8Array<ArrayBuffer> }>>>,
  entryPath: string,
): Promise<ShareProjectSnapshot> => ({
  entryPath,
  files: await Promise.all(
    Object.entries(files).map(async ([path, file]) => ({
      ...file,
      path,
      sha256: await sha256(file.content),
      role: snapshotRole(path, entryPath),
    })),
  ),
  warnings: [],
});

/** Resolve one portable artifact without rewriting parameter record bytes. */
export const resolvePortableArtifact = (
  artifact: ShareOpenedArtifact,
):
  | Readonly<{
      manifest: ProjectManifest;
      parameters: Record<string, unknown>;
      parameterDiagnostic: string | undefined;
      files: Record<string, Readonly<{ content: Uint8Array<ArrayBuffer> }>>;
    }>
  | undefined => {
  const manifestFile = artifact.files.find(({ path }) => path === 'tau.json');
  if (!manifestFile) {
    return undefined;
  }
  const parsed = parseProjectManifestBytes(manifestFile.content);
  const legacy = parsed.success ? undefined : convertLegacyProjectManifestBytes(manifestFile.content);
  const manifest = parsed.success ? parsed.data : legacy?.success ? legacy.data.manifest : undefined;
  const entryPath = manifest?.assets.main?.entryPath;
  if (!manifest || entryPath === undefined || !artifact.files.some(({ path }) => path === entryPath)) {
    return undefined;
  }
  const parameterFile = artifact.files.find(({ path }) => path === parameterEntryPath(entryPath));
  let parameters: Record<string, unknown> = {};
  let parameterDiagnostic: string | undefined;
  if (parameterFile) {
    // The shared record policy: an unusable record is reported, never replaced by defaults silently.
    try {
      parameters = getActiveGroupValues(requireParameterRecord(parameterFile.content));
    } catch (error) {
      parameterDiagnostic = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    manifest,
    parameters,
    parameterDiagnostic,
    files: Object.fromEntries(
      artifact.files.map((file) => [
        file.path,
        {
          content: file.path === 'tau.json' && legacy?.success ? serializeProjectManifest(manifest) : file.content,
        },
      ]),
    ),
  };
};

export const loader = async (arguments_: Route.LoaderArgs): Promise<unknown> => {
  const { slug } = arguments_.params;
  if (!slug) {
    // oxlint-disable-next-line typescript-eslint/only-throw-error -- route loaders use Response for HTTP status control.
    throw new Response('Not found', { status: 404 });
  }
  const locator = parseShareSlug(slug);
  if (locator.providerId === 'builtin') {
    const example = locator.reference ? findBuiltinProject(locator.reference) : undefined;
    if (!example) {
      // oxlint-disable-next-line typescript-eslint/only-throw-error -- route loaders use Response for HTTP status control.
      throw new Response('Not found', { status: 404 });
    }
    const cardPath = example.thumbnailUrl === undefined ? undefined : builtinCardPath(example.locator);
    return {
      kind: 'portable',
      builtin: {
        title: example.manifest.name,
        description: example.manifest.description,
        ...(cardPath !== undefined && { cardPath: `${cardPath}?v=${cardVersion(example.thumbnailUrl)}` }),
      },
    } satisfies ShareRouteLoaderData;
  }
  if (locator.providerId !== 'tau') {
    return { kind: 'portable' } satisfies ShareRouteLoaderData;
  }
  return publicationLoader({
    ...arguments_,
    params: { ...arguments_.params, id: locator.reference },
  });
};

/**
 * The document's `Cache-Control` is the loader's when it chose one. React Router sends a loader's headers on the
 * document only through this export, and `entry.server.tsx` sets its `private, no-cache` default only when no route
 * chose. A cloud link's viewer payload and its lock screens (`private, no-store`, thrown with the lock response) must
 * never be stored; a portable or builtin share sets nothing and keeps the default.
 *
 * @returns The parent's headers, with the loader's or the thrown response's `Cache-Control` when it set one.
 */
export const headers = ({ parentHeaders, loaderHeaders, errorHeaders }: Route.HeadersArgs): Headers => {
  const documentHeaders = new Headers(parentHeaders);
  const cacheControl = errorHeaders?.get('Cache-Control') ?? loaderHeaders.get('Cache-Control');
  if (cacheControl !== null) {
    documentHeaders.set('Cache-Control', cacheControl);
  }
  return documentHeaders;
};

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, matches, location }) => {
  const shareData = loaderData as ShareRouteLoaderData | PublicationRouteLoaderData | undefined;
  const origin = siteOriginOf(matches);
  const url = origin === undefined ? undefined : `${origin}${location.pathname}`;
  if (shareData === undefined || !('kind' in shareData)) {
    return publicationMeta({ loaderData: shareData, error, origin, url });
  }
  if (shareData.kind === 'portable' && shareData.builtin) {
    const { title, description, cardPath } = shareData.builtin;
    return socialMeta({
      documentTitle: `${title} · Tau`,
      title,
      description: description === '' ? 'A CAD example from Tau.' : description,
      url,
      image:
        origin === undefined || cardPath === undefined
          ? genericCardImage(origin)
          : { url: `${origin}${cardPath}`, alt: `Preview of ${title}` },
      isIndexable: true,
    });
  }
  /* A direct link's project is in the URL's fragment, which the server never sees: a preview that named the address
     without it would point at a link that cannot open. */
  return sharedProjectMeta({ origin, url: location.pathname.startsWith('/s/direct') ? undefined : url });
};

/**
 * Every share a provider resolves in the browser: `direct`, a Gist, a builtin.
 *
 * Exported for the desktop module of this same route
 * (`s.$slug/desktop-route.tsx`), which serves these slugs identically — the
 * surface never consults the server, so the SPA needs no second copy of it.
 *
 * @returns The password prompt, the failure panel, or the shared workbench.
 */
export const PortableShareSurface = (): React.JSX.Element => {
  const { slug = '' } = useParams();
  const location = useLocation();
  const [artifact, setArtifact] = useState<ShareOpenedArtifact>();
  const [error, setError] = useState<string>();
  const [sourceUrl, setSourceUrl] = useState<string>();
  const [sourceLabel, setSourceLabel] = useState('Shared project');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [submittedPassword, setSubmittedPassword] = useState<string>();
  const [passwordError, setPasswordError] = useState<string>();
  const [opening, setOpening] = useState(true);
  const [protection, setProtection] = useState<ShareProtection>({
    kind: 'none',
  });
  const [unpublished, setUnpublished] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const resolve = async (): Promise<void> => {
      setOpening(true);
      setArtifact(undefined);
      setUnpublished(false);
      setError(undefined);
      try {
        setSourceUrl(globalThis.location.href);
        const parsed = parseShareUrl({ slug, fragment: location.hash });
        const provider = await shareProviderRegistry.load(parsed.locator.providerId);
        controller.signal.throwIfAborted();
        const providerResolve = provider.resolve;
        if (!providerResolve) {
          throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'This sharing method cannot resolve projects.');
        }
        const opened = await withBrowserShareProviderContext(async (context) =>
          providerResolve(
            {
              locator: parsed.locator,
              secrets: submittedPassword ? { ...parsed.secrets, p: submittedPassword } : parsed.secrets,
              signal: controller.signal,
            },
            context,
          ),
        );
        if (!cancelled) {
          setArtifact(opened);
          setNeedsPassword(false);
          setPasswordError(undefined);
          const passwordProtected =
            parsed.locator.providerId === 'direct'
              ? Boolean(parsed.secrets['jwe'])
              : Boolean(parsed.secrets['p'] ?? submittedPassword);
          const resolvedPassword = parsed.secrets['p'] ?? submittedPassword;
          setProtection(
            passwordProtected && resolvedPassword
              ? {
                  kind: 'password',
                  password: resolvedPassword,
                  includePassword: Boolean(parsed.secrets['p']),
                }
              : { kind: 'none' },
          );
          setSourceLabel(`${provider.descriptor.label}${passwordProtected ? ' · Password-protected' : ''}`);
          if (passwordProtected) {
            globalThis.history.replaceState(
              globalThis.history.state,
              '',
              `${globalThis.location.pathname}${globalThis.location.search}`,
            );
          }
        }
      } catch (error) {
        if (!cancelled) {
          if (isShareError(error) && error.code === 'SHARE_PASSWORD_REQUIRED') {
            setNeedsPassword(true);
            setPasswordError(undefined);
          } else if (submittedPassword && isShareError(error) && error.code === 'SHARE_ARTIFACT_INVALID') {
            setNeedsPassword(true);
            setPasswordError('That password could not open this project.');
          } else {
            setError(error instanceof Error ? error.message : 'This share link could not be opened.');
          }
        }
      } finally {
        if (!cancelled) {
          setOpening(false);
        }
      }
    };
    void resolve();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [location.hash, slug, submittedPassword]);

  /* A person typing the password is not part of the open. */
  const open = useShareOpen(opening || !needsPassword);
  const resolved = useMemo(() => (artifact ? resolvePortableArtifact(artifact) : undefined), [artifact]);

  if (unpublished) {
    return (
      <main className='flex min-h-dvh items-center justify-center bg-background p-6'>
        <div className='max-w-md rounded-xl border bg-card p-6 text-center'>
          <Heading level={1} variant='title'>
            Gist deleted
          </Heading>
          <p className='mt-2 text-sm text-muted-foreground'>
            The Gist is gone from GitHub, so this link and its GitHub link no longer open.
          </p>
        </div>
      </main>
    );
  }

  if (error !== undefined || (artifact !== undefined && !resolved)) {
    return (
      <main className='flex min-h-dvh items-center justify-center bg-background p-6'>
        <div className='max-w-md rounded-xl border bg-card p-6 text-center'>
          <Heading level={1} variant='title'>
            Unable to open this shared project
          </Heading>
          <p className='mt-2 text-sm text-muted-foreground'>
            {error ?? 'The project manifest or entry file is invalid.'}
          </p>
        </div>
      </main>
    );
  }
  if (needsPassword && !artifact) {
    return (
      <SharedProjectPassword
        password={password}
        isOpening={opening}
        passwordError={passwordError}
        onPasswordChange={(value) => {
          setPassword(value);
          setPasswordError(undefined);
        }}
        onSubmit={setSubmittedPassword}
      />
    );
  }
  if (!artifact || !resolved) {
    return (
      <openWaitContext.Provider value={open}>
        <ShareOpeningScreen />
      </openWaitContext.Provider>
    );
  }

  const publication: ParsedPublication = {
    id: `share:${slug}`,
    title: resolved.manifest.name,
    description: resolved.manifest.description,
    visibility: 'private',
    viewerRole: 'public',
    // Resolution admits only a manifest whose main entry is in the artifact.
    entryPath: resolved.manifest.assets.main?.entryPath ?? '',
    ownerSnapshot: null,
    forkCount: 0,
    viewCount: 0,
    createdAt: new Date(0).toISOString(),
  };
  const data: PublicationRouteLoaderData = {
    publication: publication as unknown as Record<string, unknown>,
    viewerRole: 'public',
    urls: { view: '', share: '', og: '', thumbnail: '' },
    manifest: {
      version: 1,
      projectId: publication.id,
      entryPath: publication.entryPath,
      files: {},
      kernels: [],
      runtime: 'portable',
      parameters: resolved.parameters,
      createdAt: publication.createdAt,
    },
    files: {},
  };
  return (
    <openWaitContext.Provider value={open}>
      <PublicationInteractiveSurface
        data={data}
        publication={publication}
        archive={artifact.archive}
        shouldTrackView={false}
        hydratedFiles={resolved.files}
        shareUrl={sourceUrl}
        sourceLabel={resolved.parameterDiagnostic ?? sourceLabel}
        managementActions={
          parseShareSlug(slug).providerId === 'github-gist' ? (
            <GithubGistServicesProvider value={githubGistServices}>
              <GithubGistManagement
                locator={parseShareSlug(slug)}
                protection={protection}
                collectSnapshot={async () => collectOpenedSnapshot(resolved.files, publication.entryPath)}
                shareUrl={sourceUrl}
                onRepublished={(url) => {
                  globalThis.location.assign(url);
                }}
                onUnpublished={() => {
                  setUnpublished(true);
                }}
              />
            </GithubGistServicesProvider>
          ) : undefined
        }
      />
    </openWaitContext.Provider>
  );
};

/**
 * The desktop app, offered over whatever `/s/:slug` is showing (R4).
 *
 * Never a gate: the shared workbench is what this link is for, and the app is
 * the second way to it. The workbench is full-bleed, so there is no column to
 * put the card in and it floats instead.
 *
 * `OpenInDesktop` renders nothing on the desktop build and nothing for a slug
 * the shell's parser would refuse, so in both of those cases this is an empty
 * box that takes no pointer events and paints nothing.
 *
 * Its inset matches the viewer controls: the workbench's p-2 frame, its
 * 1px border, and the controls' inset-2 spacing. Shown from
 * `lg`, fixed in the bottom-right corner over the workbench.
 * Phones and tablets have no desktop app to open.
 *
 * @returns The offer's corner.
 */
const ShareDesktopOffer = (): React.JSX.Element => (
  <div className='pointer-events-none fixed right-[calc(var(--spacing)*4+1px)] bottom-[calc(var(--spacing)*4+1px)] z-50 hidden lg:block'>
    <div className='pointer-events-auto [&>[data-slot=card]]:shadow-xs'>
      <OpenInDesktop continueLabel='Continue in the browser' />
    </div>
  </div>
);

export default function ShareRoute(): React.JSX.Element {
  const data = useLoaderData<ShareRouteLoaderData | PublicationRouteLoaderData>();
  return (
    <>
      {'kind' in data && data.kind === 'portable' ? <PortableShareSurface /> : <PublicationViewRoute />}
      <ShareDesktopOffer />
    </>
  );
}

export const ErrorBoundary = (): React.JSX.Element => <PublicationErrorBoundary />;
