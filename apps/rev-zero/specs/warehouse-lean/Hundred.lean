/-!
# The first hundred parts, checked as a list

Written by `first-100/lean.py` from `first-100.json`; change that, not this. Lean checks the list itself, by
computation in its kernel: there are a hundred parts, no two share an id, every part that a part needs is in the list
and needs nothing itself (so nothing needs itself by any road), no part declares a parameter twice, every parameter
that is a variant set is a choice or a Boolean, every other parameter is a number, every parameter has a domain
written down (choices, or a least and a most with the least not above the most), no two variants of a set have one
name, and a set that lies inside another names a set of the same part that lies inside none (sets nest one deep).
That a variant's name has only the letters OpenUSD takes is checked by `first-100/build.py`, which writes the names.
-/
namespace Warehouse

structure Param where
  name : String
  type : String
  suppliedAs : String
  bounded : Bool

structure Chosen where
  name : String
  inside : Option String
  variants : List String

structure Entry where
  id : String
  made : String
  needs : List String
  params : List Param
  sets : List Chosen

def hundred : List Entry := [
  ⟨"iso-4762", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8_8", "12_9", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-7380", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8_8", "12_9", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-10642", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8_8", "12_9", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-4017", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8_8", "12_9", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-7045", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10"]⟩, ⟨"material", none, ["8_8", "12_9", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-4026", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["45H", "A2-21H"]⟩]⟩,
  ⟨"asme-b18-3", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["_4-40", "_6-32", "_8-32", "_10-24", "_10-32", "1_4-20", "5_16-18", "3_8-16", "1_2-13"]⟩, ⟨"material", none, ["8_8", "12_9", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-4032", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8", "10", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-4035", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8", "10", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-10511", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8", "10", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-4161", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8", "10", "A2-70", "A4-70"]⟩]⟩,
  ⟨"din-1587", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["8", "10", "A2-70", "A4-70"]⟩]⟩,
  ⟨"iso-7089", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["200_HV", "A2", "A4"]⟩]⟩,
  ⟨"iso-7093", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["200_HV", "A2", "A4"]⟩]⟩,
  ⟨"din-127", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M2", "M2_5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["spring_steel", "A2"]⟩]⟩,
  ⟨"heat-set-insert", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "choice", "variant", true⟩], [⟨"thread", none, ["M2", "M2_5", "M3", "M4", "M5", "M6"]⟩, ⟨"length", some "thread", ["short", "standard", "long"]⟩]⟩,
  ⟨"din-976", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M3", "M4", "M5", "M6", "M8", "M10", "M12"]⟩, ⟨"material", none, ["4_8", "8_8", "A2-70"]⟩]⟩,
  ⟨"din-562", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M1_6", "M2", "M2_5", "M3", "M4", "M5", "M6", "M8"]⟩, ⟨"material", none, ["8", "10", "A2-70", "A4-70"]⟩]⟩,
  ⟨"din-472", "bought", [], [⟨"bore", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"bore", none, ["8", "10", "12", "15", "16", "19", "22", "26", "32"]⟩, ⟨"material", none, ["spring_steel", "stainless"]⟩]⟩,
  ⟨"din-471", "bought", [], [⟨"shaft", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"shaft", none, ["3", "4", "5", "6", "8", "10", "12", "15", "20", "25"]⟩, ⟨"material", none, ["spring_steel", "stainless"]⟩]⟩,
  ⟨"iso-2338", "bought", [], [⟨"diameter", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"diameter", none, ["1", "1_5", "2", "2_5", "3", "4", "5", "6", "8", "10"]⟩, ⟨"material", none, ["steel", "A1"]⟩]⟩,
  ⟨"iso-8752", "bought", [], [⟨"diameter", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"diameter", none, ["1_5", "2", "2_5", "3", "4", "5", "6", "8"]⟩, ⟨"material", none, ["spring_steel", "stainless"]⟩]⟩,
  ⟨"t-slot-nut", "bought", [], [⟨"slot", "choice", "variant", true⟩, ⟨"thread", "choice", "variant", true⟩, ⟨"style", "choice", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"slot", none, ["5", "6", "8", "10"]⟩, ⟨"thread", some "slot", ["M3", "M4", "M5", "M6", "M8"]⟩, ⟨"style", none, ["slide-in", "drop-in", "hammer"]⟩, ⟨"material", none, ["steel", "stainless"]⟩]⟩,
  ⟨"din-6885", "bought", [], [⟨"section", "choice", "variant", true⟩, ⟨"form", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩], [⟨"section", none, ["2x2", "3x3", "4x4", "5x5", "6x6", "8x7", "10x8"]⟩, ⟨"form", none, ["A", "B"]⟩]⟩,
  ⟨"hex-standoff", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"ends", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"thread", none, ["M2", "M2_5", "M3", "M4"]⟩, ⟨"ends", none, ["female-female", "male-female"]⟩, ⟨"material", none, ["brass", "aluminium", "steel", "nylon"]⟩]⟩,
  ⟨"round-spacer", "bought", [], [⟨"for", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"for", none, ["M2", "M2_5", "M3", "M4", "M5", "M6", "M8"]⟩, ⟨"material", none, ["aluminium", "brass", "steel", "nylon"]⟩]⟩,
  ⟨"pcb-support", "bought", [], [⟨"hole", "choice", "variant", true⟩, ⟨"height", "number", "attribute", true⟩], [⟨"hole", none, ["3_2", "4"]⟩]⟩,
  ⟨"rubber-foot", "bought", [], [⟨"style", "choice", "variant", true⟩, ⟨"diameter", "number", "attribute", true⟩, ⟨"height", "number", "attribute", true⟩], [⟨"style", none, ["dome", "cylinder", "square"]⟩]⟩,
  ⟨"deep-groove-ball-bearing", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"closure", "choice", "variant", true⟩], [⟨"size", none, ["623", "624", "625", "626", "608", "688", "6000", "6001", "6002", "6200", "6201", "6202", "6204"]⟩, ⟨"closure", none, ["open", "ZZ", "2RS"]⟩]⟩,
  ⟨"flanged-ball-bearing", "bought", [], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["F623", "F624", "F625", "F688", "F608"]⟩]⟩,
  ⟨"linear-ball-bearing", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"long", "boolean", "variant", true⟩], [⟨"size", none, ["LM6UU", "LM8UU", "LM10UU", "LM12UU", "LM16UU"]⟩, ⟨"long", some "size", ["false", "true"]⟩]⟩,
  ⟨"linear-bearing-block", "bought", ["linear-ball-bearing"], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["SC8UU", "SC10UU", "SC12UU", "SC16UU"]⟩]⟩,
  ⟨"sleeve-bushing", "bought", [], [⟨"bore", "number", "attribute", true⟩, ⟨"outside", "number", "attribute", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"flange", "boolean", "variant", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"flange", none, ["false", "true"]⟩, ⟨"material", none, ["bronze", "sintered_bronze", "polymer"]⟩]⟩,
  ⟨"ground-shaft", "bought", [], [⟨"diameter", "number", "attribute", true⟩, ⟨"length", "number", "attribute", true⟩], []⟩,
  ⟨"shaft-support", "bought", [], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["SK8", "SK10", "SK12", "SK16", "SHF8", "SHF10", "SHF12"]⟩]⟩,
  ⟨"linear-rail", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩], [⟨"size", none, ["MGN7", "MGN9", "MGN12", "MGN15"]⟩]⟩,
  ⟨"linear-rail-carriage", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"length", "choice", "variant", true⟩], [⟨"size", none, ["MGN7", "MGN9", "MGN12", "MGN15"]⟩, ⟨"length", some "size", ["C", "H"]⟩]⟩,
  ⟨"lead-screw", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩], [⟨"thread", none, ["Tr8x2", "Tr8x4", "Tr8x8", "Tr10x2", "Tr12x3"]⟩]⟩,
  ⟨"lead-screw-nut", "bought", [], [⟨"thread", "choice", "variant", true⟩], [⟨"thread", none, ["Tr8x2", "Tr8x4", "Tr8x8"]⟩]⟩,
  ⟨"ball-screw", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩], [⟨"size", none, ["SFU1204", "SFU1605", "SFU1610", "SFU2005"]⟩]⟩,
  ⟨"screw-end-support", "bought", ["deep-groove-ball-bearing"], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["BK10", "BF10", "BK12", "BF12", "KP08", "KFL08"]⟩]⟩,
  ⟨"timing-pulley", "bought", [], [⟨"profile", "choice", "variant", true⟩, ⟨"teeth", "integer", "attribute", true⟩, ⟨"belt", "choice", "variant", true⟩, ⟨"bore", "number", "attribute", true⟩], [⟨"profile", none, ["GT2", "GT3", "HTD3M", "HTD5M"]⟩, ⟨"belt", some "profile", ["6", "9", "10", "15"]⟩]⟩,
  ⟨"timing-idler", "bought", ["deep-groove-ball-bearing"], [⟨"profile", "choice", "variant", true⟩, ⟨"toothed", "boolean", "variant", true⟩, ⟨"teeth", "integer", "attribute", true⟩, ⟨"belt", "choice", "variant", true⟩, ⟨"bore", "number", "attribute", true⟩], [⟨"profile", none, ["GT2"]⟩, ⟨"toothed", none, ["false", "true"]⟩, ⟨"belt", some "profile", ["6", "9", "10"]⟩]⟩,
  ⟨"timing-belt", "bought", [], [⟨"profile", "choice", "variant", true⟩, ⟨"width", "choice", "variant", true⟩, ⟨"teeth", "integer", "attribute", true⟩], [⟨"profile", none, ["GT2", "HTD3M", "HTD5M"]⟩, ⟨"width", some "profile", ["6", "9", "10", "15"]⟩]⟩,
  ⟨"spur-gear", "bought", [], [⟨"module", "number", "attribute", true⟩, ⟨"teeth", "integer", "attribute", true⟩, ⟨"width", "number", "attribute", true⟩, ⟨"bore", "number", "attribute", true⟩], []⟩,
  ⟨"gear-rack", "bought", [], [⟨"module", "number", "attribute", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"width", "number", "attribute", true⟩, ⟨"height", "number", "attribute", true⟩], []⟩,
  ⟨"shaft-coupling", "bought", [], [⟨"style", "choice", "variant", true⟩, ⟨"size", "choice", "variant", true⟩, ⟨"bore_a", "number", "attribute", true⟩, ⟨"bore_b", "number", "attribute", true⟩], [⟨"style", none, ["rigid", "jaw", "beam"]⟩, ⟨"size", some "style", ["14x25", "19x25", "20x30", "25x30", "30x40"]⟩]⟩,
  ⟨"shaft-collar", "bought", [], [⟨"bore", "number", "attribute", true⟩, ⟨"style", "choice", "variant", true⟩], [⟨"style", none, ["set-screw", "clamp"]⟩]⟩,
  ⟨"shaft-hub", "bought", [], [⟨"bore", "number", "attribute", true⟩, ⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["small", "large"]⟩]⟩,
  ⟨"compression-spring", "bought", [], [⟨"wire", "number", "attribute", true⟩, ⟨"outside", "number", "attribute", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"coils", "number", "attribute", true⟩, ⟨"ends", "choice", "variant", true⟩], [⟨"ends", none, ["closed", "closed-ground"]⟩]⟩,
  ⟨"nema-stepper", "bought", [], [⟨"frame", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"shaft", "number", "attribute", true⟩, ⟨"flat", "boolean", "variant", true⟩], [⟨"frame", none, ["NEMA_8", "NEMA_11", "NEMA_14", "NEMA_17", "NEMA_23"]⟩, ⟨"flat", none, ["false", "true"]⟩]⟩,
  ⟨"nema-bracket", "bought", [], [⟨"frame", "choice", "variant", true⟩], [⟨"frame", none, ["NEMA_14", "NEMA_17", "NEMA_23"]⟩]⟩,
  ⟨"rc-servo", "bought", [], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["micro_9_g", "standard"]⟩]⟩,
  ⟨"n20-gearmotor", "bought", [], [⟨"gearbox", "number", "attribute", true⟩, ⟨"encoder", "boolean", "variant", true⟩], [⟨"encoder", none, ["false", "true"]⟩]⟩,
  ⟨"can-motor", "bought", [], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["130", "370", "380", "540", "775"]⟩]⟩,
  ⟨"axial-fan", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"depth", "choice", "variant", true⟩], [⟨"size", none, ["25", "30", "40", "50", "60", "80", "92", "120", "140"]⟩, ⟨"depth", some "size", ["7", "10", "15", "20", "25"]⟩]⟩,
  ⟨"heatsink", "bought", [], [⟨"width", "number", "attribute", true⟩, ⟨"depth", "number", "attribute", true⟩, ⟨"height", "number", "attribute", true⟩, ⟨"fins", "integer", "attribute", true⟩, ⟨"base", "number", "attribute", true⟩], []⟩,
  ⟨"t-slot-extrusion", "bought", [], [⟨"series", "choice", "variant", true⟩, ⟨"section", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩], [⟨"series", none, ["20_slot_6", "30_slot_8", "40_slot_8", "45_slot_10"]⟩, ⟨"section", some "series", ["1x1", "1x2", "2x2"]⟩]⟩,
  ⟨"corner-bracket", "bought", [], [⟨"series", "choice", "variant", true⟩], [⟨"series", none, ["20", "30", "40"]⟩]⟩,
  ⟨"angle-bar", "bought", [], [⟨"section", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"section", none, ["20x20x3", "25x25x3", "30x30x3", "40x40x4", "50x50x5", "40x20x4", "50x30x5"]⟩, ⟨"material", none, ["steel_S235", "stainless_304", "aluminium_6060", "brass"]⟩]⟩,
  ⟨"hollow-section", "bought", [], [⟨"section", "choice", "variant", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"section", none, ["20x20x2", "25x25x2", "30x30x2", "40x40x3", "50x50x3", "40x20x2", "50x30x3", "60x40x3"]⟩, ⟨"material", none, ["steel_S235", "stainless_304", "aluminium_6060", "brass"]⟩]⟩,
  ⟨"round-tube", "bought", [], [⟨"outside", "number", "attribute", true⟩, ⟨"wall", "number", "attribute", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"material", none, ["steel_S235", "stainless_304", "aluminium_6060", "brass"]⟩]⟩,
  ⟨"bar-stock", "bought", [], [⟨"section", "choice", "variant", true⟩, ⟨"size", "number", "attribute", true⟩, ⟨"thickness", "number", "attribute", true⟩, ⟨"length", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"section", none, ["round", "square", "flat"]⟩, ⟨"material", none, ["steel_S235", "stainless_304", "aluminium_6060", "brass"]⟩]⟩,
  ⟨"plate", "bought", [], [⟨"width", "number", "attribute", true⟩, ⟨"depth", "number", "attribute", true⟩, ⟨"thickness", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"material", none, ["steel_S235", "stainless_304", "aluminium_6060", "brass", "acrylic", "polycarbonate", "plywood"]⟩]⟩,
  ⟨"butt-hinge", "bought", [], [⟨"height", "number", "attribute", true⟩, ⟨"open", "number", "attribute", true⟩, ⟨"thickness", "number", "attribute", true⟩, ⟨"holes", "integer", "attribute", true⟩], []⟩,
  ⟨"pull-handle", "bought", [], [⟨"centres", "number", "attribute", true⟩, ⟨"diameter", "number", "attribute", true⟩, ⟨"height", "number", "attribute", true⟩], []⟩,
  ⟨"control-knob", "bought", [], [⟨"diameter", "number", "attribute", true⟩, ⟨"height", "number", "attribute", true⟩, ⟨"shaft", "choice", "variant", true⟩], [⟨"shaft", none, ["6_mm_D", "6_mm_knurled", "6_35_mm_round"]⟩]⟩,
  ⟨"leveling-foot", "bought", [], [⟨"thread", "choice", "variant", true⟩, ⟨"base", "number", "attribute", true⟩, ⟨"stud", "number", "attribute", true⟩], [⟨"thread", none, ["M6", "M8", "M10", "M12"]⟩]⟩,
  ⟨"caster", "bought", [], [⟨"wheel", "number", "attribute", true⟩, ⟨"mount", "choice", "variant", true⟩], [⟨"mount", none, ["plate", "stem"]⟩]⟩,
  ⟨"magnet", "bought", [], [⟨"shape", "choice", "variant", true⟩, ⟨"size", "number", "attribute", true⟩, ⟨"width", "number", "attribute", true⟩, ⟨"height", "number", "attribute", true⟩, ⟨"hole", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"shape", none, ["disc", "block", "ring"]⟩, ⟨"material", none, ["N35", "N42", "N52"]⟩]⟩,
  ⟨"o-ring", "bought", [], [⟨"inside", "number", "attribute", true⟩, ⟨"section", "number", "attribute", true⟩, ⟨"material", "choice", "variant", true⟩], [⟨"material", none, ["NBR_70", "FKM_75", "silicone_70", "EPDM_70"]⟩]⟩,
  ⟨"cable-gland", "bought", [], [⟨"thread", "choice", "variant", true⟩], [⟨"thread", none, ["M12x1_5", "M16x1_5", "M20x1_5", "M25x1_5", "PG7", "PG9", "PG11"]⟩]⟩,
  ⟨"gridfinity-bin", "3d-printing", [], [⟨"across", "integer", "attribute", true⟩, ⟨"deep", "integer", "attribute", true⟩, ⟨"high", "integer", "attribute", true⟩, ⟨"lip", "boolean", "variant", true⟩, ⟨"magnets", "boolean", "variant", true⟩], [⟨"lip", none, ["false", "true"]⟩, ⟨"magnets", none, ["false", "true"]⟩]⟩,
  ⟨"gridfinity-baseplate", "3d-printing", [], [⟨"across", "integer", "attribute", true⟩, ⟨"deep", "integer", "attribute", true⟩, ⟨"magnets", "boolean", "variant", true⟩], [⟨"magnets", none, ["false", "true"]⟩]⟩,
  ⟨"raspberry-pi-pico", "bought", ["cyw43439", "pin-header"], [⟨"wireless", "boolean", "variant", true⟩, ⟨"headers", "boolean", "variant", true⟩], [⟨"wireless", none, ["false", "true"]⟩, ⟨"headers", some "wireless", ["false", "true"]⟩]⟩,
  ⟨"cyw43439", "bought", [], [], []⟩,
  ⟨"raspberry-pi", "bought", ["pin-header"], [⟨"model", "choice", "variant", true⟩], [⟨"model", none, ["4_B", "5"]⟩]⟩,
  ⟨"raspberry-pi-zero", "bought", ["pin-header"], [⟨"model", "choice", "variant", true⟩, ⟨"headers", "boolean", "variant", true⟩], [⟨"model", none, ["Zero", "Zero_W", "Zero_2_W"]⟩, ⟨"headers", some "model", ["false", "true"]⟩]⟩,
  ⟨"raspberry-pi-camera", "bought", [], [⟨"wide", "boolean", "variant", true⟩], [⟨"wide", none, ["false", "true"]⟩]⟩,
  ⟨"arduino-uno", "bought", ["pin-socket"], [⟨"revision", "choice", "variant", true⟩], [⟨"revision", none, ["R3", "R4_Minima", "R4_WiFi"]⟩]⟩,
  ⟨"arduino-nano", "bought", ["pin-header"], [⟨"model", "choice", "variant", true⟩, ⟨"headers", "boolean", "variant", true⟩], [⟨"model", none, ["Nano", "Nano_Every", "Nano_33_IoT", "Nano_ESP32"]⟩, ⟨"headers", some "model", ["false", "true"]⟩]⟩,
  ⟨"esp32-wroom", "bought", [], [⟨"model", "choice", "variant", true⟩], [⟨"model", none, ["WROOM-32E", "S3-WROOM-1", "C3-WROOM-02"]⟩]⟩,
  ⟨"esp32-devkit", "bought", ["esp32-wroom", "pin-header"], [⟨"model", "choice", "variant", true⟩, ⟨"headers", "boolean", "variant", true⟩], [⟨"model", none, ["DevKitC_V4", "S3-DevKitC-1"]⟩, ⟨"headers", none, ["false", "true"]⟩]⟩,
  ⟨"oled-display", "bought", ["pin-header"], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["0_91_in", "0_96_in", "1_3_in"]⟩]⟩,
  ⟨"stepper-driver", "bought", ["pin-header"], [⟨"heatsink", "boolean", "variant", true⟩, ⟨"headers", "boolean", "variant", true⟩], [⟨"heatsink", none, ["false", "true"]⟩, ⟨"headers", none, ["false", "true"]⟩]⟩,
  ⟨"pin-header", "bought", [], [⟨"pitch", "choice", "variant", true⟩, ⟨"pins", "integer", "attribute", true⟩, ⟨"rows", "integer", "attribute", true⟩, ⟨"angled", "boolean", "variant", true⟩], [⟨"pitch", none, ["2_54", "2_00", "1_27"]⟩, ⟨"angled", none, ["false", "true"]⟩]⟩,
  ⟨"pin-socket", "bought", [], [⟨"pitch", "choice", "variant", true⟩, ⟨"pins", "integer", "attribute", true⟩, ⟨"rows", "integer", "attribute", true⟩], [⟨"pitch", none, ["2_54", "2_00"]⟩]⟩,
  ⟨"jst-xh", "bought", [], [⟨"pins", "integer", "attribute", true⟩, ⟨"angled", "boolean", "variant", true⟩], [⟨"angled", none, ["false", "true"]⟩]⟩,
  ⟨"terminal-block", "bought", [], [⟨"pitch", "choice", "variant", true⟩, ⟨"poles", "integer", "attribute", true⟩], [⟨"pitch", none, ["3_5", "5_0", "5_08"]⟩]⟩,
  ⟨"usb-c-receptacle", "bought", [], [⟨"mount", "choice", "variant", true⟩], [⟨"mount", none, ["16_pin__on_the_board", "6_pin__power_only", "mid-mount"]⟩]⟩,
  ⟨"barrel-jack", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"mount", "choice", "variant", true⟩], [⟨"size", some "mount", ["5_5_x_2_1", "5_5_x_2_5", "3_5_x_1_35"]⟩, ⟨"mount", none, ["on_the_board", "in_a_panel"]⟩]⟩,
  ⟨"tactile-switch", "bought", [], [⟨"body", "choice", "variant", true⟩, ⟨"height", "number", "attribute", true⟩], [⟨"body", none, ["6_x_6", "12_x_12", "4_5_x_4_5"]⟩]⟩,
  ⟨"panel-switch", "bought", [], [⟨"kind", "choice", "variant", true⟩, ⟨"size", "choice", "variant", true⟩], [⟨"kind", none, ["toggle", "rocker", "push_button"]⟩, ⟨"size", some "kind", ["6_mm_round", "12_mm_round", "16_mm_round", "19_mm_round", "19_x_13_rocker", "30_x_22_rocker"]⟩]⟩,
  ⟨"led", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"colour", "choice", "variant", true⟩], [⟨"size", none, ["3", "5", "8", "10"]⟩, ⟨"colour", none, ["red", "green", "blue", "yellow", "white", "clear"]⟩]⟩,
  ⟨"potentiometer", "bought", [], [⟨"kind", "choice", "variant", true⟩, ⟨"shaft", "number", "attribute", true⟩, ⟨"end", "choice", "variant", true⟩], [⟨"kind", none, ["9_mm_potentiometer", "16_mm_potentiometer", "EC11_encoder"]⟩, ⟨"end", some "kind", ["D", "knurled", "round"]⟩]⟩,
  ⟨"dip-package", "bought", [], [⟨"pins", "integer", "attribute", true⟩, ⟨"width", "choice", "variant", true⟩, ⟨"socket", "boolean", "variant", true⟩], [⟨"width", none, ["7_62", "15_24"]⟩, ⟨"socket", none, ["false", "true"]⟩]⟩,
  ⟨"cylindrical-cell", "bought", [], [⟨"size", "choice", "variant", true⟩, ⟨"button", "boolean", "variant", true⟩], [⟨"size", none, ["AAA", "AA", "C", "D", "14500", "18650", "21700"]⟩, ⟨"button", some "size", ["false", "true"]⟩]⟩,
  ⟨"coin-cell", "bought", [], [⟨"size", "choice", "variant", true⟩], [⟨"size", none, ["CR1220", "CR1632", "CR2016", "CR2025", "CR2032", "LR44"]⟩]⟩,
  ⟨"battery-9v", "bought", [], [], []⟩,
  ⟨"battery-holder", "bought", [], [⟨"cell", "choice", "variant", true⟩, ⟨"cells", "integer", "attribute", true⟩, ⟨"mount", "choice", "variant", true⟩], [⟨"cell", none, ["AA", "AAA", "18650", "CR2032"]⟩, ⟨"mount", some "cell", ["wires", "pins", "surface_mount"]⟩]⟩]

