/* eslint-disable @typescript-eslint/naming-convention -- Route points use circuit JSON's key names. */
/**
 * Hand-laid copper for the two crystals, in board millimetres. tscircuit checks crystal nets
 * for vias and length, and its autorouter does not plan for that rule, so these four nets are
 * routed here and laid before the autorouter runs. Every path starts and ends on a pad centre.
 */
type Layer = 'top' | 'bottom';

/** One wire end or via of a routed path, as circuit JSON spells it. */
type RoutePoint =
  | { route_type: 'wire'; x: number; y: number; width: number; layer: Layer }
  | {
      route_type: 'via';
      x: number;
      y: number;
      from_layer: Layer;
      to_layer: Layer;
      via_diameter: number;
      via_hole_diameter: number;
    };

/** The copper of one connection: what `electronics/routes.json` holds a list of. */
export type TracePath = { connection: string; route: RoutePoint[] };

const wire = (x: number, y: number) =>
  ({ route_type: 'wire', x, y, width: 0.15, layer: 'top' }) as const;

/** 8 MHz HSE: PH1 drops onto Y1 pad 3; PH0 runs down the channel between Y1's pad columns to pad 1. */
export const hsePaths = [
  {
    connection: 'U1.PH0',
    route: [
      wire(-6.75, -3.3),
      wire(-6.75, -6.7),
      wire(-7.2, -7.15),
      wire(-7.85, -7.15),
    ],
  },
  { connection: 'C11.pin2', route: [wire(-9.24, -7.15), wire(-7.85, -7.15)] },
  {
    connection: 'U1.PH1',
    route: [
      wire(-6.25, -3.3),
      wire(-6.25, -4.6),
      wire(-5.65, -5.2),
      wire(-5.65, -5.45),
    ],
  },
  { connection: 'C12.pin1', route: [wire(-4.26, -5.45), wire(-5.65, -5.45)] },
];

/** 52 MHz receiver crystal: XTB goes straight to Y2 pad 1; XTA climbs the channel between Y2's pad columns to pad 3. */
export const receiverCrystalPaths = [
  {
    connection: 'U4.XTB',
    route: [
      wire(10.25, 1.75),
      wire(10.25, 2.35),
      wire(9.525, 3.075),
      wire(9.525, 3.9),
    ],
  },
  {
    connection: 'U4.XTA',
    route: [
      wire(11.25, 1.75),
      wire(11.25, 2.35),
      wire(10.4, 3.2),
      wire(10.4, 4.9),
      wire(10.8, 5.3),
      wire(11.275, 5.3),
    ],
  },
];
