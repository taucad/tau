import Datasheet
/-!
# One use of a part, in JSON and in USD

In JSON a use of a part gives its parameters in one object, `set`. In USD some of them are attributes and some are
selections of variant sets, because a parameter that changes what other parameters may be is a variant set. The datasheet of
the part says which. This file proves that going from JSON to USD and back loses nothing and adds nothing
(`json_usd_json`), the same from USD to JSON and back (`usd_json_usd`), that a `set` without refusals is written whole
(`nothing_dropped`), and that a label and its variant name find each other (`label_name_label`, `name_label_name`).

A JSON object and the attributes of a prim have no order, so the first is stated up to order. The text of the JSON
(which key first, how a number is written) is the builders' Kani statement, not this file's.
-/
namespace Warehouse

/-- A variant is named by a text. A Boolean parameter that is a variant set has the variants `false` and `true`. -/
def toVariant : Value → Option String
  | .flag b => some (if b then "true" else "false")
  | .text s => some s
  | .number _ => none

def ofVariant : Kind → String → Option Value
  | .flag, s => if s = "true" then some (.flag true) else if s = "false" then some (.flag false) else none
  | .choice, s => some (.text s)
  | _, _ => none

/-- Which parameters are variant sets, and of what kind: the datasheet says. -/
abbrev Sets := String → Option Kind

/-- From JSON to USD: the selections of variants … -/
def variantsOf (sets : Sets) : List (String × Value) → List (String × String)
  | [] => []
  | (n, v) :: rest =>
    match sets n, toVariant v with
    | some _, some s => (n, s) :: variantsOf sets rest
    | _, _ => variantsOf sets rest

/-- … and the attributes. -/
def attrsOf (sets : Sets) (set : List (String × Value)) : List (String × Value) :=
  set.filter fun p => (sets p.1).isNone

/-- From USD to JSON. -/
def readVariants (sets : Sets) : List (String × String) → List (String × Value)
  | [] => []
  | (n, s) :: rest =>
    match (sets n).bind (ofVariant · s) with
    | some v => (n, v) :: readVariants sets rest
    | none => readVariants sets rest

def setOf (sets : Sets) (variants : List (String × String)) (attrs : List (String × Value)) : List (String × Value) :=
  readVariants sets variants ++ attrs

/-- A `set` that the check of `Datasheet` accepts gives a variant set a value of its kind, and a variant set is a choice or
a Boolean. -/
def GoodSet (sets : Sets) (set : List (String × Value)) : Prop :=
  ∀ n v k, (n, v) ∈ set → sets n = some k → (k = .flag ∨ k = .choice) ∧ v.ofKind k = true

/-- A prim as the app writes it: every selection is of a variant set and reads as a value of its kind, and no attribute
has the name of a variant set. -/
def GoodPrim (sets : Sets) (variants : List (String × String)) (attrs : List (String × Value)) : Prop :=
  (∀ n s, (n, s) ∈ variants → ∃ k v, sets n = some k ∧ ofVariant k s = some v) ∧ ∀ n v, (n, v) ∈ attrs → sets n = none

theorem variant_there_and_back {k : Kind} {v : Value} (hk : k = .flag ∨ k = .choice) (hv : v.ofKind k = true) :
    ∃ s, toVariant v = some s ∧ ofVariant k s = some v := by
  rcases hk with rfl | rfl
  · cases v with
    | flag b => cases b <;> exact ⟨_, rfl, by decide⟩
    | number n => simp [Value.ofKind] at hv
    | text s => simp [Value.ofKind] at hv
  · cases v with
    | text s => exact ⟨s, rfl, rfl⟩
    | number n => simp [Value.ofKind] at hv
    | flag b => simp [Value.ofKind] at hv

theorem variant_back_and_there {k : Kind} {s : String} {v : Value} (h : ofVariant k s = some v) : toVariant v = some s := by
  cases k with
  | flag =>
    unfold ofVariant at h
    by_cases h1 : s = "true"
    · simp only [h1, ite_true, Option.some.injEq] at h; subst h; simp [toVariant, h1]
    · by_cases h2 : s = "false"
      · simp only [h2] at h
        have : some (Value.flag false) = some v := by simpa using h
        cases this
        simp [toVariant, h2]
      · simp [h1, h2] at h
  | choice => unfold ofVariant at h; cases h; rfl
  | number => simp [ofVariant] at h
  | text => simp [ofVariant] at h

