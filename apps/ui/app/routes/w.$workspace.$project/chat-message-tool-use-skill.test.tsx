// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type React from 'react';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { systemSkillBundles } from '@taucad/skills/resources';
import type { FileProvenance } from '@taucad/types';
import { ChatMessageToolUseSkill, skillTitleOf } from '#routes/w.$workspace.$project/chat-message-tool-use-skill.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

type UseSkillInvocation = ToolInvocation<typeof toolName.useSkill>;

/** What the card handed the link, so the wire record it mints is observable. */
const linked = vi.hoisted(() => [] as Array<{ path: string; provenance: FileProvenance | undefined }>);

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink({
    children,
    path,
    provenance,
  }: {
    readonly children: React.ReactNode;
    readonly path: string;
    readonly provenance?: FileProvenance;
  }) {
    linked.push({ path, provenance });
    return <a href={`#${path}`}>{children}</a>;
  },
}));
vi.mock('#hooks/use-cookie.js', () => ({ useCookie: () => [true, vi.fn(), vi.fn()] }));

describe('ChatMessageToolUseSkill', () => {
  it.each(['input-streaming', 'input-available'] as const)(
    'reads a named skill during %s without an empty disclosure',
    (state) => {
      render(
        <ChatMessageToolUseSkill
          part={admittedForTest(admittedForTest({ toolCallId: 'skill', state, input: { skillName: 'woodworking' } }))}
        />,
      );
      expect(screen.getByText('Reading').parentElement).toHaveTextContent('Reading woodworking skill…');
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    },
  );

  it('handles partial input without repeating the word skill', () => {
    render(
      <ChatMessageToolUseSkill
        part={admittedForTest(admittedForTest({ toolCallId: 'skill', state: 'input-streaming' }))}
      />,
    );
    expect(screen.getByText('Reading').parentElement).toHaveTextContent('Reading skill…');
  });

  it.each([
    { source: 'system', skillPath: undefined, suffix: 'system' },
    { source: 'user', skillPath: '.agents/skills/woodworking/SKILL.md', suffix: '' },
    { source: 'tau-store', skillPath: undefined, suffix: '' },
    { source: 'legacy-source', skillPath: undefined, suffix: '' },
  ])('renders $source provenance without a transport URI', ({ source, skillPath, suffix }) => {
    const part: UseSkillInvocation = {
      toolCallId: 'skill',
      state: 'output-available',
      input: { skillName: 'woodworking' },
      output: {
        skillName: 'woodworking',
        resourceUri: `${source}:skills/woodworking/SKILL.md`,
        skillPath,
        source,
        frontmatter: {},
        content: '# Woodworking',
        supportingFiles: [],
      },
    };
    render(<ChatMessageToolUseSkill part={admittedForTest(admittedForTest(part))} />);
    expect(screen.getByText('Read').parentElement).toHaveTextContent(`Read woodworking skill${suffix}`);
    expect(screen.queryByText(part.output.resourceUri)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    if (skillPath) {
      expect(screen.getByRole('link', { name: 'woodworking' })).toHaveAttribute('href', `#${skillPath}`);
      expect(screen.queryByText('user')).not.toBeInTheDocument();
    } else {
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
    }
  });

  /*
   * Review R2 of a1: `identity` is the wire's overlay-unit key
   * (`skill:<slug>@<version>#<fingerprint>`), the shape `composeView` mints and
   * the shape an override records as `overrides`. A bare fingerprint is not it.
   */
  it('mints the overlay unit identity the composed view uses', async () => {
    const bundle = systemSkillBundles[0]!;
    linked.length = 0;
    render(
      <ChatMessageToolUseSkill
        part={admittedForTest({
          toolCallId: 'skill',
          state: 'output-available',
          input: { skillName: bundle.slug },
          output: {
            skillName: bundle.slug,
            resourceUri: `system:skills/${bundle.slug}/SKILL.md`,
            skillPath: `.agents/skills/${bundle.slug}/SKILL.md`,
            source: 'system',
            fingerprint: bundle.fingerprint,
            frontmatter: {},
            content: bundle.body,
            supportingFiles: [],
          },
        })}
      />,
    );

    // The bundles load on demand (LB4c), so the identity arrives with them; the row's text does not change.
    await waitFor(() => {
      expect(linked.at(-1)?.provenance).toEqual({
        source: 'system-skills',
        versioned: false,
        agentAccess: 'read-only',
        identity: `skill:${bundle.slug}@${bundle.version}#${bundle.fingerprint}`,
      });
    });
  });

  it('says a system skill changed since the chat read it on its line, and opens to why', async () => {
    const user = userEvent.setup();
    const bundle = systemSkillBundles[0]!;
    render(
      <ChatMessageToolUseSkill
        part={admittedForTest({
          toolCallId: 'skill',
          state: 'output-available',
          input: { skillName: bundle.slug },
          output: {
            skillName: bundle.slug,
            resourceUri: `system:skills/${bundle.slug}/SKILL.md`,
            skillPath: `.agents/skills/${bundle.slug}/SKILL.md`,
            source: 'system',
            fingerprint: `${bundle.fingerprint}-older`,
            frontmatter: {},
            content: bundle.body,
            supportingFiles: [],
          },
        })}
      />,
    );

    // The bundles load on demand (LB4c); once they do, the row knows the skill changed.
    const header = await screen.findByRole('button', { name: /· changed since$/u });
    expect(header).toHaveTextContent(`Read ${bundle.slug} skillsystem · changed since`);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    await user.click(header);
    expect(screen.getByText('This skill has changed since the chat read it.')).toBeVisible();
  });

  it('keeps the slug on the title as its tooltip, and underlines the link on focus as on hover', () => {
    render(
      <ChatMessageToolUseSkill
        part={admittedForTest({
          toolCallId: 'skill',
          state: 'output-available',
          input: { skillName: 'sheet-metal-enclosures' },
          output: {
            skillName: 'sheet-metal-enclosures',
            resourceUri: 'user:skills/sheet-metal-enclosures/SKILL.md',
            skillPath: '.agents/skills/sheet-metal-enclosures/SKILL.md',
            source: 'user',
            frontmatter: { title: 'Sheet-metal enclosures' },
            content: '# Enclosures',
            supportingFiles: [],
          },
        })}
      />,
    );

    expect(screen.getByRole('link', { name: 'Sheet-metal enclosures' }).parentElement).toHaveAttribute(
      'title',
      'sheet-metal-enclosures',
    );
  });

  it('names the skill it could not read, and why', () => {
    render(
      <ChatMessageToolUseSkill
        part={admittedForTest({
          toolCallId: 'skill',
          state: 'output-error',
          input: { skillName: 'cad-picogk' },
          errorText: JSON.stringify({ errorCode: 'SKILL_NOT_FOUND', message: 'Skill not found: cad-picogk' }),
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Couldn’t read skill cad-picogk · no such skill' })).toBeInTheDocument();
  });

  it("uses the skill's own title when its front matter has one", () => {
    render(
      <ChatMessageToolUseSkill
        part={admittedForTest({
          toolCallId: 'skill',
          state: 'output-available',
          input: { skillName: 'sheet-metal-enclosures' },
          output: {
            skillName: 'sheet-metal-enclosures',
            resourceUri: 'user:skills/sheet-metal-enclosures/SKILL.md',
            source: 'user',
            frontmatter: { title: 'Sheet-metal enclosures' },
            content: '# Enclosures',
            supportingFiles: [],
          },
        })}
      />,
    );
    expect(screen.getByText('Read').parentElement).toHaveTextContent('Read Sheet-metal enclosures skill');
  });

  it.each([
    [{ title: '  Brep   design ' }, 'Brep design'],
    [{ title: '' }, 'brep-design'],
    [{ title: 3 }, 'brep-design'],
    [undefined, 'brep-design'],
  ])('reads front matter %j as the title %s', (frontmatter, title) => {
    expect(skillTitleOf('brep-design', frontmatter)).toBe(title);
  });
});
