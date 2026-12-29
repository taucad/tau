import { useQuery } from '@tanstack/react-query';
import { Download, File, FileText } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ComponentProps, MouseEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import type { MetaFunction } from 'react-router';
import { MarkdownImage } from '@taucad/editor-ui/components/markdown/markdown-image';
import { MarkdownViewer } from '@taucad/editor-ui/components/markdown/markdown-viewer';
import { genericCardImage, socialMeta } from '@taucad/share-card';
import { TauWordmark } from '@taucad/ui-kit/icons/tau-wordmark';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Heading } from '@taucad/ui/components/heading';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';
import { WaitIndicator } from '@taucad/ui/components/wait-indicator';
import { PageContent } from '#components/layout/page-content.js';
import { PageHeader } from '#components/layout/page-header.js';
import { ImageCarouselDialog } from '#components/ui/image-carousel-dialog.js';
import { ENV } from '#environment.config.js';
import { useWaitStart } from '#hooks/use-wait-start.js';
import {
  ArtifactGoneError,
  captionsOf,
  keyOfHash,
  linkArtifactFiles,
  openSharedArtifact,
  pictureTypeOf,
  reportOf,
  sharedFileUrl,
} from '#lib/shared-artifact.js';
import type { ArtifactAddress, SharedArtifact, SharedFile } from '#lib/shared-artifact.js';
import { siteOriginOf } from '#lib/site-origin.js';
import type { Handle } from '#types/matches.types.js';

export const handle: Handle = { enablePageWrapper: false };

/** The server never sees the key, so it cannot name what the link shows. */
export const meta: MetaFunction = ({ matches }) =>
  socialMeta({
    documentTitle: 'Shared design · Tau',
    title: 'Shared design',
    description: 'A design and its report, shared from Tau.',
    image: genericCardImage(siteOriginOf(matches)),
    isIndexable: false,
  });

/** A table is as tall as its rows, and on a phone it is moved sideways rather than squeezed into slivers. */
const tableClassName =
  '[&_div:has(>table)]:max-h-none! max-md:[&_table]:w-max max-md:[&_table]:min-w-full max-md:[&_td]:max-w-60';

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The name that a link within a report gives a heading, as GitHub makes it. */
const anchorOf = (heading: string): string =>
  heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, '')
    .replaceAll(/\s/gu, '-');

function Notice({ title, children }: Readonly<{ title: string; children: React.ReactNode }>): React.JSX.Element {
  return (
    <section className='flex flex-col items-start gap-3 py-16'>
      <PageHeader title={title} />
      <p className='max-w-prose text-muted-foreground'>{children}</p>
    </section>
  );
}

