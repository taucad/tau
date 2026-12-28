import { chatComposerModelPillProps } from '@taucad/chat-ui/components/chat-input-styles';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
/**
 * The composer's one agent control: who runs the next turn, on which model,
 * how hard it thinks, and where (D5, Direction 1).
 *
 * The trigger reads as the configuration — the model's glyph (an external
 * agent's own), the model, the level a step lighter, Fast mode, a 12 px
 * chevron. It opens a settings sheet: the agent as a row when there is a
 * choice (Q18), the chosen model as a row and its effort as a row (E1), a
 * notice when something would stop the next turn, and a Settings row for the
 * agent's own switches and choices and where Tau runs (E7). Each row drills
 * into its own page in the same card: the agents, grouped by host; that
 * agent's models; that model's effort levels (E2); the settings (E7). Choosing a model returns to
 * the sheet with that model's settings, so a level is only ever set on the
 * model in use.
 *
 * Tau's level is `TauAgentExecution.effort`; an external agent's is its own
 * `thought_level` option, written verbatim and never translated (VI3).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AcpModelRows,
  acpModelInUse,
  acpModelName,
  AgentGlyph,
  ModelRow,
  MoreModelsRow,
  useAcpModelLineup,
} from '#components/chat/chat-agent-models.js';
import type { AcpSheetAgent, Refusal, SheetAgent } from '#components/chat/chat-agent-models.js';
import { Check, ChevronDown, ChevronRight, CircleAlert, Copy, Plus, Zap } from 'lucide-react';
import type { AcpAgentExecution } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import { reasoningLevels } from '@taucad/chat/constants';
import type { ReasoningLevel } from '@taucad/chat/constants';
import type { ExternalAgentDescriptor } from '@taucad/agent-host/wire';
import { Badge } from '@taucad/ui/components/badge';
import { Button } from '@taucad/ui/components/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@taucad/ui/components/command';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  drawerBarTitleClass,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerDivider,
  DrawerGroup,
  drawerGroupCardClass,
  DrawerPushPage,
  drawerRowAttributes,
  drawerRowClass,
  DrawerTitle,
  DrawerTrigger,
  useIsInsideDrawer,
} from '@taucad/ui/components/drawer';
import { menuViewFooterClass, menuViewHeaderClass } from '@taucad/ui/components/menu.variants';
import { MenuItemButton } from '@taucad/ui/components/menu-item-button';
import { ComboBoxBackAction, ComboBoxSearchHeader, resolveSearchEnabled } from '@taucad/ui/components/combobox-search';
import { ComboBoxActionGroups, ComboBoxPinnedRows, ComboBoxSheetList } from '@taucad/ui/components/combobox-responsive';
import {
  stepBackOnEmptySearch,
  usePushPageHost,
  ViewStackBack,
  viewStackEnterClass,
} from '@taucad/ui/components/view-stack';
import { Popover, PopoverContent, PopoverTrigger } from '@taucad/ui/components/popover';
import { Slot as SlotPrimitive } from 'radix-ui';
import { SwitchRow } from '@taucad/ui/components/switch';
import { ToggleGroup, ToggleGroupItem } from '@taucad/ui/components/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import { Tau } from '@taucad/ui-kit/icons/tau';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { usePlatform } from '@taucad/ui/hooks/use-platform';
import { AgentUpdatePrompt } from '#components/chat/agent-update-prompt.js';
import { configOptionOf, configValues } from '#components/chat/use-agent-config.js';
import type { AgentConfig, AgentConfigOption } from '#components/chat/use-agent-config.js';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import { useBrowserAgentHostProjectAvailability } from '#hooks/use-cad-agent-config.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { useModels } from '#hooks/use-models.js';
import type { Model } from '#hooks/use-models.js';
import { useSettingsDialog } from '#hooks/use-settings-dialog.js';
import type { AgentHostPlacementTarget } from '#lib/agent-host-placement.js';
import { daemonPlacementOf, localAgentHostId } from '#lib/agent-host-placement.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { externalAgentRefusalReasons } from '@taucad/chat-ui/utils/external-agent';
import { ariaKeyShortcuts, formatKeyCombination } from '@taucad/ui/utils/keys';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { groupModels } from '@taucad/chat-ui/utils/model-groups';
import { isDefaultChoice, lineupOf, recommendedChoice, withoutRecommended } from '@taucad/chat-ui/utils/model-lineup';
import type { ModelLineup } from '@taucad/chat-ui/utils/model-lineup';
import { tauModelReadiness, tauModelRefusal } from '@taucad/chat-ui/utils/new-chat-execution';
import { modelReasoning, offeredReasoningLevels } from '#utils/model-reasoning.js';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';

/** How a level reads, everywhere a person sees one. @public */
export const reasoningLevelNames: Readonly<Record<ReasoningLevel, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** Opens the sheet from the composer being typed in (F6). @public */
export const openModelSelectorKeyCombination = { key: '/', modKey: true } satisfies KeyCombination;

type Option = { readonly id: string; readonly name: string; readonly isDisabled?: boolean };

/** ACP adds levels beyond Tau's catalog; unranked choices such as Default stay first. */
const acpReasoningOrder: readonly string[] = ['none', 'minimal', ...reasoningLevels, 'ultra'];

// ---------------------------------------------------------------------------
// The segmented control
// ---------------------------------------------------------------------------

/**
 * Segments size to their labels and share the spare width, so six values fit
 * the 320 px card. Muted at rest; the chosen label turns foreground 60 ms into
 * the thumb's glide instead of animating colour (transform and opacity only).
 */
const segmentClass = cn(
  'isolate z-10 h-full w-auto min-w-0 flex-auto gap-1.5 overflow-hidden rounded-sm border-0 bg-transparent px-1.5 py-1 text-xs font-normal whitespace-nowrap text-muted-foreground select-none dark:text-muted-foreground',
  'hover:bg-accent/50 hover:text-foreground',
  /* The thumb is the selected look: the shared item's own pressed fill stays off. */
  'data-[state=on]:bg-transparent aria-[checked=true]:bg-transparent',
  'data-[state=on]:font-medium data-[state=on]:text-foreground dark:data-[state=on]:text-foreground',
  'data-[state=on]:hover:bg-transparent',
  'transition-[color] delay-[60ms] duration-0 motion-reduce:delay-0',
);

/**
 * A value control on the shared `ToggleGroup` well, with one neutral `bg-accent` thumb
 * that glides to the chosen segment (operator ruling: the chip is neutral, not
 * the primary finish). Segments differ in width, so the glide is a FLIP: the
 * thumb takes the new width at once, is scaled back to where it visibly is,
 * and only its transform animates — 150 ms, none under reduced motion. The
 * first placement, and a resize, land without motion. Callers key it by its
 * options, so another model's levels land without a glide.
 *
 * It sets one value, so it is a `radiogroup` of `radio`s (Mobile UI Policy: a
 * segmented control sets a value; tabs are desktop arrangements). Its values are
 * never `option`s, so a query for options finds only models (Finding 8).
 */
