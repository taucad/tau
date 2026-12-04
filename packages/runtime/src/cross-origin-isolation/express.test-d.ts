import { test } from 'vitest';
import type { RequestHandler } from 'express';

import { coiMiddleware } from '#cross-origin-isolation/express.js';

test('express types', () => {
  const expressHandler: RequestHandler = coiMiddleware();

  void expressHandler;
});