theorem json_usd_json_split (sets : Sets) (set : List (String × Value)) (h : GoodSet sets set) :
    readVariants sets (variantsOf sets set) = set.filter (fun p => (sets p.1).isSome) := by
  induction set with
  | nil => rfl
  | cons a rest ih =>
    obtain ⟨n, v⟩ := a
    have ih' := ih (fun n v k hm hs => h n v k (List.mem_cons_of_mem _ hm) hs)
    cases hs : sets n with
    | none => simp [variantsOf, hs, ih']
    | some k =>
      have ⟨hk, hv⟩ := h n v k List.mem_cons_self hs
      obtain ⟨s, h1, h2⟩ := variant_there_and_back hk hv
      simp [variantsOf, readVariants, hs, h1, h2, ih']

/-- **From JSON to USD and back gives the same parameters**, each once, with the same values. -/
theorem json_usd_json (sets : Sets) (set : List (String × Value)) (h : GoodSet sets set) :
    (setOf sets (variantsOf sets set) (attrsOf sets set)).Perm set := by
  unfold setOf attrsOf
  rw [json_usd_json_split sets set h]
  have := List.filter_append_perm (fun p : String × Value => (sets p.1).isSome) set
  have hnot : (fun x : String × Value => !(sets x.1).isSome) = fun p => (sets p.1).isNone := by
    funext x; cases sets x.1 <;> rfl
  rw [hnot] at this
  exact this

theorem variantsOf_append (sets : Sets) (a b : List (String × Value)) :
    variantsOf sets (a ++ b) = variantsOf sets a ++ variantsOf sets b := by
  induction a with
  | nil => rfl
  | cons x rest ih =>
    obtain ⟨n, v⟩ := x
    simp only [List.cons_append, variantsOf]
    cases sets n <;> cases toVariant v <;> simp [ih]

/-- **From USD to JSON and back gives the same prim**: the same selections and the same attributes, in the same order. -/
theorem usd_json_usd (sets : Sets) (variants : List (String × String)) (attrs : List (String × Value))
    (h : GoodPrim sets variants attrs) :
    variantsOf sets (setOf sets variants attrs) = variants ∧ attrsOf sets (setOf sets variants attrs) = attrs := by
  obtain ⟨hv, ha⟩ := h
  have hattrs1 : variantsOf sets attrs = [] := by
    induction attrs with
    | nil => rfl
    | cons x rest ih =>
      obtain ⟨n, v⟩ := x
      simp [variantsOf, ha n v List.mem_cons_self, ih (fun n v hm => ha n v (List.mem_cons_of_mem _ hm))]
  have hattrs2 : attrs.filter (fun p => (sets p.1).isNone) = attrs := by
    apply List.filter_eq_self.mpr
    intro p hp
    simp [ha p.1 p.2 hp]
  have hvars : variantsOf sets (readVariants sets variants) = variants
      ∧ (readVariants sets variants).filter (fun p => (sets p.1).isNone) = [] := by
    induction variants with
    | nil => exact ⟨rfl, rfl⟩
    | cons x rest ih =>
      obtain ⟨n, s⟩ := x
      obtain ⟨k, v, hk, hof⟩ := hv n s List.mem_cons_self
      have ih' := ih (fun n s hm => hv n s (List.mem_cons_of_mem _ hm))
      have hto := variant_back_and_there hof
      constructor
      · simp [readVariants, variantsOf, hk, hof, hto, ih'.1]
      · simp only [readVariants, hk, Option.bind_some, hof]
        rw [List.filter_cons_of_neg (by simp [hk])]
        exact ih'.2
  unfold setOf attrsOf
  rw [variantsOf_append, hattrs1, hvars.1, List.filter_append, hvars.2, hattrs2]
  simp

/-- The board of the brief: `{"wireless": true}` is the variant `true` of the set `wireless`, and back. -/
def picoSets : Sets := fun n => if n = "wireless" then some .flag else none

theorem pico_to_usd : variantsOf picoSets [("wireless", .flag true)] = [("wireless", "true")]
    ∧ attrsOf picoSets [("wireless", .flag true)] = [] := by decide
theorem pico_to_json : setOf picoSets [("wireless", "true")] [] = [("wireless", .flag true)] := by decide

/-! ## Nothing is dropped

The first form of `variantsOf` left out an entry that named a variant set with a number. The program refuses such a
`set` by the name of the parameter, and only a `set` without refusals is written. -/

def refusals (sets : Sets) : List (String × Value) → List Fault
  | [] => []
  | (n, v) :: rest =>
    match sets n, toVariant v with
    | some _, none => .wrongKind n :: refusals sets rest
    | _, _ => refusals sets rest

/-- **A `set` without refusals is written whole**: every entry becomes one selection or one attribute. -/
theorem nothing_dropped (sets : Sets) (set : List (String × Value)) (h : refusals sets set = []) :
    (variantsOf sets set).length + (attrsOf sets set).length = set.length := by
  induction set with
  | nil => rfl
  | cons a rest ih =>
    obtain ⟨n, v⟩ := a
    unfold attrsOf at ih ⊢
    cases hs : sets n with
    | none =>
      have hr : refusals sets rest = [] := by simpa [refusals, hs] using h
      have := ih hr
      simp [variantsOf, hs] at this ⊢
      omega
    | some k =>
      cases ht : toVariant v with
      | none => simp [refusals, hs, ht] at h
      | some t =>
        have hr : refusals sets rest = [] := by simpa [refusals, hs, ht] using h
        have := ih hr
        simp [variantsOf, hs, ht] at this ⊢
        omega

theorem number_for_a_variant_set_is_refused :
    refusals picoSets [("wireless", .number 1000000)] = [.wrongKind "wireless"] := by decide

/-! ## Labels and variant names

USD allows letters, digits, `_` and `-` in the name of a variant, so `M2.5` is written `M2_5`. JSON, the designation and
every refusal use the label. The datasheet gives the table of a set: label and name. Its check asks that no two labels and
no two names of a set are the same. -/

def turned (table : List (String × String)) : List (String × String) := table.map fun p => (p.2, p.1)

/-- **From a label to its variant name and back gives the label.** -/
theorem label_name_label (table : List (String × String)) (hn : table.Pairwise (fun a b => a.2 ≠ b.2)) (label name : String)
    (h : table.lookup label = some name) : (turned table).lookup name = some label := by
  induction table with
  | nil => simp [List.lookup] at h
  | cons a rest ih =>
    obtain ⟨l', n'⟩ := a
    have ⟨hfirst, hrest⟩ := List.pairwise_cons.mp hn
    simp only [turned, List.map_cons, List.lookup_cons] at h ⊢
    by_cases hl : label = l'
    · subst hl
      simp only [beq_self_eq_true] at h
      cases h
      simp
    · have hl' : (label == l') = false := by simpa using hl
      rw [hl'] at h
      have hne : name ≠ n' := fun e => hfirst (label, name) (lookup_mem h) (by simpa using e.symm)
      have hne' : (name == n') = false := by simpa using hne
      rw [hne']
      exact ih hrest h

theorem turned_turned (table : List (String × String)) : turned (turned table) = table := by
  simp [turned, List.map_map, Function.comp_def]

/-- **From a variant name to its label and back gives the name.** -/
theorem name_label_name (table : List (String × String)) (hl : table.Pairwise (fun a b => a.1 ≠ b.1)) (label name : String)
    (h : (turned table).lookup name = some label) : table.lookup label = some name := by
  have hp : (turned table).Pairwise (fun a b => a.2 ≠ b.2) := by
    unfold turned
    rw [List.pairwise_map]
    exact hl
  have := label_name_label (turned table) hp name label h
  rwa [turned_turned] at this

def threadTable : List (String × String) := [("M2", "M2"), ("M2.5", "M2_5"), ("M3", "M3")]
theorem thread_label_to_name : threadTable.lookup "M2.5" = some "M2_5" := by decide
theorem thread_name_to_label : (turned threadTable).lookup "M2_5" = some "M2.5" := by decide

#print axioms Warehouse.variant_there_and_back
#print axioms Warehouse.variant_back_and_there
#print axioms Warehouse.json_usd_json_split
#print axioms Warehouse.json_usd_json
#print axioms Warehouse.variantsOf_append
#print axioms Warehouse.usd_json_usd
#print axioms Warehouse.pico_to_usd
#print axioms Warehouse.pico_to_json
#print axioms Warehouse.nothing_dropped
#print axioms Warehouse.number_for_a_variant_set_is_refused
#print axioms Warehouse.label_name_label
#print axioms Warehouse.turned_turned
#print axioms Warehouse.name_label_name
#print axioms Warehouse.thread_label_to_name
#print axioms Warehouse.thread_name_to_label

end Warehouse
