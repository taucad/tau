import * as React from 'react';
import { Loader } from '@taucad/ui/components/loader';
import { createContext, useContext, useState, useCallback } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ChevronRight } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { Button } from '@taucad/ui/components/button';
import { AnimatedShinyText } from '#components/animated-shiny-text.js';
import {
  ActivityRowBoundary,
  ChatRow,
  activityChevronClassName,
  useActivityRow,
} from '#components/chat-activity-group.js';
import { chatToolListRuleClassName } from '#components/chat-tool-capped-list.js';
import { cn } from '@taucad/ui/utils/cn';

// ============================================================================
// Context
// ============================================================================

type ChatToolCardVariant = 'card' | 'minimal';
type ChatToolCardStatus = 'loading' | 'ready' | 'error' | 'warning';
type ChatToolCardPlacement = 'row' | 'standalone';

type ChatToolCardContextValue = {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  variant: ChatToolCardVariant;
  status: ChatToolCardStatus;
  isCollapsible: boolean;
  /** Where the card sits: a cell of an activity container, or on its own. */
  placement: ChatToolCardPlacement;
};

const ChatToolCardContext = createContext<ChatToolCardContextValue | undefined>(undefined);

function useChatToolCard(): ChatToolCardContextValue {
  const context = useContext(ChatToolCardContext);
  if (!context) {
    throw new Error('ChatToolCard components must be used within a ChatToolCard');
  }

  return context;
}

// ============================================================================
// ChatToolCard (Root)
// ============================================================================

type ChatToolCardProps = {
  readonly children: React.ReactNode;
  readonly variant?: ChatToolCardVariant;
  readonly status?: ChatToolCardStatus;
  /** Ignored inside an activity group, where only the reader opens a row. */
  readonly isDefaultOpen?: boolean;
  readonly isOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly className?: string;
  /**
   * When false, the card has no collapsible content and the chevron is hidden.
   * Defaults to true.
   */
  readonly isCollapsible?: boolean;
};

function ChatToolCard({
  children,
  variant = 'card',
  status: receivedStatus = 'ready',
  isDefaultOpen: defaultOpen = false,
  isOpen: controlledIsOpen,
  onOpenChange,
  className,
  isCollapsible = true,
}: ChatToolCardProps): React.JSX.Element {
  // An activity row never opens itself: failure, streaming and reload all leave it closed.
  const row = useActivityRow();

  // Internal state for uncontrolled mode
  const [internalIsOpen, setInternalIsOpen] = useState(row === undefined ? defaultOpen : false);

  // Determine if controlled
  const isControlled = controlledIsOpen !== undefined;

  // Determine actual open state
  const isOpen = isControlled ? controlledIsOpen : internalIsOpen;
  const placement: ChatToolCardPlacement = row === undefined ? 'standalone' : 'row';
  // A call left running by a turn that has ended draws no motion.
  const status = receivedStatus === 'loading' && row?.isSettled === true ? 'ready' : receivedStatus;

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!isControlled) {
        setInternalIsOpen(open);
      }

      onOpenChange?.(open);
    },
    [isControlled, onOpenChange],
  );

  const contextValue = React.useMemo(
    () => ({
      isOpen,
      setIsOpen: handleOpenChange,
      variant,
      status,
      isCollapsible,
      placement,
    }),
    [isOpen, handleOpenChange, variant, status, isCollapsible, placement],
  );

  return (
    <ChatToolCardContext.Provider value={contextValue}>
      <Collapsible
        open={isOpen}
        className={cn(
          'group/chat-tool-card',
          variant === 'card' && '@container/chat-tool-card overflow-hidden rounded-md border bg-neutral/10',
          className,
        )}
        data-variant={variant}
        data-status={status}
        onOpenChange={handleOpenChange}
      >
        <ActivityRowBoundary>{children}</ActivityRowBoundary>
      </Collapsible>
    </ChatToolCardContext.Provider>
  );
}

// ============================================================================
// ChatToolCardHeader
// ============================================================================

type ChatToolCardHeaderProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
  /** Minimal variant only: a preview of what the row holds, held at the row's far edge after the chevron. */
  readonly trailing?: React.ReactNode;
  /**
   * The row's own controls (a download button, a menu). Rendered after the trigger as its sibling, so a control here is
   * never inside the disclosure button and pressing it does not toggle the row. `trailing` renders inside the trigger
   * and can hold only previews.
   */
  readonly actions?: React.ReactNode;
};

