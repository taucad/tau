/-!
# What a part takes, what a prim gives it, and the refusal that names what is wrong

A part declares its parameters. A prim that uses the part supplies values for some of them. This file states, without
any checker, what it means for a supplied value to be wrong (`Wrong`, `WrongIn`) and to fit (`Fits`), and proves that
the checker `check` reports exactly the faults there are, each by the name of its parameter.

Numbers are whole numbers of a smallest unit here. The program compares the numbers that a file writes, and refuses
one that is not finite before any of this.
-/
namespace Warehouse

/-- A value that a prim can supply. -/
inductive Value where
  | number (n : Int)
  | flag (b : Bool)
  | text (s : String)
deriving DecidableEq, Repr

/-- What kind of value a parameter takes. A choice is a text out of a list. -/
inductive Kind where
  | number | flag | choice | text
deriving DecidableEq, Repr

def Value.ofKind : Value → Kind → Bool
  | .number _, .number => true
  | .flag _, .flag => true
  | .text _, .choice => true
  | .text _, .text => true
  | _, _ => false

/-- One declared parameter. `own` is the value the part gives it itself. A parameter that is not `free` is fixed by the
part, for example the head diameter that goes with a thread, and a prim may not supply another value for it. -/
structure Decl where
  name : String
  kind : Kind
  own : Value
  free : Bool := true
  least : Option Int := none
  most : Option Int := none
  among : Option (List Value) := none
  step : Option Int := none
deriving Repr

/-- A refusal. Each names the parameter it is about. -/
inductive Fault where
  | unknown (name : String)
  | wrongKind (name : String)
  | below (name : String)
  | above (name : String)
  | notAmong (name : String)
  | notFree (name : String)
  | offStep (name : String)
deriving DecidableEq, Repr

/-! ## The meaning, stated without a checker -/

def TooLow (d : Decl) (v : Value) : Prop := ∃ l n, d.least = some l ∧ v = .number n ∧ n < l
def TooHigh (d : Decl) (v : Value) : Prop := ∃ m n, d.most = some m ∧ v = .number n ∧ m < n
def Outside (d : Decl) (v : Value) : Prop := ∃ vs, d.among = some vs ∧ v ∉ vs
/-- A number that is not a whole number of steps from the least, or from nothing where there is no least. A whole
number (teeth, cells) is a number with a step of one. -/
def OffStep (d : Decl) (v : Value) : Prop := ∃ s n, d.step = some s ∧ v = .number n ∧ (n - d.least.getD 0) % s ≠ 0

/-- What is wrong with the value `v` for the declared parameter `d`. A value of the wrong kind is only that: its size
is not looked at. A fixed parameter takes its own value and no other. -/
inductive Wrong (d : Decl) (v : Value) : Fault → Prop
  | kind : v.ofKind d.kind = false → Wrong d v (.wrongKind d.name)
  | fixed : v.ofKind d.kind = true → d.free = false → v ≠ d.own → Wrong d v (.notFree d.name)
  | below : v.ofKind d.kind = true → d.free = true → TooLow d v → Wrong d v (.below d.name)
  | above : v.ofKind d.kind = true → d.free = true → TooHigh d v → Wrong d v (.above d.name)
  | notAmong : v.ofKind d.kind = true → d.free = true → Outside d v → Wrong d v (.notAmong d.name)
  | offStep : v.ofKind d.kind = true → d.free = true → OffStep d v → Wrong d v (.offStep d.name)

/-- A value fits a declared parameter. -/
def Fits (d : Decl) (v : Value) : Prop :=
  v.ofKind d.kind = true ∧ (d.free = false → v = d.own) ∧ (d.free = true → ¬ TooLow d v ∧ ¬ TooHigh d v ∧ ¬ Outside d v ∧ ¬ OffStep d v)

