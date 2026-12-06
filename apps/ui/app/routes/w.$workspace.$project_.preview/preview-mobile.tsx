import { memo, useCallback } from 'react';
import { useNavigate } from 'react-router';
import { FileCode } from 'lucide-react';
import { Loader } from '@taucad/ui/components/loader';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Tabs, TabsContent } from '@taucad/ui/components/tabs';
import { Drawer, DrawerContent, DrawerTitle, DrawerDescription } from '@taucad/ui/components/drawer';
import { tabBarHeight } from '@taucad/ui/components/tab-bar.variants';
import { cn } from '@taucad/ui/utils/cn';
import { useCadPreview } from '#hooks/use-cad-preview.js';
import { CadPreviewViewer, CadPreviewStatus } from '#components/cad-preview.js';
import { usePreviewProject } from '#routes/w.$workspace.$project_.preview/preview-project-context.js';
import { usePreviewState } from '#routes/w.$workspace.$project_.preview/use-preview-state.js';
import { PreviewNav } from '#routes/w.$workspace.$project_.preview/preview-nav.js';
import { PreviewDetails } from '#routes/w.$workspace.$project_.preview/preview-details.js';
import { PreviewFiles } from '#routes/w.$workspace.$project_.preview/preview-files.js';
import { PreviewParameters } from '#routes/w.$workspace.$project_.preview/preview-parameters.js';
import { usePreviewFileList } from '#routes/w.$workspace.$project_.preview/use-preview-file-list.js';
import { useProjectUrl } from '#hooks/use-project-slug-route.js';

export const PreviewMobile = memo(function (): React.JSX.Element {
  const navigate = useNavigate();
  const { project } = usePreviewProject();
  const { artifact, cadRef } = useCadPreview();
  const files = usePreviewFileList();

  const { activeTab, drawerOpen, activeSnapPoint, snapPoints, handleTabChange, handleDrawerChange, handleSnapChange } =
    usePreviewState();

  const isModelTab = activeTab === 'model';
  // "Edit" on an owned project's preview goes to its canonical editor URL.
  const editorUrl = useProjectUrl(project?.id);

  const handleEdit = useCallback(() => {
    void navigate(editorUrl);
  }, [editorUrl, navigate]);

  if (!project) {
    return (
      <div className='flex h-full items-center justify-center'>
        <Loader className='size-16 text-primary' />
      </div>
    );
  }

  return (
    <Tabs
      value={activeTab}
      onValueChange={handleTabChange}
      className={cn('absolute inset-0 block size-full', tabBarHeight, 'md:hidden')}
    >
      {/* Main viewer - always visible */}
      <TabsContent
        forceMount
        value='model'
        className='relative m-0 h-full transition-all duration-200 ease-linear data-[state=inactive]:block'
        style={{
          paddingBottom: isModelTab ? '0' : `calc(${Number(activeSnapPoint) - 0.07} * 100dvh)`,
        }}
      >
        {/* 3D Viewer */}
        <div className='relative h-full'>
          <CadPreviewViewer enableZoom enablePan className='h-full' />
        </div>

        {/* Status Overlay */}
        <CadPreviewStatus className='top-[calc(var(--header-height)+var(--spacing)*4)] right-auto left-1/2 -translate-x-1/2' />

        {/* Rule 7: the page's one primary action is the bottom trailing capsule, 16px from the inline end and above
            the panel tabs. */}
        <div
          className={cn(
            'absolute right-4 bottom-[calc(var(--nav-offset)+var(--spacing)*4)] z-10',
            !isModelTab && 'hidden',
          )}
        >
          <ControlSurface surface='chrome' controlSize='chrome'>
            <Button variant='default' className='shadow-lg' onClick={handleEdit}>
              <FileCode aria-hidden className='size-4' />
              Edit
            </Button>
          </ControlSurface>
        </div>
      </TabsContent>

      {/* OP61: the drawer drags from its content while scrolled to the top, as every WP5 drawer does. */}
      <Drawer
        open={drawerOpen}
        snapPoints={snapPoints}
        activeSnapPoint={activeSnapPoint}
        setActiveSnapPoint={handleSnapChange}
        modal={false}
        onOpenChange={handleDrawerChange}
      >
        <DrawerTitle className='sr-only' id='drawer-title'>
          Preview Content
        </DrawerTitle>
        <DrawerDescription className='sr-only' id='drawer-description'>
          Preview content - use navigation tabs to switch between panels
        </DrawerDescription>

        {/* No placement: the floating default insets the sheet at 50% and runs it edge to edge at full. */}
        <DrawerContent
          aria-labelledby='drawer-title'
          aria-describedby='drawer-description'
          className={cn(
            'flex-1 bg-sidebar',
            'z-40',
            'data-[vaul-drawer-direction=bottom]:max-h-[100dvh]',
            'data-[vaul-drawer-direction=bottom]:mt-0',
            '[&_[data-slot=drawer-handle-indicator]]:bg-sidebar-primary/15',
          )}
          style={{
            height: '100%',
          }}
        >
          <div
            className='flex h-full flex-col p-0'
            style={{
              height: isModelTab ? '100dvh' : `calc(${Number(activeSnapPoint)} * 100dvh - var(--spacing)*12)`,
            }}
          >
            <TabsContent enableAnimation={false} value='files' className='flex h-full flex-col overflow-hidden p-4'>
              <PreviewFiles files={files} />
            </TabsContent>
            <TabsContent enableAnimation={false} value='parameters' className='flex h-full flex-col overflow-hidden'>
              <PreviewParameters />
            </TabsContent>
            <TabsContent enableAnimation={false} value='details' className='flex h-full flex-col overflow-y-auto'>
              <PreviewDetails project={project} hasGeometry={Boolean(artifact)} cadRef={cadRef} />
            </TabsContent>
          </div>
        </DrawerContent>
      </Drawer>

      {/* Navigation tabs */}
      <div className={cn('pointer-events-auto fixed right-0 bottom-0 left-0 z-50')}>
        <PreviewNav />
      </div>
    </Tabs>
  );
});
