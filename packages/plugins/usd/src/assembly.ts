import { createMeshGlb } from '@taucad/geometry-core';
import type { KernelFileSystem, KernelIssue, KernelModels } from '@taucad/runtime/types';

import type { AssemblyInput, AssemblyPicture, Placement } from '#assembly-glb.js';
import { allControls, applySettings, settingsOf } from '#controls.js';
import { workOutFormulas } from '#formulas.js';
import { poseJoints } from '#joints.js';
import { lookOf } from '#looks.js';
import type { Look } from '#looks.js';
import { readMesh, transformMesh } from '#meshes.js';
import { parameterPrefix } from '#part-layer.js';
import { partOverrides } from '#part-parameters.js';
import { ProjectFiles } from '#project-files.js';
import type { Stage } from '#stage.js';
import { isTendon, tendonMeshes } from '#tendons.js';
import { identityMatrix, invert, multiply } from '#transform.js';
import type { Matrix } from '#transform.js';
import { ancestorsOf } from '#usd-path.js';
import type { UsdValue } from '#usda-layer.js';

/** An assembly, ready to be put together: its meshes and where they stand. */
export type Assembly = Omit<AssemblyInput, 'includeEdges'>;

/** An assembly, and what is wrong with it. */
export type AssemblyBuild = Readonly<{ assembly: Assembly; issues: KernelIssue[] }>;

/** The shapes that USD has and that are not drawn here. */
const shapes = new Set([
  'Cube',
  'Sphere',
  'Cylinder',
  'Cone',
  'Capsule',
  'Plane',
  'Points',
  'BasisCurves',
  'NurbsCurves',
  'NurbsPatch',
  'PointInstancer',
  'TetMesh',
]);

/** From millimetres with Z up to metres with Y up, which is glTF's own frame. */
const toGltf: Matrix = [0.001, 0, 0, 0, 0, 0, -0.001, 0, 0, 0.001, 0, 0, 0, 0, 0, 1];
const fromGltf = invert(toGltf)!;

/** From the stage to millimetres with Z up. */
const stageToMillimetres = ({ metersPerUnit, upAxis }: Stage): Matrix => {
  const scale = metersPerUnit * 1000;
  return upAxis === 'Z'
    ? [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1]
    : [scale, 0, 0, 0, 0, 0, scale, 0, 0, -scale, 0, 0, 0, 0, 0, 1];
};

/** Whether a prim is shown: visible, and made for the picture and not as a help. */
const isShown = (stage: Stage, path: string): boolean => {
  const line = ancestorsOf(path);
  const purpose = line.map((at) => stage.value(at, 'purpose')).find((value) => typeof value === 'string');
  return (
    !line.some((at) => stage.value(at, 'visibility') === 'invisible') &&
    (purpose === undefined || purpose === 'default' || purpose === 'render')
  );
};

/**
 * Build an assembly: compose the stage, set what a person changed, work out what follows from it, pose the joints, and
 * have each part made by its own kernel. A part that fails says so and leaves the others on the screen.
 *
 * @param input - The assembly, its parameters, and what reads its files.
 * @returns The meshes and their places, and what is wrong.
 */
