/* oxlint-disable react/prop-types -- causes false positives, they are actually typed */
import type {
  RegistryWidgetsType,
  TemplatesType,
  UiSchema,
  FieldTemplateProps,
  ObjectFieldTemplateProps,
  IconButtonProps,
  WidgetProps,
  ArrayFieldTemplateProps,
  ArrayFieldItemTemplateProps,
  ErrorListProps,
  RJSFSchema,
} from '@rjsf/utils';
import { getSchemaType } from '@rjsf/utils';
import { ChevronDown, ChevronRight, SearchX, Trash2 } from 'lucide-react';
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { projectParameterField } from '@taucad/parameters';
import type { ParameterManifest } from '@taucad/parameters';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { Input, phoneFieldOutlineClass } from '@taucad/ui/components/input';
import { Label } from '@taucad/ui/components/label';
import { RowLabel } from '@taucad/ui/components/row-label';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { ParametersBoolean } from '#parameters/parameters-boolean.jsx';
import { ParameterSelect } from '#parameters/parameter-select.jsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { cn } from '@taucad/ui/utils/cn';
import { formatDisplayLabel, formatFieldLabel } from '@taucad/ui/utils/label';
import { ModifiedIndicator } from '@taucad/ui/components/modified-indicator';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { PaneVirtualList } from '@taucad/ui/components/pane-virtual-list';
import { paneFieldGroupSpacingClassName } from '@taucad/ui/components/pane-spacing.variants';
import {
  ParameterGroupCard,
  ParameterInfo,
  ParameterPage,
  ParameterPageSections,
  ParameterPushGroup,
  ParameterSection,
  useCanPushParameterPages,
} from '#parameters/parameter-group-card.jsx';
import {
  ParameterFactRow,
  ParameterRulesContext,
  useParameterFacts,
  useParameterRules,
} from '#parameters/parameter-authoring.jsx';
import { ParameterLevelInfo, ParameterLevelNote } from '#parameters/parameter-level-info.jsx';
import { drawerGroupCardClass } from '@taucad/ui/components/drawer';
import { FieldLabelContext, ParametersWidget, projectRowField, useFieldLabel } from '#parameters/parameters-widget.jsx';
import { toDisplayStep, toDisplayValue } from '#parameters/parameters-number.jsx';
import { descriptionRestatesName, parameterFacts } from '#parameters/parameter-facts.js';
import {
  isSchemaMatchingSearch,
  getFieldDefaultValue,
  getDiscriminatedUnionInfo,
  isObjectLikeSchema,
} from '#parameters/rjsf-utils.js';
import { hasCustomValue } from '#utils/object.js';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { InlineCode } from '@taucad/ui/components/inline-code';
import { rjsfLayoutContext, useRjsfLayoutContext } from '#parameters/rjsf-context.js';
import { toInstancePointer, useRenderedFieldPath } from '#parameters/rjsf-field-path.jsx';
import type { RJSFContext, RjsfLayoutContextValue } from '#parameters/rjsf-context.js';

/* A Parameters field keeps its own look, the phone capsule included, until the Parameters redesign decides it. */
const parameterInputClass = cn(
  'h-(--param-field-h) w-full rounded-(--param-field-radius) border-border/50 bg-muted pr-6 pl-2 text-right text-sm text-(--param-field-color) shadow-none transition-colors hover:border-border hover:text-(--param-field-color-focus) focus-visible:border-border focus-visible:text-(--param-field-color-focus)',
  phoneFieldOutlineClass,
);

const ArrayItemRemoveAction = ({ action }: { readonly action: RjsfLayoutContextValue['arrayItemAction'] }) => {
  if (!action) {
    return null;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* The sidebar row's action: 24 px, nested-action tone, so it reads as a surface on the lit header. */}
        <Button
          type='button'
          variant='nested'
          size='icon-xs'
          className='mr-1 shrink-0'
          aria-label={action.label}
          onClick={(event) => {
            event.stopPropagation();
            action.onRemove();
          }}
        >
          <Trash2 aria-hidden='true' />
        </Button>
      </TooltipTrigger>
      <TooltipContent side='left'>{action.label}</TooltipContent>
    </Tooltip>
  );
};

/**
 * Whether this form lays its groups out as phone drawer pages: on a phone inside a push host (a docked workbench drawer,
 * a responsive menu's drawer or the Settings page) every schema form does, whoever renders it, so no surface can keep
 * the desktop disclosures on a phone by forgetting to opt in. A page shows its top-level groups as labelled sections,
 * open; a group inside one is a row that pushes its own page; a choice is a row that pushes its options.
 *
 * @returns Whether groups and choices lay out as pages.
 */
function useIsPushNesting(): boolean {
  return useCanPushParameterPages();
}

type SchemaUtils = ObjectFieldTemplateProps<
  Record<string, unknown>,
  RJSFSchema,
  RJSFContext
>['registry']['schemaUtils'];

/**
 * Whether a schema is a choice between schemas (`oneOf`, `anyOf`) that renders as a group: a choice of constants (an
 * OpenSCAD labelled dropdown, `oneOf` of `const`s) is one select field, not a group.
 */
function isChoiceSchema(schema: RJSFSchema, schemaUtils: SchemaUtils): boolean {
  return (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) && !schemaUtils.isSelect(schema);
}

/** Whether a schema renders as a group (an object, an array, a union or a choice) rather than one field row. */
function isGroupSchema(schema: RJSFSchema, schemaUtils: SchemaUtils): boolean {
  return (
    isObjectLikeSchema(schema) ||
    (getSchemaType(schema) === 'array' && !schemaUtils.isMultiSelect(schema)) ||
    isChoiceSchema(schema, schemaUtils)
  );
}

/** The layout of a group's fields on a phone page: fields of the page itself, or rows of a section's card. */
const pageLevelLayout: RjsfLayoutContextValue = { pushLevel: 'page' };
const sectionLevelLayout: RjsfLayoutContextValue = { pushLevel: 'section' };

function useParameterDisclosure(formContext: RJSFContext, id: string) {
  const { arrayDisclosure } = useRjsfLayoutContext();
  const path = useRenderedFieldPath()?.path;
  const disclosureKey =
    arrayDisclosure && path
      ? `${arrayDisclosure.key}/${JSON.stringify(path.slice(arrayDisclosure.parentDepth + 1))}`
      : id;
  const [isOpen, setLocalOpen] = useState(
    () => formContext.disclosure?.choices.get(disclosureKey) ?? formContext.allExpanded,
  );
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Follow the owner's explicit Expand/Collapse all generation.
    setLocalOpen(formContext.disclosure?.choices.get(disclosureKey) ?? formContext.allExpanded);
  }, [formContext.allExpanded, formContext.disclosure, disclosureKey]);
  const setIsOpen = useCallback(
    (next: boolean) => {
      formContext.disclosure?.choices.set(disclosureKey, next);
      setLocalOpen(next);
    },
    [formContext.disclosure, disclosureKey],
  );
  return [isOpen, setIsOpen] as const;
}

/**
 * A discriminated union's body in a disclosure: the discriminator's name and select on the first row, the branch's
 * fields under it. A phone page draws rows instead, the select's own first.
 */
const compositeBodyClassName =
  'grid grid-cols-[minmax(0,40%)_minmax(0,1fr)] items-center [&>.panel]:contents [&>.panel>.field-group]:col-span-2 [&>.panel>[data-slot=parameter-field]]:col-span-2 [&>.panel>.form-group]:col-start-2 [&>.panel>.form-group]:row-start-1 [&>.panel>.form-group]:flex [&>.panel>.form-group]:justify-end [&>.panel>.form-group]:py-1.5 [&>.panel>.form-group]:pr-2.5 max-md:[&>.panel>.form-group]:pr-4';

