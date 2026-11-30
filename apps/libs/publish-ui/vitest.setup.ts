import * as matchers from '@testing-library/jest-dom/matchers';
import { cleanup } from '@testing-library/react';
import { afterEach, expect } from 'vitest';

// Vitest 5 types `expect` with its Browser Mode matchers, where `toHaveTextContent` is exact and partial or RegExp
// matching is `toMatchTextContent`. Jsdom suites run jest-dom, so `toMatchTextContent` is jest-dom's own text match.
expect.extend({ ...matchers, toMatchTextContent: matchers.toHaveTextContent });
// Testing Library only unmounts on its own when Vitest globals are on; generated suites keep them off.
afterEach(cleanup);

// Jsdom has no ResizeObserver; the share pane's Radix controls observe their anchors. Same no-op as apps/ui.
globalThis.ResizeObserver = class ResizeObserver {
  public observe(): void {
    // No-op
  }

  public unobserve(): void {
    // No-op
  }

  public disconnect(): void {
    // No-op
  }
};
