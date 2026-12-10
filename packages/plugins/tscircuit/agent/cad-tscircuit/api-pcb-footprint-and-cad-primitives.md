# @tscircuit/core — PCB, footprint and CAD primitives

38 top-level symbols. Signatures are verbatim typescript.

// Category: PCB, footprint and CAD primitives
// JSX element <paneltab> with PanelTabProps, required boardEdge
<paneltab>: PanelTabProps

  // Stable board name
  boardName?: string

  // Board edge the tab bridges to the panel
  boardEdge: PanelTabEdge

  // Left or right edge tab
  centerOffsetFromBoardTopEdge?: Distance

  // Left or right edge tab
  centerOffsetFromBoardBottomEdge?: Distance

  // Top or bottom edge tab
  centerOffsetFromBoardLeftEdge?: Distance

  // Top or bottom edge tab
  centerOffsetFromBoardRightEdge?: Distance

  // Width of this tab along the board edge
  tabWidth?: Distance

// Category: PCB, footprint and CAD primitives
// JSX element <paneltabkeepout> with PanelTabKeepoutProps, required boardEdge, from, to
<paneltabkeepout>: PanelTabKeepoutProps

  // Stable board name
  boardName?: string

  boardEdge: PanelTabEdge

  // Inclusive start in edge-local mm
  from: Distance

  // Inclusive end in the same edge coordinates
  to: Distance

// Category: PCB, footprint and CAD primitives
// JSX element <toolingrail> with ToolingrailProps, required panelSide, width
<toolingrail>: ToolingrailProps extends Omit<BaseGroupProps, "height">

  // Panel edge carrying the rail
  panelSide: "top" | "right" | "bottom" | "left"

// Category: PCB, footprint and CAD primitives
// JSX element <via> with ViaProps
<via>: ViaProps extends CommonLayoutProps

  name?: string

  fromLayer?: LayerRefInput

  toLayer?: LayerRefInput

  layers?: LayerRefInput[]

  holeDiameter?: number | string

  outerDiameter?: number | string

  connectsTo?: string | string[]

  netIsAssignable?: boolean

  tented?: boolean | "both_sides" | "top_and_bottom_tented" | "top_tented" | "bottom_tented" | "exposed"

// Category: PCB, footprint and CAD primitives
// JSX element <smtpad> with SmtPadProps, required shape
<smtpad>: SmtPadProps extends Omit<PcbLayoutProps, "pcbRotation">

  name?: string

  shape: "rect"

  width: Distance

  height: Distance

  rectBorderRadius?: Distance

  cornerRadius?: Distance

  portHints?: PortHints

  coveredWithSolderMask?: boolean

  solderMaskMargin?: Distance

  solderMaskMarginLeft?: Distance

  solderMaskMarginRight?: Distance

  solderMaskMarginTop?: Distance

  solderMaskMarginBottom?: Distance

  noSolderPaste?: boolean

  solderPasteMargin?: Distance

  radius: Distance

  ccwRotation: number

  points: Point[]

// Category: PCB, footprint and CAD primitives
// JSX element <solderpaste> with SolderPasteProps & Attributes, required shape
<solderpaste>: SolderPasteProps & Attributes extends PcbLayoutProps

  shape: "rect"

  width: Distance

  height: Distance

  cornerRadius?: Distance

  radius: Distance

// Category: PCB, footprint and CAD primitives
// JSX element <platedhole> with PlatedHoleProps, required shape
<platedhole>: PlatedHoleProps extends Omit<PcbLayoutProps, "layer">

  name?: string

  connectsTo?: string | string[]

  shape: "circle"

  holeDiameter: number | string

  outerDiameter: number | string

  padDiameter?: number | string

  portHints?: PortHints

  solderMaskMargin?: Distance

  coveredWithSolderMask?: boolean

  outerWidth: number | string

  outerHeight: number | string

  holeWidth: number | string

  holeHeight: number | string

  rectPad?: boolean

  holeOffsetX?: number | string

  holeOffsetY?: number | string

  rectPadWidth: number | string

  rectPadHeight: number | string

  rectBorderRadius?: number | string

  holeShape?: "circle"

  padShape?: "rect"

  padOutline: Point[]

