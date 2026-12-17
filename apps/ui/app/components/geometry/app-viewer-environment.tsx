import React, { useEffect, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router';
import { ViewerEnvironmentProvider } from '@taucad/viewer/environment/viewer-environment';
import type { ViewerEnvironment } from '@taucad/viewer/environment/viewer-environment';
import { useColor } from '#hooks/use-color.js';
import { useTheme } from '#hooks/use-theme.js';
import { useFeatureFlags } from '#flags/use-feature.js';
import {
  parseGraphicsBackendQueryOverride,
  resolveViewerGraphicsBackendPreference,
} from '@taucad/ui-core/utils/graphics-backend-override';
import { parseRenderTierQueryOverride, renderTierOverrideAllowed } from '#components/geometry/render-tier-override.js';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { setFieldViewBackendPreference } from '#lib/field-view-support.js';
import { useViewerFrameRate } from '#components/geometry/use-viewer-frame-rate.js';

const SectionViewTestBridge = lazyCode(
  async () => {
    const module = await import('#components/geometry/debug/section-view-test-bridge.js');
    return { default: module.SectionViewTestBridge };
  },
  // Optional code (FP9): without it the page keeps working, so a failed load renders nothing instead of an error.
  { fallback: (): undefined => undefined },
);

/**
 * Map the app's theme, accent colour and feature flags onto the viewer's environment, so every
 * `@taucad/viewer` component below draws with the workspace's look and switches. The `?graphicsBackend=` override
 * is read from the router location so a client-side navigation that adds or changes it switches the backend. The
 * test-only `?renderTier=` override applies in an undeployed debug build only.
 */
export function AppViewerEnvironment({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const { theme, isHighContrast } = useTheme();
  const { serialized } = useColor();
  const flags = useFeatureFlags();
  const { search } = useLocation();
  const backendOverride = parseGraphicsBackendQueryOverride(search);
  const renderTierFeatures = parseRenderTierQueryOverride(search, renderTierOverrideAllowed)?.features;
  const [frameRateLimit] = useViewerFrameRate();

  const environment = useMemo(
    (): ViewerEnvironment => ({
      colorScheme: theme,
      isHighContrast,
      accentColor: serialized.hex,
      graphicsBackend: resolveViewerGraphicsBackendPreference(flags.webGpu, backendOverride),
      features: {
        tauDebug: flags.tauDebug,
        webGpuInspector: flags.webGpuInspector,
        webGpuShaderStacks: flags.webGpuShaderStacks,
      },
      frameRateLimit,
      debugStageBridge: SectionViewTestBridge,
      renderTierOverride: renderTierFeatures ? { features: renderTierFeatures } : undefined,
    }),
    [
      backendOverride,
      flags.tauDebug,
      flags.webGpu,
      flags.webGpuInspector,
      flags.webGpuShaderStacks,
      frameRateLimit,
      isHighContrast,
      renderTierFeatures,
      serialized.hex,
      theme,
    ],
  );

  // The workbench offers a field view only where the viewer draws on WebGPU.
  useEffect(() => {
    setFieldViewBackendPreference(environment.graphicsBackend);
  }, [environment.graphicsBackend]);

  return <ViewerEnvironmentProvider value={environment}>{children}</ViewerEnvironmentProvider>;
}