/** The row's own controls, after its trigger and never inside it. */
function HeaderActions({ actions }: { readonly actions: React.ReactNode }): React.JSX.Element {
  return (
    <div data-slot='tool-card-actions' className='flex shrink-0 items-center gap-1'>
      {actions}
    </div>
  );
}

/**
 * Puts a minimal header in its row box (`ChatRow`, a fixed 24 px, 32 px under a coarse pointer), with its own controls
 * after the trigger as its sibling. The box, not its tallest child, sets the row's height.
 */
function inRow(header: React.JSX.Element, actions: React.ReactNode): React.JSX.Element {
  return (
    <ChatRow className='gap-1'>
      {header}
      {actions === undefined ? undefined : <HeaderActions actions={actions} />}
    </ChatRow>
  );
}

/** Puts a card header's own controls after its trigger, as its sibling; without `actions` the trigger stands alone. */
function withActions(header: React.JSX.Element, actions: React.ReactNode): React.JSX.Element {
  if (actions === undefined) {
    return header;
  }

  return (
    <div className='flex min-w-0 items-center gap-1'>
      {header}
      <HeaderActions actions={actions} />
    </div>
  );
}

function ChatToolCardHeader({
  children,
  className: receivedClassName,
  trailing,
  actions,
}: ChatToolCardHeaderProps): React.JSX.Element {
  const { variant, isOpen, isCollapsible } = useChatToolCard();
  /* Beside its controls, the trigger fills what they leave; alone, it keeps its own width. */
  const className = actions === undefined ? receivedClassName : cn('min-w-0 flex-1', receivedClassName);

  if (variant === 'minimal') {
    // Minimal variant: icon (from children), text, then chevron at end (if collapsible)
    const content = (
      <>
        {children}
        {isCollapsible ? <ChevronRight className={cn(activityChevronClassName, isOpen && 'rotate-90')} /> : undefined}
        {trailing === undefined ? undefined : (
          /* Into the line's right padding: 4px from the row's edge, twice the 2px above and below the image. */
          <span className='-mr-2 ml-auto flex shrink-0 items-center gap-1 pl-1'>{trailing}</span>
        )}
      </>
    );

    // When not collapsible, don't use trigger
    if (!isCollapsible) {
      return inRow(
        <div
          className={cn(
            '-ml-2 flex h-6 w-[calc(100%+var(--spacing)*2)] min-w-0 items-center gap-1.5 overflow-hidden px-2 text-sm font-medium text-muted-foreground',
            className,
          )}
        >
          {content}
        </div>,
        actions,
      );
    }

    return inRow(
      <CollapsibleTrigger asChild>
        <Button
          variant='ghost'
          size='xs'
          className={cn(
            'group/chat-tool-trigger -ml-2 flex w-[calc(100%+var(--spacing)*2)] min-w-0 justify-start gap-1.5 overflow-hidden text-sm font-medium text-muted-foreground hover:bg-transparent hover:text-foreground dark:hover:bg-transparent pointer-coarse:min-h-8',
            className,
          )}
        >
          {content}
        </Button>
      </CollapsibleTrigger>,
      actions,
    );
  }

  // Card variant
  if (!isCollapsible) {
    return withActions(
      <div
        className={cn(
          'flex h-7 w-full flex-row items-center gap-1.5 pr-1 pl-2 text-xs text-muted-foreground',
          className,
        )}
      >
        {children}
      </div>,
      actions,
    );
  }

  return withActions(
    <CollapsibleTrigger
      className={cn(
        'group/trigger group/chat-tool-trigger flex h-7 w-full flex-row items-center gap-1.5 pr-1 pl-2 text-xs text-muted-foreground transition-colors hover:bg-foreground/5',
        className,
      )}
    >
      {/* Chevron - visible on hover */}
      <span className='relative flex size-3 items-center justify-center'>
        <ChevronRight
          className={cn(
            'absolute size-3 shrink-0 opacity-0 transition-all duration-150 group-hover/trigger:opacity-100 group-focus-visible/trigger:opacity-100',
            isOpen && 'rotate-90',
          )}
        />
        {/* Icon slot will be rendered here by ChatToolCardIcon */}
      </span>
      {children}
    </CollapsibleTrigger>,
    actions,
  );
}

// ============================================================================
// ChatToolCardIcon
// ============================================================================

type ChatToolIconTone = 'success' | 'warning' | 'error';

const toneClass: Record<ChatToolIconTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-feature',
};

