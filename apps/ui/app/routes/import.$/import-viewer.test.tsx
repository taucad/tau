import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ImportViewer } from '#routes/import.$/import-viewer.js';
import type { ImportPreviewLoader } from '#routes/import.$/import-viewer.js';

vi.mock('#hooks/use-cad-preview.js', () => ({
  CadPreviewProvider: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='cad-preview'>{children}</div>
  ),
}));
vi.mock('#components/cad-preview.js', () => ({ CadPreviewViewer: () => undefined }));

const content = new TextEncoder().encode('cube(10);');
const loadPreview: ImportPreviewLoader = async () => ({ 'main.scad': { content } });

describe('ImportViewer', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  it("should wait for Run before a repository's code previews (§4.10)", async () => {
    render(
      <ImportViewer
        paths={['main.scad']}
        loadPreview={loadPreview}
        mainFile='main.scad'
        owner='someone'
        repo='parts'
      />,
    );

    const run = await screen.findByRole('button', { name: 'Run this model' });
    expect(screen.queryByTestId('cad-preview')).toBeNull();

    fireEvent.click(run);
    expect(screen.getByTestId('cad-preview')).toBeTruthy();
  });

  it('should remember Run for that repository for the session, and ask again for another', async () => {
    const view = render(
      <ImportViewer
        paths={['main.scad']}
        loadPreview={loadPreview}
        mainFile='main.scad'
        owner='someone'
        repo='parts'
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Run this model' }));
    view.unmount();

    const again = render(
      <ImportViewer
        paths={['main.scad']}
        loadPreview={loadPreview}
        mainFile='main.scad'
        owner='someone'
        repo='parts'
      />,
    );
    expect(await again.findByTestId('cad-preview')).toBeTruthy();

    again.rerender(
      <ImportViewer
        paths={['main.scad']}
        loadPreview={loadPreview}
        mainFile='main.scad'
        owner='someone'
        repo='other'
      />,
    );
    expect(await again.findByRole('button', { name: 'Run this model' })).toBeTruthy();
  });

  it("should preview files from this computer at once, because they are the viewer's own", async () => {
    render(
      <ImportViewer paths={['main.scad']} loadPreview={loadPreview} mainFile='main.scad' owner='' repo='upload' />,
    );

    expect(await screen.findByTestId('cad-preview')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run this model' })).toBeNull();
  });
});