function CompositeFieldTemplate({
  children,
  formData,
  label,
  schema,
  formContext,
  id,
  action,
}: {
  readonly children: React.ReactNode;
  readonly formData: unknown;
  readonly label: string;
  readonly schema: RJSFSchema;
  readonly formContext: RJSFContext;
  readonly id: string;
  readonly action?: RjsfLayoutContextValue['arrayItemAction'];
}): React.ReactNode {
  'use no memo';

  const union = getDiscriminatedUnionInfo(schema);
  const { arrayDisclosure } = useRjsfLayoutContext();
  const isPushNesting = useIsPushNesting();
  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, id);
  const selectedBranchContext = useMemo<RjsfLayoutContextValue>(
    () => ({
      embeddedDiscriminator: union?.discriminator,
      arrayDisclosure,
      pushLevel: 'section',
    }),
    [union?.discriminator, arrayDisclosure],
  );
  const { pushLevel } = useRjsfLayoutContext();

  useEffect(() => {
    if (formContext.searchTerm.trim().length > 0) {
      // oxlint-disable-next-line react/set-state-in-effect -- The `use no memo` boundary preserves synchronous RJSF search expansion.
      setIsOpen(true);
    }
  }, [formContext.searchTerm]);

  if (!union) {
    return children;
  }

  const selectedValue =
    typeof formData === 'object' && formData !== null
      ? (formData as Record<string, unknown>)[union.discriminator]
      : undefined;
  const selectedIndex = union.values.findIndex((value) => Object.is(value, selectedValue));
  const selectedBranch = union.branches[Math.max(0, selectedIndex)];
  const propertyCount = Object.keys(selectedBranch?.properties ?? {}).length;
  const prettyTitle = formatFieldLabel(label, schema.title);
  const discriminatorLabel = formatDisplayLabel(union.discriminator);
  const count = <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>({propertyCount})</span>;

  /* On a phone page the discriminator's select draws its own row (`SelectWidget`), the first of the card's rows, and
   * the branch's fields follow it as rows: no grid joins a name to a select. */
  if (isPushNesting && pushLevel !== 'section') {
    return (
      <ParameterSection
        title={prettyTitle}
        searchTerm={formContext.searchTerm}
        headerActions={<ArrayItemRemoveAction action={action} />}
      >
        <rjsfLayoutContext.Provider value={selectedBranchContext}>{children}</rjsfLayoutContext.Provider>
      </ParameterSection>
    );
  }

  if (isPushNesting) {
    return (
      <ParameterPushGroup
        title={prettyTitle}
        trailing={count}
        headerActions={<ArrayItemRemoveAction action={action} />}
      >
        <rjsfLayoutContext.Provider value={selectedBranchContext}>{children}</rjsfLayoutContext.Provider>
      </ParameterPushGroup>
    );
  }

  const discriminatorName = (
    <span className='col-start-1 row-start-1 truncate px-2.5 text-sm text-muted-foreground max-md:px-4'>
      {discriminatorLabel}
    </span>
  );

  return (
    <ParameterGroupCard
      title={prettyTitle}
      searchTerm={formContext.searchTerm}
      trailing={count}
      isOpen={isOpen}
      headerActions={<ArrayItemRemoveAction action={action} />}
      bodyClassName={compositeBodyClassName}
      onOpenChange={setIsOpen}
    >
      {discriminatorName}
      <rjsfLayoutContext.Provider value={selectedBranchContext}>{children}</rjsfLayoutContext.Provider>
    </ParameterGroupCard>
  );
}

/*
 * OP15 and OP59 at phone width: the box of a row of a parameter card, which a field, a group that pushes a page and a
 * union's or a choice's own select all draw. It is at least the 44px touch row, its text 16px from the card's edge.
 *
 * Every row draws the hairline on the pixel above its top edge, from the row text to the card's trailing content edge,
 * and the card, which clips, hides the first row's. A row never tests what precedes it, so the row after a union's
 * select, the rows of a list's items and a row behind any wrapper are all parted the same way. From `md` up nothing
 * changes.
 */
const phoneRowClassName =
  "max-md:relative max-md:min-h-touch-row max-md:px-4 max-md:py-1 max-md:before:pointer-events-none max-md:before:absolute max-md:before:inset-x-4 max-md:before:-top-px max-md:before:border-t max-md:before:border-border max-md:before:content-['']";

/** A field's row: its line, help and errors stack, centred in the row's height. */
const phoneFieldRowClassName = cn('max-md:my-0 max-md:justify-center', phoneRowClassName);

/*
 * The anatomy of a field's row on a phone, as an iOS grouped row (Mobile UI Policy, Rule 5): the name with its
 * description directly under it (`RowLabel`, the label every drawer row draws) in one text column, and the control
 * centred on that column at the row's trailing edge. The description is never a line of its own under the control,
 * where it sat nearer the next row's hairline than its own name.
 *
 * `field`: a control that needs room (a number, text or colour field) keeps the pane's 40/60 split, on a phone as on
 * desktop, and a phone's description wraps in the name's column. `compact`: a phone's control that is only a value (a
 * switch, or a select's value and chevron) takes its own width, at most 60%, and the text takes the rest.
 */
const fieldRowAnatomy = {
  field: { text: 'shrink-0 @[240px]/parameter:w-[40%]', line: '', control: 'flex-1' },
  compact: { text: 'flex-1', line: 'max-md:gap-3', control: 'max-w-[60%] flex-none' },
} as const;

/*
 * The block padding of a field's row on a phone: 4px around a 36px control makes the 44px touch row, and a row with a
 * description takes the described drawer row's 10px (`DrawerCheckboxRow`), so its two lines sit clear of the hairlines.
 *
 * A switch line takes the same padding as its reach: the line holds the switch's row-wide target, so it takes in the
 * row's padding above and below it with a negative margin its own padding cancels (as a Settings switch row does). The
 * target is then the row's full height and nothing moves.
 */
const phoneRowPadding = {
  plain: { row: 'max-md:py-1', switchReach: 'max-md:-my-1 max-md:py-1' },
  described: { row: 'max-md:py-2.5', switchReach: 'max-md:-my-2.5 max-md:py-2.5' },
} as const;

/** What an info glyph beside a field's name says Tau guessed about it. */
type InferredHint = 'Inferred unit' | 'Inferred semantics';

/**
 * The explanation a phone's info page gives for a guessed field.
 *
 * @param hint - What Tau guessed.
 * @param name - The field's name.
 * @returns The page's text.
 */
const inferredHintText = (hint: InferredHint, name: string): string =>
  hint === 'Inferred unit'
    ? `Tau guessed the unit of ${name} because the model does not declare one. Declare it in the model to make it exact.`
    : `Tau guessed what ${name} measures because the model does not declare it. Declare it in the model to make it exact.`;

/** The name of a pushed choice's own select (its `Type`), which sits in no field row. */
const choiceLabelContext = createContext<string | undefined>(undefined);

/** What a choice's own select row is called on a phone page: it picks which schema the fields under it follow. */
const choiceRowName = 'Type';

/** The layout a pushed choice gives its chosen schema: its object's fields join the choice's card. */
const choiceBranchLayout: RjsfLayoutContextValue = {
  isChoiceBranch: true,
  pushLevel: 'section',
};

/** A group's row in its level's card when groups push pages: a field row, with the row as its trigger's target. */
const pushGroupRowClassName = cn('flex flex-col', phoneFieldRowClassName);

