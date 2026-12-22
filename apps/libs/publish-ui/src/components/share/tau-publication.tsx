import { Suspense, useEffect, useState } from 'react';
import type { LoaderFunctionArgs } from 'react-router';
import { data, isRouteErrorResponse, useLoaderData, useRouteError } from 'react-router';
import { genericCardImage, socialMeta } from '@taucad/share-card';
import type { SocialMetaTag } from '@taucad/share-card';
import { Loader } from '@taucad/ui/components/loader';
import {
  parsePublicationLockPayload,
  PublicationLockScreen as PublicationLockScreenView,
} from '#components/share/publication-lock-screen.js';
import type { PublicationLockReason, PublicationLockScreenVariant } from '#components/share/publication-lock-screen.js';
import { parsePublicationRecord, publicationFileFetchInit } from '#components/share/parsed-publication.js';
import type { ParsedPublication } from '#components/share/parsed-publication.js';
import { usePublicationViewerServices } from '#components/share/publication-viewer-services.js';
import { ClientOnly } from '@taucad/ui/components/client-only';

export type PublicationRouteLoaderData = {
  publication: Record<string, unknown>;
  viewerRole: 'owner' | 'grantee' | 'public';
  urls: {
    view: string;
    share: string;
    og: string;
    thumbnail: string;
    /** The link's preview card; only a public link with a thumbnail has one. */
    card?: string;
  };
  manifest: {
    version: 1;
    projectId: string;
    entryPath: string;
    files: Record<string, string>;
    kernels: string[];
    runtime: string;
    parameters: Record<string, unknown>;
    createdAt: string;
  };
  files: Record<string, string>;
};

/** A project's cloud link id, `shr_…`: the reference in `/s/tau~shr_…`. */
const projectShareIdPattern = /^shr_[\w-]+$/u;

/*
 * Never stored by a shared cache: a cloud link shows the version last published and stops working on Stop sharing,
 * so a stored copy would show an old version, or a link that no longer works, for as long as it lived.
 */
const viewerHeaders = { 'Cache-Control': 'private, no-store' } as const;

/** The lock screen with the app's auth links, which return to the page it is shown on. */
function PublicationLockScreen({
  variant,
  isInline,
}: {
  readonly variant: PublicationLockScreenVariant;
  readonly isInline?: boolean;
}): React.JSX.Element {
  const { useAuthLinks } = usePublicationViewerServices();
  const authLinks = useAuthLinks();

  return <PublicationLockScreenView variant={variant} authLinks={authLinks} isInline={isInline} />;
}

function throwPublicationLock(reason: PublicationLockReason, httpStatus: number): never {
  // oxlint-disable-next-line typescript-eslint/only-throw-error -- React Router uses Response throws as control-flow
  throw new Response(JSON.stringify({ reason }), {
    status: httpStatus,
    headers: { 'Content-Type': 'application/json', ...viewerHeaders },
  });
}

/** The `/s/$slug` loader of a cloud link. */
export type PublicationLoader = (args: LoaderFunctionArgs) => Promise<unknown>;

/**
 * The loader that reads a cloud link for the viewer: `GET /v1/shares/<shareId>` with the visitor's cookie. Only a link
 * id opens; an old per-version link (`tau~pub_…`) is not found, as is anything else, without asking the API.
 *
 * @param apiBaseUrl - The Tau API origin, read only once the link id is known to be one.
 * @returns The loader; it resolves to the viewer payload, never stored by a shared cache.
 */
export const createPublicationLoader =
  (apiBaseUrl: () => Promise<string>): PublicationLoader =>
  async ({ request, params }) => {
    const shareId = params['id'];
    if (shareId === undefined || !projectShareIdPattern.test(shareId)) {
      throwPublicationLock('not-found', 404);
    }

    const apiOrigin = await apiBaseUrl();
    const apiBase = apiOrigin.replace(/\/$/, '');

    const maybeResponse = await fetch(`${apiBase}/v1/shares/${shareId}`, {
      headers: {
        Accept: 'application/json',
        Cookie: request.headers.get('Cookie') ?? '',
      },
    }).catch(() => undefined);

    if (maybeResponse === undefined) {
      throwPublicationLock('service-unavailable', 503);
    }
    const response = maybeResponse;

    if (response.status === 401) {
      throwPublicationLock('sign-in-required', 401);
    }

    if (response.status === 404) {
      throwPublicationLock('not-found', 404);
    }

    if (response.status === 410) {
      throwPublicationLock('unpublished', 410);
    }

    if (response.status === 429) {
      throwPublicationLock('rate-limited', 429);
    }

    if (response.status === 403) {
      throwPublicationLock('forbidden', 403);
    }

    if (!response.ok) {
      throwPublicationLock('service-unavailable', 503);
    }

    const body = (await response.json().catch(() => {
      throwPublicationLock('service-unavailable', 503);
    })) as PublicationRouteLoaderData;

    return data(body, { headers: new Headers(viewerHeaders) });
  };

