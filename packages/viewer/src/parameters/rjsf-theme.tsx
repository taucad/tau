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
import { ChevronDown, ChevronRight, Info, SearchX, Trash2 } from 'lucide-react';
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { projectParameterField } from '@taucad/parameters';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { Input } from '@taucad/ui/components/input';
import { Label } from '@taucad/ui/components/label';
import { ParametersBoolean } from '#parameters/parameters-boolean.jsx';
import { ParameterSelect } from '#parameters/parameter-select.jsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { cn } from '@taucad/ui/utils/cn';
import { formatDisplayLabel, formatFieldLabel } from '@taucad/ui/utils/label';
import { ModifiedIndicator } from '@taucad/ui/components/modified-indicator';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { PaneVirtualList } from '@taucad/ui/components/pane-virtual-list';
import { paneFieldGroupSpacingClassName } from '@taucad/ui/components/pane-spacing.variants';
import { ParameterGroupCard, ParameterPushGroup, useCanPushParameterPages } from '#parameters/parameter-group-card.jsx';
import { FieldLabelContext, ParametersWidget, useFieldLabel } from '#parameters/parameters-widget.jsx';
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
 * Whether this form's groups and choices push pages (`groupNesting: 'push'` on a phone inside a push host).
 *
 * @param formContext - The form's context.
 * @returns Whether a group or a choice opens as a pushed page.
 */
function useIsPushNesting(formContext: RJSFContext): boolean {
  const canPush = useCanPushParameterPages();
  return formContext.groupNesting === 'push' && canPush;
}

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

/** A discriminated union's body: the discriminator's name and select on the first row, the branch's fields under it. */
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
  const isPushNesting = useIsPushNesting(formContext);
  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, id);
  const selectedBranchContext = useMemo(
    () => ({ embeddedDiscriminator: union?.discriminator, arrayDisclosure }),
    [union?.discriminator, arrayDisclosure],
  );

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
  const discriminatorName = (
    <span
      className={cn(
        'col-start-1 row-start-1 truncate px-2.5 text-sm text-muted-foreground max-md:px-4',
        isPushNesting && 'text-foreground',
      )}
    >
      {discriminatorLabel}
    </span>
  );
  const count = <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>({propertyCount})</span>;

  if (isPushNesting) {
    return (
      <ParameterPushGroup
        title={prettyTitle}
        trailing={count}
        headerActions={<ArrayItemRemoveAction action={action} />}
      >
        <div className={compositeBodyClassName}>
          {discriminatorName}
          <rjsfLayoutContext.Provider value={selectedBranchContext}>{children}</rjsfLayoutContext.Provider>
        </div>
      </ParameterPushGroup>
    );
  }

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
 * OP15 and OP59 at phone width: a field is a row of its group's card, at least the 44px touch row, its text 16px from
 * the card's edge, and every row after another draws a hairline along its top edge from the row text to the card's
 * trailing content edge, as `DrawerGroup` rows do. From `md` up nothing changes.
 */
const phoneFieldRowClassName =
  "max-md:relative max-md:my-0 max-md:min-h-touch-row max-md:justify-center max-md:px-4 max-md:py-1 max-md:[[data-slot=parameter-field]+&]:before:pointer-events-none max-md:[[data-slot=parameter-field]+&]:before:absolute max-md:[[data-slot=parameter-field]+&]:before:inset-x-4 max-md:[[data-slot=parameter-field]+&]:before:top-0 max-md:[[data-slot=parameter-field]+&]:before:border-t max-md:[[data-slot=parameter-field]+&]:before:border-border max-md:[[data-slot=parameter-field]+&]:before:content-['']";

/** The name of a pushed choice's own select (its `Type`), which sits in no field row. */
const choiceLabelContext = createContext<string | undefined>(undefined);

/** The layout a pushed choice gives its chosen schema: its object's fields join the choice's card. */
const choiceBranchLayout: RjsfLayoutContextValue = { isChoiceBranch: true };

/** A group's row in its level's card when groups push pages: a field row, with the row as its trigger's target. */
const pushGroupRowClassName = cn('flex flex-col', phoneFieldRowClassName);

