# @tscircuit/core — Connectivity

8 top-level symbols. Signatures are verbatim typescript.

// Category: Connectivity
// JSX element <port> with PortProps
<port>: PortProps extends CommonLayoutProps

  name?: string

  direction?: "up" | "down" | "left" | "right"

  layers?: string[]

  connectsTo?: string | string[]

  pinNumber?: number

  schStemLength?: number

  schPinLabelFontSize?: string | number

  aliases?: string[]

  kicadPinMetadata?: {electricalType?: "input" | "output" | "bidirectional" | "tri_state" | "passive" | "free" | "unspecified" | "power_in" | "power_out" | "open_collector" | "open_emitter" | "no_connect" | undefined; graphicStyle?: "line" | "inverted" | "clock" | "inverted_clock" | "input_low" | "clock_low" | "output_low" | "falling_edge_clock" | "nonlogic" | undefined; pinLength?: string | number | undefined; nameTextSize?: string | number | undefined; numberTextSize?: string | number | undefined; }

  hasInversionCircle?: boolean

// Category: Connectivity
// JSX element <netlabel> with NetLabelProps
<netlabel>: NetLabelProps

  net?: string

  connection?: string

  connectsTo?: string | string[]

  // Render the net name along its schematic trace instead of as an anchored label
  inline?: boolean

  schX?: number | string

  schY?: number | string

  schRotation?: number | string

  anchorSide?: "left" | "top" | "right" | "bottom"

// Category: Connectivity
// JSX element <net> with NetProps, required name
<net>: NetProps

  name: string

  connectsTo?: string | string[]

  routingPhaseIndex?: number | null

  highlightColor?: string

  isPowerNet?: boolean

  isGroundNet?: boolean

  nominalTraceWidth?: Distance

  minTraceClearance?: Distance

// Category: Connectivity
// JSX element <trace> with TraceProps
<trace>: TraceProps

  path: (string | {getPortSelector: () => string; })[]

  width?: string | number

  name?: string

  displayName?: string

  thickness?: string | number

  highlightColor?: string

  connectsTo?: string | string[]

  maxLength?: string | number

  routingPhaseIndex?: number | null

  pcbPath?: (string | {x: string | number; y: string | number; via?: boolean | undefined; fromLayer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; toLayer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; })[]

  schematicRouteHints?: {x: string | number; y: string | number; }[]

  pcbRouteHints?: {x: string | number; y: string | number; via?: boolean | undefined; to_layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; trace_width?: string | number | undefined; }[]

  pcbTeardrops?: boolean

  pcbTeardropStart?: boolean

  pcbTeardropEnd?: boolean

  pcbPathRelativeTo?: string

  pcbPaths?: (string | {x: string | number; y: string | number; via?: boolean | undefined; fromLayer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; toLayer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; })[][]

  pcbStraightLine?: boolean

  schDisplayLabel?: string

  schStroke?: string

  maxViaCount?: number

  from: string | {getPortSelector: () => string; }

  to: string | {getPortSelector: () => string; }

  start: string | {getPortSelector: () => string; }

  end: string | {getPortSelector: () => string; }

// Category: Connectivity
// JSX element <bus> with BusProps, required connections
<bus>: BusProps

  name?: string

  // Requires maxLengthSkew — Match these trace/port/bus/pair selectors as well as this element's members
  lengthMatchTo?: string | string[]

  // Minimum/maximum pad-to-pad planar length for each member
  minLength?: RouteLength

  maxLength?: RouteLength

  // Requires lengthTolerance — Nominal member length, absolute or relative to selected endpoints
  targetLength?: RouteLength

  // Requires targetLength — Allowed deviation above/below targetLength, in mm
  lengthTolerance?: number | string

  // Minimum centreline spacing between bus members, excluding declared pair partners
  pcbTraceSpacing?: TraceSpacing

  // Minimum centreline spacing to traces outside this bus/pair (mm or e.g
  pcbSpacingToOtherSignals?: TraceSpacing

  // One or more trace names or port selectors for the connections in the bus
  connections: string[]

  // If set, every trace in this bus is assigned to this autorouting phase
  routingPhaseIndex?: number | null

  // Maximum routed-length difference between bus members
  maxLengthSkew?: number | string

  // Intended single-ended impedance, e.g
  targetImpedance?: ImpedanceTarget

  // Inclusive minimum/maximum acceptable impedance, in ohms
  targetImpedanceMin?: number | string

  targetImpedanceMax?: number | string

  // Explicit PCB trace width for every bus member
  pcbTraceWidth?: number | string

  // PCB layers on which the bus may be routed
  pcbAllowedLayers?: LayerRefInput[]

  // Preferred PCB layer for routing the bus
  preferredLayer?: LayerRefInput

  // Preferred PCB layers for routing the bus, in priority order
  preferredLayers?: LayerRefInput[]

