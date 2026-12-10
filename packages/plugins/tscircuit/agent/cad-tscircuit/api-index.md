# @tscircuit/core API index

@tscircuit/core 0.0.2509 · 1917 symbols · extracted by TypeScript 5.9.3 over @tscircuit/props 0.0.751 and @tscircuit/footprinter 0.0.451.

Every symbol appears here exactly once. The heading above each block names the file with its signature, and each top-level symbol names the lines of that file which hold its declaration and members: read only that range.

## Components — `api-components.md`

<antenna> (interface) [lines 5-16] [3 members] [category: Components] — JSX element <antenna> with AntennaProps, required name
  <antenna>.antennaShape (property) — Band-qualified PCB-trace topology to generate
  <antenna>.frequencyBand (property) — Nominal operating band or multiband configuration
  <antenna>.pcbPath (property) — Explicit antenna path
<resistor> (interface) [lines 18-38] [9 members] [category: Components] — JSX element <resistor> with ResistorProps, required resistance, name
  <resistor>.resistance (property)
  <resistor>.tolerance (property)
  <resistor>.pullupFor (property)
  <resistor>.pullupTo (property)
  <resistor>.pulldownFor (property)
  <resistor>.pulldownTo (property)
  <resistor>.schOrientation (property)
  <resistor>.schSize (property)
  <resistor>.connections (property)
<capacitor> (interface) [lines 40-67] [12 members] [category: Components] — JSX element <capacitor> with CapacitorProps, required capacitance, name
  <capacitor>.capacitance (property)
  <capacitor>.maxVoltageRating (property)
  <capacitor>.schShowRatings (property)
  <capacitor>.polarized (property)
  <capacitor>.decouplingFor (property)
  <capacitor>.decouplingTo (property)
  <capacitor>.bypassFor (property)
  <capacitor>.bypassTo (property)
  <capacitor>.maxDecouplingTraceLength (property) — Maximum allowed PCB trace length between this capacitor and the…
  <capacitor>.schOrientation (property)
  <capacitor>.schSize (property)
  <capacitor>.connections (property)
<inductor> (interface) [lines 69-79] [4 members] [category: Components] — JSX element <inductor> with InductorProps, required inductance, name
  <inductor>.inductance (property)
  <inductor>.maxCurrentRating (property)
  <inductor>.schOrientation (property)
  <inductor>.connections (property)
<pushbutton> (interface) [lines 81-123] [17 members] [category: Components] — JSX element <pushbutton> with PushButtonProps, required name
  <pushbutton>.pinLabels (property)
  <pushbutton>.showPinAliases (property) — Whether to show pin aliases in the schematic
  <pushbutton>.pcbPinLabels (property) — Labels for PCB pins
  <pushbutton>.schPinArrangement (property)
  <pushbutton>.pinCompatibleVariants (property)
  <pushbutton>.schPinStyle (property)
  <pushbutton>.schWidth (property)
  <pushbutton>.schHeight (property)
  <pushbutton>.noSchematicRepresentation (property)
  <pushbutton>.schShowInternalCircuit (property) — Whether to show the components from `internalCircuit` in the schematic
  <pushbutton>.schCombineSameNamedPins (property) — Group the displayed pin numbers of internally connected pins on…
  <pushbutton>.internallyConnectedPins (property)
  <pushbutton>.externallyConnectedPins (property)
  <pushbutton>.noConnect (property) — Pins intentionally left unconnected
  <pushbutton>.connections (property)
  <pushbutton>.spiceModel (property)
  <pushbutton>.internalCircuit (property) — Functional components contained inside this physical chip package, wrapped in…
<diode> (interface) [lines 125-150] [11 members] [category: Components] — JSX element <diode> with DiodeProps, required name
  <diode>.pinLabels (property)
  <diode>.connections (property)
  <diode>.variant (property)
  <diode>.standard (property)
  <diode>.schottky (property)
  <diode>.zener (property)
  <diode>.avalanche (property)
  <diode>.photo (property)
  <diode>.tvs (property)
  <diode>.schOrientation (property)
  <diode>.schSize (property) — Select a compact schematic symbol
<fuse> (interface) [lines 152-168] [5 members] [category: Components] — JSX element <fuse> with FuseProps, required currentRating, name
  <fuse>.currentRating (property) — Current rating of the fuse in amperes
  <fuse>.voltageRating (property) — Voltage rating of the fuse
  <fuse>.schShowRatings (property) — Whether to show ratings on schematic
  <fuse>.schOrientation (property)
  <fuse>.connections (property) — Connections to other components
<led> (interface) [lines 170-188] [8 members] [category: Components] — JSX element <led> with LedProps, required name
  <led>.color (property)
  <led>.connections (property)
  <led>.pinLabels (property)
  <led>.schOrientation (property)
  <led>.schSize (property)
  <led>.wavelength (property)
  <led>.schDisplayValue (property)
  <led>.laser (property)
<jumper> (interface) [lines 190-216] [10 members] [category: Components] — JSX element <jumper> with JumperProps, required name
  <jumper>.pinLabels (property)
  <jumper>.schPinStyle (property)
  <jumper>.schWidth (property)
  <jumper>.schHeight (property)
  <jumper>.schDirection (property)
  <jumper>.schPinArrangement (property)
  <jumper>.pcbPinLabels (property) — Labels for PCB pins
  <jumper>.pinCount (property) — Number of pins on the jumper (2 or 3)
  <jumper>.internallyConnectedPins (property) — Groups of pins that are internally connected e.g., [["1","2"], ["2","3"]]
  <jumper>.connections (property) — Connections to other components
<interconnect> (interface) [lines 218-227] [3 members] [category: Components] — JSX element <interconnect> with InterconnectProps, required name
  <interconnect>.standard (property)
  <interconnect>.pinLabels (property)
  <interconnect>.internallyConnectedPins (property) — Groups of pins that are internally connected e.g., [["1","2"], ["2","3"]]
<solderjumper> (interface) [lines 229-261] [12 members] [category: Components] — JSX element <solderjumper> with SolderJumperProps, required name
  <solderjumper>.bridgedPins (property) — Pins that are bridged with solder by default
  <solderjumper>.bridged (property) — If true, all pins are connected with cuttable traces
  <solderjumper>.pinLabels (property)
  <solderjumper>.schPinStyle (property)
  <solderjumper>.schWidth (property)
  <solderjumper>.schHeight (property)
  <solderjumper>.schDirection (property)
  <solderjumper>.schPinArrangement (property)
  <solderjumper>.pcbPinLabels (property) — Labels for PCB pins
  <solderjumper>.pinCount (property) — Number of pins on the jumper (2 or 3)
  <solderjumper>.internallyConnectedPins (property) — Groups of pins that are internally connected e.g., [["1","2"], ["2","3"]]
  <solderjumper>.connections (property) — Connections to other components
<potentiometer> (interface) [lines 263-271] [3 members] [category: Components] — JSX element <potentiometer> with PotentiometerProps, required maxResistance, name
  <potentiometer>.maxResistance (property)
  <potentiometer>.pinVariant (property)
  <potentiometer>.connections (property)
<chip> (interface) [lines 273-315] [17 members] [category: Components] — JSX element <chip> with ChipProps, required name
  <chip>.pinLabels (property)
  <chip>.showPinAliases (property) — Whether to show pin aliases in the schematic
  <chip>.pcbPinLabels (property) — Labels for PCB pins
  <chip>.schPinArrangement (property)
  <chip>.pinCompatibleVariants (property)
  <chip>.schPinStyle (property)
  <chip>.schWidth (property)
  <chip>.schHeight (property)
  <chip>.noSchematicRepresentation (property)
  <chip>.schShowInternalCircuit (property) — Whether to show the components from `internalCircuit` in the schematic
  <chip>.schCombineSameNamedPins (property) — Group the displayed pin numbers of internally connected pins on…
  <chip>.internallyConnectedPins (property)
  <chip>.externallyConnectedPins (property)
  <chip>.noConnect (property) — Pins intentionally left unconnected
  <chip>.connections (property)
  <chip>.spiceModel (property)
  <chip>.internalCircuit (property) — Functional components contained inside this physical chip package, wrapped in…
<pinout> (interface) [lines 317-359] [17 members] [category: Components] — JSX element <pinout> with PinoutProps, required name
  <pinout>.pinLabels (property)
  <pinout>.showPinAliases (property) — Whether to show pin aliases in the schematic
  <pinout>.pcbPinLabels (property) — Labels for PCB pins
  <pinout>.schPinArrangement (property)
  <pinout>.pinCompatibleVariants (property)
  <pinout>.schPinStyle (property)
  <pinout>.schWidth (property)
  <pinout>.schHeight (property)
  <pinout>.noSchematicRepresentation (property)
  <pinout>.schShowInternalCircuit (property) — Whether to show the components from `internalCircuit` in the schematic
  <pinout>.schCombineSameNamedPins (property) — Group the displayed pin numbers of internally connected pins on…
  <pinout>.internallyConnectedPins (property)
  <pinout>.externallyConnectedPins (property)
  <pinout>.noConnect (property) — Pins intentionally left unconnected
  <pinout>.connections (property)
  <pinout>.spiceModel (property)
  <pinout>.internalCircuit (property) — Functional components contained inside this physical chip package, wrapped in…
<powersource> (interface) [lines 361-365] [1 members] [category: Components] — JSX element <powersource> with PowerSourceProps, required name, voltage
  <powersource>.voltage (property)
<opamp> (interface) [lines 367-371] [1 members] [category: Components] — JSX element <opamp> with OpAmpProps, required name
  <opamp>.connections (property)
<component> (interface) [lines 373-375] [category: Components] — JSX element <component> with ComponentProps, required name
<crystal> (interface) [lines 377-392] [6 members] [category: Components] — JSX element <crystal> with CrystalProps, required frequency, loadCapacitance, name
  <crystal>.frequency (property)
  <crystal>.loadCapacitance (property)
  <crystal>.maxTraceLength (property) — Maximum allowed PCB trace length between the crystal and its…
  <crystal>.pinVariant (property)
  <crystal>.schOrientation (property)
  <crystal>.connections (property)
<battery> (interface) [lines 394-406] [5 members] [category: Components] — JSX element <battery> with BatteryProps, required name
  <battery>.capacity (property)
  <battery>.voltage (property)
  <battery>.standard (property)
  <battery>.schOrientation (property)
  <battery>.connections (property)
<connector> (interface) [lines 408-456] [19 members] [category: Components] — JSX element <connector> with ConnectorProps, required name
  <connector>.standard (property) — Connector interface or product family, e.g
  <connector>.pinCount (property) — Number of electrical circuits in the connector
  <connector>.pinLabels (property)
  <connector>.showPinAliases (property) — Whether to show pin aliases in the schematic
  <connector>.pcbPinLabels (property) — Labels for PCB pins
  <connector>.schPinArrangement (property)
  <connector>.pinCompatibleVariants (property)
  <connector>.schPinStyle (property)
  <connector>.schWidth (property)
  <connector>.schHeight (property)
  <connector>.noSchematicRepresentation (property)
  <connector>.schShowInternalCircuit (property) — Whether to show the components from `internalCircuit` in the schematic
  <connector>.schCombineSameNamedPins (property) — Group the displayed pin numbers of internally connected pins on…
  <connector>.internallyConnectedPins (property)
  <connector>.externallyConnectedPins (property)
  <connector>.noConnect (property) — Pins intentionally left unconnected
  <connector>.connections (property)
  <connector>.spiceModel (property)
  <connector>.internalCircuit (property) — Functional components contained inside this physical chip package, wrapped in…
<pinheader> (interface) [lines 458-520] [20 members] [category: Components] — JSX element <pinheader> with PinHeaderProps, required pinCount, name
  <pinheader>.pinCount (property) — Number of pins in the header
  <pinheader>.pitch (property) — Distance between pins
  <pinheader>.schFacingDirection (property) — Schematic facing direction
  <pinheader>.gender (property) — Whether the header is male or female
  <pinheader>.connectsFromAbove (property) — Mount the header on the top of the board, so…
  <pinheader>.connectsFromBelow (property) — Mount the header on the underside of the board, so…
  <pinheader>.showSilkscreenPinLabels (property) — Whether to show pin labels in silkscreen
  <pinheader>.pcbPinLabels (property) — Labels for PCB pins
  <pinheader>.doubleRow (property) — Whether the header has two rows of pins
  <pinheader>.rightAngle (property) — If true, the header is a right-angle style connector
  <pinheader>.pcbOrientation (property) — Orientation of the header on the PCB
  <pinheader>.holeDiameter (property) — Diameter of the through-hole for each pin
  <pinheader>.platedDiameter (property) — Diameter of the plated area around each hole
  <pinheader>.pinLabels (property) — Labels for each pin
  <pinheader>.connections (property) — Connections to other components
  <pinheader>.facingDirection (property) — Direction the header is facing
  <pinheader>.schPinArrangement (property) — Pin arrangement in schematic view
  <pinheader>.schPinStyle (property) — Schematic pin style (margins, etc)
  <pinheader>.schWidth (property) — Schematic width
  <pinheader>.schHeight (property) — Schematic height
<resonator> (interface) [lines 522-530] [3 members] [category: Components] — JSX element <resonator> with ResonatorProps, required frequency, loadCapacitance, name
  <resonator>.frequency (property)
  <resonator>.loadCapacitance (property)
  <resonator>.pinVariant (property)
<transistor> (interface) [lines 532-541] [3 members] [category: Components] — JSX element <transistor> with TransistorProps, required type, name
  <transistor>.type (property)
  <transistor>.pinLabels (property) — Physical package pins mapped to semantic terminal names (and optional…
  <transistor>.connections (property)
<switch> (interface) [lines 543-574] [14 members] [category: Components] — JSX element <switch> with SwitchProps, required name
  <switch>.type (property)
  <switch>.pinLabels (property)
  <switch>.noConnect (property) — Pin names or aliases intentionally left unconnected
  <switch>.isNormallyClosed (property)
  <switch>.spdt (property)
  <switch>.spst (property)
  <switch>.dpst (property)
  <switch>.dpdt (property)
  <switch>.simSwitchFrequency (property)
  <switch>.simCloseAt (property)
  <switch>.simOpenAt (property)
  <switch>.simStartClosed (property)
  <switch>.simStartOpen (property)
  <switch>.connections (property)
<mosfet> (interface) [lines 576-596] [7 members] [category: Components] — JSX element <mosfet> with MosfetProps, required channelType, mosfetMode, name
  <mosfet>.channelType (property)
  <mosfet>.mosfetMode (property)
  <mosfet>.symbolDrainSide (property) — The side of the schematic symbol where the drain port…
  <mosfet>.symbolSourceSide (property) — The side of the schematic symbol where the source port…
  <mosfet>.symbolGateSide (property) — The side of the schematic symbol where the gate port…
  <mosfet>.pinLabels (property) — Physical package pins mapped to terminal names
  <mosfet>.connections (property)
<testpoint> (interface) [lines 598-620] [7 members] [category: Components] — JSX element <testpoint> with TestpointProps, required name
  <testpoint>.footprintVariant (property) — The footprint variant of the testpoint either a surface pad…
  <testpoint>.padShape (property) — The shape of the pad if using a pad variant
  <testpoint>.padDiameter (property) — Diameter of the copper pad (applies to both SMD pads…
  <testpoint>.holeDiameter (property) — Diameter of the hole if using a through-hole testpoint
  <testpoint>.width (property) — Width of the pad when padShape is rect
  <testpoint>.height (property) — Height of the pad when padShape is rect
  <testpoint>.connections (property)
<voltagesource> (interface) [lines 622-654] [14 members] [category: Components] — JSX element <voltagesource> with VoltageSourceProps, required name
  <voltagesource>.voltage (property)
  <voltagesource>.frequency (property)
  <voltagesource>.peakToPeakVoltage (property)
  <voltagesource>.waveShape (property)
  <voltagesource>.phase (property)
  <voltagesource>.dutyCycle (property)
  <voltagesource>.pulseDelay (property)
  <voltagesource>.riseTime (property)
  <voltagesource>.fallTime (property)
  <voltagesource>.pulseWidth (property)
  <voltagesource>.period (property)
  <voltagesource>.acMagnitude (property) — Small-signal AC magnitude
  <voltagesource>.acPhase (property) — Small-signal AC phase
  <voltagesource>.connections (property)
<currentsource> (interface) [lines 656-678] [9 members] [category: Components] — JSX element <currentsource> with CurrentSourceProps, required name
  <currentsource>.current (property)
  <currentsource>.frequency (property)
  <currentsource>.peakToPeakCurrent (property)
  <currentsource>.waveShape (property)
  <currentsource>.phase (property)
  <currentsource>.dutyCycle (property)
  <currentsource>.acMagnitude (property) — Small-signal AC magnitude
  <currentsource>.acPhase (property) — Small-signal AC phase
  <currentsource>.connections (property)
<ammeter> (interface) [lines 680-694] [6 members] [category: Components] — JSX element <ammeter> with AmmeterProps, required connections, name
  <ammeter>.connections (property)
  <ammeter>.color (property)
  <ammeter>.graphDisplayName (property)
  <ammeter>.graphCenter (property)
  <ammeter>.graphVerticalOffset (property)
  <ammeter>.graphCurrentPerDiv (property)
<voltageprobe> (interface) [lines 696-712] [7 members] [category: Components] — JSX element <voltageprobe> with VoltageProbeProps, required connectsTo
  <voltageprobe>.connectsTo (property)
  <voltageprobe>.referenceTo (property)
  <voltageprobe>.color (property)
  <voltageprobe>.graphDisplayName (property)
  <voltageprobe>.graphCenter (property)
  <voltageprobe>.graphVerticalOffset (property)
  <voltageprobe>.graphVoltagePerDiv (property)
<fiducial> (interface) [lines 714-720] [2 members] [category: Components] — JSX element <fiducial> with FiducialProps, required padDiameter, name
  <fiducial>.soldermaskPullback (property)
  <fiducial>.padDiameter (property)
<bug> (interface) [lines 722-724] [category: Components] — Same props as <chip>

## Boards, groups and layout — `api-boards-groups-and-layout.md`

<board> (interface) [lines 5-89] [30 members] [category: Boards, groups and layout] — JSX element <board> with BoardProps
  <board>.title (property)
  <board>.mountedTo (property) — e.g
  <board>.mountGap (property) — Clearance from the mounting face, e.g
  <board>.mountRotationAnchor (property) — e.g
  <board>.mountRotation (property) — e.g
  <board>.mountOrientation (property) — e.g
  <board>.fabricatorPreset (property) — Fabricator preset, preserved as supplied
  <board>.material (property)
  <board>.layers (property) — Number of layers for the PCB
  <board>.allowBlindAndBuriedVias (property) — Whether the autorouter may generate blind and buried vias
  <board>.routeRemaining (property) — Whether to route remaining unrouted connections after explicit routing phases
  <board>.defaultViaTenting (property)
  <board>.borderRadius (property)
  <board>.thickness (property)
  <board>.boardAnchorPosition (property)
  <board>.anchorAlignment (property)
  <board>.boardAnchorAlignment (property)
  <board>.solderMaskColor (property) — Color applied to both top and bottom solder masks
  <board>.topSolderMaskColor (property) — Color of the top solder mask
  <board>.bottomSolderMaskColor (property) — Color of the bottom solder mask
  <board>.silkscreenColor (property) — Color applied to both top and bottom silkscreens
  <board>.topSilkscreenColor (property) — Color of the top silkscreen
  <board>.bottomSilkscreenColor (property) — Color of the bottom silkscreen
  <board>.doubleSidedAssembly (property) — Whether the board should be assembled on both sides
  <board>.isViaInPadAllowed (property) — Whether vias may be placed inside PCB pads
  <board>.automaticPoursEnabled (property) — Whether implicit copper pours should be generated automatically
  <board>.enableViaStitching (property) — Whether to stitch copper pours on the same net across…
  <board>.viaStitchPitch (property) — Positive center-to-center stitching via spacing in millimeters or a unit…
  <board>.schematicDisabled (property) — Whether this board should be omitted from the schematic view
  <board>.defaultSolderPasteMargin (property) — Solder paste margin per side, in mm or a unit…
<drccheck> (interface) [lines 91-97] [2 members] [category: Boards, groups and layout] — JSX element <drccheck> with DrcCheckProps, required checkFn
  <drccheck>.name (property)
  <drccheck>.checkFn (property)
<mountedboard> (interface) [lines 99-130] [12 members] [category: Boards, groups and layout] — JSX element <mountedboard> with MountedBoardProps
  <mountedboard>.boardToBoardDistance (property)
  <mountedboard>.mountOrientation (property)
  <mountedboard>.mpn (property) — Alias for manufacturerPartNumber
  <mountedboard>.mfn (property) — Alias for manufacturerPartNumber
  <mountedboard>.manufacturerPartNumber (property) — Manufacturer's part number
  <mountedboard>.pinLabels (property)
  <mountedboard>.showPinAliases (property) — Whether to show pin aliases in the schematic
  <mountedboard>.pcbPinLabels (property) — Labels for PCB pins
  <mountedboard>.pinCompatibleVariants (property)
  <mountedboard>.noSchematicRepresentation (property)
  <mountedboard>.internallyConnectedPins (property)
  <mountedboard>.externallyConnectedPins (property)
<panel> (interface) [lines 132-187] [22 members] [category: Boards, groups and layout] — JSX element <panel> with PanelProps
  <panel>.anchorAlignment (property)
  <panel>.noSolderMask (property) — If true, prevent a solder mask from being applied to…
  <panel>.panelizationMethod (property) — Method used to separate boards in the panel
  <panel>.boardGap (property) — Gap between boards in a panel
  <panel>.row (property)
  <panel>.col (property)
  <panel>.cellWidth (property)
  <panel>.cellHeight (property)
  <panel>.tabWidth (property)
  <panel>.tabLength (property)
  <panel>.mouseBites (property)
  <panel>.vScore (property) — If true, the board-to-panel tabs are V-scored instead of perforated…
  <panel>.minWidth (property) — Minimum finished panel width, including edge padding
  <panel>.maxWidth (property) — Maximum finished panel width, including edge padding
  <panel>.minHeight (property) — Minimum finished panel height, including edge padding
  <panel>.maxHeight (property) — Maximum finished panel height, including edge padding
  <panel>.tabCountPerEdge (property) — Positive number of evenly spaced tabs per rectangular board edge
  <panel>.edgePadding (property)
  <panel>.edgePaddingLeft (property)
  <panel>.edgePaddingRight (property)
  <panel>.edgePaddingTop (property)
  <panel>.edgePaddingBottom (property)
<subpanel> (interface) [lines 189-244] [22 members] [category: Boards, groups and layout] — JSX element <subpanel> with SubpanelProps
  <subpanel>.anchorAlignment (property)
  <subpanel>.noSolderMask (property) — If true, prevent a solder mask from being applied to…
  <subpanel>.panelizationMethod (property) — Method used to separate boards in the panel
  <subpanel>.boardGap (property) — Gap between boards in a panel
  <subpanel>.row (property)
  <subpanel>.col (property)
  <subpanel>.cellWidth (property)
  <subpanel>.cellHeight (property)
  <subpanel>.tabWidth (property)
  <subpanel>.tabLength (property)
  <subpanel>.mouseBites (property)
  <subpanel>.vScore (property) — If true, the board-to-panel tabs are V-scored instead of perforated…
  <subpanel>.minWidth (property) — Minimum finished panel width, including edge padding
  <subpanel>.maxWidth (property) — Maximum finished panel width, including edge padding
  <subpanel>.minHeight (property) — Minimum finished panel height, including edge padding
  <subpanel>.maxHeight (property) — Maximum finished panel height, including edge padding
  <subpanel>.tabCountPerEdge (property) — Positive number of evenly spaced tabs per rectangular board edge
  <subpanel>.edgePadding (property)
  <subpanel>.edgePaddingLeft (property)
  <subpanel>.edgePaddingRight (property)
  <subpanel>.edgePaddingTop (property)
  <subpanel>.edgePaddingBottom (property)
<group> (interface) [lines 246-250] [1 members] [category: Boards, groups and layout] — JSX element <group> with GroupProps
  <group>.subcircuit (property)
<breakout> (interface) [lines 252-272] [6 members] [category: Boards, groups and layout] — JSX element <breakout> with BreakoutProps
  <breakout>.pcbTracePaths (property) — Saved port-to-exit wire/via routes in the fanout's local PCB frame
  <breakout>.fanoutMargin (property) — Minimum clearance between this fanout boundary and another fanout boundary
  <breakout>.busFanoutDirections (property) — Fanout direction and boundary position for each named bus
  <breakout>.fanoutBoundaryPadding (property) — Padding between the union of the fanout source pads and…
  <breakout>.fanoutRoutingLayers (property) — Copper layers available to boundary-terminated fanout buses
  <breakout>.fanoutPourNetMap (property) — Maps copper layers to the net or nets poured on…
<breakoutpoint> (interface) [lines 274-278] [1 members] [category: Boards, groups and layout] — JSX element <breakoutpoint> with BreakoutPointProps, required connection
  <breakoutpoint>.connection (property)
<autoroutingphase> (interface) [lines 280-355] [30 members] [category: Boards, groups and layout] — JSX element <autoroutingphase> with AutoroutingPhaseProps
  <autoroutingphase>.name (property)
  <autoroutingphase>.autorouter (property)
  <autoroutingphase>.algorithmFn (property) — Custom async routing function accepting simple route JSON and returning…
  <autoroutingphase>.preflightRoutingCheckPolicy (property)
  <autoroutingphase>.phaseIndex (property)
  <autoroutingphase>.pcbTracePaths (property) — Saved PCB wire/via routes using the same format as fanout…
  <autoroutingphase>.region (property)
  <autoroutingphase>.connection (property)
  <autoroutingphase>.connections (property)
  <autoroutingphase>.reroute (property)
  <autoroutingphase>.addTestPoints (property) — Select the test-point autorouter
  <autoroutingphase>.testPointLayer (property) — Test-point layer
  <autoroutingphase>.testPointDiameter (property) — Probe pad diameter, mm or unit string
  <autoroutingphase>.testPointClearance (property) — Copper edge clearance, mm or unit string
  <autoroutingphase>.testPointMinProbeSpacing (property) — Minimum probe center spacing, mm or unit string
  <autoroutingphase>.testPointMaxDetour (property) — Maximum local trace detour, mm or unit string
  <autoroutingphase>.minTraceWidth (property)
  <autoroutingphase>.minViaHoleEdgeToViaHoleEdgeClearance (property)
  <autoroutingphase>.minPlatedHoleDrillEdgeToDrillEdgeClearance (property)
  <autoroutingphase>.minTraceToPadEdgeClearance (property)
  <autoroutingphase>.minTraceToHoleEdgeClearance (property) — Minimum trace copper edge to non-plated hole edge clearance
  <autoroutingphase>.minPadEdgeToPadEdgeClearance (property)
  <autoroutingphase>.minBoardEdgeClearance (property)
  <autoroutingphase>.minViaEdgeToPadEdgeClearance (property)
  <autoroutingphase>.minViaHoleDiameter (property)
  <autoroutingphase>.minViaPadDiameter (property)
  <autoroutingphase>.busFanoutDirections (property) — Fanout direction and boundary position for each named bus
  <autoroutingphase>.fanoutBoundaryPadding (property) — Padding between the union of the fanout source pads and…
  <autoroutingphase>.fanoutRoutingLayers (property) — Copper layers available to boundary-terminated fanout buses
  <autoroutingphase>.fanoutPourNetMap (property) — Maps copper layers to the net or nets poured on…
<constraint> (interface) [lines 357-390] [12 members] [category: Boards, groups and layout] — JSX element <constraint> with ConstraintProps
  <constraint>.pcb (property)
  <constraint>.xDist (property)
  <constraint>.left (property) — Selector for left component, e.g
  <constraint>.right (property) — Selector for right component, e.g
  <constraint>.edgeToEdge (property) — If true, the provided distance is the distance between the…
  <constraint>.centerToCenter (property) — If true, the provided distance is the distance between the…
  <constraint>.yDist (property)
  <constraint>.top (property) — Selector for top component, e.g
  <constraint>.bottom (property) — Selector for bottom component, e.g
  <constraint>.sameY (property)
  <constraint>.for (property) — Selector for components, e.g
  <constraint>.sameX (property)
<constrainedlayout> (interface) [lines 392-400] [3 members] [category: Boards, groups and layout] — JSX element <constrainedlayout> with ConstrainedLayoutProps
  <constrainedlayout>.name (property)
  <constrainedlayout>.pcbOnly (property)
  <constrainedlayout>.schOnly (property)
<subcircuit> (interface) [lines 402-483] [33 members] [category: Boards, groups and layout] — JSX element <subcircuit> with SubcircuitGroupProps
  <subcircuit>.defaultSchematicLengthUnit (property) — Default unit for bare schX and schY coordinates
  <subcircuit>.manualEdits (property)
  <subcircuit>.routingDisabled (property)
  <subcircuit>.placementDrcChecksDisabled (property) — Skip the PCB placement design rule checks for this subcircuit
  <subcircuit>.bomDisabled (property)
  <subcircuit>.defaultTraceWidth (property)
  <subcircuit>.pcbRouteCache (property)
  <subcircuit>.autorouter (property)
  <subcircuit>.preflightRoutingCheckPolicy (property)
  <subcircuit>.autorouterEffortLevel (property)
  <subcircuit>.autorouterVersion (property) — Selects the local autorouting pipeline
  <subcircuit>.circuitJson (property) — Serialized circuit JSON describing a precompiled subcircuit
  <subcircuit>.exposedNets (property) — Nets from this subcircuit that should be exposed to parent…
  <subcircuit>.exposeNets (property) — If true, all nets defined within this subcircuit are exposed…
  <subcircuit>.schAutoLayoutEnabled (property) — If true, we'll automatically layout the schematic for this group
  <subcircuit>.schTraceAutoLabelEnabled (property) — If true, net labels will automatically be created for complex…
  <subcircuit>.schMaxTraceDistance (property) — Maximum length a trace can span on the schematic
  <subcircuit>.partsEngine (property)
  <subcircuit>.square (property) — When autosizing, the board will be made square
  <subcircuit>.emptyArea (property) — Desired empty area of the board e.g
  <subcircuit>.filledArea (property) — Desired filled area of the board e.g
  <subcircuit>.outline (property)
  <subcircuit>.outlineOffsetX (property)
  <subcircuit>.outlineOffsetY (property)
  <subcircuit>.minViaHoleEdgeToViaHoleEdgeClearance (property)
  <subcircuit>.minPlatedHoleDrillEdgeToDrillEdgeClearance (property)
  <subcircuit>.minTraceToPadEdgeClearance (property)
  <subcircuit>.minTraceToHoleEdgeClearance (property) — Minimum trace copper edge to non-plated hole edge clearance
  <subcircuit>.minPadEdgeToPadEdgeClearance (property)
  <subcircuit>.minBoardEdgeClearance (property)
  <subcircuit>.minViaEdgeToPadEdgeClearance (property)
  <subcircuit>.minViaHoleDiameter (property)
  <subcircuit>.minViaPadDiameter (property)
<fanout> (interface) [lines 485-487] [category: Boards, groups and layout] — Same props as <breakout>
<fanoutpoint> (interface) [lines 489-491] [category: Boards, groups and layout] — Same props as <breakoutpoint>

## PCB, footprint and CAD primitives — `api-pcb-footprint-and-cad-primitives.md`

<paneltab> (interface) [lines 5-28] [7 members] [category: PCB, footprint and CAD primitives] — JSX element <paneltab> with PanelTabProps, required boardEdge
  <paneltab>.boardName (property) — Stable board name
  <paneltab>.boardEdge (property) — Board edge the tab bridges to the panel
  <paneltab>.centerOffsetFromBoardTopEdge (property) — Left or right edge tab
  <paneltab>.centerOffsetFromBoardBottomEdge (property) — Left or right edge tab
  <paneltab>.centerOffsetFromBoardLeftEdge (property) — Top or bottom edge tab
  <paneltab>.centerOffsetFromBoardRightEdge (property) — Top or bottom edge tab
  <paneltab>.tabWidth (property) — Width of this tab along the board edge
<paneltabkeepout> (interface) [lines 30-43] [4 members] [category: PCB, footprint and CAD primitives] — JSX element <paneltabkeepout> with PanelTabKeepoutProps, required boardEdge, from, to
  <paneltabkeepout>.boardName (property) — Stable board name
  <paneltabkeepout>.boardEdge (property)
  <paneltabkeepout>.from (property) — Inclusive start in edge-local mm
  <paneltabkeepout>.to (property) — Inclusive end in the same edge coordinates
<toolingrail> (interface) [lines 45-50] [1 members] [category: PCB, footprint and CAD primitives] — JSX element <toolingrail> with ToolingrailProps, required panelSide, width
  <toolingrail>.panelSide (property) — Panel edge carrying the rail
<via> (interface) [lines 52-72] [9 members] [category: PCB, footprint and CAD primitives] — JSX element <via> with ViaProps
  <via>.name (property)
  <via>.fromLayer (property)
  <via>.toLayer (property)
  <via>.layers (property)
  <via>.holeDiameter (property)
  <via>.outerDiameter (property)
  <via>.connectsTo (property)
  <via>.netIsAssignable (property)
  <via>.tented (property)
<smtpad> (interface) [lines 74-123] [18 members] [category: PCB, footprint and CAD primitives] — JSX element <smtpad> with SmtPadProps, required shape
  <smtpad>.name (property)
  <smtpad>.shape (property)
  <smtpad>.width (property) — Only with shape "rect"|"rotated_rect"|"pill"|"rotated_pill"
  <smtpad>.height (property) — Only with shape "rect"|"rotated_rect"|"pill"|"rotated_pill"
  <smtpad>.rectBorderRadius (property) — Only with shape "rect"
  <smtpad>.cornerRadius (property) — Only with shape "rect"|"rotated_rect"
  <smtpad>.portHints (property)
  <smtpad>.coveredWithSolderMask (property)
  <smtpad>.solderMaskMargin (property)
  <smtpad>.solderMaskMarginLeft (property) — Only with shape "rect"|"rotated_rect"
  <smtpad>.solderMaskMarginRight (property) — Only with shape "rect"|"rotated_rect"
  <smtpad>.solderMaskMarginTop (property) — Only with shape "rect"|"rotated_rect"
  <smtpad>.solderMaskMarginBottom (property) — Only with shape "rect"|"rotated_rect"
  <smtpad>.noSolderPaste (property)
  <smtpad>.solderPasteMargin (property)
  <smtpad>.radius (property) — Only with shape "circle"|"pill"|"rotated_pill"
  <smtpad>.ccwRotation (property) — Only with shape "rotated_rect"|"rotated_pill"
  <smtpad>.points (property) — Only with shape "polygon"
<solderpaste> (interface) [lines 125-141] [5 members] [category: PCB, footprint and CAD primitives] — JSX element <solderpaste> with SolderPasteProps & Attributes, required shape
  <solderpaste>.shape (property)
  <solderpaste>.width (property) — Only with shape "rect"|"pill"
  <solderpaste>.height (property) — Only with shape "rect"|"pill"
  <solderpaste>.cornerRadius (property) — Only with shape "rect"
  <solderpaste>.radius (property) — Only with shape "circle"|"pill"
<platedhole> (interface) [lines 143-205] [22 members] [category: PCB, footprint and CAD primitives] — JSX element <platedhole> with PlatedHoleProps, required shape
  <platedhole>.name (property)
  <platedhole>.connectsTo (property)
  <platedhole>.shape (property)
  <platedhole>.holeDiameter (property) — Only with shape "circle"|"circular_hole_with_rect_pad"|"hole_with_polygon_pad", required with shape "circle"|"circular_hole_with_rect_pad"
  <platedhole>.outerDiameter (property) — Only with shape "circle"
  <platedhole>.padDiameter (property) — Only with shape "circle"
  <platedhole>.portHints (property)
  <platedhole>.solderMaskMargin (property)
  <platedhole>.coveredWithSolderMask (property)
  <platedhole>.outerWidth (property) — Only with shape "oval"|"pill"
  <platedhole>.outerHeight (property) — Only with shape "oval"|"pill"
  <platedhole>.holeWidth (property) — Only with shape "oval"|"pill"|"pill_hole_with_rect_pad"|"hole_with_polygon_pad", required with shape "oval"|"pill"|"pill_hole_with_rect_pad"
  <platedhole>.holeHeight (property) — Only with shape "oval"|"pill"|"pill_hole_with_rect_pad"|"hole_with_polygon_pad", required with shape "oval"|"pill"|"pill_hole_with_rect_pad"
  <platedhole>.rectPad (property) — Only with shape "pill"
  <platedhole>.holeOffsetX (property) — Only with shape "pill"|"circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"|"hole_with_polygon_pad", required with shape "hole_with_polygon_pad"
  <platedhole>.holeOffsetY (property) — Only with shape "pill"|"circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"|"hole_with_polygon_pad", required with shape "hole_with_polygon_pad"
  <platedhole>.rectPadWidth (property) — Only with shape "circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"
  <platedhole>.rectPadHeight (property) — Only with shape "circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"
  <platedhole>.rectBorderRadius (property) — Only with shape "circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"
  <platedhole>.holeShape (property) — Only with shape "circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"|"hole_with_polygon_pad", required with shape "hole_with_polygon_pad"
  <platedhole>.padShape (property) — Only with shape "circular_hole_with_rect_pad"|"pill_hole_with_rect_pad"
  <platedhole>.padOutline (property) — Only with shape "hole_with_polygon_pad"
<keepout> (interface) [lines 207-230] [9 members] [category: PCB, footprint and CAD primitives] — JSX element <keepout> with PcbKeepoutProps, required shape
  <keepout>.shape (property)
  <keepout>.radius (property) — Only with shape "circle"
  <keepout>.layers (property)
  <keepout>.warningOnly (property)
  <keepout>.allowTraces (property)
  <keepout>.allowPlacements (property)
  <keepout>.excludeRefs (property)
  <keepout>.width (property) — Only with shape "rect"
  <keepout>.height (property) — Only with shape "rect"
<hole> (interface) [lines 232-255] [8 members] [category: PCB, footprint and CAD primitives] — JSX element <hole> with HoleProps
  <hole>.name (property)
  <hole>.shape (property) — Required with shape "pill"|"oval"|"rect"
  <hole>.diameter (property) — Only with shape "circle"
  <hole>.radius (property) — Only with shape "circle"
  <hole>.solderMaskMargin (property)
  <hole>.coveredWithSolderMask (property)
  <hole>.width (property) — Only with shape "pill"|"oval"|"rect"
  <hole>.height (property) — Only with shape "pill"|"oval"|"rect"
<cadmodel> (interface) [lines 257-305] [22 members] [category: PCB, footprint and CAD primitives] — JSX element <cadmodel> with Exclude<CadModelPropsInput, null | string>
  <cadmodel>.size (property)
  <cadmodel>.rotationOffset (property)
  <cadmodel>.positionOffset (property)
  <cadmodel>.modelOriginPosition (property)
  <cadmodel>.modelBounds (property)
  <cadmodel>.modelUnitToMmScale (property)
  <cadmodel>.modelBoardNormalDirection (property)
  <cadmodel>.pcbRotationOffset (property)
  <cadmodel>.zOffsetFromSurface (property)
  <cadmodel>.showAsTranslucentModel (property)
  <cadmodel>.stepUrl (property)
  <cadmodel>.model (property) — Exactly one of model or modelUrl is required
  <cadmodel>.pcbX (property)
  <cadmodel>.pcbY (property)
  <cadmodel>.pcbLeftEdgeX (property)
  <cadmodel>.pcbRightEdgeX (property)
  <cadmodel>.pcbTopEdgeY (property)
  <cadmodel>.pcbBottomEdgeY (property)
  <cadmodel>.pcbOffsetX (property)
  <cadmodel>.pcbOffsetY (property)
  <cadmodel>.modelUrl (property) — Exactly one of model or modelUrl is required
  <cadmodel>.pcbZ (property)
<cadassembly> (interface) [lines 307-314] [2 members] [category: PCB, footprint and CAD primitives] — JSX element <cadassembly> with CadAssemblyProps
  <cadassembly>.originalLayer (property) — The layer that the CAD assembly is designed for
  <cadassembly>.children (property)
<footprint> (interface) [lines 316-337] [7 members] [category: PCB, footprint and CAD primitives] — JSX element <footprint> with FootprintProps & {name?
  <footprint>.children (property)
  <footprint>.name (property)
  <footprint>.originalLayer (property) — The layer that the footprint is designed for
  <footprint>.circuitJson (property) — Serialized circuit JSON describing a precompiled footprint
  <footprint>.src (property) — Can be a footprint or kicad string
  <footprint>.insertionDirection (property) — Direction a cable or mating part is attached from, in…
  <footprint>.cutoutApertureDirection (property) — Direction the part's enclosure opening faces, named the same way…
<silkscreentext> (interface) [lines 339-363] [11 members] [category: PCB, footprint and CAD primitives] — JSX element <silkscreentext> with SilkscreenTextProps, required text
  <silkscreentext>.text (property)
  <silkscreentext>.fontSize (property)
  <silkscreentext>.anchorAlignment (property)
  <silkscreentext>.font (property)
  <silkscreentext>.layers (property)
  <silkscreentext>.isKnockout (property)
  <silkscreentext>.knockoutPadding (property)
  <silkscreentext>.knockoutPaddingLeft (property)
  <silkscreentext>.knockoutPaddingRight (property)
  <silkscreentext>.knockoutPaddingTop (property)
  <silkscreentext>.knockoutPaddingBottom (property)
<silkscreengraphic> (interface) [lines 365-376] [3 members] [category: PCB, footprint and CAD primitives] — JSX element <silkscreengraphic> with SilkscreenGraphicProps, required imageUrl, width, height
  <silkscreengraphic>.imageUrl (property) — URL or static-file import for the source image
  <silkscreengraphic>.width (property) — Width of the rendered silkscreen graphic on the PCB
  <silkscreengraphic>.height (property) — Height of the rendered silkscreen graphic on the PCB
<coppertext> (interface) [lines 378-394] [7 members] [category: PCB, footprint and CAD primitives] — JSX element <coppertext> with CopperTextProps, required text
  <coppertext>.text (property)
  <coppertext>.fontSize (property)
  <coppertext>.anchorAlignment (property)
  <coppertext>.font (property)
  <coppertext>.layers (property)
  <coppertext>.knockout (property)
  <coppertext>.mirrored (property)
<cutout> (interface) [lines 396-414] [6 members] [category: PCB, footprint and CAD primitives] — JSX element <cutout> with CutoutProps, required shape
  <cutout>.name (property)
  <cutout>.shape (property)
  <cutout>.width (property) — Only with shape "rect"
  <cutout>.height (property) — Only with shape "rect"
  <cutout>.radius (property) — Only with shape "circle"
  <cutout>.points (property) — Only with shape "polygon"
<silkscreenpath> (interface) [lines 416-450] [16 members] [category: PCB, footprint and CAD primitives] — JSX element <silkscreenpath> with SilkscreenPathProps, required route
  <silkscreenpath>.route (property)
  <silkscreenpath>.relative (property)
  <silkscreenpath>.layer (property)
  <silkscreenpath>.pcbPositionAnchor (property)
  <silkscreenpath>.pcbPositionMode (property)
  <silkscreenpath>.shouldBeOnEdgeOfBoard (property)
  <silkscreenpath>.pcbMarginTop (property)
  <silkscreenpath>.pcbMarginRight (property)
  <silkscreenpath>.pcbMarginBottom (property)
  <silkscreenpath>.pcbMarginLeft (property)
  <silkscreenpath>.pcbMarginX (property)
  <silkscreenpath>.pcbMarginY (property)
  <silkscreenpath>.pcbStyle (property)
  <silkscreenpath>.pcbSx (property)
  <silkscreenpath>.pcbRelative (property)
  <silkscreenpath>.strokeWidth (property)
<silkscreenline> (interface) [lines 452-500] [23 members] [category: PCB, footprint and CAD primitives] — JSX element <silkscreenline> with SilkscreenLineProps, required strokeWidth, x1, y1, x2,…
  <silkscreenline>.strokeWidth (property)
  <silkscreenline>.x1 (property)
  <silkscreenline>.y1 (property)
  <silkscreenline>.x2 (property)
  <silkscreenline>.y2 (property)
  <silkscreenline>.relative (property)
  <silkscreenline>.layer (property)
  <silkscreenline>.pcbLeftEdgeX (property)
  <silkscreenline>.pcbRightEdgeX (property)
  <silkscreenline>.pcbTopEdgeY (property)
  <silkscreenline>.pcbBottomEdgeY (property)
  <silkscreenline>.pcbPositionAnchor (property)
  <silkscreenline>.pcbPositionMode (property)
  <silkscreenline>.shouldBeOnEdgeOfBoard (property)
  <silkscreenline>.pcbMarginTop (property)
  <silkscreenline>.pcbMarginRight (property)
  <silkscreenline>.pcbMarginBottom (property)
  <silkscreenline>.pcbMarginLeft (property)
  <silkscreenline>.pcbMarginX (property)
  <silkscreenline>.pcbMarginY (property)
  <silkscreenline>.pcbStyle (property)
  <silkscreenline>.pcbSx (property)
  <silkscreenline>.pcbRelative (property)
<silkscreenrect> (interface) [lines 502-516] [6 members] [category: PCB, footprint and CAD primitives] — JSX element <silkscreenrect> with SilkscreenRectProps, required width, height
  <silkscreenrect>.width (property)
  <silkscreenrect>.height (property)
  <silkscreenrect>.cornerRadius (property)
  <silkscreenrect>.filled (property)
  <silkscreenrect>.strokeWidth (property)
  <silkscreenrect>.stroke (property)
<silkscreencircle> (interface) [lines 518-528] [4 members] [category: PCB, footprint and CAD primitives] — JSX element <silkscreencircle> with SilkscreenCircleProps, required radius
  <silkscreencircle>.radius (property)
  <silkscreencircle>.strokeWidth (property)
  <silkscreencircle>.isFilled (property)
  <silkscreencircle>.isOutline (property)
<courtyardcircle> (interface) [lines 530-534] [1 members] [category: PCB, footprint and CAD primitives] — JSX element <courtyardcircle> with CourtyardCircleProps, required radius
  <courtyardcircle>.radius (property)
<courtyardoutline> (interface) [lines 536-576] [19 members] [category: PCB, footprint and CAD primitives] — JSX element <courtyardoutline> with CourtyardOutlineProps, required outline
  <courtyardoutline>.outline (property)
  <courtyardoutline>.relative (property)
  <courtyardoutline>.layer (property)
  <courtyardoutline>.pcbPositionAnchor (property)
  <courtyardoutline>.pcbPositionMode (property)
  <courtyardoutline>.shouldBeOnEdgeOfBoard (property)
  <courtyardoutline>.pcbMarginTop (property)
  <courtyardoutline>.pcbMarginRight (property)
  <courtyardoutline>.pcbMarginBottom (property)
  <courtyardoutline>.pcbMarginLeft (property)
  <courtyardoutline>.pcbMarginX (property)
  <courtyardoutline>.pcbMarginY (property)
  <courtyardoutline>.pcbStyle (property)
  <courtyardoutline>.pcbSx (property)
  <courtyardoutline>.pcbRelative (property)
  <courtyardoutline>.color (property)
  <courtyardoutline>.strokeWidth (property)
  <courtyardoutline>.isStrokeDashed (property)
  <courtyardoutline>.isClosed (property)
<courtyardrect> (interface) [lines 578-594] [7 members] [category: PCB, footprint and CAD primitives] — JSX element <courtyardrect> with CourtyardRectProps, required width, height
  <courtyardrect>.width (property)
  <courtyardrect>.height (property)
  <courtyardrect>.color (property)
  <courtyardrect>.strokeWidth (property)
  <courtyardrect>.isFilled (property)
  <courtyardrect>.hasStroke (property)
  <courtyardrect>.isStrokeDashed (property)
<fabricationnoterect> (interface) [lines 596-614] [8 members] [category: PCB, footprint and CAD primitives] — JSX element <fabricationnoterect> with FabricationNoteRectProps, required width, height
  <fabricationnoterect>.width (property)
  <fabricationnoterect>.height (property)
  <fabricationnoterect>.color (property)
  <fabricationnoterect>.cornerRadius (property)
  <fabricationnoterect>.strokeWidth (property)
  <fabricationnoterect>.isFilled (property)
  <fabricationnoterect>.hasStroke (property)
  <fabricationnoterect>.isStrokeDashed (property)
<pcbbend> (interface) [lines 616-641] [9 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbbend> with PcbBendProps & Attributes, required x1, y1,…
  <pcbbend>.name (property)
  <pcbbend>.x1 (property) — Start/end of the bend-zone centerline in the parent PCB coordinate…
  <pcbbend>.y1 (property)
  <pcbbend>.x2 (property)
  <pcbbend>.y2 (property)
  <pcbbend>.bendAngle (property) — Signed degrees (or an angle string)
  <pcbbend>.bendRadius (property) — Positive neutral-surface radius, in mm or a distance string
  <pcbbend>.tearReliefRadius (property) — Radius of circular tear-relief cutouts centered at both bend endpoints…
  <pcbbend>.bendSide (property) — Moving side, looking from (x1, y1) toward (x2, y2) in…
<pcbstiffener> (interface) [lines 643-664] [8 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbstiffener> with PcbStiffenerProps & Attributes, required shape, thickness,…
  <pcbstiffener>.shape (property)
  <pcbstiffener>.width (property) — Required with shape "rect"
  <pcbstiffener>.height (property) — Required with shape "rect"
  <pcbstiffener>.thickness (property)
  <pcbstiffener>.material (property)
  <pcbstiffener>.name (property)
  <pcbstiffener>.outline (property) — Required with shape "polygon"
  <pcbstiffener>.adhesiveThickness (property)
<pcbsoldermaskopening> (interface) [lines 666-684] [6 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbsoldermaskopening> with PcbSoldermaskOpeningProps & Attributes, required shape, layer
  <pcbsoldermaskopening>.shape (property)
  <pcbsoldermaskopening>.width (property) — Required with shape "rect"
  <pcbsoldermaskopening>.height (property) — Required with shape "rect"
  <pcbsoldermaskopening>.radius (property) — Required with shape "circle"
  <pcbsoldermaskopening>.name (property)
  <pcbsoldermaskopening>.points (property) — Required with shape "polygon"
<pcbnoteline> (interface) [lines 686-732] [21 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbnoteline> with PcbNoteLineProps, required x1, y1, x2, y2
  <pcbnoteline>.x1 (property)
  <pcbnoteline>.y1 (property)
  <pcbnoteline>.x2 (property)
  <pcbnoteline>.y2 (property)
  <pcbnoteline>.strokeWidth (property)
  <pcbnoteline>.color (property)
  <pcbnoteline>.isDashed (property)
  <pcbnoteline>.pcbStyle (property)
  <pcbnoteline>.pcbPositionAnchor (property)
  <pcbnoteline>.pcbPositionMode (property)
  <pcbnoteline>.shouldBeOnEdgeOfBoard (property)
  <pcbnoteline>.pcbMarginTop (property)
  <pcbnoteline>.pcbMarginRight (property)
  <pcbnoteline>.pcbMarginBottom (property)
  <pcbnoteline>.pcbMarginLeft (property)
  <pcbnoteline>.pcbMarginX (property)
  <pcbnoteline>.pcbMarginY (property)
  <pcbnoteline>.pcbSx (property)
  <pcbnoteline>.layer (property)
  <pcbnoteline>.relative (property) — If true, both pcb and schematic coordinates will be interpreted…
  <pcbnoteline>.pcbRelative (property) — If true, pcbX/pcbY will be interpreted relative to the parent…
<pcbnoterect> (interface) [lines 734-752] [8 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbnoterect> with PcbNoteRectProps, required width, height
  <pcbnoterect>.width (property)
  <pcbnoterect>.height (property)
  <pcbnoterect>.strokeWidth (property)
  <pcbnoterect>.isFilled (property)
  <pcbnoterect>.hasStroke (property)
  <pcbnoterect>.isStrokeDashed (property)
  <pcbnoterect>.color (property)
  <pcbnoterect>.cornerRadius (property)
<pcbnotetext> (interface) [lines 754-766] [5 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbnotetext> with PcbNoteTextProps, required text
  <pcbnotetext>.text (property)
  <pcbnotetext>.anchorAlignment (property)
  <pcbnotetext>.font (property)
  <pcbnotetext>.fontSize (property)
  <pcbnotetext>.color (property)
<pcbnotepath> (interface) [lines 768-806] [17 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbnotepath> with PcbNotePathProps, required route
  <pcbnotepath>.route (property)
  <pcbnotepath>.strokeWidth (property)
  <pcbnotepath>.color (property)
  <pcbnotepath>.pcbStyle (property)
  <pcbnotepath>.pcbPositionAnchor (property)
  <pcbnotepath>.pcbPositionMode (property)
  <pcbnotepath>.shouldBeOnEdgeOfBoard (property)
  <pcbnotepath>.pcbMarginTop (property)
  <pcbnotepath>.pcbMarginRight (property)
  <pcbnotepath>.pcbMarginBottom (property)
  <pcbnotepath>.pcbMarginLeft (property)
  <pcbnotepath>.pcbMarginX (property)
  <pcbnotepath>.pcbMarginY (property)
  <pcbnotepath>.pcbSx (property)
  <pcbnotepath>.layer (property)
  <pcbnotepath>.relative (property) — If true, both pcb and schematic coordinates will be interpreted…
  <pcbnotepath>.pcbRelative (property) — If true, pcbX/pcbY will be interpreted relative to the parent…
<pcbnotedimension> (interface) [lines 808-868] [27 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbnotedimension> with PcbNoteDimensionProps, required from, to
  <pcbnotedimension>.from (property)
  <pcbnotedimension>.to (property)
  <pcbnotedimension>.text (property)
  <pcbnotedimension>.offset (property) — Offset distance in mm, or a unit-bearing string
  <pcbnotedimension>.offsetDirection (property) — Unitless direction in footprint-local coordinates (+X right, +Y up)
  <pcbnotedimension>.font (property)
  <pcbnotedimension>.fontSize (property)
  <pcbnotedimension>.color (property)
  <pcbnotedimension>.arrowSize (property)
  <pcbnotedimension>.units (property)
  <pcbnotedimension>.outerEdgeToEdge (property)
  <pcbnotedimension>.centerToCenter (property)
  <pcbnotedimension>.innerEdgeToEdge (property)
  <pcbnotedimension>.pcbStyle (property)
  <pcbnotedimension>.pcbPositionAnchor (property)
  <pcbnotedimension>.pcbPositionMode (property)
  <pcbnotedimension>.shouldBeOnEdgeOfBoard (property)
  <pcbnotedimension>.pcbMarginTop (property)
  <pcbnotedimension>.pcbMarginRight (property)
  <pcbnotedimension>.pcbMarginBottom (property)
  <pcbnotedimension>.pcbMarginLeft (property)
  <pcbnotedimension>.pcbMarginX (property)
  <pcbnotedimension>.pcbMarginY (property)
  <pcbnotedimension>.pcbSx (property)
  <pcbnotedimension>.layer (property)
  <pcbnotedimension>.relative (property) — If true, both pcb and schematic coordinates will be interpreted…
  <pcbnotedimension>.pcbRelative (property) — If true, pcbX/pcbY will be interpreted relative to the parent…
<fabricationnotetext> (interface) [lines 870-882] [5 members] [category: PCB, footprint and CAD primitives] — JSX element <fabricationnotetext> with FabricationNoteTextProps, required text
  <fabricationnotetext>.text (property)
  <fabricationnotetext>.anchorAlignment (property)
  <fabricationnotetext>.font (property)
  <fabricationnotetext>.fontSize (property)
  <fabricationnotetext>.color (property)
<fabricationnotepath> (interface) [lines 884-924] [19 members] [category: PCB, footprint and CAD primitives] — JSX element <fabricationnotepath> with FabricationNotePathProps, required route
  <fabricationnotepath>.route (property)
  <fabricationnotepath>.relative (property)
  <fabricationnotepath>.layer (property)
  <fabricationnotepath>.pcbPositionAnchor (property)
  <fabricationnotepath>.pcbPositionMode (property)
  <fabricationnotepath>.shouldBeOnEdgeOfBoard (property)
  <fabricationnotepath>.pcbMarginTop (property)
  <fabricationnotepath>.pcbMarginRight (property)
  <fabricationnotepath>.pcbMarginBottom (property)
  <fabricationnotepath>.pcbMarginLeft (property)
  <fabricationnotepath>.pcbMarginX (property)
  <fabricationnotepath>.pcbMarginY (property)
  <fabricationnotepath>.pcbStyle (property)
  <fabricationnotepath>.pcbSx (property)
  <fabricationnotepath>.pcbRelative (property)
  <fabricationnotepath>.color (property)
  <fabricationnotepath>.strokeWidth (property)
  <fabricationnotepath>.isFilled (property)
  <fabricationnotepath>.hasStroke (property)
<fabricationnotedimension> (interface) [lines 926-986] [27 members] [category: PCB, footprint and CAD primitives] — JSX element <fabricationnotedimension> with FabricationNoteDimensionProps, required from, to
  <fabricationnotedimension>.from (property)
  <fabricationnotedimension>.to (property)
  <fabricationnotedimension>.text (property)
  <fabricationnotedimension>.offset (property) — Offset distance in mm, or a unit-bearing string
  <fabricationnotedimension>.offsetDirection (property) — Unitless direction in footprint-local coordinates (+X right, +Y up)
  <fabricationnotedimension>.font (property)
  <fabricationnotedimension>.fontSize (property)
  <fabricationnotedimension>.color (property)
  <fabricationnotedimension>.arrowSize (property)
  <fabricationnotedimension>.units (property)
  <fabricationnotedimension>.outerEdgeToEdge (property)
  <fabricationnotedimension>.centerToCenter (property)
  <fabricationnotedimension>.innerEdgeToEdge (property)
  <fabricationnotedimension>.pcbStyle (property)
  <fabricationnotedimension>.pcbPositionAnchor (property)
  <fabricationnotedimension>.pcbPositionMode (property)
  <fabricationnotedimension>.shouldBeOnEdgeOfBoard (property)
  <fabricationnotedimension>.pcbMarginTop (property)
  <fabricationnotedimension>.pcbMarginRight (property)
  <fabricationnotedimension>.pcbMarginBottom (property)
  <fabricationnotedimension>.pcbMarginLeft (property)
  <fabricationnotedimension>.pcbMarginX (property)
  <fabricationnotedimension>.pcbMarginY (property)
  <fabricationnotedimension>.pcbSx (property)
  <fabricationnotedimension>.layer (property)
  <fabricationnotedimension>.relative (property) — If true, both pcb and schematic coordinates will be interpreted…
  <fabricationnotedimension>.pcbRelative (property) — If true, pcbX/pcbY will be interpreted relative to the parent…
<copperpour> (interface) [lines 988-1024] [15 members] [category: PCB, footprint and CAD primitives] — JSX element <copperpour> with CopperPourProps, required layer, connectsTo
  <copperpour>.name (property)
  <copperpour>.layer (property)
  <copperpour>.connectsTo (property)
  <copperpour>.crosshatch (property) — Fill with a 45-degree crosshatch (defaults
  <copperpour>.crosshatchPitch (property) — Repeat spacing perpendicular to the hatch strips
  <copperpour>.crosshatchWidth (property) — Copper strip width, also used for the solid rim
  <copperpour>.unbroken (property) — Reserves the pour region during autorouting so unrelated traces do…
  <copperpour>.padMargin (property)
  <copperpour>.traceMargin (property)
  <copperpour>.clearance (property)
  <copperpour>.boardEdgeMargin (property)
  <copperpour>.cutoutMargin (property)
  <copperpour>.useThermalReliefs (property)
  <copperpour>.outline (property)
  <copperpour>.coveredWithSolderMask (property)
<pcbreturncurrentsimulation> (interface) [lines 1026-1034] [2 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbreturncurrentsimulation> with PcbReturnCurrentSimulationProps
  <pcbreturncurrentsimulation>.name (property) — Stable identity and readable name for the experiment
  <pcbreturncurrentsimulation>.children (property) — One or more nested simulation.pcbreturncurrentexcitation elements
<pcbreturncurrentexcitation> (interface) [lines 1036-1074] [12 members] [category: PCB, footprint and CAD primitives] — JSX element <pcbreturncurrentexcitation> with PcbReturnCurrentExcitationProps, required source, load, ground, current,…
  <pcbreturncurrentexcitation>.name (property) — Readable excitation name for diagnostics
  <pcbreturncurrentexcitation>.source (property) — Signal driver port selector, e.g
  <pcbreturncurrentexcitation>.load (property) — Signal receiving port selector, e.g
  <pcbreturncurrentexcitation>.ground (property) — Ground net selector, e.g
  <pcbreturncurrentexcitation>.current (property) — Positive in-phase peak signal current
  <pcbreturncurrentexcitation>.returnSource (property) — Load-side GND port where positive return current enters the return…
  <pcbreturncurrentexcitation>.returnSink (property) — Driver-side GND port where positive return current leaves the return…
  <pcbreturncurrentexcitation>.sourceImpedance (property) — Positive real source-port resistance
  <pcbreturncurrentexcitation>.loadImpedance (property) — Positive real load-port resistance
  <pcbreturncurrentexcitation>.trace (property) — Optional trace selector to disambiguate multiple routes between the signal…
  <pcbreturncurrentexcitation>.returnSourceLayer (property) — Contact layer for a load-side PCB port spanning multiple copper…
  <pcbreturncurrentexcitation>.returnSinkLayer (property) — Contact layer for a driver-side PCB port spanning multiple copper…

## Schematic drawing — `api-schematic-drawing.md`

<schematicsection> (interface) [lines 5-13] [3 members] [category: Schematic drawing] — JSX element <schematicsection> with SchematicSectionProps, required name
  <schematicsection>.displayName (property)
  <schematicsection>.name (property)
  <schematicsection>.sectionTitleFontSize (property)
<schematicsheet> (interface) [lines 15-34] [7 members] [category: Schematic drawing] — JSX element <schematicsheet> with SchematicSheetProps
  <schematicsheet>.name (property)
  <schematicsheet>.displayName (property)
  <schematicsheet>.sheetIndex (property)
  <schematicsheet>.sheetSize (property) — Sheet size used to render the schematic
  <schematicsheet>.sheetWidth (property) — Explicit schematic sheet width
  <schematicsheet>.sheetHeight (property) — Explicit schematic sheet height
  <schematicsheet>.children (property)
<schematicgraphic> (interface) [lines 36-50] [4 members] [category: Schematic drawing] — JSX element <schematicgraphic> with SchematicGraphicProps
  <schematicgraphic>.imageUrl (property) — URL or static-file import for the canonical source SVG asset
  <schematicgraphic>.svgContent (property) — Complete SVG markup, including its dimensions or viewBox
  <schematicgraphic>.width (property) — Optional rendered width of the graphic
  <schematicgraphic>.height (property) — Optional rendered height of the graphic
<schematicbox> (interface) [lines 52-101] [23 members] [category: Schematic drawing] — JSX element <schematicbox> with SchematicBoxProps
  <schematicbox>.name (property)
  <schematicbox>.chipRef (property)
  <schematicbox>.pinLabels (property)
  <schematicbox>.schPinArrangement (property)
  <schematicbox>.schPinStyle (property) — Per-pin schematic margin overrides keyed by pin number or label
  <schematicbox>.schX (property)
  <schematicbox>.schY (property)
  <schematicbox>.schSectionName (property)
  <schematicbox>.schSheetName (property)
  <schematicbox>.width (property)
  <schematicbox>.height (property)
  <schematicbox>.overlay (property)
  <schematicbox>.padding (property)
  <schematicbox>.paddingLeft (property)
  <schematicbox>.paddingRight (property)
  <schematicbox>.paddingTop (property)
  <schematicbox>.paddingBottom (property)
  <schematicbox>.title (property)
  <schematicbox>.titleAlignment (property)
  <schematicbox>.titleColor (property)
  <schematicbox>.titleFontSize (property)
  <schematicbox>.titleInside (property)
  <schematicbox>.strokeStyle (property)
<schematicsymbol> (interface) [lines 103-130] [10 members] [category: Schematic drawing] — JSX element <schematicsymbol> with SchematicSymbolProps, required name, symbolName
  <schematicsymbol>.name (property) — Stable name for this representation, such as `A` or `B`
  <schematicsymbol>.displayName (property) — Optional human-facing name shown in the schematic
  <schematicsymbol>.chipRef (property) — Selector for the physical component represented by this symbol
  <schematicsymbol>.symbolName (property) — Name of the symbol from the schematic-symbol library
  <schematicsymbol>.connections (property) — Maps symbol port labels to physical component port selectors
  <schematicsymbol>.schX (property)
  <schematicsymbol>.schY (property)
  <schematicsymbol>.schRotation (property)
  <schematicsymbol>.schSectionName (property)
  <schematicsymbol>.schSheetName (property)
<schematicline> (interface) [lines 132-152] [9 members] [category: Schematic drawing] — JSX element <schematicline> with SchematicLineProps, required x1, y1, x2, y2
  <schematicline>.x1 (property)
  <schematicline>.y1 (property)
  <schematicline>.x2 (property)
  <schematicline>.y2 (property)
  <schematicline>.strokeWidth (property)
  <schematicline>.color (property)
  <schematicline>.isDashed (property)
  <schematicline>.dashLength (property)
  <schematicline>.dashGap (property)
<schematicrect> (interface) [lines 154-176] [10 members] [category: Schematic drawing] — JSX element <schematicrect> with SchematicRectProps, required width, height
  <schematicrect>.schX (property)
  <schematicrect>.schY (property)
  <schematicrect>.width (property)
  <schematicrect>.height (property)
  <schematicrect>.rotation (property)
  <schematicrect>.strokeWidth (property)
  <schematicrect>.color (property)
  <schematicrect>.isFilled (property)
  <schematicrect>.fillColor (property)
  <schematicrect>.isDashed (property)
<schematicarc> (interface) [lines 178-196] [8 members] [category: Schematic drawing] — JSX element <schematicarc> with SchematicArcProps, required center, radius, startAngleDegrees, endAngleDegrees
  <schematicarc>.center (property)
  <schematicarc>.radius (property)
  <schematicarc>.startAngleDegrees (property)
  <schematicarc>.endAngleDegrees (property)
  <schematicarc>.direction (property)
  <schematicarc>.strokeWidth (property)
  <schematicarc>.color (property)
  <schematicarc>.isDashed (property)
<schematiccircle> (interface) [lines 198-214] [7 members] [category: Schematic drawing] — JSX element <schematiccircle> with SchematicCircleProps, required center, radius
  <schematiccircle>.center (property)
  <schematiccircle>.radius (property)
  <schematiccircle>.strokeWidth (property)
  <schematiccircle>.color (property)
  <schematiccircle>.isFilled (property)
  <schematiccircle>.fillColor (property)
  <schematiccircle>.isDashed (property)
<schematicpath> (interface) [lines 216-234] [8 members] [category: Schematic drawing] — JSX element <schematicpath> with SchematicPathProps
  <schematicpath>.points (property)
  <schematicpath>.svgPath (property)
  <schematicpath>.strokeWidth (property)
  <schematicpath>.strokeColor (property)
  <schematicpath>.dashLength (property)
  <schematicpath>.dashGap (property)
  <schematicpath>.isFilled (property)
  <schematicpath>.fillColor (property)
<schematictext> (interface) [lines 236-252] [7 members] [category: Schematic drawing] — JSX element <schematictext> with SchematicTextProps, required text
  <schematictext>.schX (property)
  <schematictext>.schY (property)
  <schematictext>.text (property)
  <schematictext>.fontSize (property)
  <schematictext>.anchor (property)
  <schematictext>.color (property)
  <schematictext>.schRotation (property)
<schematictable> (interface) [lines 254-270] [7 members] [category: Schematic drawing] — JSX element <schematictable> with SchematicTableProps
  <schematictable>.schX (property)
  <schematictable>.schY (property)
  <schematictable>.children (property)
  <schematictable>.cellPadding (property)
  <schematictable>.borderWidth (property)
  <schematictable>.anchor (property)
  <schematictable>.fontSize (property)
<schematicrow> (interface) [lines 272-278] [2 members] [category: Schematic drawing] — JSX element <schematicrow> with SchematicRowProps
  <schematicrow>.children (property)
  <schematicrow>.height (property)
<schematiccell> (interface) [lines 280-298] [8 members] [category: Schematic drawing] — JSX element <schematiccell> with SchematicCellProps
  <schematiccell>.children (property)
  <schematiccell>.horizontalAlign (property)
  <schematiccell>.verticalAlign (property)
  <schematiccell>.fontSize (property)
  <schematiccell>.rowSpan (property)
  <schematiccell>.colSpan (property)
  <schematiccell>.width (property)
  <schematiccell>.text (property)

## Connectivity — `api-connectivity.md`

<port> (interface) [lines 5-27] [10 members] [category: Connectivity] — JSX element <port> with PortProps
  <port>.name (property)
  <port>.direction (property)
  <port>.layers (property)
  <port>.connectsTo (property)
  <port>.pinNumber (property)
  <port>.schStemLength (property)
  <port>.schPinLabelFontSize (property)
  <port>.aliases (property)
  <port>.kicadPinMetadata (property)
  <port>.hasInversionCircle (property)
<netlabel> (interface) [lines 29-48] [8 members] [category: Connectivity] — JSX element <netlabel> with NetLabelProps
  <netlabel>.net (property)
  <netlabel>.connection (property)
  <netlabel>.connectsTo (property)
  <netlabel>.inline (property) — Render the net name along its schematic trace instead of…
  <netlabel>.schX (property)
  <netlabel>.schY (property)
  <netlabel>.schRotation (property)
  <netlabel>.anchorSide (property)
<net> (interface) [lines 50-68] [8 members] [category: Connectivity] — JSX element <net> with NetProps, required name
  <net>.name (property)
  <net>.connectsTo (property)
  <net>.routingPhaseIndex (property)
  <net>.highlightColor (property)
  <net>.isPowerNet (property)
  <net>.isGroundNet (property)
  <net>.nominalTraceWidth (property)
  <net>.minTraceClearance (property)
<trace> (interface) [lines 70-122] [25 members] [category: Connectivity] — JSX element <trace> with TraceProps
  <trace>.path (property)
  <trace>.width (property)
  <trace>.name (property)
  <trace>.displayName (property)
  <trace>.thickness (property)
  <trace>.highlightColor (property)
  <trace>.connectsTo (property)
  <trace>.maxLength (property)
  <trace>.routingPhaseIndex (property)
  <trace>.pcbPath (property)
  <trace>.schematicRouteHints (property)
  <trace>.pcbRouteHints (property)
  <trace>.pcbTeardrops (property)
  <trace>.pcbTeardropStart (property)
  <trace>.pcbTeardropEnd (property)
  <trace>.pcbPathRelativeTo (property)
  <trace>.pcbPaths (property)
  <trace>.pcbStraightLine (property)
  <trace>.schDisplayLabel (property)
  <trace>.schStroke (property)
  <trace>.maxViaCount (property)
  <trace>.from (property)
  <trace>.to (property)
  <trace>.start (property)
  <trace>.end (property)
<bus> (interface) [lines 124-177] [18 members] [category: Connectivity] — JSX element <bus> with BusProps, required connections
  <bus>.name (property)
  <bus>.lengthMatchTo (property) — Requires maxLengthSkew — Match these trace/port/bus/pair selectors as well as…
  <bus>.minLength (property) — Minimum/maximum pad-to-pad planar length for each member
  <bus>.maxLength (property)
  <bus>.targetLength (property) — Requires lengthTolerance — Nominal member length, absolute or relative to…
  <bus>.lengthTolerance (property) — Requires targetLength — Allowed deviation above/below targetLength, in mm
  <bus>.pcbTraceSpacing (property) — Minimum centreline spacing between bus members, excluding declared pair partners
  <bus>.pcbSpacingToOtherSignals (property) — Minimum centreline spacing to traces outside this bus/pair (mm or…
  <bus>.connections (property) — One or more trace names or port selectors for the…
  <bus>.routingPhaseIndex (property) — If set, every trace in this bus is assigned to…
  <bus>.maxLengthSkew (property) — Maximum routed-length difference between bus members
  <bus>.targetImpedance (property) — Intended single-ended impedance, e.g
  <bus>.targetImpedanceMin (property) — Inclusive minimum/maximum acceptable impedance, in ohms
  <bus>.targetImpedanceMax (property)
  <bus>.pcbTraceWidth (property) — Explicit PCB trace width for every bus member
  <bus>.pcbAllowedLayers (property) — PCB layers on which the bus may be routed
  <bus>.preferredLayer (property) — Preferred PCB layer for routing the bus
  <bus>.preferredLayers (property) — Preferred PCB layers for routing the bus, in priority order
<differentialpair> (interface) [lines 179-223] [15 members] [category: Connectivity] — JSX element <differentialpair> with DifferentialPairProps, required positiveConnection, negativeConnection
  <differentialpair>.name (property)
  <differentialpair>.lengthMatchTo (property) — Requires maxLengthSkew — Match these trace/port/bus/pair selectors as well as…
  <differentialpair>.minLength (property) — Minimum/maximum pad-to-pad planar length for each member
  <differentialpair>.maxLength (property)
  <differentialpair>.targetLength (property) — Requires lengthTolerance — Nominal member length, absolute or relative to…
  <differentialpair>.lengthTolerance (property) — Requires targetLength — Allowed deviation above/below targetLength, in mm
  <differentialpair>.pcbSpacingToOtherSignals (property) — Minimum centreline spacing to traces outside this bus/pair (mm or…
  <differentialpair>.positiveConnection (property) — Trace name, pin selector, or net (e.g
  <differentialpair>.negativeConnection (property) — Trace name, pin selector, or net (e.g
  <differentialpair>.maxLengthSkew (property) — Maximum permitted routed-length skew
  <differentialpair>.targetDifferentialImpedance (property) — Intended differential impedance, e.g
  <differentialpair>.targetDifferentialImpedanceMin (property) — Inclusive minimum/maximum acceptable impedance, in ohms
  <differentialpair>.targetDifferentialImpedanceMax (property)
  <differentialpair>.pcbTraceGap (property) — Edge-to-edge PCB copper gap between the pair
  <differentialpair>.maxUncoupledLength (property) — Maximum length over which the pair may be routed without…
<tracehint> (interface) [lines 225-237] [5 members] [category: Connectivity] — JSX element <tracehint> with TraceHintProps
  <tracehint>.offset (property)
  <tracehint>.offsets (property)
  <tracehint>.for (property)
  <tracehint>.order (property)
  <tracehint>.traceWidth (property)
<pcbtrace> (interface) [lines 239-247] [3 members] [category: Connectivity] — JSX element <pcbtrace> with PcbTraceProps, required route
  <pcbtrace>.route (property)
  <pcbtrace>.thickness (property)
  <pcbtrace>.layer (property)

## Simulation — `api-simulation.md`

<analogsimulation> (interface) [lines 5-23] [8 members] [category: Simulation] — JSX element <analogsimulation> with AnalogSimulationProps
  <analogsimulation>.name (property)
  <analogsimulation>.simulationType (property)
  <analogsimulation>.duration (property)
  <analogsimulation>.startTime (property)
  <analogsimulation>.timePerStep (property)
  <analogsimulation>.spiceEngine (property)
  <analogsimulation>.spiceOptions (property)
  <analogsimulation>.graphIndependentAxes (property)
<analogtransientsimulation> (interface) [lines 25-51] [8 members] [category: Simulation] — JSX element <analogtransientsimulation> with AnalogTransientSimulationProps
  <analogtransientsimulation>.duration (property) — Simulation duration
  <analogtransientsimulation>.startTime (property) — Time at which recording starts
  <analogtransientsimulation>.timePerStep (property) — Maximum simulation timestep
  <analogtransientsimulation>.name (property) — Stable identity for the simulation experiment
  <analogtransientsimulation>.spiceEngine (property) — SPICE implementation used to run this analysis
  <analogtransientsimulation>.spiceOptions (property) — Numerical solver settings forwarded to the selected SPICE engine
  <analogtransientsimulation>.graphIndependentAxes (property) — Render each probe with an independent vertical graph scale
  <analogtransientsimulation>.children (property) — Optional nested sweep parameter for repeated analysis runs
<analogdcoperatingpointsimulation> (interface) [lines 53-70] [5 members] [category: Simulation] — JSX element <analogdcoperatingpointsimulation> with AnalogDcOperatingPointSimulationProps
  <analogdcoperatingpointsimulation>.name (property) — Stable identity for the simulation experiment
  <analogdcoperatingpointsimulation>.spiceEngine (property) — SPICE implementation used to run this analysis
  <analogdcoperatingpointsimulation>.spiceOptions (property) — Numerical solver settings forwarded to the selected SPICE engine
  <analogdcoperatingpointsimulation>.graphIndependentAxes (property) — Render each probe with an independent vertical graph scale
  <analogdcoperatingpointsimulation>.children (property) — Optional nested sweep parameter for repeated analysis runs
<analogdcsweepsimulation> (interface) [lines 72-101] [9 members] [category: Simulation] — JSX element <analogdcsweepsimulation> with AnalogDcSweepSimulationProps, required sweepSource, sweepStart, sweepStop, sweepStep
  <analogdcsweepsimulation>.sweepSource (property) — Selector for the independent voltage or current source being swept
  <analogdcsweepsimulation>.sweepStart (property) — First source level
  <analogdcsweepsimulation>.sweepStop (property) — Last source level
  <analogdcsweepsimulation>.sweepStep (property) — Nonzero increment directed from sweepStart toward sweepStop
  <analogdcsweepsimulation>.name (property) — Stable identity for the simulation experiment
  <analogdcsweepsimulation>.spiceEngine (property) — SPICE implementation used to run this analysis
  <analogdcsweepsimulation>.spiceOptions (property) — Numerical solver settings forwarded to the selected SPICE engine
  <analogdcsweepsimulation>.graphIndependentAxes (property) — Render each probe with an independent vertical graph scale
  <analogdcsweepsimulation>.children (property) — Optional nested sweep parameter for repeated analysis runs
<analogacsweepsimulation> (interface) [lines 103-135] [10 members] [category: Simulation] — JSX element <analogacsweepsimulation> with AnalogAcSweepSimulationProps, required sweepType, startFrequency, stopFrequency
  <analogacsweepsimulation>.sweepType (property) — Frequency spacing used by the AC analysis
  <analogacsweepsimulation>.startFrequency (property) — First positive frequency
  <analogacsweepsimulation>.stopFrequency (property) — Last frequency, which must be greater than startFrequency
  <analogacsweepsimulation>.samplesPerInterval (property) — Samples per decade or octave
  <analogacsweepsimulation>.sampleCount (property) — Total samples
  <analogacsweepsimulation>.name (property) — Stable identity for the simulation experiment
  <analogacsweepsimulation>.spiceEngine (property) — SPICE implementation used to run this analysis
  <analogacsweepsimulation>.spiceOptions (property) — Numerical solver settings forwarded to the selected SPICE engine
  <analogacsweepsimulation>.graphIndependentAxes (property) — Render each probe with an independent vertical graph scale
  <analogacsweepsimulation>.children (property) — Optional nested sweep parameter for repeated analysis runs
<analogsweepparameter> (interface) [lines 137-171] [11 members] [category: Simulation] — JSX element <analogsweepparameter> with AnalogSweepParameterProps, required parameterType
  <analogsweepparameter>.parameterType (property)
  <analogsweepparameter>.resistorRef (property) — Only with parameterType "resistance" — Selector for the resistor whose…
  <analogsweepparameter>.name (property) — Stable identity for this sweep parameter
  <analogsweepparameter>.values (property) — Explicit parameter coordinates
  <analogsweepparameter>.start (property) — First generated parameter coordinate
  <analogsweepparameter>.stop (property) — Last generated parameter coordinate
  <analogsweepparameter>.step (property) — Nonzero parameter increment directed from start toward stop
  <analogsweepparameter>.capacitorRef (property) — Only with parameterType "capacitance" — Selector for the capacitor whose…
  <analogsweepparameter>.inductorRef (property) — Only with parameterType "inductance" — Selector for the inductor whose…
  <analogsweepparameter>.net (property) — Only with parameterType "voltage" — Net whose simulation-only voltage is…
  <analogsweepparameter>.currentSourceRef (property) — Only with parameterType "current" — Selector for the current source…
<spicemodel> (interface) [lines 173-179] [2 members] [category: Simulation] — JSX element <spicemodel> with SpiceModelProps, required source
  <spicemodel>.source (property)
  <spicemodel>.spicePinMapping (property)

## Shared props — `api-shared-props.md`

CommonComponentProps (interface) [lines 5-56] [20 members] [category: Shared props] — Props every element extending CommonComponentProps accepts
  CommonComponentProps.name (property)
  CommonComponentProps.displayName (property)
  CommonComponentProps.datasheetUrl (property)
  CommonComponentProps.pinAttributes (property)
  CommonComponentProps.supplierPartNumbers (property)
  CommonComponentProps.cadModel (property)
  CommonComponentProps.kicadFootprintMetadata (property)
  CommonComponentProps.kicadSymbolMetadata (property)
  CommonComponentProps.children (property)
  CommonComponentProps.symbolName (property)
  CommonComponentProps.doNotPlace (property)
  CommonComponentProps.isSmt (property) — Whether this component is surface mounted
  CommonComponentProps.allowOffBoard (property) — Allows the PCB component to hang off the board (e.g
  CommonComponentProps.obstructsWithinBounds (property) — Does this component take up all the space within its…
  CommonComponentProps.showAsTranslucentModel (property) — Whether to show this component's CAD model as translucent in…
  CommonComponentProps.mpn (property) — Alias for manufacturerPartNumber
  CommonComponentProps.mfn (property) — Alias for manufacturerPartNumber
  CommonComponentProps.manufacturerPartNumber (property) — Manufacturer's part number
  CommonComponentProps.schSectionName (property) — This component will be drawn as part of this section…
  CommonComponentProps.schSheetName (property) — This component will be drawn as part of this sheet…
SubcircuitGroupProps (interface) [lines 58-139] [33 members] [category: Shared props] — Props every element extending SubcircuitGroupProps accepts
  SubcircuitGroupProps.defaultSchematicLengthUnit (property) — Default unit for bare schX and schY coordinates
  SubcircuitGroupProps.manualEdits (property)
  SubcircuitGroupProps.routingDisabled (property)
  SubcircuitGroupProps.placementDrcChecksDisabled (property) — Skip the PCB placement design rule checks for this subcircuit
  SubcircuitGroupProps.bomDisabled (property)
  SubcircuitGroupProps.defaultTraceWidth (property)
  SubcircuitGroupProps.pcbRouteCache (property)
  SubcircuitGroupProps.autorouter (property)
  SubcircuitGroupProps.preflightRoutingCheckPolicy (property)
  SubcircuitGroupProps.autorouterEffortLevel (property)
  SubcircuitGroupProps.autorouterVersion (property) — Selects the local autorouting pipeline
  SubcircuitGroupProps.circuitJson (property) — Serialized circuit JSON describing a precompiled subcircuit
  SubcircuitGroupProps.exposedNets (property) — Nets from this subcircuit that should be exposed to parent…
  SubcircuitGroupProps.exposeNets (property) — If true, all nets defined within this subcircuit are exposed…
  SubcircuitGroupProps.schAutoLayoutEnabled (property) — If true, we'll automatically layout the schematic for this group
  SubcircuitGroupProps.schTraceAutoLabelEnabled (property) — If true, net labels will automatically be created for complex…
  SubcircuitGroupProps.schMaxTraceDistance (property) — Maximum length a trace can span on the schematic
  SubcircuitGroupProps.partsEngine (property)
  SubcircuitGroupProps.square (property) — When autosizing, the board will be made square
  SubcircuitGroupProps.emptyArea (property) — Desired empty area of the board e.g
  SubcircuitGroupProps.filledArea (property) — Desired filled area of the board e.g
  SubcircuitGroupProps.outline (property)
  SubcircuitGroupProps.outlineOffsetX (property)
  SubcircuitGroupProps.outlineOffsetY (property)
  SubcircuitGroupProps.minViaHoleEdgeToViaHoleEdgeClearance (property)
  SubcircuitGroupProps.minPlatedHoleDrillEdgeToDrillEdgeClearance (property)
  SubcircuitGroupProps.minTraceToPadEdgeClearance (property)
  SubcircuitGroupProps.minTraceToHoleEdgeClearance (property) — Minimum trace copper edge to non-plated hole edge clearance
  SubcircuitGroupProps.minPadEdgeToPadEdgeClearance (property)
  SubcircuitGroupProps.minBoardEdgeClearance (property)
  SubcircuitGroupProps.minViaEdgeToPadEdgeClearance (property)
  SubcircuitGroupProps.minViaHoleDiameter (property)
  SubcircuitGroupProps.minViaPadDiameter (property)
BaseGroupProps (interface) [lines 141-344] [97 members] [category: Shared props] — Props every element extending BaseGroupProps accepts
  BaseGroupProps.name (property)
  BaseGroupProps.children (property)
  BaseGroupProps.schTitle (property) — Title to display above this group in the schematic view
  BaseGroupProps.schSheetName (property) — This group will be drawn as part of this sheet…
  BaseGroupProps.showAsSchematicBox (property) — If true, render this group as a single schematic box
  BaseGroupProps.connections (property) — Mapping of external pin names to internal connection targets
  BaseGroupProps.schPinArrangement (property) — Arrangement for pins when rendered as a schematic box
  BaseGroupProps.schPinStyle (property) — Styles to apply to individual pins in the schematic box…
  BaseGroupProps.pcbWidth (property)
  BaseGroupProps.pcbHeight (property)
  BaseGroupProps.minTraceWidth (property)
  BaseGroupProps.nominalTraceWidth (property)
  BaseGroupProps.schWidth (property)
  BaseGroupProps.schHeight (property)
  BaseGroupProps.pcbLayout (property)
  BaseGroupProps.schLayout (property)
  BaseGroupProps.cellBorder (property)
  BaseGroupProps.border (property)
  BaseGroupProps.schPadding (property)
  BaseGroupProps.schPaddingLeft (property)
  BaseGroupProps.schPaddingRight (property)
  BaseGroupProps.schPaddingTop (property)
  BaseGroupProps.schPaddingBottom (property)
  BaseGroupProps.pcbPadding (property)
  BaseGroupProps.pcbPaddingLeft (property)
  BaseGroupProps.pcbPaddingRight (property)
  BaseGroupProps.pcbPaddingTop (property)
  BaseGroupProps.pcbPaddingBottom (property)
  BaseGroupProps.pcbAnchorAlignment (property) — Anchor to use when interpreting pcbX/pcbY/pcbOffsetX/pcbOffsetY relative to pcbPosition
  BaseGroupProps.pcbGrid (property)
  BaseGroupProps.pcbGridCols (property)
  BaseGroupProps.pcbGridRows (property)
  BaseGroupProps.pcbGridTemplateRows (property)
  BaseGroupProps.pcbGridTemplateColumns (property)
  BaseGroupProps.pcbGridTemplate (property)
  BaseGroupProps.pcbGridGap (property)
  BaseGroupProps.pcbGridRowGap (property)
  BaseGroupProps.pcbGridColumnGap (property)
  BaseGroupProps.pcbFlex (property)
  BaseGroupProps.pcbFlexGap (property)
  BaseGroupProps.pcbFlexDirection (property)
  BaseGroupProps.pcbAlignItems (property)
  BaseGroupProps.pcbJustifyContent (property)
  BaseGroupProps.pcbFlexRow (property)
  BaseGroupProps.pcbFlexColumn (property)
  BaseGroupProps.pcbGap (property)
  BaseGroupProps.pcbPack (property)
  BaseGroupProps.pcbPackGap (property)
  BaseGroupProps.schGrid (property)
  BaseGroupProps.schGridCols (property)
  BaseGroupProps.schGridRows (property)
  BaseGroupProps.schGridTemplateRows (property)
  BaseGroupProps.schGridTemplateColumns (property)
  BaseGroupProps.schGridTemplate (property)
  BaseGroupProps.schGridGap (property)
  BaseGroupProps.schGridRowGap (property)
  BaseGroupProps.schGridColumnGap (property)
  BaseGroupProps.schFlex (property)
  BaseGroupProps.schFlexGap (property)
  BaseGroupProps.schFlexDirection (property)
  BaseGroupProps.schAlignItems (property)
  BaseGroupProps.schJustifyContent (property)
  BaseGroupProps.schFlexRow (property)
  BaseGroupProps.schFlexColumn (property)
  BaseGroupProps.schGap (property)
  BaseGroupProps.schPack (property)
  BaseGroupProps.schMatchAdapt (property)
  BaseGroupProps.layoutMode (property)
  BaseGroupProps.position (property)
  BaseGroupProps.gridCols (property)
  BaseGroupProps.gridRows (property)
  BaseGroupProps.gridTemplateRows (property)
  BaseGroupProps.gridTemplateColumns (property)
  BaseGroupProps.gridTemplate (property)
  BaseGroupProps.gridGap (property)
  BaseGroupProps.gridRowGap (property)
  BaseGroupProps.gridColumnGap (property)
  BaseGroupProps.flexDirection (property)
  BaseGroupProps.alignItems (property)
  BaseGroupProps.justifyContent (property)
  BaseGroupProps.flexRow (property)
  BaseGroupProps.flexColumn (property)
  BaseGroupProps.gap (property)
  BaseGroupProps.pack (property)
  BaseGroupProps.packOrderStrategy (property)
  BaseGroupProps.packPlacementStrategy (property)
  BaseGroupProps.padding (property)
  BaseGroupProps.paddingLeft (property)
  BaseGroupProps.paddingRight (property)
  BaseGroupProps.paddingTop (property)
  BaseGroupProps.paddingBottom (property)
  BaseGroupProps.paddingX (property)
  BaseGroupProps.paddingY (property)
  BaseGroupProps.width (property)
  BaseGroupProps.height (property)
  BaseGroupProps.matchAdapt (property)
  BaseGroupProps.matchAdaptTemplate (property)
CommonLayoutProps (interface) [lines 346-375] [13 members] [category: Shared props] — Props every element extending CommonLayoutProps accepts
  CommonLayoutProps.schMarginTop (property)
  CommonLayoutProps.schMarginRight (property)
  CommonLayoutProps.schMarginBottom (property)
  CommonLayoutProps.schMarginLeft (property)
  CommonLayoutProps.schMarginX (property)
  CommonLayoutProps.schMarginY (property)
  CommonLayoutProps.schX (property)
  CommonLayoutProps.schY (property)
  CommonLayoutProps.schRotation (property)
  CommonLayoutProps.footprint (property)
  CommonLayoutProps.symbol (property)
  CommonLayoutProps.schStyle (property)
  CommonLayoutProps.schRelative (property) — If true, schX/schY will be interpreted relative to the parent…
PcbLayoutProps (interface) [lines 377-428] [23 members] [category: Shared props] — Props every element extending PcbLayoutProps accepts
  PcbLayoutProps.pcbX (property)
  PcbLayoutProps.pcbY (property)
  PcbLayoutProps.pcbLeftEdgeX (property) — Position the left, right, top, or bottom edge of the…
  PcbLayoutProps.pcbRightEdgeX (property)
  PcbLayoutProps.pcbTopEdgeY (property)
  PcbLayoutProps.pcbBottomEdgeY (property)
  PcbLayoutProps.pcbOffsetX (property)
  PcbLayoutProps.pcbOffsetY (property)
  PcbLayoutProps.pcbRotation (property)
  PcbLayoutProps.pcbPositionAnchor (property)
  PcbLayoutProps.pcbPositionMode (property)
  PcbLayoutProps.shouldBeOnEdgeOfBoard (property)
  PcbLayoutProps.layer (property)
  PcbLayoutProps.pcbMarginTop (property)
  PcbLayoutProps.pcbMarginRight (property)
  PcbLayoutProps.pcbMarginBottom (property)
  PcbLayoutProps.pcbMarginLeft (property)
  PcbLayoutProps.pcbMarginX (property)
  PcbLayoutProps.pcbMarginY (property)
  PcbLayoutProps.pcbStyle (property)
  PcbLayoutProps.pcbSx (property)
  PcbLayoutProps.pcbRelative (property) — If true, pcbX/pcbY will be interpreted relative to the parent…
  PcbLayoutProps.relative (property) — If true, both pcb and schematic coordinates will be interpreted…

## Prop types — `api-prop-types.md`

AmmeterPinLabels (type) [lines 5-6] [category: Prop types]
AntennaFrequencyBand (type) [lines 8-9] [category: Prop types]
AntennaShape (type) [lines 11-12] [category: Prop types]
AutocompleteString<T extends string> (type) [lines 14-15] [category: Prop types]
AutorouterConfig (interface) [lines 17-44] [12 members] [category: Prop types]
  AutorouterConfig.serverUrl (property)
  AutorouterConfig.inputFormat (property)
  AutorouterConfig.serverMode (property)
  AutorouterConfig.serverCacheEnabled (property)
  AutorouterConfig.cache (property)
  AutorouterConfig.availableJumperTypes (property)
  AutorouterConfig.allowViaInPad (property)
  AutorouterConfig.groupMode (property)
  AutorouterConfig.local (property)
  AutorouterConfig.algorithmFn (property)
  AutorouterConfig.implicitBreakoutPointSolverFn (property) — Override the solver used to place implicit breakout points
  AutorouterConfig.preset (property) — single_layer_routing is an alias that parses as bus_lanes
AutorouterPreset (type) [lines 46-47] [category: Prop types]
AutorouterProp (type) [lines 49-50] [category: Prop types]
BasicFootprint (type) [lines 52-53] [category: Prop types]
BatteryPinLabels (type) [lines 55-56] [category: Prop types]
BoardColor (type) [lines 58-59] [category: Prop types]
BoardColorPreset (type) [lines 61-62] [category: Prop types]
BoardMountOrientation (type) [lines 64-65] [category: Prop types]
BoardMountRotationAnchor (type) [lines 67-68] [category: Prop types]
Border (interface) [lines 70-77] [3 members] [category: Prop types]
  Border.strokeWidth (property)
  Border.dashed (property)
  Border.solid (property)
BusFanoutDirection (type) [lines 79-80] [category: Prop types]
BusFanoutDirectionLiteral (type) [lines 82-83] [category: Prop types]
BusName (type) [lines 85-86] [category: Prop types]
CadModelAxisDirection (type) [lines 88-89] [category: Prop types]
CadModelBase (interface) [lines 91-115] [11 members] [category: Prop types]
  CadModelBase.rotationOffset (property)
  CadModelBase.positionOffset (property)
  CadModelBase.modelOriginPosition (property)
  CadModelBase.modelBounds (property) — Axis-aligned extent of the model measured in its own coordinate…
  CadModelBase.size (property)
  CadModelBase.modelUnitToMmScale (property)
  CadModelBase.modelBoardNormalDirection (property)
  CadModelBase.pcbRotationOffset (property)
  CadModelBase.zOffsetFromSurface (property)
  CadModelBase.showAsTranslucentModel (property)
  CadModelBase.stepUrl (property)
CadModelFootprinterString (type) [lines 117-119] [category: Prop types] — A Footprinter string used to procedurally generate the component's CAD…
CadModelGlb (interface) [lines 121-125] [1 members] [category: Prop types] — Required glbUrl
  CadModelGlb.glbUrl (property)
CadModelGltf (interface) [lines 127-131] [1 members] [category: Prop types] — Required gltfUrl
  CadModelGltf.gltfUrl (property)
CadModelJscad (interface) [lines 133-137] [1 members] [category: Prop types] — Required jscad
  CadModelJscad.jscad (property)
CadModelObj (interface) [lines 139-145] [2 members] [category: Prop types] — Required objUrl
  CadModelObj.objUrl (property)
  CadModelObj.mtlUrl (property)
CadModelProp (type) [lines 147-148] [category: Prop types]
CadModelStep (interface) [lines 150-154] [1 members] [category: Prop types] — Required stepUrl
  CadModelStep.stepUrl (property)
CadModelStl (interface) [lines 156-160] [1 members] [category: Prop types] — Required stlUrl
  CadModelStl.stlUrl (property)
CadModelWrl (interface) [lines 162-166] [1 members] [category: Prop types] — Required wrlUrl
  CadModelWrl.wrlUrl (property)
CanonicalBusFanoutDirection (type) [lines 168-169] [category: Prop types]
CapacitorPinLabels (type) [lines 171-172] [category: Prop types]
CircuitJsonWarning (type) [lines 174-175] [category: Prop types]
Connections<PinLabel extends string = string> (type) [lines 177-179] [category: Prop types] — Defines a mapping of strings to connection paths e.g
ConnectionTarget (type) [lines 181-182] [category: Prop types]
ConnectorStandard (type) [lines 184-185] [category: Prop types]
CrystalPinLabels (type) [lines 187-188] [category: Prop types]
CurrentSourcePinLabels (type) [lines 190-191] [category: Prop types]
CustomDrcCheckContext (interface) [lines 193-207] [6 members] [category: Prop types] — Required select, selectAll, isConnected, isPulledUp, isPulledDown, getResistanceBetween
  CustomDrcCheckContext.select (property)
  CustomDrcCheckContext.selectAll (property)
  CustomDrcCheckContext.isConnected (property)
  CustomDrcCheckContext.isPulledUp (property)
  CustomDrcCheckContext.isPulledDown (property)
  CustomDrcCheckContext.getResistanceBetween (property)
CustomDrcCheckFn (type) [lines 209-210] [category: Prop types]
CustomDrcCheckInput (type) [lines 212-213] [category: Prop types]
CustomDrcConnectable (type) [lines 215-216] [category: Prop types]
CustomDrcSelect (interface) [lines 218-219] [category: Prop types]
CustomDrcSelectAll (interface) [lines 221-222] [category: Prop types]
DiodePinLabels (type) [lines 224-225] [category: Prop types]
DiodePinLabelsProp<PinLabel extends string = string> (type) [lines 227-228] [category: Prop types]
DirectionalFanoutBoundaryPadding (interface) [lines 230-239] [4 members] [category: Prop types]
  DirectionalFanoutBoundaryPadding.top (property)
  DirectionalFanoutBoundaryPadding.right (property)
  DirectionalFanoutBoundaryPadding.bottom (property)
  DirectionalFanoutBoundaryPadding.left (property)
Distance (type) [lines 241-242] [category: Prop types]
FanoutBoundaryPadding (type) [lines 244-246] [category: Prop types] — Padding between the union of the fanout source pads and…
FanoutPourNetMap (type) [lines 248-249] [category: Prop types]
FootprinterStringAutocomplete (type) [lines 251-252] [category: Prop types]
FootprinterStringExample (type) [lines 254-255] [category: Prop types]
FootprintInsertionDirection (type) [lines 257-259] [category: Prop types] — Direction a cable or mating part is attached from, named…
FootprintProp (type) [lines 261-262] [category: Prop types]
FootprintSoupElements (type) [lines 264-266] [category: Prop types] — This is an abbreviated definition of the soup elements that…
ImpedanceTarget (type) [lines 268-270] [category: Prop types] — Scalar ohm target or a tolerance string, e.g
ImplicitBreakoutBounds (interface) [lines 272-282] [4 members] [category: Prop types] — Required minX, maxX, minY, maxY
  ImplicitBreakoutBounds.minX (property)
  ImplicitBreakoutBounds.maxX (property)
  ImplicitBreakoutBounds.minY (property)
  ImplicitBreakoutBounds.maxY (property)
ImplicitBreakoutBus (interface) [lines 284-293] [3 members] [category: Prop types] — Required busId, connectionIds
  ImplicitBreakoutBus.busId (property)
  ImplicitBreakoutBus.connectionIds (property)
  ImplicitBreakoutBus.targetLayers (property) — Ordered candidate layers that the solver may distribute this bus…
ImplicitBreakoutConnection (interface) [lines 295-301] [2 members] [category: Prop types] — Required connectionId, endpoints
  ImplicitBreakoutConnection.connectionId (property)
  ImplicitBreakoutConnection.endpoints (property)
ImplicitBreakoutConnectionEndpoint (interface) [lines 303-312] [3 members] [category: Prop types] — Required regionId, position
  ImplicitBreakoutConnectionEndpoint.regionId (property)
  ImplicitBreakoutConnectionEndpoint.position (property)
  ImplicitBreakoutConnectionEndpoint.externalDestination (property) — Optional PCB world-space routing destination, in millimeters, beyond this breakout…
ImplicitBreakoutConnectionOrDifferentialPair (type) [lines 314-315] [category: Prop types]
ImplicitBreakoutDifferentialPair (interface) [lines 317-323] [2 members] [category: Prop types] — Required type, connections
  ImplicitBreakoutDifferentialPair.type (property)
  ImplicitBreakoutDifferentialPair.connections (property)
ImplicitBreakoutEdge (type) [lines 325-326] [category: Prop types]
ImplicitBreakoutPoint (interface) [lines 328-334] [2 members] [category: Prop types] — Required x, y
  ImplicitBreakoutPoint.x (property)
  ImplicitBreakoutPoint.y (property)
ImplicitBreakoutPointSolverFn (type) [lines 336-337] [category: Prop types]
ImplicitBreakoutPointSolverInput (interface) [lines 339-349] [4 members] [category: Prop types] — Required regions, connections, buses, boundaryPointSpacing
  ImplicitBreakoutPointSolverInput.regions (property)
  ImplicitBreakoutPointSolverInput.connections (property)
  ImplicitBreakoutPointSolverInput.buses (property)
  ImplicitBreakoutPointSolverInput.boundaryPointSpacing (property)
ImplicitBreakoutPointSolverOutput (interface) [lines 351-355] [1 members] [category: Prop types] — Required breakoutPoints
  ImplicitBreakoutPointSolverOutput.breakoutPoints (property)
ImplicitBreakoutRegion (interface) [lines 357-365] [3 members] [category: Prop types] — Required regionId, bounds, edge
  ImplicitBreakoutRegion.regionId (property)
  ImplicitBreakoutRegion.bounds (property)
  ImplicitBreakoutRegion.edge (property)
ImplicitBreakoutSolverPoint (interface) [lines 367-375] [3 members] [category: Prop types] — Required regionId, connectionId, layer
  ImplicitBreakoutSolverPoint.regionId (property)
  ImplicitBreakoutSolverPoint.connectionId (property)
  ImplicitBreakoutSolverPoint.layer (property)
InductorPinLabels (type) [lines 377-378] [category: Prop types]
InternalCircuitElement (type) [lines 380-381] [category: Prop types]
InternalCircuitProps (interface) [lines 383-390] [2 members] [category: Prop types] — Props for a semantic container that groups the functional components…
  InternalCircuitProps.children (property)
  InternalCircuitProps.schPackageOutlineStyle (property) — When the chip shows this circuit, draw a package box…
JlcpcbAutocompleteStringPath (type) [lines 392-393] [category: Prop types]
KicadAt (interface) [lines 395-403] [3 members] [category: Prop types] — Required x, y
  KicadAt.x (property)
  KicadAt.y (property)
  KicadAt.rotation (property)
KicadAutocompleteStringPath (type) [lines 405-406] [category: Prop types]
KicadEffects (interface) [lines 408-411] [1 members] [category: Prop types]
  KicadEffects.font (property)
KicadFont (interface) [lines 413-418] [2 members] [category: Prop types]
  KicadFont.size (property)
  KicadFont.thickness (property)
KicadFootprintAttributes (interface) [lines 420-429] [4 members] [category: Prop types]
  KicadFootprintAttributes.through_hole (property)
  KicadFootprintAttributes.smd (property)
  KicadFootprintAttributes.exclude_from_pos_files (property)
  KicadFootprintAttributes.exclude_from_bom (property)
KicadFootprintMetadata (interface) [lines 431-452] [10 members] [category: Prop types]
  KicadFootprintMetadata.footprintName (property)
  KicadFootprintMetadata.version (property)
  KicadFootprintMetadata.generator (property)
  KicadFootprintMetadata.generatorVersion (property)
  KicadFootprintMetadata.layer (property)
  KicadFootprintMetadata.properties (property)
  KicadFootprintMetadata.attributes (property)
  KicadFootprintMetadata.pads (property)
  KicadFootprintMetadata.embeddedFonts (property)
  KicadFootprintMetadata.model (property)
KicadFootprintModel (interface) [lines 454-464] [4 members] [category: Prop types] — Required path
  KicadFootprintModel.path (property)
  KicadFootprintModel.offset (property)
  KicadFootprintModel.scale (property)
  KicadFootprintModel.rotate (property)
KicadFootprintPad (interface) [lines 466-486] [9 members] [category: Prop types] — Required name, type
  KicadFootprintPad.name (property)
  KicadFootprintPad.type (property)
  KicadFootprintPad.shape (property)
  KicadFootprintPad.at (property)
  KicadFootprintPad.size (property)
  KicadFootprintPad.drill (property)
  KicadFootprintPad.layers (property)
  KicadFootprintPad.removeUnusedLayers (property)
  KicadFootprintPad.uuid (property)
KicadFootprintProperties (interface) [lines 488-498] [4 members] [category: Prop types] — Built-in and custom property names share the same validated property…
  KicadFootprintProperties.Reference (property)
  KicadFootprintProperties.Value (property)
  KicadFootprintProperties.Datasheet (property)
  KicadFootprintProperties.Description (property)
KicadProperty (interface) [lines 500-514] [6 members] [category: Prop types] — Required value
  KicadProperty.value (property)
  KicadProperty.at (property)
  KicadProperty.layer (property)
  KicadProperty.uuid (property)
  KicadProperty.hide (property)
  KicadProperty.effects (property)
KicadSymbolEffects (interface) [lines 516-523] [3 members] [category: Prop types]
  KicadSymbolEffects.font (property)
  KicadSymbolEffects.justify (property)
  KicadSymbolEffects.hide (property)
KicadSymbolMetadata (interface) [lines 525-544] [9 members] [category: Prop types]
  KicadSymbolMetadata.symbolName (property)
  KicadSymbolMetadata.extends (property)
  KicadSymbolMetadata.pinNumbers (property)
  KicadSymbolMetadata.pinNames (property)
  KicadSymbolMetadata.excludeFromSim (property)
  KicadSymbolMetadata.inBom (property)
  KicadSymbolMetadata.onBoard (property)
  KicadSymbolMetadata.properties (property)
  KicadSymbolMetadata.embeddedFonts (property)
KicadSymbolPinNames (interface) [lines 546-551] [2 members] [category: Prop types]
  KicadSymbolPinNames.offset (property)
  KicadSymbolPinNames.hide (property)
KicadSymbolPinNumbers (interface) [lines 553-556] [1 members] [category: Prop types]
  KicadSymbolPinNumbers.hide (property)
KicadSymbolProperties (interface) [lines 558-574] [7 members] [category: Prop types] — Built-in and custom property names share the same validated property…
  KicadSymbolProperties.Reference (property)
  KicadSymbolProperties.Value (property)
  KicadSymbolProperties.Footprint (property)
  KicadSymbolProperties.Datasheet (property)
  KicadSymbolProperties.Description (property)
  KicadSymbolProperties.ki_keywords (property)
  KicadSymbolProperties.ki_fp_filters (property)
KicadSymbolProperty (interface) [lines 576-586] [4 members] [category: Prop types] — Required value
  KicadSymbolProperty.value (property)
  KicadSymbolProperty.id (property)
  KicadSymbolProperty.at (property)
  KicadSymbolProperty.effects (property)
LayoutConfig (interface) [lines 588-653] [32 members] [category: Prop types]
  LayoutConfig.layoutMode (property)
  LayoutConfig.position (property)
  LayoutConfig.grid (property)
  LayoutConfig.gridCols (property)
  LayoutConfig.gridRows (property)
  LayoutConfig.gridTemplateRows (property)
  LayoutConfig.gridTemplateColumns (property)
  LayoutConfig.gridTemplate (property)
  LayoutConfig.gridGap (property)
  LayoutConfig.gridRowGap (property)
  LayoutConfig.gridColumnGap (property)
  LayoutConfig.flex (property)
  LayoutConfig.flexDirection (property)
  LayoutConfig.alignItems (property)
  LayoutConfig.justifyContent (property)
  LayoutConfig.flexRow (property)
  LayoutConfig.flexColumn (property)
  LayoutConfig.gap (property)
  LayoutConfig.pack (property)
  LayoutConfig.packOrderStrategy (property)
  LayoutConfig.packPlacementStrategy (property)
  LayoutConfig.padding (property)
  LayoutConfig.paddingLeft (property)
  LayoutConfig.paddingRight (property)
  LayoutConfig.paddingTop (property)
  LayoutConfig.paddingBottom (property)
  LayoutConfig.paddingX (property)
  LayoutConfig.paddingY (property)
  LayoutConfig.width (property)
  LayoutConfig.height (property)
  LayoutConfig.matchAdapt (property)
  LayoutConfig.matchAdaptTemplate (property)
ManualEditsFileInput (type) [lines 655-656] [category: Prop types]
MaybePromise<T> (type) [lines 658-659] [category: Prop types]
MosfetPinLabels (type) [lines 661-662] [category: Prop types]
NinePointAnchor (type) [lines 664-665] [category: Prop types]
OpAmpPinLabels (type) [lines 667-669] [category: Prop types] — Pin labels for an op-amp component
PanelTabEdge (type) [lines 671-672] [category: Prop types]
PcbOrientation (type) [lines 674-675] [category: Prop types]
PcbPath (type) [lines 677-678] [category: Prop types]
PcbPathPoint (interface) [lines 680-687] [3 members] [category: Prop types]
  PcbPathPoint.via (property)
  PcbPathPoint.fromLayer (property)
  PcbPathPoint.toLayer (property)
PcbPositionMode (type) [lines 689-690] [category: Prop types]
PcbRouteCache (interface) [lines 692-698] [2 members] [category: Prop types] — Required pcbTraces, cacheKey
  PcbRouteCache.pcbTraces (property)
  PcbRouteCache.cacheKey (property)
PcbStyle (interface) [lines 700-711] [5 members] [category: Prop types]
  PcbStyle.silkscreenFontSize (property)
  PcbStyle.viaPadDiameter (property)
  PcbStyle.viaHoleDiameter (property)
  PcbStyle.silkscreenTextPosition (property)
  PcbStyle.silkscreenTextVisibility (property)
PcbSx (type) [lines 713-714] [category: Prop types]
PcbSxBase (type) [lines 716-717] [category: Prop types]
PcbSxSelector (type) [lines 719-720] [category: Prop types]
PcbSxValue (interface) [lines 722-731] [4 members] [category: Prop types]
  PcbSxValue.fontSize (property)
  PcbSxValue.pcbX (property)
  PcbSxValue.pcbY (property)
  PcbSxValue.visibility (property)
PinAttributeMap (interface) [lines 733-819] [37 members] [category: Prop types]
  PinAttributeMap.isInput (property) — Whether the pin accepts a signal
  PinAttributeMap.isOutput (property) — Whether the pin drives a signal
  PinAttributeMap.isBidirectional (property) — Whether the pin can both accept and drive signals
  PinAttributeMap.isPassive (property) — Whether the pin is a passive component terminal
  PinAttributeMap.canUseTriState (property) — Whether the pin supports a high-impedance output state
  PinAttributeMap.isUsingTriState (property) — Whether the pin is configured for tri-state operation, not its…
  PinAttributeMap.canUseOpenCollector (property) — Whether the pin supports an open-collector output
  PinAttributeMap.isUsingOpenCollector (property) — Whether the pin is configured as an open-collector output
  PinAttributeMap.canUseOpenEmitter (property) — Whether the pin supports an open-emitter output
  PinAttributeMap.isUsingOpenEmitter (property) — Whether the pin is configured as an open-emitter output
  PinAttributeMap.capabilities (property)
  PinAttributeMap.activeCapabilities (property)
  PinAttributeMap.activeCapability (property)
  PinAttributeMap.providesPower (property)
  PinAttributeMap.requiresPower (property)
  PinAttributeMap.providesGround (property)
  PinAttributeMap.requiresGround (property)
  PinAttributeMap.providesVoltage (property)
  PinAttributeMap.requiresVoltage (property)
  PinAttributeMap.requiredVoltageTolerance (property) — Allowed relative deviation from requiresVoltage, e.g
  PinAttributeMap.doNotConnect (property)
  PinAttributeMap.includeInBoardPinout (property)
  PinAttributeMap.highlightColor (property)
  PinAttributeMap.mustBeConnected (property)
  PinAttributeMap.canUseInternalPullup (property)
  PinAttributeMap.isUsingInternalPullup (property)
  PinAttributeMap.needsExternalPullup (property)
  PinAttributeMap.canUseInternalPulldown (property)
  PinAttributeMap.isUsingInternalPulldown (property)
  PinAttributeMap.needsExternalPulldown (property)
  PinAttributeMap.canUseOpenDrain (property)
  PinAttributeMap.isUsingOpenDrain (property)
  PinAttributeMap.canUsePushPull (property)
  PinAttributeMap.isUsingPushPull (property)
  PinAttributeMap.shouldHaveDecouplingCapacitor (property)
  PinAttributeMap.recommendedDecouplingCapacitorCapacitance (property)
  PinAttributeMap.isGpio (property)
PinCapability (type) [lines 821-822] [category: Prop types]
PinCompatibleVariant (interface) [lines 824-829] [2 members] [category: Prop types]
  PinCompatibleVariant.manufacturerPartNumber (property)
  PinCompatibleVariant.supplierPartNumber (property)
PinLabelsProp<PinNumber extends string = string, PinLabel extends string = string> (type) [lines 831-832] [category: Prop types]
PinSideDefinition (interface) [lines 834-840] [2 members] [category: Prop types] — Required pins, direction
  PinSideDefinition.pins (property)
  PinSideDefinition.direction (property)
PinSideDefinitionInput (type) [lines 842-843] [category: Prop types]
PinVariant (type) [lines 845-846] [category: Prop types]
Point (type) [lines 848-849] [category: Prop types]
PortHints (type) [lines 851-852] [category: Prop types]
PotentiometerPinLabels (type) [lines 854-855] [category: Prop types]
PotentiometerPinVariant (type) [lines 857-858] [category: Prop types]
PreflightRoutingCheckPolicy (type) [lines 860-861] [category: Prop types]
RelativeRouteLength (interface) [lines 863-872] [3 members] [category: Prop types] — Required reference — A length measured from the selected signals'…
  RelativeRouteLength.reference (property)
  RelativeRouteLength.of (property)
  RelativeRouteLength.offset (property) — Offset added to the reference distance
ResistorPinLabels (type) [lines 874-875] [category: Prop types]
ResonatorPinVariant (type) [lines 877-878] [category: Prop types]
RouteLength (type) [lines 880-881] [category: Prop types]
SchematicLengthUnit (type) [lines 883-884] [category: Prop types]
SchematicOrientation (type) [lines 886-887] [category: Prop types]
SchematicPinArrangement (type) [lines 889-890] [category: Prop types]
SchematicPinLabel (type) [lines 892-893] [category: Prop types]
SchematicPinStyle (type) [lines 895-896] [category: Prop types]
SchematicPortArrangement (interface) [lines 898-899] [category: Prop types]
SchematicPortArrangementWithPinCounts (interface) [lines 901-911] [4 members] [category: Prop types] — Specifies the number of pins on each side of the…
  SchematicPortArrangementWithPinCounts.leftPinCount (property)
  SchematicPortArrangementWithPinCounts.topPinCount (property)
  SchematicPortArrangementWithPinCounts.rightPinCount (property)
  SchematicPortArrangementWithPinCounts.bottomPinCount (property)
SchematicPortArrangementWithSides (interface) [lines 913-922] [4 members] [category: Prop types]
  SchematicPortArrangementWithSides.leftSide (property)
  SchematicPortArrangementWithSides.topSide (property)
  SchematicPortArrangementWithSides.rightSide (property)
  SchematicPortArrangementWithSides.bottomSide (property)
SchematicPortArrangementWithSizes (interface) [lines 924-933] [4 members] [category: Prop types]
  SchematicPortArrangementWithSizes.leftSize (property)
  SchematicPortArrangementWithSizes.topSize (property)
  SchematicPortArrangementWithSizes.rightSize (property)
  SchematicPortArrangementWithSizes.bottomSize (property)
SchematicSheetSize (type) [lines 935-936] [category: Prop types]
SchematicSymbolSize (type) [lines 938-939] [category: Prop types]
SchStyle (interface) [lines 941-946] [2 members] [category: Prop types]
  SchStyle.defaultPassiveSize (property)
  SchStyle.defaultCapacitorOrientation (property)
SelectionResult (type) [lines 948-949] [category: Prop types]
SelectionResultComponent (interface) [lines 951-961] [4 members] [category: Prop types] — Required getPort, getPorts, getPcbComponent, getSourceComponent
  SelectionResultComponent.getPort (property)
  SelectionResultComponent.getPorts (property)
  SelectionResultComponent.getPcbComponent (property)
  SelectionResultComponent.getSourceComponent (property)
SelectionResultNet (interface) [lines 963-967] [1 members] [category: Prop types] — Required getSourceNet
  SelectionResultNet.getSourceNet (property)
SelectionResultPort (interface) [lines 969-975] [2 members] [category: Prop types] — Required getPcbPort, getSourcePort
  SelectionResultPort.getPcbPort (property)
  SelectionResultPort.getSourcePort (property)
SpiceModelElement (type) [lines 977-978] [category: Prop types]
SpiceModelProps (interface) [lines 980-986] [2 members] [category: Prop types] — Required source
  SpiceModelProps.source (property)
  SpiceModelProps.spicePinMapping (property)
SpiceOptions (interface) [lines 988-997] [4 members] [category: Prop types]
  SpiceOptions.method (property)
  SpiceOptions.reltol (property)
  SpiceOptions.abstol (property)
  SpiceOptions.vntol (property)
SupplierName (type) [lines 999-1000] [category: Prop types]
SupplierPartNumbers (type) [lines 1002-1003] [category: Prop types]
SymbolProp (type) [lines 1005-1006] [category: Prop types]
TestpointConnections (type) [lines 1008-1009] [category: Prop types]
TraceSpacing (type) [lines 1011-1013] [category: Prop types] — Centreline distance in mm, or a multiple of the larger…
VoltageSourcePinLabels (type) [lines 1015-1016] [category: Prop types]
WaveShape (type) [lines 1018-1019] [category: Prop types]

## Footprint strings — `api-footprint-strings.md`

footprint strings (type) [lines 5-223] [108 members] [category: Footprint strings] — Valid footprint functions — a footprint string is a function…
  footprint strings.dip (property)
  footprint strings.dpak (property)
  footprint strings.d2pak (property)
  footprint strings.to252 (property)
  footprint strings.to263 (property)
  footprint strings.cap (property)
  footprint strings.crystal (property)
  footprint strings.res (property)
  footprint strings.diode (property)
  footprint strings.led (property)
  footprint strings.led2835 (property)
  footprint strings.led5050 (property)
  footprint strings.lr (property)
  footprint strings.qfp (property)
  footprint strings.quad (property)
  footprint strings.bga (property)
  footprint strings.qfn (property)
  footprint strings.tqfp (property)
  footprint strings.soic (property)
  footprint strings.mlp (property)
  footprint strings.ssop (property)
  footprint strings.tssop (property)
  footprint strings.dfn (property)
  footprint strings.do219ad (property)
  footprint strings.pinrow (property)
  footprint strings.headermodule (property)
  footprint strings.smdpinheader (property)
  footprint strings.axial (property)
  footprint strings.radial (property)
  footprint strings.rj45 (property)
  footprint strings.hc49 (property)
  footprint strings.to220 (property)
  footprint strings.to220f (property)
  footprint strings.sot363 (property)
  footprint strings.sot886 (property)
  footprint strings.sot457 (property)
  footprint strings.sot563 (property)
  footprint strings.sot723 (property)
  footprint strings.sot23 (property)
  footprint strings.sot25 (property)
  footprint strings.sot (property)
  footprint strings.sot143 (property)
  footprint strings.sot323 (property)
  footprint strings.sot89 (property)
  footprint strings.sot343 (property)
  footprint strings.sod323w (property)
  footprint strings.smc (property)
  footprint strings.minimelf (property)
  footprint strings.melf (property)
  footprint strings.jst (property)
  footprint strings.micromelf (property)
  footprint strings.ms013 (property)
  footprint strings.ms012 (property)
  footprint strings.lqfp (property)
  footprint strings.lga (property)
  footprint strings.sma (property)
  footprint strings.smf (property)
  footprint strings.smb (property)
  footprint strings.smbf (property)
  footprint strings.potentiometer (property)
  footprint strings.electrolytic (property)
  footprint strings.sod923 (property)
  footprint strings.sod323 (property)
  footprint strings.sod323he (property)
  footprint strings.sod80 (property)
  footprint strings.sod882 (property)
  footprint strings.sod882d (property)
  footprint strings.sod723 (property)
  footprint strings.sod523 (property)
  footprint strings.sod323f (property)
  footprint strings.sod323fl (property)
  footprint strings.sod128 (property)
  footprint strings.sod123f (property)
  footprint strings.sod123fl (property)
  footprint strings.sod123 (property)
  footprint strings.sod123w (property)
  footprint strings.sod110 (property)
  footprint strings.to92 (property)
  footprint strings.to92s (property)
  footprint strings.to92l (property)
  footprint strings.sot223 (property)
  footprint strings.m2host (property)
  footprint strings.son (property)
  footprint strings.vson (property)
  footprint strings.wson (property)
  footprint strings.vssop (property)
  footprint strings.msop (property)
  footprint strings.sot23w (property)
  footprint strings.pushbutton (property)
  footprint strings.smdpushbutton (property)
  footprint strings.smdslideswitch (property)
  footprint strings.fpc (property)
  footprint strings.stampboard (property)
  footprint strings.stampreceiver (property)
  footprint strings.breakoutheaders (property)
  footprint strings.smtpad (property)
  footprint strings.platedhole (property)
  footprint strings.smdpads (property)
  footprint strings.pad (property)
  footprint strings.solderjumper (property)
  footprint strings.usba (property)
  footprint strings.usbmicro (property)
  footprint strings.usbcmidmount (property)
  footprint strings.params (property)
  footprint strings.soup (property)
  footprint strings.circuitJson (property)
  footprint strings.json (property)
  footprint strings.getFootprintNames (property)

## Helpers — `api-helpers.md`

sel (function) [lines 5-8] [category: Helpers] — Typed selector builder — sel.U1.VCC is ".U1 > .VCC", sel.net.GND…
useChip (function) [lines 10-12] [category: Helpers]
useResistor (function) [lines 14-16] [category: Helpers]
useCapacitor (function) [lines 18-20] [category: Helpers]
useDiode (function) [lines 22-24] [category: Helpers]
createUseComponent (function) [lines 26-29] [category: Helpers]
