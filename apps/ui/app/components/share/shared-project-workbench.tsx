import { Heading } from '@taucad/ui/components/heading';
import { PreviewWorkbenchLayout } from '#components/share/preview-workbench-layout.js';
import { useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useSelector } from '@xstate/react';
import { Code, Play } from 'lucide-react';
import { getActiveGroupValues } from '@taucad/types';
import { Button } from '@taucad/ui/components/button';
import { FileManagerProvider, useFileManager } from '#hooks/use-file-manager.js';
import { ProjectProvider } from '#hooks/project-provider.js';
import { openWaitContext } from '#hooks/use-wait-start.js';
import { ShareOpeningScreen, useShareOpen } from '#components/share/share-opening.js';
import { useParameterSetActor } from '#hooks/use-project.js';
import { EditorDocumentSessionProvider } from '#hooks/use-editor-document-session.js';
import { WebglContextTrackerProvider } from '@taucad/viewer/hooks/use-webgl-context-tracker';
import { PublicationTopbar } from '#components/share/publication-topbar.js';
import { ephemeralKernelOptions, ephemeralPreviewStage } from '#constants/ephemeral-kernel-options.js';
import type { ParsedPublication } from '@taucad/publish-ui/components/share/parsed-publication';
import { useViewPing } from '@taucad/publish-ui/components/share/use-view-ping';
import { ENV } from '#environment.config.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { recordInteraction } from '#lib/kill-work-context.js';
import { recordKillWork, recordMemoryBreadcrumb } from '#lib/memory-kill-signal.js';
import { killMemory, killMemoryClearAfter, modelKeyOf } from '#lib/kill-memory.js';
import type { PausedState } from '#lib/kill-memory.js';
import { readBuildId } from '#lib/build-identity.js';
import { hasSessionRunConsent, rememberSessionRunConsent } from '#lib/run-consent.lib.js';
import { PausedModelGate } from '@taucad/publish-ui/components/share/paused-model-gate';
import { onViewerEvent } from '@taucad/viewer/lib/renderer-telemetry';
import { kernelConfigurations } from '@taucad/types/constants';
import { parseShareSlug } from '@taucad/share/locator';
import { generateWorkingCopyId, migratedWorkingCopyId } from '@taucad/project-core/project-id';
import type { WorkingCopyId, ProjectId } from '@taucad/project-core/project-id';
import type { PublicationId } from '@taucad/project-core/publication-id';
import { publicationIdSchema } from '@taucad/project-core/publication-id';

type SharedProjectFiles = Record<string, { content: Uint8Array<ArrayBuffer> }>;

const builtinSlugPrefix = 'builtin~';

/**
 * What the tab-kill marker may say about a share: the provider, and a builtin's public catalog name. A Gist or a
 * Tau publication reference identifies someone's share and is never recorded (crash capture blueprint, Finding 7).
 *
 * @param slug - The route's share slug, or `undefined` for a publication opened by id.
 * @returns The closed fields, and a builtin's kernel.
 */
export const shareWorkOf = (
  slug: string | undefined,
): Readonly<{ shareProvider: string; builtin?: string; kernel?: string }> => {
  if (slug === undefined) {
    return { shareProvider: 'tau' };
  }
  try {
    const locator = parseShareSlug(slug);
    return locator.providerId === 'builtin' && locator.reference !== undefined
      ? // A builtin locator is `<kernel>.<example>`, so it names its kernel before any kernel starts.
        { shareProvider: 'builtin', builtin: locator.reference, kernel: locator.reference.split('.', 1)[0] }
      : { shareProvider: locator.providerId };
  } catch {
    return { shareProvider: 'tau' };
  }
};

/** This build's id as the tab-kill marker records it, so a new build gets one automatic try. */
const currentBuild = (): string | undefined => {
  const id = readBuildId();
  return id === 0 ? undefined : String(id);
};

/** The display name of a runtime kernel id, or the id itself. */
const kernelNameOf = (kernel: string | undefined): string | undefined =>
  kernel === undefined
    ? undefined
    : (kernelConfigurations.find(
        (configuration) => configuration.id === kernel || configuration.backendProvider === kernel,
      )?.name ?? kernel);

/**
 * The paused-model gate's thumbnail: the model's stored `thumbnail.webp`, as an object URL for as long as it shows.
 *
 * @param files - The share's files.
 * @param isShown - Whether the gate shows.
 * @returns The URL, or `undefined` when there is no thumbnail.
 */
const useStoredThumbnail = (files: SharedProjectFiles, isShown: boolean): string | undefined => {
  const thumbnail = files['thumbnail.webp'];
  const url = useMemo(
    () =>
      isShown && thumbnail !== undefined
        ? URL.createObjectURL(new Blob([thumbnail.content], { type: 'image/webp' }))
        : undefined,
    [isShown, thumbnail],
  );
  useEffect(
    () => () => {
      if (url !== undefined) {
        URL.revokeObjectURL(url);
      }
    },
    [url],
  );
  return url;
};

const SharedRunConsent = ({
  title,
  onRun,
}: {
  readonly title: string;
  readonly onRun: () => void;
}): React.JSX.Element => (
  <main className='flex h-dvh items-center justify-center bg-background px-4 py-8' aria-labelledby='shared-run-title'>
    <div className='w-full max-w-md animate-in text-center duration-300 fade-in'>
      <div className='mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-muted/50 dark:bg-muted/30'>
        <Code className='size-6 text-muted-foreground' aria-hidden />
      </div>
      <Heading level={1} variant='title' id='shared-run-title'>
        {title}
      </Heading>
      <p className='mt-2 text-sm text-muted-foreground'>
        {isDesktopTarget()
          ? 'This model is code written by its author. Running it executes that code in Tau on your computer, with access to your signed-in session. Run it only if you trust where it came from.'
          : 'This model is code written by its author. Running it executes that code in this browser, with access to this site and your signed-in session. Run it only if you trust where it came from.'}
      </p>
      <div className='mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center'>
        <Button glyph='sm' type='button' className='flex-1 sm:flex-none' onClick={onRun}>
          <Play aria-hidden />
          Run this model
        </Button>
        <Button type='button' variant='outline' className='flex-1 sm:flex-none' asChild>
          <Link to='/'>Go home</Link>
        </Button>
      </div>
    </div>
  </main>
);

export const SharedProjectHydrator = ({
  children,
  files,
  rootDirectory,
  storageRootKey,
}: {
  readonly children: React.ReactNode;
  readonly files: SharedProjectFiles;
  readonly rootDirectory: string;
  readonly storageRootKey: string;
}): React.ReactNode => {
  const { whenServicesReady, workspace, writeFiles } = useFileManager();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    const mounted = { current: false };
    const hydrate = async (): Promise<void> => {
      try {
        await workspace.mount(rootDirectory, {
          backend: 'memory',
          storageRootKey,
          class: 'authored',
        });
        mounted.current = true;
        await writeFiles(files);
        const { treeService } = await whenServicesReady();
        await treeService.listDirectory('');
        if (!cancelled) {
          setState('ready');
        }
      } catch {
        if (!cancelled) {
          setState('error');
        }
      }
    };
    // async-iife: bootstrap
    void hydrate();
    return () => {
      cancelled = true;
      if (mounted.current) {
        workspace.unmount(rootDirectory);
      }
    };
  }, [files, rootDirectory, storageRootKey, whenServicesReady, workspace, writeFiles]);

  if (state === 'error') {
    return (
      <main className='flex h-dvh items-center justify-center bg-background p-6'>
        <p className='text-sm text-feature'>The shared files could not be mounted in memory.</p>
      </main>
    );
  }
  if (state !== 'ready') {
    return <ShareOpeningScreen />;
  }
  return children;
};

