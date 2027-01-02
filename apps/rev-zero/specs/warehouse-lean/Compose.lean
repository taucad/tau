import Datasheet
/-!
# What a project may say at and beneath a part it brought

USD lets any layer say anything about any prim: a project can reach into a part it references and change a radius, pick
another variant of a prim inside it, switch a prim off, move it, hang a new prim or a second reference in it, block a
value or give it values over time. This file states the rule that forbids all of it (the sealed rule) as a list of what
a project may say, and proves what the rule buys.

The model is USD's own. A prim has fields: a property, the selection of a variant set, whether it is active, its
one reference, its other composition arcs, its applied schemas, whether a layer defines it, where it was moved from, and its other metadata. For one field of one prim
there is a list of opinions, strongest first, and the strongest wins. The proofs do not use which of the project and the
part is stronger, so they hold for every order of references, payloads, variants and overrides. USD joins
the references and the applied schemas of all opinions instead of taking the strongest; the rule allows a project one
reference and one schema, each in one form, so what is joined is the part's own and that.
-/
namespace Warehouse

/-- What an opinion can be about. -/
inductive Field where
  | property (name : String)
  | selection (set : String)
  | active
  | reference
  | otherArcs
  | schemas
  | defines
  | moved
  | metadata (name : String)
deriving DecidableEq, Repr

/-- What an opinion says: a value; a reference to a datasheet under `parts/`, with no path of a prim in it; a formula
that works a value out from the project's other values; what only a datasheet says of a parameter (ends, choices, unit,
role, words), written beside a value; a block of every weaker value; or values over time. -/
inductive Said where
  | value (v : Value)
  | datasheet
  | formula
  | declares
  | block
  | samples
deriving DecidableEq, Repr

/-- One opinion. `inside` says that it was written by the package of the instance or by a package that one needs.
`direct` says that it is stronger than every opinion of the package and is written where the project's own files place
the instance: at the introducing site, or at a site of the instance's stack stronger than it, which is a file of the
project saying more about an instance that another of its files introduces. For the prim at `r` beneath the instance it
is in the same layer, at that site's path followed by `r`. An opinion that reaches the instance through an inherit, a
specialise or a move is not direct. The caller works it out from the stacks that USD gives. `prim` is the path beneath the instance (`[]` is the
instance itself). -/
structure Opinion where
  inside : Bool
  direct : Bool := true
  prim : List String
  field : Field
  said : Said
deriving DecidableEq, Repr

/-- USD's rule: the strongest opinion about a field of a prim wins. `ops` is strongest first. -/
def composed (ops : List Opinion) (prim : List String) (field : Field) : Option Said :=
  (ops.find? fun o => o.prim == prim && o.field == field).map (·.said)

/-- **What the part says alone**: the same stage with every opinion that is not the part's own taken away. This is the
meaning the rule is held against; it does not mention the rule. -/
def alone (ops : List Opinion) : List Opinion := ops.filter (·.inside)

/-- What a project may say. Everything not named here is the part's alone. -/
structure Seal where
  /-- Properties of the instance itself: the parameters its part declares, the supply, where it stands, whether it is
  seen, how it is made, how a trial holds it. -/
  rootOpen : List String
  /-- The parameters the part declares. A formula may stand at one of these, or at the transform, and nowhere else. -/
  params : List String
  /-- The properties of the instance's transform: where it stands may follow the project's other values. -/
  places : List String
  /-- Metadata of the instance itself: its shown name and its note. -/
  rootMeta : List String
  /-- Properties of a prim beneath the instance: a colour, a note and where a joint
  stands, which change nothing that is made or bought. -/
  beneathOpen : List String

def Seal.opens (s : Seal) : List String → Field → Bool
  | [], .property p => s.rootOpen.contains p
  | [], .selection _ => true
  | [], .active => true
  | [], .reference => true
  | [], .schemas => true
  | [], .otherArcs => false
  | [], .defines => true
  | [], .metadata m => s.rootMeta.contains m
  | [], .moved => false
  | _ :: _, .property p => s.beneathOpen.contains p
  | _ :: _, _ => false

/-- What may be said in a field that the list opens. A reference is to a datasheet. The only schema a project applies
is the rigid body, for a trial. A formula stands at a declared parameter of the instance or at its transform. What only a datasheet says of a parameter
is said nowhere from outside. Everything else is a value. -/
def Seal.says (s : Seal) : List String → Field → Said → Bool
  | _, .reference, .datasheet => true
  | _, .reference, _ => false
  | _, .schemas, .value (.text "PhysicsRigidBodyAPI") => true
  | _, .schemas, _ => false
  | [], .property p, .formula => s.params.contains p || s.places.contains p
  | _, _, .value _ => true
  | _, _, _ => false

