import { expectTypeOf, it } from 'vitest';
import { asKnownArtifact, isGpuPresentedArtifact } from '#types/runtime-artifact.js';
import type { BrepTableArtifact, FieldArtifact, GpuPresentedArtifact, KnownArtifact } from '#types/runtime-artifact.js';
import type { Artifact } from '#types/runtime-kernel-v2.types.js';

declare const artifact: Artifact;

it('admits the brep-table kind with binary content beside the field kind', () => {
  expectTypeOf<Extract<KnownArtifact, { mimeType: 'model/vnd.tau.brep-table' }>>().toEqualTypeOf<BrepTableArtifact>();
  expectTypeOf<BrepTableArtifact['content']>().toEqualTypeOf<Uint8Array<ArrayBuffer>>();
  expectTypeOf<GpuPresentedArtifact>().toEqualTypeOf<FieldArtifact | BrepTableArtifact>();
});

it('narrows a known artifact to the GPU-presented kinds, and its mesh and drawing kinds otherwise', () => {
  const known = asKnownArtifact(artifact);
  if (known === undefined) {
    return;
  }
  if (isGpuPresentedArtifact(known)) {
    expectTypeOf(known.mimeType).toEqualTypeOf<'model/vnd.tau.field+json' | 'model/vnd.tau.brep-table'>();
  } else {
    expectTypeOf(known.mimeType).toEqualTypeOf<'image/svg+xml' | 'model/gltf-binary'>();
    if (known.mimeType !== 'image/svg+xml') {
      // A mesh branch reached by elimination holds GLB bytes only, never a table's.
      expectTypeOf(known.mimeType).toEqualTypeOf<'model/gltf-binary'>();
    }
  }
});

it('reads a view offer by its media type alone', () => {
  const offer = { id: 'brep', mimeType: 'model/vnd.tau.brep-table' as string };
  if (isGpuPresentedArtifact(offer)) {
    expectTypeOf(offer.mimeType).toEqualTypeOf<'model/vnd.tau.field+json' | 'model/vnd.tau.brep-table'>();
    expectTypeOf(offer.id).toEqualTypeOf<string>();
  }
});
