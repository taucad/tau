import { Fragment, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { ChevronDown, ChevronRight, Info, RotateCcw } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { DrawerAction, DrawerPushPage, drawerGroupCardClass } from '@taucad/ui/components/drawer';
import { usePushPageHost } from '@taucad/ui/components/view-stack';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { cn } from '@taucad/ui/utils/cn';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { disclosureMotion } from '@taucad/ui/components/actions';
import { parameterFieldSurfaceClass } from '#parameters/parameter-select.jsx';

/*
 * OP15, OP16 at phone width: a top-level group is the shared group card on the pane's darker ground (Mobile UI
 * Policy, Rule 5; `DrawerGroup`'s look). Its name is the muted section label above the card, which still opens and
 * closes it, and its fields are the card's rows, parted by hairlines from the row text (OP59, in `rjsf-theme.tsx`).
 * From `md` up nothing changes.
 */
const phoneGroupClassName =
  'max-md:rounded-none max-md:border-0 max-md:px-4 max-md:pt-2 max-md:data-[state=open]:border-transparent max-md:data-[state=open]:bg-transparent';
const phoneHeaderClassName =
  'max-md:focus-within:bg-transparent max-md:hover:bg-transparent max-md:[&>button]:min-h-touch-row max-md:[&>button]:px-4';
const phoneBodyClassName =
  'max-md:overflow-hidden max-md:rounded-xl max-md:border-t-0 max-md:bg-(--drawer-card) max-md:py-0 max-md:edge-needed:border max-md:edge-needed:border-(--control-edge) max-md:[&>.field-group]:mx-0';

/**
 * The Parameters pane's group card: a header row with the title, a trailing status such as a count and a chevron
 * that turns; opening it adds the border and `bg-background`, and its body slides open.
 *
 * `ObjectFieldTemplate` in `rjsf-theme.tsx` renders every Parameters group with it; the Motion pane reuses it.
 * @public
 */
export function ParameterGroupCard({
  title,
  searchTerm = '',
  trailing,
  isOpen,
  onOpenChange,
  isSubgroup = false,
  triggerLabel,
  headerProps,
  headerClassName,
  headerActions,
  bodyClassName,
  children,
}: {
  readonly title: string;
  /** Highlights the matching part of the title. */
  readonly searchTerm?: string;
  /** Status between the title and the chevron, such as `(12)`. */
  readonly trailing?: ReactNode;
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  /** A group inside a group: inset, with a muted title. */
  readonly isSubgroup?: boolean;
  /** The trigger's accessible name; defaults to `Group: <title>`. */
  readonly triggerLabel?: string;
  readonly headerProps?: Omit<ComponentProps<'div'>, 'className' | 'children'>;
  readonly headerClassName?: string;
  /** Controls beside the trigger, outside it, such as an array item's remove button. */
  readonly headerActions?: ReactNode;
  /** Layout for the body's children, such as the composite grid. */
  readonly bodyClassName?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Collapsible
      data-slot='parameter-group'
      open={isOpen}
      className={cn(
        'group/parameter-group w-full overflow-hidden rounded-lg border border-transparent transition-colors duration-150 data-[state=open]:border-border data-[state=open]:bg-background motion-reduce:transition-none',
        isSubgroup ? 'mx-1 mt-1 w-auto' : phoneGroupClassName,
      )}
      onOpenChange={onOpenChange}
    >
      <div
        data-slot='parameter-group-header'
        className={cn(
          'group/parameter-group-header flex items-center rounded-md transition-colors duration-150 group-data-[state=open]/parameter-group:rounded-b-none focus-within:bg-sidebar-accent hover:bg-sidebar-accent motion-reduce:transition-none',
          !isSubgroup && phoneHeaderClassName,
          headerClassName,
        )}
        {...headerProps}
      >
        <CollapsibleTrigger
          className='group/collapsible flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors duration-150 hover:bg-transparent focus-visible:focus-outline data-[state=open]:rounded-b-none motion-reduce:transition-none'
          aria-label={triggerLabel ?? `Group: ${title}`}
        >
          <h3
            className={cn(
              'min-w-0 flex-1 truncate text-sm font-medium',
              isSubgroup ? 'text-muted-foreground' : 'text-foreground max-md:text-muted-foreground',
            )}
          >
            <HighlightText text={title} searchTerm={searchTerm} />
          </h3>
          {trailing}
          <ChevronDown
            aria-hidden='true'
            className='size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-data-[state=open]/collapsible:rotate-180 motion-reduce:transition-none'
          />
        </CollapsibleTrigger>
        {headerActions}
      </div>
      <CollapsibleContent data-slot='parameter-group-content' className={disclosureMotion}>
        {/* Padding sits inside the animated content, so the height animation starts without a jump. */}
        <div
          data-slot='parameter-group-body'
          className={cn(
            'border-t border-border/70 py-1 [&>.field-group]:mx-1',
            !isSubgroup && phoneBodyClassName,
            bodyClassName,
          )}
        >
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Whether a surface can push pages in place of opening things inline: a phone inside a push host (a docked workbench
 * drawer, a responsive menu's drawer or the Settings page; Mobile UI Policy, Rule 5, OP19, OP93).
 *
 * @returns Whether a group or a choice opened here pushes a page.
 * @public
 */
export function useCanPushParameterPages(): boolean {
  const isMobile = useIsMobile();
  const host = usePushPageHost();
  return isMobile && host !== undefined;
}

/**
 * A group's description on a phone parameter page, as an iOS grouped section's footer: muted, at the description size,
 * starting where the cards' row text does. Under its `card` it sits 8px below it, half the 16px to the next card, so it
 * reads as that card's own, where a drawer group's footnote sits (`ComboBoxResponsive`); the note of a whole `page` of
 * sections is one more item of the page, 16px under the last.
 *
 * @param props - What the note describes, a card or a whole page, and its text.
 * @returns The description as a muted line under the card or the page.
 * @public
 */
export function ParameterNote({
  of,
  children,
}: {
  readonly of: 'card' | 'page';
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      data-slot='parameter-note'
      className={cn('mx-4 px-4 text-xs text-pretty text-muted-foreground', of === 'card' && 'mt-2')}
    >
      {children}
    </div>
  );
}

/**
 * The body of a page a parameter group or a pane pushes: its fields' density and colours (a pushed page portals out of
 * the pane that sets them) and the space above and below its cards.
 *
 * @public
 */
export const parameterPushPageBodyClass = cn('flex flex-col gap-4 py-4', parameterFieldSurfaceClass);

/**
 * A parameter group as a phone drawer row that pushes a page (the viewer settings and Settings pages' push, OP19,
 * OP93): the title, a trailing status such as a count and a chevron; its fields are the page's card rows, and its
 * description the muted note under the card. Back steps out and focus returns to the row. The row sits in the card of
 * the level that holds it, so a group inside a group pushes again, to any depth.
 *
 * @param props - The title, the trailing status, the controls beside the row, the description and the fields.
 * @returns The row and, while open, its page.
 * @public
 */
export function ParameterPushGroup({
  title,
  trailing,
  headerActions,
  description,
  footer,
  hasCard = true,
  children,
}: {
  readonly title: string;
  /** Status between the title and the chevron, such as `(12)`. */
  readonly trailing?: ReactNode;
  /** Controls beside the row, outside it, such as an array item's remove button. */
  readonly headerActions?: ReactNode;
  /** The muted note under the page's card. */
  readonly description?: ReactNode;
  /** Content under the page's card, such as an array's Add. */
  readonly footer?: ReactNode;
  /**
   * Whether the page draws one card around its children. An object's page does not: its own fields lay themselves out
   * as the page's cards and labelled sections ({@link ParameterPageSections}).
   */
  readonly hasCard?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const triggerReference = useRef<HTMLButtonElement>(null);
  return (
    <div data-slot='parameter-push-group' className='flex min-w-0 items-center gap-2'>
      <ButtonBase
        ref={triggerReference}
        aria-haspopup='dialog'
        aria-expanded={isOpen}
        /* The whole card row opens the page (Rule 1: a full-width row is its own target). */
        className="flex min-h-9 min-w-0 flex-1 cursor-action items-center gap-2 text-left text-sm after:absolute after:inset-0 after:content-['']"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        <span className='min-w-0 flex-1 truncate text-foreground'>{title}</span>
        {trailing}
        <ChevronRight aria-hidden='true' className='size-4 shrink-0 text-muted-foreground' />
      </ButtonBase>
      {headerActions ? <span className='relative z-10 shrink-0'>{headerActions}</span> : null}
      {isOpen ? (
        <DrawerPushPage
          data-slot='parameter-push-page'
          title={title}
          returnFocus={() => triggerReference.current ?? undefined}
          onBack={() => {
            setIsOpen(false);
          }}
        >
          <div className={parameterPushPageBodyClass}>
            {hasCard ? (
              /* The card and its note are one item of the page, so the note keeps its 8px under the card. */
              <div className='flex min-w-0 flex-col'>
                <div data-slot='parameter-push-card' className={drawerGroupCardClass}>
                  {children}
                </div>
                {description ? <ParameterNote of='card'>{description}</ParameterNote> : null}
              </div>
            ) : (
              <>
                {children}
                {description ? <ParameterNote of='page'>{description}</ParameterNote> : null}
              </>
            )}
            {footer ? <div className='px-4'>{footer}</div> : null}
          </div>
        </DrawerPushPage>
      ) : null}
    </div>
  );
}

/**
 * A labelled section of a phone parameter page (Mobile UI Policy, Rule 5): the group's name as the muted label above
 * its card, the group's fields as the card's rows, and its description as the muted note under the card. A page shows
 * its top-level groups this way, open, with no disclosure to tap; a group inside one of them is a row of this card that
 * pushes its own page ({@link ParameterPushGroup}), whose top-level groups are sections again, to any depth.
 *
 * @param props - The title, the status and controls beside it, the description, the footer and the fields.
 * @returns The section.
 * @public
 */
export function ParameterSection({
  title,
  searchTerm = '',
  trailing,
  headerActions,
  description,
  footer,
  bodyClassName,
  children,
}: {
  readonly title: string;
  /** Highlights the matching part of the title. */
  readonly searchTerm?: string;
  /** Status after the title, such as `(12)`. */
  readonly trailing?: ReactNode;
  /** Controls beside the label, such as an array item's remove button. */
  readonly headerActions?: ReactNode;
  /** The muted note under the card. */
  readonly description?: ReactNode;
  /** Content under the card, such as an array's Add. */
  readonly footer?: ReactNode;
  /** Layout for the card's children, such as a union's grid. */
  readonly bodyClassName?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <section data-slot='parameter-section' aria-label={title} className='flex min-w-0 flex-col'>
      <div data-slot='parameter-section-label' className='mx-4 mb-2 flex min-h-5 items-center gap-2 px-4'>
        <h3 className='min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground'>
          <HighlightText text={title} searchTerm={searchTerm} />
        </h3>
        {trailing}
        {headerActions}
      </div>
      <div data-slot='parameter-section-card' className={cn(drawerGroupCardClass, bodyClassName)}>
        {children}
      </div>
      {description ? <ParameterNote of='card'>{description}</ParameterNote> : null}
      {footer ? <div className='mx-4 mt-2'>{footer}</div> : null}
    </section>
  );
}

/**
 * The fields of a phone parameter page, in their schema order: each run of plain fields is one card with no label,
 * and each group between them is a labelled {@link ParameterSection}.
 *
 * @param props - The page's items, each marked as a group or a plain field.
 * @returns The page's cards.
 * @public
 */
export function ParameterPageSections({
  items,
  className,
}: {
  readonly items: ReadonlyArray<Readonly<{ key: string; isGroup: boolean; content: ReactNode }>>;
  readonly className?: string;
}): React.JSX.Element {
  /* A run's items keep their own keys, so React tells a card's rows apart as a filter adds and removes them. */
  const runs: Array<{ key: string; isGroup: boolean; contents: Array<{ key: string; content: ReactNode }> }> = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (!item.isGroup && last !== undefined && !last.isGroup) {
      last.contents.push(item);
    } else {
      runs.push({
        key: item.key,
        isGroup: item.isGroup,
        contents: [item],
      });
    }
  }
  return (
    <div data-slot='parameter-page' className={cn('flex flex-col gap-4', className)}>
      {runs.map((run) => {
        const contents = run.contents.map((item) => <Fragment key={item.key}>{item.content}</Fragment>);
        return run.isGroup ? (
          <Fragment key={run.key}>{contents}</Fragment>
        ) : (
          /* A run whose fields a filter hides leaves no empty card. */
          <div key={run.key} data-slot='parameter-page-card' className={cn(drawerGroupCardClass, 'empty:hidden')}>
            {contents}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A glyph's tooltip that a tap opens too. The shared tooltip is for hover and keyboard focus, and a touch screen has
 * neither; this one's words are nowhere else, so a tap shows them and the next one, on the glyph or beside it, ends it.
 *
 * @param props - The tooltip's content and the glyph's button.
 * @returns The button and, while open, its tooltip.
 */
function TapTooltip({
  content,
  children,
}: {
  readonly content: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  /* What the press now ending asks for. The tooltip closes on every press, so the click no longer knows it was open;
   * and not every browser's click says which pointer made it. */
  const isOpeningTap = useRef(false);
  return (
    <Tooltip open={isOpen} onOpenChange={setIsOpen}>
      <TooltipTrigger
        asChild
        onPointerDown={(event) => {
          isOpeningTap.current = event.pointerType !== 'mouse' && !isOpen;
        }}
        onClick={(event) => {
          if (isOpeningTap.current) {
            isOpeningTap.current = false;
            /* A prevented click is one the primitive does not close on. */
            event.preventDefault();
            setIsOpen(true);
          }
        }}
      >
        {children}
      </TooltipTrigger>
      {content}
    </Tooltip>
  );
}

/**
 * An info glyph beside a field's name that explains it, such as an inferred unit.
 *
 * On desktop it is a ghost icon button with a tooltip, which a tap on a touch tablet opens. On a phone it is drawn
 * inside the 20px text line of its row, a 14px glyph in a 16px circle, so a described row keeps its height; its tap
 * target grows invisibly to 32px (Mobile UI Policy, Rule 1) and, apart from the row's other controls, meets WCAG 2.5.8
 * by spacing. Inside a push host a tap pushes a page holding the explanation, as an About line does (OP78), never a
 * popover; Back returns focus to the glyph.
 *
 * @param props - The glyph's accessible name, the page's title and the explanation.
 * @returns The glyph and, while open on a phone, its page.
 * @public
 */
export function ParameterInfo({
  label,
  title,
  icon: Icon = Info,
  isStatus = false,
  children,
}: {
  /** The glyph's accessible name, naming what it explains: `Inferred unit for Width`. */
  readonly label: string;
  /** The tooltip's text, and the title of the page a phone pushes. */
  readonly title: string;
  /** The glyph. `Info` when absent. */
  readonly icon?: LucideIcon;
  /**
   * The glyph tells the parameter's state and not a hint: it is drawn at full strength, and the tooltip holds the
   * explanation under the title.
   */
  readonly isStatus?: boolean;
  /** The explanation a phone's page holds under its title. */
  readonly children: ReactNode;
}): React.JSX.Element {
  const isMobile = useIsMobile();
  const canPush = useCanPushParameterPages();
  const [isOpen, setIsOpen] = useState(false);
  const triggerReference = useRef<HTMLButtonElement>(null);
  const tooltip = isStatus ? (
    <TooltipContent className='max-w-64 text-pretty'>
      <p className='font-medium'>{title}</p>
      <p>{children}</p>
    </TooltipContent>
  ) : (
    <TooltipContent>{title}</TooltipContent>
  );

  if (!isMobile) {
    return (
      <TapTooltip content={tooltip}>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          /* Stands alone beside the name: 4 px of free room on each side gives a touch tablet's circle its target
           * (Rule 1); a fine pointer keeps the drawn shape. */
          className={cn(
            'relative z-10 touch-reach-1 hover:bg-transparent hover:text-foreground',
            isStatus ? 'text-muted-foreground' : 'text-muted-foreground/60',
          )}
          aria-label={label}
        >
          <Icon aria-hidden='true' />
        </Button>
      </TapTooltip>
    );
  }

  /* A glyph in a text line: a 14px glyph on an unfilled 16px circle (24px under a coarse pointer, WCAG 2.5.8's drawn
   * minimum) whose negative block margin keeps the name line at 20px, so a row with one is no taller. Under a coarse
   * pointer its invisible target reaches the full 44px (`touch-target`, Rule 1): 10px of reach on each side. The 44px
   * row holds it on the block axis; on the inline axis its 4px end margin plus the line's 6px gap keeps that reach
   * off the reset button beside it, and the row's 8px gap keeps it off the value field when the name truncates. */
  const glyph = (
    <Button
      ref={triggerReference}
      type='button'
      variant='ghost'
      size='icon-2xs'
      glyph='sm'
      surface='none'
      shape='round'
      data-slot='parameter-info'
      aria-label={label}
      aria-haspopup={canPush ? 'dialog' : undefined}
      aria-expanded={canPush ? isOpen : undefined}
      className='relative z-10 -my-0.5 text-muted-foreground touch-reach-2.5 hover:bg-transparent hover:text-foreground pointer-coarse:mr-1'
      onClick={
        canPush
          ? () => {
              setIsOpen(true);
            }
          : undefined
      }
    >
      <Icon aria-hidden='true' />
    </Button>
  );

  if (!canPush) {
    return <TapTooltip content={tooltip}>{glyph}</TapTooltip>;
  }

  return (
    <>
      {glyph}
      {isOpen ? (
        <DrawerPushPage
          data-slot='parameter-info-page'
          title={title}
          returnFocus={() => triggerReference.current ?? undefined}
          onBack={() => {
            setIsOpen(false);
          }}
        >
          <div className={parameterPushPageBodyClass}>
            <div data-slot='parameter-info-card' className={drawerGroupCardClass}>
              <p className='px-4 py-3 text-(length:--text-row) leading-(--text-row--line-height) text-pretty text-foreground'>
                {children}
              </p>
            </div>
          </div>
        </DrawerPushPage>
      ) : null}
    </>
  );
}

/** One fact on a parameter's page: what it is about, and what the manifest says. */
type ParameterPageFact = Readonly<{ topic: string; value: string; ownRow?: string; isCode?: boolean }>;

/**
 * A row of a parameter page's card: at least the 44px touch row, its text 16px from the card's edge and a hairline
 * above it from the text to the trailing content edge, which the card clips on its first row (Mobile UI Policy,
 * Rule 5).
 */
const parameterPageRowClass =
  "relative flex min-h-touch-row items-center gap-4 px-4 py-2 text-sm before:pointer-events-none before:absolute before:inset-x-4 before:-top-px before:border-t before:border-border before:content-['']";

/**
 * A phone's page for one parameter (Parameter Presentation Policy, rule 9): the glyph at the end of the row's name
 * pushes a page titled with the name. The page holds the control at the drawer's full width, the description in full
 * under it, the manifest's facts as rows, and Reset in the header's end slot, always drawn and disabled at the
 * default (OP17). The glyph is
 * the phone info glyph: 14px in a 16px circle inside the name's text line, with a 44px target.
 *
 * @param props - The parameter's name, whether its page is open, and what the page holds.
 * @returns The glyph and, while open, the page.
 * @public
 */
export function ParameterPage({
  name,
  isOpen,
  onOpenChange,
  control,
  description,
  level,
  facts,
  note,
  onReset,
  isChanged,
}: {
  readonly name: string;
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  /** The parameter's control, drawn at the page's full width; absent for a control that stays in its row. */
  readonly control?: ReactNode;
  readonly description?: ReactNode;
  /** How the model follows the parameter, under its control and description; it may render nothing. */
  readonly level?: ReactNode;
  readonly facts: readonly ParameterPageFact[];
  /** What Tau guessed about the parameter, as the note under its facts. */
  readonly note?: string;
  /** Returns the parameter to its default; absent where it has none to return to. */
  readonly onReset?: () => void;
  /** Whether the value differs from the default. */
  readonly isChanged: boolean;
}): React.JSX.Element {
  const triggerReference = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={triggerReference}
        type='button'
        variant='ghost'
        size='icon-2xs'
        glyph='sm'
        surface='none'
        shape='round'
        data-slot='parameter-info'
        aria-label={`About ${name}`}
        aria-haspopup='dialog'
        aria-expanded={isOpen}
        className='relative z-10 -my-0.5 text-muted-foreground touch-reach-2.5 hover:bg-transparent hover:text-foreground pointer-coarse:mr-1'
        onClick={() => {
          onOpenChange(true);
        }}
      >
        <Info aria-hidden='true' />
      </Button>
      {isOpen ? (
        <DrawerPushPage
          data-slot='parameter-about-page'
          title={name}
          /* Back takes focus, not the control: a focused number field is a field being typed in, which a drag cannot
           * scrub. */
          initialFocus={(page) => page.querySelector<HTMLElement>('button[aria-label="Back"]') ?? undefined}
          /* The page's one reset, in its header's end slot, always drawn and disabled at the default (OP17). */
          end={
            onReset === undefined ? undefined : (
              <DrawerAction aria-label={`Reset ${name}`} disabled={!isChanged} onClick={onReset}>
                <RotateCcw aria-hidden='true' />
              </DrawerAction>
            )
          }
          returnFocus={() => triggerReference.current ?? undefined}
          onBack={() => {
            onOpenChange(false);
          }}
        >
          <div className={parameterPushPageBodyClass}>
            {control === undefined && !description ? null : (
              <div className='flex min-w-0 flex-col'>
                {control === undefined ? null : (
                  <div data-slot='parameter-about-control' className={drawerGroupCardClass}>
                    <div className='flex min-h-touch-row items-center px-4 py-1'>{control}</div>
                  </div>
                )}
                {description ? (
                  control === undefined ? (
                    <ParameterNote of='page'>{description}</ParameterNote>
                  ) : (
                    <ParameterNote of='card'>{description}</ParameterNote>
                  )
                ) : null}
              </div>
            )}
            {level}
            {facts.length === 0 ? null : (
              <div className='flex min-w-0 flex-col'>
                <dl data-slot='parameter-about-facts' className={drawerGroupCardClass}>
                  {facts.map((fact) => (
                    <div key={`${fact.topic}:${fact.value}`} className={parameterPageRowClass}>
                      <dt className='shrink-0 text-foreground'>{fact.topic}</dt>
                      <dd className='min-w-0 flex-1 text-right break-words text-muted-foreground tabular-nums'>
                        {fact.isCode === true ? (
                          <code className='font-mono'>{fact.value}</code>
                        ) : (
                          (fact.ownRow ?? fact.value)
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                {note === undefined ? null : <ParameterNote of='card'>{note}</ParameterNote>}
              </div>
            )}
          </div>
        </DrawerPushPage>
      ) : null}
    </>
  );
}
