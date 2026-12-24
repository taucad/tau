/** What each stage of a view reads of the settled circuit, so an edit it does not read leaves its result as it was. */

type Element = { readonly type: string };

/** The elements of a kind that are read: with every field, or with the named ones only. */
type Read = 'whole' | readonly string[];

/** What is drawn or modelled from the circuit's elements. */
export type CircuitStage = 'board' | 'parts' | 'pcb' | 'assembly' | 'breadboard';

// A `pcb_*` element is on the board, a `pcb_*_error` or `pcb_*_warning` is said of it.
const onBoard = /^pcb_(?!.*_(?:error|warning)$)/u;

/**
 * What each stage reads, by element type, besides the elements on the board. A stage is given what is declared here and
 * nothing else, so a reading left out shows in what it draws, whatever the caches hold.
 */
const stageReads: Readonly<Record<CircuitStage, { board: boolean; elements: ReadonlyMap<string, Read> }>> = {
  // The core, the copper, the mask and the silkscreen.
  board: { board: true, elements: new Map() },
  // The bodies, their colours and markings, on the board they stand on. Only a resistance is printed on a part.
  parts: {
    board: true,
    elements: new Map<string, Read>([
      ['cad_component', 'whole'],
      ['cad_sticker', 'whole'],
      ['cad_cable', 'whole'],
      [
        'source_component',
        [
          'source_component_id',
          'name',
          'ftype',
          'resistance',
          'color',
          'wave_length',
          'wavelength',
          'manufacturer_part_number',
        ],
      ],
      ['source_port', ['source_port_id', 'source_component_id', 'name', 'pin_number', 'port_hints']],
    ]),
  },
  // The copper, by net and pin; the values are in the electrical document, which is written over the drawing.
  pcb: {
    board: true,
    elements: new Map<string, Read>([
      [
        'source_group',
        ['source_group_id', 'subcircuit_id', 'is_subcircuit', 'parent_subcircuit_id', 'parent_source_group_id'],
      ],
      ['source_component', ['source_component_id', 'name']],
      ['source_port', ['source_port_id', 'source_component_id', 'name']],
      ['source_net', ['source_net_id', 'name']],
      ['source_trace', ['source_trace_id', 'connected_source_port_ids', 'connected_source_net_ids']],
      ['source_project_metadata', ['software_used_string']],
    ]),
  },
  assembly: {
    board: true,
    elements: new Map<string, Read>([
      [
        'source_component',
        ['source_component_id', 'name', 'display_name', 'manufacturer_part_number', 'are_pins_interchangeable'],
      ],
      ['source_port', ['source_port_id', 'pin_number']],
      ['schematic_component', ['source_component_id', 'symbol_display_value']],
    ]),
  },
  // The circuit, wherever its parts are placed.
  breadboard: {
    board: false,
    elements: new Map<string, Read>([
      ['source_component', 'whole'],
      ['source_port', 'whole'],
      ['source_net', 'whole'],
      ['source_trace', ['connected_source_port_ids', 'connected_source_net_ids']],
      ['schematic_component', ['source_component_id', 'symbol_name']],
    ]),
  },
};

/**
 * The part of a circuit a stage reads.
 *
 * @param stage - The stage.
 * @param circuitJson - The settled circuit.
 * @returns The elements the stage reads, in circuit order, each with the fields it reads.
 */
export const stageInput = <Circuit extends Element>(
  stage: CircuitStage,
  circuitJson: readonly Circuit[],
): Circuit[] => {
  const { board, elements } = stageReads[stage];
  return circuitJson.flatMap((element) => {
    const read = elements.get(element.type) ?? (board && onBoard.test(element.type) ? 'whole' : undefined);
    if (read === undefined || read === 'whole') {
      return read ? [element] : [];
    }
    const fields = ['type', ...read].filter((field) => field in element);
    return [Object.fromEntries(fields.map((field) => [field, Reflect.get(element, field) as unknown])) as Circuit];
  });
};
