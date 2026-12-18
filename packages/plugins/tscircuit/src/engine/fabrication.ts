/**
 * Fabrication outputs from tscircuit's own exporters: Gerber and Excellon drill files from `circuit-json-to-gerber`,
 * packaged as one zip, and the pick-and-place (centroid) CSV from `circuit-json-to-pnp-csv`.
 *
 * The Gerber exporter is the reference the views' silkscreen stroke font was matched to (its `CAP_HEIGHT_SCALE` and
 * the alphabet's `strokeWidthRatio`), and it plots with the same `@tscircuit/alphabet` module the views draw from, so
 * fabricated silkscreen is what the PCB view and the 3D board show. Tau renames the files only: their contents are the
 * exporter's, byte for byte.
 */

import type { AnyCircuitElement } from 'circuit-json';
import { convertCircuitJsonToGerberFiles } from 'circuit-json-to-gerber';
import { convertCircuitJsonToPickAndPlaceCsv } from 'circuit-json-to-pnp-csv';
import { strToU8, zipSync } from 'fflate';

/** The stem of every fabrication file name, as a KiCad board named `board` writes them. */
const boardStem = 'board';

/**
 * Exporter layer name → the KiCad layer name and Protel extension KiCad writes with "Use Protel filename extensions",
 * the naming JLCPCB, PCBWay and OSH Park recognise. Each file also names its layer in its own `%TF.FileFunction` X2
 * attribute, which CAM tools also read.
 */
const gerberLayerFiles = new Map<string, readonly [layer: string, extension: string]>([
  ['F_Cu', ['F_Cu', 'gtl']],
  ['B_Cu', ['B_Cu', 'gbl']],
  ['F_Mask', ['F_Mask', 'gts']],
  ['B_Mask', ['B_Mask', 'gbs']],
  ['F_Paste', ['F_Paste', 'gtp']],
  ['B_Paste', ['B_Paste', 'gbp']],
  ['F_SilkScreen', ['F_Silkscreen', 'gto']],
  ['B_SilkScreen', ['B_Silkscreen', 'gbo']],
  ['Edge_Cuts', ['Edge_Cuts', 'gm1']],
  // KiCad gives fabrication layers no Protel extension.
  ['F_Fab', ['F_Fab', 'gbr']],
  ['B_Fab', ['B_Fab', 'gbr']],
]);

/**
 * The fabricator-facing name of one exporter file:
 *
 * | Exporter file | Zip entry |
 * | --- | --- |
 * | `F_Cu.gbr`, `B_Cu.gbr` | `board-F_Cu.gtl`, `board-B_Cu.gbl` |
 * | `In<n>_Cu.gbr` | `board-In<n>_Cu.g<n>` |
 * | `F_Mask.gbr`, `B_Mask.gbr` | `board-F_Mask.gts`, `board-B_Mask.gbs` |
 * | `F_Paste.gbr`, `B_Paste.gbr` | `board-F_Paste.gtp`, `board-B_Paste.gbp` |
 * | `F_SilkScreen.gbr`, `B_SilkScreen.gbr` | `board-F_Silkscreen.gto`, `board-B_Silkscreen.gbo` |
 * | `Edge_Cuts.gbr` | `board-Edge_Cuts.gm1` |
 * | `F_Fab.gbr`, `B_Fab.gbr` | `board-F_Fab.gbr`, `board-B_Fab.gbr` |
 * | `drill-L1-L<n>.drl` (through the whole stack) | `board-PTH.drl` |
 * | `drill-L<a>-L<b>.drl` (blind or buried) | `board-L<a>-L<b>-PTH.drl` |
 * | `drill_npth.drl` | `board-NPTH.drl` |
 *
 * A file the table does not know keeps its own name behind the stem.
 *
 * @param name - The file name `convertCircuitJsonToGerberFiles` gave.
 * @param layerCount - Copper layers on the board.
 * @returns The zip entry name.
 */
export const fabricationFileName = (name: string, layerCount: number): string => {
  const known = gerberLayerFiles.get(name.replace(/\.gbr$/u, ''));
  if (known) {
    return `${boardStem}-${known[0]}.${known[1]}`;
  }
  const inner = /^In(\d+)_Cu\.gbr$/u.exec(name);
  if (inner) {
    return `${boardStem}-In${inner[1]}_Cu.g${inner[1]}`;
  }
  if (name === 'drill_npth.drl') {
    return `${boardStem}-NPTH.drl`;
  }
  const span = /^drill-(L\d+-L\d+)\.drl$/u.exec(name);
  if (span) {
    return span[1] === `L1-L${layerCount}` ? `${boardStem}-PTH.drl` : `${boardStem}-${span[1]}-PTH.drl`;
  }
  return `${boardStem}-${name}`;
};

/**
 * Copper layers the board declares (`num_layers`, at least two), as the exporter's drill spans count them.
 *
 * @param circuitJson - Settled circuit JSON.
 * @returns The copper layer count.
 */
const copperLayerCount = (circuitJson: readonly AnyCircuitElement[]): number => {
  const board = circuitJson.find((element) => element.type === 'pcb_board');
  return board?.type === 'pcb_board' && typeof board.num_layers === 'number' ? Math.max(2, board.num_layers) : 2;
};

/** A fixed entry time, so the same files always make the same zip. */
const fixedTimestamp = new Date(2000, 0, 1, 0, 0, 0);

/**
 * Gerber (copper, mask, paste, silkscreen, outline and fabrication layers) and Excellon drill files for a board, named
 * as KiCad writes them for fabricators.
 *
 * @param circuitJson - Settled circuit JSON with a `pcb_board`.
 * @returns Zip entry name → file text, in the exporter's order.
 */
export const fabricationFiles = (circuitJson: AnyCircuitElement[]): ReadonlyMap<string, string> => {
  const layerCount = copperLayerCount(circuitJson);
  return new Map(
    Object.entries(convertCircuitJsonToGerberFiles(circuitJson)).map(([name, text]) => [
      fabricationFileName(name, layerCount),
      text,
    ]),
  );
};

/**
 * The fabrication files packaged as one zip, ready to upload to a board house.
 *
 * @param circuitJson - Settled circuit JSON with a `pcb_board`.
 * @returns The zip bytes.
 */
export const fabricationZip = (circuitJson: AnyCircuitElement[]): Uint8Array<ArrayBuffer> => {
  const entries = Object.fromEntries(
    [...fabricationFiles(circuitJson)].map(([name, text]) => [name, strToU8(text)] as const),
  );
  // A view from fflate may sit over any buffer kind; copying pins it to a plain ArrayBuffer.
  return Uint8Array.from(zipSync(entries, { level: 9, mtime: fixedTimestamp }));
};

/**
 * The pick-and-place (centroid) CSV: one row per placed part with its designator, its footprint origin in board
 * millimetres (Y up), its side (`top` or `bottom`) and its rotation in degrees, the columns JLCPCB's CPL upload reads.
 * Rotation is the part's `pcb_component.rotation`, counter-clockwise as seen from the top for both sides (a bottom
 * part's footprint is mirrored, then turned); test points, bare mounting holes and `doNotPlace` parts are omitted.
 *
 * @param circuitJson - Settled circuit JSON.
 * @returns The CSV text.
 */
export const pickAndPlaceCsv = (circuitJson: AnyCircuitElement[]): string =>
  convertCircuitJsonToPickAndPlaceCsv(circuitJson);
