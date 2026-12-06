import { SettingsGroup, SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import { Check, ChevronDown, Circle, Contrast, Laptop, Moon, Sun } from 'lucide-react';
import { Theme, useTheme, themeOptions } from '#hooks/use-theme.js';
import type { ThemeWithSystem } from '#hooks/use-theme.js';
import { useColor } from '#hooks/use-color.js';
import { useCookie } from '#hooks/use-cookie.js';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { useClientFact, writeClientFacts } from '#lib/client-facts.js';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { ColorPicker } from '@taucad/ui-kit/components/color-picker';
import { Switch } from '@taucad/ui/components/switch';
import { Button } from '@taucad/ui/components/button';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { SettingsChoice } from '@taucad/settings-ui/components/settings/settings-choice';

function getThemeIcon(themeId: ThemeWithSystem): React.JSX.Element {
  switch (themeId) {
    case Theme.LIGHT: {
      return <Sun className='size-4' />;
    }

    case Theme.DARK: {
      return <Moon className='size-4' />;
    }

    case Theme.BLACK: {
      return <Circle className='size-4 fill-black' />;
    }

    case Theme.HIGH_CONTRAST: {
      return <Contrast className='size-4' />;
    }

    default: {
      return <Laptop className='size-4' />;
    }
  }
}

/**
 * General settings: how Tau looks and feels on this device.
 */
export function GeneralSettings(): React.JSX.Element {
  const { themeWithSystem, setTheme, currentOption } = useTheme();
  const { hue, setHue, resetHue } = useColor();
  const [areCodeInlayHintsEnabled, setCodeInlayHintsEnabled] = useCookie(cookieName.codeInlayHints, false);
  const usePointerCursors = useClientFact('pointerCursors') === true;
  const isMobile = useIsMobile();

  const handleThemeChange = (value: string): void => {
    const newTheme = value === 'null' ? null : (value as Theme);
    setTheme(newTheme);
  };

  return (
    <div className='flex flex-col gap-6 pb-6'>
      <SettingsGroup title='Appearance'>
        <SettingsRow
          settingId='theme'
          title='Theme'
          description='Choose light, dark or match your system'
          control={
            isMobile ? (
              // A phone pushes the Theme page with the same rows as every other Settings choice (OP93).
              <SettingsChoice
                label='Theme'
                description='Select your preferred color scheme'
                options={themeOptions.map((option) => ({
                  value: String(option.id),
                  name: option.name,
                  description: option.description,
                  icon: getThemeIcon(option.id),
                }))}
                value={String(currentOption.id)}
                onValueChange={handleThemeChange}
              />
            ) : (
              <ComboBoxResponsive
                title='Theme'
                description='Select your preferred color scheme'
                groupedItems={[{ name: 'Theme', items: themeOptions }]}
                getValue={(item) => String(item.id)}
                value={currentOption}
                isSearchEnabled={false}
                renderLabel={(item, selectedItem) => (
                  <span className='flex w-full items-center justify-between gap-4'>
                    <div className='flex items-center gap-2'>
                      {getThemeIcon(item.id)}
                      <div className='flex flex-col gap-0.5'>
                        <span className='font-medium'>{item.name}</span>
                        <span className='text-xs text-muted-foreground'>{item.description}</span>
                      </div>
                    </div>
                    {selectedItem?.id === item.id ? <Check className='size-4 shrink-0' /> : null}
                  </span>
                )}
                onSelect={handleThemeChange}
              >
                {/* eslint-disable-next-line tau-lint/no-button-size-override -- a select-style trigger at the settings value column's fixed width. */}
                <Button variant='outline' className='w-36 justify-between font-normal'>
                  <span className='flex items-center gap-2'>
                    {getThemeIcon(themeWithSystem)}
                    <span className='truncate'>{currentOption.name}</span>
                  </span>
                  <ChevronDown className='size-4 shrink-0 text-muted-foreground' />
                </Button>
              </ComboBoxResponsive>
            )
          }
        />
        <SettingsRow
          settingId='accent-color'
          title='Accent color'
          description='Tint buttons, links and highlights'
          control={
            <ColorPicker
              hasTooltip={false}
              value={{ h: hue, s: 100, l: 75 }}
              onReset={resetHue}
              onChange={(value) => {
                setHue(value.h);
              }}
            >
              {/* eslint-disable-next-line tau-lint/no-button-size-override -- a select-style trigger at the settings value column's fixed width. */}
              <Button variant='outline' className='w-36 justify-between font-normal'>
                <span className='flex items-center gap-2'>
                  <span className='size-4 shrink-0 rounded-full bg-primary' />
                  <span className='truncate'>Hue {hue}°</span>
                </span>
                <ChevronDown className='size-4 shrink-0 text-muted-foreground' />
              </Button>
            </ColorPicker>
          }
        />
        <SettingsRow
          settingId='pointer-cursors'
          title='Pointer cursors'
          description='Show a hand cursor over buttons and links'
          control={
            <Switch
              aria-label='Pointer cursors'
              checked={usePointerCursors}
              onCheckedChange={(pointerCursors) => {
                writeClientFacts({ pointerCursors });
              }}
            />
          }
        />
      </SettingsGroup>
      <SettingsGroup title='Editor'>
        <SettingsRow
          settingId='code-inlay-hints'
          title='Code inlay hints'
          description='Show parameter names inline in code'
          control={
            <Switch
              aria-label='Code inlay hints'
              checked={areCodeInlayHintsEnabled}
              onCheckedChange={setCodeInlayHintsEnabled}
            />
          }
        />
      </SettingsGroup>
    </div>
  );
}
