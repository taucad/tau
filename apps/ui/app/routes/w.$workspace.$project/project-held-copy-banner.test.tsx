/**
 * The held copy's line (project identity W9, OQ1 option B): a copy made outside Tau stays held from the cloud until the
 * person chooses **Keep in sync** or **Make a separate project**, and the line stays until then.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import { ProjectHeldCopyBanner } from '#routes/w.$workspace.$project/project-held-copy-banner.js';

const routeKey = 'wc_HeldRouteKeyAAAAAAAAA';
const separatedKey = 'wc_SeparatedKeyAAAAAAAAA';
const navigate = vi.fn();
const focusSend = vi.fn();
const makeSeparateProject = vi.fn(async (_routeKey: string, holdRevisions: (proposed: string) => Promise<unknown>) => {
  await holdRevisions('proj_SeparatedAAAAAAAAAAAA');
  return { workingCopyId: separatedKey, projectId: 'proj_SeparatedAAAAAAAAAAAA' };
});
const toastError = vi.fn();
/* W9: what the library reads and records for the copy's copied folder. */
type HeldOffer = {
  choice?: 'keep' | 'separate';
  folder?: { name: string; copies: readonly string[]; projects: number; observed: Readonly<Record<string, number>> };
};
const heldCopyChoice = vi.fn<(routeKey: string) => Promise<HeldOffer>>(async () => ({}));
const recordHeldChoice = vi.fn(
  async (copies: readonly string[], _choice: string, _observed?: Readonly<Record<string, number>>) => [...copies],
);
/* The library's Keep in sync: the revision client releases the hold, then the row drops its mark and choice. */
const keepInSync = vi.fn(async (_routeKey: string, releaseHold: () => Promise<void>) => {
  await releaseHold();
});

vi.mock('#hooks/use-revision-status.js', async () => {
  const harness = await import('#hooks/use-revision-status.test-harness.js');
  return harness.revisionStatusMock();
});
vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown }, selector: (state: unknown) => unknown) =>
    selector(actor.getSnapshot()),
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectId: routeKey,
    projectRef: { getSnapshot: () => ({ context: { project: { name: 'HeatX' } } }) },
  }),
}));
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({ makeSeparateProject, heldCopyChoice, recordHeldChoice, keepInSync }),
}));
vi.mock('#hooks/use-sessions.js', () => ({ useFocus: () => ({ focus: { send: focusSend } }) }));
vi.mock('#hooks/use-project-slug-route.js', () => ({
  useProjectSlugs: () => ({ status: 'resolved', value: { workspaceSlug: 'home', projectSlug: 'heatx-copy' } }),
}));
vi.mock('react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@taucad/ui/components/sonner', () => ({
  toast: {
    error: (message: string): void => {
      toastError(message);
    },
  },
}));

/** The harness's status with no hold: the copy reads free. */
const notHeld = (): typeof revisionStatusHarness.status => {
  const { held: _held, ...free } = revisionStatusHarness.status;
  return free;
};

