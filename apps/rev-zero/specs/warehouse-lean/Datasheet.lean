import Warehouse
/-!
# A part's datasheet: variants, dependent rules, and what a prim ends up with

A rule such as "this length exists for this thread" is written with USD's own variant sets: the variant of the thread
sets the shortest and the longest length. So what a part declares depends on which variant each of its sets has. A prim
chooses variants and supplies values. This file proves that the check of a prim accepts exactly a good choice with a
supply that fits what the part declares under that choice (`checkPrim_accepts_iff`), that the check of a whole datasheet
looks at every combination of variants there is (`selections_complete`, `admit_iff`), and that equal parts at equal
parameters have equal resolved values however the values were written (`resolved_reordered`, `resolved_restated`).
-/
namespace Warehouse

/-- A set of variants: its name, the variant the part chooses itself, and all it has. -/
structure VariantSet where
  name : String
  own : String
  variants : List String
deriving Repr

/-- A part's datasheet. `decls` is what the part declares once every set has a variant, one for each set in their order. -/
structure Datasheet where
  sets : List VariantSet
  decls : List String → List Decl

def DistinctSets (sets : List VariantSet) : Prop := sets.Pairwise (fun a b => a.name ≠ b.name)

/-! ## The meaning -/

/-- Every variant a prim chooses is a variant of a set the part has. -/
def PicksGood (sets : List VariantSet) (picks : List (String × String)) : Prop :=
  ∀ n c, (n, c) ∈ picks → ∃ s ∈ sets, s.name = n ∧ c ∈ s.variants

/-- `cs` has one variant of each set, in their order. -/
def Chooses : List VariantSet → List String → Prop
  | [], [] => True
  | s :: rest, c :: cs => c ∈ s.variants ∧ Chooses rest cs
  | _, _ => False

/-! ## The checks, as the program has them -/

def setNamed (sets : List VariantSet) (n : String) : Option VariantSet := sets.find? (fun s => s.name == n)

def pickFaults (sets : List VariantSet) (picks : List (String × String)) : List Fault :=
  picks.flatMap fun (n, c) =>
    match setNamed sets n with
    | none => [.unknown n]
    | some s => if c ∈ s.variants then [] else [.notAmong n]

/-- The variant of each set: the prim's choice, or else the part's own. -/
def chosen (sets : List VariantSet) (picks : List (String × String)) : List String :=
  sets.map fun s => (picks.lookup s.name).getD s.own

/-- The check of one prim: its choices of variants first, and then its values against what the part declares under those
choices. -/
def checkPrim (datasheet : Datasheet) (picks : List (String × String)) (supply : List (String × Value)) : List Fault :=
  match pickFaults datasheet.sets picks with
  | [] => check (datasheet.decls (chosen datasheet.sets picks)) supply
  | wrong => wrong

/-- Every combination of variants. -/
def selections : List VariantSet → List (List String)
  | [] => [[]]
  | s :: rest => s.variants.flatMap fun v => (selections rest).map (v :: ·)

def distinctNames : List Decl → Bool
  | [] => true
  | d :: rest => rest.all (fun e => d.name != e.name) && distinctNames rest

/-- What the check of a datasheet asks of the declarations under one combination. -/
def soundDecls (decls : List Decl) : Bool := distinctNames decls && decls.all fun d => (faultsOf d d.own).isEmpty

/-- The check of a whole datasheet, before it may be in a library: under every combination of variants, no two parameters
share a name and every parameter's own value fits it; and every set's own variant is one it has. -/
def admit (datasheet : Datasheet) : Bool :=
  datasheet.sets.all (fun s => decide (s.own ∈ s.variants)) && (selections datasheet.sets).all fun cs => soundDecls (datasheet.decls cs)

/-- The value of every parameter: what the prim supplies, or else the part's own. -/
def resolved (decls : List Decl) (supply : List (String × Value)) : List (String × Value) :=
  decls.map fun d => (d.name, (supply.lookup d.name).getD d.own)

/-! ## Proofs -/

theorem setNamed_none {sets : List VariantSet} {n : String} : setNamed sets n = none ↔ ∀ s ∈ sets, s.name ≠ n := by
  unfold setNamed
  simp [List.find?_eq_none]

theorem setNamed_some {sets : List VariantSet} {n : String} {s : VariantSet} (h : setNamed sets n = some s) :
    s ∈ sets ∧ s.name = n := by
  unfold setNamed at h
  exact ⟨List.mem_of_find?_eq_some h, by simpa using List.find?_some h⟩

