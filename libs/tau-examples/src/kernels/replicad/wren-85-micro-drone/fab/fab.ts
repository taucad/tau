/* eslint-disable @typescript-eslint/naming-convention -- Circuit JSON and saved routes use snake_case keys. */
/**
 * Turns an exported Wren 85 board (circuit JSON) into saved routes or fab files.
 *
 * ```sh
 * node fab.ts routes <board.json> <routes.json>
 * node fab.ts fab <board.json> <output directory>
 * ```
 *
 * `routes` keeps every copper path of an autorouted board in the shape `board.tsx` replays.
 * `fab` writes what a fab with assembly takes: a Gerber and drill ZIP, a BOM keyed by LCSC part
 * number and a placement (CPL) file, with the column names JLCPCB's upload expects.
 * `fab/build.sh` runs it with Node's type stripping, beside the two libraries it imports.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Layer = 'top' | 'inner1' | 'inner2' | 'bottom';

type RoutePoint = {
  route_type: 'wire' | 'via';
  x: number;
  y: number;
  width?: number;
  layer?: Layer;
  from_layer?: Layer;
  to_layer?: Layer;
  via_diameter?: number;
  via_hole_diameter?: number;
};

type SourceComponent = {
  type: 'source_component';
  source_component_id: string;
  name: string;
  manufacturer_part_number?: string;
  supplier_part_numbers?: { jlcpcb?: string[] };
  display_capacitance?: string;
  display_resistance?: string;
  display_inductance?: string;
};

type PcbComponent = {
  type: 'pcb_component';
  source_component_id: string;
  center: { x: number; y: number };
  footprint_origin?: { x: number; y: number };
  layer: Layer;
  rotation?: number;
};

type CircuitElement =
  | SourceComponent
  | PcbComponent
  | {
      type: 'source_port';
      source_port_id: string;
      source_component_id: string;
      name: string;
    }
  | {
      type: 'pcb_port';
      source_port_id: string;
      x: number;
      y: number;
      layers: Layer[];
    }
  | { type: 'pcb_trace'; pcb_trace_id: string; route: RoutePoint[] }
  | { type: 'other' };

type Circuit = CircuitElement[];

type ElementOf<T extends CircuitElement['type']> = Extract<
  CircuitElement,
  { type: T }
>;

type Port = { name: string; x: number; y: number; layers: Layer[] };

type Part = { component: SourceComponent; pcb: PcbComponent; lcsc: string };

const round = (value: number): number => Math.round(value * 1e4) / 1e4;

function ofType<T extends CircuitElement['type']>(
  circuit: Circuit,
  type: T,
): Array<ElementOf<T>> {
  return circuit.filter(
    (element): element is ElementOf<T> => element.type === type,
  );
}

/** Every pad as `U1.PH0` with its position, for naming a path by the pad it starts on. */
function portNames(circuit: Circuit): Port[] {
  const components = new Map(
    ofType(circuit, 'source_component').map((c) => [
      c.source_component_id,
      c.name,
    ]),
  );
  const sourcePorts = new Map(
    ofType(circuit, 'source_port').map((p) => [p.source_port_id, p]),
  );
  return ofType(circuit, 'pcb_port').map((port) => {
    const source = sourcePorts.get(port.source_port_id);
    const component = source
      ? components.get(source.source_component_id)
      : undefined;
    return {
      name: `${component ?? '?'}.${source?.name ?? '?'}`,
      x: port.x,
      y: port.y,
      layers: port.layers,
    };
  });
}

function portAt(
  ports: Port[],
  point: RoutePoint | undefined,
): Port | undefined {
  if (!point) {
    return undefined;
  }
  return ports.find(
    (port) =>
      Math.hypot(port.x - point.x, port.y - point.y) < 0.01 &&
      (point.layer === undefined || port.layers.includes(point.layer)),
  );
}

function savedPoint(point: RoutePoint): RoutePoint {
  if (point.route_type === 'via') {
    return {
      route_type: 'via',
      x: round(point.x),
      y: round(point.y),
      from_layer: point.from_layer,
      to_layer: point.to_layer,
      via_diameter: point.via_diameter ?? 0.3,
      via_hole_diameter: point.via_hole_diameter ?? 0.2,
    };
  }
  return {
    route_type: 'wire',
    x: round(point.x),
    y: round(point.y),
    width: point.width,
    layer: point.layer,
  };
}

function saveRoutes(circuit: Circuit, output: string): void {
  const ports = portNames(circuit);
  const paths = ofType(circuit, 'pcb_trace').map((trace) => {
    const forward = portAt(ports, trace.route[0]);
    const route = forward ? trace.route : trace.route.toReversed();
    const start = forward ?? portAt(ports, route[0]);
    if (!start) {
      throw new Error(`${trace.pcb_trace_id} starts and ends away from a pad`);
    }
    return {
      connection: start.name,
      route: route.map((point) => savedPoint(point)),
    };
  });
  writeFileSync(output, `${JSON.stringify(paths, undefined, 2)}\n`);
  console.log(`Saved ${paths.length} paths to ${output}`);
}