export async function buildAssembly(input: {
  entryPath: string;
  parameters: Readonly<Record<string, unknown>>;
  filesystem: KernelFileSystem;
  models: KernelModels;
}): Promise<AssemblyBuild> {
  const { entryPath, parameters, filesystem, models } = input;
  const files = await ProjectFiles.load(entryPath, { filesystem, models });
  const settings = settingsOf(await allControls(files), parameters);
  const stage = await files.compose((one) => {
    applySettings(one, settings);
  });

  const issues: KernelIssue[] = [];
  const say = (message: string, severity: KernelIssue['severity'] = 'warning'): void => {
    if (!issues.some((issue) => issue.message === message)) {
      issues.push({ message, severity, code: 'RUNTIME', type: 'kernel' });
    }
  };
  for (const problem of [...workOutFormulas(stage), ...poseJoints(stage)]) {
    say(problem);
  }

  const told = new Set<string>();
  const toMillimetres = stageToMillimetres(stage);
  const fromMillimetres = invert(toMillimetres)!;
  const meshes = new Map<string, Uint8Array<ArrayBuffer>>();
  const placements: Placement[] = [];
  const looks: Look[] = [];
  const place = (path: string, mesh: string, matrix: Matrix): void => {
    const look = lookOf(stage, files, path);
    if (look) {
      looks.push(look);
    }
    placements.push({ name: path.slice(path.lastIndexOf('/') + 1), path, mesh, matrix, ...(look ? { look } : {}) });
  };

  for (const path of stage.prims()) {
    if (path.split('/').some((name) => name.startsWith('GeneratedTendon_')) || !isShown(stage, path)) {
      continue;
    }
    if (isTendon(stage, path)) {
      const pieces = tendonMeshes(stage, path, toMillimetres);
      if ('problem' in pieces) {
        say(`${path}: ${pieces.problem}`);
      } else {
        // Smooth round the cord, whose sides meet at less than this.
        meshes.set(path, createMeshGlb(pieces, { name: 'Cord', creaseDegrees: 40, includeEdges: true }));
        place(path, path, identityMatrix);
      }
      continue;
    }
    // A part is made in millimetres with Z up, whatever the assembly measures in.
    const world = multiply(multiply(fromMillimetres, stage.worldTransform(path)), toMillimetres);
    const matrix = multiply(multiply(fromGltf, world), toGltf);
    const source = files.sourceOf(stage, path);
    if (source === undefined) {
      const type = stage.typeName(path);
      if (type === 'Mesh') {
        const mesh = readMesh(stage, path);
        if (mesh) {
          // Its points are in the assembly's own unit and frame.
          meshes.set(
            path,
            createMeshGlb([{ mesh: transformMesh(mesh, toMillimetres) }], { name: 'Mesh', includeEdges: true }),
          );
          place(path, path, matrix);
        } else {
          say(`${path}: its points and faces do not hold together`);
        }
      } else if (shapes.has(type)) {
        say(`${path}: only meshes and models are shown, and this is a ${type}`);
      }
      continue;
    }
    const kind = files.kindOf(source);
    const name = `“${source}”`;
    if (kind !== 'model') {
      say(
        kind === 'layer'
          ? `${path}: point at ${name} with a reference, not as a model`
          : `${path}: ${files.reasonFor(source)}`,
        'error',
      );
      continue;
    }
    const described = files.model(source);
    const set = new Map<string, UsdValue>();
    for (const attribute of stage.propertyNames(path)) {
      const value = attribute.startsWith(parameterPrefix) ? stage.value(path, attribute) : undefined;
      if (value !== undefined) {
        set.set(attribute.slice(parameterPrefix.length), value);
      }
    }
    const overrides = partOverrides(described?.parameters ?? new Map(), set);
    // One that could not be described says why below, and nothing is known of its values.
    for (const problem of described?.parameters ? overrides.problems : []) {
      say(`${path}: ${name} ${problem}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- model calls run one after another in the caller's operation
    const rendered = await models
      .render({
        entryPath: source,
        parameters: overrides.parameters,
        content: { includeEdges: true, includeTopology: false },
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error;
        }
        return { success: false, issues: [messageIssue(error)] } as const;
      });
    for (const issue of briefly(rendered.issues, name)) {
      // Said once for a model that stands in many places.
      if (!told.has(`${source}: ${issue.message}`)) {
        told.add(`${source}: ${issue.message}`);
        issues.push({ ...issue, message: `${path}: ${name}: ${issue.message}` });
      }
    }
    if (rendered.success) {
      const { hash, bytes } = rendered.data;
      meshes.set(hash, bytes);
      place(path, hash, matrix);
    }
  }

  const pictures = new Map<string, AssemblyPicture>();
  for (const { picture } of looks) {
    if (picture && !pictures.has(picture.path)) {
      // oxlint-disable-next-line no-await-in-loop -- there are only a few
      const bytes = await files.picture(picture.path);
      if (bytes) {
        pictures.set(picture.path, { bytes, mimeType: mimeTypeOf(bytes) });
      }
    }
  }
  for (const problem of stage.problems) {
    say(problem, 'error');
  }
  for (const { identifier, metadata, unsupported } of stage.layers) {
    for (const problem of unsupported) {
      say(problem);
    }
    for (const field of ['metersPerUnit', 'upAxis'] as const) {
      if (metadata.has(field) && metadata.get(field) !== stage[field]) {
        say(`“${identifier}” has another ${field} than the assembly; USD does not convert it`);
      }
    }
  }
  return { assembly: { meshes, placements, pictures }, issues };
}

/** Remarks of one part that an assembly repeats; more of them, as a board has, are read in the part's own file. */
const mostRemarks = 3;

/**
 * What a part's kernel said, short enough to stand beside what the other parts said.
 *
 * @param said - All of it.
 * @param name - What the part is called.
 * @returns Every error, and the warnings or only how many there are.
 */
const briefly = (said: readonly KernelIssue[], name: string): readonly KernelIssue[] => {
  const errors = said.filter(({ severity }) => severity === 'error');
  const remarks = said.filter(({ severity }) => severity !== 'error');
  return remarks.length <= mostRemarks
    ? said
    : [
        ...errors,
        {
          message: `${remarks.length} warnings, which you can read when you open ${name} itself`,
          severity: 'warning',
          code: 'RUNTIME',
          type: 'kernel',
        },
      ];
};

const messageIssue = (error: unknown): KernelIssue => ({
  message: error instanceof Error ? error.message : String(error),
  severity: 'error',
  code: 'RUNTIME',
  type: 'kernel',
});

const mimeTypeOf = (bytes: Uint8Array<ArrayBuffer>): string => {
  if (bytes[0] === 0x89) {
    return 'image/png';
  }
  return bytes[0] === 0x52 ? 'image/webp' : 'image/jpeg';
};
