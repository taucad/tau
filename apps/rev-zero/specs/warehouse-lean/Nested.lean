import Datasheet
/-!
# A variant set inside a variant of another

Where a value hangs on two choices (the length of an insert on its thread and on short, standard or long), or where a
choice exists only for some of another (not every fan size comes in every depth), the second set lies inside the
variants of the first, one deep. Then a combination that nobody makes is not a combination: it cannot be chosen, and
the admission of the datasheet does not ask anything of it.

This file reduces such a datasheet to the flat datasheets of `Datasheet`: once the outer sets are chosen, the sets in force are the
outer sets and the inner sets that those variants bring. It proves that a prim is accepted exactly when its choices are
variants of the sets in force and its values fit what the part declares under them (`checkNested_accepts_iff`), that
the admission looks at exactly the combinations that exist (`selectionsNested_complete`, `admitNested_iff`), and that
nothing unchecked reaches a model (`accepted_values_fit_nested`).
-/
namespace Warehouse

/-- A datasheet with sets inside sets, one deep. `inner` gives the sets that the chosen variants of the outer sets bring;
`decls` is what the part declares for the outer choices followed by the inner ones. -/
structure Nested where
  outer : List VariantSet
  inner : List String → List VariantSet
  decls : List String → List Decl

/-- The variant of every outer set: the prim's choice, or else the part's own. -/
def Nested.outerChosen (n : Nested) (picks : List (String × String)) : List String := chosen n.outer picks

/-- The sets in force for a prim: the outer sets, and the inner sets that its outer choices bring. -/
def Nested.inForce (n : Nested) (picks : List (String × String)) : Datasheet where
  sets := n.outer ++ n.inner (n.outerChosen picks)
  decls := n.decls

/-- The check of one prim of a datasheet with sets inside sets. -/
def checkNested (n : Nested) (picks : List (String × String)) (supply : List (String × Value)) : List Fault :=
  checkPrim (n.inForce picks) picks supply

/-! ## The meaning -/

/-- A combination that exists: one variant of each outer set, and then one of each set those variants bring. -/
def ChoosesNested (n : Nested) (all : List String) : Prop :=
  ∃ cs ds, all = cs ++ ds ∧ Chooses n.outer cs ∧ Chooses (n.inner cs) ds

/-! ## The admission -/

def selectionsNested (n : Nested) : List (List String) :=
  (selections n.outer).flatMap fun cs => (selections (n.inner cs)).map (cs ++ ·)

def distinctSets : List VariantSet → Bool
  | [] => true
  | s :: rest => rest.all (fun t => s.name != t.name) && distinctSets rest

def admitNested (n : Nested) : Bool :=
  n.outer.all (fun s => decide (s.own ∈ s.variants)) && (selections n.outer).all fun cs =>
    (n.inner cs).all (fun s => decide (s.own ∈ s.variants)) && distinctSets (n.outer ++ n.inner cs)
      && (selections (n.inner cs)).all fun ds => soundDecls (n.decls (cs ++ ds))

/-! ## Proofs -/

theorem chosen_append (a b : List VariantSet) (picks : List (String × String)) :
    chosen (a ++ b) picks = chosen a picks ++ chosen b picks := by
  simp [chosen]

/-- **A prim is accepted exactly when each of its choices is a variant of a set in force, and its values fit what the
part declares under its outer and inner choices.** A choice of an inner set that the outer choice does not bring, or of
a variant that the inner set does not have under that outer choice, is not a variant of a set in force. -/
theorem checkNested_accepts_iff (n : Nested) (picks : List (String × String)) (supply : List (String × Value))
    (hs : DistinctSets (n.inForce picks).sets) (hd : ∀ cs, Distinct (n.decls cs)) :
    checkNested n picks supply = [] ↔
      PicksGood (n.outer ++ n.inner (n.outerChosen picks)) picks ∧
        Admitted (n.decls (n.outerChosen picks ++ chosen (n.inner (n.outerChosen picks)) picks)) supply := by
  unfold checkNested
  rw [checkPrim_accepts_iff (n.inForce picks) hs hd picks supply]
  simp [Nested.inForce, chosen_append, Nested.outerChosen]