// Custom Field Template with Reset Button and Search Filtering
// oxlint-disable-next-line complexity -- consider refactoring.
function FieldTemplate(props: FieldTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>): React.ReactNode {
  const { label, help, description, errors, children, schema, formData, id, registry } = props;
  const { formContext } = registry;
  const layoutContext = useRjsfLayoutContext();
  const renderedField = useRenderedFieldPath();
  const fieldPath = renderedField?.path;
  const ancestorMatches =
    fieldPath?.slice(0, -1).some((segment) => formContext.shouldShowField(formatDisplayLabel(segment))) ?? false;
  const instancePointer = fieldPath === undefined ? undefined : toInstancePointer(fieldPath);
  const { parameterManifest, parameterGroup, parameterEdit } = formContext;
  const levels = parameterEdit.kind === 'authoritative' ? parameterEdit.commit.levels : undefined;
  const isPushNesting = useIsPushNesting();
  /* The viewport the row's `max-md:` classes follow: a phone's row holds its description in its text column. */
  const isPhoneRow = useIsMobile();
  /* A phone's row pushes the parameter's own page (Parameter Presentation Policy, rule 9). */
  const [isPageOpen, setIsPageOpen] = useState(false);
  /* Every field template re-renders on each filter keystroke; the projection depends on none of it.
   * A group's pointer has no binding, so projecting it returns at once. */
  const fieldProjection = useMemo(
    () =>
      instancePointer === undefined
        ? undefined
        : projectParameterField(parameterManifest, instancePointer, {}, parameterGroup),
    [instancePointer, parameterGroup, parameterManifest],
  );

  if (layoutContext.embeddedDiscriminator !== undefined && layoutContext.embeddedDiscriminator === fieldPath?.at(-1)) {
    return null;
  }

  const discriminatedUnion = getDiscriminatedUnionInfo(schema);
  if (discriminatedUnion) {
    if (formContext.searchTerm && !ancestorMatches && !isSchemaMatchingSearch(schema, formContext.searchTerm, label)) {
      return null;
    }

    const isPushRow = isPushNesting && layoutContext.pushLevel === 'section';
    return (
      <div
        data-slot={isPushRow ? 'parameter-field' : 'field-group'}
        className={
          isPushRow
            ? pushGroupRowClassName
            : isPushNesting
              ? 'field-group'
              : cn('field-group group/field-group', paneFieldGroupSpacingClassName)
        }
      >
        <CompositeFieldTemplate
          id={id}
          formData={formData}
          label={label}
          schema={schema}
          formContext={formContext}
          action={layoutContext.arrayItemAction}
        >
          {children}
        </CompositeFieldTemplate>
      </div>
    );
  }

  if (isObjectLikeSchema(schema) || schema.type === 'array') {
    const isRoot = id === formContext.idPrefix;

    // If we're searching and this object/array has no matching nested properties, don't render it
    if (
      !isRoot &&
      formContext.searchTerm &&
      !ancestorMatches &&
      !isSchemaMatchingSearch(schema, formContext.searchTerm, label)
    ) {
      return null;
    }

    /* A pushed choice's chosen object, and a union's chosen branch, is no group of its own: its fields are rows of
     * the card its select's row heads. */
    const isUnionBranch =
      layoutContext.embeddedDiscriminator !== undefined &&
      Object.hasOwn(schema.properties ?? {}, layoutContext.embeddedDiscriminator);
    if (isPushNesting && !isRoot && (layoutContext.isChoiceBranch === true || isUnionBranch)) {
      return (
        <div data-slot='field-group' className='field-group'>
          {children}
        </div>
      );
    }

    /* On a phone page, a group inside a section is one row of the section's card; a group of the page itself is a
     * labelled section, which its template draws (the root is the page). */
    if (isPushNesting && !isRoot) {
      return layoutContext.pushLevel === 'section' ? (
        <div data-slot='parameter-field' className={pushGroupRowClassName}>
          {children}
        </div>
      ) : (
        <div data-slot='field-group' className='field-group'>
          {children}
        </div>
      );
    }

    return (
      <div data-slot='field-group' className={cn('field-group group/field-group', paneFieldGroupSpacingClassName)}>
        {children}
      </div>
    );
  }

  // Always call hooks at the very top level
  const prettyLabel = formatFieldLabel(label, schema.title);
  const authoredDescription = typeof schema.description === 'string' ? schema.description : '';
  /* A description that only repeats the name does no work as a second line (Parameter Presentation Policy, rule 4);
   * the filter still matches the authored text. The groups above the field name it too, by the titles they show:
   * "Blade thickness." says nothing under Blades, Thickness. A heading the model gives a root field
   * is one of them; on a nested field it is not shown (`groupProperties`). */
  const heading =
    instancePointer === undefined || fieldPath?.length !== 1
      ? undefined
      : parameterManifest.authoring?.fields?.[instancePointer]?.group;
  const namedBy = [heading ?? '', ...(renderedField?.labels.slice(0, -1) ?? []), prettyLabel].join(' ');
  const descriptionText = descriptionRestatesName(authoredDescription, namedBy) ? '' : authoredDescription;

  // Check if we need to filter this field
  if (formContext.searchTerm) {
    // Check if this field matches the search
    const labelMatches = formContext.shouldShowField(prettyLabel);
    const descriptionMatches = authoredDescription && formContext.shouldShowField(authoredDescription);

    const shouldShow = labelMatches || descriptionMatches || ancestorMatches;

    if (!shouldShow) {
      return null;
    }
  }

  /* Pushed, a choice between schemas (`oneOf`, `anyOf`) is a group: its row pushes a page with the choice and the
   * chosen schema's fields as rows. */
  if (isPushNesting && isChoiceSchema(schema, registry.schemaUtils)) {
    const choiceName = `${prettyLabel} type`;
    /* The choice's own select draws the card's first row, `Type` (`SelectWidget`); the chosen schema's rows follow. */
    const choiceBody = (
      <choiceLabelContext.Provider value={choiceName}>
        <rjsfLayoutContext.Provider value={choiceBranchLayout}>{children}</rjsfLayoutContext.Provider>
      </choiceLabelContext.Provider>
    );
    if (layoutContext.pushLevel !== 'section') {
      return (
        <div data-slot='field-group' className='field-group'>
          <ParameterSection
            title={prettyLabel}
            searchTerm={formContext.searchTerm}
            description={descriptionText || undefined}
          >
            {choiceBody}
          </ParameterSection>
        </div>
      );
    }
    return (
      <div data-slot='parameter-field' className={pushGroupRowClassName}>
        <ParameterPushGroup title={prettyLabel} description={descriptionText || undefined}>
          {choiceBody}
        </ParameterPushGroup>
      </div>
    );
  }

  // Get the appropriate default value (handles array items specially)
  const defaultValue =
    formContext.defaultParameters && fieldPath !== undefined
      ? getFieldDefaultValue({
          fieldPath,
          formData,
          schemaDefault: schema.default,
          defaultParameters: formContext.defaultParameters,
        })
      : schema.default;

  const fieldHasValue =
    fieldPath !== undefined &&
    (Object.is(formData, null) ? !Object.is(defaultValue, null) : hasCustomValue(formData, defaultValue, fieldPath));
  const canReset = !(renderedField?.isArrayItem && defaultValue === undefined);
  const inferredHint: InferredHint | undefined =
    fieldProjection?.guessed === true
      ? fieldProjection.inferredFields?.includes('unit') === true
        ? 'Inferred unit'
        : 'Inferred semantics'
      : undefined;

  const handleReset = () => {
    if (fieldPath !== undefined && canReset) {
      /* A text the field refused is a draft, not its value: left behind, the row would show it over the default. */
      if (parameterEdit.kind === 'authoritative' && instancePointer !== undefined) {
        parameterEdit.commit.setDraft(instancePointer, undefined);
      }
      formContext.resetSingleParameter({ fieldPath, defaultValue });
    }
  };

  /* A boolean drawn as a switch makes its whole row the switch's hit target, not only the 17px
   * switch (canvas review R2): the name is the switch's label, and the label's ::after covers the
   * row, so a tap anywhere in it toggles; the reset and hint buttons sit above it as their own
   * targets. Under a coarse pointer the row is a 44px touch row at phone width, as every switch row is (Mobile UI
   * Policy, Rule 1), and the 32px compact touch row from `md` up (Rule 10); and the switch itself hosts the row-wide target (`data-switch-row`, the shared
   * switch's row host), so the tap lands on the switch; the switch keeps its own box. Under a coarse pointer the boolean
   * widget goes further and makes the row the control (`ParametersBoolean`'s `isRowControl`): one `switch` filling this
   * `relative` row, drawn as the 44px touch row with the track at its end (Rules 1 and 2). The overlay and cursor attach
   * only to a rendered switch, so a boolean a uiSchema draws as a select keeps a plain select. */
  /* The type the widget resolves, so a nullable boolean (`['boolean', 'null']`) is a switch row too. */
  const isSwitchRow = getSchemaType(schema) === 'boolean';
  const isSwitchDisabled = props.disabled || props.readonly;
  const fieldName = (
    <span
      className={cn(
        /* A phone's name wraps to a second line before it is cut: the name is what the row is. */
        'min-w-0 truncate text-sm max-md:line-clamp-2 max-md:break-words max-md:whitespace-normal',
        fieldHasValue ? 'font-medium text-foreground' : 'font-normal text-muted-foreground',
        /* OP16 (adopted by OP42): a leaf field's name is regular weight at phone width; only the group label is strong. */
        'max-md:font-normal',
        /* A pushed form's rows read as drawer rows: every name in the foreground, as its group rows' are. */
        isPushNesting && 'text-foreground',
      )}
      role='group'
      aria-label={`Parameter: ${prettyLabel}`}
    >
      <HighlightText text={prettyLabel} searchTerm={formContext.searchTerm} />
    </span>
  );

  /* On a phone a switch, and a select that pushes its options, are only a value at the row's end. */
  const anatomy =
    fieldRowAnatomy[
      isPhoneRow && (isSwitchRow || (isPushNesting && registry.schemaUtils.isSelect(schema))) ? 'compact' : 'field'
    ];
  const padding = phoneRowPadding[isPhoneRow && descriptionText ? 'described' : 'plain'];
  const fieldDescription = descriptionText ? (
    <HighlightText text={descriptionText} searchTerm={formContext.searchTerm} />
  ) : undefined;
  /* On a phone inside a drawer every field has its own page; a control that needs room moves to it while it is open,
   * and a switch or a select's value stays in its row. */
  const hasPage =
    formContext.hasFieldPages === true &&
    isPhoneRow &&
    isPushNesting &&
    instancePointer !== undefined &&
    fieldProjection !== undefined;
  const movesToPage = hasPage && anatomy === fieldRowAnatomy.field && isPageOpen;
  const control = <FieldLabelContext.Provider value={prettyLabel}>{children}</FieldLabelContext.Provider>;
  const fieldNameLine = (
    <>
      <span className='flex min-w-0 items-center gap-0.5'>
        {isSwitchRow ? (
          <Label htmlFor={id} className={cn('min-w-0', !isSwitchDisabled && 'cursor-action')}>
            {fieldName}
          </Label>
        ) : (
          fieldName
        )}
        {hasPage ? (
          <ParameterPage
            name={prettyLabel}
            isOpen={isPageOpen}
            control={movesToPage ? control : undefined}
            description={fieldDescription}
            level={levels === undefined ? undefined : <ParameterLevelNote source={levels} pointer={instancePointer} />}
            facts={rowFacts({ formContext, instancePointer, defaultValue })}
            note={inferredHint === undefined ? undefined : inferredHintText(inferredHint, prettyLabel)}
            isChanged={fieldHasValue}
            onReset={canReset ? handleReset : undefined}
            onOpenChange={setIsPageOpen}
          />
        ) : inferredHint ? (
          <ParameterInfo label={`${inferredHint} for ${prettyLabel}`} title={inferredHint}>
            {inferredHintText(inferredHint, prettyLabel)}
          </ParameterInfo>
        ) : null}
      </span>
      {fieldHasValue && hasPage ? (
        /* A phone's changed row carries the mark alone: its page holds Reset, so the row keeps its height and one
         * glyph. */
        <span
          role='img'
          aria-label='Changed from default'
          data-slot='parameter-changed'
          className='size-1.5 shrink-0 rounded-full bg-warning'
        />
      ) : fieldHasValue && canReset ? (
        <ModifiedIndicator
          onReset={handleReset}
          tooltip={`Reset ${prettyLabel}`}
          tooltipSide='left'
          className='z-10 group-hover/field:**:data-[slot=dot]:opacity-0 group-hover/field:**:data-[slot=icon]:opacity-100'
        />
      ) : null}
      {levels === undefined || instancePointer === undefined || hasPage ? null : (
        <ParameterLevelInfo source={levels} pointer={instancePointer} name={prettyLabel} />
      )}
    </>
  );
  const facts =
    formContext.isShowingDetails === true && !hasPage && instancePointer !== undefined && fieldProjection !== undefined
      ? rowFacts({ formContext, instancePointer, defaultValue })
      : undefined;

  return (
    <div
      data-slot='parameter-field'
      className={cn(
        'group/field @container/parameter my-1.5 flex flex-col gap-0.5 px-2.5 transition-colors',
        phoneFieldRowClassName,
        padding.row,
      )}
    >
      <div
        data-switch-row={isSwitchRow ? '' : undefined}
        className={cn(
          'flex items-center gap-2 @[240px]/parameter:flex-row',
          anatomy.line,
          isSwitchRow &&
            /* The label's ::after spreads the switch's hit area across the row while the row holds the switch (a
             * coarse pointer's row control covers the row itself). The row tests that and its label reads it (I7). */
            "relative min-h-(--param-field-h) pointer-coarse:min-h-touch-row md:pointer-coarse:min-h-8 has-[[data-slot=switch]]:[--param-switch-hit:''] [&_label]:after:absolute [&_label]:after:inset-0 [&_label]:after:content-(--param-switch-hit)",
          isSwitchRow && padding.switchReach,
          isSwitchRow && !isSwitchDisabled && '[&_[data-slot=switch]]:cursor-action',
        )}
      >
        {isPhoneRow ? (
          <RowLabel description={fieldDescription} className={anatomy.text}>
            <span className='flex min-w-0 items-center gap-1.5'>{fieldNameLine}</span>
          </RowLabel>
        ) : (
          <div className={cn('flex min-w-0 items-center gap-1.5', anatomy.text)}>{fieldNameLine}</div>
        )}
        <div
          className={cn(
            'flex min-w-0 items-center justify-end gap-2',
            anatomy.control,
            /* A coarse pointer's row control draws the switch out of flow, at the row's end: the column keeps the
             * switch's width (`md`, 40px) free of the text. */
            isPhoneRow && isSwitchRow && 'min-w-10',
          )}
        >
          {movesToPage ? null : control}
        </div>
      </div>
      {fieldDescription === undefined ? (
        authoredDescription ? null : (
          description
        )
      ) : isPhoneRow ? null : (
        <div className='text-xs text-muted-foreground'>{fieldDescription}</div>
      )}
      {facts === undefined || facts.length === 0 ? null : (
        <ul
          data-slot='parameter-facts'
          aria-label={`Details for ${prettyLabel}`}
          className='flex flex-wrap gap-x-1.5 text-xs text-muted-foreground tabular-nums'
        >
          {facts.map((fact, index) => (
            <li key={`${fact.label ?? ''}:${fact.value}`} className='flex min-w-0 items-baseline gap-x-1.5'>
              <span className='min-w-0 break-words'>
                {fact.label === undefined ? null : `${fact.label} `}
                {fact.isCode === true ? <code className='font-mono'>{fact.value}</code> : fact.value}
              </span>
              {/* The separator trails its fact, so a wrapped line never starts with one. */}
              {index < facts.length - 1 ? <span aria-hidden>·</span> : null}
            </li>
          ))}
        </ul>
      )}
      {help}
      {errors}
    </div>
  );
}