function SegmentedControl({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string | undefined;
  readonly options: readonly Option[];
  readonly onChange: (id: string) => void;
}): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const isPlaced = useRef(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    const thumb = thumbRef.current;
    if (!list || !thumb) {
      return undefined;
    }
    const place = (shouldGlide: boolean): void => {
      const active = [...list.querySelectorAll<HTMLElement>('[data-segment]')].find(
        (segment) => segment.dataset['segment'] === value,
      );
      if (!active) {
        thumb.style.opacity = '0';
        isPlaced.current = false;
        return;
      }
      /* Sub-pixel rects: segments sized by content land on fractional pixels. */
      const listBox = list.getBoundingClientRect();
      const thumbBox = thumb.getBoundingClientRect();
      const activeBox = active.getBoundingClientRect();
      const from = { x: thumbBox.left - listBox.left - list.clientLeft, w: thumbBox.width };
      const to = { x: activeBox.left - listBox.left - list.clientLeft, w: activeBox.width };
      thumb.style.opacity = '1';
      thumb.style.top = `${activeBox.top - listBox.top - list.clientTop}px`;
      thumb.style.height = `${activeBox.height}px`;
      thumb.style.width = `${to.w}px`;
      const isMove = Math.abs(from.x - to.x) > 0.5 || Math.abs(from.w - to.w) > 0.5;
      thumb.style.transition = 'none';
      if (!shouldGlide || !isPlaced.current || !isMove || to.w === 0) {
        thumb.style.transform = `translateX(${to.x}px)`;
        isPlaced.current = true;
        return;
      }
      thumb.style.transform = `translateX(${from.x}px) scaleX(${from.w / to.w})`;
      void thumb.offsetWidth; // Commit the starting frame.
      thumb.style.transition = '';
      thumb.style.transform = `translateX(${to.x}px)`;
    };
    place(true);
    /* A real resize (webfonts, text size) re-places without motion; an element's first report only records its size. */
    const sizes = new Map<Element, number>();
    const observer = new ResizeObserver((entries) => {
      let isResized = false;
      for (const entry of entries) {
        const previous = sizes.get(entry.target);
        sizes.set(entry.target, entry.contentRect.width);
        isResized ||= previous !== undefined && Math.abs(previous - entry.contentRect.width) > 0.1;
      }
      if (isResized) {
        place(false);
      }
    });
    observer.observe(list);
    for (const segment of list.querySelectorAll('[data-segment]')) {
      observer.observe(segment);
    }
    return () => {
      observer.disconnect();
    };
  }, [value]);
  return (
    <ToggleGroup
      ref={listRef}
      type='single'
      /* Not 0: a zero-spacing group squares its items' inner corners. */
      spacing={1}
      aria-label={label}
      value={value ?? ''}
      className='relative min-h-7 w-full items-center justify-center gap-0.5 rounded-md border bg-sidebar p-0.5 text-muted-foreground pointer-coarse:min-h-10'
      onValueChange={(next) => {
        /* A press on the chosen segment would clear a single group; a value control always has one. */
        if (next !== '') {
          onChange(next);
        }
      }}
    >
      <span
        ref={thumbRef}
        aria-hidden='true'
        data-slot='segmented-thumb'
        className='pointer-events-none absolute top-0 left-0 origin-left rounded-sm border border-border bg-accent opacity-0 shadow-xs transition-transform duration-150 ease-out motion-reduce:transition-none'
      />
      {options.map((option) => (
        <ToggleGroupItem
          key={option.id}
          value={option.id}
          data-segment={option.id}
          disabled={option.isDisabled}
          className={segmentClass}
        >
          {option.name}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

// ---------------------------------------------------------------------------
// Who can run the chat
// ---------------------------------------------------------------------------

const tauAgent: SheetAgent = { kind: 'tau', key: 'tau', name: 'Tau' };

/** An agent's mark where agents are chosen: Tau's own, or the external agent's. */
function SheetAgentGlyph({
  agent,
  className,
}: {
  readonly agent: SheetAgent;
  readonly className?: string;
}): React.JSX.Element {
  return agent.kind === 'tau' ? (
    <Tau className={className} aria-hidden='true' />
  ) : (
    <AgentGlyph agentId={agent.agentId} className={cn(className, agent.refusal && 'opacity-50')} />
  );
}

/*
 * A host's label is a label ("Cloud" for the cloud host); in a sentence the cloud host is "the cloud" (naming
 * blueprint rule 10), so `where` carries its own preposition and `hostSubject` names a host that starts a sentence.
 */
const hostWhere = (placement: AgentHostPlacementTarget): string =>
  placement.hostId === desktopAgentHostId
    ? 'on this computer'
    : placement.cloudProjectId === undefined
      ? `on ${placement.label}`
      : 'in the cloud';

const hostSubject = (placement: AgentHostPlacementTarget): string =>
  placement.cloudProjectId === undefined ? placement.label : 'The cloud agent';

const acpKey = (hostId: AgentHostId, agentId: string): string =>
  `acp:${encodeURIComponent(hostId)}:${encodeURIComponent(agentId)}`;

const acpAgent = (
  placement: AgentHostPlacementTarget,
  descriptor: ExternalAgentDescriptor,
  isNamedByHost: boolean,
): AcpSheetAgent => {
  const where = hostWhere(placement);
  const refusal: Refusal | undefined = placement.online
    ? descriptor.refusal === undefined
      ? undefined
      : {
          reason: externalAgentRefusalReasons[descriptor.refusal],
          code: descriptor.refusal,
          command: descriptor.fixCommand,
          where,
        }
    : { reason: `${hostSubject(placement)} is offline`, code: 'HOST_OFFLINE', command: undefined, where };
  return {
    kind: 'acp',
    key: acpKey(placement.hostId, descriptor.id),
    name: isNamedByHost ? `${descriptor.displayName} · ${placement.label}` : descriptor.displayName,
    displayName: descriptor.displayName,
    hostId: placement.hostId,
    agentId: descriptor.id,
    where,
    models: descriptor.models,
    defaultModel: descriptor.defaultModel,
    thoughtLevel: descriptor.thoughtLevel,
    refusal,
  };
};

/**
 * Every agent this surface offers, and the one the chat runs on.
 *
 * @returns The agents in tab order and the chat's own.
 */
const useSheetAgents = (
  placements: readonly AgentHostPlacementTarget[],
): { readonly agents: readonly SheetAgent[]; readonly current: SheetAgent } => {
  const {
    execution: { execution },
    canSelectExecution,
  } = useChatComposer();
  const agents = useMemo<readonly SheetAgent[]>(() => {
    if (!canSelectExecution) {
      return [tauAgent];
    }
    const hosting = placements.filter((placement) => (placement.externalAgents ?? []).length > 0);
    return [
      tauAgent,
      ...hosting.flatMap((placement) =>
        (placement.externalAgents ?? []).map((descriptor) => acpAgent(placement, descriptor, hosting.length > 1)),
      ),
    ];
  }, [canSelectExecution, placements]);
  const current = useMemo<SheetAgent>(() => {
    if (execution.kind === 'tau') {
      return tauAgent;
    }
    const key = acpKey(execution.hostId, execution.agentId);
    /* A persisted selection no host describes yet still names itself. */
    return (
      agents.find((agent) => agent.key === key) ??
      acpAgent(
        { hostId: execution.hostId, rung: 2, label: execution.hostId, workspaceRoot: '', online: false },
        { id: execution.agentId, displayName: execution.agentId, models: [] },
        false,
      )
    );
  }, [agents, execution]);
  return { agents, current };
};

// ---------------------------------------------------------------------------
// What the chosen model is set to
// ---------------------------------------------------------------------------

type SelectOption = Extract<AgentConfigOption, { readonly type: 'select' }>;

/** E3: a level carries the agent's own words for it, drawn under its name on the effort page. */
type Level = Option & { readonly description?: string | undefined };

type SheetModel = {
  readonly glyph: React.ReactNode;
  readonly name: string;
  /** The model's display name is not known yet: the trigger holds a fixed-width placeholder instead of a label. */
  readonly isNamePending: boolean;
  readonly levels: readonly Level[];
  readonly level: Level | undefined;
  readonly isLevelShown: boolean;
  /** E4: the level the model runs at by default, badged Recommended. */
  readonly recommended: string | undefined;
  readonly setLevel: (id: string) => void;
  /** The agent's own switches and choices, one list, drawn under Settings. */
  readonly settings: readonly Setting[];
  readonly isFast: boolean;
};

/**
 * One of the agent's options as the Settings disclosure draws it. An
 * Off/On select is a switch: Codex sends Fast mode that way to a client
 * that has not advertised boolean options, and it is a switch in meaning.
 */
type Setting =
  | {
      readonly kind: 'switch';
      readonly id: string;
      readonly name: string;
      readonly description: string | undefined;
      readonly isOn: boolean;
      readonly isFast: boolean;
      readonly setOn: (isOn: boolean) => void;
    }
  | {
      readonly kind: 'select';
      readonly id: string;
      readonly name: string;
      readonly options: readonly Option[];
      readonly value: string;
      /** The chosen value's own description, as Reasoning prints its level's. */
      readonly note: string | undefined;
      readonly setValue: (id: string) => void;
    };

const isFastOption = (option: AgentConfigOption): boolean => /fast/i.test(`${option.id} ${option.name}`);

/** A select of exactly Off and On, by value. */
const onOffOf = (option: SelectOption): { readonly on: string; readonly off: string } | undefined => {
  const values = configValues(option).map((value) => value.value);
  const on = values.find((value) => /^on$/i.test(value));
  const off = values.find((value) => /^off$/i.test(value));
  return values.length === 2 && on !== undefined && off !== undefined ? { on, off } : undefined;
};

const settingsOf = (agentConfig: AgentConfig): readonly Setting[] =>
  agentConfig.options.flatMap((option): Setting[] => {
    if (option.type === 'boolean') {
      return [
        {
          kind: 'switch',
          id: option.id,
          name: option.name,
          description: option.description ?? undefined,
          isOn: agentConfig.valueOf(option) === true,
          isFast: isFastOption(option),
          setOn: (isOn) => {
            agentConfig.select(option.id, isOn);
          },
        },
      ];
    }
    if (option.category === 'mode' || option.category === 'thought_level') {
      return [];
    }
    const value = String(agentConfig.valueOf(option));
    const onOff = onOffOf(option);
    if (onOff) {
      return [
        {
          kind: 'switch',
          id: option.id,
          name: option.name,
          description: option.description ?? undefined,
          isOn: value === onOff.on,
          isFast: isFastOption(option),
          setOn: (isOn) => {
            agentConfig.select(option.id, isOn ? onOff.on : onOff.off);
          },
        },
      ];
    }
    const values = configValues(option);
    return [
      {
        kind: 'select',
        id: option.id,
        name: option.name,
        options: values.map((entry) => ({ id: entry.value, name: entry.name })),
        value,
        note: values.find((entry) => entry.value === value)?.description,
        setValue: (next) => {
          agentConfig.select(option.id, next);
        },
      },
    ];
  });

/** The accessible name of a Tau model whose display name is not known yet. */
const pendingModelName = 'Model';

/**
 * The trigger's and the sheet's reading of the chat's model, from one place so
 * the two can never disagree.
 */
const useSheetModel = (current: SheetAgent, agentConfig: AgentConfig): SheetModel => {
  const {
    model: { model, effort, setActiveEffort },
    execution: { execution },
  } = useChatComposer();
  const glyphClass = 'size-3.5 shrink-0 grayscale';
  if (current.kind === 'tau') {
    const offered = offeredReasoningLevels(model.model);
    const levels = offered.map((id) => ({ id, name: reasoningLevelNames[id] }));
    const defaultLevel = modelReasoning(model.model)?.effort;
    const level = levels.find((entry) => entry.id === effort);
    return {
      glyph: <SvgIcon id={model.family} className={glyphClass} aria-hidden='true' />,
      // Never the raw id or an empty label: a neutral name until the catalog names the model.
      name: model.isNamePending ? pendingModelName : model.name,
      isNamePending: model.isNamePending,
      levels,
      level,
      isLevelShown: level !== undefined,
      recommended: defaultLevel,
      setLevel: (id) => {
        setActiveEffort(id as ReasoningLevel);
      },
      settings: [],
      isFast: false,
    };
  }
  const selected = execution.kind === 'acp' ? execution.model : undefined;
  const modelId = acpModelInUse(current, selected);
  const thought = configOptionOf(agentConfig, 'thought_level');
  const values = thought
    ? configValues(thought).map((value) => ({
        id: value.value,
        name: value.name,
        description: value.description ?? undefined,
      }))
    : [];
  /* The badge follows what a fresh session runs, never the level the person chose since. */
  const discovered = current.models.find((entry) => entry.id === modelId)?.thoughtLevel ?? current.thoughtLevel;
  const discoveredValues = discovered ? configValues(discovered) : [];
  const recommended = recommendedChoice(
    discoveredValues.length > 0
      ? discoveredValues.map((value) => ({ id: value.value, name: value.name, description: value.description }))
      : values,
    discovered?.currentValue,
  );
  /* An agent's own "Default" level is not a level: the level it stands for shows as in use, badged Recommended. */
  const levels = values
    .filter((value) => !isDefaultChoice(value))
    .map((value) => ({
      ...value,
      name: withoutRecommended(value.name).text || value.name,
      description: value.description === undefined ? undefined : withoutRecommended(value.description).text,
    }))
    .toSorted((left, right) => acpReasoningOrder.indexOf(left.id) - acpReasoningOrder.indexOf(right.id));
  const thoughtValue = thought ? agentConfig.valueOf(thought) : undefined;
  const level = levels.find(
    (entry) =>
      entry.id ===
      (values.some((value) => value.id === thoughtValue && isDefaultChoice(value)) ? recommended : thoughtValue),
  );
  const settings = settingsOf(agentConfig);
  const listed = current.models.find((entry) => entry.id === modelId);
  const name = listed ? acpModelName(listed) : (modelId ?? 'Default');
  return {
    glyph: <AgentGlyph agentId={current.agentId} className={glyphClass} />,
    name,
    isNamePending: false,
    levels,
    level,
    isLevelShown: level !== undefined,
    recommended,
    setLevel: (id) => {
      if (thought) {
        agentConfig.select(thought.id, id);
      }
    },
    settings,
    isFast: settings.some((setting) => setting.kind === 'switch' && setting.isFast && setting.isOn),
  };
};

/** Whether the level in use is the model's default, so it carries the Recommended badge (E4). */
const isLevelRecommended = (model: SheetModel): boolean =>
  model.isLevelShown && model.level !== undefined && model.level.id === model.recommended;

/** The trigger's accessible name: the agent when it is not Tau, the model, the level, Fast mode. Recommended is named only inside the sheet (OP77). */
const triggerName = (current: SheetAgent, model: SheetModel): string =>
  [
    current.kind === 'acp' ? current.name : undefined,
    model.name,
    model.isLevelShown && model.level ? `effort ${model.level.name}` : undefined, // E9: one name, Effort
    model.isFast ? 'Fast mode' : undefined,
  ]
    .filter(Boolean)
    .join(', ');

// ---------------------------------------------------------------------------
// The sheet's sections
// ---------------------------------------------------------------------------

/** E6: what a level trades, at the foot of the effort page. Tau bills credits; an external agent spends its own plan. */
const effortLede = (agent: SheetAgent): string =>
  `Higher effort means more thorough responses, but takes longer and uses ${
    agent.kind === 'tau' ? 'your credits' : `your ${agent.displayName} limits`
  } faster.`;

/**
 * E2: the effort page — one row per level, ascending, in the model list's
 * rows: the level's name, Recommended on the model's default (E4), the
 * agent's own description under it (E3), a check on the level in use. The
 * lede follows the last level (E6). It opens on the level in use; choosing
 * one returns to the sheet.
 */
function EffortList({
  agent,
  model,
  onChoose,
  onBack,
}: {
  readonly agent: SheetAgent;
  readonly model: SheetModel;
  readonly onChoose: (id: string) => void;
  readonly onBack: () => void;
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  /* No search field to take focus, so the list itself does; ↑↓ and Enter work at once. */
  useEffect(() => {
    rootRef.current?.focus();
  }, []);
  return (
    <Command
      ref={rootRef}
      label={`Effort for ${model.name}`}
      data-slot='effort-list'
      className='min-h-0 flex-1 bg-transparent outline-hidden'
      defaultValue={model.level?.id}
      onKeyDown={stepBackOnEmptySearch('', onBack)}
    >
      <CommandList className='max-h-none min-h-0 flex-1'>
        <CommandGroup>
          {model.levels.map((level) => {
            const isInUse = level.id === model.level?.id;
            const isRecommended = level.id === model.recommended;
            return (
              <CommandItem
                key={level.id}
                value={level.id}
                keywords={[level.name]}
                disabled={level.isDisabled}
                aria-label={[level.name, isRecommended ? 'recommended' : undefined, level.description]
                  .filter(Boolean)
                  .join(', ')}
                onSelect={() => {
                  onChoose(level.id);
                }}
              >
                <span className='flex w-full min-w-0 items-center justify-between gap-2'>
                  <span className='flex min-w-0 flex-col'>
                    <span className='flex min-w-0 items-center gap-2'>
                      <span className='truncate'>{level.name}</span>
                      {isRecommended ? (
                        <Badge variant='muted' data-slot='effort-recommended'>
                          Recommended
                        </Badge>
                      ) : null}
                    </span>
                    {/* Agent-authored text: rendered as text, never translated (VI3). */}
                    {level.description ? (
                      <span className='truncate text-xs text-muted-foreground'>{level.description}</span>
                    ) : null}
                  </span>
                  {isInUse ? <Check aria-hidden='true' /> : null}
                </span>
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
      {/* E6: the lede sits under the last level, as the model list's footer does, so the levels open right under Back. */}
      <p data-slot='effort-lede' className='border-t px-4 py-2 text-xs text-muted-foreground'>
        {effortLede(agent)}
      </p>
    </Command>
  );
}

/** An on/off setting as the shared switch row: in a phone drawer, a row of the drawer's card (Rule 5). */
function SettingSwitchRow({ setting }: { readonly setting: SwitchSetting }): React.JSX.Element {
  return (
    <SwitchRow
      icon={setting.isFast ? <Zap aria-hidden='true' /> : undefined}
      description={setting.description}
      isChecked={setting.isOn}
      onIsCheckedChange={setting.setOn}
    >
      {setting.name}
    </SwitchRow>
  );
}

/** One row under Settings — the name at the left, its control at the right, its note under the name. */
function SettingRow({ setting }: { readonly setting: Setting }): React.JSX.Element {
  if (setting.kind === 'switch') {
    /* The shared switch row — the whole row toggles, as in the viewer settings. */
    return (
      <div data-slot='agent-switch' className='px-1'>
        <SettingSwitchRow setting={setting} />
      </div>
    );
  }
  const control = (
    <SegmentedControl
      label={setting.name}
      value={setting.value}
      options={setting.options}
      onChange={setting.setValue}
    />
  );
  const note = setting.note ? (
    <p className='truncate text-xs text-muted-foreground' title={setting.note}>
      {setting.note}
    </p>
  ) : null;
  /* E8: every choice takes the page's width, so no value is cut off beside its name. */
  return (
    <section aria-label={setting.name} className='space-y-1.5 px-4 py-2'>
      <span className='block text-xs font-medium'>{setting.name}</span>
      {control}
      {note}
    </section>
  );
}

/** What the Settings row names — every setting not at its default, so a hidden Plan or Fast mode still shows. */
const changedSettings = (settings: readonly Setting[]): string =>
  settings
    .flatMap((setting) => {
      if (setting.kind === 'switch') {
        return setting.isOn ? [setting.name] : [];
      }
      const option = setting.options.find((entry) => entry.id === setting.value);
      return option === undefined || option.id === setting.options[0]?.id || isDefaultChoice(option)
        ? []
        : [option.name];
    })
    .join(' · ');

/**
 * E7: the agent's switches and choices on a page of their own, opened from
 * the Settings row like every other row. Focus lands on the first control.
 */
function SettingsPage({ settings }: { readonly settings: readonly Setting[] }): React.JSX.Element {
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    /* The first setting's own control: its switch or its chosen value, not the first segment in it. */
    const page = pageRef.current;
    (
      page?.querySelector<HTMLElement>('[role=switch], [role=radio][data-state=on]:not([disabled])') ??
      page?.querySelector<HTMLElement>('button')
    )?.focus();
  }, []);
  const isInsideDrawer = useIsInsideDrawer();
  return (
    <div ref={pageRef} data-slot='settings-page' className='min-h-0 flex-1 overflow-y-auto py-1'>
      {isInsideDrawer
        ? /* In a phone drawer each run of switches is one card of drawer rows, as every other drawer's rows are. */
          settingRuns(settings).map((run) =>
            run.kind === 'switches' ? (
              <DrawerGroup key={run.settings[0]?.id} data-slot='agent-switches' className='my-2'>
                {run.settings.map((setting) => (
                  <SettingSwitchRow key={setting.id} setting={setting} />
                ))}
              </DrawerGroup>
            ) : (
              <SettingRow key={run.setting.id} setting={run.setting} />
            ),
          )
        : settings.map((setting) => <SettingRow key={setting.id} setting={setting} />)}
    </div>
  );
}

type SwitchSetting = Extract<Setting, { kind: 'switch' }>;
type SettingRun =
  | { readonly kind: 'switches'; readonly settings: readonly SwitchSetting[] }
  | { readonly kind: 'choice'; readonly setting: Setting };

/** The settings in order, each run of consecutive switches gathered into one card. */
const settingRuns = (settings: readonly Setting[]): SettingRun[] => {
  const runs: SettingRun[] = [];
  for (const setting of settings) {
    const last = runs.at(-1);
    if (setting.kind !== 'switch') {
      runs.push({ kind: 'choice', setting });
    } else if (last?.kind === 'switches') {
      runs[runs.length - 1] = { kind: 'switches', settings: [...last.settings, setting] };
    } else {
      runs.push({ kind: 'switches', settings: [setting] });
    }
  }
  return runs;
};

/**
 * Where a Tau turn runs — a Settings choice when there is one — and a
 * notice only when something is wrong. "Runs in this browser" and an external
 * agent's "Runs with your local … login" told the person what they already
 * knew; a refusal, an offline host and a browser caveat still show.
 */
const useRunsOn = (
  current: SheetAgent,
  placements: readonly AgentHostPlacementTarget[],
): { readonly setting: Setting | undefined; readonly notice: string | undefined } => {
  const {
    execution: { execution, setActiveExecution },
    model: { model },
    canSelectExecution,
  } = useChatComposer();
  const browserHost = useBrowserAgentHostProjectAvailability(model.provider.id);
  const { catalog } = useModels();
  if (current.kind === 'acp') {
    return { setting: undefined, notice: undefined };
  }
  const options: readonly Option[] = [
    /* D18: a page whose local host is native never offers the browser worker: the desktop build never constructs it,
     * and a page `tau serve` served runs its one project on the daemon (served-folder TS-4, N2). */
    ...(localAgentHostId() === undefined ? [{ id: 'browser', name: 'This browser' }] : []),
    ...(canSelectExecution
      ? placements.map((placement) => ({
          id: placement.hostId,
          name: placement.hostId === desktopAgentHostId ? 'This computer' : placement.label,
          isDisabled: !placement.online,
        }))
      : []),
  ];
  /* Where the turn is actually placed: on desktop an unpinned Tau execution runs on this computer (D18). */
  const hostId = execution.kind === 'tau' ? daemonPlacementOf(execution) : undefined;
  const placement = placements.find((entry) => entry.hostId === hostId);
  /* The catalog lists a model by its route id; a chosen id that is none is refused as no model chosen. */
  const modelRouteId = modelRouteIdSchema.safeParse(model.id).data;
  const notice =
    tauModelRefusal(modelRouteId, tauModelReadiness(modelRouteId, catalog)) ??
    (hostId === undefined
      ? browserHost.status === 'unavailable'
        ? browserHost.reason
        : browserHost.status === 'available'
          ? browserHost.caveat
          : undefined
      : placement?.online === false
        ? `${hostSubject(placement)} is offline`
        : undefined);
  const setting: Setting | undefined =
    options.length < 2
      ? undefined
      : {
          kind: 'select',
          id: 'runs-on',
          name: 'Runs on',
          options,
          value: hostId ?? 'browser',
          note: placement?.workspaceRoot ? `In ${placement.workspaceRoot}` : undefined,
          setValue: (next) => {
            if (execution.kind !== 'tau') {
              return;
            }
            /* Dropping `hostId` is what returns a chat to this page's local host: its worker, Tau Desktop's launcher, or the
             * daemon that served it. */
            const { hostId: _hostId, ...local } = execution;
            if (next === 'browser') {
              setActiveExecution(local);
              return;
            }
            /* The chosen option names one of the listed placements, whose host ids are already parsed: an option no
             * placement names any more changes nothing, never moving the chat to the local host. */
            const chosen = placements.find((entry) => entry.hostId === next);
            if (chosen === undefined) {
              return;
            }
            setActiveExecution(chosen.hostId === localAgentHostId() ? local : { ...local, hostId: chosen.hostId });
          },
        };
  return { setting, notice };
};

/** What would stop the next turn, on the sheet itself rather than behind Settings. */
function Notice({ text }: { readonly text: string }): React.JSX.Element {
  return (
    <p data-slot='sheet-notice' className='flex items-start gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground'>
      <CircleAlert aria-hidden='true' className='mt-px size-3.5 shrink-0' />
      {text}
    </p>
  );
}

/** An agent the host lists but cannot start: the reason in the host's words, the fix, and the code support needs (F8). */
function Unavailable({ agent }: { readonly agent: AcpSheetAgent & { readonly refusal: Refusal } }): React.JSX.Element {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const { refusal } = agent;
  return (
    <div data-slot='agent-unavailable' className='flex flex-col gap-2 px-3 py-4'>
      <p className='flex items-start gap-2 text-sm font-medium'>
        <CircleAlert aria-hidden='true' className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
        {agent.name} can&apos;t start {refusal.where}
      </p>
      <p className='pl-6 text-xs text-muted-foreground'>
        {refusal.reason}. <span className='font-mono text-[11px]'>{refusal.code}</span>
      </p>
      {refusal.command === undefined ? null : (
        <>
          <p className='pl-6 text-xs text-muted-foreground'>
            Run <code className='rounded-xs bg-muted px-1 font-mono text-foreground'>{refusal.command}</code>{' '}
            {refusal.where}, then reopen this menu.
          </p>
          <div className='pl-6'>
            <Button
              variant='outline'
              size='sm'
              glyph='sm'
              className='h-7'
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(refusal.command ?? '');
                  setCopyState('copied');
                } catch {
                  setCopyState('failed');
                }
              }}
            >
              {copyState === 'copied' ? <Check aria-hidden='true' /> : <Copy aria-hidden='true' />}
              {copyState === 'copied' ? 'Copied' : 'Copy command'}
            </Button>
            {copyState === 'failed' ? (
              <p role='status' className='mt-1 text-xs text-muted-foreground'>
                This browser blocked the clipboard; select the command instead.
              </p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The model list
// ---------------------------------------------------------------------------

/**
 * Tau's catalog grouped by maker, then this computer, including the chat's model when the user hid it, with older
 * versions behind More models. Local models and the model in use stay on top.
 */
const useTauModelLineup = (selectedId: string): ModelLineup<Model> => {
  const { data: allModels = [], availableModels } = useModels();
  return useMemo(() => {
    const current = allModels.find((entry) => entry.id === selectedId);
    const visible =
      current && !availableModels.some((entry) => entry.id === current.id)
        ? [...availableModels, current]
        : availableModels;
    return lineupOf(
      groupModels(visible),
      (entry) => entry.name,
      (entry) => entry.id === selectedId || entry.providerKind !== 'tau-hosted',
    );
  }, [allModels, availableModels, selectedId]);
};

/**
 * One agent's models: Tau's catalog by tier, or an external agent's own list.
 * Choosing one on an agent the chat isn't on moves the chat to that agent at
 * its own defaults.
 */
function ModelList({
  agent,
  current,
  sheetModel,
  isMore = false,
  onMore,
  onChoose,
  onBack,
  title,
  backLabel,
  searchCloseRef,
  backRow,
}: {
  /** A popover's Back row, under the search field and over the scrolling list; a sheet's header carries Back. */
  readonly backRow?: React.ReactNode;
  readonly agent: SheetAgent;
  readonly current: SheetAgent;
  readonly sheetModel: SheetModel;
  /** The page behind More models: the older versions only. */
  readonly isMore?: boolean;
  readonly onMore: () => void;
  /** `modelId` is absent only for an external agent that runs on its own default. */
  readonly onChoose: (agent: SheetAgent, modelId: string | undefined) => void;
  readonly onBack: () => void;
  /** The view's title and the Back label a sheet's header shows (OP91). */
  readonly title: string;
  readonly backLabel: string;
  /** Escape closes an open header search before it steps back: set while one is open. */
  readonly searchCloseRef: React.RefObject<(() => boolean) | undefined>;
}): React.JSX.Element {
  const {
    model: { modelId },
  } = useChatComposer();
  const isInsideDrawer = useIsInsideDrawer();
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const { open: openSettings } = useSettingsDialog();
  const [query, setQuery] = useState('');
  /* On a phone the sheet is a drawer, and focusing search there raises the keyboard over a list the
     user came to tap. */
  const autoFocusSearch = !isInsideDrawer;
  /* The list's height when a search starts, so filtering never shrinks the card under the pointer. */
  const listRef = useRef<HTMLDivElement>(null);
  const commandRef = useRef<HTMLDivElement>(null);
  const [searchFloor, setSearchFloor] = useState<number | undefined>(undefined);
  const search = (next: string): void => {
    if (query === '' && next !== '') {
      setSearchFloor(listRef.current?.offsetHeight);
    } else if (next === '') {
      setSearchFloor(undefined);
    }
    setQuery(next);
  };
  const tauLineup = useTauModelLineup(modelId);
  const { acpLineup, acpInUse, inUseValue } = useAcpModelLineup(agent, current, modelId);
  /* A search covers every model, as the kernel picker's does; otherwise this page's cut. */
  const cut = query === '' ? (isMore ? 'more' : 'top') : 'all';
  const hasMore = cut === 'top' && (acpLineup ?? tauLineup).more.length > 0;
  const isAddModelsShown = agent.kind === 'tau' && !isMore && query === '';
  /* R3-4, OP91: search shows above 8 models across this view and More models; a header magnifier in a sheet. */
  const isSearchEnabled =
    !(agent.kind === 'acp' && agent.models.length === 0) &&
    resolveSearchEnabled('auto', { groupedItems: (acpLineup ?? tauLineup)[isMore ? 'more' : 'all'] });
  const closeSearch = (): void => {
    search('');
    setIsSearchOpen(false);
  };
  /* Without a field to take focus, the list itself does, so arrows and Enter reach its rows. */
  const isListFocused = autoFocusSearch && !isSearchEnabled;
  useEffect(() => {
    if (isListFocused) {
      commandRef.current?.focus();
    }
  }, [isListFocused]);
  useEffect(() => {
    searchCloseRef.current = isSearchOpen
      ? () => {
          closeSearch();
          return true;
        }
      : undefined;
    return () => {
      searchCloseRef.current = undefined;
    };
  });

  if (agent.kind === 'acp' && agent.refusal !== undefined) {
    return <Unavailable agent={{ ...agent, refusal: agent.refusal }} />;
  }
  return (
    <Command
      ref={commandRef}
      className='min-h-0 flex-1 bg-transparent outline-none'
      /* Open on the model in use, as the agent list opens on the agent in use; More models opens on its first row. */
      defaultValue={isMore ? undefined : inUseValue}
      onKeyDown={stepBackOnEmptySearch(query, onBack)}
    >
      {isInsideDrawer ? (
        <ComboBoxSearchHeader
          title={title}
          start={<ComboBoxBackAction label={`Back to ${backLabel}`} onBack={onBack} />}
          isSearchEnabled={isSearchEnabled}
          isSearchOpen={isSearchOpen}
          search={query}
          placeholder={agent.kind === 'tau' ? 'Search models…' : `Search ${agent.displayName} models…`}
          onSearchOpenChange={setIsSearchOpen}
          onSearchChange={search}
        />
      ) : isSearchEnabled ? (
        <CommandInput
          autoFocus={autoFocusSearch}
          placeholder={agent.kind === 'tau' ? 'Search models…' : `Search ${agent.displayName} models…`}
          value={query}
          onValueChange={search}
        />
      ) : null}
      {backRow}
      <CommandList
        ref={listRef}
        className='max-h-none min-h-0 flex-1'
        style={searchFloor === undefined ? undefined : { minHeight: searchFloor }}
      >
        <CommandEmpty className='mx-2'>No models match “{query}”.</CommandEmpty>
        {agent.kind === 'tau' ? (
          tauLineup[cut].map((group) => (
            <CommandGroup key={group.name} heading={group.name}>
              {group.items.map((entry) => {
                const isInUse = current.kind === 'tau' && entry.id === modelId;
                return (
                  <CommandItem
                    key={entry.id}
                    value={entry.id}
                    keywords={[entry.name, entry.provider.name, group.name ?? '']}
                    onSelect={() => {
                      onChoose(agent, entry.id);
                    }}
                  >
                    <ModelRow
                      glyph={<SvgIcon id={entry.details.family} aria-hidden='true' />}
                      name={entry.name}
                      isInUse={isInUse}
                      level={isInUse ? sheetModel.level?.name : undefined}
                    />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))
        ) : agent.models.length === 0 ? (
          /* A failed model probe never drops the agent (EQ1 fallback B): it still runs, on its own default. */
          /* The search field already names the agent; a heading is kept only to name a second host. */
          <CommandGroup heading={agent.name === agent.displayName ? undefined : agent.name}>
            <CommandItem
              value='default'
              keywords={[agent.name]}
              onSelect={() => {
                onChoose(agent, undefined);
              }}
            >
              <ModelRow
                glyph={<AgentGlyph agentId={agent.agentId} className='size-4' />}
                name='Default model'
                isInUse={current.key === agent.key}
                level={undefined}
              />
            </CommandItem>
          </CommandGroup>
        ) : (
          <AcpModelRows
            agent={agent}
            groups={acpLineup![cut]}
            inUse={acpInUse}
            level={sheetModel.isLevelShown ? sheetModel.level?.name : undefined}
            onChoose={onChoose}
          />
        )}
        {/* More models and Add models are the list's footer, the combobox's: in a drawer cards of standard rows in the
            flow under the lists' cards, in a popover a band pinned under the scrolling choices. */}
        {hasMore || isAddModelsShown ? (
          <ComboBoxPinnedRows edge='bottom' isPinned={!isInsideDrawer}>
            {hasMore ? <MoreModelsRow onOpen={onMore} /> : null}
            <ComboBoxActionGroups
              groups={[
                {
                  id: 'add-models',
                  actions: [
                    {
                      id: 'add-models',
                      label: 'Add models',
                      icon: <Plus aria-hidden='true' />,
                      onSelect() {
                        openSettings('models');
                      },
                    },
                  ],
                },
              ]}
              isShown={isAddModelsShown}
            />
          </ComboBoxPinnedRows>
        ) : null}
      </CommandList>
    </Command>
  );
}

/**
 * The agents the Agent row opens (Q18): Tau, then each host's agents under
 * that host, so a second host is a heading rather than a suffix on every
 * name. The agent in use shows its model; one its host can't start says so.
 * Choosing an agent shows its models and changes nothing until one is chosen.
 */
function AgentList({
  agents,
  current,
  sheetModel,
  onBrowse,
  onBack,
  backRow,
}: {
  /** A popover's Back row, under the search field and over the scrolling list. */
  readonly backRow?: React.ReactNode;
  readonly agents: readonly SheetAgent[];
  readonly current: SheetAgent;
  readonly sheetModel: SheetModel;
  readonly onBrowse: (agent: SheetAgent) => void;
  readonly onBack: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  /* As the model list: no keyboard over a list in a phone's drawer. */
  const autoFocusSearch = !useIsInsideDrawer();
  const hosts = [
    ...new Map(
      agents.flatMap((agent) => (agent.kind === 'acp' ? [[agent.hostId, agent.where] as const] : [])),
    ).entries(),
  ];
  const row = (agent: SheetAgent): React.JSX.Element => {
    const isInUse = agent.key === current.key;
    const isRefused = agent.kind === 'acp' && agent.refusal !== undefined;
    return (
      <CommandItem
        key={agent.key}
        value={agent.key}
        keywords={[agent.name]}
        aria-label={[agent.name, isInUse ? 'in use' : undefined, isRefused ? 'unavailable' : undefined]
          .filter(Boolean)
          .join(', ')}
        onSelect={() => {
          onBrowse(agent);
        }}
      >
        <span className='flex w-full min-w-0 items-center justify-between gap-2'>
          <span className='flex min-w-0 items-center gap-2'>
            <SheetAgentGlyph agent={agent} className='size-4 shrink-0' />
            <span className='truncate'>{agent.kind === 'tau' ? agent.name : agent.displayName}</span>
          </span>
          {isRefused ? (
            <span className='flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground'>
              Can&apos;t start
              <CircleAlert aria-hidden='true' />
            </span>
          ) : isInUse ? (
            <span className='flex min-w-0 items-center gap-2 text-xs text-muted-foreground'>
              <span className='truncate'>{sheetModel.name}</span>
              <Check aria-hidden='true' className='text-foreground' />
            </span>
          ) : null}
        </span>
      </CommandItem>
    );
  };
  return (
    <Command
      data-slot='agent-list'
      className='min-h-0 flex-1 bg-transparent'
      defaultValue={current.key}
      onKeyDown={stepBackOnEmptySearch(query, onBack)}
    >
      <CommandInput autoFocus={autoFocusSearch} placeholder='Search agents…' value={query} onValueChange={setQuery} />
      {backRow}
      <CommandList className='max-h-none min-h-0 flex-1'>
        <CommandEmpty className='mx-2'>No agents match “{query}”.</CommandEmpty>
        <CommandGroup>{agents.filter((agent) => agent.kind === 'tau').map((agent) => row(agent))}</CommandGroup>
        {hosts.map(([hostId, where]) => (
          <CommandGroup key={hostId} heading={`${where.charAt(0).toUpperCase()}${where.slice(1)}`}>
            {agents.filter((agent) => agent.kind === 'acp' && agent.hostId === hostId).map((agent) => row(agent))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
}

// ---------------------------------------------------------------------------
// The sheet and its trigger
// ---------------------------------------------------------------------------

/** E5: where the sheet takes focus when it opens — the Model row, now that no control there answers ← →. */
const focusOnOpen = (surface: HTMLElement | undefined): void => {
  surface?.querySelector<HTMLElement>('[data-slot=sheet-model]')?.focus();
};

/** E2: effort is a page of its own, as the agents and the models are. */
type SheetView = 'settings' | 'agents' | 'models' | 'more-models' | 'effort' | 'options'; // E7: 'options' is the Settings page

/** A view's title in a drawer header. */
const viewTitles: Readonly<Record<SheetView, string>> = {
  settings: 'Agent and model',
  agents: 'Agents',
  models: 'Models',
  'more-models': 'More models',
  effort: 'Effort',
  options: 'Settings',
};

const noop = (): void => undefined;

/** Where a page's back row returns to. */
const backLabels: Readonly<Record<SheetView, string>> = {
  settings: 'settings',
  agents: 'settings',
  models: 'settings',
  'more-models': 'models',
  effort: 'settings',
  options: 'settings',
};

function Sheet({
  agents,
  current,
  sheetModel,
  placements,
  agentConfig,
  backRef,
  onRootChange,
  onClose,
}: {
  readonly agents: readonly SheetAgent[];
  readonly current: SheetAgent;
  readonly sheetModel: SheetModel;
  readonly placements: readonly AgentHostPlacementTarget[];
  readonly agentConfig: AgentConfig;
  /** Set while a sub-view is open, so Escape steps back instead of closing the sheet. */
  readonly backRef: React.RefObject<(() => void) | undefined>;
  /** Called with whether the sheet shows its first view, for a host whose header belongs to that view alone. */
  readonly onRootChange?: (isRoot: boolean) => void;
  /** Close the sheet: an update's terminal opens outside it. */
  readonly onClose: () => void;
}): React.JSX.Element {
  const {
    model: { setActiveModel },
    execution: { execution, setActiveExecution },
    canSelectExecution,
  } = useChatComposer();
  const { lastTauExecution } = useModels();
  const [view, setView] = useState<SheetView>('settings');
  const runsOn = useRunsOn(current, placements);
  const settings = runsOn.setting ? [...sheetModel.settings, runsOn.setting] : sheetModel.settings;
  /* The agent whose models the list shows: the chat's own, or one browsed from the agents. */
  const [browseKey, setBrowseKey] = useState(current.key);
  const [isFromAgents, setIsFromAgents] = useState(false);
  const [hasNavigated, setHasNavigated] = useState(false);
  /* Back, or a choice, returns focus to the row the person left from (E5). */
  const returnTo = useRef<'agent' | 'model' | 'effort' | 'options'>('model');
  /* A navigation the focus effect has not answered yet: only that moves focus unasked. */
  const isReturnPending = useRef(false);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const agentRowRef = useRef<HTMLButtonElement>(null);
  const modelRowRef = useRef<HTMLButtonElement>(null);
  const effortRowRef = useRef<HTMLButtonElement>(null);
  const optionsRowRef = useRef<HTMLButtonElement>(null);
  /* One level still shows when "Default" names none: it is then the only way to choose it. */
  const isEffortRecommended = isLevelRecommended(sheetModel);
  const isEffortRowShown =
    sheetModel.levels.length > 1 || (sheetModel.levels.length === 1 && sheetModel.level === undefined);
  const hasChoice = canSelectExecution && agents.some((agent) => agent.key !== current.key);
  const browsed = agents.find((agent) => agent.key === browseKey) ?? current;
  useEffect(() => {
    if (!hasNavigated || view !== 'settings') {
      return;
    }
    /* A choice can remove the row it was made from (the sole effort, once the agent takes it): the model row takes
     * focus then, but only while the removal left focus nowhere; a person who has moved on keeps their place. */
    const isRowGone = returnTo.current === 'effort' && !isEffortRowShown;
    if (!isReturnPending.current && !(isRowGone && document.activeElement === document.body)) {
      return;
    }
    isReturnPending.current = false;
    const row = isRowGone ? 'model' : returnTo.current;
    (({ agent: agentRowRef, model: modelRowRef, effort: effortRowRef, options: optionsRowRef }) as const)[
      row
    ].current?.focus();
  }, [hasNavigated, view, isEffortRowShown]);
  const go = (next: SheetView): void => {
    isReturnPending.current = true;
    setHasNavigated(true);
    setView(next);
  };
  const back = (): void => {
    if (view === 'more-models') {
      go('models');
      return;
    }
    if (view === 'models' && isFromAgents) {
      setIsFromAgents(false);
      go('agents');
      return;
    }
    go('settings');
  };
  /* An open header search closes on Escape before the view steps back (OP91). */
  const searchCloseRef = useRef<(() => boolean) | undefined>(undefined);
  useEffect(() => {
    backRef.current =
      view === 'settings'
        ? undefined
        : () => {
            if (!searchCloseRef.current?.()) {
              back();
            }
          };
  });
  /* Only this computer's CLIs: Tau can neither read nor update a paired host's. */
  const updatePromptFor = (agent: SheetAgent): React.JSX.Element | undefined =>
    agent.kind === 'acp' && agent.hostId === desktopAgentHostId ? (
      <AgentUpdatePrompt agentId={agent.agentId} onUpdate={onClose} />
    ) : undefined;
  const isRootView = view === 'settings';
  useEffect(() => {
    onRootChange?.(isRootView);
  }, [isRootView, onRootChange]);
  const isInsideDrawer = useIsInsideDrawer();
  const isModelView = view === 'models' || view === 'more-models';
  /* The views that draw their own Back: a sheet's model lists in their search header, a popover's searching lists
     under their search field. A refused agent's view lists nothing, so the sheet draws its Back. */
  const isListView =
    (isModelView && !(browsed.kind === 'acp' && browsed.refusal !== undefined)) ||
    (!isInsideDrawer && view === 'agents');
  const popoverBackRow = isInsideDrawer ? undefined : (
    <div className={cn('flex', menuViewHeaderClass)}>
      <ViewStackBack parentLabel={view === 'models' && isFromAgents ? 'agents' : backLabels[view]} onBack={back} />
    </div>
  );
  /* In a phone drawer (its own, or a page pushed in the chat's) the rows are a menu drawer's: grouped cards on the
     drawer's ground, each row a drawer row that lights only while pressed or keyboard-focused, never for the focus the
     drawer moves to it as it opens (Rule 5, OP2). A desktop popover keeps the menu's rows. */
  const rowProperties = isInsideDrawer
    ? ({
        ...drawerRowAttributes,
        highlight: 'focusVisible',
        className: cn(drawerRowClass, 'flex items-center'),
      } as const)
    : ({ highlight: 'focus', className: 'gap-2' } as const);

  const choose = (agent: SheetAgent, choice: string | undefined): void => {
    if (agent.kind === 'tau') {
      const modelId = modelRouteIdSchema.safeParse(choice).data;
      if (modelId === undefined) {
        return;
      }
      if (execution.kind === 'tau') {
        /* Keeps the host and the chosen level; the level is clamped where it is read. */
        setActiveModel(modelId);
      } else {
        /* Back from an external agent: the last Tau level, on this device's own Tau. */
        setActiveExecution({
          ...lastTauExecution,
          model: modelId,
          ...(isDesktopTarget() ? { hostId: desktopAgentHostId } : {}),
        });
      }
    } else {
      const isSameAgent =
        execution.kind === 'acp' && execution.hostId === agent.hostId && execution.agentId === agent.agentId;
      const { model: _model, ...base }: AcpAgentExecution = isSameAgent
        ? execution
        : { kind: 'acp', hostId: agent.hostId, agentId: agent.agentId };
      const thoughtId = configOptionOf(agentConfig, 'thought_level')?.id;
      if (isSameAgent && execution.model !== choice && thoughtId && base.config) {
        const config = Object.fromEntries(Object.entries(base.config).filter(([id]) => id !== thoughtId));
        base.config = Object.keys(config).length === 0 ? undefined : config;
      }
      setActiveExecution(choice === undefined ? base : { ...base, model: choice });
    }
    returnTo.current = 'model';
    setIsFromAgents(false);
    go('settings');
  };

  /* Clipped across only, for the views' horizontal slide: a vertical clip would make the sheet a scroll container, and
     a drawer's view header would then scroll away with the rows instead of sticking under the grabber. */
  return (
    <div ref={surfaceRef} data-slot='agent-sheet' className='w-full overflow-x-clip'>
      {view === 'settings' ? (
        <div
          data-slot='sheet-settings'
          /* Opening is instant; only a return from a sub-view slides. In a drawer its cards part by spacing alone. */
          className={cn(
            'flex flex-col',
            isInsideDrawer && 'gap-4 pt-2 pb-4',
            hasNavigated && viewStackEnterClass('back'),
          )}
        >
          {/* The Agent and Model rows are as tall as a list row: label left, value right. */}
          <div
            data-slot='sheet-rows'
            className={cn('flex flex-col', isInsideDrawer ? drawerGroupCardClass : 'gap-0.5 p-1')}
          >
            {hasChoice ? (
              <MenuItemButton
                ref={agentRowRef}
                data-slot='sheet-agent'
                aria-label={`Agent: ${current.name}. Change`}
                {...rowProperties}
                onClick={() => {
                  returnTo.current = 'agent';
                  go('agents');
                }}
              >
                <span className='shrink-0 text-muted-foreground'>Agent</span>
                <span className='ml-auto flex min-w-0 items-center gap-2'>
                  <SheetAgentGlyph agent={current} className='size-4 shrink-0' />
                  <span className='truncate'>{current.name}</span>
                </span>
                <ChevronRight aria-hidden='true' className='size-3.5 shrink-0 text-muted-foreground' />
              </MenuItemButton>
            ) : null}
            <MenuItemButton
              ref={modelRowRef}
              data-slot='sheet-model'
              aria-label={`Model: ${current.kind === 'acp' ? `${current.name}, ` : ''}${sheetModel.name}. Change`}
              {...rowProperties}
              onClick={() => {
                returnTo.current = 'model';
                setBrowseKey(current.key);
                setIsFromAgents(false);
                go('models');
              }}
            >
              <span className='shrink-0 text-muted-foreground'>Model</span>
              <span className='ml-auto flex min-w-0 items-center gap-2'>
                <span className='[&>svg]:size-4 [&>svg]:grayscale-0'>{sheetModel.glyph}</span>
                <span className='truncate'>{sheetModel.name}</span>
              </span>
              <ChevronRight aria-hidden='true' className='size-3.5 shrink-0 text-muted-foreground' />
            </MenuItemButton>
            {/* E1: Effort is a row like Model — label left, the level right — and drills into its page. */}
            {isEffortRowShown ? (
              <MenuItemButton
                ref={effortRowRef}
                data-slot='sheet-effort'
                aria-label={`Effort for ${current.kind === 'acp' ? `${current.name} ` : ''}${sheetModel.name}: ${sheetModel.level?.name ?? 'not set'}${isEffortRecommended ? ', recommended' : ''}. Change`}
                {...rowProperties}
                onClick={() => {
                  returnTo.current = 'effort';
                  go('effort');
                }}
              >
                <span className='min-w-0 truncate text-muted-foreground'>Effort</span>
                <span data-slot='sheet-effort-value' className='ml-auto flex shrink-0 items-center gap-2'>
                  {isEffortRecommended ? (
                    <Badge variant='muted' data-slot='sheet-effort-recommended' className='shrink-0'>
                      Recommended
                    </Badge>
                  ) : null}
                  {/* OP81: the value is never cut; the label gives way first. */}
                  <span className='shrink-0 whitespace-nowrap'>{sheetModel.level?.name}</span>
                </span>
                <ChevronRight aria-hidden='true' className='size-3.5 shrink-0 text-muted-foreground' />
              </MenuItemButton>
            ) : null}
          </div>
          {runsOn.notice ? <Notice text={runsOn.notice} /> : null}
          {updatePromptFor(current)}
          {/* E7: Settings is a row like the others, naming what is not at its default, and opens its page. */}
          {settings.length > 0 ? (
            <div className={cn('flex flex-col', isInsideDrawer ? drawerGroupCardClass : menuViewFooterClass)}>
              <MenuItemButton
                ref={optionsRowRef}
                data-slot='sheet-options'
                aria-label={['Settings', changedSettings(settings)].filter(Boolean).join(': ') + '. Change'}
                {...rowProperties}
                onClick={() => {
                  returnTo.current = 'options';
                  go('options');
                }}
              >
                <span className='shrink-0 text-muted-foreground'>Settings</span>
                <span data-slot='sheet-settings-summary' className='ml-auto min-w-0 truncate'>
                  {changedSettings(settings)}
                </span>
                <ChevronRight aria-hidden='true' className='size-3.5 shrink-0 text-muted-foreground' />
              </MenuItemButton>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          data-slot={`sheet-${view}`}
          /* Both lists are as tall as their rows: in a popover up to the cap, then they scroll; in a drawer the drawer
             scrolls them, at its full height (OP79), as every command list in a sheet is. */
          className={cn('flex flex-col', !isInsideDrawer && 'max-h-[min(25rem,70vh)]', viewStackEnterClass('forward'))}
        >
          {/* A full-width back row as tall as the list rows below it; in a sheet the models views carry Back in their
              header, beside the search magnifier (OP91). A refused agent's view has no such header, so it keeps the row.
              In a popover a list that searches draws Back under its search field, as a combobox's sub-view does. */}
          {isListView ? null : isInsideDrawer ? (
            /* Every other view's header is a drawer header too: Back at the start, its title centred (Rule 6a). */
            <ComboBoxSearchHeader
              title={viewTitles[view]}
              start={
                <ComboBoxBackAction
                  label={`Back to ${view === 'models' && isFromAgents ? 'agents' : backLabels[view]}`}
                  onBack={back}
                />
              }
              isSearchEnabled={false}
              isSearchOpen={false}
              search=''
              placeholder=''
              onSearchOpenChange={noop}
              onSearchChange={noop}
            />
          ) : (
            popoverBackRow
          )}
          {view === 'options' ? (
            <SettingsPage settings={settings} />
          ) : view === 'effort' ? (
            <EffortList
              agent={current}
              model={sheetModel}
              onChoose={(id) => {
                sheetModel.setLevel(id);
                go('settings');
              }}
              onBack={back}
            />
          ) : view === 'agents' ? (
            <AgentList
              agents={agents}
              current={current}
              sheetModel={sheetModel}
              onBrowse={(agent) => {
                setBrowseKey(agent.key);
                setIsFromAgents(true);
                go('models');
              }}
              onBack={back}
              backRow={popoverBackRow}
            />
          ) : (
            <ModelList
              key={`${browsed.key}:${view}`}
              agent={browsed}
              current={current}
              sheetModel={sheetModel}
              isMore={view === 'more-models'}
              onMore={() => {
                go('more-models');
              }}
              onChoose={choose}
              onBack={back}
              title={view === 'more-models' ? 'More models' : 'Models'}
              backLabel={view === 'models' && isFromAgents ? 'agents' : backLabels[view]}
              searchCloseRef={searchCloseRef}
              backRow={popoverBackRow}
            />
          )}
          {isModelView ? updatePromptFor(browsed) : null}
        </div>
      )}
    </div>
  );
}

/**
 * The model name's stand-in while the catalog has not named it: 80px when the bar has room, and cut like the name
 * when it has not, so the bar's collapse (`useBarCollapse`) measures it as overflowing and lets the kernel, mode and
 * level labels leave first instead of squeezing the trigger under its own content.
 */
function TriggerModelPlaceholder(): React.JSX.Element {
  return (
    <span data-slot='trigger-model-placeholder' aria-hidden='true' className='flex h-3 w-20 min-w-0 overflow-hidden'>
      <span className='h-full w-20 shrink-0 rounded-sm bg-muted' />
    </span>
  );
}

/**
 * The sheet list keeps a box of its own, unlike a combobox's (`contents`): its views swap inside it, and the drawer
 * measures whether its content needs the full snap by watching its own children's boxes, so a view that outgrows the
 * half snap (the models list) still lets the drawer expand.
 */
const sheetListBoxClass = 'block';

/**
 * The trigger, beside Send, and the sheet it opens — a popover on desktop, a
 * drawer on a phone. ⌘/ opens it. Closing hands focus back to the editor unless
 * the person clicked somewhere else (F14).
 *
 * @public
 */
export function ChatAgentSheet({
  agentConfig,
  placements,
  focusEditor,
  onOpen,
  enableShortcut = true,
  trigger: customTrigger,
}: {
  readonly agentConfig: AgentConfig;
  readonly placements: readonly AgentHostPlacementTarget[];
  /** Where focus goes when the sheet closes; without it, focus returns to the trigger. */
  readonly focusEditor?: () => void;
  /** Called each time the sheet opens, so a refused agent the person has since fixed can be listed again. */
  readonly onOpen?: () => void;
  /** Only the composer being typed in owns ⌘/ (F6). */
  readonly enableShortcut?: boolean | (() => boolean);
  /**
   * A control of the caller's own in place of the composer's pill, such as an error card's Switch model: it opens the
   * same sheet, without the pill's tooltip.
   */
  readonly trigger?: React.ReactElement;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const isMobile = useIsMobile();
  const platform = usePlatform();
  const { agents, current } = useSheetAgents(placements);
  const sheetModel = useSheetModel(current, agentConfig);
  const name = triggerName(current, sheetModel);
  const closedOutside = useRef(false);
  /* A caller's trigger, which a phone's page hands focus back to: a tap does not always focus the button it taps. */
  const customTriggerRef = useRef<HTMLElement>(null);
  const backRef = useRef<(() => void) | undefined>(undefined);
  /* Opened from a drawer (the phone's docked chat pane), the sheet is a page pushed in that drawer, never a second
     drawer over it (Mobile UI Policy, Rule 5, OP19). */
  const pushHost = usePushPageHost();
  const isPage = isMobile && pushHost !== undefined;
  const [isRootView, setIsRootView] = useState(true);

  const changeOpen = useCallback(
    (next: boolean) => {
      setIsOpen(next);
      if (next) {
        onOpen?.();
      }
    },
    [onOpen],
  );
  const open = useCallback(() => {
    changeOpen(true);
  }, [changeOpen]);
  useKeybinding(openModelSelectorKeyCombination, open, { enabled: enableShortcut });

  const pageTriggerProps = isPage
    ? ({
        'aria-haspopup': 'dialog',
        'aria-expanded': isOpen,
        'data-state': isOpen ? 'open' : 'closed',
        onClick() {
          changeOpen(!isOpen);
        },
      } as const)
    : undefined;
  const trigger = customTrigger ? (
    <SlotPrimitive.Slot ref={customTriggerRef} data-chat-textarea-focustrap {...pageTriggerProps}>
      {customTrigger}
    </SlotPrimitive.Slot>
  ) : (
    <Button
      {...chatComposerModelPillProps}
      data-slot='agent-trigger'
      data-chat-textarea-focustrap
      aria-label={`Agent and model: ${name}`}
      aria-keyshortcuts={ariaKeyShortcuts(openModelSelectorKeyCombination, platform)}
      {...pageTriggerProps}
    >
      {sheetModel.glyph}
      {sheetModel.isNamePending ? (
        <TriggerModelPlaceholder />
      ) : (
        <span data-slot='trigger-model' className='min-w-0 truncate text-xs'>
          {sheetModel.name}
        </span>
      )}
      {sheetModel.isLevelShown && sheetModel.level ? (
        <span
          data-slot='trigger-level'
          className='shrink-0 text-xs text-muted-foreground group-data-[hide-level]/bar:hidden'
        >
          {sheetModel.level.name}
        </span>
      ) : null}
      {sheetModel.isFast ? <Zap aria-hidden='true' className='size-3 shrink-0 text-muted-foreground' /> : null}
      <ChevronDown aria-hidden='true' className='size-3 shrink-0 text-muted-foreground' />
    </Button>
  );
  const sheet = (
    <Sheet
      agents={agents}
      current={current}
      sheetModel={sheetModel}
      placements={placements}
      agentConfig={agentConfig}
      backRef={backRef}
      onRootChange={setIsRootView}
      onClose={() => {
        changeOpen(false);
      }}
    />
  );
  const onEscapeKeyDown = (event: KeyboardEvent): void => {
    if (backRef.current) {
      event.preventDefault();
      backRef.current();
    }
  };
  const onCloseAutoFocus = (event: Event): void => {
    const wasOutside = closedOutside.current;
    closedOutside.current = false;
    if (!wasOutside && focusEditor) {
      event.preventDefault();
      focusEditor();
    }
  };

  if (isPage) {
    const stepBack = (): void => {
      if (backRef.current) {
        backRef.current();
      } else {
        changeOpen(false);
      }
    };
    return (
      <>
        {trigger}
        {isOpen ? (
          <DrawerPushPage
            data-slot='agent-sheet-page'
            data-chat-textarea-focustrap
            title='Agent and model'
            /* The first view takes the page's Back and title; a view under it brings its own Back. */
            header={isRootView ? undefined : false}
            onBack={stepBack}
            onEscape={() => {
              stepBack();
              return true;
            }}
            {...(customTrigger ? { returnFocus: () => customTriggerRef.current ?? undefined } : {})}
            onClosed={() => {
              /* Without an editor to return to, the page hands focus back to its opener. */
              if (!focusEditor) {
                return false;
              }
              focusEditor();
              return true;
            }}
          >
            <span className='sr-only'>Choose who runs the next turn, on which model, and how hard it thinks.</span>
            <ComboBoxSheetList isPage className={sheetListBoxClass}>
              {sheet}
            </ComboBoxSheetList>
          </DrawerPushPage>
        ) : null}
      </>
    );
  }

  if (isMobile) {
    return (
      <Drawer open={isOpen} onOpenChange={changeOpen}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent
          data-chat-textarea-focustrap
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={onEscapeKeyDown}
        >
          {/* The first view's header is every menu drawer's: Close at the start, the title centred (Rule 6a); a view
              under it brings its own Back header. */}
          {isRootView ? (
            <>
              <DrawerBar
                start={
                  <DrawerClose asChild>
                    <DrawerAction aria-label='Close'>
                      <CloseIcon aria-hidden />
                    </DrawerAction>
                  </DrawerClose>
                }
                end={<span aria-hidden className='size-11' />}
              >
                <DrawerTitle className={cn(drawerBarTitleClass, 'text-center')}>Agent and model</DrawerTitle>
              </DrawerBar>
              <DrawerDivider />
            </>
          ) : (
            <DrawerTitle className='sr-only'>Agent and model</DrawerTitle>
          )}
          <DrawerDescription className='sr-only'>
            Choose who runs the next turn, on which model, and how hard it thinks.
          </DrawerDescription>
          {/* The sheet is shared with a desktop popover; in a drawer it is a responsive combobox's sheet list: its
              hairlines inset, its rows the drawer's row geometry and type, every group a card on the drawer's ground. */}
          <ComboBoxSheetList className={sheetListBoxClass}>{sheet}</ComboBoxSheetList>
        </DrawerContent>
      </Drawer>
    );
  }

  const popover = (
    <Popover open={isOpen} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        {customTrigger ? trigger : <TooltipTrigger asChild>{trigger}</TooltipTrigger>}
      </PopoverTrigger>
      <PopoverContent
        align='end'
        data-chat-textarea-focustrap
        className='w-80 overflow-hidden p-0'
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusOnOpen(event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined);
        }}
        onInteractOutside={() => {
          closedOutside.current = true;
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={onEscapeKeyDown}
      >
        {sheet}
      </PopoverContent>
    </Popover>
  );
  if (customTrigger) {
    return popover;
  }

  return (
    <Tooltip>
      {popover}
      <TooltipContent>
        <span className='flex items-center gap-1.5'>
          {/* The trigger's own name (I6). */}
          Agent and model: {name}
          <KeyShortcut variant='tooltip'>{formatKeyCombination(openModelSelectorKeyCombination, platform)}</KeyShortcut>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
