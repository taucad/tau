import type { FileExtension } from '#types/mime-types.types.js';

type FormatConfiguration = {
  name: string;
  description: string;
};

/**
 * Map of file extensions to format configurations.
 *
 * @public
 */
export const formatConfigurations = {
  '3ds': {
    name: '3D Studio (3DS)',
    description:
      'Developed by Autodesk for use in 3D Studio, serving as a legacy format for storing mesh data and widely supported across various 3D modeling applications.',
  },
  '3mf': {
    name: '3D Manufacturing Format (3MF)',
    description:
      'Developed by the 3MF Consortium for use in 3D printing, providing a standardized format that includes support for materials, colors, and other properties.',
  },
  ac: {
    name: 'AC3D (AC)',
    description:
      'Developed by Inivis for use in AC3D, a simple 3D modeling format widely adopted in flight simulation communities.',
  },
  ase: {
    name: 'Autodesk ASCII (ASE)',
    description:
      'Developed by Autodesk for use in 3ds Max, representing ASCII scene export files for exchanging 3D models.',
  },
  amf: {
    name: 'Additive Manufacturing (AMF)',
    description:
      'Developed by ASTM International for use in additive manufacturing, offering a standard for describing objects for 3D printing with support for color and materials.',
  },
  brep: {
    name: 'BREP',
    description:
      'Developed by Open CASCADE for use in boundary representation modeling, representing 3D solid models through their surface boundaries.',
  },
  bvh: {
    name: 'Biovision Hierarchy (BVH)',
    description:
      'Developed by Biovision for use in motion capture data, storing hierarchical animation data for character animation.',
  },
  cob: {
    name: 'Caligari Object (COB)',
    description: 'Developed by Caligari Corporation for use in truSpace, a 3D modeling and animation format.',
  },
  csv: {
    name: 'Comma-Separated Values (CSV)',
    description:
      'Plain-text tabular format with one record per line; produced by EDA kernels for bill-of-materials and pick-and-place exports.',
  },
  dae: {
    name: 'COLLADA (DAE)',
    description:
      'Developed by the Khronos Group for use in exchanging digital assets among various graphics software, widely adopted in game development.',
  },
  drc: {
    name: 'Draco (DRC)',
    description:
      'Developed by Google for use in compressing and transmitting 3D graphics, optimized for web delivery with efficient geometry compression.',
  },
  dxf: {
    name: 'Drawing Exchange Format (DXF)',
    description:
      'Developed by Autodesk for use in AutoCAD, enabling data interoperability between AutoCAD and other CAD programs.',
  },
  fbx: {
    name: 'Filmbox (FBX)',
    description:
      'Developed by Autodesk for use in exchanging 3D assets between various software applications, particularly in game development and animation.',
  },
  glb: {
    name: 'GL Transmission Format Binary (GLB)',
    description:
      'Developed by the Khronos Group for use as the binary form of glTF, optimized for efficient transmission and loading of 3D models in web applications.',
  },
  gltf: {
    name: 'GL Transmission Format (GLTF)',
    description:
      'Developed by the Khronos Group for use in transmitting 3D models and scenes efficiently, particularly in web applications and real-time rendering.',
  },
  avif: {
    name: 'AV1 Image File Format (AVIF)',
    description: 'Modern image format based on AV1 compression with support for transparency and high dynamic range.',
  },
  bmp: {
    name: 'Bitmap Image (BMP)',
    description: 'Raster image format commonly used for uncompressed or losslessly compressed bitmap data.',
  },
  gif: {
    name: 'Graphics Interchange Format (GIF)',
    description: 'Palette-based raster image format with transparency and animation support.',
  },
  ico: {
    name: 'Icon Image (ICO)',
    description: 'Container format for one or more icon images at different sizes and color depths.',
  },
  png: {
    name: 'Portable Network Graphics (PNG)',
    description:
      'Lossless raster image format with transparency; produced by the runtime image transcoder for project thumbnails and headless render captures.',
  },
  webp: {
    name: 'WebP Image (WEBP)',
    description:
      'Modern raster image format with lossless alpha; the default thumbnail encoding written by the runtime image transcoder in every environment.',
  },
  jpeg: {
    name: 'JPEG Image (JPEG)',
    description:
      'Lossy raster image format without transparency; produced by the runtime image transcoder for opaque render captures.',
  },
  jpg: {
    name: 'JPEG Image (JPG)',
    description: 'Conventional file-extension alias for JPEG raster images produced by the runtime image transcoder.',
  },
  json: {
    name: 'JavaScript Object Notation (JSON)',
    description:
      'Structured text interchange format; produced by EDA kernels for the settled circuit JSON that backs every other export.',
  },
  ifc: {
    name: 'Industry Foundation Classes (IFC)',
    description:
      'Developed by buildingSMART International for use in the architecture, engineering, and construction industries, facilitating interoperability in BIM projects.',
  },
  iges: {
    name: 'Initial Graphics Exchange Specification (IGES)',
    description:
      'Developed by the U.S. National Bureau of Standards for use in exchanging 3D models between different CAD systems, particularly in aerospace and automotive.',
  },
  igs: {
    name: 'Initial Graphics Exchange Specification (IGS)',
    description:
      'Developed by the U.S. National Bureau of Standards for use in exchanging 3D wireframe models, serving as a neutral data format for CAD systems.',
  },
  lwo: {
    name: 'LightWave Object (LWO)',
    description:
      'Developed by NewTek for use in LightWave 3D, storing object data for 3D modeling and animation in film and television production.',
  },
  gcode: {
    name: 'G-code (GCODE)',
    description:
      'Numerical-control toolpath text consumed by FFF printers and CNC machines, listing motion, temperature and extrusion commands layer by layer.',
  },
  'gcode.3mf': {
    name: 'Bambu print container (GCODE.3MF)',
    description:
      'Bambu Lab print-ready 3MF package carrying sliced plate G-code beside its metadata, produced by a slicer for direct upload to the printer.',
  },
  md2: {
    name: 'Quake 2 Model (MD2)',
    description:
      'Developed by id Software for use in Quake II, representing 3D character models and animations in the game engine.',
  },
  md5mesh: {
    name: 'Doom 3 Model (MD5MESH)',
    description:
      'Developed by id Software for use in Doom 3 and the id Tech 4 engine, storing skeletal mesh data for character models.',
  },
  'mesh.xml': {
    name: 'Mesh XML',
    description:
      'Developed for use in Ogre3D engine, representing mesh data in XML format for game development and real-time rendering.',
  },
  nff: {
    name: 'Neutral File Format (NFF)',
    description:
      'Developed for use in ray tracing and rendering applications, representing simple geometric primitives for academic and research purposes.',
  },
  // eslint-disable-next-line id-denylist -- OBJ file format identifier
  obj: {
    name: 'Wavefront Object (OBJ)',
    description:
      'Developed by Wavefront Technologies for use in representing 3D geometry, widely adopted for its simplicity and compatibility across various 3D applications.',
  },
  off: {
    name: 'Object File Format (OFF)',
    description:
      'Developed by the Geometry Center for use in representing polygonal meshes, commonly used in computational geometry applications.',
  },
  ogex: {
    name: 'Open Game Engine Exchange (OGEX)',
    description:
      'Developed by Eric Lengyel for use in game engines, providing an open format for exchanging complex scene data and animations.',
  },
  ply: {
    name: 'Polygon File Format (PLY)',
    description:
      'Developed by Stanford University for use in storing 3D data from 3D scanners, supporting color and other per-vertex properties.',
  },
  smd: {
    name: 'Source Engine Model (SMD)',
    description:
      'Developed by Valve Corporation for use in the Source engine, representing 3D models and animations for games like Half-Life and Team Fortress.',
  },
  step: {
    name: 'STEP',
    description:
      'Developed by ISO for use in exchanging product data between different CAD systems, providing a comprehensive standard for product lifecycle data.',
  },
  stl: {
    name: 'Stereolithography (STL)',
    description:
      'Developed by 3D Systems for use in stereolithography, serving as the de facto standard format for 3D printing and rapid prototyping.',
  },
  svg: {
    name: 'Scalable Vector Graphics (SVG)',
    description:
      'W3C vector graphics format for two-dimensional drawings, diagrams, and illustrations with resolution-independent geometry.',
  },
  stp: {
    name: 'STEP (STP)',
    description:
      'Developed by ISO for use in representing product manufacturing information, facilitating interoperability between different CAD systems.',
  },
  zip: {
    name: 'ZIP Archive (ZIP)',
    description:
      'Compressed archive of several files; produced by EDA kernels for Gerber and Excellon drill fabrication packages.',
  },
  txt: {
    name: 'Plain Text (TXT)',
    description: 'Unstructured plain-text format; produced by EDA kernels for human-readable netlist exports.',
  },
  vdb: {
    name: 'OpenVDB (VDB)',
    description: 'Sparse volumetric geometry, scalar fields and vector fields written by the model.',
  },
  usda: {
    name: 'Universal Scene Description ASCII (USDA)',
    description:
      'Developed by Pixar for use in collaborative 3D content creation, representing scene data in human-readable ASCII format for visual effects and animation.',
  },
  usdc: {
    name: 'Universal Scene Description Crate (USDC)',
    description:
      'Developed by Pixar for use in collaborative 3D content creation, representing scene data in binary format for efficient storage and performance.',
  },
  usdz: {
    name: 'Universal Scene Description ZIP (USDZ)',
    description:
      'Developed by Apple and Pixar for use in augmented reality applications, providing a packaged USD format optimized for mobile devices.',
  },
  wrl: {
    name: 'Virtual Reality Modeling Language (WRL)',
    description:
      'Developed by the Web3D Consortium for use in representing 3D interactive vector graphics, primarily for web-based virtual reality applications.',
  },
  x: {
    name: 'DirectX (X)',
    description:
      'Developed by Microsoft for use in DirectX, storing 3D models and animations for real-time applications and games.',
  },
  x3d: {
    name: 'Extensible 3D (X3D)',
    description:
      'Developed by the Web3D Consortium for use in representing 3D graphics on the web, serving as the successor to VRML with XML encoding.',
  },
  x3db: {
    name: 'Extensible 3D Binary (X3DB)',
    description:
      'Developed by the Web3D Consortium for use in X3D applications, representing binary-encoded X3D files for efficient web delivery.',
  },
  x3dv: {
    name: 'Extensible 3D VRML (X3DV)',
    description:
      'Developed by the Web3D Consortium for use in X3D applications, representing VRML-encoded X3D files for backward compatibility.',
  },
  xgl: {
    name: 'XGL',
    description:
      'Developed by RealityWave for use in web-based 3D visualization, providing an XML-based format for interactive 3D graphics.',
  },
  sldprt: {
    name: 'SolidWorks Part (SLDPRT)',
    description:
      'Native part file of Dassault Systèmes SolidWorks, holding the feature history and the exact boundary-representation solid.',
  },
  catpart: {
    name: 'CATIA V5 Part (CATPART)',
    description:
      'Native part file of Dassault Systèmes CATIA V5, holding the feature specification tree and exact geometry.',
  },
  ipt: {
    name: 'Autodesk Inventor Part (IPT)',
    description: 'Native part file of Autodesk Inventor, holding the feature history and the exact solid.',
  },
  iam: {
    name: 'Autodesk Inventor Assembly (IAM)',
    description: 'Native assembly file of Autodesk Inventor, referencing part files and their placements.',
  },
  f3d: {
    name: 'Autodesk Fusion Archive (F3D)',
    description: 'Native design archive of Autodesk Fusion, holding the timeline and exact geometry of a design.',
  },
  f3z: {
    name: 'Autodesk Fusion Bundle (F3Z)',
    description: 'Autodesk Fusion bundle of a design together with the designs it references.',
  },
  fcstd: {
    name: 'FreeCAD Document (FCSTD)',
    description:
      'Native document of the open-source FreeCAD modeler: a zip of the document graph and its OpenCASCADE shapes.',
  },
  '3dm': {
    name: 'Rhino 3D Model (3DM)',
    description:
      'Native model file of Robert McNeel & Associates Rhino, holding NURBS curves, surfaces and polysurfaces.',
  },
  sat: {
    name: 'ACIS Text (SAT)',
    description: 'Text form of the Spatial ACIS boundary-representation kernel format.',
  },
  sab: {
    name: 'ACIS Binary (SAB)',
    description: 'Binary form of the Spatial ACIS boundary-representation kernel format.',
  },
  smt: {
    name: 'ShapeManager Text (SMT)',
    description: 'Text form of Autodesk ShapeManager, the ACIS-derived kernel format used by Autodesk products.',
  },
  smb: {
    name: 'ShapeManager Binary (SMB)',
    description: 'Binary form of Autodesk ShapeManager, the ACIS-derived kernel format used by Autodesk products.',
  },
  pvz: {
    name: 'Creo View (PVZ)',
    description: 'PTC Creo View package of product structure and lightweight geometry.',
  },
} as const satisfies Record<FileExtension, FormatConfiguration>;
