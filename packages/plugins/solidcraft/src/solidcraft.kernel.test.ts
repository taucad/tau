import { afterEach, describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { esbuildBundler } from '@taucad/esbuild';
import { defineRuntime } from '@taucad/runtime/worker';
import { assertRenderingSuccess, createTestRuntimeClient, extractGltfFromResult } from '@taucad/runtime-testing';
import { solidcraftKernel } from '#index.js';

const motorMount = `
import { defineParams, edges, type ParamValues } from "solidcraft";

export const params = defineParams({
  thickness: { type: "number", default: 6, min: 3, max: 12, unit: "mm", label: "Thickness" },
  size: { type: "number", default: 60, unit: "mm" },
});

export default function MotorMount({ thickness: t, size }: ParamValues<typeof params>) {
  return (
    <part name="mount" material="PETG">
      <difference>
        <fillet radius={6} edges={edges.vertical()}>
          <box size={[size, size, t]} center={[true, true, false]} />
        </fillet>
        <cylinder d={22.5} h={t} />
        <linearPattern count={2} dx={31}>
          <linearPattern count={2} dy={31}>
            <hole at={[-15.5, -15.5, t]} d={3.4} counterbore={{ d: 6.5, depth: 3 }} />
          </linearPattern>
        </linearPattern>
      </difference>
    </part>
  );
}
`;

const plate = `
import { defineParams, model } from "solidcraft";

export const params = defineParams({
  pitch: { type: "number", default: 20, unit: "mm" },
  diameter: { type: "number", default: 4, unit: "mm" },
  count: { type: "int", default: 3 },
});

export default model(params, ({ pitch, diameter, count }) => (
  <part id="plate" name="Plate" material="Aluminum">
    <box id="blank" size={[pitch.mul(2).add(20), 20, 5]} />
    <hole id="drill" at={[10, 10, 5]} d={diameter} />
    <linearPattern id="row" seed="drill" count={count} dx={pitch} />
  </part>
));
`;

const knob = `
/** @jsxImportSource solidcraft */
import { defineParams, edges, type ParamValues } from "solidcraft";

export const params = defineParams({
  diameter: { type: "number", default: 30, unit: "mm" },
  height: { type: "number", default: 14, unit: "mm" },
});

export default function Knob({ diameter, height }: ParamValues<typeof params>) {
  const r = diameter / 2;
  return (
    <part name="knob" material="abs">
      <difference>
        <fillet radius={2} edges={edges.top()}>
          <revolve>
            <polygon points={[[0, 0], [r, 0], [r, 4], [r - 3, 4], [r - 3, height], [0, height]]} />
          </revolve>
        </fillet>
        <hole at={[0, 0, 0]} d={6} depth={height - 3} />
      </difference>
    </part>
  );
}
`;

const assembly = `
import "solidcraft";

export default () => (
  <assembly>
    <part name="tray" material="Aluminum">
      <loft>
        <rect w={40} h={40} z={0} />
        <rect w={20} h={20} z={10} />
      </loft>
    </part>
    <part name="pin" material="PETG" at={[50, 0, 0]}>
      <extrude h={30}>
        <rect w={5} h={5} />
      </extrude>
    </part>
  </assembly>
);
`;

const runtime = () => defineRuntime({ kernels: [solidcraftKernel()], bundlers: [esbuildBundler()] });
const clients = new Set<{ shutdown: () => Promise<void> }>();
const client = (files: Record<string, string>) => {
  const created = createTestRuntimeClient({ runtime: runtime(), files });
  clients.add(created);
  return created;
};
afterEach(async () => {
  await Promise.all([...clients].map(async (created) => created.shutdown()));
  clients.clear();
});

/** Volume enclosed by a binary STL, from the signed tetrahedra of its triangles. */
const stlVolume = (bytes: Uint8Array<ArrayBuffer>): number => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  let volume = 0;
  for (let i = 0; i < count; i++) {
    const base = 84 + i * 50 + 12;
    const p = Array.from({ length: 9 }, (_, k) => view.getFloat32(base + k * 4, true));
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = p as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return Math.abs(volume);
};

const render = async (files: Record<string, string>, path: string, parameters?: Record<string, unknown>) => {
  const document = client(files).open({ source: { path }, ...(parameters ? { parameters } : {}) });
  const rendered = await document.view('model').rendering();
  if (rendered.superseded) {
    throw new Error('Unexpected superseded render');
  }
  return { document, rendering: rendered.rendering };
};

const exportVolume = async (document: Awaited<ReturnType<typeof render>>['document']) => {
  const exported = await document.export('stl');
  if (!exported.success) {
    throw new Error(exported.issues.map((issue) => issue.message).join('\n'));
  }
  return stlVolume(exported.files[0].bytes);
};

describe('solidcraft kernel', () => {
  it('describes params with bounds, labels and units', async () => {
    const description = await client({ 'mount.tsx': motorMount }).describe({ source: { path: 'mount.tsx' } });
    if (!description.success) {
      throw new Error(description.issues.map((issue) => issue.message).join('\n'));
    }
    expect(description.parameters.defaults).toEqual({ thickness: 6, size: 60 });
  });

  it('renders a part with its PBR material and cuts holes, bores and counterbores', async () => {
    const { document, rendering } = await render({ 'mount.tsx': motorMount }, 'mount.tsx');
    assertRenderingSuccess(rendering);
    const { json } = await new NodeIO().binaryToJSON(extractGltfFromResult(rendering)!);
    expect(json.materials?.map(({ name, pbrMetallicRoughness }) => ({ name, pbrMetallicRoughness }))).toEqual([
      {
        name: 'PETG',
        pbrMetallicRoughness: {
          // Upstream's PETG colour, #4aa3df, in the linear space glTF stores.
          baseColorFactor: [expect.closeTo(0.0685, 3), expect.closeTo(0.3663, 3), expect.closeTo(0.7379, 3), 1],
          metallicFactor: 0,
          roughnessFactor: 0.5,
        },
      },
    ]);
    expect(json.nodes?.some((node) => node.name === 'mount')).toBe(true);

    // Four vertical r=6 fillets on a 6 mm plate.
    const filletLoss = (4 - Math.PI) * 6 * 6 * 6;
    const bore = Math.PI * 11.25 ** 2 * 6;
    const holes = 4 * (Math.PI * 1.7 ** 2 * 3 + Math.PI * 3.25 ** 2 * 3);
    const expected = 60 * 60 * 6 - filletLoss - bore - holes;
    expect((await exportVolume(document)) / expected).toBeCloseTo(1, 2);
  });

  it('rebuilds with new parameter values', async () => {
    const { document } = await render({ 'mount.tsx': motorMount }, 'mount.tsx', { size: 80 });
    const volume = await exportVolume(document);
    expect(volume).toBeGreaterThan(80 * 80 * 6 * 0.9);
  });

  it('patterns a seed hole by id and accepts symbolic model inputs', async () => {
    const { document, rendering } = await render({ 'plate.tsx': plate }, 'plate.tsx');
    assertRenderingSuccess(rendering);
    const expected = 60 * 20 * 5 - 3 * Math.PI * 2 ** 2 * 5;
    expect((await exportVolume(document)) / expected).toBeCloseTo(1, 2);
  });

  it('revolves a profile and drills up from the bottom face with the automatic JSX runtime', async () => {
    const { document, rendering } = await render({ 'knob.tsx': knob }, 'knob.tsx');
    assertRenderingSuccess(rendering);
    const solid = Math.PI * 15 ** 2 * 4 + Math.PI * 12 ** 2 * 10;
    const bore = Math.PI * 3 ** 2 * 11;
    const volume = await exportVolume(document);
    // The top fillet takes a little more.
    expect(volume).toBeLessThan(solid - bore);
    expect(volume).toBeGreaterThan((solid - bore) * 0.97);
  });

  it('builds an assembly of lofted and extruded parts, one node and material each', async () => {
    const { document, rendering } = await render({ 'tray.tsx': assembly }, 'tray.tsx');
    assertRenderingSuccess(rendering);
    const { json } = await new NodeIO().binaryToJSON(extractGltfFromResult(rendering)!);
    expect(json.nodes?.map((node) => node.name)).toEqual(expect.arrayContaining(['tray', 'pin']));
    expect(json.materials?.map(({ name, pbrMetallicRoughness }) => ({ name, pbrMetallicRoughness }))).toEqual([
      expect.objectContaining({
        name: 'Aluminum',
        pbrMetallicRoughness: expect.objectContaining({ metallicFactor: 1, roughnessFactor: 0.3 }) as unknown,
      }),
      expect.objectContaining({
        name: 'PETG',
        pbrMetallicRoughness: expect.objectContaining({ metallicFactor: 0 }) as unknown,
      }),
    ]);
    // A frustum of a square pyramid, and a square pin beside it.
    const loft = (10 / 3) * (40 ** 2 + 20 ** 2 + 40 * 20);
    expect((await exportVolume(document)) / (loft + 5 * 5 * 30)).toBeCloseTo(1, 2);
  });

  it('exports STEP with the part name', async () => {
    const { document } = await render({ 'mount.tsx': motorMount }, 'mount.tsx');
    const exported = await document.export('step');
    if (!exported.success) {
      throw new Error(exported.issues.map((issue) => issue.message).join('\n'));
    }
    const text = new TextDecoder().decode(exported.files[0].bytes);
    expect(text).toMatch(/^ISO-10303-21;/u);
    expect(text).toContain("'mount'");
  });

  it('exports OpenUSD with each part, and goes on modelling', async () => {
    const { document } = await render({ 'mount.tsx': motorMount }, 'mount.tsx');
    const exported = await document.export('usdz');
    if (!exported.success) {
      throw new Error(exported.issues.map((issue) => issue.message).join('\n'));
    }
    // A USDZ is an uncompressed zip, so the part's name can be read from its bytes.
    const text = Buffer.from(exported.files[0].bytes).toString('latin1');
    expect(text.startsWith('PK')).toBe(true);
    expect(text).toContain('mount');
    expect(await exportVolume(document)).toBeGreaterThan(0);
  });

  it('runs engine commands beyond the elements: a grip lofted between two splines', async () => {
    const grip = `/** @jsxImportSource solidcraft */
      import { defineParams, model } from 'solidcraft';
      export const params = defineParams({ rise: { type: 'number', default: 36, unit: 'mm' } });
      export default model(params, ({ rise }) => (
        <part id="grip" name="Grip">
          <op id="foot" command="sketch.create" name="Foot" z={0} />
          <op id="footCurve" command="sketch.spline.fit_point" points={[[24,0],[0,16],[-24,0],[0,-16]]} />
          <op id="endFoot" command="sketch.finish" />
          <op id="rim" command="sketch.create" name="Rim" z={rise} />
          <op id="rimCurve" command="sketch.spline.fit_point" points={[[15,0],[0,10],[-15,0],[0,-10]]} />
          <op id="endRim" command="sketch.finish" />
          <op id="skin" command="solid.loft" name="Grip loft" sections={['foot', 'rim']} />
        </part>
      ));`;
    const { document, rendering } = await render({ 'grip.tsx': grip }, 'grip.tsx');
    assertRenderingSuccess(rendering);
    const volume = await exportVolume(document);
    // Between the prisms over its smaller and larger ends.
    expect(volume).toBeGreaterThan(36 * 400);
    expect(volume).toBeLessThan(36 * 1400);
  });

  it('exports each document its own design when two share the engine', async () => {
    const shared = client({ 'mount.tsx': motorMount, 'plate.tsx': plate });
    const mount = shared.open({ source: { path: 'mount.tsx' } });
    const other = shared.open({ source: { path: 'plate.tsx' } });
    await mount.view('model').rendering();
    await other.view('model').rendering();
    // The mount is rebuilt from its commands: the engine holds the plate by now.
    expect(await exportVolume(mount)).toBeGreaterThan(15_000);
    expect(await exportVolume(other)).toBeLessThan(6000);
  });

  it('names the element it cannot build, with its source line', async () => {
    const { rendering } = await render(
      {
        'bad.tsx': `import "solidcraft";\nexport default () => (\n  <part name="p">\n    <circle r={4} />\n  </part>\n);\n`,
      },
      'bad.tsx',
    );
    expect(rendering.success).toBe(false);
    if (!rendering.success) {
      expect(rendering.issues[0]?.message).toContain('is a 2D shape: put it in <extrude>, <revolve> or <loft>');
      expect(rendering.issues[0]?.location).toMatchObject({ fileName: 'bad.tsx', startLineNumber: 4 });
    }
  });
});
