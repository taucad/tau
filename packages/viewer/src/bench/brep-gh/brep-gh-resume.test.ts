// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  blockerOf,
  endDrawing,
  foreignFile,
  isDrawnIn,
  leftOutRows,
  olderFilesWarning,
  remember,
  rowStates,
  settleMemory,
  stateOf,
  stoppedByHand,
  withMemory,
} from '#bench/brep-gh/brep-gh-resume.js';
import type { Pass, RowRecord, RowRecords, RowState } from '#bench/brep-gh/brep-gh-resume.js';

const record = (state: RowRecord['state'], from?: RowState): RowRecord => ({
  state,
  from,
  step: 'step',
  fixture: 'ibeam',
  techniques: ['shipped+grids'],
});

type Expected = { state: RowState; drawnIn: Pass[]; afterStop: RowState; blocksIn: Pass[] };

/** Where a row is drawn, where it stands after Ctrl-C, and where no other row of its technique is drawn. */
const table: Expected[] = (
  [
    ['new', ['ordinary', 'retry'], 'stopped', []],
    ['stopped', ['ordinary', 'retry'], 'stopped-twice', []],
    ['stopped-twice', ['retry'], 'stopped-twice', ['ordinary']],
    ['crashed', ['retry'], 'crashed', ['ordinary']],
    ['gpu-error', ['retry'], 'gpu-error', []],
    ['over-time', ['retry'], 'over-time', []],
    ['blocked', ['retry'], 'blocked', []],
    ['device-lost', [], 'device-lost', ['ordinary', 'retry']],
    ['done', [], 'done', []],
  ] satisfies Array<[RowState, Pass[], RowState, Pass[]]>
).map(([state, drawnIn, afterStop, blocksIn]) => ({ state, drawnIn, afterStop, blocksIn }));
const passes: Pass[] = ['ordinary', 'retry'];

describe('Row states', () => {
  it('should be the ones tested here', () => {
    expect(table.map(({ state }) => state).toSorted()).toEqual(Object.keys(rowStates).toSorted());
  });

  it.each(table)(
    'should draw and block by a row that is $state in the right passes',
    ({ state, drawnIn, blocksIn }) => {
      const rows: RowRecords = state === 'new' ? {} : { row: record(state) };
      const uses = { fixture: 'ibeam', techniques: ['mesh', 'shipped+grids'] };

      expect(passes.filter((pass) => isDrawnIn(rows, 'row', pass))).toEqual(drawnIn);
      expect(passes.filter((pass) => blockerOf(rows, uses, pass) !== undefined)).toEqual(blocksIn);
      expect(passes.filter((pass) => blockerOf(rows, { ...uses, fixture: 'lego' }, pass) !== undefined)).toEqual([]);
      expect(passes.filter((pass) => blockerOf(rows, { ...uses, techniques: ['mesh'] }, pass) !== undefined)).toEqual(
        [],
      );
    },
  );

  it.each(table.filter(({ drawnIn }) => drawnIn.length > 0))(
    'should end a drawing row that was $state by a crash, Ctrl-C or a stop before its work',
    ({ state: from, afterStop }) => {
      const after = (how: 'crash' | 'stop' | 'undo'): RowState => {
        const rows: RowRecords = { row: record('drawing', from), other: record('done') };
        expect(endDrawing(rows, how)).toEqual(['row']);
        expect(stateOf(rows, 'other')).toBe('done');
        expect(rows['row']?.state).not.toBe('drawing');
        return stateOf(rows, 'row');
      };

      expect(after('crash')).toBe('crashed');
      expect(after('stop')).toBe(afterStop);
      expect(after('undo')).toBe(from);
    },
  );

  it('should remember a crash of the retry pass, whatever passed in it before', () => {
    const rows: RowRecords = {
      first: record('done'),
      second: { ...record('drawing', 'blocked'), by: 'first', reason: 'after first' },
      third: { ...record('blocked'), by: 'first', reason: 'after first' },
    };
    endDrawing(rows, 'crash');

    expect(rows['second']).toMatchObject({ state: 'crashed', by: undefined });
    expect(rows['second']!.reason).toContain('without a word');
    expect(['first', 'second', 'third'].filter((id) => isDrawnIn(rows, id, 'ordinary'))).toEqual([]);
    expect(blockerOf(rows, record('done'), 'ordinary')).toMatchObject({ by: 'second', state: 'crashed' });
  });

  it('should keep why a row was left out when its retry is stopped', () => {
    const rows: RowRecords = { row: { ...record('drawing', 'gpu-error'), reason: 'an error' } };
    const stopped = JSON.parse(stoppedByHand(JSON.stringify({ rows, other: 1 }))) as { rows: RowRecords };

    expect(stopped).toMatchObject({ rows: { row: { state: 'gpu-error', reason: 'an error' } }, other: 1 });
    expect(stopped.rows['row']).not.toHaveProperty('from');
  });

  it('should offer the retry pass what is left out, but nothing a lost device blocks', () => {
    const rows: RowRecords = {
      late: record('over-time'),
      lost: record('device-lost'),
      behind: { ...record('blocked'), by: 'lost' },
      stopped: record('stopped'),
      done: record('done'),
    };

    expect(leftOutRows(rows).map(({ id, isRetried }) => [id, isRetried])).toEqual([
      ['late', true],
      ['lost', false],
      ['behind', false],
    ]);
  });
});