theorem selectionsNested_complete (n : Nested) (all : List String) : all ∈ selectionsNested n ↔ ChoosesNested n all := by
  unfold selectionsNested ChoosesNested
  rw [List.mem_flatMap]
  constructor
  · rintro ⟨cs, hcs, hall⟩
    obtain ⟨ds, hds, rfl⟩ := List.mem_map.mp hall
    exact ⟨cs, ds, rfl, (selections_complete _ _).mp hcs, (selections_complete _ _).mp hds⟩
  · rintro ⟨cs, ds, rfl, hcs, hds⟩
    exact ⟨cs, (selections_complete _ _).mpr hcs, List.mem_map.mpr ⟨ds, (selections_complete _ _).mpr hds, rfl⟩⟩

theorem distinctSets_iff (sets : List VariantSet) : distinctSets sets = true ↔ DistinctSets sets := by
  unfold DistinctSets
  induction sets with
  | nil => simp [distinctSets]
  | cons s rest ih =>
    simp only [distinctSets, Bool.and_eq_true, List.all_eq_true, List.pairwise_cons, ih]
    constructor
    · rintro ⟨h1, h2⟩; exact ⟨fun t ht => by simpa using h1 t ht, h2⟩
    · rintro ⟨h1, h2⟩; exact ⟨fun t ht => by simpa using h1 t ht, h2⟩

/-- **The admission asks soundness of exactly the combinations that exist.** -/
theorem admitNested_iff (n : Nested) :
    admitNested n = true ↔
      (∀ s ∈ n.outer, s.own ∈ s.variants) ∧
        ∀ cs, Chooses n.outer cs →
          (∀ s ∈ n.inner cs, s.own ∈ s.variants) ∧ DistinctSets (n.outer ++ n.inner cs) ∧
            ∀ ds, Chooses (n.inner cs) ds → Distinct (n.decls (cs ++ ds)) ∧ ∀ d ∈ n.decls (cs ++ ds), Fits d d.own := by
  unfold admitNested
  simp only [Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq, distinctSets_iff, soundDecls_iff]
  constructor
  · rintro ⟨h1, h2⟩
    refine ⟨h1, fun cs hcs => ?_⟩
    obtain ⟨⟨h3, h4⟩, h5⟩ := h2 cs ((selections_complete _ _).mpr hcs)
    exact ⟨h3, h4, fun ds hds => h5 ds ((selections_complete _ _).mpr hds)⟩
  · rintro ⟨h1, h2⟩
    refine ⟨h1, fun cs hcs => ?_⟩
    obtain ⟨h3, h4, h5⟩ := h2 cs ((selections_complete _ _).mp hcs)
    exact ⟨⟨h3, h4⟩, fun ds hds => h5 ds ((selections_complete _ _).mp hds)⟩

/-- Good choices among sets of distinct names come to one variant of each set of any part of them. -/
theorem chooses_part {sets : List VariantSet} (hd : DistinctSets sets) {picks : List (String × String)}
    (hp : PicksGood sets picks) (part : List VariantSet) (hsub : ∀ s ∈ part, s ∈ sets)
    (hown : ∀ s ∈ part, s.own ∈ s.variants) : Chooses part (chosen part picks) := by
  unfold chosen
  induction part with
  | nil => simp [Chooses]
  | cons s rest ih =>
    simp only [List.map_cons, Chooses]
    refine ⟨?_, ih (fun t ht => hsub t (List.mem_cons_of_mem _ ht)) (fun t ht => hown t (List.mem_cons_of_mem _ ht))⟩
    have hs := hsub s List.mem_cons_self
    cases hl : picks.lookup s.name with
    | none => simpa using hown s List.mem_cons_self
    | some c =>
      obtain ⟨t, ht, hname, hc⟩ := hp s.name c (lookup_mem hl)
      have h1 := setNamed_of_mem hd ht
      have h2 := setNamed_of_mem hd hs
      rw [hname] at h1
      rw [h2] at h1
      cases h1
      simpa using hc