/**
 * The facts a row's Details line prints, in the unit the row shows.
 *
 * @param input - The form context, the field's pointer and its default.
 * @returns The facts.
 */
function rowFacts({
  formContext,
  instancePointer,
  defaultValue,
}: {
  readonly formContext: RJSFContext;
  readonly instancePointer: string;
  readonly defaultValue: unknown;
}): ReturnType<typeof parameterFacts> {
  const projection = projectRowField({
    parameterManifest: formContext.parameterManifest,
    instancePointer,
    lengthSymbol: formContext.units.length.displaySymbol,
    parameterGroup: formContext.parameterGroup,
  });
  return parameterFacts({
    projection,
    defaultValue,
    toDisplay: (value) => toDisplayValue(projection, value),
    toDisplayStep: (value) => toDisplayStep(projection, value),
    locale: globalThis.navigator.language,
  });
}

// Custom Object Field Template with Collapsible and Search Filtering
function ObjectFieldTemplate(
  props: ObjectFieldTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>,
): React.ReactNode {
  'use no memo';

  const { title, description, properties, fieldPathId, registry, schema, optionalDataControl, formData } = props;

  const { formContext } = registry;
  const layoutContext = useRjsfLayoutContext();
  const descendantLayout = useMemo<RjsfLayoutContextValue>(
    () => ({ arrayDisclosure: layoutContext.arrayDisclosure }),
    [layoutContext.arrayDisclosure],
  );
  const sectionLayout = useMemo<RjsfLayoutContextValue>(
    () => ({
      arrayDisclosure: layoutContext.arrayDisclosure,
      pushLevel: 'section',
    }),
    [layoutContext.arrayDisclosure],
  );

  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, fieldPathId.$id);
  const isRoot = fieldPathId.$id === formContext.idPrefix;
  const isPushNesting = useIsPushNesting();
  const rules = useParameterRules(formContext.parameterManifest, isRoot ? formData : undefined);

  // Check if the group should be visible by checking:
  // 1. If the group title itself matches the search term, OR
  // 2. If any child properties (or their nested children) match
  const prettyTitle = formatFieldLabel(title, schema.title);
  const groupTitleMatches = formContext.shouldShowField(prettyTitle);

  // Use the schema to check if any nested properties match
  const hasMatchingNestedProperties = isSchemaMatchingSearch(schema, formContext.searchTerm);

  // Show the group if either the title matches OR any nested properties match
  const groupPath = useRenderedFieldPath()?.path;
  const ancestorMatches =
    groupPath?.some((segment) => formContext.shouldShowField(formatDisplayLabel(segment))) ?? false;
  const shouldShowGroup = groupTitleMatches || hasMatchingNestedProperties || ancestorMatches;

  // Force group open when there's an active search and this group has matches
  useEffect(() => {
    const hasActiveSearch = formContext.searchTerm.trim().length > 0;
    if (hasActiveSearch && shouldShowGroup) {
      // oxlint-disable-next-line react/set-state-in-effect -- The `use no memo` boundary preserves synchronous RJSF search expansion.
      setIsOpen(true);
    }
  }, [formContext.searchTerm, shouldShowGroup]);

  if (isRoot && isPushNesting) {
    const page = (
      <ParameterPageProperties
        className={cn('properties', formContext.rootPresentation === 'catalog' && 'pb-4')}
        properties={properties}
        schema={schema}
        formData={formData}
        registry={registry}
        title={prettyTitle}
        isRoot
      />
    );
    if (formContext.rootPresentation === 'embedded') {
      return <ParameterRulesContext.Provider value={rules}>{page}</ParameterRulesContext.Provider>;
    }
    return (
      <ParameterRulesContext.Provider value={rules}>
        {/* Hidden while the page after it shows a field or a section. */}
        <PanelEmptyState
          icon={SearchX}
          title={`No parameters matching "${formContext.searchTerm}"`}
          className='no-params break-all [&:has(~.properties_[data-slot=parameter-field])]:hidden [&:has(~.properties_[data-slot=parameter-section])]:hidden'
        />
        {page}
      </ParameterRulesContext.Provider>
    );
  }

  if (isRoot) {
    const { ungrouped, groups } = groupProperties(properties, schema, formContext.parameterManifest);
    const body = (
      <>
        <ParameterPropertyList
          properties={ungrouped}
          schema={schema}
          searchTerm={formContext.searchTerm}
          title={prettyTitle}
        />
        {groups.map((group) => (
          <AuthoredGroup key={group.title} group={group} schema={schema} formContext={formContext} />
        ))}
        {formContext.rootPresentation === 'catalog' ? (
          <ParameterFactsGroup formContext={formContext} formData={formData} />
        ) : null}
      </>
    );
    if (formContext.rootPresentation === 'embedded') {
      return (
        <div data-slot='embedded-form-root' className='properties empty:hidden'>
          <ParameterRulesContext.Provider value={rules}>{body}</ParameterRulesContext.Provider>
        </div>
      );
    }

    return (
      <div>
        {/* Hidden while the catalog after it lists anything: a test of its own later sibling (I7). */}
        <PanelEmptyState
          icon={SearchX}
          title={`No parameters matching "${formContext.searchTerm}"`}
          className='no-params break-all [&:has(~.properties:not(:empty))]:hidden'
        />
        <div
          data-slot='parameter-catalog'
          className='properties m-2 overflow-hidden rounded-md border border-border bg-card p-1 empty:hidden max-md:m-0 max-md:border-0 max-md:bg-transparent max-md:p-0 max-md:pb-4'
        >
          <ParameterRulesContext.Provider value={rules}>{body}</ParameterRulesContext.Provider>
        </div>
      </div>
    );
  }

  const isEmbeddedUnionBranch =
    layoutContext.embeddedDiscriminator !== undefined &&
    Object.hasOwn(schema.properties ?? {}, layoutContext.embeddedDiscriminator);

  if (isEmbeddedUnionBranch) {
    return (
      <>
        {description ? <div className='px-2.5 py-1.5 text-xs text-muted-foreground'>{description}</div> : null}
        <ParameterPropertyList
          properties={properties}
          schema={schema}
          searchTerm={formContext.searchTerm}
          title={prettyTitle}
        />
      </>
    );
  }

  if (isPushNesting && layoutContext.isChoiceBranch === true) {
    return (
      <rjsfLayoutContext.Provider value={sectionLayout}>
        {optionalDataControl}
        <ParameterPropertyList
          properties={properties}
          schema={schema}
          searchTerm={formContext.searchTerm}
          title={prettyTitle}
        />
      </rjsfLayoutContext.Provider>
    );
  }

  // Don't render the group if neither title nor children would be visible
  if (!shouldShowGroup) {
    return null;
  }

  const totalPropertiesCount = properties.length;

  // Calculate filtered count when searching
  const isFiltering = formContext.searchTerm.trim().length > 0;
  const filteredPropertiesCount = isFiltering
    ? properties.filter((property) => {
        const propertyName = property.name;
        // Get the schema for this child property from the parent schema
        const childSchema = schema.properties?.[propertyName];
        if (!childSchema || typeof childSchema !== 'object' || Array.isArray(childSchema)) {
          return false;
        }

        // Check if this direct child property matches
        return isSchemaMatchingSearch(childSchema as RJSFSchema, formContext.searchTerm, propertyName);
      }).length
    : totalPropertiesCount;

  // Show filtered/total format when filtering and counts differ
  const isCountFiltered = isFiltering && filteredPropertiesCount !== totalPropertiesCount;
  const countDisplay = isCountFiltered
    ? `(${filteredPropertiesCount}/${totalPropertiesCount})`
    : `(${totalPropertiesCount})`;

  const count = (
    <span className={cn('shrink-0 text-xs tabular-nums text-muted-foreground', isCountFiltered && 'italic')}>
      {countDisplay}
    </span>
  );

  /* Inside a section's card, a group is a row that pushes its own page, laid out as every page is. */
  if (isPushNesting && layoutContext.pushLevel === 'section') {
    return (
      <ParameterPushGroup
        title={prettyTitle}
        trailing={count}
        headerActions={<ArrayItemRemoveAction action={layoutContext.arrayItemAction} />}
        description={description}
        hasCard={false}
      >
        {optionalDataControl ? <div className={drawerGroupCardClass}>{optionalDataControl}</div> : null}
        <ParameterPageProperties
          properties={properties}
          schema={schema}
          formData={formData}
          registry={registry}
          title={prettyTitle}
        />
      </ParameterPushGroup>
    );
  }

  /* A group of the page itself is a labelled section, open: its fields are its card's rows. */
  if (isPushNesting) {
    return (
      <ParameterSection
        title={prettyTitle}
        searchTerm={formContext.searchTerm}
        headerActions={<ArrayItemRemoveAction action={layoutContext.arrayItemAction} />}
        description={description}
      >
        <rjsfLayoutContext.Provider value={sectionLayout}>
          {optionalDataControl}
          <ParameterPropertyList
            properties={properties}
            schema={schema}
            searchTerm={formContext.searchTerm}
            title={prettyTitle}
          />
        </rjsfLayoutContext.Provider>
      </ParameterSection>
    );
  }

  return (
    <ParameterGroupCard
      title={prettyTitle}
      searchTerm={formContext.searchTerm}
      trailing={count}
      isOpen={isOpen}
      headerActions={<ArrayItemRemoveAction action={layoutContext.arrayItemAction} />}
      onOpenChange={setIsOpen}
    >
      <rjsfLayoutContext.Provider value={descendantLayout}>
        {description ? <div className='px-2.5 py-1.5 text-xs text-muted-foreground'>{description}</div> : null}
        {optionalDataControl}
        <ParameterPropertyList
          properties={properties}
          schema={schema}
          searchTerm={formContext.searchTerm}
          title={prettyTitle}
        />
      </rjsfLayoutContext.Provider>
    </ParameterGroupCard>
  );
}

