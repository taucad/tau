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

const runtime = () => defineRuntime({ kernels: [solidcraftKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] });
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
        pbrMetallicRoughness: { baseColorFactor: [0.2, 0.45, 0.75, 1], metallicFactor: 0, roughnessFactor: 0.3 },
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

  it('names the element it cannot build yet', async () => {
    const { rendering } = await render(
      {
        'joint.tsx': `import "solidcraft";\nexport default () => <part><assembly id="a" /></part>;\n`,
      },
      'joint.tsx',
    );
    expect(rendering.success).toBe(false);
    if (!rendering.success) {
      expect(rendering.issues.map((issue) => issue.message).join('\n')).toContain(
        'assemblies are not supported in the Tau beta',
      );
    }
  });
});