/-- **Every parameter of an accepted prim of an admitted datasheet has a value that fits it**, also where sets lie inside
sets. -/
theorem accepted_values_fit_nested (n : Nested) (ha : admitNested n = true) (picks : List (String × String))
    (supply : List (String × Value)) (hok : checkNested n picks supply = []) :
    ∀ d ∈ n.decls (n.outerChosen picks ++ chosen (n.inner (n.outerChosen picks)) picks),
      Fits d ((supply.lookup d.name).getD d.own) := by
  obtain ⟨hown, hall⟩ := (admitNested_iff n).mp ha
  -- The outer choices are a combination whatever the prim wrote for them: a choice that is no variant falls back on
  -- nothing here, so first learn from the check that the choices are good.
  have houterDistinct : DistinctSets n.outer := by
    cases hsel : selections n.outer with
    | nil =>
      -- No combination of the outer sets at all: some outer set has no variant, against `hown`.
      have : ∀ sets : List VariantSet, (∀ s ∈ sets, s.own ∈ s.variants) → selections sets ≠ [] := by
        intro sets
        induction sets with
        | nil => intro _; simp [selections]
        | cons s rest ih =>
          intro h
          have hrest := ih (fun t ht => h t (List.mem_cons_of_mem _ ht))
          obtain ⟨r, hr⟩ := List.exists_mem_of_ne_nil _ hrest
          have hm : (s.own :: r) ∈ selections (s :: rest) := by
            simp only [selections, List.mem_flatMap, List.mem_map]
            exact ⟨s.own, h s List.mem_cons_self, r, hr, rfl⟩
          exact List.ne_nil_of_mem hm
      exact absurd hsel (this n.outer hown)
    | cons cs _ =>
      have hcs : Chooses n.outer cs := (selections_complete _ _).mp (by rw [hsel]; exact List.mem_cons_self)
      have := (hall cs hcs).2.1
      exact (List.pairwise_append.mp this).1
  have hpicksOuter : Chooses n.outer (n.outerChosen picks) := by
    -- The check of the choices looked every pick up among the sets in force; a pick of an outer set is among them.
    have hforce : pickFaults (n.inForce picks).sets picks = [] := by
      unfold checkNested checkPrim at hok
      cases hp : pickFaults (n.inForce picks).sets picks with
      | nil => rfl
      | cons f fs => rw [hp] at hok; cases hok
    unfold Nested.outerChosen chosen
    suffices h : ∀ part : List VariantSet, (∀ s ∈ part, s ∈ n.outer) →
        Chooses part (part.map fun s => (picks.lookup s.name).getD s.own) from h n.outer (fun _ hm => hm)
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
        -- `s` is the first set of its name among the sets in force, because the outer sets come first and have
        -- distinct names; so the check of the choices held `c` against `s`.
        have hfound : setNamed (n.inForce picks).sets s.name = some s := by
          unfold setNamed Nested.inForce
          simp only
          rw [List.find?_append]
          have := setNamed_of_mem houterDistinct hs
          unfold setNamed at this
          rw [this]
          rfl
        have hmem := lookup_mem hl
        unfold pickFaults at hforce
        have := (List.flatMap_eq_nil_iff.mp hforce) (s.name, c) hmem
        simp only [hfound] at this
        by_cases hc : c ∈ s.variants
        · simpa using hc
        · simp [hc] at this
  obtain ⟨hinnerOwn, hdistinct, hsound⟩ := hall _ hpicksOuter
  have hd : ∀ cs, Distinct (n.decls cs) → True := fun _ _ => trivial
  have hgood : PicksGood (n.outer ++ n.inner (n.outerChosen picks)) picks := by
    have hforce : pickFaults (n.inForce picks).sets picks = [] := by
      unfold checkNested checkPrim at hok
      cases hp : pickFaults (n.inForce picks).sets picks with
      | nil => rfl
      | cons f fs => rw [hp] at hok; cases hok
    exact (pickFaults_nil_iff hdistinct picks).mp hforce
  have hinner : Chooses (n.inner (n.outerChosen picks)) (chosen (n.inner (n.outerChosen picks)) picks) :=
    chooses_part hdistinct hgood _ (fun s hs => List.mem_append_right _ hs) hinnerOwn
  obtain ⟨hdist, hfit⟩ := hsound _ hinner
  have hadm : Admitted (n.decls (n.outerChosen picks ++ chosen (n.inner (n.outerChosen picks)) picks)) supply := by
    have hforce : pickFaults (n.inForce picks).sets picks = [] := (pickFaults_nil_iff hdistinct picks).mpr hgood
    unfold checkNested checkPrim at hok
    rw [hforce] at hok
    have hsame : (n.inForce picks).decls (chosen (n.inForce picks).sets picks)
        = n.decls (n.outerChosen picks ++ chosen (n.inner (n.outerChosen picks)) picks) := by
      simp [Nested.inForce, chosen_append, Nested.outerChosen]
    rw [hsame] at hok
    exact (check_accepts_iff hdist supply).mp hok
  intro d hdm
  cases hl : supply.lookup d.name with
  | none => simpa using hfit d hdm
  | some v =>
    obtain ⟨d', hd', hname, hfits⟩ := hadm d.name v (lookup_mem hl)
    have h1 := declared_of_mem hdist hd'
    have h2 := declared_of_mem hdist hdm
    rw [hname, h2] at h1
    cases h1
    simpa using hfits