// Category: PCB, footprint and CAD primitives
// JSX element <keepout> with PcbKeepoutProps, required shape
<keepout>: PcbKeepoutProps extends PcbLayoutProps

  shape: "circle"

  radius: string | number

  layers?: ("top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; })[]

  warningOnly?: boolean

  allowTraces?: boolean

  allowPlacements?: boolean

  excludeRefs?: string[]

  width: string | number

  height: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <hole> with HoleProps
<hole>: HoleProps extends PcbLayoutProps

  name?: string

  shape?: "circle"

  diameter?: Distance

  radius?: Distance

  solderMaskMargin?: Distance

  coveredWithSolderMask?: boolean

  width: Distance

  height: Distance

// Category: PCB, footprint and CAD primitives
// JSX element <cadmodel> with Exclude<CadModelPropsInput, null | string>
<cadmodel>: Exclude<CadModelPropsInput, null | string>

  size?: {x: string | number; y: string | number; z: string | number; }

  rotationOffset?: number | {x: string | number; y: string | number; z: string | number; }

  positionOffset?: {x: string | number; y: string | number; z: string | number; }

  modelOriginPosition?: {x: string | number; y: string | number; z: string | number; }

  modelBounds?: {min: {x: string | number; y: string | number; z: string | number; }; max: {x: string | number; y: string | number; z: string | number; }; }

  modelUnitToMmScale?: string | number

  modelBoardNormalDirection?: "x+" | "x-" | "y+" | "y-" | "z+" | "z-"

  pcbRotationOffset?: number

  zOffsetFromSurface?: string | number

  showAsTranslucentModel?: boolean

  stepUrl?: string

  model?: string

  pcbX?: string | number

  pcbY?: string | number

  pcbLeftEdgeX?: string | number

  pcbRightEdgeX?: string | number

  pcbTopEdgeY?: string | number

  pcbBottomEdgeY?: string | number

  pcbOffsetX?: string | number

  pcbOffsetY?: string | number

  modelUrl?: string

  pcbZ?: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <cadassembly> with CadAssemblyProps
<cadassembly>: CadAssemblyProps

  // The layer that the CAD assembly is designed for
  originalLayer?: LayerRef

  children?: any

// Category: PCB, footprint and CAD primitives
// JSX element <footprint> with FootprintProps & {name?
<footprint>: FootprintProps & {name?: string; }

  children?: any

  name?: string

  // The layer that the footprint is designed for
  originalLayer?: LayerRef

  // Serialized circuit JSON describing a precompiled footprint
  circuitJson?: any[]

  // Can be a footprint or kicad string
  src?: FootprintProp

  // Direction a cable or mating part is attached from, in the footprint's own frame -- the same frame its pads are drawn in
  insertionDirection?: FootprintInsertionDirection

  // Direction the part's enclosure opening faces, named the same way as `insertionDirection` and in the same unrotated part frame
  cutoutApertureDirection?: FootprintInsertionDirection

// Category: PCB, footprint and CAD primitives
// JSX element <silkscreentext> with SilkscreenTextProps, required text
<silkscreentext>: SilkscreenTextProps extends PcbLayoutProps

  text: string

  fontSize?: string | number

  anchorAlignment?: "center" | "top_left" | "top_center" | "top_right" | "center_left" | "center_right" | "bottom_left" | "bottom_center" | "bottom_right"

  font?: "tscircuit2024"

  layers?: ("top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; })[]

  isKnockout?: boolean

  knockoutPadding?: string | number

  knockoutPaddingLeft?: string | number

  knockoutPaddingRight?: string | number

  knockoutPaddingTop?: string | number

  knockoutPaddingBottom?: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <silkscreengraphic> with SilkscreenGraphicProps, required imageUrl, width, height
<silkscreengraphic>: SilkscreenGraphicProps extends Omit<PcbLayoutProps, "pcbStyle" | "pcbSx">

  // URL or static-file import for the source image
  imageUrl: string

  // Width of the rendered silkscreen graphic on the PCB
  width: Distance

  // Height of the rendered silkscreen graphic on the PCB
  height: Distance

// Category: PCB, footprint and CAD primitives
// JSX element <coppertext> with CopperTextProps, required text
<coppertext>: CopperTextProps extends PcbLayoutProps

  text: string

  fontSize?: string | number

  anchorAlignment?: "center" | "top_left" | "top_center" | "top_right" | "center_left" | "center_right" | "bottom_left" | "bottom_center" | "bottom_right"

  font?: "tscircuit2024"

  layers?: ("top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; })[]

  knockout?: boolean

  mirrored?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <cutout> with CutoutProps, required shape
<cutout>: CutoutProps extends Omit<PcbLayoutProps, "pcbRotation" | "layer">

  name?: string

  shape: "rect"

  width: Distance

  height: Distance

  radius: Distance

  points: Point[]

// Category: PCB, footprint and CAD primitives
// JSX element <silkscreenpath> with SilkscreenPathProps, required route
<silkscreenpath>: SilkscreenPathProps

  route: {x: string | number; y: string | number; via?: boolean | undefined; to_layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; trace_width?: string | number | undefined; }[]

  relative?: boolean

  layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }

  pcbPositionAnchor?: string

  pcbPositionMode?: "relative_to_group_anchor" | "auto" | "relative_to_board_anchor" | "relative_to_component_anchor"

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbStyle?: {silkscreenFontSize?: string | number | undefined; viaPadDiameter?: string | number | undefined; viaHoleDiameter?: string | number | undefined; silkscreenTextPosition?: "centered" | "outside" | "none" | {offsetX: number; offsetY: number; } | undefined; silkscreenTextVisibility?: "hidden" | "visible" | "inherit" | undefined; }

  pcbSx?: PcbSx

  pcbRelative?: boolean

  strokeWidth?: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <silkscreenline> with SilkscreenLineProps, required strokeWidth, x1, y1, x2, y2
<silkscreenline>: SilkscreenLineProps

  strokeWidth: string | number

  x1: string | number

  y1: string | number

  x2: string | number

  y2: string | number

  relative?: boolean

  layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }

  pcbLeftEdgeX?: string | number

  pcbRightEdgeX?: string | number

  pcbTopEdgeY?: string | number

  pcbBottomEdgeY?: string | number

  pcbPositionAnchor?: string

  pcbPositionMode?: "relative_to_group_anchor" | "auto" | "relative_to_board_anchor" | "relative_to_component_anchor"

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbStyle?: {silkscreenFontSize?: string | number | undefined; viaPadDiameter?: string | number | undefined; viaHoleDiameter?: string | number | undefined; silkscreenTextPosition?: "centered" | "outside" | "none" | {offsetX: number; offsetY: number; } | undefined; silkscreenTextVisibility?: "hidden" | "visible" | "inherit" | undefined; }

  pcbSx?: PcbSx

  pcbRelative?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <silkscreenrect> with SilkscreenRectProps, required width, height
<silkscreenrect>: SilkscreenRectProps extends Omit<PcbLayoutProps, "pcbRotation">

  width: string | number

  height: string | number

  cornerRadius?: string | number

  filled?: boolean

  strokeWidth?: string | number

  stroke?: "none" | "solid" | "dashed"

// Category: PCB, footprint and CAD primitives
// JSX element <silkscreencircle> with SilkscreenCircleProps, required radius
<silkscreencircle>: SilkscreenCircleProps extends Omit<PcbLayoutProps, "pcbRotation">

  radius: string | number

  strokeWidth?: string | number

  isFilled?: boolean

  isOutline?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <courtyardcircle> with CourtyardCircleProps, required radius
<courtyardcircle>: CourtyardCircleProps extends Omit<PcbLayoutProps, "pcbRotation">

  radius: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <courtyardoutline> with CourtyardOutlineProps, required outline
<courtyardoutline>: CourtyardOutlineProps

  outline: {x: string | number; y: string | number; }[]

  relative?: boolean

  layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }

  pcbPositionAnchor?: string

  pcbPositionMode?: "relative_to_group_anchor" | "auto" | "relative_to_board_anchor" | "relative_to_component_anchor"

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbStyle?: {silkscreenFontSize?: string | number | undefined; viaPadDiameter?: string | number | undefined; viaHoleDiameter?: string | number | undefined; silkscreenTextPosition?: "centered" | "outside" | "none" | {offsetX: number; offsetY: number; } | undefined; silkscreenTextVisibility?: "hidden" | "visible" | "inherit" | undefined; }

  pcbSx?: PcbSx

  pcbRelative?: boolean

  color?: string

  strokeWidth?: string | number

  isStrokeDashed?: boolean

  isClosed?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <courtyardrect> with CourtyardRectProps, required width, height
