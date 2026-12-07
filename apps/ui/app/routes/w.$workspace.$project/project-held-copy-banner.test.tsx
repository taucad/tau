/**
 * The held copy's line (project identity W9, OQ1 option B): a copy made outside Tau stays held from the cloud until the
 * person chooses **Keep in sync** or **Make a separate project**, and the line stays until then.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => ({ makeSeparateProject }) }));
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

describe('ProjectHeldCopyBanner (project identity W9, OQ1)', () => {
  beforeEach(() => {
    revisionStatusHarness.reset();
    navigate.mockClear();
    focusSend.mockClear();
    makeSeparateProject.mockClear();
    toastError.mockClear();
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
      'Tau Cloud cannot be reached from this window, so this copy stays held. Reload Tau normally, then choose again.';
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
});