/-! ## The insert: its length hangs on the thread and on short, standard or long

Lengths in thousandths of a millimetre. `M2` comes short and standard, `M3` standard and long. -/

def insert : Nested where
  outer := [{ name := "thread", own := "M3", variants := ["M2", "M3"] }]
  inner
    | ["M2"] => [{ name := "length", own := "standard", variants := ["short", "standard"] }]
    | ["M3"] => [{ name := "length", own := "standard", variants := ["standard", "long"] }]
    | _ => []
  decls
    | ["M2", "short"] => [{ name := "l", kind := .number, own := .number 3000, free := false }]
    | ["M2", "standard"] => [{ name := "l", kind := .number, own := .number 4000, free := false }]
    | ["M3", "standard"] => [{ name := "l", kind := .number, own := .number 5700, free := false }]
    | ["M3", "long"] => [{ name := "l", kind := .number, own := .number 8000, free := false }]
    | _ => []

theorem insert_admitted : admitNested insert = true := by decide
/-- Four combinations exist, not the six of two sets side by side. -/
theorem insert_has_four : (selectionsNested insert).length = 4 := by decide
theorem insert_as_it_is : checkNested insert [] [] = [] := by decide
theorem insert_m2_short : checkNested insert [("thread", "M2"), ("length", "short")] [] = [] := by decide
/-- A length that exists for one thread is refused for another, by the name of the set. -/
theorem insert_m2_long : checkNested insert [("thread", "M2"), ("length", "long")] [] = [.notAmong "length"] := by decide
theorem insert_m3_short : checkNested insert [("length", "short")] [] = [.notAmong "length"] := by decide
/-- A choice of nothing is a choice, and it is no variant. -/
theorem insert_empty_choice : checkNested insert [("length", "")] [] = [.notAmong "length"] := by decide

/-! ## A number of teeth: a whole number is a number with a step of one -/

def teeth : List Decl :=
  [{ name := "teeth", kind := .number, own := .number 20000000, least := some 12000000, most := some 80000000, step := some 1000000 }]

theorem teeth_whole : check teeth [("teeth", .number 36000000)] = [] := by decide
theorem teeth_and_a_half : check teeth [("teeth", .number 20500000)] = [.offStep "teeth"] := by decide

#print axioms Warehouse.chosen_append
#print axioms Warehouse.checkNested_accepts_iff
#print axioms Warehouse.selectionsNested_complete
#print axioms Warehouse.distinctSets_iff
#print axioms Warehouse.admitNested_iff
#print axioms Warehouse.chooses_part
#print axioms Warehouse.accepted_values_fit_nested
#print axioms Warehouse.insert_admitted
#print axioms Warehouse.insert_has_four
#print axioms Warehouse.insert_as_it_is
#print axioms Warehouse.insert_m2_short
#print axioms Warehouse.insert_m2_long
#print axioms Warehouse.insert_m3_short
#print axioms Warehouse.insert_empty_choice
#print axioms Warehouse.teeth_whole
#print axioms Warehouse.teeth_and_a_half

end Warehouse