theorem setNamed_of_mem {sets : List VariantSet} (hd : DistinctSets sets) {s : VariantSet} (hm : s ∈ sets) :
    setNamed sets s.name = some s := by
  induction sets with
  | nil => cases hm
  | cons a rest ih =>
    unfold setNamed
    rw [List.find?_cons]
    by_cases ha : a.name = s.name
    · have : a = s := by
        rcases List.mem_cons.mp hm with h | h
        · exact h.symm
        · exact absurd ha ((List.pairwise_cons.mp hd).1 s h)
      simp [this]
    · have hne : (a.name == s.name) = false := by simpa using ha
      rw [hne]
      rcases List.mem_cons.mp hm with h | h
      · exact absurd (by rw [h]) ha
      · exact ih (List.pairwise_cons.mp hd).2 h

/-- The choices of variants are without fault exactly when each is a variant of a set the part has. -/
theorem pickFaults_nil_iff {sets : List VariantSet} (hd : DistinctSets sets) (picks : List (String × String)) :
    pickFaults sets picks = [] ↔ PicksGood sets picks := by
  unfold pickFaults PicksGood
  rw [List.flatMap_eq_nil_iff]
  constructor
  · intro h n c hm
    have := h (n, c) hm
    cases hs : setNamed sets n with
    | none => simp [hs] at this
    | some s =>
      simp only [hs] at this
      have ⟨hmem, hname⟩ := setNamed_some hs
      refine ⟨s, hmem, hname, ?_⟩
      by_cases hc : c ∈ s.variants
      · exact hc
      · simp [hc] at this
  · rintro h ⟨n, c⟩ hm
    obtain ⟨s, hmem, hname, hc⟩ := h n c hm
    have := setNamed_of_mem hd hmem
    rw [hname] at this
    simp [this, hc]

/-- A missing variant or a set that is not there is named: the variant by `notAmong`, the set by `unknown`. -/
theorem pickFaults_names {sets : List VariantSet} (hd : DistinctSets sets) (picks : List (String × String)) (f : Fault) :
    f ∈ pickFaults sets picks ↔
      ∃ n c, (n, c) ∈ picks ∧ ((f = .unknown n ∧ ∀ s ∈ sets, s.name ≠ n) ∨ (f = .notAmong n ∧ ∃ s ∈ sets, s.name = n ∧ c ∉ s.variants)) := by
  unfold pickFaults
  rw [List.mem_flatMap]
  constructor
  · rintro ⟨⟨n, c⟩, hm, hf⟩
    refine ⟨n, c, hm, ?_⟩
    cases hs : setNamed sets n with
    | none =>
      simp only [hs, List.mem_singleton] at hf
      exact .inl ⟨hf, setNamed_none.mp hs⟩
    | some s =>
      simp only [hs] at hf
      have ⟨hmem, hname⟩ := setNamed_some hs
      by_cases hc : c ∈ s.variants
      · simp [hc] at hf
      · simp only [hc, ite_false, List.mem_singleton] at hf
        exact .inr ⟨hf, s, hmem, hname, hc⟩
  · rintro ⟨n, c, hm, h⟩
    refine ⟨(n, c), hm, ?_⟩
    rcases h with ⟨hf, hnone⟩ | ⟨hf, s, hmem, hname, hc⟩
    · simp [setNamed_none.mpr hnone, hf]
    · have := setNamed_of_mem hd hmem
      rw [hname] at this
      simp [this, hc, hf]

/-- **A prim is accepted exactly when its variants are variants of the part and its values fit what the part declares
under those variants.** This is the dependent rule: the declarations that a value has to fit are those of the chosen
variants. -/
theorem checkPrim_accepts_iff (datasheet : Datasheet) (hs : DistinctSets datasheet.sets) (hd : ∀ cs, Distinct (datasheet.decls cs))
    (picks : List (String × String)) (supply : List (String × Value)) :
    checkPrim datasheet picks supply = [] ↔
      PicksGood datasheet.sets picks ∧ Admitted (datasheet.decls (chosen datasheet.sets picks)) supply := by
  unfold checkPrim
  cases hp : pickFaults datasheet.sets picks with
  | nil =>
    simp only
    rw [check_accepts_iff (hd _)]
    exact ⟨fun h => ⟨(pickFaults_nil_iff hs picks).mp hp, h⟩, fun h => h.2⟩
  | cons f fs =>
    simp only
    constructor
    · intro h; cases h
    · intro ⟨h, _⟩
      have := (pickFaults_nil_iff hs picks).mpr h
      rw [hp] at this; cases this

