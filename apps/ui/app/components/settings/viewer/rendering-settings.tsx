import { useEffect, useSyncExternalStore } from 'react';
import { SettingsChoice } from '@taucad/settings-ui/components/settings/settings-choice';
import { SettingsGroup, SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import {
  defaultOperationTimeout,
  renderTimeoutOptions,
  resolveRenderTimeout,
} from '@taucad/ui-core/constants/editor.constants';
import type { ViewerFrameRateLimit } from '@taucad/viewer/graphics/graphics-settings';
import { displayRefresh, pacedFrameRate } from '@taucad/viewer/graphics/three/display-refresh';
import { useCookie } from '#hooks/use-cookie.js';

/** The display's refresh rate as the page sees it; measured when the row shows. Hertz. */
const useDisplayRefreshRate = (): number | undefined => {
  useEffect(() => {
    void displayRefresh.measure();
  }, []);
  return useSyncExternalStore(displayRefresh.subscribe, displayRefresh.hz, () => undefined);
};

/** A render timeout as its option reads. */
const renderTimeoutName = (renderTimeout: number): string => {
  if (renderTimeout === 0) {
    return 'Disabled';
  }
  return renderTimeout < 60_000 ? `${renderTimeout / 1000} sec` : `${renderTimeout / 60_000} min`;
};

const renderTimeoutChoices = renderTimeoutOptions.map((renderTimeout) => ({
  value: String(renderTimeout),
  name: renderTimeoutName(renderTimeout),
}));

const frameRateDescription = 'How often motion playback draws';
const renderTimeoutDescription = 'Stop a model that takes longer than this to render';

/**
 * Settings → Viewer's Rendering group: the frame rate and the render timeout. Each is one value for every project on
 * this device, so neither is in a viewer's own settings menu.
 *
 * @returns The group.
 */
export function RenderingSettings(): React.JSX.Element {
  const [storedFrameRate, setFrameRate] = useCookie<ViewerFrameRateLimit>(cookieName.viewerFrameRate, 'native');
  const [storedTimeout, setRenderTimeout] = useCookie<number>(cookieName.renderTimeout, defaultOperationTimeout);
  const hz = useDisplayRefreshRate();
  const cappedRate = pacedFrameRate('60', hz);

  return (
    <div className='pb-6'>
      <SettingsGroup title='Rendering'>
        <SettingsRow
          settingId='viewer-frame-rate'
          title='Frame rate'
          description={frameRateDescription}
          info={
            <>
              <p>Native draws on every display refresh.</p>
              <p>60 fps halves the GPU work on a 120 Hz display.</p>
            </>
          }
          control={
            <SettingsChoice<ViewerFrameRateLimit>
              label='Frame rate'
              description={frameRateDescription}
              options={[
                { value: 'native', name: hz === undefined ? 'Native' : `Native (${hz} Hz)` },
                {
                  value: '60',
                  // Named with the rate it gives where the display's is not a multiple of 60.
                  name: cappedRate === undefined || cappedRate === 60 ? '60 fps' : `60 fps (${cappedRate} here)`,
                },
              ]}
              value={storedFrameRate === '60' ? '60' : 'native'}
              triggerClassName='w-40'
              onValueChange={setFrameRate}
            />
          }
        />
        <SettingsRow
          settingId='viewer-render-timeout'
          title='Render timeout'
          description={renderTimeoutDescription}
          info={
            <>
              <p>Applies to every project on this device.</p>
              <p>Disabled lets a render run until it finishes.</p>
            </>
          }
          control={
            <SettingsChoice
              label='Render timeout'
              description={renderTimeoutDescription}
              options={renderTimeoutChoices}
              value={String(resolveRenderTimeout(storedTimeout))}
              triggerClassName='w-40'
              onValueChange={(selected) => {
                setRenderTimeout(Number(selected));
              }}
            />
          }
        />
      </SettingsGroup>
    </div>
  );
}
