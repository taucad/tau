import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import MachineRoute from '#routes/machines.$hostId.$machineId/route.js';

vi.mock('#flags/use-feature.js', () => ({ useFeature: () => true }));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopBridge: () => undefined }));
vi.mock('#hooks/use-desktop-scheme.js', () => ({ useDesktopScheme: () => 'tau' }));

const openAt = (path: string): void => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path='/machines/:hostId/:machineId' element={<MachineRoute />} />
      </Routes>
    </MemoryRouter>,
  );
};

describe('MachineRoute', () => {
  it.each([
    ['a slug', '/machines/host/x1'],
    ['spaces and letters outside ASCII', '/machines/My%20Mac/B%C3%BCro%20Drucker%20%232'],
    ['the longest id a host admits', `/machines/host/${'m'.repeat(256)}`],
  ])('should open a bookmarked machine whose ids hold %s', (_what, path) => {
    openAt(path);

    expect(screen.getByRole('heading', { name: 'Open this machine in Tau desktop' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Tau desktop' })).toHaveAttribute('href', `tau:/${path}`);
  });

  it.each([
    ['a path', '/machines/host/a%2Fb'],
    ['a parent folder', '/machines/host/%2E%2E%5C'],
    ['more than a host admits', `/machines/host/${'m'.repeat(257)}`],
  ])('should call a link that names %s invalid', (_what, path) => {
    openAt(path);

    expect(screen.getByRole('heading', { name: 'Invalid machine link' })).toBeInTheDocument();
  });
});
