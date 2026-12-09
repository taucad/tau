// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import { ChatActivityGroup, ChatActivityRow } from '@taucad/chat-ui/components/chat-activity-group';
import type { toolName } from '@taucad/chat/constants';
import {
  ChatMessageToolInstallPackages,
  packagesReading,
} from '#routes/w.$workspace.$project/chat-message-tool-install-packages.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, action }: { readonly errorText: string; readonly action?: string }) => (
    <div role='alert'>
      {action}: {errorText}
    </div>
  ),
}));

type InstallPackagesInvocation = ToolInvocation<typeof toolName.installPackages>;

afterEach(cleanup);

describe('ChatMessageToolInstallPackages', () => {
  it('should fold an install with no issues and disclose the locked packages by keyboard', async () => {
    const part: InstallPackagesInvocation = {
      toolCallId: 'install-1',
      state: 'output-available',
      input: { add: { alea: '^1.0.1', 'simplex-noise': '^4.0.3' } },
      output: {
        manifestChanged: true,
        lockChanged: true,
        packages: [
          { name: 'alea', version: '1.0.1', path: 'node_modules/alea' },
          { name: 'simplex-noise', version: '4.0.3', path: 'node_modules/simplex-noise' },
        ],
        issues: [],
      },
    };
    render(<ChatMessageToolInstallPackages part={admittedForTest(admittedForTest(part))} />);

    const toggle = screen.getByRole('button', { name: 'Added 2 packages' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await userEvent.keyboard('{Enter}');

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('simplex-noise').parentElement).toHaveTextContent('simplex-noise 4.0.3');
    expect(screen.getByText('simplex-noise').parentElement).toHaveClass('font-mono');
  });

  const refusalMessage = "No published version of 'simplex-noise' matches '^9.0.0'. Change the range in package.json.";
  const refusal: InstallPackagesInvocation = {
    toolCallId: 'install-1',
    state: 'output-available',
    input: { add: { 'simplex-noise': '^9.0.0' } },
    output: {
      manifestChanged: false,
      lockChanged: false,
      packages: [],
      issues: [{ code: 'no-matching-version', name: 'simplex-noise', message: refusalMessage }],
    },
  };

  it('should open on a refusal outside a transcript, where the report answers the Install press', () => {
    render(<ChatMessageToolInstallPackages part={admittedForTest(admittedForTest(refusal))} />);

    expect(screen.getByRole('button', { name: 'Couldn’t add simplex-noise · no matching version' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText(refusalMessage)).toBeVisible();
  });

  it('should name a refusal on its closed transcript row and show its recovery message once opened', async () => {
    const user = userEvent.setup();
    render(
      <ChatActivityGroup summary='Installed packages'>
        <ChatActivityRow>
          <ChatMessageToolInstallPackages part={admittedForTest(admittedForTest(refusal))} />
        </ChatActivityRow>
      </ChatActivityGroup>,
    );

    await user.click(screen.getByRole('button', { name: 'Installed packages' }));
    const trigger = screen.getByRole('button', { name: 'Couldn’t add simplex-noise · no matching version' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(screen.getByText(refusalMessage)).toBeVisible();
  });

  it('should show the active verb while installing', () => {
    render(
      <ChatMessageToolInstallPackages
        part={admittedForTest(admittedForTest({ toolCallId: 'install-1', state: 'input-available', input: {} }))}
      />,
    );
    expect(screen.getByText('Installing')).toBeVisible();
    expect(screen.getByText('packages…')).toBeVisible();
  });

  it('should hand a failure to the shared tool error with what it tried', () => {
    render(
      <ChatMessageToolInstallPackages
        part={admittedForTest(
          admittedForTest({
            toolCallId: 'install-1',
            state: 'output-error',
            input: { remove: ['left-pad'] },
            errorText: 'EROFS',
          }),
        )}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('remove left-pad: EROFS');
  });

  it('should say a removal plainly, and not open when there is nothing to show', () => {
    render(
      <ChatMessageToolInstallPackages
        part={admittedForTest({
          toolCallId: 'install-1',
          state: 'output-available',
          input: { remove: ['simplex-noise'] },
          output: { manifestChanged: true, lockChanged: true, packages: [], issues: [] },
        })}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Removed').parentElement).toHaveTextContent('Removed simplex-noise');
  });

  it('should say what is being added while it is added', () => {
    render(
      <ChatMessageToolInstallPackages
        part={admittedForTest({
          toolCallId: 'install-1',
          state: 'input-available',
          input: { add: { 'left-pad': '^1.3.0' } },
        })}
      />,
    );
    expect(screen.getByText('Adding').parentElement).toHaveTextContent('Adding left-pad…');
  });

  it('should count the packages past the first eight outside the list', async () => {
    const packages = Array.from({ length: 11 }, (_, index) => ({
      name: `pkg-${String(index)}`,
      version: '1.0.0',
      path: `node_modules/pkg-${String(index)}`,
    }));
    render(
      <ChatMessageToolInstallPackages
        part={admittedForTest({
          toolCallId: 'install-1',
          state: 'output-available',
          input: {},
          output: { manifestChanged: false, lockChanged: true, packages, issues: [] },
        })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Installed 11 packages' }));
    expect(screen.queryByText('pkg-8')).toBeNull();
    const more = screen.getByRole('button', { name: 'Show 3 more' });
    expect(more).toBeVisible();
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector(`[id="${more.getAttribute('aria-controls')!}"]`)).toHaveTextContent('pkg-7');

    await userEvent.click(more);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('pkg-10')).toBeVisible();
  });

  /* M1: what the call changed comes first, then the lock's other packages behind "Show N unchanged". */
  it('should list the issues, then the named packages with what happened, then the unchanged ones behind a control', async () => {
    const user = userEvent.setup();
    const unchanged = Array.from({ length: 11 }, (_, index) => ({
      name: `dep-${String(index)}`,
      version: '1.0.0',
      path: `node_modules/dep-${String(index)}`,
    }));
    render(
      <ChatMessageToolInstallPackages
        part={admittedForTest({
          toolCallId: 'install-1',
          state: 'output-available',
          input: { add: { 'simplex-noise': '^4.0.3' }, remove: ['left-pad'] },
          output: {
            manifestChanged: true,
            lockChanged: true,
            packages: [
              ...unchanged.slice(0, 5),
              { name: 'simplex-noise', version: '4.0.3', path: 'node_modules/simplex-noise' },
              ...unchanged.slice(5),
            ],
            issues: [{ code: 'install-script-skipped', name: 'simplex-noise', message: 'Install script was not run.' }],
          },
        })}
      />,
    );
    /* Outside a transcript a report with issues opens on its own. */
    expect(screen.getByRole('button', { name: /^Added simplex-noise 4\.0\.3/u })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    const rows = (): string[] =>
      [...document.querySelectorAll('[data-slot="tool-capped-list"] > div > div')].map((row) => row.textContent);
    expect(rows()).toEqual(['Install script was not run.', 'simplex-noise 4.0.3 · added', 'left-pad · removed']);
    await user.click(screen.getByRole('button', { name: 'Show 11 unchanged' }));
    expect(rows()).toHaveLength(14);
    expect(rows()[3]).toBe('dep-0 1.0.0');
  });

  it('should draw a refusal in the error tone with the failure glyph', () => {
    render(<ChatMessageToolInstallPackages part={admittedForTest(refusal)} />);
    const trigger = screen.getByRole('button', { name: 'Couldn’t add simplex-noise · no matching version' });
    expect(trigger.querySelector('svg[data-tone="error"]')).toHaveClass('lucide-circle-x');
    expect(screen.queryByText(/· added/u)).toBeNull();
  });
});

describe('packagesReading', () => {
  it('should name the locked version of a single added package', () => {
    expect(
      packagesReading(
        { add: { 'simplex-noise': '^4.0.3' } },
        {
          manifestChanged: true,
          lockChanged: true,
          packages: [{ name: 'simplex-noise', version: '4.0.3', path: 'node_modules/simplex-noise' }],
          issues: [],
        },
      ),
    ).toEqual({ verb: 'Added', detail: 'simplex-noise 4.0.3', isRefused: false });
  });

  it('should read an add that left package.json as it was, with a skipped install script, as added', () => {
    expect(
      packagesReading(
        { add: { sharp: '^0.33.0' } },
        {
          manifestChanged: false,
          lockChanged: false,
          packages: [{ name: 'sharp', version: '0.33.5', path: 'node_modules/sharp' }],
          issues: [{ code: 'install-script-skipped', name: 'sharp', message: 'Install script was not run.' }],
        },
      ),
    ).toEqual({ verb: 'Added', detail: 'sharp 0.33.5 · 1 issue', isRefused: false });
  });

  it('should name the blocking issue of a refusal, not a warning beside it', () => {
    expect(
      packagesReading(
        { add: { sharp: '^9.0.0' } },
        {
          manifestChanged: false,
          lockChanged: false,
          packages: [],
          issues: [
            { code: 'install-script-skipped', name: 'sharp', message: 'Install script was not run.' },
            { code: 'no-matching-version', name: 'sharp', message: 'No version matches ^9.0.0.' },
          ],
        },
      ),
    ).toEqual({ verb: 'Couldn’t', detail: 'add sharp · no matching version', isRefused: true });
  });

  it('should say there was nothing to install', () => {
    expect(packagesReading({}, { manifestChanged: false, lockChanged: false, packages: [], issues: [] }).verb).toBe(
      'No packages to install',
    );
  });
});