<courtyardrect>: CourtyardRectProps extends PcbLayoutProps

  width: string | number

  height: string | number

  color?: string

  strokeWidth?: string | number

  isFilled?: boolean

  hasStroke?: boolean

  isStrokeDashed?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <fabricationnoterect> with FabricationNoteRectProps, required width, height
<fabricationnoterect>: FabricationNoteRectProps extends Omit<PcbLayoutProps, "pcbRotation">

  width: string | number

  height: string | number

  color?: string

  cornerRadius?: string | number

  strokeWidth?: string | number

  isFilled?: boolean

  hasStroke?: boolean

  isStrokeDashed?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <pcbbend> with PcbBendProps & Attributes, required x1, y1, x2, y2, bendAngle, bendRadius, bendSide
<pcbbend>: PcbBendProps & Attributes

  name?: string

  // Start/end of the bend-zone centerline in the parent PCB coordinate system
  x1: Distance

  y1: Distance

  x2: Distance

  y2: Distance

  // Signed degrees (or an angle string)
  bendAngle: number | string

  // Positive neutral-surface radius, in mm or a distance string
  bendRadius: Distance

  // Radius of circular tear-relief cutouts centered at both bend endpoints in the flat PCB
  tearReliefRadius?: Distance

  // Moving side, looking from (x1, y1) toward (x2, y2) in the flat layout
  bendSide: "left" | "right"

