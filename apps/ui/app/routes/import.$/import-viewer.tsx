import { useEffect, useState } from 'react';
import { Box, Code, Play } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { isDesktopTarget } from '#lib/build-target.js';
import { hasSessionRunConsent, rememberSessionRunConsent } from '#lib/run-consent.lib.js';
import { CadPreviewProvider } from '#hooks/use-cad-preview.js';
import { CadPreviewViewer } from '#components/cad-preview.js';

/**
 * The bytes a preview renders, read on request: a disk import decodes them in
 * the file-manager worker up to a budget, so the page holds only what it shows.
 */
export type ImportPreviewLoader = (
  paths: readonly string[],
) => Promise<Record<string, { content: Uint8Array<ArrayBuffer> }>>;

type ImportViewerProperties = {
  readonly paths: readonly string[];
  readonly loadPreview: ImportPreviewLoader;
  readonly mainFile: string | undefined;
  readonly owner: string;
  readonly repo: string;
};

const emptyState = (message: string): React.JSX.Element => (
  <div className='flex size-full items-center justify-center'>
    <div className='flex flex-col items-center gap-2 text-muted-foreground'>
      <Box className='size-12 opacity-30' strokeWidth={1} />
      <span className='text-sm'>{message}</span>
    </div>
  </div>
);

/** The consent key of a repository preview: one grant per repository per session, as a share's is per slug. */
const repositoryConsentKey = (owner: string, repo: string): string => `github:${owner}/${repo}`;

const RunPreviewConsent = ({ onRun }: { readonly onRun: () => void }): React.JSX.Element => (
  <div className='flex size-full items-center justify-center px-6'>
    <div className='flex max-w-sm flex-col items-center gap-3 text-center'>
      <Code className='size-8 text-muted-foreground' aria-hidden />
      <p className='text-sm text-muted-foreground'>
        {isDesktopTarget()
          ? 'This repository is code written by its author. Previewing it runs that code in Tau on your computer, with access to your signed-in session. Run it only if you trust where it came from.'
          : 'This repository is code written by its author. Previewing it runs that code in this browser, with access to this site and your signed-in session. Run it only if you trust where it came from.'}
      </p>
      <Button glyph='sm' type='button' onClick={onRun}>
        <Play aria-hidden />
        Run this model
      </Button>
    </div>
  </div>
);

/**
 * The CAD preview of an import. A repository is someone else's code, so its preview waits for the viewer's Run (§4.10),
 * as a shared model does; files from this computer are the viewer's own and preview at once.
 */
export function ImportViewer({ paths, loadPreview, mainFile, owner, repo }: ImportViewerProperties): React.JSX.Element {
  const projectId = `import-preview-${owner}-${repo}`;
  const consentKey = owner === '' ? undefined : repositoryConsentKey(owner, repo);
  /* Read on each render, so a different repository in the same view asks again. */
  const [grantedKey, setGrantedKey] = useState<string | undefined>(undefined);
  const hasRunConsent = consentKey === undefined || grantedKey === consentKey || hasSessionRunConsent(consentKey);
  const grantRunConsent = (): void => {
    if (consentKey !== undefined) {
      rememberSessionRunConsent(consentKey);
      setGrantedKey(consentKey);
    }
  };
  const [loaded, setLoaded] = useState<
    | { mainFile: string; files: Record<string, { content: Uint8Array<ArrayBuffer> }>; failed?: false }
    | { mainFile: string; failed: true }
    | undefined
  >(undefined);

  useEffect(() => {
    if (!mainFile) {
      return;
    }
    const current = new AbortController();
    /* The main file first, so the budget always reaches it. */
    const ordered = [mainFile, ...paths.filter((path) => path !== mainFile)];
    // async-iife: bootstrap -- the preview's bytes are read for the file chosen, and dropped when it changes.
    void (async (): Promise<void> => {
      try {
        const files = await loadPreview(ordered);
        if (!current.signal.aborted) {
          setLoaded({ mainFile, files });
        }
      } catch {
        /* A load that failed is not a file too large; one dropped for a newer choice is neither. */
        if (!current.signal.aborted) {
          setLoaded({ mainFile, failed: true });
        }
      }
    })();
    return () => {
      current.abort();
    };
  }, [loadPreview, mainFile, paths]);

  if (!mainFile) {
    return emptyState('Select a file to preview');
  }
  if (loaded?.mainFile !== mainFile) {
    return emptyState('Loading preview');
  }
  if (loaded.failed === true) {
    return emptyState('The preview could not be loaded');
  }
  if (!Object.hasOwn(loaded.files, mainFile)) {
    return emptyState('This file is too large to preview');
  }
  if (!hasRunConsent) {
    return <RunPreviewConsent onRun={grantRunConsent} />;
  }

  return (
    <CadPreviewProvider key={`${projectId}-${mainFile}`} projectId={projectId} mainFile={mainFile} files={loaded.files}>
      <CadPreviewViewer className='size-full' graphicsOptions={{ enableLines: false, viewerClassName: 'bg-muted' }} />
    </CadPreviewProvider>
  );
}