describe("An adapter's memory", () => {
  const states = table.map(({ state }) => state).filter((state) => state !== 'new' && state !== 'blocked');

  it.each(states)('should keep a row that ended as %s only for a crash or a lost device', (state) => {
    const before: RowRecords = { row: { ...record('crashed'), run: 'before' } };
    const drawing = remember(before, 'row', record('drawing', 'blocked'), 'now');
    expect(drawing['row']).toMatchObject({ state: 'drawing', from: 'crashed', run: 'before' });

    const isKept = state === 'crashed' || state === 'device-lost';
    expect(remember(drawing, 'row', record(state), 'now')).toEqual(
      isKept ? { row: { ...record(state), run: 'now' } } : {},
    );
  });

  it('should count a row left drawing as crashed, and one stopped by hand as what it was before', () => {
    const before: RowRecords = { old: { ...record('crashed'), run: 'before' } };
    const first = remember(before, 'first', record('drawing', 'new'), 'now');
    const memory = remember(first, 'old', record('drawing', 'blocked'), 'now');
    const { rows } = JSON.parse(stoppedByHand(JSON.stringify({ rows: memory }))) as { rows: RowRecords };

    expect(Object.keys(settleMemory(rows))).toEqual(['old']);
    expect(settleMemory(memory)).toMatchObject({
      old: { state: 'crashed' },
      first: { state: 'crashed', run: 'now' },
    });
  });

  it("should stand beside a file's own rows, which it never changes", () => {
    const { other, ...memory }: RowRecords = {
      same: { ...record('crashed'), run: 'a' },
      finished: { ...record('crashed'), run: 'a' },
      other: { ...record('device-lost'), fixture: 'lego', run: 'b' },
    };
    const own: RowRecords = { same: record('crashed'), finished: record('done') };
    const rows = withMemory(own, { ...memory, other });
    expect(rows).toMatchObject(own);
    expect(Object.keys(rows)).toEqual(['same', 'finished', 'finished (a)', 'other (b)']);
    expect(blockerOf(rows, { fixture: 'lego', techniques: ['shipped+grids'] }, 'retry')?.by).toBe('other (b)');
    expect(Object.keys(withMemory(rows, memory))).toEqual(['same', 'finished', 'finished (a)']);
  });

  it('should tell a file of another version in words', () => {
    const old = '{"schema":"tau.brep-gh-bench","version":7}';

    expect(foreignFile(old)).toContain('from another version of the bench (file version 7; this one writes 9)');
    expect(foreignFile('{"schema":"tau.brep-gh-bench","version":9}')).toBeUndefined();
    expect(foreignFile('{}')).toBe("not one of the bench's");
    expect(foreignFile('{')).toBe('not readable as JSON');
    expect(olderFilesWarning([['a.json', old]])).toEqual([expect.stringContaining('(a.json)')]);
    expect(olderFilesWarning([['b.json', '{}']])).toEqual([]);
  });
});
