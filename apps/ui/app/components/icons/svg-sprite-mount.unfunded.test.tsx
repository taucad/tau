/**
 * The sprite survives a client re-render of the document (app styling performance B2): React never runs the inline
 * loader script on the client and discards the element it appended, so the mount appends the sprite again.
 */
import { render, waitFor } from '@testing-library/react';
import { svgSpriteElementId } from '@taucad/ui-kit/icons/svg-sprite-loader';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SvgSpriteMount } from '#components/icons/svg-sprite-mount.unfunded.js';

const markup =
  '<svg xmlns="http://www.w3.org/2000/svg"><g display="none"><symbol id="kcl" viewBox="0 0 10 10"></symbol></g></svg>';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('SvgSpriteMount (B2)', () => {
  it('should append the sprite again when a client render finds it missing, and fetch nothing while it is there', async () => {
    const fetchSpy = vi.fn(async () => new Response(markup));
    vi.stubGlobal('fetch', fetchSpy);
    const loaded = document.createElement('div');
    loaded.id = svgSpriteElementId;
    document.body.append(loaded);

    const first = render(<SvgSpriteMount />);
    expect(fetchSpy).not.toHaveBeenCalled();

    first.unmount();
    loaded.remove();
    render(<SvgSpriteMount />);

    await waitFor(() => {
      expect(document.querySelector(`#${svgSpriteElementId} symbol#kcl`)).not.toBeNull();
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(document.querySelectorAll(`#${svgSpriteElementId}`)).toHaveLength(1);
  });
});