describe('ProjectHeldCopyBanner (project identity W9, OQ1)', () => {
  beforeEach(() => {
    revisionStatusHarness.reset();
    navigate.mockClear();
    focusSend.mockClear();
    makeSeparateProject.mockClear();
    toastError.mockClear();
    heldCopyChoice.mockReset();
    heldCopyChoice.mockResolvedValue({});
    recordHeldChoice.mockClear();
    keepInSync.mockClear();
  });

  it('should say nothing for a copy that is not held', () => {
    const { container } = render(<ProjectHeldCopyBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('should name the original and say the copy is not backed up while it is held', () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: true };
    render(<ProjectHeldCopyBanner />);

    expect(screen.getByRole('status')).toHaveTextContent('This folder is a copy of HeatX');
    expect(screen.getByRole('status').textContent).toMatch(/not backed up/);
    expect(screen.getByRole('button', { name: 'Keep in sync with HeatX' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make a separate project' })).toBeInTheDocument();
  });

  it('should keep the copy in sync through its revision client', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: true };
    render(<ProjectHeldCopyBanner />);

    fireEvent.click(screen.getByRole('button', { name: 'Keep in sync with HeatX' }));

    await waitFor(() => {
      expect(revisionStatusHarness.choices.keepInSync).toHaveBeenCalledOnce();
    });
    /* Through the library, which drops the row's separation mark and recorded choice once the hold is released. */
    expect(keepInSync).toHaveBeenCalledWith(routeKey, expect.any(Function));
    expect(makeSeparateProject).not.toHaveBeenCalled();
  });

  it('should make a separate project, holding through the revision client, and reopen the copy by its slug', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: true };
    render(<ProjectHeldCopyBanner />);

    fireEvent.click(screen.getByRole('button', { name: 'Make a separate project' }));

    await waitFor(() => {
      expect(focusSend).toHaveBeenCalledWith({ type: 'openRequested', projectId: separatedKey });
    });
    expect(makeSeparateProject).toHaveBeenCalledWith(routeKey, expect.any(Function));
    expect(revisionStatusHarness.choices.separateCopy).toHaveBeenCalledWith('proj_SeparatedAAAAAAAAAAAA');
    /* A project-id address would name the original once the copy leaves it, so the copy reopens at its slug. */
    expect(navigate).toHaveBeenCalledWith('/w/home/heatx-copy', { replace: true });
    expect(revisionStatusHarness.choices.keepInSync).not.toHaveBeenCalled();
  });

  /* W10 review: a choice recorded earlier, read after the person chose here, never overrides what they chose. */
  it('should not apply a recorded Make a separate project that loads after the person chose Keep in sync', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: true };
    const answer = Promise.withResolvers<HeldOffer>();
    heldCopyChoice.mockReturnValue(answer.promise);
    render(<ProjectHeldCopyBanner />);

    fireEvent.click(screen.getByRole('button', { name: 'Keep in sync with HeatX' }));
    await waitFor(() => {
      expect(keepInSync).toHaveBeenCalledOnce();
    });
    await act(async () => {
      answer.resolve({ choice: 'separate' });
      await Promise.resolve();
    });

    expect(makeSeparateProject).not.toHaveBeenCalled();
    expect(revisionStatusHarness.choices.separateCopy).not.toHaveBeenCalled();
  });

  it('should say so when a choice fails, and offer both choices again', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: true };
    revisionStatusHarness.choices.keepInSync.mockRejectedValueOnce(new Error('busy'));
    render(<ProjectHeldCopyBanner />);

    fireEvent.click(screen.getByRole('button', { name: 'Keep in sync with HeatX' }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Could not keep this copy in sync with HeatX');
    });
    expect(screen.getByRole('button', { name: 'Make a separate project' })).toBeEnabled();
  });

  it('should show the host’s own words when Keep in sync is refused because the cloud cannot be named (W9)', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: true };
    const message =
      'The cloud can’t be reached from this window, so this copy stays held. Reload Tau normally, then choose again.';
    revisionStatusHarness.choices.keepInSync.mockRejectedValueOnce(
      Object.assign(new Error(message), { code: 'CLOUD_UNNAMED' }),
    );
    render(<ProjectHeldCopyBanner />);

    fireEvent.click(screen.getByRole('button', { name: 'Keep in sync with HeatX' }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(message);
    });
    expect(screen.getByRole('button', { name: 'Keep in sync with HeatX' })).toBeEnabled();
  });

  describe('one choice for a copied folder (W9, OQ1 option B)', () => {
    const copies = [routeKey, 'wc_SecondCopyAAAAAAAAAAAA', 'wc_ThirdCopyAAAAAAAAAAAAA'];
    const folder = { name: 'Projects (copy)', copies, projects: 1, observed: { [copies[0]!]: 2 } };
    const folderToggle = 'Apply to all 3 copies in Projects (copy)';

    it('should offer the choice for all held copies of the folder, and none for a copy alone in its folder', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({ folder });
      const { unmount } = render(<ProjectHeldCopyBanner />);

      expect(await screen.findByRole('checkbox', { name: folderToggle })).not.toBeChecked();
      expect(heldCopyChoice).toHaveBeenCalledWith(routeKey);
      unmount();

      heldCopyChoice.mockResolvedValue({});
      render(<ProjectHeldCopyBanner />);
      await waitFor(() => {
        expect(heldCopyChoice).toHaveBeenCalledTimes(2);
      });
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('should record Keep in sync on the three held copies and apply it to this copy now', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({ folder });
      render(<ProjectHeldCopyBanner />);

      fireEvent.click(await screen.findByRole('checkbox', { name: folderToggle }));
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Keep each in sync with its original',
        }),
      );

      await waitFor(() => {
        expect(keepInSync).toHaveBeenCalledWith(routeKey, expect.any(Function));
      });
      /* With the hold tokens the copies were offered with, so a copy whose hold ended since is skipped (W9 review). */
      expect(recordHeldChoice).toHaveBeenCalledWith(copies, 'keep', folder.observed);
      expect(recordHeldChoice.mock.invocationCallOrder[0]).toBeLessThan(
        revisionStatusHarness.choices.keepInSync.mock.invocationCallOrder[0]!,
      );
      expect(revisionStatusHarness.choices.keepInSync).toHaveBeenCalledOnce();
      expect(makeSeparateProject).not.toHaveBeenCalled();
    });

    it('should record Make a separate project on the folder’s held copies and separate this copy now', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({ folder });
      render(<ProjectHeldCopyBanner />);

      fireEvent.click(await screen.findByRole('checkbox', { name: folderToggle }));
      fireEvent.click(screen.getByRole('button', { name: 'Make a separate project' }));

      await waitFor(() => {
        expect(focusSend).toHaveBeenCalledWith({
          type: 'openRequested',
          projectId: separatedKey,
        });
      });
      expect(recordHeldChoice).toHaveBeenCalledWith(copies, 'separate', folder.observed);
      expect(makeSeparateProject).toHaveBeenCalledOnce();
      expect(revisionStatusHarness.choices.keepInSync).not.toHaveBeenCalled();
    });

    it('should apply a choice recorded for its folder when the copy opens held, once, and clear it', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({ choice: 'keep', folder });
      const { rerender } = render(<ProjectHeldCopyBanner />);

      await waitFor(() => {
        expect(keepInSync).toHaveBeenCalledWith(routeKey, expect.any(Function));
      });
      rerender(<ProjectHeldCopyBanner />);
      expect(revisionStatusHarness.choices.keepInSync).toHaveBeenCalledOnce();
      expect(recordHeldChoice).not.toHaveBeenCalled();
    });

    it('should give the copy its own new project when the recorded choice is Make a separate project', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({ choice: 'separate' });
      render(<ProjectHeldCopyBanner />);

      await waitFor(() => {
        expect(focusSend).toHaveBeenCalledWith({
          type: 'openRequested',
          projectId: separatedKey,
        });
      });
      expect(makeSeparateProject).toHaveBeenCalledWith(routeKey, expect.any(Function));
      expect(revisionStatusHarness.choices.separateCopy).toHaveBeenCalledOnce();
    });

    it('should apply nothing to a copy that is not held', async () => {
      heldCopyChoice.mockResolvedValue({ choice: 'keep', folder });
      const { container } = render(<ProjectHeldCopyBanner />);

      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      expect(heldCopyChoice).not.toHaveBeenCalled();
      expect(revisionStatusHarness.choices.keepInSync).not.toHaveBeenCalled();
      expect(makeSeparateProject).not.toHaveBeenCalled();
    });

    it('should keep the line and show why when the recorded choice fails, leaving the copy held', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      const message =
        'The cloud can’t be reached from this window, so this copy stays held. Reload Tau normally, then choose again.';
      revisionStatusHarness.choices.keepInSync.mockRejectedValueOnce(
        Object.assign(new Error(message), { code: 'CLOUD_UNNAMED' }),
      );
      heldCopyChoice.mockResolvedValue({ choice: 'keep', folder });
      render(<ProjectHeldCopyBanner />);

      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByRole('status')).toHaveTextContent('This folder is a copy of HeatX');
      expect(screen.getByRole('button', { name: 'Keep in sync with HeatX' })).toBeEnabled();
      /* Not applied, so not cleared: the library clears the row only once the hold was released. */
      expect(keepInSync).toHaveBeenCalledOnce();
      expect(revisionStatusHarness.choices.keepInSync).toHaveBeenCalledOnce();
    });

    it('should say each copy joins its own original, and count the projects, for copies of several (W9 review M2)', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({
        folder: {
          ...folder,
          copies: [...copies, 'wc_FourthAAAAAAAAAAAAAAAA', 'wc_FifthAAAAAAAAAAAAAAAAA'],
          projects: 3,
        },
      });
      render(<ProjectHeldCopyBanner />);

      const toggle = await screen.findByRole('checkbox', {
        name: 'Apply to all 5 copies (3 projects) in Projects (copy)',
      });
      expect(screen.getByRole('button', { name: 'Keep in sync with HeatX' })).toBeInTheDocument();

      fireEvent.click(toggle);

      expect(
        screen.getByRole('button', {
          name: 'Keep each in sync with its original',
        }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Keep in sync with HeatX' })).not.toBeInTheDocument();
    });

    it('should not apply a recorded choice that arrives once the copy is no longer held', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      const answer = Promise.withResolvers<HeldOffer>();
      heldCopyChoice.mockReturnValue(answer.promise);
      const { rerender } = render(<ProjectHeldCopyBanner />);
      await waitFor(() => {
        expect(heldCopyChoice).toHaveBeenCalledOnce();
      });

      /* The offer lands in the same commit as the news that the copy is held no longer. */
      await act(async () => {
        answer.resolve({ choice: 'keep', folder });
        await Promise.resolve();
        revisionStatusHarness.status = notHeld();
        rerender(<ProjectHeldCopyBanner />);
      });

      expect(keepInSync).not.toHaveBeenCalled();
      expect(revisionStatusHarness.choices.keepInSync).not.toHaveBeenCalled();
    });

    it('should apply a recorded choice once per open, though the copy reads held again after reading free', async () => {
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      heldCopyChoice.mockResolvedValue({ choice: 'keep', folder });
      const { rerender } = render(<ProjectHeldCopyBanner />);
      await waitFor(() => {
        expect(keepInSync).toHaveBeenCalledOnce();
      });

      revisionStatusHarness.status = notHeld();
      rerender(<ProjectHeldCopyBanner />);
      revisionStatusHarness.status = {
        ...revisionStatusHarness.status,
        held: true,
      };
      rerender(<ProjectHeldCopyBanner />);
      await waitFor(() => {
        expect(heldCopyChoice).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(keepInSync).toHaveBeenCalledOnce();
      expect(revisionStatusHarness.choices.keepInSync).toHaveBeenCalledOnce();
    });
  });
});
