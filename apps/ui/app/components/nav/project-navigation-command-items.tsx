import { Folder, MessageSquare } from 'lucide-react';
import { useMemo } from 'react';
import { CommandPaletteThumbnail, useCommandPaletteItems } from '#components/layout/command-palette.js';
import type { CommandPaletteItem } from '#components/layout/command-palette.js';
import { useAllChats } from '#hooks/use-all-chats.js';
import { useProjects } from '#hooks/use-projects.js';
import { useProjectThumbnail } from '#hooks/use-project-thumbnail.js';
import { hostChatIdOf } from '#services/agent-chat-id.js';
import { formatRelativeTime } from '@taucad/ui-core/utils/date.utils';
import { projectChatUrl, projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { compareChatsByRecency } from '@taucad/chat-ui/utils/chat-recency.utils';

type NavigableProject = ProjectListItem & { slugs: NonNullable<ProjectListItem['slugs']> };

const hasSlugs = (project: ProjectListItem): project is NavigableProject => project.slugs !== undefined;

function ProjectThumbnail({ projectId }: { readonly projectId: WorkingCopyId }): React.JSX.Element {
  const thumbnail = useProjectThumbnail(projectId);
  useCommandPaletteItems(
    `thumbnail-health-${projectId}`,
    () =>
      thumbnail.status === 'error' || thumbnail.status === 'closed'
        ? [
            {
              id: `retry-thumbnail-${projectId}`,
              label: 'Retry project thumbnail',
              detail: thumbnail.error,
              group: 'Projects',
              icon: <Folder aria-hidden />,
              action: thumbnail.refresh,
            },
          ]
        : [],
    [projectId, thumbnail.status, thumbnail.error, thumbnail.refresh],
  );
  return (
    <span title={thumbnail.error}>
      <CommandPaletteThumbnail src={thumbnail.url} fallback={<Folder aria-hidden />} />
    </span>
  );
}

/** Registers every navigable project and non-deleted chat with global search. */
export function ProjectNavigationCommandItems(): undefined {
  const { projects, error: projectError, retry: retryProjects } = useProjects();
  const { chats, error: chatError, retry: retryChats } = useAllChats();
  const navigableProjects = useMemo(
    () =>
      projects
        .filter((project) => hasSlugs(project))
        .sort((left, right) => right.lastActivityAt - left.lastActivityAt || left.id.localeCompare(right.id)),
    [projects],
  );
  /* A chat opens in the copy that holds it: the all-chats read names each chat's working copy, which is a row's key.
   * Its record's `resourceId` names only the project, which two copies share (project identity, audit row 24). */
  const projectsByWorkingCopy = useMemo(
    () => new Map<WorkingCopyId, NavigableProject>(navigableProjects.map((project) => [project.id, project])),
    [navigableProjects],
  );

  useCommandPaletteItems(
    'project-navigation',
    (): CommandPaletteItem[] => [
      ...(projectError
        ? [
            {
              id: 'retry-project-observation',
              label: 'Retry project updates',
              detail: projectError.message,
              group: 'Projects',
              isRecovery: true,
              icon: <Folder aria-hidden />,
              action: () => {
                void retryProjects();
              },
            },
          ]
        : []),
      ...(chatError
        ? [
            {
              id: 'retry-chat-observation',
              label: 'Retry chat updates',
              detail: chatError.message,
              group: 'Chats',
              isRecovery: true,
              icon: <MessageSquare aria-hidden />,
              action: () => {
                void retryChats();
              },
            },
          ]
        : []),
      ...navigableProjects.map((project) => ({
        id: `project-${project.id}`,
        label: project.name,
        // The description stays searchable without taking a row; the slug path and recency tell same-named projects apart.
        searchValue: `${project.name} ${project.description}`,
        detail: `${project.slugs.workspaceSlug}/${project.slugs.projectSlug} · ${formatRelativeTime(project.lastActivityAt)}`,
        group: 'Projects',
        icon: <ProjectThumbnail projectId={project.id} />,
        link: projectUrl(project.slugs),
        // The phone search sheet lists projects at rest, most recent first (OP95).
        isRecent: true,
      })),
      ...[...chats]
        .sort((left, right) => compareChatsByRecency(left.chat, right.chat))
        .flatMap(({ workingCopyId, chat }): CommandPaletteItem[] => {
          const project = projectsByWorkingCopy.get(workingCopyId);
          /* A chat stored under an id the host refuses cannot be opened, so the palette does not offer it. */
          const chatId = hostChatIdOf(chat.id);
          if (!project?.slugs || chatId === undefined) {
            return [];
          }
          return [
            {
              /* Two copies of one project hold the same chat ids: the copy keeps each destination's id its own. */
              id: `chat-${workingCopyId}-${chat.id}`,
              label: chat.name,
              searchValue: `${chat.name} ${project.name}`,
              group: 'Chats',
              icon: <MessageSquare aria-hidden />,
              link: projectChatUrl(project.slugs, chatId),
            },
          ];
        }),
    ],
    [chats, navigableProjects, projectsByWorkingCopy, projectError, chatError, retryProjects, retryChats],
  );

  return undefined;
}