// Category: PCB, footprint and CAD primitives
// JSX element <pcbstiffener> with PcbStiffenerProps & Attributes, required shape, thickness, layer, material
<pcbstiffener>: PcbStiffenerProps & Attributes extends PcbLayoutProps

  shape: "rect"

  width: string | number

  height: string | number

  thickness: string | number

  material: "fr4" | "polyimide" | "stainless_steel" | "aluminum"

  name?: string

  outline?: undefined

  adhesiveThickness?: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <pcbsoldermaskopening> with PcbSoldermaskOpeningProps & Attributes, required shape, layer
<pcbsoldermaskopening>: PcbSoldermaskOpeningProps & Attributes extends PcbLayoutProps

  shape: "rect"

  width: string | number

  height: string | number

  radius?: undefined

  name?: string

  points?: undefined

// Category: PCB, footprint and CAD primitives
// JSX element <pcbnoteline> with PcbNoteLineProps, required x1, y1, x2, y2
<pcbnoteline>: PcbNoteLineProps

  x1: string | number

  y1: string | number

  x2: string | number

  y2: string | number

  strokeWidth?: string | number

  color?: string

  isDashed?: boolean

  pcbStyle?: PcbStyle

  pcbPositionAnchor?: string

  pcbPositionMode?: PcbPositionMode

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbSx?: PcbSx

  layer?: LayerRefInput

  // If true, both pcb and schematic coordinates will be interpreted relative to the parent group
  relative?: boolean

  // If true, pcbX/pcbY will be interpreted relative to the parent group
  pcbRelative?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <pcbnoterect> with PcbNoteRectProps, required width, height
