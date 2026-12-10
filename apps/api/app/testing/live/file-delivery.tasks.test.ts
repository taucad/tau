import { describe, expect, it } from 'vitest';
import { deliveryProject, deliveryTasks } from '#testing/live/file-delivery.tasks.js';

describe('deliveryTasks', () => {
  it('should hold the blueprint’s six example requests, worded as it words them, then the labelled-views and naming requests', () => {
    expect(deliveryTasks.map(({ id, prompt }) => [id, prompt])).toEqual([
      ['D1', 'Export this as STL.'],
      ['D2', 'I need STEP and STL for the machinist.'],
      ['D3', 'Is the lid watertight?'],
      ['D4', 'Write up the test results as a report.'],
      ['D5', 'Send me that STL again.'],
      ['D6', 'Make the bracket 2 mm thicker.'],
      ['D7', 'Send me the card holder as STL and STEP, and show me where the magnets go.'],
      ['D8', 'Send me the parts box body and its lid as 3MF so I can print them.'],
    ]);
  });

  it('should grade both sides of the criterion: requests for files (G1) and requests that are not (G2)', () => {
    expect(deliveryTasks.filter(({ expects }) => expects === 'no-files').map(({ id }) => id)).toEqual(['D3', 'D6']);
    for (const task of deliveryTasks.filter(({ expects }) => expects === 'files')) {
      expect(
        (task.formats?.length ?? 0) > 0 || task.carriesWritten === true,
        `${task.id} names what it must carry`,
      ).toBe(true);
    }
  });

  it('should run the send-again request as the later turn of the export it refers to', () => {
    const again = deliveryTasks.find(({ reusesEarlier }) => reusesEarlier === true);
    expect(again?.earlier).toBe(deliveryTasks.find(({ id }) => id === 'D1')?.prompt);
  });

  it('should give every part the requests name its own source', () => {
    expect(deliveryProject.map(({ path }) => path)).toEqual(['main.ts', 'lid.ts', 'card-holder.ts', 'parts-box.ts']);
    expect(deliveryProject.find(({ path }) => path === 'card-holder.ts')?.source).toMatch(/magnet pockets/u);
  });

  it('should ask for two parts of one source, so a run must name them apart', () => {
    const naming = deliveryTasks.find(({ namesDistinct }) => namesDistinct === true);
    expect(naming?.id).toBe('D8');
    expect(deliveryProject.find(({ path }) => path === 'parts-box.ts')?.source).toMatch(/part === 'lid'/u);
  });
});
