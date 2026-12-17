import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createScalarEvaluator, evaluateScalarProgram } from '#evaluate.js';
import {
  buildExpression,
  direct,
  evaluateDirectly,
  expressionOf,
  interestingDouble,
  registerOps,
} from '#expression.test-support.js';
import { applyScalarOp, scalarOpArity } from '#instruction.js';
import { createScalarProgramBuilder, optimizeScalarProgram } from '#program.js';

const slotCount = 4;
const slotValues = fc.array(interestingDouble(), {
  minLength: slotCount,
  maxLength: slotCount,
});

describe('evaluateScalarProgram', () => {
  it.each(registerOps)('should compute "%s" exactly as JavaScript does', (op) => {
    fc.assert(
      fc.property(fc.array(interestingDouble(), { minLength: 3, maxLength: 3 }), (values) => {
        const operands = values.slice(0, scalarOpArity[op]);
        const builder = createScalarProgramBuilder();
        const register = builder.emit(
          op,
          operands.map((_, index) => builder.slot(index)),
        );
        const registers = evaluateScalarProgram(builder.build(), operands);
        expect(registers[register]).toBe(direct(op, operands));
        expect(applyScalarOp(op, operands)).toBe(direct(op, operands));
      }),
      { numRuns: 300 },
    );
  });

  it('should equal direct JavaScript arithmetic on random expressions', () => {
    fc.assert(
      fc.property(expressionOf(slotCount), slotValues, (expression, slots) => {
        const builder = createScalarProgramBuilder();
        const register = buildExpression(builder, expression);
        const registers = evaluateScalarProgram(builder.build(), slots);
        expect(registers[register]).toBe(evaluateDirectly(expression, slots));
      }),
      { numRuns: 2000 },
    );
  });

  it('should keep every root bit for bit through optimization', () => {
    fc.assert(
      fc.property(
        fc.array(expressionOf(slotCount), { minLength: 1, maxLength: 6 }),
        slotValues,
        (expressions, slots) => {
          const builder = createScalarProgramBuilder();
          const roots = expressions.map((expression) => buildExpression(builder, expression));
          const program = builder.build();
          const optimized = optimizeScalarProgram({ program, roots });
          const before = evaluateScalarProgram(program, slots);
          const after = evaluateScalarProgram(optimized.program, slots);
          expect(optimized.program.ops.length).toBeLessThanOrEqual(program.ops.length);
          for (const root of roots) {
            expect(after[optimized.registers[root]!]).toBe(before[root]);
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('createScalarEvaluator', () => {
  it('should match full evaluation after any sequence of slot moves', () => {
    fc.assert(
      fc.property(
        fc.array(expressionOf(slotCount), { minLength: 1, maxLength: 5 }),
        slotValues,
        fc.array(slotValues, { minLength: 1, maxLength: 6 }),
        (expressions, initial, moves) => {
          const builder = createScalarProgramBuilder();
          for (const expression of expressions) {
            buildExpression(builder, expression);
          }
          const program = builder.build();
          const evaluator = createScalarEvaluator({ program, slots: initial });
          for (const move of moves) {
            // Move a random subset: keep some slots where they were.
            const next = move.map((value, index) => (index % 2 === 0 ? value : evaluator.slots[index]!));
            evaluator.evaluate(next);
            expect([...evaluator.registers]).toEqual([...evaluateScalarProgram(program, next)]);
          }
        },
      ),
      { numRuns: 500 },
    );
  });

  it('should run only the instructions in the cone of the moved slot', () => {
    const builder = createScalarProgramBuilder();
    const width = builder.slot(0);
    const height = builder.slot(1);
    const half = builder.emit('div', [width, builder.constant(2)]);
    const area = builder.emit('mul', [width, height]);
    const tall = builder.emit('mul', [height, builder.constant(3)]);
    const evaluator = createScalarEvaluator({
      program: builder.build(),
      slots: [10, 4],
    });
    expect(evaluator.evaluate([10, 4])).toBe(0);
    expect(evaluator.evaluate([10, 5])).toBe(3);
    expect(evaluator.registers[area]).toBe(50);
    expect(evaluator.registers[tall]).toBe(15);
    expect(evaluator.registers[half]).toBe(5);
    expect(evaluator.dependsOn(half, 1)).toBe(false);
    expect(evaluator.dependsOn(area, 1)).toBe(true);
  });

  it('should refuse a slot vector of another length', () => {
    const builder = createScalarProgramBuilder();
    builder.slot(0);
    const evaluator = createScalarEvaluator({
      program: builder.build(),
      slots: [1],
    });
    expect(() => evaluator.evaluate([1, 2])).toThrow(RangeError);
  });
});