type ChatToolCardIconProps = {
  readonly icon: LucideIcon;
  readonly className?: string;
  /**
   * Semantic tone applied to the leading icon only. Header text and the
   * suffix chevron deliberately stay muted so the icon is the single point
   * of color in a chat-tool row.
   */
  readonly tone?: ChatToolIconTone;
};

function ChatToolCardIcon({ icon: Icon, className, tone }: ChatToolCardIconProps): React.JSX.Element {
  const { status, variant, isCollapsible } = useChatToolCard();

  if (status === 'loading') {
    return <Loader className={cn('size-3 shrink-0 text-inherit', className)} />;
  }

  const toneClassName = tone ? toneClass[tone] : undefined;

  // For card variant, this replaces the chevron when not hovering
  if (variant === 'card') {
    // When not collapsible, render static icon without hover effects
    if (!isCollapsible) {
      return <Icon data-tone={tone} className={cn('size-3 shrink-0', toneClassName, className)} />;
    }

    return (
      <Icon
        data-tone={tone}
        className={cn(
          'absolute size-3 shrink-0 transition-opacity duration-150 group-hover/trigger:opacity-0',
          toneClassName,
          className,
        )}
      />
    );
  }

  // For minimal variant, icon is inline at the start
  return <Icon data-tone={tone} className={cn('size-3 shrink-0', toneClassName, className)} />;
}

// ============================================================================
// ChatToolCardTitle
// ============================================================================

type ChatToolCardTitleProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
};

function ChatToolCardTitle({ children, className }: ChatToolCardTitleProps): React.JSX.Element {
  const { status } = useChatToolCard();

  if (status === 'loading') {
    return (
      <AnimatedShinyText className={cn('block max-w-none min-w-0 truncate', className)}>{children}</AnimatedShinyText>
    );
  }

  return <span className={cn('block min-w-0 truncate', className)}>{children}</span>;
}

// ============================================================================
// ChatToolCardActions
// ============================================================================

type ChatToolCardActionsProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
};

function ChatToolCardActions({ children, className }: ChatToolCardActionsProps): React.JSX.Element {
  return (
    <div
      className={cn(
        'ml-auto flex shrink-0 items-center gap-1',
        // Only show on hover for card variant; a touch screen has no hover.
        'opacity-0 group-hover/chat-tool-card:opacity-100 pointer-coarse:opacity-100',
        className,
      )}
      onClick={(event) => {
        // Prevent triggering the collapsible when clicking actions
        event.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

// ============================================================================
// ChatToolRowAction
// ============================================================================

type ChatToolRowActionProps = Omit<
  React.ComponentProps<typeof Button>,
  'size' | 'variant' | 'className' | 'surface' | 'controlSize' | 'grow' | 'shape' | 'glyph'
> & {
  /** `label` (default): a glyph and words, Button `xs`. `icon`: a glyph alone, Button `icon-xs`; give it an `aria-label`. */
  readonly kind?: 'label' | 'icon';
};

/**
 * The one control a row's header holds in its `actions`, alone or inside a `ButtonGroup`: the row box's own part, at
 * the size table's 24 px, so it is never taller than the row it stands in (closeout R15).
 *
 * It takes its size from `kind` (`xs` or `icon-xs`) and its look from where the row stands: `outline` on a row of its
 * own, `ghost` inside an activity container, whose cell would leave a border 2 px from the cell's hairline. A caller
 * cannot pass a size, a variant or a class, and no surrounding `ControlSurface` grows it.
 *
 * @param properties - The control's kind and the Button's other properties: its children, label and handlers.
 * @returns The control, marked `data-row-action`.
 *
 * @example <caption>A failed step's retry</caption>
 * ```tsx
 * <ChatToolError
 *   errorText={errorText}
 *   action='show this step'
 *   actions={
 *     <ChatToolRowAction onClick={retry}>
 *       <RotateCcw />
 *       Retry
 *     </ChatToolRowAction>
 *   }
 * />
 * ```
 */
function ChatToolRowAction({ kind = 'label', ...properties }: ChatToolRowActionProps): React.JSX.Element {
  const card = useContext(ChatToolCardContext);
  const activityRow = useActivityRow();
  const placement: ChatToolCardPlacement = card?.placement ?? (activityRow === undefined ? 'standalone' : 'row');
  return (
    <Button
      type='button'
      {...properties}
      data-row-action=''
      variant={placement === 'row' ? 'ghost' : 'outline'}
      size={kind === 'icon' ? 'icon-xs' : 'xs'}
      surface='none'
    />
  );
}

// ============================================================================
// ChatToolCardContent
// ============================================================================

type ChatToolCardContentProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
  /** When true, keeps content mounted (uses CSS to hide instead of unmounting) */
  readonly forceMount?: true | undefined;
};

function ChatToolCardContent({ children, className, forceMount }: ChatToolCardContentProps): React.JSX.Element {
  const { variant, placement } = useChatToolCard();
  const isMinimal = variant === 'minimal';

  return (
    <CollapsibleContent
      className={cn(
        // Skip animations when forceMount is true (content is always in DOM)
        !forceMount && 'data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down',
        variant === 'card' && 'border-t',
        isMinimal && placement === 'standalone' && 'pl-1.5',
        isMinimal && placement === 'row' && 'pb-1.5',
        className,
      )}
      forceMount={forceMount}
    >
      {children}
    </CollapsibleContent>
  );
}

// ============================================================================
// ChatToolCardBody
// ============================================================================

type ChatToolCardBodyVariant = 'ruled' | 'plain';

type ChatToolCardBodyProps = {
  readonly children: React.ReactNode;
  /** `ruled` (default): hairline left rule; facts, lists, prose, errors. `plain`: same indent, no rule; framed objects (code and diff viewports, images, layout miniatures). */
  readonly variant?: ChatToolCardBodyVariant;
  readonly className?: string;
};

/**
 * The one body every opened tool card uses, inside `ChatToolCardContent`: indented under the header's words, with a
 * hairline rule for text and none for framed objects. No card sets its own indent.
 *
 * @param properties - The body's content and variant.
 * @returns The body.
 *
 * @example <caption>An opened card's facts</caption>
 * ```tsx
 * <ChatToolCardContent>
 *   <ChatToolCardBody>
 *     <ChatToolProse text={message} />
 *   </ChatToolCardBody>
 * </ChatToolCardContent>
 * ```
 */
function ChatToolCardBody({ children, variant = 'ruled', className }: ChatToolCardBodyProps): React.JSX.Element {
  return (
    <div
      data-slot='tool-card-body'
      data-variant={variant}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 border-l py-0.5 pl-4 text-xs text-muted-foreground',
        variant === 'ruled' ? 'border-foreground/20' : 'border-transparent',
        className,
      )}
    >
      {children}
    </div>
  );
}

// ============================================================================
// ChatToolCardList (for minimal variant)
// ============================================================================

type ChatToolCardListProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly maxHeight?: string;
};