function ArrayFieldTemplate(
  props: ArrayFieldTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>,
): React.ReactNode {
  'use no memo';

  const { title, items, canAdd, onAddClick, registry, schema, fieldPathId, optionalDataControl, formData } = props;
  const { formContext, schemaUtils } = registry;

  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, fieldPathId.$id);
  const isPushNesting = useIsPushNesting();
  const { pushLevel } = useRjsfLayoutContext();

  // Check if the array should be visible by checking:
  // 1. If the array title itself matches the search term, OR
  // 2. If the array items schema matches (indicating children would match)
  const prettyTitle = formatFieldLabel(title, schema.title);

  // Check if the schema or its title matches the search
  const arrayPath = useRenderedFieldPath()?.path;
  const ancestorMatches =
    arrayPath?.some((segment) => formContext.shouldShowField(formatDisplayLabel(segment))) ?? false;
  const shouldShowArray = isSchemaMatchingSearch(schema, formContext.searchTerm, title) || ancestorMatches;

  // Force array open when there's an active search and this array has matches
  useEffect(() => {
    const hasActiveSearch = formContext.searchTerm.trim().length > 0;
    if (hasActiveSearch && shouldShowArray) {
      // oxlint-disable-next-line react/set-state-in-effect -- The `use no memo` boundary preserves synchronous RJSF search expansion.
      setIsOpen(true);
    }
  }, [formContext.searchTerm, shouldShowArray]);

  // Don't render the array if it wouldn't be visible
  if (!shouldShowArray) {
    return null;
  }

  const itemCount = items.length;
  const countDisplay = `(${itemCount})`;
  const itemSchema = typeof schema.items === 'object' && !Array.isArray(schema.items) ? schema.items : undefined;
  const hasObjectItems = itemSchema !== undefined && isObjectLikeSchema(schemaUtils.retrieveSchema(itemSchema));
  const addItem = canAdd ? (
    <Button type='button' variant='outline' size='sm' className='my-1.5' onClick={onAddClick}>
      Add item ({prettyTitle})
    </Button>
  ) : null;

  if (isPushNesting) {
    /* A short list of plain values (a vector) reads as its values on its row, as a Settings row shows its value. */
    const values = Array.isArray(formData) ? (formData as unknown[]) : [];
    const isVector =
      !hasObjectItems &&
      values.length > 0 &&
      values.length <= 4 &&
      values.every((value) => typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean');
    /* Long values truncate at half the row, so the title and the chevron keep their room. */
    const countBadge = (
      <span className='max-w-1/2 min-w-0 truncate text-sm text-muted-foreground tabular-nums'>
        {isVector ? values.map(String).join(', ') : countDisplay}
      </span>
    );
    const list = (
      <>
        {optionalDataControl}
        <arrayTitleContext.Provider value={prettyTitle}>
          <ParameterArrayList items={items} title={prettyTitle} hasObjectItems={hasObjectItems} />
        </arrayTitleContext.Provider>
      </>
    );
    /* An array of the page itself is a labelled section of its items; inside a section it is a row that pushes them. */
    return pushLevel === 'section' ? (
      <ParameterPushGroup title={prettyTitle} trailing={countBadge} footer={addItem}>
        <rjsfLayoutContext.Provider value={sectionLevelLayout}>{list}</rjsfLayoutContext.Provider>
      </ParameterPushGroup>
    ) : (
      <ParameterSection title={prettyTitle} searchTerm={formContext.searchTerm} trailing={countBadge} footer={addItem}>
        <rjsfLayoutContext.Provider value={sectionLevelLayout}>{list}</rjsfLayoutContext.Provider>
      </ParameterSection>
    );
  }

  return (
    <Collapsible
      data-slot='parameter-group'
      open={isOpen}
      className='group/parameter-group w-full overflow-hidden rounded-lg border border-transparent transition-colors duration-150 data-[state=open]:border-border data-[state=open]:bg-background motion-reduce:transition-none'
      onOpenChange={setIsOpen}
    >
      <CollapsibleTrigger
        className='group/collapsible flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left transition-colors duration-150 hover:bg-sidebar-accent focus-visible:focus-outline data-[state=open]:rounded-b-none motion-reduce:transition-none'
        aria-label={`Group: ${prettyTitle}`}
      >
        <h3 className='min-w-0 flex-1 truncate text-sm font-medium text-foreground'>
          <HighlightText text={prettyTitle} searchTerm={formContext.searchTerm} />
        </h3>
        <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>{countDisplay}</span>
        <ChevronDown
          aria-hidden='true'
          className='size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-data-[state=open]/collapsible:rotate-180 motion-reduce:transition-none'
        />
      </CollapsibleTrigger>

      <CollapsibleContent data-slot='parameter-group-content' className='border-t border-border/70 px-2.5 py-1'>
        {optionalDataControl}
        <arrayTitleContext.Provider value={prettyTitle}>
          <ParameterArrayList items={items} title={prettyTitle} hasObjectItems={hasObjectItems} />
        </arrayTitleContext.Provider>
        {addItem}
      </CollapsibleContent>
    </Collapsible>
  );
}

