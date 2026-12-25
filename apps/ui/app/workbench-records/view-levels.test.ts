import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { personRecordStores } from '#preferences/person-record.store.js';
import { deviceViewLevels } from '#workbench-records/view-levels.js';
import { viewExceptions } from '#workbench-records/view-exceptions.js';
import { workbenchViewIdSchema } from '@taucad/workbench';
import { exampleId } from '@taucad/ids/testing';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const viewV1 = exampleId(workbenchViewIdSchema, 'v1');

const copyP1 = routeKeyFixture('p1');

beforeEach(() => {
  globalThis.localStorage.clear();
});

afterEach(() => {
  globalThis.localStorage.clear();
});

describe('the device view levels the live sessions read (onboarding Finding 6)', () => {
  it("should give a view the person's defaults and its own exceptions", () => {
    const levels = deviceViewLevels(copyP1);
    personRecordStores.viewer.write({ viewDefaults: { 'display.grid': false } });
    viewExceptions.add(copyP1, viewV1, 'display.axes');
    expect(levels.read(exampleId(workbenchViewIdSchema, 'v1'))).toEqual({
      person: { 'display.grid': false },
      exceptions: ['display.axes'],
    });
    expect(levels.read(exampleId(workbenchViewIdSchema, 'v2'))).toEqual({
      person: { 'display.grid': false },
      exceptions: [],
    });
  });

  it("should tell a session of a change to the person's defaults or the exceptions, until it unsubscribes", () => {
    const listener = vi.fn();
    const unsubscribe = deviceViewLevels(copyP1).subscribe(listener);
    personRecordStores.viewer.write({ viewDefaults: { 'grid.unit': 'in' } });
    expect(listener).toHaveBeenCalledTimes(1);
    viewExceptions.add(copyP1, viewV1, 'display.grid');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    viewExceptions.remove(copyP1, viewV1, 'display.grid');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