/-- What is wrong with a supply: a name the part does not declare, or a value that is wrong for the parameter of that
name. -/
def WrongIn (decls : List Decl) (supply : List (String × Value)) (f : Fault) : Prop :=
  ∃ n v, (n, v) ∈ supply ∧
    ((f = .unknown n ∧ ∀ d ∈ decls, d.name ≠ n) ∨ (∃ d ∈ decls, d.name = n ∧ Wrong d v f))

/-- Every supplied name is declared, and its value fits. -/
def Admitted (decls : List Decl) (supply : List (String × Value)) : Prop :=
  ∀ n v, (n, v) ∈ supply → ∃ d ∈ decls, d.name = n ∧ Fits d v

/-- No two declared parameters have one name. -/
def Distinct (decls : List Decl) : Prop := decls.Pairwise (fun a b => a.name ≠ b.name)

/-! ## The checker, as the program has it -/

def tooLow (d : Decl) : Value → Bool
  | .number n => match d.least with
    | some l => decide (n < l)
    | none => false
  | _ => false

def tooHigh (d : Decl) : Value → Bool
  | .number n => match d.most with
    | some m => decide (m < n)
    | none => false
  | _ => false

def outside (d : Decl) (v : Value) : Bool :=
  match d.among with
  | some vs => !decide (v ∈ vs)
  | none => false

def offStep (d : Decl) : Value → Bool
  | .number n => match d.step with
    | some s => decide ((n - d.least.getD 0) % s ≠ 0)
    | none => false
  | _ => false

/-- The faults of one value for one declared parameter. -/
def faultsOf (d : Decl) (v : Value) : List Fault :=
  if !v.ofKind d.kind then [.wrongKind d.name]
  else if !d.free then (if v = d.own then [] else [.notFree d.name])
  else (if tooLow d v then [.below d.name] else []) ++ (if tooHigh d v then [.above d.name] else [])
    ++ (if outside d v then [.notAmong d.name] else []) ++ (if offStep d v then [.offStep d.name] else [])

def declared (decls : List Decl) (n : String) : Option Decl := decls.find? (fun d => d.name == n)

/-- Every fault of a supply, in the order of the supply. The supply is accepted when there is none. -/
def check (decls : List Decl) (supply : List (String × Value)) : List Fault :=
  supply.flatMap fun (n, v) =>
    match declared decls n with
    | none => [.unknown n]
    | some d => faultsOf d v

/-! ## The checker reports exactly the faults there are -/

theorem tooLow_iff (d : Decl) (v : Value) : tooLow d v = true ↔ TooLow d v := by
  unfold tooLow TooLow
  cases v with
  | number n =>
    cases h : d.least with
    | none => simp
    | some l => simp
  | flag b => simp
  | text s => simp

theorem tooHigh_iff (d : Decl) (v : Value) : tooHigh d v = true ↔ TooHigh d v := by
  unfold tooHigh TooHigh
  cases v with
  | number n =>
    cases h : d.most with
    | none => simp
    | some m => simp
  | flag b => simp
  | text s => simp

theorem outside_iff (d : Decl) (v : Value) : outside d v = true ↔ Outside d v := by
  unfold outside Outside
  cases h : d.among with
  | none => simp
  | some vs => simp

theorem offStep_iff (d : Decl) (v : Value) : offStep d v = true ↔ OffStep d v := by
  unfold offStep OffStep
  cases v with
  | number n =>
    cases h : d.step with
    | none => simp
    | some s => simp
  | flag b => simp
  | text s => simp

theorem faultsOf_kind {d : Decl} {v : Value} (hk : v.ofKind d.kind = false) : faultsOf d v = [.wrongKind d.name] := by
  simp [faultsOf, hk]

theorem faultsOf_own {d : Decl} {v : Value} (hk : v.ofKind d.kind = true) (hf : d.free = false) (ho : v = d.own) :
    faultsOf d v = [] := by
  subst ho
  simp [faultsOf, hk, hf]

theorem faultsOf_other {d : Decl} {v : Value} (hk : v.ofKind d.kind = true) (hf : d.free = false) (ho : v ≠ d.own) :
    faultsOf d v = [.notFree d.name] := by
  simp [faultsOf, hk, hf, ho]

