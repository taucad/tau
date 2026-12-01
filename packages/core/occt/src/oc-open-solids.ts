/* eslint-disable @typescript-eslint/naming-convention -- OCCT's embind bindings carry OCCT's names (`TopExp_Explorer`, `IsClosed`). */
/* oxlint-disable new-cap -- OpenCascade API uses PascalCase method names */
/**
 * Open-solid verdict for OCCT kernels.
 *
 * An operation can return a solid whose boundary has a gap: an over-size fillet or chamfer, or a boolean that
 * OCCT reports done, leaves a shell with free edges. Meshing still succeeds, so without this check the build
 * reads as ready while every downstream consumer (GeoSpec, booleans, STEP, slicers) sees an open body.
 *
 * The check walks each solid's shells and asks `BRep_Tool::IsClosed`, which is true for a shell only when every
 * edge is shared by two of its faces (seams and degenerate edges excepted); a shell with no edge at all, such as a
 * torus face on its natural bounds, is closed by its surfaces. It is purely topological and linear
 * in the edge count: well under a millisecond on a 400-hole plate, where the full `BRepCheck_Analyzer` takes a
 * few hundred milliseconds. Shells and faces outside a solid are sheet bodies the author returned on purpose and
 * are not judged.
 *
 * @public
 */
import type { KernelIssue } from '@taucad/runtime/types';
import { createOcScope } from '#oc-scope.js';

type OcShapeHandle = { delete(): void };

type OcExplorer<Shape> = {
  More(): boolean;
  Next(): void;
  Current(): Shape;
  delete(): void;
};

/**
 * The OCCT bindings the check reads. Both the replicad and the libcascade builds provide them.
 * @public
 */
export type OcOpenSolidBindings<Shape extends OcShapeHandle, Kind> = {
  readonly TopExp_Explorer: new (shape: Shape, toFind: Kind, toAvoid?: Kind) => OcExplorer<Shape>;
  readonly TopAbs_ShapeEnum: Readonly<Record<'TopAbs_SOLID' | 'TopAbs_SHELL' | 'TopAbs_EDGE' | 'TopAbs_SHAPE', Kind>>;
  readonly BRep_Tool: { IsClosed(shape: Shape): boolean };
};

/**
 * Whether a shell has any edge. `BRep_Tool::IsClosed` is false for a shell without one, but such a shell is bounded by
 * its surfaces alone: a full torus that a boolean leaves as one face on its natural bounds is a closed solid.
 */
const hasEdge = <Shape extends OcShapeHandle, Kind>(
  oc: OcOpenSolidBindings<Shape, Kind>,
  scope: ReturnType<typeof createOcScope>,
  shell: Shape,
): boolean =>
  scope.track(new oc.TopExp_Explorer(shell, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)).More();

/** Solids in a shape and how many of them have a shell with free edges. @public */
export type OpenSolidCount = Readonly<{ solids: number; open: number }>;

/**
 * Count the solids in `shape` and those whose boundary is open.
 * @param oc - OCCT instance
 * @param shape - Any shape; compounds are walked
 * @returns The solid count and the open-solid count
 * @public
 */
export function countOpenSolids<Shape extends OcShapeHandle, Kind>(
  oc: OcOpenSolidBindings<Shape, Kind>,
  shape: Shape,
): OpenSolidCount {
  const scope = createOcScope();
  const kind = oc.TopAbs_ShapeEnum;
  try {
    let solids = 0;
    let open = 0;
    const solidWalk = scope.track(new oc.TopExp_Explorer(shape, kind.TopAbs_SOLID, kind.TopAbs_SHAPE));
    while (solidWalk.More()) {
      solids += 1;
      const solid = scope.track(solidWalk.Current());
      const shellWalk = scope.track(new oc.TopExp_Explorer(solid, kind.TopAbs_SHELL, kind.TopAbs_SHAPE));
      while (shellWalk.More()) {
        const shell = scope.track(shellWalk.Current());
        if (!oc.BRep_Tool.IsClosed(shell) && hasEdge(oc, scope, shell)) {
          open += 1;
          break;
        }
        shellWalk.Next();
      }
      solidWalk.Next();
    }
    return { solids, open };
  } finally {
    scope.dispose();
  }
}

/** The OCCT kernels that report open solids. @public */
export type OcctKernelName = 'replicad' | 'opencascade';

/** One delivered part, by its display name and position in the model's output. @public */
export type OpenSolidPart<Shape> = Readonly<{ name: string; index: number; shape: Shape }>;

/**
 * One `GEOMETRY_INVALID` error per part that contains an open solid. The verdict is an error, not a warning: a
 * consumer that reads only the build status must not take an open body for a finished one. The mesh is still
 * delivered so the viewer shows the defect.
 * @param oc - OCCT instance
 * @param kernel - The kernel reporting, for the issue's producer
 * @param parts - The parts the build delivers
 * @returns The issues, empty when every solid is closed
 * @public
 */
export function openSolidIssues<Shape extends OcShapeHandle, Kind>(
  oc: OcOpenSolidBindings<Shape, Kind>,
  kernel: OcctKernelName,
  parts: ReadonlyArray<OpenSolidPart<Shape>>,
): KernelIssue[] {
  return parts.flatMap(({ name, index, shape }) => {
    const { solids, open } = countOpenSolids(oc, shape);
    if (open === 0) {
      return [];
    }
    const which = solids === 1 ? 'Its solid has' : `${open} of its ${solids} solids have`;
    return [
      {
        code: 'GEOMETRY_INVALID',
        severity: 'error',
        type: 'kernel',
        message: `Part '${name}' is not a closed solid. ${which} a gap in the boundary: faces that should meet do not. An operation produced an open body, most often a fillet or chamfer larger than the faces it joins allow, or a boolean that did not close; change that operation.`,
        details: {
          producer: { kernelId: kernel, validator: 'BRep_Tool.IsClosed' },
          geometry: { partName: name, partIndex: index, solids, openSolids: open },
        },
      } satisfies KernelIssue,
    ];
  });
}