/** Where a share page is, as its `meta` knows it; both are absent where the site's origin is unknown. */
type ShareMetaLocation = Readonly<{ origin: string | undefined; url: string | undefined }>;

type ShareMetaCopy = Readonly<{ title: string; description: string; documentTitle?: string }>;

const sharedProjectCopy: ShareMetaCopy = { title: 'Shared project', description: 'Open this CAD project in Tau.' };

/**
 * The tags of a link that names no project: its content is the visitor's, private, or not known to the server.
 *
 * @param location - The page's origin and address.
 * @param copy - What to say instead of a project's name.
 * @returns The page's `meta` entries, with the wordmark-only card.
 */
export const sharedProjectMeta = (
  { origin, url }: ShareMetaLocation,
  copy: ShareMetaCopy = sharedProjectCopy,
): SocialMetaTag[] =>
  socialMeta({
    documentTitle: `${copy.documentTitle ?? copy.title} · Tau`,
    title: copy.title,
    description: copy.description,
    url,
    image: genericCardImage(origin),
    isIndexable: false,
  });

const privateProjectCopy = { title: 'Private project', description: 'Sign in to Tau to open this project.' } as const;
const unavailableProjectCopy = {
  title: 'Project not available',
  description: 'This share link has been stopped or does not exist.',
} as const;

/**
 * The tags of a cloud link. Only a public link names its project: everything else says no more than its status does,
 * because a preview is read by whoever the link was sent to.
 *
 * @param input - The loader's data or what it threw, and where the page is.
 * @returns The page's `meta` entries.
 */
export const publicationMeta = (
  input: ShareMetaLocation & Readonly<{ loaderData: PublicationRouteLoaderData | undefined; error?: unknown }>,
): SocialMetaTag[] => {
  const { loaderData, error } = input;
  if (loaderData === undefined) {
    const status = isRouteErrorResponse(error) ? error.status : undefined;
    if (status === 401 || status === 403) {
      return sharedProjectMeta(input, privateProjectCopy);
    }
    return status === 404 || status === 410
      ? sharedProjectMeta(input, unavailableProjectCopy)
      : sharedProjectMeta(input);
  }

  const publication = parsePublicationRecord(loaderData.publication, loaderData.viewerRole);
  if (!publication) {
    return sharedProjectMeta(input);
  }
  if (publication.visibility !== 'public') {
    /* The tab is the signed-in viewer's own; the tags are what their share sheet would pass on. */
    return sharedProjectMeta(input, { ...privateProjectCopy, documentTitle: publication.title });
  }

  const { title, description = '' } = publication;
  const { card, share } = loaderData.urls;
  return socialMeta({
    documentTitle: `${title} · Tau`,
    title,
    description: description.trim() === '' ? 'A CAD project shared on Tau.' : description,
    url: share,
    image: card === undefined ? genericCardImage(input.origin) : { url: card, alt: `Preview of ${title}` },
    isIndexable: true,
  });
};