<pcbnoterect>: PcbNoteRectProps extends Omit<PcbLayoutProps, "pcbRotation">

  width: string | number

  height: string | number

  strokeWidth?: string | number

  isFilled?: boolean

  hasStroke?: boolean

  isStrokeDashed?: boolean

  color?: string

  cornerRadius?: string | number

// Category: PCB, footprint and CAD primitives
// JSX element <pcbnotetext> with PcbNoteTextProps, required text
<pcbnotetext>: PcbNoteTextProps extends PcbLayoutProps

  text: string

  anchorAlignment?: "center" | "top_left" | "top_right" | "bottom_left" | "bottom_right"

  font?: "tscircuit2024"

  fontSize?: string | number

  color?: string

// Category: PCB, footprint and CAD primitives
// JSX element <pcbnotepath> with PcbNotePathProps, required route
<pcbnotepath>: PcbNotePathProps

  route: RouteHintPointInput[]

  strokeWidth?: string | number

  color?: string

  pcbStyle?: PcbStyle

  pcbPositionAnchor?: string

  pcbPositionMode?: PcbPositionMode

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbSx?: PcbSx

  layer?: LayerRefInput

  // If true, both pcb and schematic coordinates will be interpreted relative to the parent group
  relative?: boolean

  // If true, pcbX/pcbY will be interpreted relative to the parent group
  pcbRelative?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <pcbnotedimension> with PcbNoteDimensionProps, required from, to
<pcbnotedimension>: PcbNoteDimensionProps

  from: string | Point

  to: string | Point

  text?: string

  // Offset distance in mm, or a unit-bearing string
  offset?: string | number

  // Unitless direction in footprint-local coordinates (+X right, +Y up)
  offsetDirection?: {x: number; y: number; }

  font?: "tscircuit2024"

  fontSize?: string | number

  color?: string

  arrowSize?: string | number

  units?: "in" | "mm"

  outerEdgeToEdge?: true

  centerToCenter?: true

  innerEdgeToEdge?: true

  pcbStyle?: PcbStyle

  pcbPositionAnchor?: string

  pcbPositionMode?: PcbPositionMode

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbSx?: PcbSx

  layer?: LayerRefInput

  // If true, both pcb and schematic coordinates will be interpreted relative to the parent group
  relative?: boolean

  // If true, pcbX/pcbY will be interpreted relative to the parent group
  pcbRelative?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <fabricationnotetext> with FabricationNoteTextProps, required text
<fabricationnotetext>: FabricationNoteTextProps extends PcbLayoutProps

  text: string

  anchorAlignment?: "center" | "top_left" | "top_right" | "bottom_left" | "bottom_right"

  font?: "tscircuit2024"

  fontSize?: string | number

  color?: string

// Category: PCB, footprint and CAD primitives
// JSX element <fabricationnotepath> with FabricationNotePathProps, required route
<fabricationnotepath>: FabricationNotePathProps

  route: {x: string | number; y: string | number; via?: boolean | undefined; to_layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; } | undefined; trace_width?: string | number | undefined; }[]

  relative?: boolean

  layer?: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8" | {name: "top" | "bottom" | "inner1" | "inner2" | "inner3" | "inner4" | "inner5" | "inner6" | "inner7" | "inner8"; }

  pcbPositionAnchor?: string

  pcbPositionMode?: "relative_to_group_anchor" | "auto" | "relative_to_board_anchor" | "relative_to_component_anchor"

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbStyle?: {silkscreenFontSize?: string | number | undefined; viaPadDiameter?: string | number | undefined; viaHoleDiameter?: string | number | undefined; silkscreenTextPosition?: "centered" | "outside" | "none" | {offsetX: number; offsetY: number; } | undefined; silkscreenTextVisibility?: "hidden" | "visible" | "inherit" | undefined; }

  pcbSx?: PcbSx

  pcbRelative?: boolean

  color?: string

  strokeWidth?: string | number

  isFilled?: boolean

  hasStroke?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <fabricationnotedimension> with FabricationNoteDimensionProps, required from, to
