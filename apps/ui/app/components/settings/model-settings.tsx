import { Heading } from '@taucad/ui/components/heading';
import { useMemo, useState } from 'react';
import { Bot, SearchX } from 'lucide-react';
import type { Model } from '#hooks/use-models.js';
import { Button } from '@taucad/ui/components/button';
import { SwitchRow } from '@taucad/ui/components/switch';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import { useModels } from '#hooks/use-models.js';
import { SearchInput } from '@taucad/ui/components/search-input';
import { comboBoxSearchThreshold } from '@taucad/ui/components/combobox-search';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { cn } from '@taucad/ui/utils/cn';
import { ModelPinButton, modelPinRowClass } from '@taucad/chat-ui/components/model-pin-button';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { SettingsOfflineRegion } from '#components/settings/settings-offline-notice.js';
import { SettingsHeaderEnd, SettingsHeaderSearch, useHasSettingsHeader } from '#components/settings/settings-header.js';

export function ModelSettings(): React.JSX.Element {
  const {
    data = [],
    isLoading,
    recommendedModels,
    overrides,
    isAvailable,
    setAvailable,
    resetAvailability,
    isPinningEnabled,
    isPinned,
    setPinned,
  } = useModels();
  const hasOverrides = Object.keys(overrides).length > 0;
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [isHeaderSearchOpen, setIsHeaderSearchOpen] = useState(false);
  const hasHeader = useHasSettingsHeader();

  const visibleModels = useMemo(() => {
    const base: Model[] = showAll ? data : recommendedModels;
    if (!search) {
      return base;
    }

    const query = search.toLowerCase();
    return base.filter(
      (model) => model.name.toLowerCase().includes(query) || model.provider.name.toLowerCase().includes(query),
    );
  }, [data, recommendedModels, search, showAll]);
  const isOnline = useNetworkConnectivity();
  /*
   * On a phone the page searches from the Settings header, as the root does (OP92): its model switches and Show all
   * models count, and the magnifier shows only above 8 of them. Desktop keeps its field.
   */
  const searchableCount = (showAll ? data : recommendedModels).length + (data.length > 0 ? 1 : 0);
  const isHeaderSearchShown = hasHeader && searchableCount > comboBoxSearchThreshold;

  /*
   * The shell carries the build's catalog and a failed offline refetch keeps it, and every control here saves to this
   * device: offline, only a catalog with no rows needs the server.
   */
  return (
    <SettingsOfflineRegion isOffline={!isOnline && data.length === 0}>
      <div className='flex flex-col gap-4 pb-6'>
        {hasHeader ? (
          isHeaderSearchShown ? (
            <SettingsHeaderEnd>
              <SettingsHeaderSearch
                label='Search models'
                placeholder='Search models…'
                value={search}
                isOpen={isHeaderSearchOpen}
                onValueChange={setSearch}
                onOpenChange={setIsHeaderSearchOpen}
              />
            </SettingsHeaderEnd>
          ) : null
        ) : (
          <SearchInput
            aria-label='Search models'
            controlSize='chrome'
            value={search}
            onClear={() => {
              setSearch('');
            }}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
            placeholder='Search models…'
          />
        )}

        <div className='flex flex-col gap-3'>
          <div className='flex min-h-8 items-center justify-between gap-4'>
            <Heading level={2} variant='label'>
              Available models
            </Heading>
            {hasOverrides ? (
              <Button variant='link' size='text' onClick={resetAvailability}>
                Reset to recommended
              </Button>
            ) : null}
          </div>
          {visibleModels.length === 0 ? (
            <ModelsEmptyState
              search={search.trim()}
              isLoading={isLoading}
              hasHiddenModels={!showAll && data.length > 0}
              onClearSearch={() => {
                setSearch('');
              }}
              onShowAll={() => {
                setShowAll(true);
              }}
            />
          ) : (
            <div className='flex flex-col gap-0.5 rounded-xl border bg-card p-1'>
              {visibleModels.map((model) => (
                /* The pin sits beside the switch's label, not inside it, so a click on it never flips the switch. */
                <div key={model.id} className={cn(modelPinRowClass, 'flex items-center gap-1 pr-1')}>
                  <SwitchRow
                    className='min-w-0 flex-1'
                    icon={<SvgIcon id={model.details.family} className='size-4' />}
                    description={model.description}
                    isChecked={isAvailable(model)}
                    onIsCheckedChange={(isChecked) => {
                      setAvailable(model, isChecked);
                    }}
                  >
                    <span className='truncate'>{model.name}</span>
                  </SwitchRow>
                  {isPinningEnabled ? (
                    <ModelPinButton
                      name={model.name}
                      isOn={isPinned(model)}
                      className={cn(
                        !isPinned(model) &&
                          'opacity-(--model-pin-reached-opacity,0) group-hover/row:opacity-100 pointer-coarse:opacity-100',
                      )}
                      onToggle={() => {
                        setPinned(model, !isPinned(model));
                      }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>

        {visibleModels.length > 0 ? (
          <Button
            variant='link'
            size='text'
            className='self-start'
            onClick={() => {
              setShowAll((previous) => !previous);
            }}
          >
            {showAll ? 'Show recommended only' : 'Show all models'}
          </Button>
        ) : null}
      </div>
    </SettingsOfflineRegion>
  );
}

function ModelsEmptyState({
  search,
  isLoading,
  hasHiddenModels,
  onClearSearch,
  onShowAll,
}: {
  readonly search: string;
  readonly isLoading: boolean;
  readonly hasHiddenModels: boolean;
  readonly onClearSearch: () => void;
  readonly onShowAll: () => void;
}): React.JSX.Element {
  const className = 'h-64 rounded-xl border bg-card';

  if (isLoading) {
    return (
      <div role='status' aria-busy='true' className='flex flex-col gap-0.5 rounded-xl border bg-card p-1'>
        <span className='sr-only'>Loading models</span>
        {Array.from({ length: 6 }, (_, index) => (
          // The shape of a model row: provider icon, name and description, then the switch.
          <div key={index} aria-hidden='true' className='flex items-center gap-3 px-3 py-2.5'>
            <Skeleton className='size-4 shrink-0' />
            <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
              <Skeleton className='h-3.5 w-36 max-w-full' />
              <Skeleton className='h-3 w-64 max-w-full' />
            </div>
            <Skeleton className='h-5 w-9 shrink-0 rounded-full' />
          </div>
        ))}
      </div>
    );
  }

  if (search) {
    return (
      <PanelEmptyState
        icon={SearchX}
        title={`No models match “${search}”`}
        description='Try another model or provider name'
        className={className}
      >
        <Button variant='outline' onClick={onClearSearch}>
          Clear search
        </Button>
      </PanelEmptyState>
    );
  }

  if (hasHiddenModels) {
    return (
      <PanelEmptyState
        icon={Bot}
        title='No recommended models'
        description='Browse the full catalog to choose the models you want available'
        className={className}
      >
        <Button variant='outline' onClick={onShowAll}>
          View all models
        </Button>
      </PanelEmptyState>
    );
  }

  return (
    <PanelEmptyState
      icon={Bot}
      title='No models available'
      description='The model catalog is empty or could not be reached'
      className={className}
    />
  );
}