type ParameterProperty = ObjectFieldTemplateProps<
  Record<string, unknown>,
  RJSFSchema,
  RJSFContext
>['properties'][number];
const propertyKey = (property: ParameterProperty): string => property.name;
/* RJSF 6 renders each array item itself and keys the element with the item's stable row key. */
const arrayItemKey = (item: ReactElement): string => String(item.key);
const renderArrayItem = (_index: number, item: ReactElement): React.ReactNode => item;
const arrayTitleContext = createContext('');
const renderProperty = (_index: number, property: ParameterProperty): React.ReactNode => property.content;

const ParameterPropertyList = memo(function ParameterPropertyList({
  properties,
  schema,
  searchTerm,
  title,
}: {
  readonly properties: ParameterProperty[];
  readonly schema: RJSFSchema;
  readonly searchTerm: string;
  readonly title: string;
}): React.JSX.Element {
  const fieldPath = useRenderedFieldPath()?.path;
  const normalizedSearch = searchTerm.trim().toLowerCase();
  const ancestorMatches =
    title.toLowerCase().includes(normalizedSearch) ||
    (fieldPath?.some((segment) => formatDisplayLabel(segment).toLowerCase().includes(normalizedSearch)) ?? false);
  const visible = useMemo(
    () =>
      properties.filter((property) => {
        if (property.hidden) {
          return false;
        }
        if (!searchTerm.trim() || ancestorMatches) {
          return true;
        }
        const child = schema.properties?.[property.name];
        return typeof child === 'object' && isSchemaMatchingSearch(child, searchTerm, property.name);
      }),
    [properties, schema, searchTerm, ancestorMatches],
  );
  if (visible.length <= 20) {
    return <>{visible.map((property) => property.content)}</>;
  }
  return (
    <div className='field-group col-span-2'>
      <PaneVirtualList
        data={visible}
        getItemKey={propertyKey}
        itemContent={renderProperty}
        ariaLabel={`Parameters: ${title || 'Model'}`}
      />
    </div>
  );
});

type ParameterPropertyGroup = Readonly<{ title: string; properties: ParameterProperty[] }>;

/*
 * A manifest sorts the keys of its objects, so the order the model was written in is left only in `required`, which
 * names every parameter of a model.
 */
const inModelOrder = (properties: ParameterProperty[], { required = [] }: RJSFSchema): ParameterProperty[] =>
  properties.every(({ name }) => required.includes(name))
    ? properties.toSorted((a, b) => required.indexOf(a.name) - required.indexOf(b.name))
    : properties;

/** The root's fields under the headings the model gives them, each where it is first named; the rest stay above. */
const groupProperties = (
  written: ParameterProperty[],
  schema: RJSFSchema,
  manifest: ParameterManifest,
): Readonly<{ ungrouped: ParameterProperty[]; groups: readonly ParameterPropertyGroup[] }> => {
  const properties = inModelOrder(written, schema);
  const fields = manifest.authoring?.fields;
  if (fields === undefined) {
    return { ungrouped: properties, groups: [] };
  }
  const ungrouped: ParameterProperty[] = [];
  const groups = new Map<string, ParameterProperty[]>();
  for (const property of properties) {
    const title = fields[toInstancePointer([property.name])]?.group;
    if (title === undefined) {
      ungrouped.push(property);
    } else {
      groups.set(title, [...(groups.get(title) ?? []), property]);
    }
  }
  return { ungrouped, groups: [...groups].map(([title, members]) => ({ title, properties: members })) };
};

/** A group in its viewport's shape: a disclosure card, or a labelled section of a phone page. */
function RootGroup({
  title,
  trailing,
  formContext,
  children,
}: {
  readonly title: string;
  readonly trailing: React.ReactNode;
  readonly formContext: RJSFContext;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const isPushNesting = useIsPushNesting();
  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, `group:${title}`);
  const isFiltering = formContext.searchTerm.trim().length > 0;
  return isPushNesting ? (
    <ParameterSection title={title} searchTerm={formContext.searchTerm} trailing={trailing}>
      <rjsfLayoutContext.Provider value={sectionLevelLayout}>{children}</rjsfLayoutContext.Provider>
    </ParameterSection>
  ) : (
    <ParameterGroupCard
      title={title}
      searchTerm={formContext.searchTerm}
      trailing={trailing}
      isOpen={isOpen || isFiltering}
      onOpenChange={setIsOpen}
    >
      {children}
    </ParameterGroupCard>
  );
}

/** The fields under one heading of the model. A filter keeps the heading while one of them matches. */
function AuthoredGroup({
  group: { title, properties },
  schema,
  formContext,
}: {
  readonly group: ParameterPropertyGroup;
  readonly schema: RJSFSchema;
  readonly formContext: RJSFContext;
}): React.ReactNode {
  const isPushNesting = useIsPushNesting();
  const { searchTerm } = formContext;
  const matching = properties.filter(({ name, hidden }) => {
    const child = schema.properties?.[name];
    return !hidden && typeof child === 'object' && isSchemaMatchingSearch(child as RJSFSchema, searchTerm.trim(), name);
  });
  if (matching.length === 0) {
    return null;
  }
  return (
    <RootGroup
      title={title}
      formContext={formContext}
      trailing={
        isPushNesting ? null : (
          <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>
            ({matching.length === properties.length ? '' : `${matching.length}/`}
            {properties.length})
          </span>
        )
      }
    >
      <ParameterPropertyList properties={matching} schema={schema} searchTerm='' title={title} />
    </RootGroup>
  );
}

/** What the model works out from the values above it, and whether its rules are kept. */
function ParameterFactsGroup({
  formContext,
  formData,
}: {
  readonly formContext: RJSFContext;
  readonly formData: unknown;
}): React.ReactNode {
  const facts = useParameterFacts(formContext.parameterManifest, formData, formContext.units);
  const searchTerm = formContext.searchTerm.trim();
  const matching = facts.filter(({ name }) => name.toLowerCase().includes(searchTerm.toLowerCase()));
  if (matching.length === 0) {
    return null;
  }
  const broken = facts.filter((fact) => fact.kind === 'rule' && !fact.holds).length;
  return (
    <RootGroup
      title='Worked out'
      formContext={formContext}
      trailing={
        /* Said by the heading too, so a closed group does not hide it. */
        <span role='status' className='shrink-0 text-xs text-foreground'>
          {broken === 0 ? null : broken === 1 ? '1 rule broken' : `${broken} rules broken`}
        </span>
      }
    >
      {matching.map((fact) => (
        <ParameterFactRow key={fact.name} fact={fact} searchTerm={searchTerm} className={phoneRowClassName} />
      ))}
    </RootGroup>
  );
}

/**
 * The fields of a phone parameter page (the form's root, or a group's pushed page): each run of plain fields is one
 * unlabelled card and each group is a labelled section, in the schema's order ({@link ParameterPageSections}).
 */
