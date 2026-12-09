import { flatRoutes } from '@react-router/fs-routes';
// oxlint-disable-next-line eslint/no-restricted-imports -- Route/build configuration runs before app aliases are installed.
import { isObservabilityHarnessBuild } from './lib/observability-harness-gate.js';
// oxlint-disable-next-line eslint/no-restricted-imports -- Route/build configuration runs before app aliases are installed.
import { debugRouteIgnores } from './lib/debug-routes-gate.js';

export default flatRoutes({
  // Co-located route tests (e.g. `health.live.test.ts`) live next to the
  // route module they exercise. Without explicit ignore globs, flatRoutes
  // would treat `<segment>.test.ts(x)` as a real route, react-router's type
  // generator would emit a matching `+types/<segment>.test.ts(x)` file under
  // `.react-router/types/`, and vitest would then discover those generated
  // .test.ts files and fail with "No test suite found in file ...".
  ignoredRouteFiles: [
    '**/*.test.{ts,tsx}',
    '**/*.spec.{ts,tsx}',
    ...(isObservabilityHarnessBuild(process.env)
      ? []
      : ['**/[[]__debug].observability/**', '**/[[]__debug].viewport/**']),
    // Developer pages (`/loader`, `/loader/glass`): the dev server and `TAU_DEBUG_ROUTES=1` builds only.
    ...debugRouteIgnores(process.env, 'routes'),
  ],
});