const csvCell = (value: string): string =>
  /[\n",]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
const csv = (rows: Array<Array<string | number>>): string =>
  `${rows.map((row) => row.map((cell) => csvCell(String(cell))).join(',')).join('\n')}\n`;

/** What the BOM's Comment column calls a part: its value for passives, its MPN otherwise. */
function comment(component: SourceComponent): string {
  return (
    component.display_capacitance ??
    component.display_resistance ??
    component.display_inductance ??
    component.manufacturer_part_number ??
    component.name
  );
}

/** Parts the fab places: every component with an LCSC number. Pads and test points have none. */
function placedParts(circuit: Circuit): Part[] {
  const pcb = new Map(
    ofType(circuit, 'pcb_component').map((c) => [c.source_component_id, c]),
  );
  const parts: Part[] = [];
  for (const component of ofType(circuit, 'source_component')) {
    const lcsc = component.supplier_part_numbers?.jlcpcb?.[0];
    const placed = pcb.get(component.source_component_id);
    if (lcsc && placed) {
      parts.push({ component, pcb: placed, lcsc });
    }
  }
  return parts.toSorted((a, b) =>
    a.component.name.localeCompare(b.component.name, 'en', { numeric: true }),
  );
}

function writeBom(parts: Part[], output: string): void {
  const lines = new Map<string, { comment: string; designators: string[] }>();
  for (const { component, lcsc } of parts) {
    const line = lines.get(lcsc) ?? {
      comment: comment(component),
      designators: [],
    };
    line.designators.push(component.name);
    lines.set(lcsc, line);
  }
  const rows = [...lines].map(([lcsc, line]) => [
    line.comment,
    line.designators.join(','),
    '',
    lcsc,
  ]);
  writeFileSync(
    output,
    csv([['Comment', 'Designator', 'Footprint', 'LCSC Part #'], ...rows]),
  );
}

function writeCpl(parts: Part[], output: string): void {
  const rows = parts.map(({ component, pcb }) => {
    const at = pcb.footprint_origin ?? pcb.center;
    return [
      component.name,
      `${round(at.x)}mm`,
      `${round(at.y)}mm`,
      pcb.layer === 'bottom' ? 'Bottom' : 'Top',
      round((((pcb.rotation ?? 0) % 360) + 360) % 360),
    ];
  });
  writeFileSync(
    output,
    csv([['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation'], ...rows]),
  );
}

type GerberLibrary = {
  convertCircuitJsonToGerberFiles: (circuit: Circuit) => Record<string, string>;
};
type ZipArchive = {
  file: (name: string, content: string, options: { date: Date }) => void;
  generateAsync: (options: {
    type: 'nodebuffer';
    compression: 'DEFLATE';
  }) => Promise<Uint8Array<ArrayBuffer>>;
};
type ZipLibrary = { default: new () => ZipArchive };

/** Loads a library that `fab/build.sh` installs beside this file; the example itself has no dependencies. */
async function load<T>(name: string): Promise<T> {
  return (await import(name)) as T;
}

async function writeFab(circuit: Circuit, directory: string): Promise<void> {
  const { convertCircuitJsonToGerberFiles } = await load<GerberLibrary>(
    'circuit-json-to-gerber',
  );
  const { default: JSZip } = await load<ZipLibrary>('jszip');
  mkdirSync(directory, { recursive: true });
  const zip = new JSZip();
  for (const [name, content] of Object.entries(
    convertCircuitJsonToGerberFiles(circuit),
  )) {
    // Fixed entry dates: between runs of one board only the files' own creation stamps change.
    zip.file(name, content, { date: new Date('2026-01-01T00:00:00Z') });
  }
  const archive = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  });
  writeFileSync(join(directory, 'wren-85-fc-gerbers.zip'), archive);
  const parts = placedParts(circuit);
  writeBom(parts, join(directory, 'wren-85-fc-bom.csv'));
  writeCpl(parts, join(directory, 'wren-85-fc-cpl.csv'));
  console.log(
    `Wrote Gerbers, BOM and CPL for ${parts.length} placed parts to ${directory}`,
  );
}

const [command, input, output] = process.argv.slice(2);
if (!input || !output || (command !== 'routes' && command !== 'fab')) {
  throw new Error('Usage: node fab.ts routes|fab <board.json> <output>');
}
const circuit = JSON.parse(readFileSync(input, 'utf8')) as Circuit;
if (command === 'routes') {
  saveRoutes(circuit, output);
} else {
  await writeFab(circuit, output);
}