const SharedProjectTopbar = ({
  publication,
  files,
  archive,
  shareUrl,
  sourceLabel,
  managementActions,
}: {
  readonly publication: ParsedPublication;
  readonly files: Map<string, { filename: string; content: Uint8Array<ArrayBuffer> }>;
  readonly archive?: Uint8Array<ArrayBuffer>;
  readonly shareUrl?: string;
  readonly sourceLabel?: string;
  readonly managementActions?: React.ReactNode;
}): React.JSX.Element => {
  const parameterActor = useParameterSetActor(publication.entryPath);
  const entry = useSelector(parameterActor, (state) => state?.context.current?.entry);
  const parameters = entry ? getActiveGroupValues(entry) : {};

  return (
    <PublicationTopbar
      publication={publication}
      files={files}
      archive={archive}
      shareUrl={shareUrl}
      sourceLabel={sourceLabel}
      managementActions={managementActions}
      parameters={parameters}
    />
  );
};

const SharedProjectViewPing = ({
  publication,
  publicationId,
}: {
  readonly publication: ParsedPublication;
  readonly publicationId: PublicationId;
}): undefined => {
  const parameterActor = useParameterSetActor(publication.entryPath);
  const entry = useSelector(parameterActor, (state) => state?.context.current?.entry);
  const parameters = useMemo(() => (entry ? getActiveGroupValues(entry) : undefined), [entry]);
  useViewPing({ publicationId, apiBaseUrl: ENV.TAU_API_URL, parameters });
  return undefined;
};

const SharedProjectLayout = ({
  publication,
  files,
  archive,
  shareUrl,
  sourceLabel,
  managementActions,
}: {
  readonly publication: ParsedPublication;
  readonly files: Map<string, { filename: string; content: Uint8Array<ArrayBuffer> }>;
  readonly archive?: Uint8Array<ArrayBuffer>;
  readonly shareUrl?: string;
  readonly sourceLabel?: string;
  readonly managementActions?: React.ReactNode;
}): React.JSX.Element => {
  return (
    <main className='h-dvh'>
      <PreviewWorkbenchLayout
        renderTopbar={(workbenchTrigger) => (
          <SharedProjectTopbar
            publication={publication}
            files={files}
            archive={archive}
            shareUrl={shareUrl}
            sourceLabel={sourceLabel}
            managementActions={
              <>
                {workbenchTrigger}
                {managementActions}
              </>
            }
          />
        )}
      />
    </main>
  );
};

/**
 * The route key of a shared copy, read from its publication's project id.
 *
 * @param projectId - The publication manifest's project id, when it holds one.
 * @returns That id as a route key, or a fresh key when there is none.
 */
const sharedRouteKeyOf = (projectId: ProjectId | undefined): WorkingCopyId =>
  projectId === undefined ? generateWorkingCopyId() : migratedWorkingCopyId(projectId);