theorem faultsOf_free {d : Decl} {v : Value} (hk : v.ofKind d.kind = true) (hf : d.free = true) :
    faultsOf d v = (if tooLow d v then [.below d.name] else []) ++ (if tooHigh d v then [.above d.name] else [])
      ++ (if outside d v then [.notAmong d.name] else []) ++ (if offStep d v then [.offStep d.name] else []) := by
  simp [faultsOf, hk, hf]

/-- For one parameter: a fault is reported exactly when it is one. -/
theorem faultsOf_iff (d : Decl) (v : Value) (f : Fault) : f ∈ faultsOf d v ↔ Wrong d v f := by
  cases hk : v.ofKind d.kind with
  | false =>
    rw [faultsOf_kind hk, List.mem_singleton]
    constructor
    · intro h; subst h; exact .kind hk
    · intro h; cases h with
      | kind _ => rfl
      | fixed h1 _ _ => rw [hk] at h1; cases h1
      | below h1 _ _ => rw [hk] at h1; cases h1
      | above h1 _ _ => rw [hk] at h1; cases h1
      | notAmong h1 _ _ => rw [hk] at h1; cases h1
      | offStep h1 _ _ => rw [hk] at h1; cases h1
  | true =>
    cases hf : d.free with
    | false =>
      by_cases ho : v = d.own
      · rw [faultsOf_own hk hf ho]
        constructor
        · intro h; cases h
        · intro h; cases h with
          | kind h1 => rw [hk] at h1; cases h1
          | fixed _ _ h3 => exact absurd ho h3
          | below _ h2 _ => rw [hf] at h2; cases h2
          | above _ h2 _ => rw [hf] at h2; cases h2
          | notAmong _ h2 _ => rw [hf] at h2; cases h2
          | offStep _ h2 _ => rw [hf] at h2; cases h2
      · rw [faultsOf_other hk hf ho, List.mem_singleton]
        constructor
        · intro h; subst h; exact .fixed hk hf ho
        · intro h; cases h with
          | kind h1 => rw [hk] at h1; cases h1
          | fixed _ _ _ => rfl
          | below _ h2 _ => rw [hf] at h2; cases h2
          | above _ h2 _ => rw [hf] at h2; cases h2
          | notAmong _ h2 _ => rw [hf] at h2; cases h2
          | offStep _ h2 _ => rw [hf] at h2; cases h2
    | true =>
      rw [faultsOf_free hk hf, List.mem_append, List.mem_append, List.mem_append]
      constructor
      · intro h
        rcases h with ((h | h) | h) | h
        · cases hl : tooLow d v with
          | false => rw [hl] at h; cases h
          | true =>
            rw [hl] at h
            have : f = .below d.name := by simpa using h
            subst this
            exact .below hk hf ((tooLow_iff d v).mp hl)
        · cases hh : tooHigh d v with
          | false => rw [hh] at h; cases h
          | true =>
            rw [hh] at h
            have : f = .above d.name := by simpa using h
            subst this
            exact .above hk hf ((tooHigh_iff d v).mp hh)
        · cases ho : outside d v with
          | false => rw [ho] at h; cases h
          | true =>
            rw [ho] at h
            have : f = .notAmong d.name := by simpa using h
            subst this
            exact .notAmong hk hf ((outside_iff d v).mp ho)
        · cases ho : offStep d v with
          | false => rw [ho] at h; cases h
          | true =>
            rw [ho] at h
            have : f = .offStep d.name := by simpa using h
            subst this
            exact .offStep hk hf ((offStep_iff d v).mp ho)
      · intro h
        cases h with
        | kind h1 => rw [hk] at h1; cases h1
        | fixed _ h2 _ => rw [hf] at h2; cases h2
        | below _ _ h3 => left; left; left; simp [(tooLow_iff d v).mpr h3]
        | above _ _ h3 => left; left; right; simp [(tooHigh_iff d v).mpr h3]
        | notAmong _ _ h3 => left; right; simp [(outside_iff d v).mpr h3]
        | offStep _ _ h3 => right; simp [(offStep_iff d v).mpr h3]

