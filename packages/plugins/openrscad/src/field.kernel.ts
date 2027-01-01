/**
 * Kernel for solids given by a formula: lattices, gyroids and anything else that is easier to say as "how far is this
 * point from the surface" than as a list of operations.
 *
 * The language is OpenSCAD's expressions, so parameters, `include` and `use` work as they do in a `.scad` file. A file
 * ends in `.field` and defines three things:
 *
 * ```openscad
 * bounds = [[0, 0, 0], [40, 40, 40]]; // where to look, and where the solid is cut off
 * step = 0.8;                         // how finely; below the thinnest wall, or it breaks up
 * function field(p) = norm(p) - 20;   // negative inside the solid
 * ```
 *
 * `material` names an engineering material, which gives the solid its look.
 *
 * @public
 * @module
 */

import type { parameters as extractParameters } from '@taulabs/openrscad-engine';
import { createMeshGlb, engineeringMaterial, transformGltfExportBytes } from '@taucad/geometry-core';
import { defineKernel, gltfExportConventionSchema } from '@taucad/runtime/kernel';
import type { KernelIssue } from '@taucad/runtime/kernel';
import { createExportFile } from '@taucad/runtime/types';

import { compileFormula, gatherDeclarations } from '#field/formula-program.js';
import { FormulaError, readFormulaSource } from '#field/formula-source.js';
import type { Statement } from '#field/formula-source.js';
import { meshField } from '#field/field-surface.js';
import type { FieldMesh } from '#field/field-surface.js';
import { librariesVersion } from '#openrscad-libraries.js';
import { collectSourceBundle, describeSource, engineLookupKey, flattenParameters } from '#openrscad-source.js';

type FieldHandle = Readonly<{ mesh: FieldMesh; material?: string }>;

/** Faces of the grid turn more from one to the next than the surface that they follow does. */
const creaseDegrees = 50;

class FieldBuildError extends Error {
  public readonly issues: readonly KernelIssue[];

  public constructor(issue: KernelIssue) {
    super(issue.message);
    this.issues = [issue];
  }
}

const glbOf = ({ mesh, material }: FieldHandle, includeEdges: boolean): Uint8Array<ArrayBuffer> => {
  const look = material === undefined ? undefined : engineeringMaterial(material)?.look;
  return createMeshGlb([{ mesh, ...(look ? { look } : {}) }], { name: 'Solid', creaseDegrees, includeEdges });
};

/** Formula kernel. @public */
export const fieldKernel = defineKernel({
  id: 'field',
  extensions: ['field'],
  name: 'FieldKernel',
  version: `1.0.0+${librariesVersion}`,
  views: {
    model: { title: 'Model', mimeType: 'model/gltf-binary', content: ['includeEdges'] },
  },
  exports: {
    glb: {
      title: 'glTF binary',
      mimeType: 'model/gltf-binary',
      extension: 'glb',
      optionsSchema: gltfExportConventionSchema,
      content: ['includeEdges'],
    },
  },

  async initialize(): Promise<{ extractParameters: typeof extractParameters }> {
    // Only the parameters are the engine's: the formula itself runs here, over many points at a time.
    const { parameters } = await import('@taulabs/openrscad-engine');
    return { extractParameters: parameters };
  },

  async resolve({ entryPath }, { filesystem, logger }) {
    const { resolved, unresolved } = await collectSourceBundle({ entryPath, filesystem, logger });
    return { resolved, unresolved };
  },

  async describe({ entryPath }, { filesystem }, context) {
    return describeSource({
      entryPath,
      source: await filesystem.readFile(entryPath, 'utf8'),
      extractParameters: context.extractParameters,
      identity: { id: 'urn:taucad:field:parameters', name: 'FieldParameters' },
    });
  },

  async evaluate({ entryPath, parameters }, { filesystem, logger, signal, tracer }) {
    const bundle = await collectSourceBundle({ entryPath, filesystem, logger });
    const issues: KernelIssue[] = [];
    const warn = (message: string): void => {
      issues.push({ message, code: 'RUNTIME', type: 'compilation', severity: 'warning' });
    };
    const read = new Map<string, readonly Statement[]>();
    const open = (path: string, from: string): { key: string; statements: readonly Statement[] } | undefined => {
      const key = engineLookupKey(from, path);
      const source = bundle.files[key];
      if (source === undefined) {
        warn(`Can't open “${path}”`);
        return undefined;
      }
      let statements = read.get(key);
      if (!statements) {
        try {
          statements = readFormulaSource(source);
        } catch (error) {
          throw error instanceof FormulaError
            ? new FormulaError(`“${key}”, line ${error.line ?? 1}: ${error.message}`)
            : error;
        }
        read.set(key, statements);
      }
      return { key, statements };
    };
    const span = tracer.startSpan('field.mesh', { phase: 'computingGeometry' });
    try {
      const program = compileFormula(
        gatherDeclarations(readFormulaSource(bundle.source), open),
        flattenParameters(parameters),
      );
      const { material } = program;
      if (material !== undefined && !engineeringMaterial(material)) {
        warn(`No material is called “${material}”`);
      }
      const mesh = meshField(program, signal);
      if (mesh.indices.length === 0) {
        warn('The solid is empty: “field” is not negative anywhere in the bounds');
      }
      const handle: FieldHandle = { mesh, ...(material === undefined ? {} : { material }) };
      return { handle, issues };
    } catch (error) {
      if (!(error instanceof FormulaError)) {
        throw error;
      }
      throw new FieldBuildError({
        message: error.message,
        code: 'RUNTIME',
        type: 'compilation',
        severity: 'error',
        ...(error.line === undefined
          ? {}
          : { location: { fileName: entryPath, startLineNumber: error.line, startColumn: 1 } }),
      });
    } finally {
      span.end();
    }
  },

  async render({ handle, content }) {
    return { content: glbOf(handle, content?.includeEdges === true) };
  },

  async export({ handle, options, content }) {
    if (handle.mesh.indices.length === 0) {
      throw new Error('The solid is empty, so there is nothing to export.');
    }
    const bytes = await transformGltfExportBytes(glbOf(handle, content?.includeEdges === true), {
      format: 'glb',
      coordinateSystem: options.coordinateSystem,
      unit: options.unit,
    });
    return { files: [createExportFile('glb', 'model.glb', bytes)] };
  },
});
