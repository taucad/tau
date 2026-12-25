import { describe, expect, it } from 'vitest';
import { browserDownloadIdSchema, browserPaneLeaseIdSchema, browserPaneTabIdSchema } from '#browser-pane-ids.js';
import { browserCommandSchema } from '#browser.js';

describe('browser pane ids', () => {
  it.each([
    ['tab', browserPaneTabIdSchema],
    ['lease', browserPaneLeaseIdSchema],
    ['download', browserDownloadIdSchema],
  ])('should accept what the pane has always taken as a %s id, and refuse the rest', (_kind, schema) => {
    for (const id of ['0b9d0a3e-6f0a-4a55-9b0f-0d6f3f5b7c11', 'a', 'a'.repeat(100)]) {
      expect(schema.parse(id)).toBe(id);
    }
    for (const id of ['', 'a'.repeat(101)]) {
      expect(schema.safeParse(id).success).toBe(false);
    }
  });

  it('should refuse a command that names no tab', () => {
    expect(browserCommandSchema.safeParse({ kind: 'select-tab', tabId: 'tab-1' }).success).toBe(true);
    expect(browserCommandSchema.safeParse({ kind: 'select-tab', tabId: '' }).success).toBe(false);
  });
});
