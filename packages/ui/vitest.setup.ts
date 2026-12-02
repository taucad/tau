import * as matchers from '@testing-library/jest-dom/matchers';
import { cleanup } from '@testing-library/react';
import { afterEach, expect } from 'vitest';

// Vitest 5 types `expect` with its Browser Mode matchers, where `toHaveTextContent` is exact and partial or RegExp
// matching is `toMatchTextContent`. Jsdom suites run jest-dom, so `toMatchTextContent` is jest-dom's own text match.
expect.extend({ ...matchers, toMatchTextContent: matchers.toHaveTextContent });
afterEach(cleanup);

class ResizeObserverMock implements ResizeObserver {
  public disconnect(): void {
    // No browser layout exists in jsdom.
  }

  public observe(): void {
    // No browser layout exists in jsdom.
  }

  public unobserve(): void {
    // No browser layout exists in jsdom.
  }
}

globalThis.ResizeObserver = ResizeObserverMock;