/-- The check of a datasheet misses no combination of variants and invents none. -/
theorem selections_complete (sets : List VariantSet) (cs : List String) : cs ∈ selections sets ↔ Chooses sets cs := by
  induction sets generalizing cs with
  | nil =>
    cases cs with
    | nil => simp [selections, Chooses]
    | cons c cs => simp [selections, Chooses]
  | cons s rest ih =>
    cases cs with
    | nil => simp [selections, Chooses]
    | cons c cs =>
      simp only [selections, Chooses, List.mem_flatMap, List.mem_map]
      constructor
      · rintro ⟨v, hv, tail, htail, heq⟩
        cases heq
        exact ⟨hv, (ih cs).mp htail⟩
      · rintro ⟨hc, hrest⟩
        exact ⟨c, hc, cs, (ih cs).mpr hrest, rfl⟩

theorem distinctNames_iff (decls : List Decl) : distinctNames decls = true ↔ Distinct decls := by
  unfold Distinct
  induction decls with
  | nil => simp [distinctNames]
  | cons d rest ih =>
    simp only [distinctNames, Bool.and_eq_true, List.all_eq_true, List.pairwise_cons, ih]
    constructor
    · rintro ⟨h1, h2⟩; exact ⟨fun e he => by simpa using h1 e he, h2⟩
    · rintro ⟨h1, h2⟩; exact ⟨fun e he => by simpa using h1 e he, h2⟩

theorem soundDecls_iff (decls : List Decl) : soundDecls decls = true ↔ Distinct decls ∧ ∀ d ∈ decls, Fits d d.own := by
  unfold soundDecls
  rw [Bool.and_eq_true, distinctNames_iff, List.all_eq_true]
  constructor
  · rintro ⟨h1, h2⟩
    exact ⟨h1, fun d hm => (faultsOf_nil_iff d d.own).mp (by simpa using h2 d hm)⟩
  · rintro ⟨h1, h2⟩
    exact ⟨h1, fun d hm => by simpa using (faultsOf_nil_iff d d.own).mpr (h2 d hm)⟩

/-- **A datasheet is let into a library exactly when it is sound under every combination of variants**: every set's own
variant is one it has, and whichever variants are chosen, no two parameters share a name and every parameter's own value
fits it. -/
theorem admit_iff (datasheet : Datasheet) :
    admit datasheet = true ↔
      (∀ s ∈ datasheet.sets, s.own ∈ s.variants) ∧
        ∀ cs, Chooses datasheet.sets cs → Distinct (datasheet.decls cs) ∧ ∀ d ∈ datasheet.decls cs, Fits d d.own := by
  unfold admit
  rw [Bool.and_eq_true, List.all_eq_true, List.all_eq_true]
  constructor
  · rintro ⟨h1, h2⟩
    exact ⟨fun s hm => by simpa using h1 s hm,
      fun cs hc => (soundDecls_iff _).mp (h2 cs ((selections_complete _ _).mpr hc))⟩
  · rintro ⟨h1, h2⟩
    exact ⟨fun s hm => by simpa using h1 s hm,
      fun cs hc => (soundDecls_iff _).mpr (h2 cs ((selections_complete _ _).mp hc))⟩

