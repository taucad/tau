// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  blockerOf,
  endDrawing,
  isDrawnIn,
  leftOutRows,
  rowStates,
  stateOf,
  stoppedByHand,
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
