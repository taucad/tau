import type { ComponentProps, ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { cn } from '@taucad/ui/utils/cn';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { disclosureMotion } from '@taucad/ui/components/actions';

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
 * `ObjectFieldTemplate` in `rjsf-theme.tsx` renders every Parameters group with it; the Kinematics pane reuses it.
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
