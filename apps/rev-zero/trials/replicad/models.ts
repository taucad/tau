// Builds each example three times and reports its size, so two routes can be compared.
import * as replicad from 'replicad';
import * as birdhouse from '../../../../libs/tau-examples/src/kernels/replicad/birdhouse/main';
import * as bottle from '../../../../libs/tau-examples/src/kernels/replicad/bottle/main';
import * as gear from '../../../../libs/tau-examples/src/kernels/replicad/cycloidal-gear/main';
import * as gridfinity from '../../../../libs/tau-examples/src/kernels/replicad/gridfinity-box/main';
import * as screwdriver from '../../../../libs/tau-examples/src/kernels/replicad/hex-screwdriver/main';
import * as table from '../../../../libs/tau-examples/src/kernels/replicad/table/main';
import * as tray from '../../../../libs/tau-examples/src/kernels/replicad/tray/main';

const { __oc: native, __only: only, log, now, memory } = globalThis as any;

// In OpenCascade's JavaScript form an enum value is its own name.
const enums =
  /^(TopAbs_|GeomAbs_|BRepOffset_Mode|BRepBuilderAPI_(TransitionMode|WireError)|BRepFill_TypeOfContact|ChFi3d_|BOPAlgo_GlueEnum|IFSelect_|STEPControl_StepModelType|Extrema_ExtAlgo)/;
const names = new Proxy({}, { get: (_, name) => name });
replicad.setOC(
  new Proxy(native, {
    get(target, name) {
      if (name in target) return target[name];
      if (typeof name !== 'string') return undefined;
      if (enums.test(name)) return names;
      if (/^[A-Z]/.test(name)) log(`  not bound: ${name}`);
      return undefined;
    },
  }),
);

// Volumes of the same models built by Tau's WebAssembly kernel.
const expected: Record<string, number> = {
  tray: 2209.02,
  birdhouse: 100679.81,
  gridfinity: 26722.57,
  screwdriver: 27390.78,
  bottle: 6962.53,
  gear: 16404.82,
  table: 36636349.54,
};
const models: Record<string, any> = { tray, birdhouse, gridfinity, screwdriver, bottle, gear, table };

let wrong = 0;
for (const [name, model] of Object.entries(models)) {
  if (only && !only.split(',').includes(name)) continue;
  const builds: number[] = [];
  const meshes: number[] = [];
  let triangles = 0;
  let volume = 0;
  for (let i = 0; i < 3; i++) {
    let start = now();
    const shapes = [model.default(model.defaultParams)].flat().map((entry: any) => (entry.shape ?? entry).wrapped);
    builds.push(now() - start);
    start = now();
    triangles = 0;
    volume = 0;
    for (const shape of shapes) {
      triangles += native.Rev0.triangles(shape, 0.1, 0.5);
      volume += native.Rev0.volume(shape);
    }
    meshes.push(now() - start);
  }
  const same = Math.abs(volume - expected[name]) < 0.01;
  if (!same) wrong++;
  log(
    `${name.padEnd(12)} build ${Math.min(...builds).toFixed(1)} ms, mesh ${Math.min(...meshes).toFixed(1)} ms,`,
    `${triangles} triangles, volume ${volume.toFixed(2)} ${same ? 'as in Tau' : 'DIFFERS'}, ${memory().toFixed(0)} MB`,
  );
}
if (wrong) throw new Error(`${wrong} models differ from Tau`);
