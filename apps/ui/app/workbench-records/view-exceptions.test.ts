import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { createSectionStore } from '#preferences/section-store.js';
import {
  emptyViewExceptions,
  exceptionsForView,
  maxExceptionViews,
  mergeViewExceptions,
  viewExceptions,
  viewExceptionsSection,
  viewExceptionsStore,
} from '#workbench-records/view-exceptions.js';
import type { ViewExceptions } from '#workbench-records/view-exceptions.js';
import { workbenchViewIdSchema } from '@taucad/workbench';
import { exampleId } from '@taucad/ids/testing';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP1 = routeKeyFixture('p1');
const copyP2 = routeKeyFixture('p2');
const viewV0 = exampleId(workbenchViewIdSchema, 'v0');
const copyP3 = routeKeyFixture('p3');
const copyP0 = routeKeyFixture('p0');
const constructorKey = routeKeyFixture('constructor');
const viewConstructor = exampleId(workbenchViewIdSchema, 'constructor');
const viewHasOwnProperty = exampleId(workbenchViewIdSchema, 'hasOwnProperty');

const key = `tau-${cookieName.viewExceptions}`;

const stored = (): ViewExceptions | undefined => {
  const raw = globalThis.localStorage.getItem(key);
  return raw === null ? undefined : (JSON.parse(raw) as { value: ViewExceptions }).value;
};

beforeEach(() => {
  globalThis.localStorage.clear();
});

afterEach(() => {
  globalThis.localStorage.clear();
});

