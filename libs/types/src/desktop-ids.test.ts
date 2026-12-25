import { describe, expect, it } from 'vitest';
import {
  agentHostHoldIdSchema,
  permissionRequestIdSchema,
  quitAttemptIdSchema,
  servicesPortRequestIdSchema,
  servicesQuestionIdSchema,
  terminalAccessRequestIdSchema,
  terminalSessionIdSchema,
} from '#desktop-ids.js';

describe('desktop ids', () => {
  it.each([
    ['permission request', permissionRequestIdSchema, 'permissions-1'],
    ['quit attempt', quitAttemptIdSchema, 'quit:1'],
    ['terminal session', terminalSessionIdSchema, 'term_1'],
    ['services port request', servicesPortRequestIdSchema, 'services-port-1'],
    ['services question', servicesQuestionIdSchema, 'machines-streaming-1'],
    ['terminal access request', terminalAccessRequestIdSchema, '0b9d0a3e-6f0a-4a55-9b0f-0d6f3f5b7c11'],
  ])('should accept a %s id of up to 128 characters', (_kind, schema, id) => {
    expect(schema.parse(id)).toBe(id);
    expect(schema.safeParse('a'.repeat(128)).success).toBe(true);
    expect(schema.safeParse('a'.repeat(129)).success).toBe(false);
    expect(schema.safeParse('').success).toBe(false);
  });

  it('should accept an agent host hold id of up to 256 characters', () => {
    expect(agentHostHoldIdSchema.parse('window-1')).toBe('window-1');
    expect(agentHostHoldIdSchema.safeParse('a'.repeat(256)).success).toBe(true);
    expect(agentHostHoldIdSchema.safeParse('a'.repeat(257)).success).toBe(false);
    expect(agentHostHoldIdSchema.safeParse('').success).toBe(false);
  });
});
