/**
 * SolidCraft Code elements: JSX makes plain element trees, and function components are called until only intrinsic
 * elements (`<box>`, `<extrude>`, ...) are left. Mirrors the upstream `solidcraft` TypeScript client (MIT OR
 * Apache-2.0, tangency-labs/solidcraft `typescript/src/element.ts`).
 */

import { isRecordObject } from '@taucad/runtime/kernel';

/** Where an element is in the user's file, from the JSX development transform. */
export type Source = Readonly<{
  fileName?: string;
  lineNumber?: number;
  columnNumber?: number;
}>;

/** The fragment marker `<>...</>` produces. @public */
// eslint-disable-next-line @typescript-eslint/naming-convention -- JSX runtimes export `Fragment`.
export const Fragment: unique symbol = Symbol.for('solidcraft.fragment');

/** A function component. @public */
// oxlint-disable-next-line @typescript-eslint/no-explicit-any -- components take any props, as JSX components do.
export type Component = (props: any) => Child;

/** One JSX element. @public */
export type Element = Readonly<{
  $$element: true;
  type: string | Component | typeof Fragment;
  props: Readonly<Record<string, unknown>>;
  source?: Source;
}>;

/** Anything JSX may place as a child. @public */
// oxlint-disable-next-line typescript/no-restricted-types -- JSX children are null when a branch renders nothing.
export type Child = Element | Child[] | null | undefined | boolean | string | number;

/**
 * Create an element; the classic and automatic JSX transforms both end here.
 * @param type - Intrinsic tag, component or fragment.
 * @param props - Element props, including `children`.
 * @param source - Where the element is in the source, from the development transform.
 * @returns The element.
 * @public
 */
export function createElement(
  type: Element['type'],
  props: Readonly<Record<string, unknown>> | undefined,
  source?: Source,
): Element {
  return { $$element: true, type, props: props ?? {}, ...(source?.fileName ? { source } : {}) };
}

/**
 * The classic transform's factory: children arrive as extra arguments.
 * @param type - Intrinsic tag, component or fragment.
 * @param props - Element props.
 * @param children - Children written between the tags.
 * @returns The element.
 * @public
 */
export function createClassicElement(
  type: Element['type'],
  props: Readonly<Record<string, unknown>> | undefined,
  ...children: Child[]
): Element {
  if (children.length === 0) {
    return createElement(type, props);
  }
  // oxlint-disable-next-line react/no-children-prop -- this is the JSX factory that turns arguments into the prop.
  return createElement(type, { ...props, children: children.length === 1 ? children[0] : children });
}

/**
 * Whether a value is an element.
 * @param value - Any value.
 * @returns True for elements made by this module.
 * @public
 */
export function isElement(value: unknown): value is Element {
  return isRecordObject(value) && value['$$element'] === true;
}

/** An intrinsic element after rendering: its tag, its props without children, its children. @public */
export type Node = Readonly<{
  tag: string;
  props: Readonly<Record<string, unknown>>;
  children: readonly Node[];
  source?: Source;
  /** The nearest named function component the node came from, for messages. */
  component?: string;
}>;

/**
 * Where a node was written, for messages.
 * @param source - The node's source.
 * @returns ` (file:line)`, or an empty string when unknown.
 */
export function where(source?: Source): string {
  if (!source?.fileName) {
    return '';
  }
  const file = source.fileName.split(/[\\/]/u).pop();
  return ` (${file}:${source.lineNumber ?? '?'})`;
}

/**
 * Render a child to intrinsic nodes, calling function components.
 * @param child - What a component returned.
 * @param component - The enclosing component's name.
 * @param source - The enclosing element's source.
 * @returns The intrinsic nodes in order.
 * @public
 */
export function render(child: unknown, component?: string, source?: Source): Node[] {
  if (child === null || child === undefined || typeof child === 'boolean') {
    return [];
  }
  if (Array.isArray(child)) {
    return child.flatMap((item: unknown) => render(item, component, source));
  }
  if (typeof child === 'string' || typeof child === 'number') {
    throw new TypeError(`Text ${JSON.stringify(child)} is not a shape${where(source)}: put numbers in props.`);
  }
  if (!isElement(child)) {
    throw new TypeError(`A ${typeof child} is not an element${where(source)}.`);
  }
  const { type, props } = child;
  const elementSource = child.source ?? source;
  if (type === Fragment) {
    return render(props['children'], component, elementSource);
  }
  if (typeof type === 'function') {
    return render(type(props), type.name || component, elementSource);
  }
  const { children, ...rest } = props;
  return [
    {
      tag: type,
      props: rest,
      children: render(children, component, elementSource),
      ...(elementSource ? { source: elementSource } : {}),
      ...(component ? { component } : {}),
    },
  ];
}
