/* eslint-disable @typescript-eslint/naming-convention -- JSX runtime and SolidCraft Code export names (`Fragment`, `jsxDEV`, `Lin`, `Sel`) are fixed by their contracts. */
/**
 * The `solidcraft` authoring module as models import it, and its JSX runtimes. Element factories make plain trees;
 * the kernel lowers them to geometry after the model's default export returns.
 */

import { createClassicElement, createElement, Fragment } from '#authoring/element.js';
import type { Child, Element, Source } from '#authoring/element.js';
import { isRecordObject } from '@taucad/runtime/kernel';
import { defineParams, Lin, model } from '#authoring/params.js';
import { edges, Sel } from '#authoring/select.js';

const operation =
  (tag: string) =>
  (props: Record<string, unknown>, ...children: Child[]): Element =>
    createElement(tag, children.length > 0 ? { ...props, children } : props);

const toSource = (value: unknown): Source | undefined => {
  if (!isRecordObject(value) || typeof value['fileName'] !== 'string') {
    return undefined;
  }
  const { fileName, lineNumber, columnNumber } = value;
  return {
    fileName,
    ...(typeof lineNumber === 'number' ? { lineNumber } : {}),
    ...(typeof columnNumber === 'number' ? { columnNumber } : {}),
  };
};

/** Exports of the `solidcraft` module. */
export const solidcraftModule = {
  defineParams,
  model,
  Lin,
  edges,
  Sel,
  Fragment,
  createElement: createClassicElement,
  part: operation('part'),
  box: operation('box'),
  hole: operation('hole'),
  linearPattern: operation('linearPattern'),
} as const;

/** Exports of `solidcraft/jsx-runtime` and `solidcraft/jsx-dev-runtime`. */
export const solidcraftJsxRuntime = {
  Fragment,
  jsx: (type: Element['type'], props: Record<string, unknown>) => createElement(type, props),
  jsxs: (type: Element['type'], props: Record<string, unknown>) => createElement(type, props),
  // The development transform passes key, static flag and source after the props.
  jsxDEV: (type: Element['type'], props: Record<string, unknown>, ...rest: unknown[]) =>
    createElement(type, props, toSource(rest[2])),
} as const;

/** The global the classic JSX transform calls (`React.createElement`) when a file names no JSX import source. */
export const solidcraftClassicJsx = {
  createElement: createClassicElement,
  Fragment,
} as const;