function ParameterPageProperties({
  properties,
  schema,
  formData,
  registry,
  title,
  className,
  isRoot = false,
}: {
  readonly properties: ParameterProperty[];
  readonly schema: RJSFSchema;
  readonly formData: unknown;
  readonly registry: ObjectFieldTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>['registry'];
  readonly title: string;
  readonly className?: string;
  /** The page is the form's root: the model's own groups and what it works out are sections of it. */
  readonly isRoot?: boolean;
}): React.JSX.Element {
  const { arrayDisclosure } = useRjsfLayoutContext();
  const layout = useMemo<RjsfLayoutContextValue>(
    () => (arrayDisclosure ? { ...pageLevelLayout, arrayDisclosure } : pageLevelLayout),
    [arrayDisclosure],
  );
  const { formContext } = registry;
  const { searchTerm } = formContext;
  const { ungrouped, groups } = isRoot
    ? groupProperties(properties, schema, formContext.parameterManifest)
    : { ungrouped: properties, groups: [] };
  const values = typeof formData === 'object' && formData !== null ? (formData as Record<string, unknown>) : {};
  const runs: Array<{
    key: string;
    isGroup: boolean;
    properties: ParameterProperty[];
  }> = [];
  for (const property of ungrouped) {
    if (property.hidden) {
      continue;
    }
    const child = schema.properties?.[property.name];
    const isGroup =
      typeof child === 'object' &&
      isGroupSchema(
        registry.schemaUtils.retrieveSchema(child as RJSFSchema, values[property.name] as Record<string, unknown>),
        registry.schemaUtils,
      );
    const last = runs.at(-1);
    if (!isGroup && last !== undefined && !last.isGroup) {
      last.properties.push(property);
    } else {
      runs.push({ key: property.name, isGroup, properties: [property] });
    }
  }
  return (
    <rjsfLayoutContext.Provider value={layout}>
      <ParameterPageSections
        className={className}
        items={[
          ...runs.map((run) => ({
            key: run.key,
            isGroup: run.isGroup,
            content: run.isGroup ? (
              run.properties[0]!.content
            ) : (
              <ParameterPropertyList
                properties={run.properties}
                schema={schema}
                searchTerm={searchTerm}
                title={title}
              />
            ),
          })),
          ...groups.map((group) => ({
            key: `group:${group.title}`,
            isGroup: true,
            content: <AuthoredGroup group={group} schema={schema} formContext={formContext} />,
          })),
          ...(isRoot && formContext.rootPresentation === 'catalog'
            ? [
                {
                  key: 'facts',
                  isGroup: true,
                  content: <ParameterFactsGroup formContext={formContext} formData={formData} />,
                },
              ]
            : []),
        ]}
      />
    </rjsfLayoutContext.Provider>
  );
}

const ParameterArrayList = memo(function ParameterArrayList({
  items,
  title,
  hasObjectItems,
}: {
  readonly items: ReactElement[];
  readonly title: string;
  readonly hasObjectItems: boolean;
}): React.JSX.Element {
  return (
    <PaneVirtualList
      data={items}
      getItemKey={arrayItemKey}
      itemContent={renderArrayItem}
      itemSpacing={hasObjectItems ? 'groups' : undefined}
      ariaLabel={`Items: ${title}`}
    />
  );
});

/**
 * A pushed select's current value and the chevron after it, at the end of its row.
 *
 * @param props - The selected option's label.
 * @returns The value, truncated to its room, and the chevron.
 */
function SelectRowValue({ children }: { readonly children: string }): React.JSX.Element {
  return (
    <>
      <span className='min-w-0 truncate'>{children}</span>
      <ChevronRight aria-hidden='true' className='size-4 shrink-0' />
    </>
  );
}

// Custom Select Widget for Enums
function SelectWidget(props: WidgetProps<Record<string, unknown>, RJSFSchema, RJSFContext>): React.ReactNode {
  const { id, options, onChange, onBlur, onFocus, placeholder, name, disabled, readonly, autofocus, schema } = props;
  const layoutContext = useRjsfLayoutContext();
  const isPushNesting = useIsPushNesting();
  /* A select in a field's row makes that row its target; one a template draws on its own (a union's choice) does not. */
  const isInFieldRow = useContext(FieldLabelContext) !== undefined;
  const choiceLabel = useContext(choiceLabelContext);
  const fieldLabel = useFieldLabel(name);
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-assignment -- RJSF leaves widget values untyped.
  const { value } = props;
  const isDisabled = disabled === true || readonly === true;
  const selectedValue =
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';

  const { enumOptions, enumDisabled } = options;

  if (!enumOptions) {
    throw new Error('No enum options provided');
  }

  const handleChange = (newValue: string) => {
    if (isDisabled) {
      return;
    }
    if (newValue === '') {
      onChange(undefined);
      return;
    }
    const matched = enumOptions.find((opt) => String(opt.value) === newValue);
    onChange(matched ? matched.value : newValue);
  };

  const prettyLabel = layoutContext.embeddedDiscriminator
    ? formatDisplayLabel(layoutContext.embeddedDiscriminator)
    : isPushNesting && !isInFieldRow && choiceLabel !== undefined
      ? choiceLabel
      : fieldLabel;

  if (isPushNesting) {
    const selected = enumOptions.find((option) => String(option.value) === selectedValue);
    const selectedLabel = selected ? String(selected.label) : (placeholder ?? 'Choose');
    return (
      <ComboBoxResponsive
        title={prettyLabel === '' ? 'Option' : prettyLabel}
        description={typeof schema.description === 'string' ? schema.description : 'Choose an option'}
        groups={[
          {
            key: 'options',
            rows: enumOptions.map((option) => ({
              value: String(option.value),
              title: String(option.label),
              // oxlint-disable-next-line @typescript-eslint/no-unsafe-argument -- value is untyped in RJSF
              isDisabled: enumDisabled?.includes(option.value) === true,
            })),
          },
        ]}
        value={selectedValue}
        onSelect={handleChange}
      >
        {/* The row's value and a chevron, as a Settings choice row, and the whole row pushes the options page. In a
            field's row the select is the value at the row's end and spreads its target across the row; a union's or
            a choice's own select sits in no field row, so it is the row: its name, `Type`, then the value. */}
        {isInFieldRow ? (
          <ButtonBase
            id={id}
            disabled={isDisabled}
            autoFocus={autofocus}
            aria-label={prettyLabel ? `Select for ${prettyLabel}` : 'Select option'}
            className="flex min-h-9 max-w-full min-w-0 cursor-action items-center justify-end gap-1 text-sm text-muted-foreground after:absolute after:inset-0 after:content-['']"
          >
            <SelectRowValue>{selectedLabel}</SelectRowValue>
          </ButtonBase>
        ) : (
          <ButtonBase
            id={id}
            data-slot='parameter-choice-row'
            disabled={isDisabled}
            autoFocus={autofocus}
            aria-label={prettyLabel ? `Select for ${prettyLabel}` : 'Select option'}
            className={cn('flex w-full cursor-action items-center gap-3 text-left text-sm', phoneRowClassName)}
          >
            <span className='min-w-0 flex-1 truncate text-foreground'>
              {layoutContext.embeddedDiscriminator === undefined
                ? choiceRowName
                : formatDisplayLabel(layoutContext.embeddedDiscriminator)}
            </span>
            <span className='flex max-w-[60%] min-w-0 items-center gap-1 text-muted-foreground'>
              <SelectRowValue>{selectedLabel}</SelectRowValue>
            </span>
          </ButtonBase>
        )}
      </ComboBoxResponsive>
    );
  }

  return (
    <ParameterSelect
      id={id}
      shouldAutoFocus={autofocus}
      label={prettyLabel ? `Select for ${prettyLabel}` : 'Select option'}
      value={selectedValue}
      isDisabled={isDisabled}
      placeholder={placeholder}
      groups={[
        {
          options: enumOptions.map((option) => ({
            value: String(option.value),
            label: String(option.label),
            // oxlint-disable-next-line @typescript-eslint/no-unsafe-argument -- value is untyped in RJSF
            disabled: enumDisabled?.includes(option.value),
          })),
        },
      ]}
      onChange={handleChange}
      onFocus={() => {
        onFocus(id, value);
      }}
      onBlur={() => {
        onBlur(id, value);
      }}
    />
  );
}

function ArrayFieldItemTemplate(
  props: ArrayFieldItemTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>,
): React.ReactNode {
  const { children, itemKey, index, schema, buttonsProps } = props;
  const { hasRemove, onRemoveItem } = buttonsProps;
  const title = useContext(arrayTitleContext);
  const parentDepth = useRenderedFieldPath()?.path.length ?? 0;
  const objectArrayItem = isObjectLikeSchema(schema);
  /* An item keeps where its array's items sit on a phone page, so an object item in a card is a row that pushes. */
  const { pushLevel } = useRjsfLayoutContext();
  const layoutContext = useMemo<RjsfLayoutContextValue>(
    () => ({
      pushLevel,
      objectArrayItem,
      arrayDisclosure: { key: itemKey, parentDepth },
      arrayItemAction: hasRemove ? { label: `Remove ${title} ${index + 1}`, onRemove: onRemoveItem } : undefined,
    }),
    [pushLevel, objectArrayItem, itemKey, parentDepth, hasRemove, title, index, onRemoveItem],
  );

  return (
    <rjsfLayoutContext.Provider value={layoutContext}>
      {objectArrayItem ? (
        <div className='w-full'>{children}</div>
      ) : (
        <div className='flex items-center gap-2'>
          <div className='min-w-0 flex-1'>{children}</div>
          <ArrayItemRemoveAction action={layoutContext.arrayItemAction} />
        </div>
      )}
    </rjsfLayoutContext.Provider>
  );
}

