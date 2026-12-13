// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudProjectPreview } from '#components/project-library/cloud-project-preview.js';
import { projectIdSchema } from '@taucad/project-core/project-id';

const cloudProject = projectIdSchema.parse('proj_cloud0000000000000000');

const preview = vi.hoisted(() => ({
  url: undefined as string | undefined,
  isLoading: false,
  isFailed: false,
  isSettled: false,
  canRetry: true,
  retry: vi.fn(async () => undefined),
}));
vi.mock('#hooks/use-cloud-project-preview.js', () => ({ useCloudProjectPreview: () => preview }));

beforeEach(() => {
  Object.assign(preview, { url: undefined, isLoading: false, isFailed: false, isSettled: false, canRetry: true });
  preview.retry.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      public observe() {
        /* Visibility is controlled by the hook fixture. */
      }
      public disconnect() {
        /* No observer resources in this fixture. */
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cloud project preview recovery', () => {
  it('should explain unavailable previews without offering a futile retry', () => {
    Object.assign(preview, { isFailed: true, isSettled: true, canRetry: false });
    render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.getByText('Preview unavailable. Open the project to view it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument();
  });

  it('should retry a transient failure, announce progress, then show the recovered image', async () => {
    Object.assign(preview, { isFailed: true, isSettled: true });
    const view = render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    expect(preview.retry).toHaveBeenCalledOnce();
    Object.assign(preview, { isLoading: true, isSettled: false });
    view.rerender(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(view.container.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Loading preview…' })).toHaveAttribute('aria-disabled', 'true');
    Object.assign(preview, { isLoading: false, isFailed: false, isSettled: true, url: 'blob:recovered' });
    view.rerender(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.getByRole('img', { name: 'Saved preview of Cloud cube' })).toHaveAttribute('src', 'blob:recovered');
    /* The Retry leaves once its own request has ended. */
    await waitFor(() => {
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
    expect(screen.queryByText('Saved preview')).not.toBeInTheDocument();
  });

  /* D21 round 4: a retried read with nothing cached clears its error while it runs; the Retry keeps its place and focus,
     and says it is loading, through its own request. */
  it('should keep the focused Retry, saying it is loading, while a failed read is retried', async () => {
    preview.retry.mockImplementationOnce(
      async () =>
        new Promise<undefined>(() => {
          /* Never answers in this row. */
        }),
    );
    Object.assign(preview, { isFailed: true, isSettled: true });
    const view = render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    const retry = screen.getByRole('button', { name: 'Retry preview' });
    retry.focus();
    fireEvent.click(retry);
    /* A retried query with no data is reset to pending, which clears its error. */
    Object.assign(preview, { isFailed: false, isLoading: true, isSettled: false });
    view.rerender(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(retry).toBeInTheDocument();
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName('Loading preview…');
    expect(retry).toHaveAttribute('aria-busy', 'true');
  });

  /* Review (PR #2217): a failed read that is retried has still answered, so its icon stays, still saying unavailable. */
  it('should keep the unavailable icon while a failed read is retried', async () => {
    preview.retry.mockImplementationOnce(
      async () =>
        new Promise<undefined>(() => {
          /* Never answers in this row. */
        }),
    );
    Object.assign(preview, { isFailed: true, isSettled: true });
    const view = render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    Object.assign(preview, { isFailed: false, isLoading: true, isSettled: false });
    view.rerender(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.getByLabelText('Saved preview unavailable')).toBeInTheDocument();
  });

  it('should keep a project with no saved image neutral and allow retry of a corrupt image', () => {
    const view = render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/Preview unavailable/u)).not.toBeInTheDocument();
    preview.url = 'blob:corrupt';
    view.rerender(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    fireEvent.error(screen.getByRole('img', { name: 'Saved preview of Cloud cube' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    expect(preview.retry).toHaveBeenCalledOnce();
  });

  /* C15 (P-g, H-d): a Tau Cloud card's media box stays plain until its saved preview's read has settled. */
  it('C15: draws a skeleton, and no icon, before the saved preview is asked for', () => {
    const { container } = render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.queryByLabelText('No saved preview')).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  it('C15: draws a skeleton, and no icon, while the saved preview is read', () => {
    preview.isLoading = true;
    render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.queryByLabelText('No saved preview')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading saved preview' })).toHaveAttribute('data-slot', 'skeleton');
  });

  it('C15: draws the "no saved preview" icon once the read has settled as absent', () => {
    preview.isSettled = true;
    render(<CloudProjectPreview projectId={cloudProject} name='Cloud cube' />);
    expect(screen.getByLabelText('No saved preview')).toBeInTheDocument();
  });
});
