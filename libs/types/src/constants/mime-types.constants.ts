/**
 * Canonical MIME types for 3D file formats.
 * Single source of truth consumed by runtime plugins and apps.
 * Keyed by file extension so any package can look up MIME types without
 * depending on a specific format union type.
 *
 * @public
 */
export const mimeTypes = {
  // GlTF
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',

  // Raster images (runtime `image` transcoder output: thumbnails, agent vision)
  png: 'image/png',
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',

  // CAD interchange
  step: 'application/step',
  stp: 'application/step',
  iges: 'application/iges',
  igs: 'application/iges',
  brep: 'application/octet-stream',

  // Native CAD (read by `@taucad/cadmpeg`; none has a registered media type)
  sldprt: 'application/octet-stream',
  catpart: 'application/octet-stream',
  ipt: 'application/octet-stream',
  iam: 'application/octet-stream',
  f3d: 'application/octet-stream',
  f3z: 'application/octet-stream',
  fcstd: 'application/octet-stream',
  '3dm': 'application/octet-stream',
  sat: 'application/octet-stream',
  sab: 'application/octet-stream',
  smt: 'application/octet-stream',
  smb: 'application/octet-stream',
  pvz: 'application/octet-stream',

  // Sparse volumetric geometry
  vdb: 'application/vnd.openvdb',

  // Mesh
  stl: 'model/stl',
  obj: 'model/obj', // eslint-disable-line id-denylist -- OBJ file format identifier
  ply: 'application/x-ply',
  off: 'application/x-off',
  '3mf': 'model/3mf',

  // Animation / legacy
  fbx: 'application/octet-stream',
  dae: 'model/vnd.collada+xml',
  '3ds': 'application/x-3ds',
  x: 'application/x-directx',
  x3d: 'model/x3d+xml',
  x3db: 'model/x3d+fastinfoset',
  x3dv: 'model/x3d-vrml',

  // Manufacturing toolpaths (slicer output; the two-part extension is one Bambu print-ready container)
  gcode: 'text/x.gcode',
  'gcode.3mf': 'application/vnd.bambulab.gcode-3mf',

  // USD
  usda: 'model/vnd.usda',
  usdc: 'model/vnd.usd',
  usdz: 'model/vnd.usdz+zip',

  // Other
  ac: 'application/x-ac3d',
  amf: 'application/x-amf',
  ase: 'application/x-ase',
  bvh: 'application/x-bvh',
  cob: 'application/x-cob',
  drc: 'application/octet-stream',
  dxf: 'application/dxf',
  ifc: 'application/x-step',
  lwo: 'application/x-lightwave',
  md2: 'application/x-md2',
  md5mesh: 'application/x-md5mesh',
  'mesh.xml': 'application/x-ogre-mesh+xml',
  nff: 'application/x-nff',
  ogex: 'application/x-ogex',
  smd: 'application/x-smd',
  wrl: 'model/vrml',
  xgl: 'application/x-xgl',

  // Text / data (EDA kernel exports: bill of materials, readable netlist, circuit JSON, pick and place)
  csv: 'text/csv',
  txt: 'text/plain',
  json: 'application/json',

  // Archives (EDA kernel exports: Gerber and drill fabrication packages)
  zip: 'application/zip',
} as const satisfies Record<string, string>;

/**
 * All file extensions with a known MIME type, derived from {@link mimeTypes}.
 * Use this instead of hardcoding extension lists elsewhere.
 *
 * @public
 */
export const fileExtensions = Object.keys(mimeTypes) as Array<keyof typeof mimeTypes>;

/**
 * Set of all file extensions with a known MIME type.
 * Use for O(1) membership checks instead of hardcoding extension sets.
 *
 * @public
 */
export const fileExtensionSet: ReadonlySet<keyof typeof mimeTypes> = new Set(fileExtensions);

/**
 * Look up a MIME type by file extension.
 * Returns `'application/octet-stream'` for unknown extensions.
 *
 * @public
 */
export function lookupMimeType(extension: string): (typeof mimeTypes)[keyof typeof mimeTypes] {
  if (extension in mimeTypes) {
    return mimeTypes[extension as keyof typeof mimeTypes];
  }

  return 'application/octet-stream';
}
