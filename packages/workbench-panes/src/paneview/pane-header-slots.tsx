/**
 * A pane's header, hosted or in place (Mobile UI Policy Rule 6, "one header"). A host that draws its own header around
 * a pane (a phone drawer) marks where the pane's title and actions go with {@link PaneHeaderSlot}; the pane hands them
 * over with {@link PaneHeaderFill} and drops its own header while {@link useIsPaneHeaderHosted} says so. Without a host
 * slot nothing is handed over and the pane draws its header where it always has, so a desktop host changes nothing.
 */
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@taucad/ui/components/button';
import { DrawerGrabStrip } from '@taucad/ui/components/drawer';
import { cn } from '@taucad/ui/utils/cn';

/**
 * Where a host header takes a pane's content: `title`, the header's title (a picker capsule); `end`, the header's
 * trailing actions, before the host's own.
 *
 * @public
 */
export type PaneHeaderSlotName = 'title' | 'end';

/**
 * The properties a pane's title control receives: its title and the button properties a trigger wrapping it passes on
 * (`onClick`, `aria-expanded`, a `ref`).
 *
 * @public
 */
export type PaneHeaderTitleProperties = Omit<ComponentProps<'button'>, 'children' | 'title'> & {
  /** The title the control shows. */
  readonly title: string;
  /** A glyph before the title, such as the shown model's file icon. */
  readonly leading?: ReactNode;
};

type PaneHeaderSlotsValue = Readonly<{
  targets: Readonly<Partial<Record<PaneHeaderSlotName, HTMLElement | undefined>>>;
  fills: Readonly<Partial<Record<PaneHeaderSlotName, number>>>;
  setTarget: (name: PaneHeaderSlotName, target: HTMLElement | undefined) => void;
  addFill: (name: PaneHeaderSlotName) => () => void;
  renderTitle: ((properties: PaneHeaderTitleProperties) => ReactNode) | undefined;
}>;

const PaneHeaderSlotsContext = createContext<PaneHeaderSlotsValue | undefined>(undefined);

/**
 * Scope a host header and the pane under it. It draws nothing; a pane is hosted only once the host renders a
 * {@link PaneHeaderSlot} inside it, so a host renders the slots where it docks the pane and leaves them out elsewhere.
 *
 * @param properties - The host header and pane, and how the host draws a pane's title control.
 * @returns The scope.
 * @public
 * @example <caption>Host a pane's header in a phone drawer's header.</caption>
 * ```tsx
 * <PaneHeaderSlots renderTitle={({ title, ...button }) => <TitleCapsule title={title} {...button} />}>
 *   <header>
 *     <PaneHeaderSlot name='title'><h2>Parameters</h2></PaneHeaderSlot>
 *     <PaneHeaderSlot name='end' />
 *     <CloseButton />
 *   </header>
 *   <ParametersPane />
 * </PaneHeaderSlots>
 * ```
 */
export function PaneHeaderSlots({
  children,
  renderTitle,
}: {
  readonly children: ReactNode;
  /** Draws a pane's title control in the host's style (a chrome title capsule); a plain outline button without it. */
  readonly renderTitle?: (properties: PaneHeaderTitleProperties) => ReactNode;
}): React.JSX.Element {
  const [targets, setTargets] = useState<Partial<Record<PaneHeaderSlotName, HTMLElement | undefined>>>({});
  const [fills, setFills] = useState<Partial<Record<PaneHeaderSlotName, number>>>({});
  const setTarget = useCallback((name: PaneHeaderSlotName, target: HTMLElement | undefined) => {
    setTargets((current) => (current[name] === target ? current : { ...current, [name]: target }));
  }, []);
  const addFill = useCallback((name: PaneHeaderSlotName) => {
    setFills((current) => ({ ...current, [name]: (current[name] ?? 0) + 1 }));
    return () => {
      setFills((current) => ({ ...current, [name]: (current[name] ?? 1) - 1 }));
    };
  }, []);
  const value = useMemo(
    () => ({ targets, fills, setTarget, addFill, renderTitle }),
    [addFill, fills, renderTitle, setTarget, targets],
  );
  return <PaneHeaderSlotsContext value={value}>{children}</PaneHeaderSlotsContext>;
}

