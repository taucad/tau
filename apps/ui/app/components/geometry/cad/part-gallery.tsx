import { createContext, Suspense, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { PartGallerySidePanel } from '@taucad/workbench-panes/model/part-gallery';
import type { ModelComponentPreviewRequest } from '@taucad/workbench-panes/component-menu/component-actions';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';

/** Which part to show first, and where focus returns when the gallery closes. */
export type PartGalleryRequest = ModelComponentPreviewRequest;

const PartGalleryContext = createContext<((request: PartGalleryRequest) => void) | undefined>(undefined);

type PartGalleryOutletContextValue = Readonly<{
  request: PartGalleryRequest | undefined;
  close: () => void;
  /** Mark an outlet mounted: while one is, it renders the gallery and the provider does not. */
  claim: () => () => void;
}>;

const PartGalleryOutletContext = createContext<PartGalleryOutletContextValue | undefined>(undefined);

/** The gallery could not load in this page (optional code, PL7 staging verification 2026-11-21): it closes again. */
function PartGalleryUnavailable({
  onClose,
}: {
  readonly request: PartGalleryRequest;
  readonly sidePanels?: readonly PartGallerySidePanel[];
  readonly onClose: () => void;
}): undefined {
  useEffect(() => {
    onClose();
  }, [onClose]);
  return undefined;
}

const LazyProjectPartGallery = lazyCode(
  async () => {
    const module = await import('#components/geometry/cad/project-part-gallery.js');
    return { default: module.ProjectPartGallery };
  },
  { fallback: PartGalleryUnavailable },
);

/** Open the part gallery; `undefined` outside a project workspace. */
export const useOpenPartGallery = (): ((request: PartGalleryRequest) => void) | undefined =>
  useContext(PartGalleryContext);

/**
 * One part gallery per project workspace, shared by the Explorer, Properties and every part menu: the shared
 * `PartGallery` with the project's part verbs and the project's part thumbnail service.
 */
export function PartGalleryProvider({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const [request, setRequest] = useState<PartGalleryRequest>();
  const [outlets, setOutlets] = useState(0);
  const close = useCallback(() => {
    setRequest(undefined);
  }, []);
  const claim = useCallback(() => {
    setOutlets((count) => count + 1);
    return () => {
      setOutlets((count) => count - 1);
    };
  }, []);
  const outlet = useMemo(() => ({ request, close, claim }), [claim, close, request]);
  return (
    <PartGalleryContext.Provider value={setRequest}>
      <PartGalleryOutletContext.Provider value={outlet}>
        {children}
        {request && outlets === 0 ? <OpenPartGallery request={request} onClose={close} /> : undefined}
      </PartGalleryOutletContext.Provider>
    </PartGalleryContext.Provider>
  );
}

/**
 * Where a layout renders the open gallery, inside its chat session and composer scope, so the gallery's side panel can
 * show the live chat and "Add to chat" reaches a composer. Without an outlet the provider renders the gallery itself,
 * with Properties alone in its side panel.
 */
export function PartGalleryOutlet({
  sidePanels,
}: {
  readonly sidePanels?: readonly PartGallerySidePanel[];
}): React.JSX.Element | undefined {
  const outlet = useContext(PartGalleryOutletContext);
  const claim = outlet?.claim;
  useEffect(() => claim?.(), [claim]);
  return outlet?.request ? (
    <OpenPartGallery request={outlet.request} sidePanels={sidePanels} onClose={outlet.close} />
  ) : undefined;
}

function OpenPartGallery({
  request,
  sidePanels,
  onClose,
}: {
  readonly request: PartGalleryRequest;
  readonly sidePanels?: readonly PartGallerySidePanel[];
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    /* The gallery is its own chunk; it opens over the page when it arrives. */
    <Suspense fallback={null}>
      <LazyProjectPartGallery
        key={`${request.unitId}:${request.componentId}`}
        request={request}
        sidePanels={sidePanels}
        onClose={onClose}
      />
    </Suspense>
  );
}
