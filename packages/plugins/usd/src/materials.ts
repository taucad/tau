/**
 * The materials that every assembly has as `surfaces/materials.usda`, unless the project has a file of that name:
 *
 * ```usda
 * def Material "Oak" ( prepend references = @./surfaces/materials.usda@</Materials/Oak> ) {}
 * ```
 */

import { engineeringMaterial, engineeringMaterials } from '@taucad/geometry-core';
import type { MaterialLook } from '@taucad/geometry-core';

import { readUsda } from '#usda-reader.js';
import type { Layer } from '#usda-layer.js';

const libraryPath = /(?:^|\/)surfaces\/materials\.usda$/;
const pictures = {
  oak: async () => import('#surfaces/oak.js'),
  carbon: async () => import('#surfaces/carbon.js'),
  terrazzo: async () => import('#surfaces/terrazzo.js'),
} as const;

/** Names that assemblies use for a material with another name, or for one with a finish on it. */
const alsoCalled: ReadonlyArray<readonly [name: string, id: string, look?: MaterialLook]> = [
  ['Aluminium', 'aluminium-6061-t6'],
  ['BlackOxide', 'steel-s235', { color: [0.05, 0.05, 0.06], opacity: 1, metalness: 0.6, roughness: 0.5 }],
];

/** “Carbon fibre” as a prim may be called: `CarbonFibre`. */
const primName = (name: string): string =>
  name
    .split(/[^\dA-Za-z]+/)
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join('');

const pictureShaders = ({ name, tint }: NonNullable<MaterialLook['picture']>): string => `
        def Shader "Picture"
        {
            uniform token info:id = "UsdUVTexture"
            asset inputs:file = @./${name}.jpg@
            float4 inputs:scale = (${tint.join(', ')}, 1)
            float2 inputs:st.connect = <../Laid.outputs:result>
            float3 outputs:rgb
        }

        def Shader "Laid"
        {
            uniform token info:id = "UsdTransform2d"
            float inputs:rotation = 0
            float2 inputs:scale = (1, 1)
            float2 outputs:result
        }
`;

const materialText = (name: string, id: string, look: MaterialLook): string => `
    def Material "${name}"
    {
        custom string tau:material:id = "${id}"
        token outputs:surface.connect = <Surface.outputs:surface>

        def Shader "Surface"
        {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor${look.picture ? '.connect = <../Picture.outputs:rgb>' : ` = (${look.color.join(', ')})`}
            float inputs:opacity = ${look.opacity}
            float inputs:metallic = ${look.metalness}
            float inputs:roughness = ${look.roughness}
            token outputs:surface
        }
${look.picture ? pictureShaders(look.picture) : ''}    }
`;

/**
 * The materials as a layer.
 *
 * @returns USDA text.
 */
export const materialLibrary = (): string => {
  const rows = [
    ...engineeringMaterials.map(({ id, name, look }) => materialText(primName(name), id, look)),
    ...alsoCalled.map(([name, id, look]) => materialText(name, id, look ?? engineeringMaterial(id)!.look)),
  ];
  return `#usda 1.0\n(\n    defaultPrim = "Materials"\n)\n\ndef Scope "Materials"\n{${rows.join('')}}\n`;
};

/**
 * The layer that stands in for a file that is not there.
 *
 * @param path - Rooted path of the file.
 * @returns The layer, or `undefined` when nothing is built in under that name.
 */
export const builtinLayer = (path: string): Layer | undefined =>
  libraryPath.test(path) ? readUsda(materialLibrary(), path) : undefined;

/**
 * The picture that stands in for a file that is not there.
 *
 * @param path - Rooted path of the file.
 * @returns What loads the JPEG, or `undefined` when nothing is built in under that name.
 */
export const builtinPicture = (path: string): (() => Promise<Uint8Array<ArrayBuffer>>) | undefined => {
  const name = /(?:^|\/)surfaces\/(?<name>oak|carbon|terrazzo)\.jpg$/.exec(path)?.groups?.['name'];
  if (name === undefined) {
    return undefined;
  }
  return async () => {
    const { picture } = await pictures[name as keyof typeof pictures]();
    // oxlint-disable-next-line no-restricted-globals -- one native call, for a string that this package wrote itself
    return Uint8Array.from(atob(picture), (letter) => letter.codePointAt(0)!);
  };
};
