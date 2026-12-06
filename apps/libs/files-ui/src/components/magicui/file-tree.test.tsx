import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { File, Folder, Tree } from '#components/magicui/file-tree.js';

const renderTree = (): void => {
  render(
    <Tree elements={[]}>
      <Folder
        value='/src'
        element='src'
        actions={
          <button type='button' className='touch-target'>
            Actions for src
          </button>
        }
      >
        <File
          value='/src/main.ts'
          actions={
            <button type='button' className='touch-target'>
              Actions for main.ts
            </button>
          }
        >
          main.ts
        </File>
      </Folder>
    </Tree>,
  );
};

describe('file tree rows under a coarse pointer', () => {
  it('should keep the 28px desktop row and take the 44px touch row with room for the actions to reach', () => {
    renderTree();

    for (const label of [screen.getByRole('button', { name: 'src' })]) {
      const row = label.parentElement;
      expect(row).toHaveClass('h-7', 'gap-2', 'px-2');
      expect(row).toHaveClass('pointer-coarse:min-h-touch-row', 'pointer-coarse:gap-2.5', 'pointer-coarse:pr-2.5');
      // The label fills the touch row, so a tap anywhere beside the actions reaches it; on desktop it keeps its box.
      expect(label).toHaveClass('pointer-coarse:self-stretch');
      expect(label).not.toHaveClass('self-stretch');
    }
    // The actions' host span gives its control 10px of reach on each axis: the gap and end padding above.
    expect(screen.getByRole('button', { name: 'Actions for src' }).parentElement).toHaveClass('*:touch-reach-2.5');
  });
});