theorem lookup_mem {α : Type} {l : List (String × α)} {k : String} {v : α} (h : l.lookup k = some v) : (k, v) ∈ l := by
  induction l with
  | nil => simp [List.lookup] at h
  | cons a rest ih =>
    obtain ⟨k', v'⟩ := a
    rw [List.lookup_cons] at h
    by_cases hk : k = k'
    · subst hk
      simp only [beq_self_eq_true] at h
      cases h
      exact List.mem_cons_self
    · have : (k == k') = false := by simpa using hk
      rw [this] at h
      exact List.mem_cons_of_mem _ (ih h)

/-- What a good choice of variants comes to is one of the combinations that the check of the datasheet looked at. -/
theorem chosen_chooses {sets : List VariantSet} (hd : DistinctSets sets) (hown : ∀ s ∈ sets, s.own ∈ s.variants)
    {picks : List (String × String)} (hp : PicksGood sets picks) : Chooses sets (chosen sets picks) := by
  suffices h : ∀ part : List VariantSet, (∀ s ∈ part, s ∈ sets) → Chooses part (part.map fun s => (picks.lookup s.name).getD s.own) from
    h sets (fun _ hm => hm)
  intro part
  induction part with
  | nil => intro _; simp [Chooses]
  | cons s rest ih =>
    intro hsub
    simp only [List.map_cons, Chooses]
    refine ⟨?_, ih (fun t ht => hsub t (List.mem_cons_of_mem _ ht))⟩
    have hs := hsub s List.mem_cons_self
    cases hl : picks.lookup s.name with
    | none => simpa using hown s hs
    | some c =>
      obtain ⟨t, ht, hname, hc⟩ := hp s.name c (lookup_mem hl)
      have h1 := setNamed_of_mem hd ht
      have h2 := setNamed_of_mem hd hs
      rw [hname] at h1
      rw [h2] at h1
      cases h1
      simpa using hc

/-- **Every parameter of an accepted prim of an admitted part has a value that fits it**, whether the prim supplied it
or left it to the part. Nothing reaches a model that was not checked. -/
theorem accepted_values_fit (datasheet : Datasheet) (ha : admit datasheet = true) (hs : DistinctSets datasheet.sets)
    (picks : List (String × String)) (supply : List (String × Value)) (hok : checkPrim datasheet picks supply = []) :
    ∀ d ∈ datasheet.decls (chosen datasheet.sets picks), Fits d ((supply.lookup d.name).getD d.own) := by
  obtain ⟨hown, hall⟩ := (admit_iff datasheet).mp ha
  have hpicks : PicksGood datasheet.sets picks := by
    unfold checkPrim at hok
    cases hp : pickFaults datasheet.sets picks with
    | nil => exact (pickFaults_nil_iff hs picks).mp hp
    | cons f fs => rw [hp] at hok; cases hok
  have ⟨hdist, hfit⟩ := hall _ (chosen_chooses hs hown hpicks)
  have hadm : Admitted (datasheet.decls (chosen datasheet.sets picks)) supply := by
    unfold checkPrim at hok
    rw [(pickFaults_nil_iff hs picks).mpr hpicks] at hok
    exact (check_accepts_iff hdist supply).mp hok
  intro d hd
  cases hl : supply.lookup d.name with
  | none => simpa using hfit d hd
  | some v =>
    obtain ⟨d', hd', hname, hfits⟩ := hadm d.name v (lookup_mem hl)
    have h1 := declared_of_mem hdist hd'
    have h2 := declared_of_mem hdist hd
    rw [hname, h2] at h1
    cases h1
    simpa using hfits

/-! ## Equal parts at equal parameters -/

def DistinctKeys {α : Type} (l : List (String × α)) : Prop := l.Pairwise (fun a b => a.1 ≠ b.1)

theorem mem_lookup {α : Type} {l : List (String × α)} (hd : DistinctKeys l) {k : String} {v : α} (h : (k, v) ∈ l) :
    l.lookup k = some v := by
  induction l with
  | nil => cases h
  | cons a rest ih =>
    obtain ⟨k', v'⟩ := a
    rw [List.lookup_cons]
    rcases List.mem_cons.mp h with heq | hin
    · cases heq; simp
    · have hne : k ≠ k' := fun e => (List.pairwise_cons.mp hd).1 (k, v) hin (by simp [e])
      have : (k == k') = false := by simpa using hne
      rw [this]
      exact ih (List.pairwise_cons.mp hd).2 hin

theorem lookup_reordered {α : Type} {s t : List (String × α)} (hs : DistinctKeys s) (h : s.Perm t) (k : String) :
    s.lookup k = t.lookup k := by
  have ht : DistinctKeys t :=
    (h.pairwise_iff (R := fun (a b : String × α) => a.1 ≠ b.1) (fun hab e => hab e.symm)).mp hs
  cases hl : s.lookup k with
  | some v => exact (mem_lookup ht (h.mem_iff.mp (lookup_mem hl))).symm
  | none =>
    cases hr : t.lookup k with
    | none => rfl
    | some v =>
      have := mem_lookup hs (h.mem_iff.mpr (lookup_mem hr))
      rw [hl] at this; cases this

/-- The order in which a prim writes its values does not change what its parameters are. -/
theorem resolved_reordered (decls : List Decl) {s t : List (String × Value)} (hs : DistinctKeys s) (h : s.Perm t) :
    resolved decls s = resolved decls t := by
  unfold resolved
  apply List.map_congr_left
  intro d _
  rw [lookup_reordered hs h]

theorem lookup_append_one {α : Type} (s : List (String × α)) (k n : String) (v : α) :
    (s ++ [(n, v)]).lookup k = match s.lookup k with
      | some w => some w
      | none => if k == n then some v else none := by
  induction s with
  | nil => cases h : (k == n) <;> simp [List.lookup, h]
  | cons a rest ih =>
    obtain ⟨k', v'⟩ := a
    simp only [List.cons_append, List.lookup_cons]
    cases (k == k') with
    | true => rfl
    | false => exact ih

/-- A prim that writes out a value which the part has anyway is the same part at the same parameters. -/
theorem resolved_restated {decls : List Decl} (hd : Distinct decls) (s : List (String × Value)) {d : Decl}
    (hm : d ∈ decls) : resolved decls (s ++ [(d.name, d.own)]) = resolved decls s := by
  unfold resolved
  apply List.map_congr_left
  intro e he
  rw [lookup_append_one]
  cases hl : s.lookup e.name with
  | some w => rfl
  | none =>
    by_cases hn : e.name = d.name
    · have h1 := declared_of_mem hd he
      have h2 := declared_of_mem hd hm
      rw [hn, h2] at h1
      cases h1
      simp
    · have : (e.name == d.name) = false := by simpa using hn
      simp [this]

/-! ## The example of the brief: one bolt, many sizes

Lengths in thousandths of a millimetre. `M3` takes 5 to 30 mm and `M4` 6 to 40 mm, each out of the standard's series, and
the head goes with the thread. -/

def series : List Value := [5000, 6000, 8000, 10000, 12000, 16000, 20000, 25000, 30000, 35000, 40000].map Value.number

def bolt : Datasheet where
  sets := [{ name := "thread", own := "M3", variants := ["M3", "M4"] }]
  decls
    | ["M3"] => [
        { name := "length", kind := .number, own := .number 12000, least := some 5000, most := some 30000, among := some series },
        { name := "dk", kind := .number, own := .number 5500, free := false }]
    | ["M4"] => [
        { name := "length", kind := .number, own := .number 12000, least := some 6000, most := some 40000, among := some series },
        { name := "dk", kind := .number, own := .number 7000, free := false }]
    | _ => []

theorem bolt_admitted : admit bolt = true := by decide
theorem bolt_as_it_is : checkPrim bolt [] [] = [] := by decide
theorem bolt_m4_by_16 : checkPrim bolt [("thread", "M4")] [("length", .number 16000)] = [] := by decide
theorem bolt_m4_by_35 : checkPrim bolt [("thread", "M4")] [("length", .number 35000)] = [] := by decide
/-- The same length that an M4 takes is refused for an M3, by name. -/
theorem bolt_m3_by_35 : checkPrim bolt [("thread", "M3")] [("length", .number 35000)] = [.above "length"] := by decide
theorem bolt_no_such_thread : checkPrim bolt [("thread", "M7")] [] = [.notAmong "thread"] := by decide
theorem bolt_no_such_set : checkPrim bolt [("size", "M3")] [] = [.unknown "size"] := by decide
theorem bolt_no_such_name : checkPrim bolt [] [("lenght", .number 12000)] = [.unknown "lenght"] := by decide
theorem bolt_wrong_kind : checkPrim bolt [] [("length", .text "long")] = [.wrongKind "length"] := by decide
theorem bolt_not_in_series : checkPrim bolt [] [("length", .number 13000)] = [.notAmong "length"] := by decide
theorem bolt_too_short : checkPrim bolt [] [("length", .number 4000)] = [.below "length", .notAmong "length"] := by decide
theorem bolt_head_is_fixed : checkPrim bolt [] [("dk", .number 9000)] = [.notFree "dk"] := by decide
/-- Every fault of a prim is named, not only the first. -/
theorem bolt_two_faults : checkPrim bolt [] [("lenght", .number 12000), ("dk", .number 9000)] = [.unknown "lenght", .notFree "dk"] := by
  decide

/-! ## A choice is made by selecting a variant, never by writing its label

Each variant writes the label of its set as the value of the set's parameter. A project's own opinion is stronger than
a variant's, so a project could select one variant and state the label of another, and the list of parts would name a
part that was not built. A parameter that is a variant set is therefore fixed: the only value an instance may write
for it is the label of the variant it selected. A switch restates its label as a flag: the label of a set whose values
are Booleans is the word `true` or `false`. -/

/-- The label that a value states: a text is its own label, and a flag is the word for it. A number states none. -/
def labelOf : Value → Option String
  | .text s => some s
  | .flag true => some "true"
  | .flag false => some "false"
  | .number _ => none

def labelFaults (sets : List VariantSet) (picks : List (String × String)) (supply : List (String × Value)) : List Fault :=
  supply.flatMap fun (n, v) =>
    match setNamed sets n with
    | none => []
    | some s => if labelOf v = some ((picks.lookup n).getD s.own) then [] else [.notFree n]

/-- **The check of labels accepts exactly the supplies that restate the selected variant.** -/
theorem labelFaults_nil_iff (sets : List VariantSet) (picks : List (String × String)) (supply : List (String × Value)) :
    labelFaults sets picks supply = [] ↔
      ∀ n v s, (n, v) ∈ supply → setNamed sets n = some s → labelOf v = some ((picks.lookup n).getD s.own) := by
  unfold labelFaults
  rw [List.flatMap_eq_nil_iff]
  constructor
  · intro h n v s hm hs
    have := h (n, v) hm
    simp only [hs] at this
    by_cases hv : labelOf v = some ((picks.lookup n).getD s.own)
    · exact hv
    · simp [hv] at this
  · rintro h ⟨n, v⟩ hm
    cases hs : setNamed sets n with
    | none => simp [hs]
    | some s => simp [hs, h n v s hm hs]

/-- A label written against the selection: `thread = M3` selected and "M4" stated. -/
theorem label_against_selection : labelFaults bolt.sets [("thread", "M3")] [("thread", .text "M4")] = [.notFree "thread"] := by
  decide
/-- A label written with no selection: the part's own variant holds, and the label of another is refused. -/
theorem label_without_selection : labelFaults bolt.sets [] [("thread", .text "M4")] = [.notFree "thread"] := by decide
/-- The label of the selected variant, written out, is accepted, as every restated fixed value is. -/
theorem label_restated : labelFaults bolt.sets [("thread", "M4")] [("thread", .text "M4"), ("length", .number 16000)] = [] := by
  decide
/-- A switch restated: with the variant `true` of `wireless` in force, the flag `true` is accepted and `false` is not. -/
theorem switch_restated :
    labelFaults [⟨"wireless", "false", ["false", "true"]⟩] [("wireless", "true")] [("wireless", .flag true)] = []
      ∧ labelFaults [⟨"wireless", "false", ["false", "true"]⟩] [("wireless", "true")] [("wireless", .flag false)]
          = [.notFree "wireless"]
      ∧ labelFaults [⟨"wireless", "false", ["false", "true"]⟩] [] [("wireless", .flag false)] = [] := by decide

#print axioms Warehouse.switch_restated
#print axioms Warehouse.labelFaults_nil_iff
#print axioms Warehouse.label_against_selection
#print axioms Warehouse.label_without_selection
#print axioms Warehouse.label_restated
#print axioms Warehouse.setNamed_none
#print axioms Warehouse.setNamed_some
#print axioms Warehouse.setNamed_of_mem
#print axioms Warehouse.pickFaults_nil_iff
#print axioms Warehouse.pickFaults_names
#print axioms Warehouse.checkPrim_accepts_iff
#print axioms Warehouse.selections_complete
#print axioms Warehouse.distinctNames_iff
#print axioms Warehouse.soundDecls_iff
#print axioms Warehouse.admit_iff
#print axioms Warehouse.lookup_mem
#print axioms Warehouse.chosen_chooses
#print axioms Warehouse.accepted_values_fit
#print axioms Warehouse.mem_lookup
#print axioms Warehouse.lookup_reordered
#print axioms Warehouse.resolved_reordered
#print axioms Warehouse.lookup_append_one
#print axioms Warehouse.resolved_restated
#print axioms Warehouse.bolt_admitted
#print axioms Warehouse.bolt_as_it_is
#print axioms Warehouse.bolt_m4_by_16
#print axioms Warehouse.bolt_m4_by_35
#print axioms Warehouse.bolt_m3_by_35
#print axioms Warehouse.bolt_no_such_thread
#print axioms Warehouse.bolt_no_such_set
#print axioms Warehouse.bolt_no_such_name
#print axioms Warehouse.bolt_wrong_kind
#print axioms Warehouse.bolt_not_in_series
#print axioms Warehouse.bolt_too_short
#print axioms Warehouse.bolt_head_is_fixed
#print axioms Warehouse.bolt_two_faults

end Warehouse
