import { Heading } from '@taucad/ui/components/heading';
import { useState, useCallback } from 'react';
import type { RefCallback } from 'react';
import type { MetaFunction } from 'react-router';
import { PageContent } from '#components/layout/page-content.js';
import { PageHeader } from '#components/layout/page-header.js';
import { useNavigate } from 'react-router';
import type { KernelProvider } from '@taucad/runtime';
import { availableKernelConfigurations } from '#constants/available-kernel-configurations.js';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@taucad/ui/components/card';
import { Input, InputHost } from '@taucad/ui/components/input';
import { Label } from '@taucad/ui/components/label';
import { Badge } from '@taucad/ui/components/badge';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import { RadioGroup, RadioGroupItem } from '@taucad/ui/components/radio-group';
import { WorkspaceSelector } from '#components/filesystem/workspace-selector.js';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@taucad/ui/components/accordion';
import { getKernelOption } from '#utils/kernel.utils.js';
import { KernelCommercialBadge } from '#cloud/kernel-commerce.js';
import { toast } from '@taucad/ui/components/sonner';
import { encodeTextFile } from '@taucad/ui-core/utils/filesystem.utils';
import type { Handle } from '#types/matches.types.js';
import { cn } from '@taucad/ui/utils/cn';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useKernel } from '#hooks/use-kernel.js';
import { useProjectCreationLocation } from '#hooks/use-project-creation-location.js';
import { useProjectCreationLocationError } from '#hooks/use-project-creation-location-error.js';
import type { ProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import {
  projectLocationDescriptor,
  projectLocationFullLabel,
} from '@taucad/files-ui/utils/project-creation-location.utils';
import { projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import { defaultWideFrameHint, frameHintKey, writePhoneFrameHint, writeWideFrameHint } from '#lib/frame-hint.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { focusProjectNameScript } from '#routes/projects_.new/focus-project-name-script.js';
import { reportProjectCreationFailure } from '#lib/project-creation-failure-reporting.js';

const homeLocationLabel = projectLocationFullLabel(projectLocationDescriptor({ kind: 'home' }));

export const meta: MetaFunction = () => [{ title: 'New project · Tau' }];

/** A form field's drawn height at phone width: the `control` size of the form's actions (Rule 2, OP1). */
const formFieldClass = 'max-md:h-(--control-size)';

export const handle: Handle = {
  // Nested under `/projects`, so the phone bar shows "‹ Projects".
  title: 'New project',
};

// Reusable component for kernel details content
function KernelDetailsContent({ kernelId }: { readonly kernelId: KernelProvider }): React.JSX.Element {
  const selectedOption = getKernelOption(kernelId);
  return (
    <div className='space-y-4'>
      <KernelCommercialBadge kernelId={kernelId} />
      <p className='text-sm leading-relaxed text-muted-foreground'>{selectedOption.longDescription}</p>

      <div className='space-y-3'>
        <Badge variant='default' className='text-xs font-medium'>
          Best for: {selectedOption.recommended}
        </Badge>

        <div className='space-y-2'>
          <Heading level={4} variant='label'>
            Tags:
          </Heading>
          <div className='flex flex-wrap gap-1'>
            {selectedOption.tags.map((tag) => (
              <Badge key={tag} variant='secondary' className='text-xs'>
                {tag}
              </Badge>
            ))}
          </div>
        </div>

        <div className='space-y-2'>
          <Heading level={4} variant='label'>
            Key Features:
          </Heading>
          <ul className='space-y-1 text-sm text-muted-foreground'>
            {selectedOption.features.map((feature) => (
              <li key={feature} className='flex items-center gap-2'>
                <div className='size-1.5 shrink-0 rounded-full bg-muted-foreground' />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

// Custom hook for project creation logic
/*
 * Desktop starts in the code-oriented Workbench lane. A phone starts on the chat over the empty stage (WB-10), never on
 * the Editor: that surface is the dockview workbench, which a phone loads only when a file is opened there, so opening
 * the new project paints the phone layout without it (D13, T8).
 */
const newProjectDesktopLayout = { workbenchOpen: true, compactAuxiliary: 'workbench' } as const;
const newProjectPhoneTab = 'chat';

function useProjectCreation() {
  const navigate = useNavigate();
  const [isCreating, setIsCreating] = useState(false);
  const projectManager = useProjectManager();

  const createProject = useCallback(
    async (projectData: {
      name: string;
      description: string;
      kernel: KernelProvider;
      location: ProjectCreationLocation;
    }) => {
      setIsCreating(true);
      try {
        const selectedOption = getKernelOption(projectData.kernel);

        const createProject = await projectManager.createProject({
          project: {
            name: projectData.name.trim(),
            description: projectData.description.trim(),
            tags: [],
            assets: {
              main: {
                entryPath: selectedOption.mainFile,
              },
            },
          },
          files: {
            [selectedOption.mainFile]: {
              content: encodeTextFile(selectedOption.emptyCode),
            },
          },
          chatName: 'Initial design',
          location: projectData.location,
          editorState: {
            panelState: {
              desktopLayout: newProjectDesktopLayout,
              mobileActiveTab: newProjectPhoneTab,
            },
          },
        });

        const url = projectUrl(createProject.slugs);
        /* The workspace frame draws a project's lanes from its hint until the live layout takes over (A15b). A new
         * project has none, so the frame would draw the default lanes: at a compact width the chat lane and its
         * composer box, which the live layout then replaces with the Workbench, taking a draft typed there out of
         * sight. The frame draws the lanes the project opens with instead. On a phone it draws the sheet the project
         * opens on (Chat, with the composer box), not the default's closed sheet. */
        const hintKey = frameHintKey(url);
        if (hintKey !== undefined) {
          writeWideFrameHint(hintKey, { ...defaultWideFrameHint, ...newProjectDesktopLayout });
          writePhoneFrameHint(hintKey, newProjectPhoneTab);
        }
        await navigate(url);
      } catch (error) {
        setIsCreating(false);
        console.error('Failed to create project:', error);
        throw error;
      }
    },
    [projectManager, navigate],
  );

  return { createProject, isCreating };
}

export default function ProjectsNew(): React.JSX.Element {
  const navigate = useNavigate();
  const { createProject, isCreating } = useProjectCreation();
  const location = useProjectCreationLocation();
  const presentLocationError = useProjectCreationLocationError();

  /* No Auto here: there is no prompt to route on, so the remembered kernel when concrete, else replicad (E5). */
  const { newProjectKernel: kernel, setKernel: setSelectedKernel } = useKernel();
  const [projectName, setProjectName] = useState('');
  const [projectDescription, setProjectDescription] = useState('');

  // Hydration preserves native field values; adopt edits made before React could receive their input events.
  const adoptProjectName = useCallback<RefCallback<HTMLInputElement>>((input) => {
    if (input) {
      setProjectName(input.value);
    }
  }, []);
  const adoptProjectDescription = useCallback<RefCallback<HTMLInputElement>>((input) => {
    if (input) {
      setProjectDescription(input.value);
    }
  }, []);

  const handleCreateProject = useCallback(async () => {
    if (location.phase !== 'ready') {
      return;
    }
    try {
      await createProject({
        name: projectName,
        description: projectDescription,
        kernel,
        location: location.value,
      });
    } catch (error) {
      if (presentLocationError(error)) {
        if (location.hasWebAccessCapability) {
          await location.refresh();
        }
        return;
      }
      reportProjectCreationFailure(error);
      toast.error('Failed to create project. Please try again.');
    }
  }, [createProject, kernel, location, presentLocationError, projectDescription, projectName]);

  const handleCancel = useCallback(() => {
    void navigate('/');
  }, [navigate]);

  const isCreateButtonDisabled = !projectName.trim() || isCreating || !location.canCreate;

  // Add keyboard shortcut for Enter to submit
  const { formattedKeyCombination } = useKeybinding(
    { key: 'Enter' },
    useCallback(() => {
      if (isCreateButtonDisabled) {
        toast.error('Please fill in all fields.');
      } else {
        void handleCreateProject();
      }
    }, [isCreateButtonDisabled, handleCreateProject]),
  );

  return (
    <PageContent className='flex flex-col gap-4'>
      {/* T28, OP1: a form on the page's chrome; its fields and actions are the 36px control size at phone width. */}
      <ControlSurface surface='chrome'>
        <PageHeader title='New project' />

        <div>
          <Card className='flex flex-col bg-sidebar/70'>
            <CardContent className='shrink-0 space-y-4 border-b pb-6'>
              <div className='flex flex-col gap-4'>
                <div className='flex-1 space-y-2'>
                  <Label htmlFor='project-name'>Project Name *</Label>
                  {/* The field's tap host: under a coarse pointer it reaches 6px above and below, to 44 (Rule 1). */}
                  <InputHost className='touch-reach-y-1.5'>
                    <Input
                      autoFocus
                      autoComplete='off'
                      id='project-name'
                      ref={adoptProjectName}
                      value={projectName}
                      placeholder='Enter your project name…'
                      className={formFieldClass}
                      maxLength={100}
                      onChange={(event) => {
                        setProjectName(event.target.value);
                      }}
                    />
                  </InputHost>
                </div>
                <script
                  // oxlint-disable-next-line react/no-danger -- Fixed source with no interpolated input; focuses the name field as soon as it is parsed.
                  dangerouslySetInnerHTML={{ __html: focusProjectNameScript }}
                />
                <div className='flex-1 space-y-2'>
                  <Label htmlFor='project-description'>Description (optional)</Label>
                  {/* The field's tap host: under a coarse pointer it reaches 6px above and below, to 44 (Rule 1). */}
                  <InputHost className='touch-reach-y-1.5'>
                    <Input
                      id='project-description'
                      ref={adoptProjectDescription}
                      value={projectDescription}
                      placeholder="Describe what you're building…"
                      className={formFieldClass}
                      maxLength={500}
                      onChange={(event) => {
                        setProjectDescription(event.target.value);
                      }}
                    />
                  </InputHost>
                </div>
              </div>
              <div className='space-y-2'>
                <Label>Location</Label>
                {location.shouldShowPicker ? (
                  <WorkspaceSelector state={location} variant='field' />
                ) : (
                  <p className='text-sm'>{homeLocationLabel}</p>
                )}
                {isDesktopTarget() ? undefined : (
                  <p className='text-xs text-muted-foreground'>
                    Browser storage can be cleared or evicted. Export important work.
                  </p>
                )}
              </div>
            </CardContent>

            <CardHeader className='shrink-0 text-sm'>
              <CardTitle variant='label'>Choose CAD Kernel *</CardTitle>
              <CardDescription>Select the technology that best fits your project needs</CardDescription>
            </CardHeader>
            <CardContent>
              {/* Mobile Accordion Layout */}
              <div className='block rounded-lg border border-border bg-card md:hidden'>
                <RadioGroup
                  value={kernel}
                  onValueChange={(value) => {
                    setSelectedKernel(value as KernelProvider);
                  }}
                >
                  <Accordion
                    type='single'
                    value={kernel}
                    onValueChange={(value) => {
                      if (value) {
                        setSelectedKernel(value as KernelProvider);
                      }
                    }}
                  >
                    {availableKernelConfigurations().map((option) => (
                      <AccordionItem
                        key={option.id}
                        value={option.id}
                        className={cn(
                          'border-b border-border last:border-b-0 transition-all',
                          kernel === option.id && 'bg-accent',
                        )}
                      >
                        <div
                          className='flex cursor-action items-start gap-3 p-4 transition-colors hover:bg-accent'
                          onClick={() => {
                            setSelectedKernel(option.id);
                          }}
                        >
                          <RadioGroupItem
                            value={option.id}
                            aria-label={option.name}
                            id={`mobile-${option.id}`}
                            className='mt-1'
                          />
                          <div className='min-w-0 flex-1'>
                            <AccordionTrigger
                              className={cn(
                                'flex h-auto w-full items-start justify-between gap-3 border-0 p-0 text-left transition-all hover:no-underline',
                                'bg-transparent hover:bg-transparent data-[state=open]:bg-transparent',
                              )}
                            >
                              <div className='flex min-w-0 flex-1 items-start gap-3'>
                                <SvgIcon id={option.id} className='mt-0.5 size-6 shrink-0' />
                                <div className='flex w-full min-w-0 flex-col gap-1'>
                                  <div className='flex w-full flex-wrap items-start justify-between gap-2'>
                                    <span className='flex items-center gap-1.5 text-sm font-medium'>
                                      {option.name}
                                      <KernelCommercialBadge kernelId={option.id} />
                                    </span>
                                    <span className='font-mono text-xs text-muted-foreground'>
                                      {option.backendProvider}
                                    </span>
                                  </div>
                                  <span className='text-xs leading-relaxed text-muted-foreground'>
                                    {option.description}
                                  </span>
                                </div>
                              </div>
                            </AccordionTrigger>
                          </div>
                        </div>
                        <AccordionContent className='px-4 pb-4'>
                          <KernelDetailsContent kernelId={option.id} />
                        </AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                </RadioGroup>
              </div>

              {/* Desktop: a document page (D4.2); the two columns keep a bounded height and scroll on their own */}
              <div className='hidden md:flex md:h-[min(36rem,70dvh)] md:gap-6'>
                <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card md:basis-1/2'>
                  <div className='min-h-0 flex-1 scroll-shadows-y overflow-y-auto'>
                    <RadioGroup
                      value={kernel}
                      className='gap-0'
                      onValueChange={(value) => {
                        setSelectedKernel(value as KernelProvider);
                      }}
                    >
                      {availableKernelConfigurations().map((option) => (
                        <Label
                          key={option.id}
                          htmlFor={`kernel-${option.id}`}
                          className={cn(
                            'flex h-auto cursor-action items-start justify-start gap-3 border-b border-border p-4 text-left transition-all last:border-b-0 hover:bg-accent',
                            kernel === option.id && 'bg-accent',
                          )}
                          onClick={() => {
                            setSelectedKernel(option.id);
                          }}
                        >
                          <RadioGroupItem
                            value={option.id}
                            aria-label={option.name}
                            id={`kernel-${option.id}`}
                            className='mt-1'
                          />
                          <SvgIcon id={option.id} className='mt-0.5 size-6 shrink-0' />
                          <div className='flex w-full min-w-0 flex-col gap-1'>
                            <div className='flex w-full items-start justify-between gap-2'>
                              <span className='flex items-center gap-1.5 text-sm font-medium'>
                                {option.name}
                                <KernelCommercialBadge kernelId={option.id} />
                              </span>
                              <span className='font-mono text-xs text-muted-foreground'>{option.backendProvider}</span>
                            </div>
                            <span className='text-xs leading-relaxed text-muted-foreground'>{option.description}</span>
                          </div>
                        </Label>
                      ))}
                    </RadioGroup>
                  </div>
                </div>

                <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto rounded-lg border border-border bg-card p-6 md:basis-1/2'>
                  <KernelDetailsContent kernelId={kernel} />
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Stacked below `sm`, 8px apart, each reaching 44px across the gap. */}
        <div className='flex shrink-0 flex-col touch-gap-y-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-between sm:gap-4'>
          <Button variant='outline' disabled={isCreating} onClick={handleCancel}>
            Cancel
          </Button>
          <Button disabled={isCreateButtonDisabled} className='min-w-30' onClick={handleCreateProject}>
            {isCreating ? 'Creating…' : `Create Project ${formattedKeyCombination}`}
          </Button>
        </div>
      </ControlSurface>
    </PageContent>
  );
}
