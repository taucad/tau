import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import type { WorkspaceDirectoryRequiredCode } from '@taucad/ui-core/filesystem/workspace-errors';
import type { ProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import { isDesktopTarget } from '@taucad/ui-core/lib/build-target';

export type ProjectLocationDisplay =
  | { readonly kind: 'home' }
  | { readonly kind: 'workspace'; readonly workspaceName?: string }
  | { readonly kind: 'temporary' };

export type ProjectLocationDescriptor = {
  readonly label: string;
  readonly detail: string;
};

export const parseProjectCreationLocation = (value: unknown): ProjectCreationLocation | undefined => {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return undefined;
  }
  if (value.kind === 'home') {
    return { kind: 'home' };
  }
  if (value.kind !== 'workspace' || !('workspaceId' in value)) {
    return undefined;
  }
  /* Every stored choice names a workspace row's id, which every build minted as `wsp_` and 21 letters or digits. */
  const workspaceId = workspaceIdSchema.safeParse(value.workspaceId);
  return workspaceId.success ? { kind: 'workspace', workspaceId: workspaceId.data } : undefined;
};

export const projectCreationLocationsEqual = (left: ProjectCreationLocation, right: ProjectCreationLocation): boolean =>
  left.kind === right.kind && (left.kind === 'home' || left.workspaceId === (right as typeof left).workspaceId);

export const projectLocationDescriptor = (location: ProjectLocationDisplay): ProjectLocationDescriptor => {
  if (location.kind === 'workspace') {
    return { label: location.workspaceName ?? 'Connected folder', detail: 'on your disk' };
  }
  if (location.kind === 'temporary') {
    return { label: 'Temporary', detail: 'cleared when this session ends' };
  }
  /* Desktop's Home is a folder in Tau's app data; the web's lives in browser storage. */
  return { label: 'Home', detail: isDesktopTarget ? 'on your computer' : 'in this browser' };
};

export const projectLocationFullLabel = (descriptor: ProjectLocationDescriptor): string =>
  `${descriptor.label} ${descriptor.detail}`;

export const projectCreationLocationAccessibleName = (descriptor: Pick<ProjectLocationDescriptor, 'label'>): string =>
  `Create in ${descriptor.label}`;

export const projectCreationLocationErrorCopy = (
  code: WorkspaceDirectoryRequiredCode,
): { readonly message: string; readonly actionLabel?: string } => {
  switch (code) {
    case 'permission': {
      return { message: 'Access to this folder is required before creating the project.', actionLabel: 'Grant access' };
    }
    case 'missing':
    case 'disconnected': {
      return {
        message: 'This project location is no longer connected.',
        actionLabel: 'Manage locations',
      };
    }
    case 'unsupported': {
      return { message: 'Home is the only project location available in this browser.' };
    }
  }
};
