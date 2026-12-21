import {
  KHRMaterialsAnisotropy,
  KHRMaterialsClearcoat,
  KHRMaterialsDispersion,
  KHRMaterialsEmissiveStrength,
  KHRMaterialsIOR,
  KHRMaterialsIridescence,
  KHRMaterialsSheen,
  KHRMaterialsSpecular,
  KHRMaterialsTransmission,
  KHRMaterialsUnlit,
  KHRMaterialsVolume,
  KHRTextureTransform,
  EXTTextureWebP,
} from '@gltf-transform/extensions';
import type { Extension, PlatformIO } from '@gltf-transform/core';
import { ManifoldRoundTripExtension } from '#extensions/manifold-round-trip.js';
import { FbNgonEncodingExtension } from '#extensions/fb-ngon-encoding.js';
import { KittyCadBoundaryRepresentation } from '#extensions/kittycad-boundary-representation.js';
import { TauCadTopology } from '#extensions/tau-cad-topology.js';
import { TauElectrical } from '#extensions/tau-electrical.js';

/**
 * Extensions preserved by Tau glTF-Transform pipelines.
 *
 * @public
 */
export const tauCadGltfExtensions = [
  ManifoldRoundTripExtension,
  KHRMaterialsAnisotropy,
  KHRMaterialsClearcoat,
  KHRMaterialsDispersion,
  KHRMaterialsEmissiveStrength,
  KHRMaterialsIOR,
  KHRMaterialsIridescence,
  KHRMaterialsSheen,
  KHRMaterialsSpecular,
  KHRMaterialsTransmission,
  KHRMaterialsUnlit,
  KHRMaterialsVolume,
  KHRTextureTransform,
  EXTTextureWebP,
  KittyCadBoundaryRepresentation,
  TauCadTopology,
  TauElectrical,
  FbNgonEncodingExtension,
] as const satisfies ReadonlyArray<typeof Extension>;

/**
 * Register Tau-supported glTF extensions on a glTF-Transform IO instance.
 *
 * @public
 */
export function registerTauGltfExtensions<GltfIo extends Pick<PlatformIO, 'registerExtensions'>>(io: GltfIo): GltfIo {
  return io.registerExtensions([...tauCadGltfExtensions]) as unknown as GltfIo;
}
