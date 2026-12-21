import type { BufferAttribute } from 'three';

/**
 * Marks `count` components from `start` for upload, growing the attribute's single dirty span.
 *
 * Placement buffers are written slot by slot while parts move. One range per slot would upload
 * as one `writeBuffer` each on WebGPU, so the span is kept to one range covering every write
 * since the last upload. The attribute keeps static usage: it uploads once per change, not once
 * per render call.
 */
export function markPlacementDirty(attribute: BufferAttribute, start: number, count: number): void {
  const [span] = attribute.updateRanges;
  if (span === undefined) {
    attribute.addUpdateRange(start, count);
  } else {
    const end = Math.max(span.start + span.count, start + count);
    span.start = Math.min(span.start, start);
    span.count = end - span.start;
    attribute.updateRanges.length = 1;
  }
  attribute.needsUpdate = true;
}