// Category: Connectivity
// JSX element <differentialpair> with DifferentialPairProps, required positiveConnection, negativeConnection
<differentialpair>: DifferentialPairProps

  name?: string

  // Requires maxLengthSkew — Match these trace/port/bus/pair selectors as well as this element's members
  lengthMatchTo?: string | string[]

  // Minimum/maximum pad-to-pad planar length for each member
  minLength?: RouteLength

  maxLength?: RouteLength

  // Requires lengthTolerance — Nominal member length, absolute or relative to selected endpoints
  targetLength?: RouteLength

  // Requires targetLength — Allowed deviation above/below targetLength, in mm
  lengthTolerance?: number | string

  // Minimum centreline spacing to traces outside this bus/pair (mm or e.g
  pcbSpacingToOtherSignals?: TraceSpacing

  // Trace name, pin selector, or net (e.g
  positiveConnection: string

  // Trace name, pin selector, or net (e.g
  negativeConnection: string

  // Maximum permitted routed-length skew
  maxLengthSkew?: number | string

  // Intended differential impedance, e.g
  targetDifferentialImpedance?: ImpedanceTarget

  // Inclusive minimum/maximum acceptable impedance, in ohms
  targetDifferentialImpedanceMin?: number | string

  targetDifferentialImpedanceMax?: number | string

  // Edge-to-edge PCB copper gap between the pair
  pcbTraceGap?: number | string

  // Maximum length over which the pair may be routed without coupling
  maxUncoupledLength?: number | string

// Category: Connectivity
// JSX element <tracehint> with TraceHintProps
<tracehint>: TraceHintProps

  offset?: {x: string | number; y: string | number; via?: boolean | undefined; to_layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; trace_width?: string | number | undefined; } | {x: string | number; y: string | number; via?: boolean | undefined; toLayer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; }

  offsets?: {x: string | number; y: string | number; via?: boolean | undefined; to_layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; trace_width?: string | number | undefined; }[] | {x: string | number; y: string | number; via?: boolean | undefined; toLayer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; }[]

  for?: string

  order?: number

  traceWidth?: number

// Category: Connectivity
// JSX element <pcbtrace> with PcbTraceProps, required route
<pcbtrace>: PcbTraceProps

  route: ({x: string | number; y: string | number; width: string | number; layer: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }; route_type: "wire"; start_width?: string | number | undefined; end_width?: string | number | undefined; width_interpolation_mode?: "linear" | "quadratic" | undefined; copper_pour_id?: string | undefined; is_inside_copper_pour?: boolean | undefined; start_pcb_port_id?: string | undefined; end_pcb_port_id?: string | undefined; } | {x: string | number; y: string | number; to_layer: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }; route_type: "via"; from_layer: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }; hole_diameter?: string | number | undefined; outer_diameter?: string | number | undefined; copper_pour_id?: string | undefined; is_inside_copper_pour?: boolean | undefined; tented_on_top?: boolean | undefined; tented_on_bottom?: boolean | undefined; } | {width: string | number; start: {x: string | number; y: string | number; }; end: {x: string | number; y: string | number; }; route_type: "through_pad"; start_layer: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }; end_layer: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }; pcb_plated_hole_id?: string | undefined; pcb_smtpad_id?: string | undefined; } | {x: string | number; y: string | number; trace_width?: string | number | undefined; })[]

  thickness?: string | number

  layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }
