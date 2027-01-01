//! Every word of tscircuit with the properties that it knows, so that one which is misspelt is refused and not passed over.
//!
//! Made from `@tscircuit/props` 0.0.751 (MIT, `core/licences/tscircuit.txt`) and the words of tscircuit's core at da6ca1e. What
//! Rev0 does with each is in `words.rs`.
//!
//! Nothing here decides: it is a list, and that of another program.

/// What everything with a place has.
const PLACED: &[&str] = &[
    "footprint", "layer", "name", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
    "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode",
    "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative",
    "schMarginBottom", "schMarginLeft", "schMarginRight", "schMarginTop", "schMarginX", "schMarginY", "schRelative",
    "schRotation", "schStyle", "schX", "schY", "shouldBeOnEdgeOfBoard", "symbol",
];

/// What every part has besides.
const PART: &[&str] = &[
    "allowOffBoard", "cadModel", "connections", "datasheetUrl", "displayName", "doNotPlace", "isSmt", "key",
    "kicadFootprintMetadata", "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn", "obstructsWithinBounds",
    "pinAttributes", "schSectionName", "schSheetName", "showAsTranslucentModel", "supplierPartNumbers", "symbolName",
];

/// What everything that holds others has besides.
const HELD: &[&str] = &[
    "_subcircuitCachingEnabled", "alignItems", "autorouter", "autorouterEffortLevel", "autorouterVersion", "bomDisabled",
    "border", "cellBorder", "circuitJson", "defaultSchematicLengthUnit", "defaultTraceWidth", "emptyArea", "exposeNets",
    "exposedNets", "filledArea", "flex", "flexColumn", "flexDirection", "flexRow", "gap", "grid", "gridCols", "gridColumnGap",
    "gridGap", "gridRowGap", "gridRows", "gridTemplate", "gridTemplateColumns", "gridTemplateRows", "height", "justifyContent",
    "key", "layoutMode", "manualEdits", "matchAdapt", "matchAdaptTemplate", "minBoardEdgeClearance",
    "minPadEdgeToPadEdgeClearance", "minPlatedHoleDrillEdgeToDrillEdgeClearance", "minTraceToHoleEdgeClearance",
    "minTraceToPadEdgeClearance", "minTraceWidth", "minViaEdgeToPadEdgeClearance", "minViaHoleDiameter",
    "minViaHoleEdgeToViaHoleEdgeClearance", "minViaPadDiameter", "nominalTraceWidth", "outline", "outlineOffsetX",
    "outlineOffsetY", "pack", "packOrderStrategy", "packPlacementStrategy", "padding", "paddingBottom", "paddingLeft",
    "paddingRight", "paddingTop", "paddingX", "paddingY", "partsEngine", "pcbAlignItems", "pcbAnchorAlignment", "pcbFlex",
    "pcbFlexColumn", "pcbFlexDirection", "pcbFlexGap", "pcbFlexRow", "pcbGap", "pcbGrid", "pcbGridCols", "pcbGridColumnGap",
    "pcbGridGap", "pcbGridRowGap", "pcbGridRows", "pcbGridTemplate", "pcbGridTemplateColumns", "pcbGridTemplateRows",
    "pcbHeight", "pcbJustifyContent", "pcbLayout", "pcbPack", "pcbPackGap", "pcbPadding", "pcbPaddingBottom", "pcbPaddingLeft",
    "pcbPaddingRight", "pcbPaddingTop", "pcbRouteCache", "pcbWidth", "placementDrcChecksDisabled", "position",
    "preflightRoutingCheckPolicy", "routingDisabled", "schAlignItems", "schAutoLayoutEnabled", "schFlex", "schFlexColumn",
    "schFlexDirection", "schFlexGap", "schFlexRow", "schGap", "schGrid", "schGridCols", "schGridColumnGap", "schGridGap",
    "schGridRowGap", "schGridRows", "schGridTemplate", "schGridTemplateColumns", "schGridTemplateRows", "schHeight",
    "schJustifyContent", "schLayout", "schMatchAdapt", "schMaxTraceDistance", "schPack", "schPadding", "schPaddingBottom",
    "schPaddingLeft", "schPaddingRight", "schPaddingTop", "schPinArrangement", "schPinSpacing", "schPinStyle", "schSheetName",
    "schTitle", "schTraceAutoLabelEnabled", "schWidth", "showAsSchematicBox", "square", "width",
];