/-- For one parameter: no fault is reported exactly when the value fits. -/
theorem faultsOf_nil_iff (d : Decl) (v : Value) : faultsOf d v = [] ↔ Fits d v := by
  constructor
  · intro h
    have none : ∀ f, ¬ Wrong d v f := fun f w => by
      have := (faultsOf_iff d v f).mpr w
      rw [h] at this; cases this
    have hk : v.ofKind d.kind = true := by
      cases hk : v.ofKind d.kind with
      | true => rfl
      | false => exact absurd (.kind hk) (none _)
    refine ⟨hk, ?_, ?_⟩
    · intro hf
      cases Decidable.em (v = d.own) with
      | inl h => exact h
      | inr h => exact absurd (.fixed hk hf h) (none _)
    · intro hf
      exact ⟨fun h => none _ (.below hk hf h), fun h => none _ (.above hk hf h), fun h => none _ (.notAmong hk hf h),
        fun h => none _ (.offStep hk hf h)⟩
  · intro ⟨hk, hfix, hfree⟩
    cases hl : faultsOf d v with
    | nil => rfl
    | cons f fs =>
      have w : Wrong d v f := (faultsOf_iff d v f).mp (by rw [hl]; exact List.mem_cons_self)
      cases w with
      | kind h1 => rw [hk] at h1; cases h1
      | fixed _ h2 h3 => exact absurd (hfix h2) h3
      | below _ h2 h3 => exact absurd h3 (hfree h2).1
      | above _ h2 h3 => exact absurd h3 (hfree h2).2.1
      | notAmong _ h2 h3 => exact absurd h3 (hfree h2).2.2.1
      | offStep _ h2 h3 => exact absurd h3 (hfree h2).2.2.2

theorem declared_none {decls : List Decl} {n : String} : declared decls n = none ↔ ∀ d ∈ decls, d.name ≠ n := by
  unfold declared
  simp [List.find?_eq_none]

theorem declared_some {decls : List Decl} {n : String} {d : Decl} (h : declared decls n = some d) :
    d ∈ decls ∧ d.name = n := by
  unfold declared at h
  have := List.find?_some h
  exact ⟨List.mem_of_find?_eq_some h, by simpa using this⟩

/-- Among declared parameters of distinct names, the one of a name is found. -/
theorem declared_of_mem {decls : List Decl} (hd : Distinct decls) {d : Decl} (hm : d ∈ decls) :
    declared decls d.name = some d := by
  induction decls with
  | nil => cases hm
  | cons a rest ih =>
    unfold declared
    rw [List.find?_cons]
    by_cases ha : a.name = d.name
    · have : a = d := by
        rcases List.mem_cons.mp hm with h | h
        · exact h.symm
        · exact absurd ha ((List.pairwise_cons.mp hd).1 d h)
      simp [this]
    · have hne : (a.name == d.name) = false := by simpa using ha
      rw [hne]
      rcases List.mem_cons.mp hm with h | h
      · exact absurd (by rw [h]) ha
      · exact ih (List.pairwise_cons.mp hd).2 h