/** The files to hand over. A PDF comes first, because it is the whole report in one file. */
function FileList({
  address,
  files,
}: Readonly<{ address: ArtifactAddress; files: readonly SharedFile[] }>): React.JSX.Element {
  return (
    <section aria-label='Files' className='flex flex-col gap-3'>
      <Heading level={2} variant='section'>
        Files
      </Heading>
      <ul className='divide-y rounded-lg border'>
        {files.map(({ path, bytes }) => (
          <li key={path}>
            <a
              className='flex min-h-11 items-center gap-3 px-3 py-2 text-sm hover:bg-accent focus-visible:focus-outline'
              download={nameOf(path)}
              href={sharedFileUrl(address, path)}
              referrerPolicy='no-referrer'
            >
              <File aria-hidden className='size-4 shrink-0 text-muted-foreground' />
              <span className='min-w-0 flex-1 truncate'>{path}</span>
              <span className='shrink-0 text-muted-foreground tabular-nums'>{formatBytes(bytes)}</span>
              <Download aria-hidden className='size-4 shrink-0 text-muted-foreground' />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ArtifactPage({
  address,
  artifact,
  report,
}: Readonly<{ address: ArtifactAddress; artifact: SharedArtifact; report: string | undefined }>): React.JSX.Element {
  const { files } = artifact;
  const [shown, setShown] = useState<number>();
  const captions = useMemo(() => captionsOf(files, report), [files, report]);
  const pictures = useMemo(
    () =>
      files.flatMap(({ path }) => {
        const mediaType = pictureTypeOf(path);
        const name = nameOf(path);
        const caption = captions.get(path) ?? name;
        const source = sharedFileUrl(address, path);
        return mediaType === undefined
          ? []
          : [{ id: path, src: source, mediaType, alt: caption, label: caption, downloadName: name }];
      }),
    [address, captions, files],
  );
  const reportPath = report === undefined ? undefined : reportOf(files)?.path;
  const pdf = files.find(({ path }) => /^[^/]+\.pdf$/iu.test(path));
  /* A picture that the report shows is not shown twice. */
  const others = pictures.filter(({ id }) => !captions.has(id));
  const toSave = files
    .filter(({ path }) => path !== reportPath && pictureTypeOf(path) === undefined)
    .toSorted((one, other) => Number(other === pdf) - Number(one === pdf));

  const components = useMemo(
    () => ({
      img({ src, alt, ...properties }: ComponentProps<'img'>) {
        const index = pictures.findIndex((picture) => picture.src === src);
        if (index === -1) {
          return <MarkdownImage src={src} alt={alt} {...properties} />;
        }
        return (
          <ButtonBase
            className='block w-full cursor-zoom-in rounded-lg focus-visible:focus-outline'
            type='button'
            onClick={() => {
              setShown(index);
            }}
          >
            <img alt={alt} className='max-h-[70vh] w-full rounded-lg border object-contain' src={src} />
            {alt === undefined || alt === '' ? null : (
              <span aria-hidden className='mt-2 block text-center text-xs text-muted-foreground'>
                {alt}
              </span>
            )}
          </ButtonBase>
        );
      },
    }),
    [pictures],
  );
  const plugins = useMemo<ComponentProps<typeof MarkdownViewer>['rehypePluginsBeforeHarden']>(
    () => [[linkArtifactFiles, { address, files }]],
    [address, files],
  );

  /* The key is behind the page's `#`, so a jump within the report must not replace it. */
  const jump = (event: MouseEvent<HTMLElement>): void => {
    const target = event.target instanceof Element ? event.target.closest('a') : undefined;
    const { origin, pathname } = globalThis.location;
    if (target && target.hash !== '' && target.origin === origin && target.pathname === pathname) {
      event.preventDefault();
      const name = decodeURIComponent(target.hash.slice(1));
      const headings = [...event.currentTarget.querySelectorAll('h1, h2, h3, h4, h5, h6')];
      headings.find((heading) => anchorOf(heading.textContent) === name)?.scrollIntoView({ block: 'start' });
    }
  };

  return (
    <article className='flex flex-col gap-8'>
      <header className='flex flex-wrap items-start justify-between gap-4'>
        <div className='flex min-w-0 flex-col gap-1'>
          <PageHeader title={artifact.title} />
          <p className='text-sm text-muted-foreground'>
            Published {new Date(artifact.publishedAt).toLocaleDateString(undefined, { dateStyle: 'long' })}
            {artifact.number > 1 ? `, edition ${String(artifact.number)}` : ''}
          </p>
        </div>
        {pdf === undefined ? null : (
          <Button asChild>
            <a download={nameOf(pdf.path)} href={sharedFileUrl(address, pdf.path)} referrerPolicy='no-referrer'>
              <FileText aria-hidden />
              Download PDF
            </a>
          </Button>
        )}
      </header>
      {report === undefined ? null : (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- it only watches the links inside, which the keyboard presses as clicks
        <div onClickCapture={jump}>
          <MarkdownViewer className={tableClassName} components={components} rehypePluginsBeforeHarden={plugins}>
            {report}
          </MarkdownViewer>
        </div>
      )}
      {others.length === 0 ? null : (
        <section aria-label='Pictures' className='flex flex-col gap-3'>
          <Heading level={2} variant='section'>
            Pictures
          </Heading>
          <ul className='grid grid-cols-2 gap-3 md:grid-cols-3'>
            {others.map((picture) => (
              <li key={picture.id}>
                <ButtonBase
                  aria-label={`Open ${picture.label}`}
                  className='block aspect-square w-full cursor-zoom-in overflow-hidden rounded-lg border focus-visible:focus-outline'
                  type='button'
                  onClick={() => {
                    setShown(pictures.indexOf(picture));
                  }}
                >
                  <img alt='' className='size-full object-contain' loading='lazy' src={picture.src} />
                </ButtonBase>
              </li>
            ))}
          </ul>
        </section>
      )}
      {toSave.length === 0 ? null : <FileList address={address} files={toSave} />}
      <ImageCarouselDialog
        directory={undefined}
        initialIndex={shown ?? 0}
        isOpen={shown !== undefined}
        items={pictures}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setShown(undefined);
          }
        }}
      />
    </article>
  );
}

/**
 * `/a/:projectId/:artifactId#<key>`: what somebody sees who was given an artifact's link. It needs no account.
 *
 * @returns The page.
 */
export default function SharedArtifactRoute(): React.JSX.Element {
  const { projectId = '', artifactId = '' } = useParams();
  const place = `${encodeURIComponent(projectId)}/${encodeURIComponent(artifactId)}`;
  const { hash } = useLocation();
  const key = keyOfHash(hash) ?? '';
  const address = useMemo<ArtifactAddress>(() => ({ apiUrl: ENV.TAU_API_URL, place, key }), [key, place]);
  const [attempt, setAttempt] = useState(0);
  const { data, error, isPending, refetch } = useQuery({
    /* Another attempt is another query, so the one that got no answer is let go of and ended. */
    queryKey: ['shared-artifact', place, key, attempt],
    async queryFn({ signal }) {
      if (key === '') {
        throw new ArtifactGoneError('The link has no key.');
      }
      return openSharedArtifact(address, signal);
    },
    retry: (count, reason) => count < 2 && !(reason instanceof ArtifactGoneError),
    /* A link that was taken back closes in a page that is still open. */
    refetchOnWindowFocus: 'always',
    gcTime: 0,
  });
  const wait = useWaitStart(isPending);

  return (
    <PageContent className='max-w-3xl'>
      <Link aria-label='Tau' className='mb-10 inline-block rounded-xs focus-visible:focus-outline-outside' to='/'>
        <TauWordmark className='h-5' />
      </Link>
      <main>
        {error instanceof ArtifactGoneError ? (
          <Notice title='This link shows nothing'>
            It was taken back, or part of it is missing. Ask whoever sent it to you for a new one.
          </Notice>
        ) : data ? (
          <ArtifactPage address={address} artifact={data} report={data.report} />
        ) : isPending ? (
          <div className='py-16'>
            <WaitIndicator
              active
              label='Opening'
              slowLabel='Still opening'
              startedAt={wait.startedAt}
              onRetry={() => {
                wait.restart();
                setAttempt((count) => count + 1);
              }}
            />
          </div>
        ) : (
          <>
            <Notice title='This could not be opened'>Tau did not answer. The link itself may still be good.</Notice>
            <Button variant='outline' onClick={async () => refetch()}>
              Try again
            </Button>
          </>
        )}
      </main>
    </PageContent>
  );
}