// Custom Field Template with Reset Button and Search Filtering
// oxlint-disable-next-line complexity -- consider refactoring.
function FieldTemplate(props: FieldTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>): React.ReactNode {
  const { label, help, required, description, errors, children, schema, formData, id, registry } = props;
  const { formContext } = registry;
  const layoutContext = useRjsfLayoutContext();
  const renderedField = useRenderedFieldPath();
  const fieldPath = renderedField?.path;
  const ancestorMatches =
    fieldPath?.slice(0, -1).some((segment) => formContext.shouldShowField(formatDisplayLabel(segment))) ?? false;
  const instancePointer = fieldPath === undefined ? undefined : toInstancePointer(fieldPath);
  const { parameterManifest, parameterGroup } = formContext;
  const isPushNesting = useIsPushNesting(formContext);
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

    return (
      <div
        data-slot={isPushNesting ? 'parameter-field' : 'field-group'}
        className={
          isPushNesting ? pushGroupRowClassName : cn('field-group group/field-group', paneFieldGroupSpacingClassName)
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

    /* A pushed choice's chosen object spans the choice's grid; its fields are the card's rows. */
    if (isPushNesting && !isRoot && layoutContext.isChoiceBranch === true) {
      return (
        <div data-slot='field-group' className='field-group'>
          {children}
        </div>
      );
    }

    /* Pushed, a nested group is one row of its level's card (the root stays the card's rows). */
    if (isPushNesting && !isRoot) {
      return (
        <div data-slot='parameter-field' className={pushGroupRowClassName}>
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
  const descriptionText = typeof schema.description === 'string' ? schema.description : '';

  // Check if we need to filter this field
  if (formContext.searchTerm) {
    // Check if this field matches the search
    const labelMatches = formContext.shouldShowField(prettyLabel);
    const descriptionMatches = descriptionText && formContext.shouldShowField(descriptionText);

    const shouldShow = labelMatches || descriptionMatches || ancestorMatches;

    if (!shouldShow) {
      return null;
    }
  }

  /* Pushed, a choice between schemas (`oneOf`, `anyOf`) is a group: its row pushes a page with the choice and the
   * chosen schema's fields as rows, in the union's grid. */
  if (isPushNesting && (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf))) {
    const choiceName = `${prettyLabel} type`;
    return (
      <div data-slot='parameter-field' className={pushGroupRowClassName}>
        <ParameterPushGroup title={prettyLabel} description={descriptionText || undefined}>
          <div className={compositeBodyClassName}>
            <span className='col-start-1 row-start-1 truncate px-4 text-sm text-foreground'>Type</span>
            <choiceLabelContext.Provider value={choiceName}>
              <rjsfLayoutContext.Provider value={choiceBranchLayout}>{children}</rjsfLayoutContext.Provider>
            </choiceLabelContext.Provider>
          </div>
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
  const inferredHint =
    fieldProjection?.guessed === true
      ? fieldProjection.inferredFields?.includes('unit') === true
        ? 'Inferred unit'
        : 'Inferred semantics'
      : undefined;

  const handleReset = () => {
    if (fieldPath !== undefined && canReset) {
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
        'min-w-0 truncate text-sm',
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
      {required ? <span className='text-feature/50'>*</span> : null}
    </span>
  );

  return (
    <div
      data-slot='parameter-field'
      className={cn(
        'group/field @container/parameter my-1.5 flex flex-col gap-0.5 px-2.5 transition-colors',
        phoneFieldRowClassName,
      )}
    >
      <div
        data-switch-row={isSwitchRow ? '' : undefined}
        className={cn(
          'flex items-center gap-2 @[240px]/parameter:flex-row',
          isSwitchRow &&
            /* The label's ::after spreads the switch's hit area across the row while the row holds the switch (a
             * coarse pointer's row control covers the row itself). The row tests that and its label reads it (I7). */
            "relative min-h-(--param-field-h) pointer-coarse:min-h-touch-row md:pointer-coarse:min-h-8 has-[[data-slot=switch]]:[--param-switch-hit:''] [&_label]:after:absolute [&_label]:after:inset-0 [&_label]:after:content-(--param-switch-hit)",
          isSwitchRow && !isSwitchDisabled && '[&_[data-slot=switch]]:cursor-action',
        )}
      >
        <div className='flex min-w-0 shrink-0 items-center gap-1.5 @[240px]/parameter:w-[40%]'>
          <div className='flex min-w-0 items-center gap-0.5'>
            {isSwitchRow ? (
              <Label htmlFor={id} className={cn('min-w-0', !isSwitchDisabled && 'cursor-action')}>
                {fieldName}
              </Label>
            ) : (
              fieldName
            )}
            {inferredHint ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-xs'
                    /* Stands alone beside the name: 4 px of free room on each side gives the 36 px phone circle its
                     * 44 px target (Rule 1); a fine pointer keeps the drawn shape. */
                    className='relative z-10 text-muted-foreground/60 touch-reach-1 hover:bg-transparent hover:text-foreground'
                    aria-label={`${inferredHint} for ${prettyLabel}`}
                  >
                    <Info aria-hidden='true' />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{inferredHint}</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          {fieldHasValue && canReset ? (
            <ModifiedIndicator
              onReset={handleReset}
              tooltip={`Reset ${prettyLabel}`}
              tooltipSide='left'
              className='z-10 group-hover/field:**:data-[slot=dot]:opacity-0 group-hover/field:**:data-[slot=icon]:opacity-100'
            />
          ) : null}
        </div>
        <div className='flex min-w-0 flex-1 items-center justify-end gap-2'>
          <FieldLabelContext.Provider value={prettyLabel}>{children}</FieldLabelContext.Provider>
        </div>
      </div>
      {descriptionText ? (
        <div className='text-xs text-muted-foreground'>
          <HighlightText text={descriptionText} searchTerm={formContext.searchTerm} />
        </div>
      ) : (
        description
      )}
      {help}
      {errors}
    </div>
  );
}

// Custom Object Field Template with Collapsible and Search Filtering
function ObjectFieldTemplate(
  props: ObjectFieldTemplateProps<Record<string, unknown>, RJSFSchema, RJSFContext>,
): React.ReactNode {
  'use no memo';

  const { title, description, properties, fieldPathId, registry, schema, optionalDataControl } = props;

  const { formContext } = registry;
  const layoutContext = useRjsfLayoutContext();
  const descendantLayout = useMemo<RjsfLayoutContextValue>(
    () => ({ arrayDisclosure: layoutContext.arrayDisclosure }),
    [layoutContext.arrayDisclosure],
  );

  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, fieldPathId.$id);
  const isRoot = fieldPathId.$id === formContext.idPrefix;
  const isPushNesting = useIsPushNesting(formContext);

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

  if (isRoot) {
    if (formContext.rootPresentation === 'embedded') {
      return (
        <div data-slot='embedded-form-root' className='properties empty:hidden'>
          <ParameterPropertyList
            properties={properties}
            schema={schema}
            searchTerm={formContext.searchTerm}
            title={prettyTitle}
          />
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
          <ParameterPropertyList
            properties={properties}
            schema={schema}
            searchTerm={formContext.searchTerm}
            title={prettyTitle}
          />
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
      <rjsfLayoutContext.Provider value={descendantLayout}>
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

  if (isPushNesting) {
    return (
      <ParameterPushGroup
        title={prettyTitle}
        trailing={count}
        headerActions={<ArrayItemRemoveAction action={layoutContext.arrayItemAction} />}
        description={description}
      >
        <rjsfLayoutContext.Provider value={descendantLayout}>
          {optionalDataControl}
          <ParameterPropertyList
            properties={properties}
            schema={schema}
            searchTerm={formContext.searchTerm}
            title={prettyTitle}
          />
        </rjsfLayoutContext.Provider>
      </ParameterPushGroup>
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

  const { title, items, canAdd, onAddClick, registry, schema, fieldPathId, optionalDataControl } = props;
  const { formContext, schemaUtils } = registry;

  const [isOpen, setIsOpen] = useParameterDisclosure(formContext, fieldPathId.$id);
  const isPushNesting = useIsPushNesting(formContext);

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
    return (
      <ParameterPushGroup
        title={prettyTitle}
        trailing={<span className='shrink-0 text-xs text-muted-foreground tabular-nums'>{countDisplay}</span>}
        footer={addItem}
      >
        {optionalDataControl}
        <arrayTitleContext.Provider value={prettyTitle}>
          <ParameterArrayList items={items} title={prettyTitle} hasObjectItems={hasObjectItems} />
        </arrayTitleContext.Provider>
      </ParameterPushGroup>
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

// Custom Select Widget for Enums
function SelectWidget(props: WidgetProps<Record<string, unknown>, RJSFSchema, RJSFContext>): React.ReactNode {
  const { id, options, onChange, onBlur, onFocus, placeholder, name, disabled, readonly, autofocus, schema, registry } =
    props;
  const layoutContext = useRjsfLayoutContext();
  const isPushNesting = useIsPushNesting(registry.formContext);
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
        {/* The row's value and a chevron, as a Settings choice row: the whole row pushes the options page, except a
            union's discriminator, which shares its row with the union's grid. */}
        <ButtonBase
          id={id}
          disabled={isDisabled}
          autoFocus={autofocus}
          aria-label={prettyLabel ? `Select for ${prettyLabel}` : 'Select option'}
          className={cn(
            'flex min-h-9 max-w-full min-w-0 cursor-action items-center justify-end gap-1 text-sm text-muted-foreground',
            isInFieldRow && "after:absolute after:inset-0 after:content-['']",
          )}
        >
          <span className='min-w-0 truncate'>{selected ? String(selected.label) : (placeholder ?? 'Choose')}</span>
          <ChevronRight aria-hidden='true' className='size-4 shrink-0' />
        </ButtonBase>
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
  const layoutContext = useMemo<RjsfLayoutContextValue>(
    () => ({
      objectArrayItem,
      arrayDisclosure: { key: itemKey, parentDepth },
      arrayItemAction: hasRemove ? { label: `Remove ${title} ${index + 1}`, onRemove: onRemoveItem } : undefined,
    }),
    [objectArrayItem, itemKey, parentDepth, hasRemove, title, index, onRemoveItem],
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
  props: WidgetProps<Record<string, unknown>, RJSFSchema, RJSFContext> & { readonly inputType: string },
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
      className='h-(--param-field-h) w-full rounded-(--param-field-radius) border-border/50 bg-muted pr-6 pl-2 text-right text-sm text-(--param-field-color) shadow-none transition-colors hover:border-border hover:text-(--param-field-color-focus) focus-visible:border-border focus-visible:text-(--param-field-color-focus)'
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
      className='h-(--param-field-h) w-full rounded-(--param-field-radius) border-border/50 bg-muted pr-6 pl-2 text-right text-sm text-(--param-field-color) shadow-none transition-colors hover:border-border hover:text-(--param-field-color-focus) focus-visible:border-border focus-visible:text-(--param-field-color-focus)'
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