def Opinion.refersFromOutside (o : Opinion) : Bool := !o.inside && o.field == .reference

/-- **The sealed rule, as the program checks it**: every opinion that is not the part's own is written directly by the
project, is about a field the list opens, and says what that field may hold; and the project writes one reference. -/
def sealed (s : Seal) (ops : List Opinion) : Bool :=
  (ops.all fun o => o.inside || (o.direct && s.opens o.prim o.field && s.says o.prim o.field o.said))
    && decide ((ops.filter Opinion.refersFromOutside).length ≤ 1)

theorem find_filter_agree (ops : List Opinion) (hit keep : Opinion → Bool)
    (h : ∀ o ∈ ops, hit o = true → keep o = true) : (ops.filter keep).find? hit = ops.find? hit := by
  induction ops with
  | nil => rfl
  | cons a rest ih =>
    have ih' := ih (fun o ho => h o (List.mem_cons_of_mem _ ho))
    by_cases hk : keep a = true
    · rw [List.filter_cons_of_pos hk, List.find?_cons, List.find?_cons, ih']
    · have hh : hit a = false := by
        cases hx : hit a with
        | false => rfl
        | true => exact absurd (h a List.mem_cons_self hx) hk
      rw [List.filter_cons_of_neg hk, List.find?_cons, hh, ih']

/-- **Under the sealed rule every field that the list does not open, of the instance and of every prim beneath it, is
exactly what the part gives it alone**: its properties, its variants, whether it is there, what it refers to, where it
stands in the part. -/
theorem sealed_means_alone (s : Seal) (ops : List Opinion) (h : sealed s ops = true) (prim : List String)
    (field : Field) (hg : s.opens prim field = false) :
    composed ops prim field = composed (alone ops) prim field := by
  unfold composed alone
  rw [find_filter_agree]
  intro o ho hit
  have hp : o.prim = prim ∧ o.field = field := by simpa using hit
  have := List.all_eq_true.mp (Bool.and_eq_true_iff.mp h).1 o ho
  rw [hp.1, hp.2, hg] at this
  simpa using this

/-- **Whatever a sealed stage holds from outside the part is written directly by the project, in a field of the list,
and says what that field may hold.** Nothing arrives through another file, nothing is blocked, nothing varies with
time, no schema is applied but the rigid body, and nothing but a datasheet is referred to. -/
theorem sealed_outside_is_plain (s : Seal) (ops : List Opinion) (h : sealed s ops = true) (o : Opinion) (ho : o ∈ ops)
    (hout : o.inside = false) :
    o.direct = true ∧ s.opens o.prim o.field = true ∧ s.says o.prim o.field o.said = true := by
  have := List.all_eq_true.mp (Bool.and_eq_true_iff.mp h).1 o ho
  rw [hout] at this
  simpa [Bool.and_assoc] using this

/-- **A sealed stage has at most one reference that is not the part's own.** -/
theorem sealed_refers_once (s : Seal) (ops : List Opinion) (h : sealed s ops = true) :
    (ops.filter Opinion.refersFromOutside).length ≤ 1 := by
  simpa using (Bool.and_eq_true_iff.mp h).2

/-- The selections that hold on the instance itself. -/
def rootSelections (ops : List Opinion) (set : String) : Option Said := composed ops [] (.selection set)

/-- **An instance is determined by its part and by what the project may say.** `part` is the content of a package as a
function of the selections on its root, which is all that a variant set can make it depend on. Two sealed stages that
hold the same part, and agree in every field the list opens, agree in every field of every prim. What the part says
alone is a conclusion here, not an assumption: it follows from the selections. -/
theorem same_part_same_supply_same_instance (s : Seal) (part : (String → Option Said) → List Opinion)
    (a b : List Opinion) (ha : sealed s a = true) (hb : sealed s b = true)
    (hpa : alone a = part (rootSelections a)) (hpb : alone b = part (rootSelections b))
    (hsupply : ∀ prim field, s.opens prim field = true → composed a prim field = composed b prim field)
    (prim : List String) (field : Field) : composed a prim field = composed b prim field := by
  have hsel : rootSelections a = rootSelections b := by
    funext set
    exact hsupply [] (.selection set) rfl
  have halone : alone a = alone b := by rw [hpa, hpb, hsel]
  cases hg : s.opens prim field with
  | true => exact hsupply prim field hg
  | false => rw [sealed_means_alone s a ha prim field hg, sealed_means_alone s b hb prim field hg, halone]

/-! ## Every route that was tried against the first form of the rule, and what the rule says to it -/

def boltSeal : Seal where
  rootOpen := ["tau:part:params:length", "tau:part:params:dk", "tau:supply:each", "xformOp:translate", "visibility",
    "tau:part:made", "physics:kinematicEnabled"]
  params := ["tau:part:params:length", "tau:part:params:dk"]
  places := ["xformOp:translate"]
  rootMeta := ["displayName", "doc"]
  beneathOpen := ["primvars:displayColor", "primvars:displayOpacity", "tau:note:text", "tau:joint:position"]

def mine (prim : List String) (field : Field) (v : Value) : Opinion :=
  { inside := true, prim := prim, field := field, said := .value v }
def theirs (prim : List String) (field : Field) (said : Said) : Opinion :=
  { inside := false, prim := prim, field := field, said := said }

/-- A property of the part that it does not declare as a parameter, written on the instance. -/
theorem reach_in_is_refused :
    sealed boltSeal [theirs [] (.property "tau:part:mpn") (.value (.text "another")),
      mine [] (.property "tau:part:mpn") (.text "91290A111")] = false := by decide
/-- A property of a prim deep in the part: the radio chip inside a board. -/
theorem reach_deep_is_refused :
    sealed boltSeal [theirs ["Radio"] (.property "tau:part:mpn") (.value (.text "another")),
      mine ["Radio"] (.property "tau:part:mpn") (.text "CYW43439")] = false := by decide
/-- Where a joint of the part stands is the project's to say: a hinge is opened. -/
theorem opening_a_joint_is_allowed :
    sealed boltSeal [theirs ["Turn"] (.property "tau:joint:position") (.value (.text "40"))] = true := by decide
/-- How far the joint goes is the part's. -/
theorem other_ends_of_a_joint_are_refused :
    sealed boltSeal [theirs ["Turn"] (.property "physics:upperLimit") (.value (.text "360"))] = false := by decide
/-- Another variant of a prim inside the part. -/
theorem child_variant_is_refused :
    sealed boltSeal [theirs ["Radio"] (.selection "package") (.value (.text "bare"))] = false := by decide
/-- A prim inside the part switched off, which would take it out of the parts list. -/
theorem child_off_is_refused :
    sealed boltSeal [theirs ["Radio"] .active (.value (.flag false))] = false := by decide
/-- A prim hung into the part, which would add a line to the parts list. -/
theorem smuggled_prim_is_refused :
    sealed boltSeal [theirs ["Extra"] .defines (.value (.flag true))] = false := by decide
/-- A second reference on a prim inside the part. -/
theorem child_reference_is_refused :
    sealed boltSeal [theirs ["Radio"] .reference .datasheet] = false := by decide
/-- Two references on the instance. -/
theorem two_references_are_refused :
    sealed boltSeal [theirs [] .reference .datasheet, theirs [] .reference .datasheet] = false := by decide
/-- A reference on the instance to something that is no datasheet, or to a prim of one. -/
theorem reference_to_anything_is_refused :
    sealed boltSeal [theirs [] .reference (.value (.text "elsewhere.usda"))] = false := by decide
/-- A payload, an inherit or a specialise on the instance. -/
theorem other_arcs_are_refused :
    sealed boltSeal [theirs [] .reference .datasheet, theirs [] .otherArcs (.value (.text "extra.usda"))] = false := by
  decide
/-- A schema other than the rigid body. -/
theorem other_schema_is_refused :
    sealed boltSeal [theirs [] .schemas (.value (.text "PhysicsMassAPI"))] = false := by decide
/-- A formula at a parameter of the instance is allowed; at a place that is no declared parameter it is not. -/
theorem formula_at_a_parameter_is_allowed :
    sealed boltSeal [theirs [] (.property "tau:part:params:length") .formula] = true := by decide
theorem formula_elsewhere_is_refused :
    sealed boltSeal [theirs [] (.property "tau:supply:each") .formula] = false
      ∧ sealed boltSeal [theirs ["Body"] (.property "primvars:displayColor") .formula] = false := by decide
/-- Where an instance stands may follow the project's other values, as the app places things today. -/
theorem formula_at_the_transform_is_allowed :
    sealed boltSeal [theirs [] (.property "xformOp:translate") .formula] = true := by decide
/-- What only a datasheet says of a parameter, written from outside beside a value: other ends, other choices, another
unit, another role, other words. -/
theorem declaration_from_outside_is_refused :
    sealed boltSeal [theirs [] (.property "tau:part:params:length") .declares] = false
      ∧ sealed boltSeal [theirs [] (.property "tau:part:params:dk") .declares] = false := by decide
/-- A prim of the part moved, at the instance or beneath it. -/
theorem move_is_refused :
    sealed boltSeal [theirs [] .moved (.value (.text "/Other"))] = false
      ∧ sealed boltSeal [theirs ["Radio"] .moved (.value (.text "/Other"))] = false := by decide
/-- Other metadata beneath the instance, such as a kind. -/
theorem child_metadata_is_refused :
    sealed boltSeal [theirs ["Radio"] (.metadata "kind") (.value (.text "group"))] = false := by decide
/-- A value that is blocked, and a value over time, also where a plain value would be allowed. -/
theorem block_is_refused :
    sealed boltSeal [theirs [] (.property "tau:part:params:length") .block] = false := by decide
theorem samples_are_refused :
    sealed boltSeal [theirs [] (.property "xformOp:translate") .samples] = false := by decide
/-- An allowed opinion that arrives through another part and not from the project's own layer. -/
theorem laundered_is_refused :
    sealed boltSeal [Opinion.mk false false [] (.property "tau:part:params:length") (.value (.number 16000))]
      = false := by decide

/-- What a project may do. A declared parameter is written on the instance and then meets the check of values, which
accepts a fixed one only when it restates the part's value (`Warehouse.faultsOf_free`). -/
def allowed : List Opinion := [
  theirs [] .defines (.value (.flag true)),
  theirs [] .reference .datasheet,
  theirs [] .schemas (.value (.text "PhysicsRigidBodyAPI")),
  theirs [] (.selection "thread") (.value (.text "M4")),
  theirs [] (.property "tau:part:params:length") (.value (.number 16000)),
  theirs [] (.property "tau:supply:each") (.value (.number 120)),
  theirs [] (.metadata "displayName") (.value (.text "Lid screw")),
  theirs ["Body"] (.property "primvars:displayColor") (.value (.text "black")),
  mine [] (.selection "thread") (.text "M3"),
  mine [] (.property "tau:part:params:length") (.number 12000),
  mine [] (.property "tau:part:params:dk") (.number 5500)]

theorem allowed_is_sealed : sealed boltSeal allowed = true := by decide
theorem allowed_takes_the_supply :
    composed allowed [] (.property "tau:part:params:length") = some (.value (.number 16000)) := by decide
theorem allowed_keeps_the_part :
    composed allowed [] (.property "tau:part:params:dk") = some (.value (.number 5500)) := by decide

/-! ## A value written twice in a datasheet

USD holds an opinion written on a prim stronger than the same opinion written in a variant of that prim, and has an
order among the variant sets of a prim. A datasheet that writes a property in two of these places has variants that do
nothing, or whose effect hangs on that order. The check of a datasheet refuses it: no property is written on the prim and
in a variant, nor by two sets that hold together. `places` is the prim's own opinions and those of each chosen variant,
in any order. -/

def faceValue (places : List (List (String × Value))) (property : String) : Option Value :=
  places.flatten.lookup property

def apart (a b : List (String × Value)) : Bool := a.all fun p => !b.any fun q => q.1 == p.1

def writtenOnce : List (List (String × Value)) → Bool
  | [] => true
  | a :: rest => rest.all (apart a) && writtenOnce rest

theorem lookup_none_of_absent (l : List (String × Value)) (k : String) (h : ∀ p ∈ l, p.1 ≠ k) : l.lookup k = none := by
  induction l with
  | nil => rfl
  | cons a rest ih =>
    obtain ⟨k', v'⟩ := a
    have hne : k ≠ k' := fun e => h (k', v') List.mem_cons_self e.symm
    have : (k == k') = false := by simpa using hne
    rw [List.lookup_cons, this]
    exact ih (fun p hp => h p (List.mem_cons_of_mem _ hp))

theorem lookup_append_some (a b : List (String × Value)) (k : String) (v : Value) (h : a.lookup k = some v) :
    (a ++ b).lookup k = some v := by
  rw [List.lookup_append, h]; rfl

/-- **In a datasheet that writes no property twice, what any one place says is what the prim has**, whatever the order of
the places. -/
theorem place_holds (places : List (List (String × Value))) (h : writtenOnce places = true)
    (place : List (String × Value)) (hin : place ∈ places) (property : String) (v : Value)
    (hv : place.lookup property = some v) : faceValue places property = some v := by
  unfold faceValue
  induction places with
  | nil => cases hin
  | cons a rest ih =>
    simp only [writtenOnce, Bool.and_eq_true, List.all_eq_true] at h
    rw [List.flatten_cons]
    cases List.mem_cons.mp hin with
    | inl e => subst e; exact lookup_append_some _ _ _ _ hv
    | inr hr =>
      have habsent : ∀ p ∈ a, p.1 ≠ property := by
        intro p hp e
        have := h.1 place hr
        unfold apart at this
        have := List.all_eq_true.mp this p hp
        simp only [Bool.not_eq_true', List.any_eq_false] at this
        exact this (property, v) (lookup_mem hv) (by simpa using e.symm)
      rw [List.lookup_append, lookup_none_of_absent a property habsent]
      simpa using ih h.2 hr

/-- The trap itself: a name written on the prim and in the variant; the variant is not seen. -/
theorem written_twice_hides_the_variant :
    faceValue [[("tau:part:name", .text "Pico")], [("tau:part:name", .text "Pico W")]] "tau:part:name"
        = some (.text "Pico")
      ∧ writtenOnce [[("tau:part:name", .text "Pico")], [("tau:part:name", .text "Pico W")]] = false := by decide
/-- The same between two sets: a name written by `wireless` and by `headers` side by side. -/
theorem two_sets_one_property_is_refused :
    writtenOnce [[], [("tau:part:name", .text "Pico W")], [("tau:part:name", .text "Pico H")]] = false := by decide
/-- With the second set inside the first, one place writes the name, and it holds. -/
theorem nested_sets_write_once :
    writtenOnce [[("tau:part:maker", .text "Raspberry Pi")], [("tau:part:params:wireless", .flag true)],
        [("tau:part:name", .text "Pico WH"), ("tau:part:mpn", .text "SC0919")]] = true
      ∧ faceValue [[("tau:part:maker", .text "Raspberry Pi")], [("tau:part:params:wireless", .flag true)],
        [("tau:part:name", .text "Pico WH"), ("tau:part:mpn", .text "SC0919")]] "tau:part:name"
        = some (.text "Pico WH") := by decide

#print axioms Warehouse.find_filter_agree
#print axioms Warehouse.sealed_means_alone
#print axioms Warehouse.sealed_outside_is_plain
#print axioms Warehouse.sealed_refers_once
#print axioms Warehouse.two_references_are_refused
#print axioms Warehouse.reference_to_anything_is_refused
#print axioms Warehouse.other_arcs_are_refused
#print axioms Warehouse.other_schema_is_refused
#print axioms Warehouse.formula_at_a_parameter_is_allowed
#print axioms Warehouse.formula_elsewhere_is_refused
#print axioms Warehouse.formula_at_the_transform_is_allowed
#print axioms Warehouse.declaration_from_outside_is_refused
#print axioms Warehouse.same_part_same_supply_same_instance
#print axioms Warehouse.reach_in_is_refused
#print axioms Warehouse.reach_deep_is_refused
#print axioms Warehouse.child_variant_is_refused
#print axioms Warehouse.child_off_is_refused
#print axioms Warehouse.smuggled_prim_is_refused
#print axioms Warehouse.child_reference_is_refused
#print axioms Warehouse.move_is_refused
#print axioms Warehouse.child_metadata_is_refused
#print axioms Warehouse.block_is_refused
#print axioms Warehouse.samples_are_refused
#print axioms Warehouse.laundered_is_refused
#print axioms Warehouse.allowed_is_sealed
#print axioms Warehouse.allowed_takes_the_supply
#print axioms Warehouse.allowed_keeps_the_part
#print axioms Warehouse.lookup_none_of_absent
#print axioms Warehouse.lookup_append_some
#print axioms Warehouse.place_holds
#print axioms Warehouse.written_twice_hides_the_variant
#print axioms Warehouse.two_sets_one_property_is_refused
#print axioms Warehouse.nested_sets_write_once
#print axioms Warehouse.opening_a_joint_is_allowed
#print axioms Warehouse.other_ends_of_a_joint_are_refused

end Warehouse