describe('view exceptions', () => {
  it('adds and removes a leaf for one view (V7)', () => {
    expect(viewExceptions.add(copyP1, 'v1', 'display.grid')).toBe('saved');
    expect(viewExceptions.add(copyP1, 'v1', 'display.grid')).toBe('saved');
    expect(exceptionsForView(viewExceptionsStore.read(), copyP1, 'v1')).toEqual(['display.grid']);
    expect(exceptionsForView(viewExceptionsStore.read(), copyP1, 'v2')).toEqual([]);
    viewExceptions.remove(copyP1, 'v1', 'display.grid');
    expect(stored()).toEqual({ version: 1, byProject: {} });
  });

  it('copies a view’s exceptions to a new view id (V8)', () => {
    viewExceptions.add(copyP1, 'v1', 'display.grid');
    viewExceptions.add(copyP1, 'v1', 'fieldOfView');
    viewExceptions.copy(copyP1, 'v1', 'v2');
    expect(exceptionsForView(viewExceptionsStore.read(), copyP1, 'v2')).toEqual(['display.grid', 'fieldOfView']);
    // Copying from a view with none clears the target.
    viewExceptions.copy(copyP1, 'v3', 'v2');
    expect(exceptionsForView(viewExceptionsStore.read(), copyP1, 'v2')).toEqual([]);
  });

  it('drops a deleted view and a deleted project', () => {
    viewExceptions.add(copyP1, 'v1', 'display.grid');
    viewExceptions.add(copyP1, 'v2', 'display.axes');
    viewExceptions.add(copyP2, 'v1', 'display.grid');
    viewExceptions.clearView(copyP1, 'v1');
    expect(stored()?.byProject).toEqual({ [copyP1]: { v2: ['display.axes'] }, [copyP2]: { v1: ['display.grid'] } });
    viewExceptions.dropProject(copyP1);
    expect(stored()?.byProject).toEqual({ [copyP2]: { v1: ['display.grid'] } });
  });

  it(`caps at ${maxExceptionViews} views, dropping the project written longest ago by key order`, () => {
    let value = emptyViewExceptions;
    for (let project = 0; project < 3; project++) {
      for (let view = 0; view < 100; view++) {
        value = mergeViewExceptions(value, {
          kind: 'add',
          projectId: routeKeyFixture(`p${project}`),
          viewId: exampleId(workbenchViewIdSchema, `v${view}`),
          leaf: 'display.grid',
        });
      }
    }
    // Project p0 was written longest ago, so it went when p2 passed the cap.
    expect(Object.keys(value.byProject)).toEqual([copyP1, copyP2]);
    // Writing p1 again moves it to the end: the next overflow drops p2.
    value = mergeViewExceptions(value, { kind: 'add', projectId: copyP1, viewId: viewV0, leaf: 'display.axes' });
    expect(Object.keys(value.byProject)).toEqual([copyP2, copyP1]);
    value = mergeViewExceptions(value, { kind: 'add', projectId: copyP3, viewId: viewV0, leaf: 'display.axes' });
    expect(Object.keys(value.byProject)).toEqual([copyP1, copyP3]);
    const views = Object.values(value.byProject).reduce((total, each) => total + Object.keys(each).length, 0);
    expect(views).toBeLessThanOrEqual(maxExceptionViews);
  });

  it(`caps one project holding more than ${maxExceptionViews} views by dropping its views written longest ago`, () => {
    let value = emptyViewExceptions;
    for (let view = 0; view <= maxExceptionViews; view++) {
      value = mergeViewExceptions(value, {
        kind: 'add',
        projectId: copyP0,
        viewId: exampleId(workbenchViewIdSchema, `v${view}`),
        leaf: 'display.grid',
      });
    }
    const views = Object.keys(value.byProject[copyP0] ?? {});
    expect(views).toHaveLength(maxExceptionViews);
    // The first view written went; the one just written stays.
    expect(views[0]).toBe('v1');
    expect(views.at(-1)).toBe(`v${maxExceptionViews}`);
  });

  it("merges a stale tab's write into what another tab stored (read-merge-write)", () => {
    const staleTab = createSectionStore(cookieName.viewExceptions, viewExceptionsSection);
    expect(staleTab.read()).toEqual(emptyViewExceptions);
    // Another tab stores an exception; no storage event reaches this tab.
    const otherTab = createSectionStore(cookieName.viewExceptions, viewExceptionsSection);
    otherTab.write({
      kind: 'add',
      projectId: copyP1,
      viewId: exampleId(workbenchViewIdSchema, 'v1'),
      leaf: 'display.grid',
    });

    expect(
      staleTab.write({
        kind: 'add',
        projectId: copyP1,
        viewId: exampleId(workbenchViewIdSchema, 'v2'),
        leaf: 'display.axes',
      }),
    ).toBe('saved');
    expect(stored()?.byProject).toEqual({ [copyP1]: { v1: ['display.grid'], v2: ['display.axes'] } });
  });

  it('reads an unreadable or newer section as empty and never overwrites a newer one', () => {
    globalThis.localStorage.setItem(key, JSON.stringify({ value: { version: 2, byProject: {} } }));
    expect(viewExceptionsStore.read()).toEqual(emptyViewExceptions);
    expect(viewExceptions.add(copyP1, 'v1', 'display.grid')).toBe('newer');
    expect(globalThis.localStorage.getItem(key)).toBe(JSON.stringify({ value: { version: 2, byProject: {} } }));
  });

  it('reads and writes only its own entries for ids that name Object.prototype members', () => {
    expect(exceptionsForView(emptyViewExceptions, constructorKey, 'toString')).toEqual([]);
    expect(exceptionsForView(emptyViewExceptions, copyP1, constructorKey)).toEqual([]);
    expect(
      mergeViewExceptions(emptyViewExceptions, {
        kind: 'remove',
        projectId: copyP1,
        viewId: viewConstructor,
        leaf: 'display.grid',
      }),
    ).toBe(emptyViewExceptions);
    expect(
      mergeViewExceptions(emptyViewExceptions, { kind: 'clearView', projectId: copyP1, viewId: viewHasOwnProperty }),
    ).toBe(emptyViewExceptions);
    expect(
      mergeViewExceptions(emptyViewExceptions, { kind: 'copy', projectId: copyP1, from: constructorKey, to: 'v2' }),
    ).toBe(emptyViewExceptions);
    expect(mergeViewExceptions(emptyViewExceptions, { kind: 'dropProject', projectId: constructorKey })).toBe(
      emptyViewExceptions,
    );
    const added = mergeViewExceptions(emptyViewExceptions, {
      kind: 'add',
      projectId: constructorKey,
      viewId: viewConstructor,
      leaf: 'display.grid',
    });
    expect(added.byProject).toEqual({ constructor: { constructor: ['display.grid'] } });
    expect(exceptionsForView(added, constructorKey, constructorKey)).toEqual(['display.grid']);
    expect(viewExceptions.add(copyP1, 'toString', 'display.axes')).toBe('saved');
    expect(exceptionsForView(viewExceptionsStore.read(), copyP1, 'toString')).toEqual(['display.axes']);
  });
});
