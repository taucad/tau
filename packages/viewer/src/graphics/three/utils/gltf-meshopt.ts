import type { GLTFLoader, GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

const meshoptExtensions = ['EXT_meshopt_compression', 'KHR_meshopt_compression'] as const;

/** The parts of a glTF JSON chunk that name its extensions. */
type GltfExtensionNames = { readonly extensionsUsed?: readonly string[] };

/**
 * Whether a glTF declares meshopt-compressed buffer views.
 *
 * @param json - The glTF's JSON chunk.
 * @returns Whether any buffer view may need the meshopt decoder.
 */
export function usesMeshoptCompression(json: GltfExtensionNames): boolean {
  return meshoptExtensions.some((name) => json.extensionsUsed?.includes(name));
}

/**
 * Let a loader read meshopt-compressed files. The decoder is imported by the first file that declares the compression,
 * so no other file waits for it and it stays out of the start-up bundle.
 *
 * @param loader - The loader to extend.
 * @returns The same loader.
 */
export function registerMeshoptDecoder(loader: GLTFLoader): GLTFLoader {
  return loader.register((parser: GLTFParser) => ({
    name: 'TAU_meshopt_decoder',
    // The loader waits for this before it reads the first buffer view.
    async beforeRoot(): Promise<void> {
      if (usesMeshoptCompression(parser.json as GltfExtensionNames)) {
        const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
        parser.options.meshoptDecoder = MeshoptDecoder;
      }
    },
  }));
}
