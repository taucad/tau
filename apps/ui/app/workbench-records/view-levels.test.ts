import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { personRecordStores } from '#preferences/person-record.store.js';
import { deviceViewLevels } from '#workbench-records/view-levels.js';
import { viewExceptions } from '#workbench-records/view-exceptions.js';

beforeEach(() => {
  globalThis.localStorage.clear();
});

afterEach(() => {
  globalThis.localStorage.clear();
});

describe('the device view levels the live sessions read (onboarding Finding 6)', () => {
  it("should give a view the person's defaults and its own exceptions", () => {
    const levels = deviceViewLevels('p1');
    personRecordStores.viewer.write({ viewDefaults: { 'display.grid': false } });
    viewExceptions.add('p1', 'v1', 'display.axes');
    expect(levels.read('v1')).toEqual({ person: { 'display.grid': false }, exceptions: ['display.axes'] });
    expect(levels.read('v2')).toEqual({ person: { 'display.grid': false }, exceptions: [] });
  });

  it("should tell a session of a change to the person's defaults or the exceptions, until it unsubscribes", () => {
    const listener = vi.fn();
    const unsubscribe = deviceViewLevels('p1').subscribe(listener);
    personRecordStores.viewer.write({ viewDefaults: { 'grid.unit': 'in' } });
    expect(listener).toHaveBeenCalledTimes(1);
    viewExceptions.add('p1', 'v1', 'display.grid');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    viewExceptions.remove('p1', 'v1', 'display.grid');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