def ids : List String := hundred.map (·.id)

def distinct : List String → Bool
  | [] => true
  | a :: rest => !rest.contains a && distinct rest

def needsHeld (e : Entry) : Bool :=
  e.needs.all fun n => hundred.any fun other => other.id == n && other.needs.isEmpty

def paramsSound (e : Entry) : Bool :=
  distinct (e.params.map (·.name)) && e.params.all fun p =>
    p.bounded &&
      ((p.suppliedAs == "variant" && (p.type == "choice" || p.type == "boolean"))
        || (p.suppliedAs == "attribute" && (p.type == "number" || p.type == "integer")))

def setsSound (e : Entry) : Bool :=
  e.sets.all fun s =>
    distinct s.variants && !s.variants.isEmpty &&
      match s.inside with
      | none => true
      | some outer => e.sets.any fun o => o.name == outer && o.inside.isNone

theorem hundred_parts : hundred.length = 100 := by decide
theorem hundred_sets_sound : hundred.all setsSound = true := by decide
theorem hundred_ids_distinct : distinct ids = true := by decide
theorem hundred_needs_held : hundred.all needsHeld = true := by decide
theorem hundred_params_sound : hundred.all paramsSound = true := by decide

/-- `distinct` means what it says. -/
theorem distinct_iff (l : List String) : distinct l = true ↔ l.Pairwise (· ≠ ·) := by
  induction l with
  | nil => simp [distinct]
  | cons a rest ih =>
    simp only [distinct, Bool.and_eq_true, Bool.not_eq_true', List.pairwise_cons, ih]
    constructor
    · rintro ⟨h1, h2⟩
      exact ⟨fun b hb e => by rw [e] at h1; simp [hb] at h1, h2⟩
    · rintro ⟨h1, h2⟩
      refine ⟨?_, h2⟩
      cases hc : rest.contains a with
      | false => rfl
      | true => exact absurd rfl (h1 a (by simpa using hc))

#print axioms Warehouse.hundred_parts
#print axioms Warehouse.hundred_sets_sound
#print axioms Warehouse.hundred_ids_distinct
#print axioms Warehouse.hundred_needs_held
#print axioms Warehouse.hundred_params_sound
#print axioms Warehouse.distinct_iff

end Warehouse