/-- **The refusal names exactly what is wrong.** A fault is reported exactly when the supply has it: an unknown name, a
value of the wrong kind, one below or above its range, one that is no choice, or another value for what the part fixes. -/
theorem check_names_exactly {decls : List Decl} (hd : Distinct decls) (supply : List (String × Value)) (f : Fault) :
    f ∈ check decls supply ↔ WrongIn decls supply f := by
  unfold check WrongIn
  rw [List.mem_flatMap]
  constructor
  · rintro ⟨⟨n, v⟩, hm, hf⟩
    refine ⟨n, v, hm, ?_⟩
    cases hdn : declared decls n with
    | none =>
      simp only [hdn, List.mem_singleton] at hf
      exact .inl ⟨hf, declared_none.mp hdn⟩
    | some d =>
      simp only [hdn] at hf
      have ⟨hmem, hname⟩ := declared_some hdn
      exact .inr ⟨d, hmem, hname, (faultsOf_iff d v f).mp hf⟩
  · rintro ⟨n, v, hm, h⟩
    refine ⟨(n, v), hm, ?_⟩
    rcases h with ⟨hf, hnone⟩ | ⟨d, hmem, hname, hw⟩
    · simp [declared_none.mpr hnone, hf]
    · have := declared_of_mem hd hmem
      rw [hname] at this
      simp only [this]
      exact (faultsOf_iff d v f).mpr hw

/-- **Accepted means that everything fits.** The supply is accepted exactly when every name it has is declared and
every value fits its parameter. -/
theorem check_accepts_iff {decls : List Decl} (hd : Distinct decls) (supply : List (String × Value)) :
    check decls supply = [] ↔ Admitted decls supply := by
  unfold check Admitted
  rw [List.flatMap_eq_nil_iff]
  constructor
  · intro h n v hm
    have := h (n, v) hm
    cases hdn : declared decls n with
    | none => simp [hdn] at this
    | some d =>
      simp only [hdn] at this
      have ⟨hmem, hname⟩ := declared_some hdn
      exact ⟨d, hmem, hname, (faultsOf_nil_iff d v).mp this⟩
  · rintro h ⟨n, v⟩ hm
    obtain ⟨d, hmem, hname, hfit⟩ := h n v hm
    have := declared_of_mem hd hmem
    rw [hname] at this
    simp only [this]
    exact (faultsOf_nil_iff d v).mpr hfit

/-- The order in which a prim writes its values changes neither whether it is accepted nor which faults it has. -/
theorem check_reordered {decls : List Decl} (hd : Distinct decls) {s t : List (String × Value)} (h : s.Perm t) (f : Fault) :
    f ∈ check decls s ↔ f ∈ check decls t := by
  rw [check_names_exactly hd, check_names_exactly hd]
  unfold WrongIn
  constructor
  · rintro ⟨n, v, hm, rest⟩; exact ⟨n, v, h.mem_iff.mp hm, rest⟩
  · rintro ⟨n, v, hm, rest⟩; exact ⟨n, v, h.mem_iff.mpr hm, rest⟩

/-- A part whose own values fit their own parameters is accepted when a prim supplies nothing, and when it writes out
any of the part's own values again. -/
theorem own_values_accepted {decls : List Decl} (hd : Distinct decls) (hw : ∀ d ∈ decls, Fits d d.own)
    (some : List Decl) (hs : ∀ d ∈ some, d ∈ decls) : check decls (some.map fun d => (d.name, d.own)) = [] := by
  rw [check_accepts_iff hd]
  intro n v hm
  obtain ⟨d, hdm, heq⟩ := List.mem_map.mp hm
  cases heq
  exact ⟨d, hs d hdm, rfl, hw d (hs d hdm)⟩

#print axioms Warehouse.tooLow_iff
#print axioms Warehouse.tooHigh_iff
#print axioms Warehouse.outside_iff
#print axioms Warehouse.offStep_iff
#print axioms Warehouse.faultsOf_kind
#print axioms Warehouse.faultsOf_own
#print axioms Warehouse.faultsOf_other
#print axioms Warehouse.faultsOf_free
#print axioms Warehouse.faultsOf_iff
#print axioms Warehouse.faultsOf_nil_iff
#print axioms Warehouse.declared_none
#print axioms Warehouse.declared_some
#print axioms Warehouse.declared_of_mem
#print axioms Warehouse.check_names_exactly
#print axioms Warehouse.check_accepts_iff
#print axioms Warehouse.check_reordered
#print axioms Warehouse.own_values_accepted

end Warehouse
