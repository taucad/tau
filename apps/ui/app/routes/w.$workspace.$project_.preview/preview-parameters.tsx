import { Heading } from '@taucad/ui/components/heading';
import { PaneWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { useState, useCallback } from 'react';
import { useSelector } from '@xstate/react';
import { RefreshCcw, ChevronRight, Search } from 'lucide-react';
import { hasJsonSchemaObjectProperties } from '@taucad/utils/schema';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { Parameters } from '@taucad/viewer/parameters/parameters';
import { cn } from '@taucad/ui/utils/cn';
import { useCadPreview } from '#hooks/use-cad-preview.js';

export function PreviewParameters(): React.JSX.Element {
  const { graphicsRef, defaultParameters, jsonSchema, parameterManifest, parameters, setParameters } = useCadPreview();
  const displaySymbol = useSelector(graphicsRef, (state) => state.context.displayUnits.length.symbol);
  const units = { length: { displaySymbol } } as const;

  const [isSearchVisible, setIsSearchVisible] = useState(false);
  const [isAllExpanded, setIsAllExpanded] = useState(true);

  const handleParametersChange = useCallback(
    (newParameters: Record<string, unknown>) => {
      setParameters(newParameters);
    },
    [setParameters],
  );

  const toggleSearch = useCallback(() => {
    setIsSearchVisible((current) => !current);
  }, []);

  const toggleAllExpanded = useCallback(() => {
    setIsAllExpanded((current) => !current);
  }, []);

  const resetAllParameters = useCallback(() => {
    setParameters({});
  }, [setParameters]);

  const hasModifiedParameters = Object.keys(parameters).length > 0;

  return (
    <div className='flex h-full flex-col'>
      <div className='flex items-center justify-between border-b p-2'>
        <Heading level={3} variant='label'>
          Parameters
        </Heading>
        {/* A pane toolbar (Mobile UI Policy, Rules 1–4): 36px filled controls at phone width, 8px apart. */}
        <ControlSurface surface='card'>
          <div className='flex items-center touch-gap-1 max-md:touch-gap-2'>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant='ghost'
                  size='icon'
                  className={cn('size-6 rounded-sm', isSearchVisible && 'text-primary')}
                  aria-label={isSearchVisible ? 'Hide search' : 'Show search'}
                  onClick={toggleSearch}
                >
                  <Search className='size-4' />
                </Button>
              </TooltipTrigger>
              <TooltipContent side='top'>{isSearchVisible ? 'Hide search' : 'Search parameters'}</TooltipContent>
            </Tooltip>
            {hasModifiedParameters ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant='ghost'
                    size='icon'
                    className='size-6 rounded-sm'
                    aria-label='Reset all parameters'
                    onClick={resetAllParameters}
                  >
                    <RefreshCcw className='size-4' />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side='top'>Reset all parameters</TooltipContent>
              </Tooltip>
            ) : null}
            {jsonSchema && hasJsonSchemaObjectProperties(jsonSchema) ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant='ghost'
                    size='icon'
                    className='size-6 rounded-sm'
                    aria-expanded={isAllExpanded}
                    aria-label={isAllExpanded ? 'Collapse all' : 'Expand all'}
                    onClick={toggleAllExpanded}
                  >
                    <ChevronRight
                      className={cn(
                        'size-4 transition-transform duration-300 ease-in-out',
                        isAllExpanded && 'rotate-90',
                      )}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side='top'>{isAllExpanded ? 'Collapse all' : 'Expand all'}</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </ControlSurface>
      </div>
      <div className='flex-1 overflow-hidden'>
        {parameterManifest ? (
          <Parameters
            parameters={parameters}
            defaultParameters={defaultParameters}
            jsonSchema={jsonSchema}
            parameterManifest={parameterManifest}
            parameterEdit={{ kind: 'transient' }}
            units={units}
            enableSearch={isSearchVisible}
            isAllExpanded={isAllExpanded}
            emptyDescription='This model has no parameters'
            onParametersChange={handleParametersChange}
          />
        ) : (
          <PaneWaitSkeleton shape='fields' label='Parameters' />
        )}
      </div>
    </div>
  );
}