function ChatToolCardList({ children, className, maxHeight = 'max-h-40' }: ChatToolCardListProps): React.JSX.Element {
  return <div className={cn('overflow-y-auto', chatToolListRuleClassName, maxHeight, className)}>{children}</div>;
}

// ============================================================================
// ChatToolCardListItem
// ============================================================================

type ChatToolCardListItemProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
  /**
   * Leading icon component. Accepts any component that renders a `className`
   * prop — `LucideIcon` for generic glyphs, or any custom icon component.
   * For icons that need to be parameterised by data (e.g. `FileExtensionIcon`
   * needs a `filename`), pass a pre-rendered node via `iconNode` instead.
   */
  readonly icon?: React.ComponentType<{ className?: string }>;
  /**
   * Pre-rendered leading icon node. Use this when the icon needs props the
   * `icon` ComponentType signature can't carry (e.g. `<FileExtensionIcon
   * filename={name} />`). Mutually exclusive with `icon`; if both are passed,
   * `iconNode` wins.
   */
  readonly iconNode?: React.ReactNode;
  readonly iconClassName?: string;
};

function ChatToolCardListItem({
  children,
  className,
  icon: Icon,
  iconNode,
  iconClassName,
}: ChatToolCardListItemProps): React.JSX.Element {
  const iconElement = iconNode ?? (Icon ? <Icon className={cn('mt-0.5 size-3 shrink-0', iconClassName)} /> : undefined);

  return (
    <div className={cn('flex items-start gap-2 py-0.5 text-xs text-muted-foreground', className)}>
      {iconElement}
      <span className='min-w-0 wrap-break-word'>{children}</span>
    </div>
  );
}

export {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardActions,
  ChatToolRowAction,
  ChatToolCardContent,
  ChatToolCardBody,
  ChatToolCardList,
  ChatToolCardListItem,
  useChatToolCard,
};

export type {
  ChatToolCardVariant,
  ChatToolCardStatus,
  ChatToolIconTone,
  ChatToolCardBodyVariant,
  ChatToolRowActionProps,
};
