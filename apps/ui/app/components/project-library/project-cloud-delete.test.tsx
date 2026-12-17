// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DropdownMenuItem } from '@taucad/ui/components/dropdown-menu';
import { ProjectActionMenu } from '#components/project-library/project-cloud-delete.js';
import { CloudProjectCard, OpenCloudProjectButton } from '#routes/projects_/cloud-projects.js';
import type { CloudProject } from '#hooks/use-cloud-projects.js';
import { setRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const cloudOnlyProject = projectIdSchema.parse('proj_cloudonly000000000000');

// eslint-disable-next-line @typescript-eslint/naming-convention -- Deployment environment keys.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test' } }));
vi.mock('#hooks/use-cloud-project-preview.js', () => ({
  useCloudProjectPreview: () => ({ url: undefined, isLoading: false, isFailed: false, retry: vi.fn() }),
}));
vi.mock('#hooks/use-resolved-auth.js', () => ({ useResolvedAuth: () => 'authed' }));
vi.mock('#cloud/commercial-features.js', () => ({
  useCommercialFeatures: () => ({ isResolved: true, canSyncFiles: true }),
}));
const cloud: CloudProject = {
  id: cloudOnlyProject,
  name: 'Bracket',
  role: 'owner',
  canDeleteCloud: true,
  cloudState: 'active',
};
const clients: QueryClient[] = [];
const renderMenu = (project: CloudProject = cloud, isCloudOnly = true) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <ProjectActionMenu name={project.name} cloud={project} isCloudOnly={isCloudOnly}>
        {isCloudOnly ? null : <DropdownMenuItem>Restore</DropdownMenuItem>}
      </ProjectActionMenu>
    </QueryClientProvider>,
  );
};
beforeEach(() => {
  localStorage.clear();
  setRevisionSessionUser({ id: testUserId('owner'), name: 'Owner' });
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) {
    client.clear();
  }
  vi.unstubAllGlobals();
  setRevisionSessionUser(undefined);
});

describe('cloud deletion menu', () => {
  it.each([undefined, false])('should hide deletion when explicit capability is %s', async (capability) => {
    const user = userEvent.setup();
    renderMenu({ ...cloud, canDeleteCloud: capability });
    await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete cloud copy…' })).not.toBeInTheDocument();
  });
  it('should close the menu before named confirmation, focus Cancel and return focus on cancellation', async () => {
    const user = userEvent.setup();
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', request);
    renderMenu();
    const trigger = screen.getByRole('button', { name: 'Actions for Bracket' });
    trigger.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alertdialog', { name: 'Delete the cloud copy of “Bracket”?' })).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(screen.getByText(/Copies already on anyone’s devices, and duplicates, are kept/u)).toBeInTheDocument();
    expect(screen.getByText(/If this project isn’t on one of your devices/u)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
    expect(request).not.toHaveBeenCalled();
  });
  it('should expose cloud deletion alongside local Trash restore with no cloud-only warning', async () => {
    const user = userEvent.setup();
    renderMenu(cloud, false);
    await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
    expect(screen.getByRole('menuitem', { name: 'Restore' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Delete cloud copy…' }));
    await screen.findByRole('alertdialog');
    expect(screen.queryByText(/If this project isn’t on one of your devices/u)).not.toBeInTheDocument();
  });
  it('should retain an inline refusal and retry the same project ID', async () => {
    const user = userEvent.setup();
    const request = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (init?.method === 'DELETE') {
        return new Response(null, { status: 403 });
      }
      if (typeof input === 'string' && input.endsWith('/deletion')) {
        return Response.json({ projectId: cloud.id, state: 'active' });
      }
      return Response.json([cloud]);
    });
    vi.stubGlobal('fetch', request);
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete cloud copy…' }));
    await user.click(await screen.findByRole('button', { name: 'Delete cloud copy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t delete this project’s cloud copy');
    await user.click(screen.getByRole('button', { name: 'Delete cloud copy' }));
    await waitFor(() => {
      expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(2);
    });
    expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url)).toEqual([
      `https://api.test/v1/projects/${cloudOnlyProject}`,
      `https://api.test/v1/projects/${cloudOnlyProject}`,
    ]);
  });
  it('should wait for revision-session readiness and require an explicit confirmation after it resolves', async () => {
    setRevisionSessionUser(undefined);
    const user = userEvent.setup();
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ projectId: cloud.id, state: 'deleted' }));
    vi.stubGlobal('fetch', request);
    renderMenu(cloud, false);
    await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete cloud copy…' }));
    const confirm = await screen.findByRole('button', { name: 'Delete cloud copy' });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Checking that you’re signed in');
    await user.click(confirm);
    expect(request).not.toHaveBeenCalled();

    act(() => {
      setRevisionSessionUser({ id: testUserId('owner'), name: 'Owner' });
    });
    expect(confirm).toBeEnabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
    await user.click(confirm);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `https://api.test/v1/projects/${cloudOnlyProject}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
  it.each([true, false])(
    'should not transfer an open confirmation to another account (initially resolved: %s)',
    async (isInitiallyResolved) => {
      if (!isInitiallyResolved) {
        setRevisionSessionUser(undefined);
      }
      const user = userEvent.setup();
      const request = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', request);
      renderMenu();
      await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
      await user.click(screen.getByRole('menuitem', { name: 'Delete cloud copy…' }));
      const confirm = await screen.findByRole('button', { name: 'Delete cloud copy' });
      if (!isInitiallyResolved) {
        act(() => {
          setRevisionSessionUser({ id: testUserId('owner'), name: 'Owner' });
        });
      }
      expect(confirm).toBeEnabled();
      act(() => {
        setRevisionSessionUser(undefined);
      });
      expect(confirm).toBeDisabled();
      act(() => {
        setRevisionSessionUser({ id: testUserId('other-owner'), name: 'Other owner' });
      });
      expect(confirm).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('You’re signed in to a different account now');
      await user.click(confirm);
      expect(request).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    },
  );
  it('should keep pending cards and table buttons from opening while retaining the status menu', async () => {
    const user = userEvent.setup();
    const open = vi.fn(async () => undefined);
    const pending: CloudProject = { ...cloud, cloudState: 'deleting', canDeleteCloud: false };
    render(
      <>
        <CloudProjectCard entry={pending} onOpen={open} />
        <OpenCloudProjectButton entry={pending} onOpen={open} />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Open Bracket' }));
    expect(screen.getByRole('button', { name: 'Deleting cloud copy… Bracket' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
    expect(screen.getByRole('menuitem', { name: 'Check deletion…' })).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });
  it('should open a cloud-only card menu without opening or downloading the project', async () => {
    const user = userEvent.setup();
    const open = vi.fn(async () => undefined);
    render(<CloudProjectCard entry={cloud} onOpen={open} />);
    await user.click(screen.getByRole('button', { name: 'Actions for Bracket' }));
    expect(screen.getByRole('menuitem', { name: 'Delete cloud copy…' })).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });
});