export const SharedProjectWorkbench = ({
  shouldTrackView = false,
  projectId,
  publication,
  hydratedFiles,
  archive,
  shareUrl,
  sourceLabel,
  managementActions,
  kernel,
}: {
  readonly shouldTrackView?: boolean;
  readonly projectId: ProjectId | undefined;
  readonly publication: ParsedPublication;
  readonly hydratedFiles: SharedProjectFiles;
  readonly archive?: Uint8Array<ArrayBuffer>;
  readonly shareUrl?: string;
  readonly sourceLabel?: string;
  readonly managementActions?: React.ReactNode;
  /** The model's runtime kernel id, from the share manifest, recorded before any kernel starts. */
  readonly kernel?: string;
}): React.JSX.Element => {
  const instanceId = useId().replaceAll(':', '');
  const previewInstance = `shared-${instanceId}`;
  const rootDirectory = `/previews/${previewInstance}`;
  const storageRootKey = `memory:preview:${previewInstance}`;
  /* The shared copy has no library row: its route is keyed by the publication's project id, as a migrated row is. A
   * manifest whose id is not a project id gets a key of its own for this view. */
  const routeKey = useMemo(() => sharedRouteKeyOf(projectId), [projectId]);
  /* A share from a gist or an example has no publication to count a view on. */
  const publicationId = publicationIdSchema.safeParse(publication.id).data;
  const files = useMemo(
    () =>
      new Map(Object.entries(hydratedFiles).map(([path, file]) => [path, { filename: path, content: file.content }])),
    [hydratedFiles],
  );
  // A memory-mounted project is not on disk, so it renders like a preview: on the ephemeral kernel, bytes staged.
  const projectInput = useMemo(() => ({ stage: ephemeralPreviewStage(hydratedFiles) }), [hydratedFiles]);
  const { slug } = useParams();
  const consentKey = slug ?? publication.id;
  // The owner's own publication and examples bundled with Tau are not third-party code.
  const isTrustedSource = publication.viewerRole === 'owner' || consentKey.startsWith(builtinSlugPrefix);
  const [hasRunConsent, setHasRunConsent] = useState(() => isTrustedSource || hasSessionRunConsent(consentKey));
  const grantRunConsent = useCallback(() => {
    rememberSessionRunConsent(consentKey);
    setHasRunConsent(true);
  }, [consentKey]);
  // Crash capture: a model that stopped the page the last time it opened here is paused, not re-run.
  const modelKey = useMemo(() => modelKeyOf(consentKey), [consentKey]);
  const [paused, setPaused] = useState<PausedState | undefined>(() => killMemory.pausedState(modelKey, currentBuild()));
  const tryOnce = useCallback(() => {
    setPaused(undefined);
  }, []);
  const work = useMemo(() => shareWorkOf(slug), [slug]);
  const isRunning = hasRunConsent && paused === undefined;
  const thumbnailUrl = useStoredThumbnail(hydratedFiles, paused !== undefined);
  /* The open every region below waits in: the page's, from the link, for a model that runs by itself; and one that
   * counts from the press that let it run for any other. */
  const pageOpen = useContext(openWaitContext);
  const consentedOpen = useShareOpen(isRunning);
  const [isRunByPerson] = useState(!isRunning);
  const open = pageOpen === undefined || isRunByPerson ? consentedOpen : pageOpen;

  // Opening a shared model is the first step of the crash record: before the kernel, the viewer or any render.
  useEffect(() => {
    if (!isRunning) {
      return;
    }
    recordKillWork({ ...work, ...(kernel === undefined ? {} : { kernel }), model: modelKey });
    recordMemoryBreadcrumb('open');
    recordInteraction('open');
  }, [isRunning, kernel, modelKey, work]);

  // A model that reached its first frame and kept the page alive 10 s more is no longer paused here.
  useEffect(() => {
    if (!isRunning) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onViewerEvent((event) => {
      if (event.event === 'first-frame' && timer === undefined) {
        timer = setTimeout(() => {
          killMemory.clear(modelKey);
        }, killMemoryClearAfter);
      }
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [isRunning, modelKey]);

  if (!hasRunConsent) {
    return <SharedRunConsent title={publication.title} onRun={grantRunConsent} />;
  }

  if (paused !== undefined) {
    const kernelName = kernelNameOf(kernel ?? work.kernel);
    const entryFile = publication.entryPath.split('/').at(-1);
    const facts = [entryFile, kernelName].filter((part) => part !== undefined && part !== '').join(' · ');
    return (
      <PausedModelGate
        state={paused}
        name={publication.title}
        thumbnailUrl={thumbnailUrl}
        facts={facts === '' ? undefined : facts}
        onRun={tryOnce}
      />
    );
  }

  return (
    <openWaitContext.Provider value={open}>
      <FileManagerProvider initialBackend='memory' rootDirectory={rootDirectory}>
        <SharedProjectHydrator files={hydratedFiles} rootDirectory={rootDirectory} storageRootKey={storageRootKey}>
          <WebglContextTrackerProvider>
            <ProjectProvider
              routeKey={routeKey}
              profile='shared'
              kernelOptionsFactory={ephemeralKernelOptions}
              input={projectInput}
            >
              {shouldTrackView && publicationId !== undefined ? (
                <SharedProjectViewPing publication={publication} publicationId={publicationId} />
              ) : null}
              <EditorDocumentSessionProvider>
                <SharedProjectLayout
                  publication={publication}
                  files={files}
                  archive={archive}
                  shareUrl={shareUrl}
                  sourceLabel={sourceLabel}
                  managementActions={managementActions}
                />
              </EditorDocumentSessionProvider>
            </ProjectProvider>
          </WebglContextTrackerProvider>
        </SharedProjectHydrator>
      </FileManagerProvider>
    </openWaitContext.Provider>
  );
};
