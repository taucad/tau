// Turns an exported Wren 85 board (circuit JSON) into saved routes or fab files.
//
// Usage (fab/build.sh runs both, with the two libraries this needs installed beside it):
//   node fab.mjs routes <board.json> <routes.json>
//   node fab.mjs fab <board.json> <output directory>
//
// `routes` keeps every copper path of an autorouted board in the shape board.tsx replays.
// `fab` writes what a fab with assembly takes: a Gerber and drill ZIP, a BOM keyed by LCSC part
// number and a placement (CPL) file, in the column names JLCPCB's upload expects.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const round = (value) => Math.round(value * 1e4) / 1e4;

/** Index circuit JSON elements by type. */
function byType(circuit) {
  const index = new Map();
  for (const element of circuit) {
    const list = index.get(element.type) ?? [];
    list.push(element);
    index.set(element.type, list);
  }
  return (type) => index.get(type) ?? [];
}

/** Every pad as `{ name: 'U1.PH0', x, y, layers }`, for naming a path by the pad it starts on. */
function portNames(of) {
  const components = new Map(
    of('source_component').map((c) => [c.source_component_id, c.name]),
  );
  const sourcePorts = new Map(
    of('source_port').map((p) => [p.source_port_id, p]),
  );
  return of('pcb_port').map((port) => {
    const source = sourcePorts.get(port.source_port_id);
    return {
      name: `${components.get(source.source_component_id)}.${source.name}`,
      x: port.x,
      y: port.y,
      layers: port.layers,
    };
  });
}

function portAt(ports, point) {
  return ports.find(
    (port) =>
      Math.hypot(port.x - point.x, port.y - point.y) < 0.01 &&
      (point.layer === undefined || port.layers.includes(point.layer)),
  );
}

function savedPoint(point) {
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

function saveRoutes(circuit, output) {
  const of = byType(circuit);
  const ports = portNames(of);
  const paths = of('pcb_trace').map((trace) => {
    let route = trace.route;
    let start = portAt(ports, route[0]);
    if (!start) {
      route = [...route].reverse();
      start = portAt(ports, route[0]);
    }
    if (!start) {
      throw new Error(`${trace.pcb_trace_id} starts and ends away from a pad`);
    }
    return { connection: start.name, route: route.map(savedPoint) };
  });
  writeFileSync(output, `${JSON.stringify(paths, null, 2)}\n`);
  console.log(`Saved ${paths.length} paths to ${output}`);
}

const csvCell = (value) =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
const csv = (rows) =>
  `${rows.map((row) => row.map((cell) => csvCell(String(cell))).join(',')).join('\n')}\n`;

/** What the BOM's Comment column calls a part: its value for passives, its MPN otherwise. */
function comment(component) {
  return (
    component.display_capacitance ??
    component.display_resistance ??
    component.display_inductance ??
    component.manufacturer_part_number ??
    component.name
  );
}

/** Parts the fab places: every component with an LCSC number. Pads and test points have none. */
function placedParts(of) {
  const pcb = new Map(
    of('pcb_component').map((c) => [c.source_component_id, c]),
  );
  return of('source_component')
    .filter((component) => component.supplier_part_numbers?.jlcpcb?.length)
    .map((component) => ({
      component,
      pcb: pcb.get(component.source_component_id),
    }))
    .toSorted((a, b) =>
      a.component.name.localeCompare(b.component.name, 'en', { numeric: true }),
    );
}

function writeBom(parts, output) {
  const lines = new Map();
  for (const { component } of parts) {
    const lcsc = component.supplier_part_numbers.jlcpcb[0];
    const line = lines.get(lcsc) ?? {
      comment: comment(component),
      designators: [],
      lcsc,
    };
    line.designators.push(component.name);
    lines.set(lcsc, line);
  }
  const rows = [...lines.values()].map((line) => [
    line.comment,
    line.designators.join(','),
    '',
    line.lcsc,
  ]);
  writeFileSync(
    output,
    csv([['Comment', 'Designator', 'Footprint', 'LCSC Part #'], ...rows]),
  );
}

function writeCpl(parts, output) {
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

async function writeFab(circuit, directory) {
  const { convertCircuitJsonToGerberFiles } =
    await import('circuit-json-to-gerber');
  const { default: JSZip } = await import('jszip');
  mkdirSync(directory, { recursive: true });
  const zip = new JSZip();
  for (const [name, content] of Object.entries(
    convertCircuitJsonToGerberFiles(circuit),
  )) {
    // A fixed date keeps the archive byte-identical between runs of the same board.
    zip.file(name, content, { date: new Date('2026-01-01T00:00:00Z') });
  }
  const archive = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  });
  writeFileSync(join(directory, 'wren-85-fc-gerbers.zip'), archive);
  const parts = placedParts(byType(circuit));
  writeBom(parts, join(directory, 'wren-85-fc-bom.csv'));
  writeCpl(parts, join(directory, 'wren-85-fc-cpl.csv'));
  console.log(
    `Wrote Gerbers, BOM and CPL for ${parts.length} placed parts to ${directory}`,
  );
}

const [command, input, output] = process.argv.slice(2);
if (!input || !output || !['routes', 'fab'].includes(command)) {
  console.error('Usage: node fab.mjs routes|fab <board.json> <output>');
  process.exit(2);
}
const circuit = JSON.parse(readFileSync(input, 'utf8'));
if (command === 'routes') saveRoutes(circuit, output);
else await writeFab(circuit, output);