/**
 * The place in a host header that takes a pane's content for `name`. Its children are the host's own content for that
 * place (the host's title), shown while no pane fills it.
 *
 * @param properties - The slot's name and the host's content for it.
 * @returns The slot.
 * @public
 * @example <caption>Mark a drawer header's end slot before its Close.</caption>
 * ```tsx
 * <PaneHeaderSlot name='end' />
 * ```
 */
export function PaneHeaderSlot({
  name,
  children,
}: {
  readonly name: PaneHeaderSlotName;
  readonly children?: ReactNode;
}): ReactNode {
  const slots = useContext(PaneHeaderSlotsContext);
  const setTarget = slots?.setTarget;
  const attach = useCallback(
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React's ref callback API passes null on detach.
    (element: HTMLElement | null) => {
      setTarget?.(name, element ?? undefined);
    },
    [name, setTarget],
  );
  if (slots === undefined) {
    return children;
  }
  const isFilled = (slots.fills[name] ?? 0) > 0;
  return (
    <>
      {isFilled ? null : children}
      {/* No box of its own: what a pane hands over lays out in the host header's row. */}
      <span ref={attach} data-slot={`pane-header-${name}`} className='contents' />
    </>
  );
}

/**
 * Whether a host header takes this pane's header: a {@link PaneHeaderSlot} is rendered around it. The pane then hands
 * its title and actions over with {@link PaneHeaderFill} and draws no header of its own.
 *
 * @returns Whether the pane's header is hosted.
 * @public
 * @example <caption>Drop the in-place header while hosted.</caption>
 * ```tsx
 * const isHosted = useIsPaneHeaderHosted();
 * return isHosted ? <PaneHeaderFill name='end'>{actions}</PaneHeaderFill> : <PaneviewHeader api={api}>{actions}</PaneviewHeader>;
 * ```
 */
export function useIsPaneHeaderHosted(): boolean {
  const targets = useContext(PaneHeaderSlotsContext)?.targets;
  return targets !== undefined && (targets.title !== undefined || targets.end !== undefined);
}

/**
 * Hand content to the host header's `name` slot. Renders nothing where no host slot of that name is rendered, so a
 * pane draws the same content in place there.
 *
 * A host header in a phone drawer is the drawer's grab strip (Mobile UI Policy Rule 6a). The content is portaled, so its
 * presses bubble through the pane's tree, not the header's: it takes a `DrawerGrabStrip` of its own, and a drag that
 * starts on it moves the drawer as one that starts on the host's own controls does. Outside a drawer that adds nothing.
 *
 * @param properties - The slot's name and the content.
 * @returns The content, rendered in the host's slot.
 * @public
 * @example <caption>Put a pane's reset in the drawer header's end slot.</caption>
 * ```tsx
 * <PaneHeaderFill name='end'>
 *   <ResetButton />
 * </PaneHeaderFill>
 * ```
 */
export function PaneHeaderFill({
  name,
  children,
}: {
  readonly name: PaneHeaderSlotName;
  readonly children: ReactNode;
}): ReactNode {
  const slots = useContext(PaneHeaderSlotsContext);
  const target = slots?.targets[name];
  const addFill = slots?.addFill;
  const isTargeted = target !== undefined;
  useLayoutEffect(() => (isTargeted ? addFill?.(name) : undefined), [addFill, isTargeted, name]);
  return target === undefined ? null : createPortal(<DrawerGrabStrip>{children}</DrawerGrabStrip>, target);
}

/**
 * A pane's title as the host header's title control, in the host's style (`renderTitle`); a trigger may wrap it
 * (`asChild`), which passes its button properties on.
 *
 * @param properties - The title and button properties.
 * @returns The title control.
 * @public
 * @example <caption>Make the drawer title the pane's unit picker.</caption>
 * ```tsx
 * <PaneHeaderFill name='title'>
 *   <Picker>
 *     <PaneHeaderTitle title='bracket.ts' />
 *   </Picker>
 * </PaneHeaderFill>
 * ```
 */
export function PaneHeaderTitle({ title, leading, className, ...properties }: PaneHeaderTitleProperties): ReactNode {
  const renderTitle = useContext(PaneHeaderSlotsContext)?.renderTitle;
  if (renderTitle !== undefined) {
    return renderTitle({ title, leading, className, ...properties });
  }
  return (
    <Button type='button' variant='outline' className={cn('min-w-0', className)} {...properties}>
      {leading}
      <span className='min-w-0 truncate'>{title}</span>
    </Button>
  );
}
