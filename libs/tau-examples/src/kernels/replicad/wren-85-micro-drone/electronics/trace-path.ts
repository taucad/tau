/* eslint-disable @typescript-eslint/naming-convention -- Route points use circuit JSON's key names. */
/** Copper layer of a routed point. */
type Layer = 'top' | 'inner1' | 'inner2' | 'bottom';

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

const wire = (x: number, y: number, layer: Layer = 'top'): RoutePoint => ({
  route_type: 'wire',
  x,
  y,
  width: 0.15,
  layer,
});

const via = (
  x: number,
  y: number,
  from_layer: Layer,
  to_layer: Layer,
): RoutePoint => ({
  route_type: 'via',
  x,
  y,
  from_layer,
  to_layer,
  via_diameter: 0.3,
  via_hole_diameter: 0.2,
});

/**
 * Hand-laid copper for both crystals (the MCU's 8 MHz HSE and the radio's 52 MHz reference), laid before the autorouter runs: tscircuit checks crystal
 * nets for vias and length, and its autorouter does not plan for that rule. Y1 stands on its
 * side left of the MCU with the gap between its pad rows level with PH0: PH0 runs straight
 * through that gap and turns up into pad 1, PH1 steps down into pad 3, and each load capacitor
 * joins its pad from outside. Y2 lies on its side above and left of the radio: XTA climbs and steps left into pad 3, XTB
 * runs left under the crystal and around the grounded pad 2 into pad 1, and the radio's NRESET pad
 * right of XTA stays free to climb past the crystal. The battery-sense line from PA1 runs
 * straight out under the HSE, through the filter capacitor C4, to the divider, so nothing else crosses the analog input. Each path starts
 * and ends on a pad centre.
 */
export const crystalPaths: TracePath[] = [
  {
    connection: 'U1.PH0',
    route: [wire(-6.3, 0.75), wire(-10.35, 0.75), wire(-10.35, 1.85)],
  },
  {
    connection: 'U1.PH1',
    route: [
      wire(-6.3, 0.25),
      wire(-7.6, 0.25),
      wire(-8.2, -0.35),
      wire(-8.65, -0.35),
    ],
  },
  {
    connection: 'C11.pin2',
    route: [wire(-11.6, 1.49), wire(-10.35, 1.49), wire(-10.35, 1.85)],
  },
  {
    connection: 'C12.pin1',
    route: [wire(-9.39, -1.9), wire(-8.65, -1.9), wire(-8.65, -0.35)],
  },
  {
    connection: 'U4.XTA',
    route: [
      wire(11.25, 1.75),
      wire(11.25, 2.6),
      wire(10.3, 3.55),
      wire(10.3, 3.525),
    ],
  },
  {
    connection: 'U4.XTB',
    route: [
      wire(10.25, 1.75),
      wire(10.25, 2.1),
      wire(8.05, 2.1),
      wire(8.05, 5.275),
      wire(8.9, 5.275),
    ],
  },
];