<fabricationnotedimension>: FabricationNoteDimensionProps

  from: string | Point

  to: string | Point

  text?: string

  // Offset distance in mm, or a unit-bearing string
  offset?: string | number

  // Unitless direction in footprint-local coordinates (+X right, +Y up)
  offsetDirection?: {x: number; y: number; }

  font?: "tscircuit2024"

  fontSize?: string | number

  color?: string

  arrowSize?: string | number

  units?: "in" | "mm"

  outerEdgeToEdge?: true

  centerToCenter?: true

  innerEdgeToEdge?: true

  pcbStyle?: PcbStyle

  pcbPositionAnchor?: string

  pcbPositionMode?: PcbPositionMode

  shouldBeOnEdgeOfBoard?: boolean

  pcbMarginTop?: string | number

  pcbMarginRight?: string | number

  pcbMarginBottom?: string | number

  pcbMarginLeft?: string | number

  pcbMarginX?: string | number

  pcbMarginY?: string | number

  pcbSx?: PcbSx

  layer?: LayerRefInput

  // If true, both pcb and schematic coordinates will be interpreted relative to the parent group
  relative?: boolean

  // If true, pcbX/pcbY will be interpreted relative to the parent group
  pcbRelative?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <copperpour> with CopperPourProps, required layer, connectsTo
<copperpour>: CopperPourProps

  name?: string

  layer: LayerRefInput

  connectsTo: string

  // Fill with a 45-degree crosshatch (defaults
  crosshatch?: boolean

  // Repeat spacing perpendicular to the hatch strips
  crosshatchPitch?: Distance

  // Copper strip width, also used for the solid rim
  crosshatchWidth?: Distance

  // Reserves the pour region during autorouting so unrelated traces do not split it
  unbroken?: boolean

  padMargin?: Distance

  traceMargin?: Distance

  clearance?: Distance

  boardEdgeMargin?: Distance

  cutoutMargin?: Distance

  useThermalReliefs?: boolean

  outline?: Point[]

  coveredWithSolderMask?: boolean

// Category: PCB, footprint and CAD primitives
// JSX element <pcbreturncurrentsimulation> with PcbReturnCurrentSimulationProps
<pcbreturncurrentsimulation>: PcbReturnCurrentSimulationProps

  // Stable identity and readable name for the experiment
  name?: string

  // One or more nested simulation.pcbreturncurrentexcitation elements
  children?: ReactNode

// Category: PCB, footprint and CAD primitives
// JSX element <pcbreturncurrentexcitation> with PcbReturnCurrentExcitationProps, required source, load, ground, current, returnSource, returnSink, sourceImpedance, loadImpedance
<pcbreturncurrentexcitation>: PcbReturnCurrentExcitationProps

  // Readable excitation name for diagnostics
  name?: string

  // Signal driver port selector, e.g
  source: string

  // Signal receiving port selector, e.g
  load: string

  // Ground net selector, e.g
  ground: string

  // Positive in-phase peak signal current
  current: number | string

  // Load-side GND port where positive return current enters the return conductor
  returnSource: string

  // Driver-side GND port where positive return current leaves the return conductor
  returnSink: string

  // Positive real source-port resistance
  sourceImpedance: number | string

  // Positive real load-port resistance
  loadImpedance: number | string

  // Optional trace selector to disambiguate multiple routes between the signal ports
  trace?: string

  // Contact layer for a load-side PCB port spanning multiple copper layers
  returnSourceLayer?: LayerRefInput

  // Contact layer for a driver-side PCB port spanning multiple copper layers
  returnSinkLayer?: LayerRefInput