/// A word, the lists that it shares with others, and its own properties.
pub(super) const WORDS: &[(&str, &[&[&str]], &[&str])] = &[
    ("ammeter", &[PLACED, PART], &["color", "graphCenter", "graphCurrentPerDiv", "graphDisplayName", "graphVerticalOffset"]),
    (
        "analogacsweepsimulation",
        &[],
        &[
            "graphIndependentAxes", "name", "sampleCount", "samplesPerInterval", "spiceEngine", "spiceOptions",
            "startFrequency", "stopFrequency", "sweepType",
        ],
    ),
    ("analogdcoperatingpointsimulation", &[], &["graphIndependentAxes", "name", "spiceEngine", "spiceOptions"]),
    (
        "analogdcsweepsimulation",
        &[],
        &[
            "graphIndependentAxes", "name", "spiceEngine", "spiceOptions", "sweepSource", "sweepStart", "sweepStep",
            "sweepStop",
        ],
    ),
    (
        "analogsimulation",
        &[],
        &[
            "duration", "graphIndependentAxes", "name", "simulationType", "spiceEngine", "spiceOptions", "startTime",
            "timePerStep",
        ],
    ),
    (
        "analogsweepparameter",
        &[],
        &[
            "capacitorRef", "currentSourceRef", "inductorRef", "name", "net", "parameterType", "resistorRef", "start", "step",
            "stop", "values",
        ],
    ),
    (
        "analogtransientsimulation",
        &[],
        &[
            "duration", "graphIndependentAxes", "name", "spiceEngine", "spiceOptions", "startTime", "timePerStep",
        ],
    ),
    (
        "antenna",
        &[PLACED],
        &[
            "allowOffBoard", "antennaShape", "cadModel", "datasheetUrl", "displayName", "doNotPlace", "frequencyBand", "isSmt",
            "key", "kicadFootprintMetadata", "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn",
            "obstructsWithinBounds", "pcbPath", "pinAttributes", "schSectionName", "schSheetName", "showAsTranslucentModel",
            "supplierPartNumbers", "symbolName",
        ],
    ),
    (
        "autoroutingphase",
        &[],
        &[
            "addTestPoints", "algorithmFn", "autorouter", "busFanoutDirections", "connection", "connections",
            "fanoutBoundaryPadding", "fanoutPourNetMap", "fanoutRoutingLayers", "key", "minBoardEdgeClearance",
            "minPadEdgeToPadEdgeClearance", "minPlatedHoleDrillEdgeToDrillEdgeClearance", "minTraceToHoleEdgeClearance",
            "minTraceToPadEdgeClearance", "minTraceWidth", "minViaEdgeToPadEdgeClearance", "minViaHoleDiameter",
            "minViaHoleEdgeToViaHoleEdgeClearance", "minViaPadDiameter", "name", "pcbTracePaths", "phaseIndex",
            "preflightRoutingCheckPolicy", "region", "reroute", "testPointClearance", "testPointDiameter", "testPointLayer",
            "testPointMaxDetour", "testPointMinProbeSpacing",
        ],
    ),
    ("battery", &[PLACED, PART], &["capacity", "schOrientation", "standard", "voltage"]),
    (
        "board",
        &[PLACED, HELD],
        &[
            "allowBlindAndBuriedVias", "anchorAlignment", "automaticPoursEnabled", "boardAnchorAlignment",
            "boardAnchorPosition", "borderRadius", "bottomSilkscreenColor", "bottomSolderMaskColor", "defaultSolderPasteMargin",
            "defaultViaTenting", "doubleSidedAssembly", "enableViaStitching", "fabricatorPreset", "isViaInPadAllowed", "layers",
            "material", "mountGap", "mountOrientation", "mountRotation", "mountRotationAnchor", "mountedTo", "routeRemaining",
            "schematicDisabled", "silkscreenColor", "solderMaskColor", "thickness", "title", "topSilkscreenColor",
            "topSolderMaskColor", "viaStitchPitch",
        ],
    ),
    (
        "breakout",
        &[PLACED, HELD],
        &[
            "busFanoutDirections", "connections", "fanoutBoundaryPadding", "fanoutMargin", "fanoutPourNetMap",
            "fanoutRoutingLayers", "pcbTracePaths",
        ],
    ),
    (
        "breakoutpoint",
        &[],
        &[
            "connection", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
            "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode",
            "pcbRelative", "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative",
            "shouldBeOnEdgeOfBoard",
        ],
    ),
    (
        "bug",
        &[PLACED, PART],
        &[
            "externallyConnectedPins", "internalCircuit", "internallyConnectedPins", "noConnect", "noSchematicRepresentation",
            "pcbPinLabels", "pinCompatibleVariants", "pinLabels", "schCombineSameNamedPins", "schHeight", "schPinArrangement",
            "schPinSpacing", "schPinStyle", "schPortArrangement", "schShowInternalCircuit", "schWidth", "showPinAliases",
            "spiceModel",
        ],
    ),
    (
        "bus",
        &[],
        &[
            "connections", "lengthMatchTo", "lengthTolerance", "maxLength", "maxLengthSkew", "minLength", "name",
            "pcbAllowedLayers", "pcbSpacingToOtherSignals", "pcbTraceSpacing", "pcbTraceWidth", "preferredLayer",
            "preferredLayers", "routingPhaseIndex", "targetImpedance", "targetImpedanceMax", "targetImpedanceMin",
            "targetLength",
        ],
    ),
    ("cadassembly", &[], &["originalLayer"]),
    (
        "cadmodel",
        &[],
        &[
            "model", "modelBoardNormalDirection", "modelBounds", "modelOriginPosition", "modelUnitToMmScale", "modelUrl",
            "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbOffsetX", "pcbOffsetY", "pcbRightEdgeX", "pcbRotationOffset", "pcbTopEdgeY",
            "pcbX", "pcbY", "pcbZ", "positionOffset", "rotationOffset", "showAsTranslucentModel", "size", "stepUrl",
            "zOffsetFromSurface",
        ],
    ),
    (
        "capacitor",
        &[PLACED, PART],
        &[
            "bypassFor", "bypassTo", "capacitance", "decouplingFor", "decouplingTo", "maxDecouplingTraceLength",
            "maxVoltageRating", "polarized", "schOrientation", "schShowRatings", "schSize",
        ],
    ),
    (
        "chip",
        &[PLACED, PART],
        &[
            "externallyConnectedPins", "internalCircuit", "internallyConnectedPins", "noConnect", "noSchematicRepresentation",
            "pcbPinLabels", "pinCompatibleVariants", "pinLabels", "schCombineSameNamedPins", "schHeight", "schPinArrangement",
            "schPinSpacing", "schPinStyle", "schPortArrangement", "schShowInternalCircuit", "schWidth", "showPinAliases",
            "spiceModel",
        ],
    ),
    (
        "component",
        &[PLACED],
        &[
            "allowOffBoard", "cadModel", "datasheetUrl", "displayName", "doNotPlace", "isSmt", "key", "kicadFootprintMetadata",
            "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn", "obstructsWithinBounds", "pinAttributes",
            "schSectionName", "schSheetName", "showAsTranslucentModel", "supplierPartNumbers", "symbolName",
        ],
    ),
    (
        "connector",
        &[PLACED, PART],
        &[
            "externallyConnectedPins", "internalCircuit", "internallyConnectedPins", "noConnect", "noSchematicRepresentation",
            "pcbPinLabels", "pinCompatibleVariants", "pinCount", "pinLabels", "schCombineSameNamedPins", "schHeight",
            "schPinArrangement", "schPinSpacing", "schPinStyle", "schPortArrangement", "schShowInternalCircuit", "schWidth",
            "showPinAliases", "spiceModel", "standard",
        ],
    ),
    ("constrainedlayout", &[], &["name", "pcbOnly", "schOnly"]),
    (
        "constraint",
        &[],
        &[
            "bottom", "centerToCenter", "edgeToEdge", "for", "left", "pcb", "right", "sameX", "sameY", "top", "xDist", "yDist",
        ],
    ),
    (
        "copperpour",
        &[],
        &[
            "boardEdgeMargin", "clearance", "connectsTo", "coveredWithSolderMask", "crosshatch", "crosshatchPitch",
            "crosshatchWidth", "cutoutMargin", "layer", "name", "outline", "padMargin", "traceMargin", "unbroken",
            "useThermalReliefs",
        ],
    ),
    (
        "coppertext",
        &[],
        &[
            "anchorAlignment", "font", "fontSize", "knockout", "layer", "layers", "mirrored", "pcbBottomEdgeY", "pcbLeftEdgeX",
            "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX",
            "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "text",
        ],
    ),
    (
        "courtyardcircle",
        &[],
        &[
            "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop",
            "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative",
            "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "radius", "relative", "shouldBeOnEdgeOfBoard",
        ],
    ),
    (
        "courtyardoutline",
        &[],
        &[
            "color", "isClosed", "isStrokeDashed", "layer", "outline", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
            "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle",
            "pcbSx", "relative", "shouldBeOnEdgeOfBoard", "strokeWidth",
        ],
    ),
    (
        "courtyardrect",
        &[],
        &[
            "color", "hasStroke", "height", "isFilled", "isStrokeDashed", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX",
            "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX",
            "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "strokeWidth", "width",
        ],
    ),
    ("crystal", &[PLACED, PART], &["frequency", "loadCapacitance", "maxTraceLength", "pinVariant", "schOrientation"]),
    (
        "currentsource",
        &[PLACED, PART],
        &[
            "acMagnitude", "acPhase", "current", "dutyCycle", "frequency", "peakToPeakCurrent", "phase", "waveShape",
        ],
    ),
    ("custom", &[], &[]),
    (
        "cutout",
        &[],
        &[
            "height", "name", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
            "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode",
            "pcbRelative", "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "points", "radius", "relative",
            "shape", "shouldBeOnEdgeOfBoard", "width",
        ],
    ),
    (
        "differentialpair",
        &[],
        &[
            "lengthMatchTo", "lengthTolerance", "maxLength", "maxLengthSkew", "maxUncoupledLength", "minLength", "name",
            "negativeConnection", "pcbSpacingToOtherSignals", "pcbTraceGap", "positiveConnection",
            "targetDifferentialImpedance", "targetDifferentialImpedanceMax", "targetDifferentialImpedanceMin", "targetLength",
        ],
    ),
    (
        "diode",
        &[PLACED, PART],
        &[
            "avalanche", "photo", "pinLabels", "schOrientation", "schSize", "schottky", "standard", "tvs", "variant", "zener",
        ],
    ),
    ("drccheck", &[], &["checkFn", "name"]),
    (
        "fabricationnotedimension",
        &[],
        &[
            "arrowSize", "centerToCenter", "color", "font", "fontSize", "from", "innerEdgeToEdge", "layer", "offset",
            "offsetDirection", "outerEdgeToEdge", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop",
            "pcbMarginX", "pcbMarginY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle", "pcbSx", "relative",
            "shouldBeOnEdgeOfBoard", "text", "to", "units",
        ],
    ),
    (
        "fabricationnotepath",
        &[],
        &[
            "color", "hasStroke", "isFilled", "layer", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop",
            "pcbMarginX", "pcbMarginY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle", "pcbSx", "relative",
            "route", "shouldBeOnEdgeOfBoard", "strokeWidth",
        ],
    ),
    (
        "fabricationnoterect",
        &[],
        &[
            "color", "cornerRadius", "hasStroke", "height", "isFilled", "isStrokeDashed", "layer", "pcbBottomEdgeY",
            "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY",
            "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "strokeWidth", "width",
        ],
    ),
    (
        "fabricationnotetext",
        &[],
        &[
            "anchorAlignment", "color", "font", "fontSize", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom",
            "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY",
            "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx",
            "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "text",
        ],
    ),
    ("fanout", &[], &["busFanoutDirections", "fanoutBoundaryPadding", "fanoutPourNetMap", "fanoutRoutingLayers"]),
    (
        "fanoutpoint",
        &[],
        &[
            "connection", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
            "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode",
            "pcbRelative", "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative",
            "shouldBeOnEdgeOfBoard",
        ],
    ),
    (
        "fiducial",
        &[PLACED],
        &[
            "allowOffBoard", "cadModel", "datasheetUrl", "displayName", "doNotPlace", "isSmt", "key", "kicadFootprintMetadata",
            "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn", "obstructsWithinBounds", "padDiameter",
            "pinAttributes", "schSectionName", "schSheetName", "showAsTranslucentModel", "soldermaskPullback",
            "supplierPartNumbers", "symbolName",
        ],
    ),
    ("footprint", &[], &["circuitJson", "cutoutApertureDirection", "insertionDirection", "name", "originalLayer", "src"]),
    ("fuse", &[PLACED, PART], &["currentRating", "schOrientation", "schShowRatings", "voltageRating"]),
    ("group", &[PLACED, HELD], &["connections", "subcircuit"]),
    (
        "hole",
        &[],
        &[
            "coveredWithSolderMask", "diameter", "height", "layer", "name", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom",
            "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY",
            "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx",
            "pcbTopEdgeY", "pcbX", "pcbY", "radius", "relative", "shape", "shouldBeOnEdgeOfBoard", "solderMaskMargin", "width",
        ],
    ),
    ("inductor", &[PLACED, PART], &["inductance", "maxCurrentRating", "schOrientation"]),
    (
        "interconnect",
        &[PLACED],
        &[
            "allowOffBoard", "cadModel", "datasheetUrl", "displayName", "doNotPlace", "internallyConnectedPins", "isSmt", "key",
            "kicadFootprintMetadata", "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn", "obstructsWithinBounds",
            "pinAttributes", "pinLabels", "schSectionName", "schSheetName", "showAsTranslucentModel", "standard",
            "supplierPartNumbers", "symbolName",
        ],
    ),
    ("jscad", &[], &[]),
    (
        "jumper",
        &[PLACED, PART],
        &[
            "internallyConnectedPins", "pcbPinLabels", "pinCount", "pinLabels", "schDirection", "schHeight",
            "schPinArrangement", "schPinSpacing", "schPinStyle", "schPortArrangement", "schWidth",
        ],
    ),
    (
        "keepout",
        &[],
        &[
            "allowPlacements", "allowTraces", "excludeRefs", "height", "layer", "layers", "pcbBottomEdgeY", "pcbLeftEdgeX",
            "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX",
            "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "radius", "relative", "shape", "shouldBeOnEdgeOfBoard", "warningOnly",
            "width",
        ],
    ),
    ("led", &[PLACED, PART], &["color", "laser", "pinLabels", "schDisplayValue", "schOrientation", "schSize", "wavelength"]),
    (
        "mosfet",
        &[PLACED, PART],
        &[
            "channelType", "mosfetMode", "pinLabels", "symbolDrainSide", "symbolGateSide", "symbolSourceSide",
        ],
    ),
    (
        "mountedboard",
        &[PLACED, HELD],
        &[
            "boardToBoardDistance", "connections", "externallyConnectedPins", "internallyConnectedPins",
            "manufacturerPartNumber", "mfn", "mountOrientation", "mpn", "noSchematicRepresentation", "pcbPinLabels",
            "pinCompatibleVariants", "pinLabels", "schPortArrangement", "showPinAliases",
        ],
    ),
    (
        "net",
        &[],
        &[
            "connectsTo", "highlightColor", "isGroundNet", "isPowerNet", "minTraceClearance", "name", "nominalTraceWidth",
            "routingPhaseIndex",
        ],
    ),
    ("netlabel", &[], &["anchorSide", "connection", "connectsTo", "inline", "net", "schRotation", "schX", "schY"]),
    ("opamp", &[PLACED, PART], &[]),
    (
        "panel",
        &[PLACED],
        &[
            "_subcircuitCachingEnabled", "alignItems", "anchorAlignment", "boardGap", "border", "cellBorder", "cellHeight",
            "cellWidth", "col", "connections", "edgePadding", "edgePaddingBottom", "edgePaddingLeft", "edgePaddingRight",
            "edgePaddingTop", "flex", "flexColumn", "flexDirection", "flexRow", "gap", "grid", "gridCols", "gridColumnGap",
            "gridGap", "gridRowGap", "gridRows", "gridTemplate", "gridTemplateColumns", "gridTemplateRows", "height",
            "justifyContent", "key", "layoutMode", "matchAdapt", "matchAdaptTemplate", "maxHeight", "maxWidth", "minHeight",
            "minTraceWidth", "minWidth", "mouseBites", "noSolderMask", "nominalTraceWidth", "pack", "packOrderStrategy",
            "packPlacementStrategy", "padding", "paddingBottom", "paddingLeft", "paddingRight", "paddingTop", "paddingX",
            "paddingY", "panelizationMethod", "pcbAlignItems", "pcbAnchorAlignment", "pcbFlex", "pcbFlexColumn",
            "pcbFlexDirection", "pcbFlexGap", "pcbFlexRow", "pcbGap", "pcbGrid", "pcbGridCols", "pcbGridColumnGap",
            "pcbGridGap", "pcbGridRowGap", "pcbGridRows", "pcbGridTemplate", "pcbGridTemplateColumns", "pcbGridTemplateRows",
            "pcbHeight", "pcbJustifyContent", "pcbLayout", "pcbPack", "pcbPackGap", "pcbPadding", "pcbPaddingBottom",
            "pcbPaddingLeft", "pcbPaddingRight", "pcbPaddingTop", "pcbWidth", "position", "row", "schAlignItems", "schFlex",
            "schFlexColumn", "schFlexDirection", "schFlexGap", "schFlexRow", "schGap", "schGrid", "schGridCols",
            "schGridColumnGap", "schGridGap", "schGridRowGap", "schGridRows", "schGridTemplate", "schGridTemplateColumns",
            "schGridTemplateRows", "schHeight", "schJustifyContent", "schLayout", "schMatchAdapt", "schPack", "schPadding",
            "schPaddingBottom", "schPaddingLeft", "schPaddingRight", "schPaddingTop", "schPinArrangement", "schPinSpacing",
            "schPinStyle", "schSheetName", "schTitle", "schWidth", "showAsSchematicBox", "tabCountPerEdge", "tabLength",
            "tabWidth", "vScore", "width",
        ],
    ),
    (
        "paneltab",
        &[],
        &[
            "boardEdge", "boardName", "centerOffsetFromBoardBottomEdge", "centerOffsetFromBoardLeftEdge",
            "centerOffsetFromBoardRightEdge", "centerOffsetFromBoardTopEdge", "tabWidth",
        ],
    ),
    ("paneltabkeepout", &[], &["boardEdge", "boardName", "from", "to"]),
    ("pcbbend", &[], &["bendAngle", "bendRadius", "bendSide", "name", "tearReliefRadius", "x1", "x2", "y1", "y2"]),
    (
        "pcbnotedimension",
        &[],
        &[
            "arrowSize", "centerToCenter", "color", "font", "fontSize", "from", "innerEdgeToEdge", "layer", "offset",
            "offsetDirection", "outerEdgeToEdge", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop",
            "pcbMarginX", "pcbMarginY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle", "pcbSx", "relative",
            "shouldBeOnEdgeOfBoard", "text", "to", "units",
        ],
    ),
    (
        "pcbnoteline",
        &[],
        &[
            "color", "isDashed", "layer", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX",
            "pcbMarginY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle", "pcbSx", "relative",
            "shouldBeOnEdgeOfBoard", "strokeWidth", "x1", "x2", "y1", "y2",
        ],
    ),
    (
        "pcbnotepath",
        &[],
        &[
            "color", "layer", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY",
            "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle", "pcbSx", "relative", "route",
            "shouldBeOnEdgeOfBoard", "strokeWidth",
        ],
    ),
    (
        "pcbnoterect",
        &[],
        &[
            "color", "cornerRadius", "hasStroke", "height", "isFilled", "isStrokeDashed", "layer", "pcbBottomEdgeY",
            "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY",
            "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "strokeWidth", "width",
        ],
    ),
    (
        "pcbnotetext",
        &[],
        &[
            "anchorAlignment", "color", "font", "fontSize", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom",
            "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY",
            "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx",
            "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "text",
        ],
    ),
    (
        "pcbreturncurrentexcitation",
        &[],
        &[
            "current", "ground", "load", "loadImpedance", "name", "returnSink", "returnSinkLayer", "returnSource",
            "returnSourceLayer", "source", "sourceImpedance", "trace",
        ],
    ),
    ("pcbreturncurrentsimulation", &[], &["name"]),
    (
        "pcbsoldermaskopening",
        &[],
        &[
            "height", "layer", "name", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
            "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode",
            "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "points",
            "radius", "relative", "shape", "shouldBeOnEdgeOfBoard", "width",
        ],
    ),
    (
        "pcbstiffener",
        &[],
        &[
            "adhesiveThickness", "height", "layer", "material", "name", "outline", "pcbBottomEdgeY", "pcbLeftEdgeX",
            "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX",
            "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shape", "shouldBeOnEdgeOfBoard", "thickness", "width",
        ],
    ),
    ("pcbtrace", &[], &["layer", "route", "thickness"]),
    (
        "pinheader",
        &[PLACED, PART],
        &[
            "connectsFromAbove", "connectsFromBelow", "doubleRow", "facingDirection", "gender", "holeDiameter",
            "pcbOrientation", "pcbPinLabels", "pinCount", "pinLabels", "pitch", "platedDiameter", "rightAngle",
            "schFacingDirection", "schHeight", "schPinArrangement", "schPinSpacing", "schPinStyle", "schWidth",
            "showSilkscreenPinLabels",
        ],
    ),
    (
        "pinout",
        &[PLACED, PART],
        &[
            "externallyConnectedPins", "internalCircuit", "internallyConnectedPins", "noConnect", "noSchematicRepresentation",
            "pcbPinLabels", "pinCompatibleVariants", "pinLabels", "schCombineSameNamedPins", "schHeight", "schPinArrangement",
            "schPinSpacing", "schPinStyle", "schPortArrangement", "schShowInternalCircuit", "schWidth", "showPinAliases",
            "spiceModel",
        ],
    ),
    (
        "platedhole",
        &[],
        &[
            "connectsTo", "coveredWithSolderMask", "holeDiameter", "holeHeight", "holeOffsetX", "holeOffsetY", "holeShape",
            "holeWidth", "innerHeight", "innerWidth", "name", "outerDiameter", "outerHeight", "outerWidth", "padDiameter",
            "padOutline", "padShape", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight",
            "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode",
            "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "portHints",
            "rectBorderRadius", "rectPad", "rectPadHeight", "rectPadWidth", "relative", "shape", "shouldBeOnEdgeOfBoard",
            "solderMaskMargin",
        ],
    ),
    (
        "port",
        &[PLACED],
        &[
            "aliases", "connectsTo", "direction", "hasInversionCircle", "kicadPinMetadata", "layers", "pinNumber",
            "schPinLabelFontSize", "schStemLength",
        ],
    ),
    ("potentiometer", &[PLACED, PART], &["maxResistance", "pinVariant"]),
    (
        "powersource",
        &[PLACED],
        &[
            "allowOffBoard", "cadModel", "datasheetUrl", "displayName", "doNotPlace", "isSmt", "key", "kicadFootprintMetadata",
            "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn", "obstructsWithinBounds", "pinAttributes",
            "schSectionName", "schSheetName", "showAsTranslucentModel", "supplierPartNumbers", "symbolName", "voltage",
        ],
    ),
    (
        "pushbutton",
        &[PLACED, PART],
        &[
            "externallyConnectedPins", "internalCircuit", "internallyConnectedPins", "noConnect", "noSchematicRepresentation",
            "pcbPinLabels", "pinCompatibleVariants", "pinLabels", "schCombineSameNamedPins", "schHeight", "schPinArrangement",
            "schPinSpacing", "schPinStyle", "schPortArrangement", "schShowInternalCircuit", "schWidth", "showPinAliases",
            "spiceModel",
        ],
    ),
    (
        "resistor",
        &[PLACED, PART],
        &[
            "pulldownFor", "pulldownTo", "pullupFor", "pullupTo", "resistance", "schOrientation", "schSize", "tolerance",
        ],
    ),
    (
        "resonator",
        &[PLACED],
        &[
            "allowOffBoard", "cadModel", "datasheetUrl", "displayName", "doNotPlace", "frequency", "isSmt", "key",
            "kicadFootprintMetadata", "kicadSymbolMetadata", "loadCapacitance", "manufacturerPartNumber", "mfn", "mpn",
            "obstructsWithinBounds", "pinAttributes", "pinVariant", "schSectionName", "schSheetName", "showAsTranslucentModel",
            "supplierPartNumbers", "symbolName",
        ],
    ),
    (
        "schematicarc",
        &[],
        &[
            "center", "color", "direction", "endAngleDegrees", "isDashed", "radius", "startAngleDegrees", "strokeWidth",
        ],
    ),
    (
        "schematicbox",
        &[],
        &[
            "chipRef", "height", "name", "overlay", "padding", "paddingBottom", "paddingLeft", "paddingRight", "paddingTop",
            "pinLabels", "schPinArrangement", "schPinStyle", "schSectionName", "schSheetName", "schX", "schY", "strokeStyle",
            "title", "titleAlignment", "titleColor", "titleFontSize", "titleInside", "width",
        ],
    ),
    ("schematiccell", &[], &["colSpan", "fontSize", "horizontalAlign", "rowSpan", "text", "verticalAlign", "width"]),
    ("schematiccircle", &[], &["center", "color", "fillColor", "isDashed", "isFilled", "radius", "strokeWidth"]),
    ("schematicgraphic", &[], &["height", "imageUrl", "svgContent", "width"]),
    ("schematicline", &[], &["color", "dashGap", "dashLength", "isDashed", "strokeWidth", "x1", "x2", "y1", "y2"]),
    (
        "schematicpath",
        &[],
        &[
            "dashGap", "dashLength", "fillColor", "isFilled", "points", "strokeColor", "strokeWidth", "svgPath",
        ],
    ),
    (
        "schematicrect",
        &[],
        &[
            "color", "fillColor", "height", "isDashed", "isFilled", "rotation", "schX", "schY", "strokeWidth", "width",
        ],
    ),
    ("schematicrow", &[], &["height"]),
    ("schematicsection", &[], &["displayName", "name", "sectionTitleFontSize"]),
    ("schematicsheet", &[], &["displayName", "name", "sheetHeight", "sheetIndex", "sheetSize", "sheetWidth"]),
    (
        "schematicsymbol",
        &[],
        &[
            "chipRef", "connections", "displayName", "name", "schRotation", "schSectionName", "schSheetName", "schX", "schY",
            "symbolName",
        ],
    ),
    ("schematictable", &[], &["anchor", "borderWidth", "cellPadding", "fontSize", "schX", "schY"]),
    ("schematictext", &[], &["anchor", "color", "fontSize", "schRotation", "schX", "schY", "text"]),
    (
        "silkscreencircle",
        &[],
        &[
            "isFilled", "isOutline", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft",
            "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor",
            "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "radius",
            "relative", "shouldBeOnEdgeOfBoard", "strokeWidth",
        ],
    ),
    (
        "silkscreengraphic",
        &[],
        &[
            "height", "imageUrl", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft",
            "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor",
            "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbTopEdgeY", "pcbX", "pcbY", "relative",
            "shouldBeOnEdgeOfBoard", "width",
        ],
    ),
    (
        "silkscreenline",
        &[],
        &[
            "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop",
            "pcbMarginX", "pcbMarginY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbStyle",
            "pcbSx", "pcbTopEdgeY", "relative", "shouldBeOnEdgeOfBoard", "strokeWidth", "x1", "x2", "y1", "y2",
        ],
    ),
    (
        "silkscreenpath",
        &[],
        &[
            "layer", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY",
            "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbStyle", "pcbSx", "relative", "route",
            "shouldBeOnEdgeOfBoard", "strokeWidth",
        ],
    ),
    (
        "silkscreenrect",
        &[],
        &[
            "cornerRadius", "filled", "height", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft",
            "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor",
            "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative",
            "shouldBeOnEdgeOfBoard", "stroke", "strokeWidth", "width",
        ],
    ),
    (
        "silkscreentext",
        &[],
        &[
            "anchorAlignment", "font", "fontSize", "isKnockout", "knockoutPadding", "knockoutPaddingBottom",
            "knockoutPaddingLeft", "knockoutPaddingRight", "knockoutPaddingTop", "layer", "layers", "pcbBottomEdgeY",
            "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY",
            "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation",
            "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "relative", "shouldBeOnEdgeOfBoard", "text",
        ],
    ),
    (
        "smtpad",
        &[],
        &[
            "ccwRotation", "cornerRadius", "coveredWithSolderMask", "height", "layer", "name", "noSolderPaste",
            "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft", "pcbMarginRight", "pcbMarginTop",
            "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor", "pcbPositionMode", "pcbRelative",
            "pcbRightEdgeX", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX", "pcbY", "points", "portHints", "radius",
            "rectBorderRadius", "relative", "shape", "shouldBeOnEdgeOfBoard", "solderMaskMargin", "solderMaskMarginBottom",
            "solderMaskMarginLeft", "solderMaskMarginRight", "solderMaskMarginTop", "solderPasteMargin", "width",
        ],
    ),
    (
        "solderjumper",
        &[PLACED, PART],
        &[
            "bridged", "bridgedPins", "internallyConnectedPins", "pcbPinLabels", "pinCount", "pinLabels", "schDirection",
            "schHeight", "schPinArrangement", "schPinSpacing", "schPinStyle", "schPortArrangement", "schWidth",
        ],
    ),
    (
        "solderpaste",
        &[],
        &[
            "cornerRadius", "height", "layer", "pcbBottomEdgeY", "pcbLeftEdgeX", "pcbMarginBottom", "pcbMarginLeft",
            "pcbMarginRight", "pcbMarginTop", "pcbMarginX", "pcbMarginY", "pcbOffsetX", "pcbOffsetY", "pcbPositionAnchor",
            "pcbPositionMode", "pcbRelative", "pcbRightEdgeX", "pcbRotation", "pcbStyle", "pcbSx", "pcbTopEdgeY", "pcbX",
            "pcbY", "radius", "relative", "shape", "shouldBeOnEdgeOfBoard", "width",
        ],
    ),
    ("spicemodel", &[], &["source", "spicePinMapping"]),
    ("subcircuit", &[PLACED, HELD], &["connections"]),
    (
        "subpanel",
        &[PLACED],
        &[
            "_subcircuitCachingEnabled", "alignItems", "anchorAlignment", "boardGap", "border", "cellBorder", "cellHeight",
            "cellWidth", "col", "connections", "edgePadding", "edgePaddingBottom", "edgePaddingLeft", "edgePaddingRight",
            "edgePaddingTop", "flex", "flexColumn", "flexDirection", "flexRow", "gap", "grid", "gridCols", "gridColumnGap",
            "gridGap", "gridRowGap", "gridRows", "gridTemplate", "gridTemplateColumns", "gridTemplateRows", "height",
            "justifyContent", "key", "layoutMode", "matchAdapt", "matchAdaptTemplate", "maxHeight", "maxWidth", "minHeight",
            "minTraceWidth", "minWidth", "mouseBites", "noSolderMask", "nominalTraceWidth", "pack", "packOrderStrategy",
            "packPlacementStrategy", "padding", "paddingBottom", "paddingLeft", "paddingRight", "paddingTop", "paddingX",
            "paddingY", "panelizationMethod", "pcbAlignItems", "pcbAnchorAlignment", "pcbFlex", "pcbFlexColumn",
            "pcbFlexDirection", "pcbFlexGap", "pcbFlexRow", "pcbGap", "pcbGrid", "pcbGridCols", "pcbGridColumnGap",
            "pcbGridGap", "pcbGridRowGap", "pcbGridRows", "pcbGridTemplate", "pcbGridTemplateColumns", "pcbGridTemplateRows",
            "pcbHeight", "pcbJustifyContent", "pcbLayout", "pcbPack", "pcbPackGap", "pcbPadding", "pcbPaddingBottom",
            "pcbPaddingLeft", "pcbPaddingRight", "pcbPaddingTop", "pcbWidth", "position", "row", "schAlignItems", "schFlex",
            "schFlexColumn", "schFlexDirection", "schFlexGap", "schFlexRow", "schGap", "schGrid", "schGridCols",
            "schGridColumnGap", "schGridGap", "schGridRowGap", "schGridRows", "schGridTemplate", "schGridTemplateColumns",
            "schGridTemplateRows", "schHeight", "schJustifyContent", "schLayout", "schMatchAdapt", "schPack", "schPadding",
            "schPaddingBottom", "schPaddingLeft", "schPaddingRight", "schPaddingTop", "schPinArrangement", "schPinSpacing",
            "schPinStyle", "schSheetName", "schTitle", "schWidth", "showAsSchematicBox", "tabCountPerEdge", "tabLength",
            "tabWidth", "vScore", "width",
        ],
    ),
    (
        "switch",
        &[PLACED, PART],
        &[
            "dpdt", "dpst", "isNormallyClosed", "noConnect", "pinLabels", "simCloseAt", "simOpenAt", "simStartClosed",
            "simStartOpen", "simSwitchFrequency", "spdt", "spst", "type",
        ],
    ),
    ("testpoint", &[PLACED, PART], &["footprintVariant", "height", "holeDiameter", "padDiameter", "padShape", "width"]),
    (
        "toolingrail",
        &[PLACED],
        &[
            "alignItems", "border", "cellBorder", "connections", "flex", "flexColumn", "flexDirection", "flexRow", "gap",
            "grid", "gridCols", "gridColumnGap", "gridGap", "gridRowGap", "gridRows", "gridTemplate", "gridTemplateColumns",
            "gridTemplateRows", "justifyContent", "key", "layoutMode", "matchAdapt", "matchAdaptTemplate", "minTraceWidth",
            "nominalTraceWidth", "pack", "packOrderStrategy", "packPlacementStrategy", "padding", "paddingBottom",
            "paddingLeft", "paddingRight", "paddingTop", "paddingX", "paddingY", "panelSide", "pcbAlignItems",
            "pcbAnchorAlignment", "pcbFlex", "pcbFlexColumn", "pcbFlexDirection", "pcbFlexGap", "pcbFlexRow", "pcbGap",
            "pcbGrid", "pcbGridCols", "pcbGridColumnGap", "pcbGridGap", "pcbGridRowGap", "pcbGridRows", "pcbGridTemplate",
            "pcbGridTemplateColumns", "pcbGridTemplateRows", "pcbHeight", "pcbJustifyContent", "pcbLayout", "pcbPack",
            "pcbPackGap", "pcbPadding", "pcbPaddingBottom", "pcbPaddingLeft", "pcbPaddingRight", "pcbPaddingTop", "pcbWidth",
            "position", "schAlignItems", "schFlex", "schFlexColumn", "schFlexDirection", "schFlexGap", "schFlexRow", "schGap",
            "schGrid", "schGridCols", "schGridColumnGap", "schGridGap", "schGridRowGap", "schGridRows", "schGridTemplate",
            "schGridTemplateColumns", "schGridTemplateRows", "schHeight", "schJustifyContent", "schLayout", "schMatchAdapt",
            "schPack", "schPadding", "schPaddingBottom", "schPaddingLeft", "schPaddingRight", "schPaddingTop",
            "schPinArrangement", "schPinSpacing", "schPinStyle", "schSheetName", "schTitle", "schWidth", "showAsSchematicBox",
            "width",
        ],
    ),
    (
        "trace",
        &[],
        &[
            "connectsTo", "displayName", "end", "from", "highlightColor", "key", "maxLength", "maxViaCount", "name", "path",
            "pcbPath", "pcbPathRelativeTo", "pcbPaths", "pcbRouteHints", "pcbStraightLine", "pcbTeardropEnd",
            "pcbTeardropStart", "pcbTeardrops", "routingPhaseIndex", "schDisplayLabel", "schStroke", "schematicRouteHints",
            "start", "thickness", "to", "width",
        ],
    ),
    ("tracehint", &[], &["for", "offset", "offsets", "order", "traceWidth"]),
    ("transistor", &[PLACED, PART], &["pinLabels", "type"]),
    (
        "via",
        &[PLACED],
        &[
            "connectsTo", "fromLayer", "holeDiameter", "layers", "netIsAssignable", "outerDiameter", "tented", "toLayer",
        ],
    ),
    (
        "voltageprobe",
        &[PLACED],
        &[
            "allowOffBoard", "cadModel", "color", "connectsTo", "datasheetUrl", "displayName", "doNotPlace", "graphCenter",
            "graphDisplayName", "graphVerticalOffset", "graphVoltagePerDiv", "isSmt", "key", "kicadFootprintMetadata",
            "kicadSymbolMetadata", "manufacturerPartNumber", "mfn", "mpn", "obstructsWithinBounds", "pinAttributes",
            "referenceTo", "schSectionName", "schSheetName", "showAsTranslucentModel", "supplierPartNumbers", "symbolName",
        ],
    ),
    (
        "voltagesource",
        &[PLACED, PART],
        &[
            "acMagnitude", "acPhase", "dutyCycle", "fallTime", "frequency", "peakToPeakVoltage", "period", "phase",
            "pulseDelay", "pulseWidth", "riseTime", "voltage", "waveShape",
        ],
    ),
];


/// Whether tscircuit has the word.
pub(super) fn is_word(word: &str) -> bool {
    WORDS.iter().any(|(known, ..)| *known == word)
}

/// Whether the word has the property in tscircuit.
pub(super) fn has(word: &str, property: &str) -> bool {
    let of = WORDS.iter().find(|(known, ..)| *known == word);
    of.is_some_and(|(_, shared, own)| own.contains(&property) || shared.iter().any(|list| list.contains(&property)))
}
