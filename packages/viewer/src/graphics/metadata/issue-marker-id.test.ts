import { describe, expect, it } from 'vitest';
import { readIssueMarker } from '#graphics/metadata/issue-marker-id.js';

describe('readIssueMarker', () => {
  it('should read the marker an issue names beside its other details', () => {
    expect(readIssueMarker({ marker: 'marker:3', producer: 'any', center: { x: 1, y: 2 } })).toBe('marker:3');
  });

  it.each([
    ['no details', undefined],
    ['a string', 'marker:3'],
    ['details without a marker', { center: { x: 1, y: 2 } }],
    ['an empty marker', { marker: '' }],
    ['a marker that is not a string', { marker: 3 }],
    ['a marker longer than an id', { marker: 'm'.repeat(129) }],
    ['a marker with markup in it', { marker: '<b>marker</b>' }],
  ])('should read %s as no marker', (_name, details) => {
    expect(readIssueMarker(details)).toBeUndefined();
  });
});
