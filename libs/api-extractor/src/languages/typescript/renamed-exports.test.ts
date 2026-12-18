import { describe, expect, it } from 'vitest';

import { unwrapRenamedExports } from '#languages/typescript/renamed-exports.js';

describe('unwrapRenamedExports', () => {
  it('restores a renamed class and function under their exported names, keeping every line', () => {
    const source = [
      'export declare const Sketch: typeof Sketch_2;',
      '',
      'export declare type Sketch = Sketch_2;',
      '',
      'declare class Sketch_2 extends Shape_2<Wire> {',
      '    clone(): Sketch_2;',
      '}',
      'export declare const Shape: typeof Shape_2;',
      'export declare type Shape<Type extends Wire> = Shape_2<Type>;',
      'declare class Shape_2<Type extends Wire> {}',
      'export declare const asDir: typeof asDir_2;',
      'declare function asDir_2(direction: Direction): Dir;',
      'declare const helper_2: number;',
      'export declare const Drawing: typeof drawModule.Drawing;',
      'export declare type Drawing = Drawing_2;',
      'declare class Drawing_2 {}',
      'declare namespace drawModule { export { Drawing_2 as Drawing } }',
      'export declare type AnyShape = Sketch_2 | Shape_2<Wire>;',
    ].join('\n');
    expect(unwrapRenamedExports(source).split('\n')).toStrictEqual([
      '',
      '',
      '',
      '',
      'export declare class Sketch extends Shape<Wire> {',
      '    clone(): Sketch;',
      '}',
      '',
      '',
      'export declare class Shape<Type extends Wire> {}',
      '',
      'export declare function asDir(direction: Direction): Dir;',
      'declare const helper_2: number;',
      '',
      '',
      'export declare class Drawing {}',
      'declare namespace drawModule { export { Drawing as Drawing } }',
      'export declare type AnyShape = Sketch | Shape<Wire>;',
    ]);
  });

  it('leaves declarations with no renamed re-export unchanged', () => {
    const source =
      'export declare const makeVertex: typeof shapeHelpers.makeVertex;\ndeclare const makeVertex_2: number;';
    expect(unwrapRenamedExports(source)).toBe(source);
  });
});