export const PublicationInteractiveSurface = ({
  data,
  publication,
  archive,
  shouldTrackView = true,
  hydratedFiles,
  shareUrl,
  sourceLabel,
  managementActions,
}: {
  readonly data: PublicationRouteLoaderData;
  readonly publication: ParsedPublication;
  readonly archive?: Uint8Array<ArrayBuffer>;
  readonly shouldTrackView?: boolean;
  readonly hydratedFiles?: Record<string, { content: Uint8Array<ArrayBuffer> }>;
  readonly shareUrl?: string;
  readonly sourceLabel?: string;
  readonly managementActions?: React.ReactNode;
}): React.JSX.Element => {
  const { sharedProjectWorkbench: SharedProjectWorkbench } = usePublicationViewerServices();
  const [filesRecord, setFilesRecord] = useState<Record<string, { content: Uint8Array<ArrayBuffer> }> | undefined>(
    hydratedFiles,
  );
  const [fetchError, setFetchError] = useState<Error | undefined>();

  useEffect(() => {
    let cancelled = false;

    const loadFiles = async (): Promise<void> => {
      if (hydratedFiles) {
        setFilesRecord(hydratedFiles);
        return;
      }
      try {
        const pairs = await Promise.all(
          Object.entries(data.files).map(async ([path, blobUrl]) => {
            const response = await fetch(blobUrl, publicationFileFetchInit(publication.visibility));
            if (!response.ok) {
              throw new Error(`Failed to fetch ${path} (${response.status})`);
            }

            const buffer = await response.arrayBuffer();

            return [path, { content: new Uint8Array(buffer) }] as const;
          }),
        );

        if (cancelled) {
          return;
        }

        setFilesRecord(Object.fromEntries(pairs));
      } catch (error) {
        if (!cancelled) {
          setFetchError(error instanceof Error ? error : new Error(String(error)));
        }
      }
    };
    // async-iife: bootstrap
    void loadFiles();

    return () => {
      cancelled = true;
    };
  }, [data.files, hydratedFiles, publication.visibility]);

  if (fetchError) {
    return <PublicationLockScreen variant='filesUnavailable' isInline />;
  }

  if (!filesRecord) {
    return (
      <div className='flex size-full flex-col items-center justify-center gap-2 text-muted-foreground'>
        <Loader className='size-8' />
        <span className='text-sm'>Loading sources…</span>
      </div>
    );
  }

  return (
    <ClientOnly
      fallback={
        <div className='flex h-dvh items-center justify-center bg-background'>
          <Loader className='size-8' />
        </div>
      }
    >
      <Suspense
        fallback={
          <div className='flex h-dvh items-center justify-center bg-background'>
            <Loader className='size-8' />
          </div>
        }
      >
        <SharedProjectWorkbench
          shouldTrackView={shouldTrackView}
          projectId={data.manifest.projectId}
          kernel={data.manifest.kernels[0]}
          publication={publication}
          hydratedFiles={filesRecord}
          archive={archive}
          shareUrl={shareUrl}
          sourceLabel={sourceLabel}
          managementActions={managementActions}
        />
      </Suspense>
    </ClientOnly>
  );
};

export function PublicationViewRoute(): React.JSX.Element {
  const { workerGate: WorkerGate } = usePublicationViewerServices();
  const loaderData = useLoaderData<PublicationRouteLoaderData>();
  const publication = parsePublicationRecord(loaderData.publication, loaderData.viewerRole);

  if (!publication) {
    return (
      <div className='flex h-dvh w-full flex-col bg-background'>
        <PublicationLockScreen variant='serviceUnavailable' />
      </div>
    );
  }

  return (
    <WorkerGate>
      <PublicationInteractiveSurface data={loaderData} publication={publication} />
    </WorkerGate>
  );
}

function publicationLockReasonToVariant(
  reason: Exclude<PublicationLockReason, 'forbidden'>,
): PublicationLockScreenVariant {
  switch (reason) {
    case 'sign-in-required': {
      return 'signInRequired';
    }

    case 'not-found': {
      return 'notFound';
    }

    case 'unpublished': {
      return 'unpublished';
    }

    case 'rate-limited': {
      return 'rateLimited';
    }

    case 'service-unavailable': {
      return 'serviceUnavailable';
    }

    default: {
      const exhaustive: never = reason;
      throw new Error(`Unhandled lock reason: ${String(exhaustive)}`);
    }
  }
}

function PublicationRouteLockBoundary({ reason }: { readonly reason: PublicationLockReason }): React.JSX.Element {
  const { useSession } = usePublicationViewerServices();
  const { data: session, isPending } = useSession();

  if (reason === 'forbidden' && isPending) {
    return (
      <div className='flex min-h-dvh w-full flex-col items-center justify-center bg-background'>
        <Loader className='size-8 text-muted-foreground' />
      </div>
    );
  }

  const variant: PublicationLockScreenVariant =
    reason === 'forbidden' ? (session ? 'accessDenied' : 'signInRequired') : publicationLockReasonToVariant(reason);

  return (
    <div className='flex min-h-dvh w-full flex-col bg-background'>
      <PublicationLockScreen variant={variant} />
    </div>
  );
}

export function PublicationErrorBoundary(): React.JSX.Element {
  const { errorPage: ErrorPage } = usePublicationViewerServices();
  const error = useRouteError();

  if (isRouteErrorResponse(error)) {
    const reason = parsePublicationLockPayload(error.data);
    if (reason) {
      return <PublicationRouteLockBoundary reason={reason} />;
    }
  }

  return <ErrorPage />;
}
