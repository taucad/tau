import { Wrench } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import type { SystemSkillBundle } from '@taucad/skills/resources';
import type { FileProvenance } from '@taucad/types';
import { Badge } from '@taucad/ui/components/badge';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { loadedSystemSkillBundles, subscribeSystemSkillBundles } from '#lib/lazy-skill-resolver.js';

function LoadingSkillRow({ skillName }: { readonly skillName: string }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={Wrench} />
        <ChatToolCardTitle>
          <ChatToolLabel verb='Reading'>
            <ChatToolDescription>{skillName ? `${skillName} skill…` : 'skill…'}</ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

/**
 * The bytes the tool read are the system skill bundle's, so the row links with that
 * provenance: the click opens the read-only tab and reveals the composed row,
 * and the catalog — not this component — owns the word on the badge.
 *
 * `identity` is the overlay unit key `skill:<slug>@<version>#<fingerprint>` the
 * composed view mints for the same bundle, so an override can be keyed on it
 * (a1 review R2); it names the bundle the pane serves today, which the notice
 * below is what flags when the chat read an older one.
 */
const systemSkillProvenance = (
  skillName: string,
  systemSkillBundles: readonly SystemSkillBundle[] | undefined,
): FileProvenance => {
  const bundle = systemSkillBundles?.find((candidate) => candidate.slug === skillName);
  return {
    source: 'system-skills',
    versioned: false,
    agentAccess: 'read-only',
    ...(bundle === undefined ? {} : { identity: `skill:${bundle.slug}@${bundle.version}#${bundle.fingerprint}` }),
  };
};

/** Whether the bundle shipped today differs from the one this chat read. */
const hasBundleChanged = (
  skillName: string,
  fingerprint: string | undefined,
  systemSkillBundles: readonly SystemSkillBundle[] | undefined,
): boolean => {
  if (fingerprint === undefined) {
    return false;
  }
  const current = systemSkillBundles?.find((bundle) => bundle.slug === skillName)?.fingerprint;
  return current !== undefined && current !== fingerprint;
};

const subscribeNothing = (): (() => void) => () => undefined;
const noBundles = (): undefined => undefined;

/**
 * The shipped bundles, which the row imports on demand rather than with the transcript (D4, LB4c).
 *
 * Only a system row subscribes. Until the import lands the row is the one it draws for a skill with no
 * shipped bundle: the same box and words, a link without the overlay identity and no changed-bundle
 * notice. The catalog's first read imports the same chunk, so on an open project it is usually here.
 *
 * @param isSystem - Whether the row is a system skill's.
 * @returns The bundles once imported.
 */
function useSystemSkillBundles(isSystem: boolean): readonly SystemSkillBundle[] | undefined {
  return useSyncExternalStore(
    isSystem ? subscribeSystemSkillBundles : subscribeNothing,
    isSystem ? loadedSystemSkillBundles : noBundles,
    noBundles,
  );
}

/** Longest skill title the header carries before it is cut. */
const skillTitleLimit = 80;

/**
 * The skill's own title, when its front matter gives one; otherwise its name, which is how the catalog lists it.
 *
 * @param skillName - The skill's name.
 * @param frontmatter - The front matter the tool read.
 * @returns The words the header shows for the skill.
 */
export const skillTitleOf = (skillName: string, frontmatter: Readonly<Record<string, unknown>> | undefined): string => {
  const title = frontmatter?.['title'];
  if (typeof title !== 'string') {
    return skillName;
  }
  const folded = title.replaceAll(/\s+/gu, ' ').trim();
  if (folded === '') {
    return skillName;
  }
  return folded.length > skillTitleLimit ? `${folded.slice(0, skillTitleLimit - 1)}…` : folded;
};

function ReadSkillRow({
  skillName,
  title,
  skillPath,
  source,
  fingerprint,
}: {
  readonly skillName: string;
  readonly title: string;
  readonly skillPath?: string;
  readonly source: string;
  readonly fingerprint?: string;
}): React.JSX.Element {
  const isSystem = source === 'system';
  const systemSkillBundles = useSystemSkillBundles(isSystem);
  const hasChanged = isSystem && hasBundleChanged(skillName, fingerprint, systemSkillBundles);
  /* The slug the pending line named stays reachable on the done line, as the title's tooltip. */
  const label = skillPath ? (
    <span title={skillName}>
      <FileLink
        path={skillPath}
        provenance={isSystem ? systemSkillProvenance(skillName, systemSkillBundles) : undefined}
        underline='hover'
        className='focus-visible:underline'
      >
        {title}
      </FileLink>
    </span>
  ) : (
    <span title={skillName}>{title}</span>
  );

  return (
    <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false} isCollapsible={hasChanged}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={Wrench} />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb='Read'
            target={
              <>
                {label}
                {' skill'}
                {isSystem && (
                  <Badge variant='secondary' className='ml-1.5 px-1.5 py-0 font-normal'>
                    system
                  </Badge>
                )}
              </>
            }
            targetText={`${title} skill`}
            outcome={hasChanged ? 'changed since' : undefined}
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasChanged ? (
        <ChatToolCardContent>
          <ChatToolCardBody>
            <ChatToolProse text='This skill has changed since the chat read it.' />
          </ChatToolCardBody>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

export function ChatMessageToolUseSkill({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.useSkill>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <LoadingSkillRow skillName={part.input?.skillName ?? ''} />;
    }

    case 'output-available': {
      return (
        <ReadSkillRow
          skillName={part.output.skillName}
          title={skillTitleOf(part.output.skillName, part.output.frontmatter)}
          skillPath={part.output.skillPath}
          source={part.output.source}
          fingerprint={part.output.fingerprint}
        />
      );
    }

    case 'output-error': {
      const skillName = part.input?.skillName.trim() ?? '';
      return (
        <ChatToolError
          errorText={part.errorText}
          action={skillName === '' ? 'read a skill' : `read skill ${skillName}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.useSkill} state: ${part.state}`);
    }
  }
}