function CustomCheckboxWidget(props: WidgetProps): React.ReactNode {
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-assignment -- value is untyped in RJSF
  const { id, value, onChange, onBlur, onFocus, name, disabled, readonly, autofocus } = props;
  const isDisabled = disabled === true || readonly === true;
  const prettyLabel = useFieldLabel(name);
  return (
    <ParametersBoolean
      isRowControl
      id={id}
      value={Boolean(value)}
      name={name}
      disabled={isDisabled}
      autoFocus={autofocus}
      aria-label={`Toggle for ${prettyLabel}`}
      onFocus={() => {
        onFocus(id, value);
      }}
      onBlur={() => {
        onBlur(id, value);
      }}
      onChange={(nextValue) => {
        if (!isDisabled) {
          onChange(nextValue);
        }
      }}
    />
  );
}

function SimpleInputWidget(
  props: WidgetProps<Record<string, unknown>, RJSFSchema, RJSFContext> & {
    readonly inputType: string;
  },
): React.ReactNode {
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-assignment -- value is untyped in RJSF
  const { id, value, onChange, onBlur, onFocus, inputType, name, disabled, readonly, autofocus } = props;
  const prettyLabel = useFieldLabel(name);
  return (
    <Input
      id={id}
      type={inputType}
      value={typeof value === 'string' || typeof value === 'number' ? value : ''}
      disabled={disabled}
      readOnly={readonly}
      autoFocus={autofocus}
      className={parameterInputClass}
      aria-label={prettyLabel ? `Input for ${prettyLabel}` : undefined}
      onFocus={() => {
        onFocus(id, value);
      }}
      onBlur={() => {
        onBlur(id, value);
      }}
      onChange={(event) => {
        if (!disabled && !readonly) {
          onChange(event.target.value);
        }
      }}
    />
  );
}

/**
 * The RJSF widgets the parameter form renders fields with.
 * @public
 */
export const widgets: RegistryWidgetsType<Record<string, unknown>, RJSFSchema, RJSFContext> = {
  CheckboxWidget: CustomCheckboxWidget,
  EmailWidget: (props) => <SimpleInputWidget {...props} inputType='email' />,
  HiddenWidget: (props) => <SimpleInputWidget {...props} inputType='hidden' />,
  PasswordWidget: (props) => <SimpleInputWidget {...props} inputType='password' />,
  RangeWidget: ParametersWidget,
  SelectWidget,
  TextWidget: ParametersWidget,
  UpDownWidget: ParametersWidget,
};

/**
 * The RJSF templates the parameter form lays fields, objects and arrays out with.
 * @public
 */
export const templates: Partial<TemplatesType<Record<string, unknown>, RJSFSchema, RJSFContext>> = {
  ButtonTemplates: {
    SubmitButton: () => null,
    AddButton: (props: IconButtonProps<Record<string, unknown>, RJSFSchema, RJSFContext>) => (
      <Button type='button' variant='outline' size='sm' disabled={props.disabled} onClick={props.onClick}>
        Add
      </Button>
    ),
    CopyButton: (props: IconButtonProps<Record<string, unknown>, RJSFSchema, RJSFContext>) => (
      <Button type='button' variant='outline' size='sm' disabled={props.disabled} onClick={props.onClick}>
        Copy
      </Button>
    ),
    MoveDownButton: (props: IconButtonProps<Record<string, unknown>, RJSFSchema, RJSFContext>) => (
      <Button type='button' variant='outline' size='sm' disabled={props.disabled} onClick={props.onClick}>
        ↓
      </Button>
    ),
    MoveUpButton: (props: IconButtonProps<Record<string, unknown>, RJSFSchema, RJSFContext>) => (
      <Button type='button' variant='outline' size='sm' disabled={props.disabled} onClick={props.onClick}>
        ↑
      </Button>
    ),
    RemoveButton: (props: IconButtonProps<Record<string, unknown>, RJSFSchema, RJSFContext>) => (
      <Button type='button' variant='outline' size='sm' disabled={props.disabled} onClick={props.onClick}>
        Remove
      </Button>
    ),
    ClearButton: (props: IconButtonProps<Record<string, unknown>, RJSFSchema, RJSFContext>) => (
      <Button type='button' variant='outline' size='sm' disabled={props.disabled} onClick={props.onClick}>
        Clear
      </Button>
    ),
  },
  FieldTemplate,
  ObjectFieldTemplate,
  ArrayFieldTemplate,
  ArrayFieldDescriptionTemplate: ({ description }) =>
    description ? <div className='mb-2 text-sm text-muted-foreground'>{description}</div> : null,
  ArrayFieldItemTemplate,
  ArrayFieldTitleTemplate: ({ title }) => (title ? <h3 className='mb-2 font-medium'>{title}</h3> : null),
  BaseInputTemplate: ({ id, value, onChange, onBlur, onFocus, disabled, readonly, autofocus }) => (
    <Input
      id={id}
      value={typeof value === 'string' || typeof value === 'number' ? value : ''}
      disabled={disabled}
      readOnly={readonly}
      autoFocus={autofocus}
      className={parameterInputClass}
      onFocus={() => {
        onFocus(id, value);
      }}
      onBlur={() => {
        onBlur(id, value);
      }}
      onChange={(event) => {
        if (!disabled && !readonly) {
          onChange(event.target.value);
        }
      }}
    />
  ),
  DescriptionFieldTemplate: ({ description }) =>
    description ? <div className='mb-2 text-sm text-muted-foreground'>{description}</div> : null,
  ErrorListTemplate: ({ errors }: ErrorListProps) => (
    <div className='space-y-1 px-3'>
      {errors.map((error) => (
        <div
          key={`${error.schemaPath}-${error.property}-${error.name}-${JSON.stringify(error.params)}`}
          className='text-sm text-feature'
        >
          {error.stack}
        </div>
      ))}
    </div>
  ),
  FieldErrorTemplate: ({ errors }) => (errors ? <div className='mt-1 text-xs text-feature'>{errors}</div> : null),
  FieldHelpTemplate: ({ help }) => (help ? <div className='mt-1 text-xs text-muted-foreground'>{help}</div> : null),
  TitleFieldTemplate: ({ title }) => (title ? <h2 className='mb-2 text-lg font-medium'>{title}</h2> : null),
  UnsupportedFieldTemplate({ reason, schema }) {
    const fieldPath = useRenderedFieldPath()?.path;
    const fieldName = fieldPath?.at(-1) ?? 'root';
    const isArrayType = schema.type === 'array';

    return (
      <div
        aria-label={`Invalid Field: ${fieldName}`}
        className='flex flex-col gap-2.5 rounded-md border border-warning bg-warning/10 p-2.5'
      >
        <div className='flex items-start gap-2'>
          <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
            <div className='flex flex-wrap items-baseline gap-1.5'>
              <span className='font-semibold'>Invalid Field</span>
              <span className='text-muted-foreground/40'>&mdash;</span>
              <InlineCode className='text-sm font-medium'>{fieldName}</InlineCode>
            </div>
            {reason ? (
              <p aria-label={`Invalid Field Reason: ${fieldName}`} className='text-sm text-muted-foreground'>
                Reason: {reason}
              </p>
            ) : null}
            {isArrayType ? (
              <div
                aria-label={`Array Requirements: ${fieldName}`}
                className='flex flex-col gap-1 rounded-md border border-warning/30 bg-background/80 p-2.5'
              >
                <p className='text-sm font-medium'>Array Requirements</p>
                <p className='text-xs leading-relaxed text-muted-foreground'>
                  All items must be the same type. Use a single type instead of using mixed types or tuples.
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  },
  // oxlint-disable-next-line typescript/promise-function-async -- RJSF's ReactNode includes Promise, but this wrapper is synchronous.
  WrapIfAdditionalTemplate: ({ children }) => children,
};

/**
 * The default RJSF UI schema of the parameter form.
 * @public
 */
export const uiSchema: UiSchema<Record<string, unknown>, RJSFSchema, RJSFContext> = {
  'ui:widget': 'ParametersWidget',
  'ui:globalOptions': {
    addable: true,
    copyable: true,
    orderable: true,
    removable: true,
    label: true,
  },
  'ui:options': {
    hideError: false,
    submitButtonOptions: {
      norender: true,
    },
  },
} as const satisfies UiSchema<Record<string, unknown>, RJSFSchema, RJSFContext>;
