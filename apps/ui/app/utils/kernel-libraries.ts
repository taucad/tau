import type { KernelProvider } from '@taucad/runtime';

/**
 * Project manifest dependencies, kept separate from executable kernel plugins so the
 * desktop renderer never bundles CAD execution just to create a package.json.
 * The parity test checks these exact package identities against each plugin.
 */
export const kernelLibraries: Partial<Record<KernelProvider, Readonly<Record<string, string>>>> = {
  replicad: {
    replicad: 'npm:@taulabs/replicad@1.2.1-taulabs.0',
    'replicad-opencascadejs': 'npm:@taulabs/replicad-opencascadejs@1.2.1-taulabs.0',
  },
  opencascadejs: { libcascade: '3.1.0' },
  jscad: { '@jscad/modeling': '2.13.0' },
  manifold: { 'manifold-3d': '3.4.1' },
  picovoxel: { picovoxel: '0.4.0' },
  smlib: { '@classcad/smlibwasm': '0.6.2' },
  tscircuit: {
    tscircuit: 'npm:@tscircuit/core@0.0.2509',
    '@tscircuit/core': '0.0.2509',
    '@tscircuit/props': '0.0.751',
    react: '19.3.1',
    'react-dom': '19.3.1',
    '@tscircuit/cableprinter': '0.0.6',
    '@tscircuit/capacity-autorouter': '0.0.1165',
    '@tscircuit/checks': '0.0.285',
    '@tscircuit/circuit-json-util': '0.0.135',
    '@tscircuit/create-fdm-enclosure': '0.0.7',
    '@tscircuit/footprinter': '0.0.451',
    '@tscircuit/infgrid-ijump-astar': '0.0.35',
    '@tscircuit/manifold-2d': '0.0.8',
    '@tscircuit/math-utils': '0.0.39',
    '@tscircuit/modelprinter': '0.0.37',
    '@tscircuit/schematic-match-adapt': '0.0.22',
    'circuit-json-to-bpc': '0.0.14',
    'bpc-graph': '0.0.67',
    '@tscircuit/matchpack': '0.0.100',
    'circuit-json': '0.0.567',
    'circuit-json-to-connectivity-map': '0.0.38',
    'circuit-json-to-spice': '0.0.52',
    'schematic-symbols': '0.0.252',
    spicets: '0.0.6',
    typescript: '5.9.3',
    '@tscircuit/soup-util': '0.0.41',
    '@tscircuit/copper-pour-solver': '0.0.74',
    '@tscircuit/image-utils': '0.0.10',
    '@tscircuit/infer-cable-insertion-point': '0.0.5',
    '@tscircuit/miniflex': '0.0.4',
    '@tscircuit/solver-utils': '0.0.21',
    'calculate-elbow': '0.0.13',
    'circuit-json-to-gltf': '0.0.169',
    earcut: '3.2.4',
    'graphics-debug': '0.0.100',
    minicssgrid: '0.0.9',
    spicey: '0.0.14',
    debug: '4.4.3',
    flatbush: '4.6.2',
  },
};
