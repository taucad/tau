/**
 * Kernel builds for the drag and host-check tests: whole artifacts with fresh tables at other values
 * (`src/fixtures/check`, written offline by the Replicad plugin's parametric view), and the example models lifted from their
 * stored traces with the kernel's table at each stored sample. No kernel runs in a test.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { faceTableMagic, partWordsOf, readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { createScalarProgramBuilder, remapScalarNames, scalarOpArity, scalarOps } from '@taucad/scalar-core';
import type { ScalarProgram, ScalarRegisterOp } from '@taucad/scalar-core';

import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift } from '#lift.js';

/** A fresh kernel build at some values. */
export type Build = Readonly<{ values: Readonly<Record<string, number>>; table: FaceTable }>;

/** An artifact and fresh builds with its structure. */
export type CheckedModel = Readonly<{ artifact: TracedArtifact; builds: readonly Build[] }>;

const unzip = (url: URL): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(url)));

/**
 * A table read from its own copy of the bytes, so a test may write it, with every rule applied.
 * @param bytes - The bytes of a table, or of the artifact that holds it (its `table.bytes`).
 * @returns The table.
 */
export function tableOf(bytes: Uint8Array<ArrayBuffer>): FaceTable {
  const copy = new Uint8Array(bytes);
  if (new DataView(copy.buffer).getUint32(0, true) !== faceTableMagic.table) {
    const artifact = readParametricArtifact(copy, { strict: true });
    if (!artifact.ok) {
      throw new Error(JSON.stringify(artifact.issues.slice(0, 3)));
    }
    return artifact.value.table;
  }
  const read = readFaceTable(copy, { strict: true });
  if (!read.ok) {
    throw new Error(JSON.stringify(read.issues.slice(0, 3)));
  }
  return read.value;
}

/**
 * Reads stored builds: `<name>.tpa0.gz` and the tables a manifest lists for it.
 * @param directory - Where they are, with a trailing slash.
 * @param name - The model.
 * @param builds - The model's manifest entries.
 * @returns The artifact and its builds.
 */
export function readBuilds(
  directory: URL,
  name: string,
  builds: ReadonlyArray<Readonly<{ file: string; values: Record<string, number> }>>,
): CheckedModel {
  const read = readParametricArtifact(unzip(new URL(`${name}.tpa0.gz`, directory)), { strict: true });
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error(`${name}: no traced artifact`);
  }
  return {
    artifact: read.value,
    builds: builds.map(({ file, values }) => ({ values, table: tableOf(unzip(new URL(file, directory))) })),
  };
}

const checkDirectory = new URL('fixtures/check/', import.meta.url);
type Manifest = Readonly<Record<string, ReadonlyArray<Readonly<{ file: string; values: Record<string, number> }>>>>;

/**
 * A committed model of `src/fixtures/check`.
 * @param name - `l-bracket`, `posed-cylinder` or `posed-bracket`.
 * @returns The artifact and its builds.
 */
export function loadChecked(name: 'l-bracket' | 'posed-cylinder' | 'posed-bracket'): CheckedModel {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', checkDirectory), 'utf8')) as Manifest;
  return readBuilds(checkDirectory, name, manifest[name]!);
}

/**
 * One of the example models lifted from its stored trace, with the kernel's table at every stored sample of its structure.
 * @param model - The example id.
 * @returns The artifact and its builds.
 */
export function loadLifted(model: string): CheckedModel {
  const fixture = loadModel(model);
  const { artifact } = lift(liftInputOf(fixture, loadTrace(model)));
  const builds = fixture.samples.flatMap((sample): Build[] => {
    if (!sample.same) {
      return [];
    }
    const table = tableOf(fixture.table.bytes);
    for (const [part, shadows] of sample.shadows!.entries()) {
      for (const section of ['faces', 'surfaces', 'curves', 'trimPoles'] as const) {
        const words = table.floats(part, section);
        for (const [word, value] of shadows[section].entries()) {
          // `u32` words are `NaN` in both shadows: they are the base's.
          if (!Object.is(value, fixture.shadows[part]![section][word])) {
            words[word] = value;
          }
        }
      }
    }
    return [{ values: sample.values, table }];
  });
  return {
    artifact: {
      format: 'tau.parametric/0',
      producer: { kernel: 'replicad', kernelVersion: 'fork-ext' },
      ...artifact,
      table: tableOf(fixture.table.bytes),
    },
    builds,
  };
}

/**
 * Values by parameter name as `planPreview` takes them.
 * @param values - The moved parameters.
 * @returns The same values by JSON pointer.
 */
export const changedBy = (values: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`/${name}`, value]));

/**
 * An artifact whose outputs are wrong away from the base: each chosen output becomes a constant (its base word), or its
 * value plus `error` times what `slot` moved by.
 * @param artifact - The honest artifact.
 * @param choose - Which outputs.
 * @param wrong - Undefined to freeze them; otherwise the slot and the error for each unit it moves.
 * @returns The wrong artifact, which still passes its base check.
 */
export function corrupted(
  artifact: TracedArtifact,
  choose: (output: TracedArtifact['outputs'][number]) => boolean,
  wrong?: Readonly<{ slot: number; error: number }>,
): TracedArtifact {
  const builder = createScalarProgramBuilder();
  const { program, slots } = artifact;
  let cursor = 0;
  const map: number[] = [];
  for (const code of program.ops) {
    const op = scalarOps[code]!;
    const args = [...program.args.subarray(cursor, cursor + scalarOpArity[op])];
    cursor += args.length;
    if (op === 'const') {
      map.push(builder.constant(program.constants[args[0]!]!));
    } else if (op === 'slot') {
      map.push(builder.slot(args[0]!));
    } else {
      map.push(
        builder.emit(
          op as ScalarRegisterOp,
          args.map((register) => map[register]!),
        ),
      );
    }
  }
  const baseWord = (output: TracedArtifact['outputs'][number]): number =>
    output.instance === undefined
      ? artifact.table.floats(output.part, output.section)[output.word]!
      : artifact.table.floats(-1, 'instances')[output.instance * 16 + 4 + output.component]!;
  const outputs = artifact.outputs.map((output) => {
    if (!choose(output)) {
      return { ...output, reg: map[output.reg]! };
    }
    if (!wrong) {
      return { ...output, reg: builder.constant(baseWord(output)) };
    }
    const moved = builder.emit('sub', [builder.slot(wrong.slot), builder.constant(slots[wrong.slot]!.base)]);
    const error = builder.emit('mul', [moved, builder.constant(wrong.error)]);
    return { ...output, reg: builder.emit('add', [map[output.reg]!, error]) };
  });
  const rebuilt: ScalarProgram = builder.build();
  return {
    ...artifact,
    program: rebuilt,
    outputs,
    guards: artifact.guards.map((guard) => ({ ...guard, reg: map[guard.reg]! })),
    names: remapScalarNames(artifact.names ?? [], map),
  };
}

/**
 * The first face of a kind, as addresses into its part's sections.
 * @param table - The table.
 * @param kind - The face kind.
 * @returns The first word of its record, and of its first curve.
 */
export function faceOfKind(table: FaceTable, kind: number): Readonly<{ record: number; curve: number }> {
  const { faces, loops } = partWordsOf(table, 0);
  for (let at = 0; at < faces.length; at += 16) {
    if (faces[at] === kind) {
      return { record: faces[at + 1]!, curve: loops[faces[at + 2]! * 4]! * 8 };
    }
  }
  throw new Error(`No face of kind ${kind}`);
}
