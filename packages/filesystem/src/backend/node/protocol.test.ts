/**
 * The response frame as two transports deliver it. A message port clones a void result's `value` key with its
 * `undefined`. A byte codec that keeps `undefined` apart from `null` leaves the key out. Both are the same answer.
 */

import { describe, expect, it } from 'vitest';

import {
  nodeFsProtocolVersion,
  nodeFsResponseSchema,
  nodeFsResultSchemas,
  parseNodeFsFrame,
} from '#backend/node/protocol.js';

describe('node filesystem response frame', () => {
  it('should accept a void result whose value key is present and undefined', () => {
    const frame = parseNodeFsFrame(nodeFsResponseSchema, {
      v: nodeFsProtocolVersion,
      id: 1,
      type: 'result',
      value: undefined,
    });

    expect(frame.type === 'result' && nodeFsResultSchemas.writeFile.safeParse(frame.value).success).toBe(true);
  });

  it('should accept a void result that carries no value key', () => {
    const frame = parseNodeFsFrame(nodeFsResponseSchema, { v: nodeFsProtocolVersion, id: 1, type: 'result' });

    expect(frame.type === 'result' && nodeFsResultSchemas.writeFile.safeParse(frame.value).success).toBe(true);
  });

  it('should still refuse null where a void result is expected', () => {
    const frame = parseNodeFsFrame(nodeFsResponseSchema, {
      v: nodeFsProtocolVersion,
      id: 1,
      type: 'result',
      value: null,
    });

    expect(frame.type === 'result' && nodeFsResultSchemas.writeFile.safeParse(frame.value).success).toBe(false);
  });
});
