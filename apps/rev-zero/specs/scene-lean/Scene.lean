/-!
# Scene: the recorded history of a Rev0 scene

The authored state of a scene is one growing set of events. An event is either a *change* (a list of register
writes) or a *mark* (it raises the undo length of some changes; one press of Undo or Redo is one mark). Going back to an
earlier version and taking an alternative in are changes. Everything a person or an agent sees is a pure function
of a set of events:

* `visible`  a change counts while its undo length is even;
* `winner`   for one register, the visible change with the greatest stamp (depth, then id);
* `value`    what that change wrote;
* `read`     the value, where a register nobody wrote reads as unset.

Ids are content addresses: `U : Id → Event` is the universe of every event that can exist, so one id never names
two events. That is the model's form of the assumption that the hash has no collisions among the events of a
project. A replica holds a finite set of ids (a list read up to membership).

The theorems of this file are the laws the blueprint cites as H1–H34 (history) and are stated for every universe
and every set, so they hold for any number of devices, agents, branches and any order of arrival.
-/
namespace Scene

abbrev Id := Nat
abbrev Key := Nat
abbrev Val := Nat

/-- Who made an event and which step (gesture, request, restore, adoption) it belongs to. Used for grouping only. -/
structure Origin where
  actor : Nat
  step : Nat
  deriving DecidableEq, Repr

inductive Body where
  /-- Register writes. Inside one change the first write to a key is the one that counts. -/
  | change (writes : List (Key × Val))
  /-- For each listed change, its undo length is at least the given length. Inside one mark the first entry for a
  change is the one that counts. One press of Undo or Redo is one mark, so it lands whole or not at all. -/
  | mark (lens : List (Id × Nat))
  deriving DecidableEq, Repr

structure Event where
  parents : List Id
  depth : Nat
  origin : Origin
  body : Body
  /-- The view the event landed in. A view is a name for a version; `viewVersion` says which. -/
  view : Nat := 0
  /-- The registers a change was worked out from. They stay with the event, so that taking an alternative in
  with care can ask for them later, on this device or another. A mark has none. -/
  reads : List Key := []
  deriving DecidableEq, Repr

section
variable (U : Id → Event)

/-! ## Reading one event -/

def writesOf (i : Id) : List (Key × Val) :=
  match (U i).body with
  | .change ws => ws
  | .mark _ => []

def lensOf (i : Id) : List (Id × Nat) :=
  match (U i).body with
  | .change _ => []
  | .mark ls => ls

def isChange (i : Id) : Bool :=
  match (U i).body with
  | .change _ => true
  | .mark _ => false

/-- The value change `i` gives register `k`, if it writes it. -/
def writeAt (i : Id) (k : Key) : Option Val := (writesOf U i).lookup k

/-- The changes mark `i` names. -/
def targets (i : Id) : List Id := (lensOf U i).map Prod.fst

/-- The length mark `i` records for change `c`; 0 when `i` is not a mark of `c`. -/
def markLen (c i : Id) : Nat := ((lensOf U i).lookup c).getD 0

/-- What an event depends on: the changes it marks and its parents. -/
def deps (i : Id) : List Id := targets U i ++ (U i).parents

theorem writeAt_mark {m : Id} {ls : List (Id × Nat)} (h : (U m).body = .mark ls) (k : Key) :
    writeAt U m k = none := by
  simp [writeAt, writesOf, h]

theorem isChange_mark {m : Id} {ls : List (Id × Nat)} (h : (U m).body = .mark ls) : isChange U m = false := by
  simp [isChange, h]

theorem lensOf_change {i : Id} (h : isChange U i = true) : lensOf U i = [] := by
  unfold isChange at h
  unfold lensOf
  split <;> simp_all

theorem markLen_change {i : Id} (h : isChange U i = true) (c : Id) : markLen U c i = 0 := by
  simp [markLen, lensOf_change U h]

theorem writeAt_some_change {i : Id} {k : Key} (h : (writeAt U i k).isSome = true) : isChange U i = true := by
  unfold writeAt writesOf at h
  unfold isChange
  split <;> simp_all

theorem mem_keys_of_lookup {ls : List (Id × Nat)} {c : Id} {l : Nat} (h : ls.lookup c = some l) :
    c ∈ ls.map Prod.fst := by
  induction ls with
  | nil => simp at h
  | cons p ls ih =>
    obtain ⟨t, n⟩ := p
    by_cases hct : c = t
    · simp [hct]
    · have hb : (c == t) = false := by simp [hct]
      simp only [List.lookup_cons, hb] at h
      simp [ih h]

/-- The list `t ↦ f t` over `ts`, read at `c`. -/
theorem lookup_graph (f : Id → Nat) (ts : List Id) (c : Id) :
    (ts.map (fun t => (t, f t))).lookup c = if c ∈ ts then some (f c) else none := by
  induction ts with
  | nil => simp
  | cons t ts ih =>
    by_cases hct : c = t
    · simp [hct]
    · have hb : (c == t) = false := by simp [hct]
      simp [List.lookup_cons, hb, ih, hct]

theorem markLen_pos_target {c i : Id} (h : markLen U c i ≠ 0) : c ∈ targets U i := by
  unfold markLen at h
  unfold targets
  cases hl : (lensOf U i).lookup c with
  | none => simp [hl] at h
  | some l => exact mem_keys_of_lookup hl

theorem markLen_not_target {c i : Id} (h : c ∉ targets U i) : markLen U c i = 0 := by
  apply Classical.byContradiction
  intro h0
  exact h (markLen_pos_target U h0)

theorem markLen_pos_deps {c i : Id} (h : markLen U c i ≠ 0) : c ∈ deps U i :=
  List.mem_append.mpr (Or.inl (markLen_pos_target U h))

/-- A mark that lists `t ↦ f t` for each `t` in `ts`. -/
theorem markLen_graph {m : Id} {ts : List Id} {f : Id → Nat}
    (hm : (U m).body = .mark (ts.map (fun t => (t, f t)))) (c : Id) :
    markLen U c m = if c ∈ ts then f c else 0 := by
  simp only [markLen, lensOf, hm, lookup_graph]
  split <;> simp

theorem targets_graph {m : Id} {ts : List Id} {f : Id → Nat}
    (hm : (U m).body = .mark (ts.map (fun t => (t, f t)))) : targets U m = ts := by
  simp [targets, lensOf, hm, List.map_map, Function.comp_def]

/-! ## Undo length -/

/-- The undo length of change `c` in `S`: the greatest length any mark in `S` records for it. -/
def undoLen : List Id → Id → Nat
  | [], _ => 0
  | i :: S, c => max (markLen U c i) (undoLen S c)

theorem undoLen_le {S : List Id} {c : Id} {n : Nat} :
    undoLen U S c ≤ n ↔ ∀ i ∈ S, markLen U c i ≤ n := by
  induction S with
  | nil => simp [undoLen]
  | cons i S ih => simp [undoLen, Nat.max_le, ih]

theorem undoLen_ge {S : List Id} {c i : Id} (h : i ∈ S) : markLen U c i ≤ undoLen U S c :=
  (undoLen_le U).mp (Nat.le_refl _) i h

theorem undoLen_append (A B : List Id) (c : Id) :
    undoLen U (A ++ B) c = max (undoLen U A c) (undoLen U B c) := by
  induction A with
  | nil => simp [undoLen]
  | cons i A ih => simp [undoLen, ih, Nat.max_assoc]

/-- The undo length depends only on which marks of `c` are present. -/
theorem undoLen_mono {S S' : List Id} {c : Id} (h : ∀ i ∈ S, markLen U c i ≠ 0 → i ∈ S') :
    undoLen U S c ≤ undoLen U S' c := by
  rw [undoLen_le]
  intro i hi
  by_cases h0 : markLen U c i = 0
  · omega
  · exact undoLen_ge U (h i hi h0)

theorem undoLen_congr {S S' : List Id} {c : Id} (h : ∀ i ∈ S, markLen U c i ≠ 0 → i ∈ S')
    (h' : ∀ i ∈ S', markLen U c i ≠ 0 → i ∈ S) : undoLen U S c = undoLen U S' c :=
  Nat.le_antisymm (undoLen_mono U h) (undoLen_mono U h')

theorem undoLen_cons_change {i : Id} (h : isChange U i = true) (S : List Id) (c : Id) :
    undoLen U (i :: S) c = undoLen U S c := by
  simp [undoLen, markLen_change U h]

theorem undoLen_cons_zero {m : Id} (S : List Id) {c : Id} (h : markLen U c m = 0) :
    undoLen U (m :: S) c = undoLen U S c := by
  simp [undoLen, h]

/-! ## Visibility -/

/-- A change counts in `S` while its undo length is even. -/
def visible (S : List Id) (c : Id) : Bool :=
  decide (c ∈ S) && isChange U c && (undoLen U S c % 2 == 0)

theorem visible_iff {S : List Id} {c : Id} :
    visible U S c = true ↔ c ∈ S ∧ isChange U c = true ∧ undoLen U S c % 2 = 0 := by
  simp [visible, and_assoc]

theorem visible_congr_parity {S S' : List Id} {c : Id} (hm : c ∈ S ↔ c ∈ S')
    (hl : undoLen U S c % 2 = undoLen U S' c % 2) : visible U S c = visible U S' c := by
  simp [visible, hm, hl]

theorem visible_congr {S S' : List Id} {c : Id} (hm : c ∈ S ↔ c ∈ S')
    (hl : undoLen U S c = undoLen U S' c) : visible U S c = visible U S' c :=
  visible_congr_parity U hm (by rw [hl])

/-! ## The stamp order: depth first, then id -/

def before (a b : Nat) : Prop :=
  (U a).depth < (U b).depth ∨ ((U a).depth = (U b).depth ∧ a < b)

instance (a b : Nat) : Decidable (before U a b) := by unfold before; exact inferInstance

theorem before_irrefl (a : Nat) : ¬ before U a a := by unfold before; omega

theorem before_trans {a b c : Nat} : before U a b → before U b c → before U a c := by
  unfold before; omega

theorem before_asymm {a b : Nat} : before U a b → ¬ before U b a := by unfold before; omega

theorem before_total {a b : Nat} (h : a ≠ b) : before U a b ∨ before U b a := by unfold before; omega

theorem before_of_depth {a b : Nat} (h : (U a).depth < (U b).depth) : before U a b := Or.inl h

/-! ## The greatest element of a list -/

def better (a b : Id) : Id := if before U a b then b else a

def top : List Id → Option Id
  | [] => none
  | a :: l =>
    match top l with
    | none => some a
    | some b => some (better U a b)

/-- `m` is in `l` and every other element is before it. -/
def IsTop (l : List Id) (m : Id) : Prop := m ∈ l ∧ ∀ x ∈ l, x = m ∨ before U x m

theorem top_none {l : List Id} (h : top U l = none) : l = [] := by
  cases l with
  | nil => rfl
  | cons a l =>
    simp only [top] at h
    split at h <;> simp at h

theorem top_isTop {l : List Id} {m : Id} (h : top U l = some m) : IsTop U l m := by
  induction l generalizing m with
  | nil => simp [top] at h
  | cons a l ih =>
    simp only [top] at h
    split at h
    · rename_i hnone
      have hl := top_none U hnone
      subst hl
      simp at h
      subst h
      exact ⟨by simp, by simp⟩
    · rename_i b hb
      have ihb := ih hb
      simp only [Option.some.injEq] at h
      subst h
      unfold better
      by_cases hab : before U a b
      · simp only [hab, ↓reduceIte]
        refine ⟨List.mem_cons_of_mem _ ihb.1, ?_⟩
        intro x hx
        rcases List.mem_cons.mp hx with hxa | hxl
        · subst hxa; exact Or.inr hab
        · exact ihb.2 x hxl
      · simp only [hab, ↓reduceIte]
        refine ⟨by simp, ?_⟩
        intro x hx
        rcases List.mem_cons.mp hx with hxa | hxl
        · exact Or.inl hxa
        · by_cases hba : a = b
          · subst hba
            exact ihb.2 x hxl
          · have hlt : before U b a := by
              rcases before_total U hba with h1 | h1
              · exact absurd h1 hab
              · exact h1
            rcases ihb.2 x hxl with hxb | hxb
            · subst hxb; exact Or.inr hlt
            · exact Or.inr (before_trans U hxb hlt)

theorem top_some_of_mem {l : List Id} {x : Id} (h : x ∈ l) : ∃ m, top U l = some m := by
  cases hl : top U l with
  | none => have := top_none U hl; subst this; simp at h
  | some m => exact ⟨m, rfl⟩

theorem isTop_unique {l : List Id} {m m' : Id} (h : IsTop U l m) (h' : IsTop U l m') : m = m' := by
  rcases h'.2 m h.1 with h1 | h1
  · exact h1
  · rcases h.2 m' h'.1 with h2 | h2
    · exact h2.symm
    · exact absurd h2 (before_asymm U h1)

theorem top_eq_of_isTop {l : List Id} {m : Id} (h : IsTop U l m) : top U l = some m := by
  obtain ⟨m', hm'⟩ := top_some_of_mem U h.1
  rw [hm', isTop_unique U (top_isTop U hm') h]

/-- The greatest element depends only on which elements are present. -/
theorem top_ext {l l' : List Id} (h : ∀ x, x ∈ l ↔ x ∈ l') : top U l = top U l' := by
  cases hl : top U l with
  | none =>
    have := top_none U hl
    subst this
    cases hl' : top U l' with
    | none => rfl
    | some m => exact absurd ((h m).mpr (top_isTop U hl').1) (by simp)
  | some m =>
    have ht := top_isTop U hl
    have ht' : IsTop U l' m := ⟨(h m).mp ht.1, fun x hx => ht.2 x ((h x).mpr hx)⟩
    exact (top_eq_of_isTop U ht').symm

/-! ## The state: last visible writer wins -/

/-- The visible changes of `S` that write register `k`. -/
def cands (S : List Id) (k : Key) : List Id :=
  S.filter (fun c => visible U S c && (writeAt U c k).isSome)

theorem mem_cands {S : List Id} {k : Key} {c : Id} :
    c ∈ cands U S k ↔ visible U S c = true ∧ (writeAt U c k).isSome = true := by
  simp only [cands, List.mem_filter, Bool.and_eq_true]
  constructor
  · intro h; exact h.2
  · intro h; exact ⟨((visible_iff U).mp h.1).1, h⟩

def winner (S : List Id) (k : Key) : Option Id := top U (cands U S k)

/-- The value of register `k` in the set `S`. -/
def value (S : List Id) (k : Key) : Option Val := (winner U S k).bind (fun c => writeAt U c k)

/-- If every change that writes `k` is equally visible in two sets, the register agrees. -/
theorem winner_congr {S S' : List Id} {k : Key}
    (h : ∀ c, (writeAt U c k).isSome = true → visible U S c = visible U S' c) :
    winner U S k = winner U S' k := by
  unfold winner
  apply top_ext
  intro c
  rw [mem_cands, mem_cands]
  constructor
  · intro hc; exact ⟨(h c hc.2) ▸ hc.1, hc.2⟩
  · intro hc; exact ⟨(h c hc.2).symm ▸ hc.1, hc.2⟩

theorem value_congr {S S' : List Id} {k : Key}
    (h : ∀ c, (writeAt U c k).isSome = true → visible U S c = visible U S' c) :
    value U S k = value U S' k := by
  unfold value
  rw [winner_congr U h]

theorem visible_ext {S S' : List Id} (h : ∀ i, i ∈ S ↔ i ∈ S') (c : Id) :
    visible U S c = visible U S' c :=
  visible_congr U (h c)
    (undoLen_congr U (fun i hi _ => (h i).mp hi) (fun i hi _ => (h i).mpr hi))

/-- **H1 Convergence.** The state is a function of the *set* of events: order and repeats do not matter. -/
theorem value_ext {S S' : List Id} (h : ∀ i, i ∈ S ↔ i ∈ S') (k : Key) : value U S k = value U S' k :=
  value_congr U (fun c _ => visible_ext U h c)

/-- **H2 Merging is a join**: commutative, associative and idempotent. -/
theorem merge_comm (A B : List Id) (k : Key) : value U (A ++ B) k = value U (B ++ A) k :=
  value_ext U (by intro i; simp [or_comm]) k

theorem merge_assoc (A B C : List Id) (k : Key) : value U ((A ++ B) ++ C) k = value U (A ++ (B ++ C)) k :=
  value_ext U (by intro i; simp) k

theorem merge_idem (A : List Id) (k : Key) : value U (A ++ A) k = value U A k :=
  value_ext U (by intro i; simp) k

/-- Receiving events a replica already has changes nothing. -/
theorem merge_absorb {A B : List Id} (h : ∀ i ∈ B, i ∈ A) (k : Key) : value U (B ++ A) k = value U A k :=
  value_ext U (by intro i; simp only [List.mem_append]; exact ⟨fun hi => hi.elim (h i) id, Or.inr⟩) k

theorem winner_spec {S : List Id} {k : Key} {w : Id} (h : winner U S k = some w) :
    visible U S w = true ∧ (writeAt U w k).isSome = true ∧
      ∀ c, visible U S c = true → (writeAt U c k).isSome = true → c = w ∨ before U c w := by
  have ht := top_isTop U h
  have hw := (mem_cands U).mp ht.1
  exact ⟨hw.1, hw.2, fun c hv hk => ht.2 c ((mem_cands U).mpr ⟨hv, hk⟩)⟩

theorem winner_of_spec {S : List Id} {k : Key} {w : Id} (hv : visible U S w = true)
    (hk : (writeAt U w k).isSome = true)
    (hmax : ∀ c, visible U S c = true → (writeAt U c k).isSome = true → c = w ∨ before U c w) :
    winner U S k = some w :=
  top_eq_of_isTop U ⟨(mem_cands U).mpr ⟨hv, hk⟩, fun c hc =>
    hmax c ((mem_cands U).mp hc).1 ((mem_cands U).mp hc).2⟩

theorem value_of_winner {S : List Id} {k : Key} {w : Id} (h : winner U S k = some w) :
    value U S k = writeAt U w k := by
  simp [value, h]

/-! ## Valid sets and causality -/

/-- Every dependency of a member is a member. -/
def Closed (S : List Id) : Prop := ∀ i ∈ S, ∀ p ∈ deps U i, p ∈ S

/-- Every member is deeper than what it depends on. -/
def Deeper (S : List Id) : Prop := ∀ i ∈ S, ∀ p ∈ deps U i, (U p).depth < (U i).depth

/-- Marks point at changes. -/
def MarksChanges (S : List Id) : Prop := ∀ i ∈ S, ∀ t ∈ targets U i, isChange U t = true

/-- What a replica checks before it admits events; every set a replica holds is valid. -/
structure Valid (S : List Id) : Prop where
  closed : Closed U S
  deeper : Deeper U S
  marks : MarksChanges U S

theorem valid_nil : Valid U [] := ⟨by simp [Closed], by simp [Deeper], by simp [MarksChanges]⟩

/-- **H3 Merging keeps validity**: the union of two valid sets is valid. -/
theorem valid_append {A B : List Id} (hA : Valid U A) (hB : Valid U B) : Valid U (A ++ B) := by
  refine ⟨?_, ?_, ?_⟩
  · intro i hi p hp
    rcases List.mem_append.mp hi with h | h
    · exact List.mem_append.mpr (Or.inl (hA.closed i h p hp))
    · exact List.mem_append.mpr (Or.inr (hB.closed i h p hp))
  · intro i hi p hp
    rcases List.mem_append.mp hi with h | h
    · exact hA.deeper i h p hp
    · exact hB.deeper i h p hp
  · intro i hi t ht
    rcases List.mem_append.mp hi with h | h
    · exact hA.marks i h t ht
    · exact hB.marks i h t ht

/-- Admitting one event whose dependencies are present and shallower keeps validity. -/
theorem valid_cons {S : List Id} {i : Id} (hS : Valid U S)
    (hd : ∀ p ∈ deps U i, p ∈ S ∧ (U p).depth < (U i).depth)
    (hm : ∀ t ∈ targets U i, isChange U t = true) : Valid U (i :: S) := by
  refine ⟨?_, ?_, ?_⟩
  · intro j hj p hp
    rcases List.mem_cons.mp hj with h | h
    · subst h; exact List.mem_cons_of_mem _ (hd p hp).1
    · exact List.mem_cons_of_mem _ (hS.closed j h p hp)
  · intro j hj p hp
    rcases List.mem_cons.mp hj with h | h
    · subst h; exact (hd p hp).2
    · exact hS.deeper j h p hp
  · intro j hj t ht
    rcases List.mem_cons.mp hj with h | h
    · subst h; exact hm t ht
    · exact hS.marks j h t ht

/-- `Anc a b`: `a` is in the causal past of `b`. -/
inductive Anc : Id → Id → Prop
  | base {a b : Id} : a ∈ deps U b → Anc a b
  | step {a p b : Id} : Anc a p → p ∈ deps U b → Anc a b

theorem anc_trans {a b c : Id} (h1 : Anc U a b) (h2 : Anc U b c) : Anc U a c := by
  induction h2 with
  | base hb => exact Anc.step h1 hb
  | step _ hp ih => exact Anc.step ih hp

theorem anc_in {S : List Id} (hV : Valid U S) {a b : Id} (h : Anc U a b) (hb : b ∈ S) :
    a ∈ S ∧ (U a).depth < (U b).depth := by
  induction h with
  | base hd => exact ⟨hV.closed _ hb _ hd, hV.deeper _ hb _ hd⟩
  | step _ hp ih =>
    have h1 := ih (hV.closed _ hb _ hp)
    exact ⟨h1.1, Nat.lt_trans h1.2 (hV.deeper _ hb _ hp)⟩

/-- **H4 A later edit wins.** The winner of a register is never in the causal past of another visible write. -/
theorem later_wins {S : List Id} (hV : Valid U S) {k : Key} {w c : Id} (hw : winner U S k = some w)
    (hc : c ∈ cands U S k) : ¬ Anc U w c := by
  intro ha
  have hcS := ((visible_iff U).mp ((mem_cands U).mp hc).1).1
  have hd := (anc_in U hV ha hcS).2
  have ht := top_isTop U hw
  rcases ht.2 c hc with h | h
  · subst h; omega
  · exact before_asymm U (before_of_depth U hd) h

/-- A computable causal-past test: search the dependencies to a bounded depth. -/
def ancB : Nat → Id → Id → Bool
  | 0, _, _ => false
  | n + 1, a, b => (deps U b).any (fun p => p == a || ancB n a p)

theorem ancB_sound {n : Nat} {a b : Id} (h : ancB U n a b = true) : Anc U a b := by
  induction n generalizing b with
  | zero => simp [ancB] at h
  | succ n ih =>
    simp only [ancB, List.any_eq_true, Bool.or_eq_true, beq_iff_eq] at h
    obtain ⟨p, hp, hpa | hpa⟩ := h
    · subst hpa; exact Anc.base hp
    · exact Anc.step (ih hpa) hp

theorem ancB_complete {S : List Id} (hV : Valid U S) {a b : Id} (h : Anc U a b) (hb : b ∈ S) :
    ∀ n, (U b).depth ≤ n → ancB U n a b = true := by
  induction h with
  | base hd =>
    intro n hn
    have := hV.deeper _ hb _ hd
    cases n with
    | zero => omega
    | succ n =>
      simp only [ancB, List.any_eq_true, Bool.or_eq_true, beq_iff_eq]
      exact ⟨_, hd, Or.inl rfl⟩
  | step _ hp ih =>
    intro n hn
    have hlt := hV.deeper _ hb _ hp
    cases n with
    | zero => omega
    | succ n =>
      simp only [ancB, List.any_eq_true, Bool.or_eq_true, beq_iff_eq]
      exact ⟨_, hp, Or.inr (ih (hV.closed _ hb _ hp) n (by omega))⟩

/-- **H5** The computable test decides the causal past inside a valid set. -/
theorem ancB_iff {S : List Id} (hV : Valid U S) {a b : Id} (hb : b ∈ S) :
    ancB U (U b).depth a b = true ↔ Anc U a b :=
  ⟨ancB_sound U, fun h => ancB_complete U hV h hb _ (Nat.le_refl _)⟩

/-! ## Changes land where they write and nowhere else -/

/-- **H6 Frame of a change.** A new change leaves every register it does not write as it was. -/
theorem frame_change {S : List Id} {i : Id} (hi : isChange U i = true) {k : Key}
    (hk : writeAt U i k = none) : value U (i :: S) k = value U S k := by
  apply value_congr
  intro c hc
  have hne : c ≠ i := by intro h; subst h; simp [hk] at hc
  exact visible_congr U (by simp [hne]) (undoLen_cons_change U hi S c)

/-- **H7 Frame of a mark.** Undoing or redoing changes leaves every register that none of them writes. -/
theorem frame_mark {S : List Id} {m : Id} {ls : List (Id × Nat)} (hm : (U m).body = .mark ls) {k : Key}
    (hk : ∀ t ∈ targets U m, writeAt U t k = none) : value U (m :: S) k = value U S k := by
  apply value_congr
  intro c hc
  have hnm : c ≠ m := by intro h; subst h; simp [writeAt_mark U hm] at hc
  have h0 : markLen U c m = 0 := by
    apply markLen_not_target
    intro ht
    simp [hk c ht] at hc
  exact visible_congr U (by simp [hnm]) (undoLen_cons_zero U S h0)

/-- In a closed set that does not hold `c`, nothing marks `c`. -/
theorem undoLen_fresh {S : List Id} (hC : Closed U S) {c : Id} (hc : c ∉ S) : undoLen U S c = 0 := by
  have : undoLen U S c ≤ 0 := by
    rw [undoLen_le]
    intro i hi
    by_cases h0 : markLen U c i = 0
    · omega
    · exact absurd (hC i hi c (markLen_pos_deps U h0)) hc
  omega

/-- **H8 Read your writes.** A change made on top of everything a replica holds wins every register it writes. -/
theorem read_your_writes {S : List Id} (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hch : isChange U c = true) (hd : ∀ i ∈ S, (U i).depth < (U c).depth) {k : Key} {v : Val}
    (hw : writeAt U c k = some v) : value U (c :: S) k = some v := by
  have hvis : visible U (c :: S) c = true := by
    rw [visible_iff]
    refine ⟨by simp, hch, ?_⟩
    rw [undoLen_cons_change U hch, undoLen_fresh U hC hc]
  have hwin : winner U (c :: S) k = some c := by
    apply winner_of_spec U hvis (by simp [hw])
    intro x hx _
    have hxm := ((visible_iff U).mp hx).1
    rcases List.mem_cons.mp hxm with h | h
    · exact Or.inl h
    · exact Or.inr (before_of_depth U (hd x h))
  rw [value_of_winner U hwin, hw]

/-! ## Undo and redo are marks -/

/-- `ms` are marks on top of `S` that raise the undo length of exactly the changes in `F` by one. -/
structure Flips (S ms : List Id) (F : Id → Prop) : Prop where
  marks : ∀ m ∈ ms, isChange U m = false
  flip : ∀ x, F x → undoLen U ms x = undoLen U S x + 1
  keep : ∀ x, ¬ F x → undoLen U ms x ≤ undoLen U S x

theorem flips_congr {S ms : List Id} {F G : Id → Prop} (h : Flips U S ms F) (hFG : ∀ x, F x ↔ G x) :
    Flips U S ms G :=
  ⟨h.marks, fun x hx => h.flip x ((hFG x).mpr hx), fun x hx => h.keep x (fun hf => hx ((hFG x).mp hf))⟩

/-- **H9 What marks do.** Exactly the changes in `F` switch between counted and not counted. -/
theorem flips_visible {S ms : List Id} {F : Id → Prop} (h : Flips U S ms F) (x : Id) :
    visible U (ms ++ S) x = true ↔
      (x ∈ S ∧ isChange U x = true ∧ ((undoLen U S x % 2 = 0) ↔ ¬ F x)) := by
  rw [visible_iff, undoLen_append]
  constructor
  · rintro ⟨hm, hch, hl⟩
    have hxS : x ∈ S := by
      rcases List.mem_append.mp hm with h1 | h1
      · have := h.marks x h1; simp [hch] at this
      · exact h1
    refine ⟨hxS, hch, ?_⟩
    by_cases hF : F x
    · have := h.flip x hF
      rw [this] at hl
      constructor
      · intro he; omega
      · intro hn; exact absurd hF hn
    · have := h.keep x hF
      rw [Nat.max_eq_right this] at hl
      exact ⟨fun _ => hF, fun _ => hl⟩
  · rintro ⟨hxS, hch, hl⟩
    refine ⟨List.mem_append.mpr (Or.inr hxS), hch, ?_⟩
    by_cases hF : F x
    · have := h.flip x hF
      rw [this]
      have hodd : ¬ (undoLen U S x % 2 = 0) := fun he => (hl.mp he) hF
      omega
    · have := h.keep x hF
      rw [Nat.max_eq_right this]
      exact hl.mpr hF

/-- `m` is the mark one press makes on top of `S` for the changes `ts`: each gets one more than its undo length
in `S`. -/
def MarkFor (S : List Id) (m : Id) (ts : List Id) : Prop :=
  (U m).body = .mark (ts.map (fun t => (t, undoLen U S t + 1)))

theorem markFor_isMark {S ts : List Id} {m : Id} (h : MarkFor U S m ts) : isChange U m = false :=
  isChange_mark U h

theorem markFor_len {S ts : List Id} {m : Id} (h : MarkFor U S m ts) (c : Id) :
    markLen U c m = if c ∈ ts then undoLen U S c + 1 else 0 :=
  markLen_graph U h c

theorem markFor_targets {S ts : List Id} {m : Id} (h : MarkFor U S m ts) : targets U m = ts :=
  targets_graph U h

/-- One press flips exactly the changes it names, however many. -/
theorem flips_mark {S ts : List Id} {m : Id} (h : MarkFor U S m ts) : Flips U S [m] (fun x => x ∈ ts) := by
  refine ⟨?_, ?_, ?_⟩
  · intro x hx
    simp only [List.mem_singleton] at hx
    subst hx
    exact markFor_isMark U h
  · intro x hx
    simp [undoLen, markFor_len U h, hx]
  · intro x hx
    simp [undoLen, markFor_len U h, hx]

theorem flips_single {S : List Id} {m c : Id} (hm : MarkFor U S m [c]) : Flips U S [m] (fun x => x = c) :=
  flips_congr U (flips_mark U hm) (by intro x; simp)

/-- **H10 Undo hides, redo shows.** -/
theorem undo_hides {S : List Id} {m c : Id} (hm : MarkFor U S m [c])
    (hv : visible U S c = true) : visible U (m :: S) c = false := by
  have h := flips_visible U (flips_single U hm) c
  have hv' := (visible_iff U).mp hv
  cases hvis : visible U (m :: S) c with
  | false => rfl
  | true =>
    have := (h.mp hvis).2.2
    exact absurd rfl (this.mp hv'.2.2)

theorem redo_shows {S : List Id} {m c : Id} (hm : MarkFor U S m [c])
    (hc : c ∈ S) (hch : isChange U c = true) (hodd : undoLen U S c % 2 = 1) :
    visible U (m :: S) c = true := by
  apply (flips_visible U (flips_single U hm) c).mpr
  refine ⟨hc, hch, ?_⟩
  constructor
  · intro h; omega
  · intro h; exact absurd rfl h

/-- **H11 Undo is the scoped inverse of the changes it hides**: afterwards the candidates for every register are
the earlier candidates without those changes, so each register one of them had won falls back to the next visible
writer. -/
theorem group_undo_cands {S ms : List Id} {F : Id → Prop} (h : Flips U S ms F)
    (hF : ∀ x, F x → visible U S x = true) (k : Key) (x : Id) :
    x ∈ cands U (ms ++ S) k ↔ x ∈ cands U S k ∧ ¬ F x := by
  rw [mem_cands, mem_cands, flips_visible U h x, visible_iff]
  constructor
  · rintro ⟨⟨hxS, hch, hl⟩, hk⟩
    by_cases hFx : F x
    · have hv := (visible_iff U).mp (hF x hFx)
      exact absurd hFx (hl.mp hv.2.2)
    · exact ⟨⟨⟨hxS, hch, hl.mpr hFx⟩, hk⟩, hFx⟩
  · rintro ⟨⟨⟨hxS, hch, hl⟩, hk⟩, hFx⟩
    exact ⟨⟨hxS, hch, fun _ => hFx, fun _ => hl⟩, hk⟩

/-- **H12 Undo keeps later edits.** Undoing any group of changes never disturbs a register whose present value
came from a change outside the group: a person's later parameter edit survives undoing an agent's request. -/
theorem group_undo_keeps {S ms : List Id} {F : Id → Prop} (h : Flips U S ms F)
    (hF : ∀ x, F x → visible U S x = true) {k : Key} {w : Id} (hw : winner U S k = some w)
    (hnF : ¬ F w) : value U (ms ++ S) k = value U S k := by
  have ht := top_isTop U hw
  have hwin : winner U (ms ++ S) k = some w := by
    apply top_eq_of_isTop
    refine ⟨(group_undo_cands U h hF k w).mpr ⟨ht.1, hnF⟩, ?_⟩
    intro x hx
    exact ht.2 x ((group_undo_cands U h hF k x).mp hx).1
  rw [value_of_winner U hwin, value_of_winner U hw]

theorem undo_keeps_later {S : List Id} {m c : Id} (hm : MarkFor U S m [c])
    (hv : visible U S c = true) {k : Key} {w : Id} (hw : winner U S k = some w) (hne : w ≠ c) :
    value U (m :: S) k = value U S k :=
  group_undo_keeps U (flips_single U hm) (fun x hx => by subst hx; exact hv) hw hne

/-- **H13 Flipping the same changes twice changes nothing.** Undoing a step and redoing it returns every register
to its value, whatever the step was (one change, a whole request, a restore). -/
theorem flips_twice {S ms1 ms2 : List Id} {F : Id → Prop} (h1 : Flips U S ms1 F)
    (h2 : Flips U (ms1 ++ S) ms2 F) (k : Key) : value U (ms2 ++ (ms1 ++ S)) k = value U S k := by
  apply value_congr
  intro x _
  cases hvS : visible U S x with
  | true =>
    have hS := (visible_iff U).mp hvS
    apply (flips_visible U h2 x).mpr
    refine ⟨List.mem_append.mpr (Or.inr hS.1), hS.2.1, ?_⟩
    rw [undoLen_append]
    by_cases hF : F x
    · rw [h1.flip x hF, Nat.max_eq_left (by omega)]
      constructor
      · intro he; omega
      · intro hn; exact absurd hF hn
    · rw [Nat.max_eq_right (h1.keep x hF)]
      exact ⟨fun _ => hF, fun _ => hS.2.2⟩
  | false =>
    cases hv2 : visible U (ms2 ++ (ms1 ++ S)) x with
    | false => rfl
    | true =>
      obtain ⟨hm, hch, hl⟩ := (flips_visible U h2 x).mp hv2
      have hxS : x ∈ S := by
        rcases List.mem_append.mp hm with e | e
        · have := h1.marks x e; simp [hch] at this
        · exact e
      rw [undoLen_append] at hl
      have hodd : ¬ (undoLen U S x % 2 = 0) := by
        intro he
        have : visible U S x = true := (visible_iff U).mpr ⟨hxS, hch, he⟩
        rw [this] at hvS
        exact absurd hvS (by simp)
      by_cases hF : F x
      · rw [h1.flip x hF, Nat.max_eq_left (by omega)] at hl
        have : ¬ ((undoLen U S x + 1) % 2 = 0) := fun he => (hl.mp he) hF
        omega
      · rw [Nat.max_eq_right (h1.keep x hF)] at hl
        exact absurd (hl.mpr hF) hodd

/-- Undo then redo of one press, as marks: `m2` is the press made on top of `m1`. -/
theorem undo_redo_neutral {S ts : List Id} {m1 m2 : Id} (h1 : MarkFor U S m1 ts)
    (h2 : MarkFor U (m1 :: S) m2 ts) (k : Key) : value U (m2 :: m1 :: S) k = value U S k :=
  flips_twice U (flips_mark U h1) (flips_mark U h2) k

/-- **H14 Two devices that press the same button at once press it once.** Two marks with the same lengths count
as one, so two concurrent undos of one step are one undo. -/
theorem undo_idempotent {S : List Id} {m1 m2 : Id} {ls : List (Id × Nat)}
    (h1 : (U m1).body = .mark ls) (h2 : (U m2).body = .mark ls) (k : Key) :
    value U (m2 :: m1 :: S) k = value U (m1 :: S) k := by
  apply value_congr
  intro x hx
  have hch := writeAt_some_change U hx
  have hn2 : x ≠ m2 := by intro h; subst h; simp [isChange_mark U h2] at hch
  apply visible_congr U (by simp [hn2])
  have e : markLen U x m2 = markLen U x m1 := by simp [markLen, lensOf, h1, h2]
  simp only [undoLen, e]
  rw [← Nat.max_assoc, Nat.max_self]

/-- Undoing the newest change of a sequential history returns exactly the earlier state. -/
theorem undo_last_exact {S : List Id} (hC : Closed U S) {m c : Id} (hc : c ∉ S)
    (hch : isChange U c = true) (hm : MarkFor U (c :: S) m [c]) (k : Key) :
    value U (m :: c :: S) k = value U S k := by
  apply value_congr
  intro x hx
  have hxch := writeAt_some_change U hx
  have hnm : x ≠ m := by intro h; subst h; simp [markFor_isMark U hm] at hxch
  by_cases hxc : x = c
  · subst hxc
    have h1 : visible U (m :: x :: S) x = false :=
      undo_hides U hm (by
        rw [visible_iff]
        exact ⟨by simp, hch, by rw [undoLen_cons_change U hch, undoLen_fresh U hC hc]⟩)
    have h2 : visible U S x = false := by simp [visible, hc]
    rw [h1, h2]
  · apply visible_congr U (by simp [hnm, hxc])
    rw [undoLen_cons_zero U _ (by rw [markFor_len U hm]; simp [hxc]), undoLen_cons_change U hch]

/-! ## Going back and taking in are changes -/

/-- What a register reads as. A register that nobody has written, or whose writers are all undone, reads as
unset, which is the value 0; so does a register that was set to 0. -/
def read (S : List Id) (k : Key) : Val := (value U S k).getD 0

/-- The list `j ↦ f j` over the members of `ks` that pass `p`, read at `k`. -/
theorem lookup_filter_graph (p : Key → Bool) (f : Key → Val) (ks : List Key) (k : Key) :
    ((ks.filter p).map (fun j => (j, f j))).lookup k = if k ∈ ks ∧ p k = true then some (f k) else none := by
  rw [lookup_graph]
  simp [List.mem_filter]

/-- A change made on top of everything in `S` makes each register it writes read as the value written and leaves
every other register reading as before. -/
theorem read_after_change {S : List Id} (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hch : isChange U c = true) (hd : ∀ i ∈ S, (U i).depth < (U c).depth) (k : Key) :
    read U (c :: S) k = (writeAt U c k).getD (read U S k) := by
  cases hw : writeAt U c k with
  | some v => simp [read, read_your_writes U hC hc hch hd hw]
  | none => simp [read, frame_change U hch hw]

/-- The writes of going back to version `V`, over the registers `ks`: each register that reads differently now
gets what it reads as in `V`. -/
def restoreWrites (S V : List Id) (ks : List Key) : List (Key × Val) :=
  (ks.filter (fun k => read U S k != read U V k)).map (fun k => (k, read U V k))

/-- **H15 Going back is exact.** One change on top of `S` with the writes of `restoreWrites` makes every listed
register read as it does in `V`, and a register that already read the same still does. `V` can be any version:
an earlier one of this view, or one of another view or device. History grows and nothing is rewritten. One Undo
takes the step back (`undo_last_exact`). -/
theorem restore_exact {S V : List Id} {ks : List Key} (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hd : ∀ i ∈ S, (U i).depth < (U c).depth) (hb : (U c).body = .change (restoreWrites U S V ks))
    {k : Key} (hk : k ∈ ks ∨ read U S k = read U V k) : read U (c :: S) k = read U V k := by
  have hch : isChange U c = true := by simp [isChange, hb]
  have hw : writeAt U c k =
      if k ∈ ks ∧ (read U S k != read U V k) = true then some (read U V k) else none := by
    simp only [writeAt, writesOf, hb, restoreWrites]
    exact lookup_filter_graph (fun k => read U S k != read U V k) (fun k => read U V k) ks k
  rw [read_after_change U hC hc hch hd k, hw]
  by_cases h : k ∈ ks ∧ (read U S k != read U V k) = true
  · simp [h]
  · simp only [h, ↓reduceIte, Option.getD_none]
    rcases hk with hk | hk
    · have hne : ¬ (read U S k != read U V k) = true := fun h' => h ⟨hk, h'⟩
      simpa using hne
    · exact hk

/-- Going back writes nothing it need not: every write is to a register that reads differently. -/
theorem restoreWrites_differ {S V : List Id} {ks : List Key} {k : Key} {v : Val}
    (h : (k, v) ∈ restoreWrites U S V ks) : read U S k ≠ read U V k ∧ v = read U V k := by
  simp only [restoreWrites, List.mem_map, List.mem_filter, Prod.mk.injEq] at h
  obtain ⟨j, ⟨_, hne⟩, hj, hv⟩ := h
  subst hj
  exact ⟨by simpa using hne, hv.symm⟩

/-- The registers that some event of `S` writes. -/
def keysOf (S : List Id) : List Key := S.flatMap (fun i => (writesOf U i).map Prod.fst)

/-- A register that no event of `S` writes reads as unset. -/
theorem read_unwritten {S : List Id} {k : Key} (h : k ∉ keysOf U S) : read U S k = 0 := by
  have hnone : winner U S k = none := by
    cases hw : winner U S k with
    | none => rfl
    | some w =>
      exfalso
      obtain ⟨hv, hk, _⟩ := winner_spec U hw
      apply h
      simp only [keysOf, List.mem_flatMap]
      refine ⟨w, ((visible_iff U).mp hv).1, ?_⟩
      cases hl : writeAt U w k with
      | none => simp [hl] at hk
      | some v => exact mem_keys_of_lookup hl
  simp [read, value, hnone]

/-- The writes that take alternative `A`, started at version `F`, into `M`: each listed register that the
alternative changed and that does not already read the same in `M` gets what it reads as in `A`. -/
def adoptWrites (M A F : List Id) (ks : List Key) : List (Key × Val) :=
  (ks.filter (fun k => read U A k != read U F k && read U M k != read U A k)).map (fun k => (k, read U A k))

/-- The registers an adoption depends on: those of `ks` that the alternative changed, and the registers `rs` that
its changes were worked out from (the reads its changes carried when they landed). -/
def adoptDepends (A F : List Id) (ks rs : List Key) : List Key :=
  ks.filter (fun k => read U A k != read U F k) ++ rs

/-- The registers that stop taking in with care: the alternative changed them or was worked out from them, and the
target now reads as neither the value the alternative started from nor the alternative's own. Taking in with care
is refused when there is one. -/
def adoptConflicts (M A F : List Id) (ks rs : List Key) : List Key :=
  (adoptDepends U A F ks rs).filter (fun k => read U M k != read U F k && read U M k != read U A k)

/-- **H26 Taking an alternative in is exact.** After the one change, every listed register that the alternative
changed reads as in the alternative, and every other register reads as it did. One Undo takes the step back
(`undo_last_exact`). -/
theorem adopt_exact {M A F : List Id} {ks : List Key} (hC : Closed U M) {c : Id} (hc : c ∉ M)
    (hd : ∀ i ∈ M, (U i).depth < (U c).depth) (hb : (U c).body = .change (adoptWrites U M A F ks)) (k : Key) :
    read U (c :: M) k = if k ∈ ks ∧ read U A k ≠ read U F k then read U A k else read U M k := by
  have hch : isChange U c = true := by simp [isChange, hb]
  have hw : writeAt U c k =
      if k ∈ ks ∧ (read U A k != read U F k && read U M k != read U A k) = true
      then some (read U A k) else none := by
    simp only [writeAt, writesOf, hb, adoptWrites]
    exact lookup_filter_graph (fun k => read U A k != read U F k && read U M k != read U A k)
      (fun k => read U A k) ks k
  rw [read_after_change U hC hc hch hd k, hw]
  by_cases hk : k ∈ ks
  · by_cases hAF : read U A k = read U F k
    · simp [hk, hAF]
    · by_cases hMA : read U M k = read U A k
      · simp [hk, hAF, hMA]
      · simp [hk, hAF, hMA]
  · simp [hk]

/-- Taking in with care loses nothing: when there is no conflict, a register that the target changed since the
alternative started still reads as the target had it. -/
theorem adopt_careful_keeps {M A F : List Id} {ks rs : List Key} (hC : Closed U M) {c : Id} (hc : c ∉ M)
    (hd : ∀ i ∈ M, (U i).depth < (U c).depth) (hb : (U c).body = .change (adoptWrites U M A F ks))
    (hno : adoptConflicts U M A F ks rs = []) {k : Key} (hk : read U M k ≠ read U F k) :
    read U (c :: M) k = read U M k := by
  rw [adopt_exact U hC hc hd hb k]
  split
  · rename_i h
    apply Classical.byContradiction
    intro hne
    have hmem : k ∈ adoptConflicts U M A F ks rs := by
      simp only [adoptConflicts, adoptDepends, List.mem_filter, List.mem_append, Bool.and_eq_true, bne_iff_ne,
        ne_eq]
      exact ⟨Or.inl ⟨h.1, h.2⟩, hk, fun e => hne e.symm⟩
    rw [hno] at hmem
    simp at hmem
  · rfl

/-- With no conflict, the target reads every register the adoption depends on as the alternative's start or as
the alternative. -/
theorem adopt_careful_fresh {M A F : List Id} {ks rs : List Key} (hno : adoptConflicts U M A F ks rs = [])
    {k : Key} (hk : k ∈ adoptDepends U A F ks rs) : read U M k = read U F k ∨ read U M k = read U A k := by
  apply Classical.byContradiction
  intro hn
  have hmem : k ∈ adoptConflicts U M A F ks rs := by
    simp only [adoptConflicts, List.mem_filter, Bool.and_eq_true, bne_iff_ne, ne_eq]
    exact ⟨hk, fun e => hn (Or.inl e), fun e => hn (Or.inr e)⟩
  rw [hno] at hmem
  simp at hmem

/-- **H27 Care covers what the alternative was worked out from.** When there is no conflict and `ks` lists every
register the alternative changed, then after the one change every register the adoption depends on, changed or
only read, reads in the target as it does in the alternative. The values taken in sit among the values they were
worked out from. -/
theorem adopt_careful_surroundings {M A F : List Id} {ks rs : List Key} (hC : Closed U M) {c : Id} (hc : c ∉ M)
    (hd : ∀ i ∈ M, (U i).depth < (U c).depth) (hb : (U c).body = .change (adoptWrites U M A F ks))
    (hno : adoptConflicts U M A F ks rs = []) {k : Key} (hk : k ∈ adoptDepends U A F ks rs)
    (hks : read U A k ≠ read U F k → k ∈ ks) : read U (c :: M) k = read U A k := by
  rw [adopt_exact U hC hc hd hb k]
  split
  · rfl
  · rename_i h
    have hAF : read U A k = read U F k := by
      apply Classical.byContradiction
      intro hne
      exact h ⟨hks hne, hne⟩
    rcases adopt_careful_fresh U hno hk with e | e
    · rw [e, hAF]
    · exact e

/-- What an alternative was worked out from: the reads of the events it holds beyond the version it started
from. -/
def readsSince (A F : List Id) : List Key :=
  (A.filter (fun i => !F.contains i)).flatMap (fun i => (U i).reads)

theorem mem_readsSince {A F : List Id} {k : Key} :
    k ∈ readsSince U A F ↔ ∃ i, i ∈ A ∧ i ∉ F ∧ k ∈ (U i).reads := by
  simp [readsSince, List.mem_flatMap, List.mem_filter, and_assoc]

/-- **H31 Care carries through an alternative taken into another.** The one change that takes an alternative in
keeps, as its own reads, what that alternative was worked out from. When the target is itself taken in later,
care asks for those registers too: nothing is forgotten because the first alternative's events stayed behind. -/
theorem adopt_reads_carry {X F Y G : List Id} {c : Id} (hc : c ∈ X) (hF : c ∉ F)
    (hr : (U c).reads = readsSince U Y G) {k : Key} (hk : k ∈ readsSince U Y G) : k ∈ readsSince U X F :=
  (mem_readsSince U).mpr ⟨c, hc, hF, by rw [hr]; exact hk⟩

/-- The registers that the events of the alternative write, with those of its start, list every register the
alternative changed. So the device can take `ks` from the events themselves. -/
theorem adopt_keys_cover {A F : List Id} {k : Key} (h : read U A k ≠ read U F k) :
    k ∈ keysOf U A ++ keysOf U F := by
  apply Classical.byContradiction
  intro hn
  apply h
  rw [read_unwritten U (fun h' => hn (List.mem_append.mpr (Or.inl h'))),
    read_unwritten U (fun h' => hn (List.mem_append.mpr (Or.inr h')))]

/-! ## The answer to a proposal

An agent's change is a proposal: the registers to write and what the change was worked out from, `rs`, as pairs
of a thing that was read and the value it had when it was read. The device answers later, when the view is at
`S`. A person's own edit is the same proposal answered at once.

`rd` is what a version gives for each thing that can be read. For a register it is `read`. The device may offer
values worked out from registers too, such as the list of the items that are there; H28 and H29 hold for whatever
it offers. The device needs no earlier version to answer: it compares what the proposal recorded with what the
view gives now, as the builder does with a stored fact. -/

/-- The things a proposal read that read differently now. -/
def staleReads (rd : List Id → Key → Val) (S : List Id) (rs : List (Key × Val)) : List Key :=
  (rs.filter (fun p => rd S p.1 != p.2)).map Prod.fst

/-- The device's answer to a proposal. -/
inductive Verdict where
  | lands
  | notAllowed
  | closed
  | outOfDate (changed : List Key)

/-- The answer: refused when its author may not write in the view now, then when the view is closed, then when
something it read reads differently now. Otherwise it lands. `allowed` is what the device's table of rights says
at this moment, whatever it said when the proposal was made. -/
def verdict (rd : List Id → Key → Val) (allowed closed : Bool) (S : List Id) (rs : List (Key × Val)) : Verdict :=
  if allowed = false then .notAllowed
  else if closed = true then .closed
  else if staleReads rd S rs = [] then .lands
  else .outOfDate (staleReads rd S rs)

theorem staleReads_nil {rd : List Id → Key → Val} {S : List Id} {rs : List (Key × Val)} :
    staleReads rd S rs = [] ↔ ∀ p ∈ rs, rd S p.1 = p.2 := by
  simp [staleReads, List.filter_eq_nil_iff]

/-- **H28 A proposal lands exactly when it may.** It lands if and only if its author may write in the view now,
the view is open, and everything it read still reads as the value it recorded. -/
theorem verdict_lands {rd : List Id → Key → Val} {allowed closed : Bool} {S : List Id} {rs : List (Key × Val)} :
    verdict rd allowed closed S rs = .lands ↔ allowed = true ∧ closed = false ∧ ∀ p ∈ rs, rd S p.1 = p.2 := by
  rw [← staleReads_nil]
  unfold verdict
  cases allowed <;> cases closed <;> simp

/-- **H29 No false refusal.** A proposal is refused as out of date only with the things it read that really read
differently now, and there is at least one. A change to something it did not read never refuses it. -/
theorem verdict_outOfDate {rd : List Id → Key → Val} {allowed closed : Bool} {S : List Id}
    {rs : List (Key × Val)} {changed : List Key} (h : verdict rd allowed closed S rs = .outOfDate changed) :
    changed ≠ [] ∧ ∀ k, k ∈ changed ↔ ∃ v, (k, v) ∈ rs ∧ rd S k ≠ v := by
  unfold verdict at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · cases h
      · rename_i hne
        injection h with h
        subst h
        refine ⟨hne, ?_⟩
        intro k
        simp only [staleReads, List.mem_map, List.mem_filter, bne_iff_ne, ne_eq]
        constructor
        · rintro ⟨⟨k', v⟩, ⟨hm, hd⟩, rfl⟩
          exact ⟨v, hm, hd⟩
        · rintro ⟨v, hm, hd⟩
          exact ⟨(k, v), ⟨hm, hd⟩, rfl⟩

/-- What reading the registers `ks` in version `B` gives: each with the value it has there. -/
def readAt (B : List Id) (ks : List Key) : List (Key × Val) := ks.map (fun k => (k, read U B k))

/-- **H30 No lost update.** A proposal read the registers `ks` in version `B`. When it lands, as one change on top
of the view, every one of them still reads as it did in `B`, unless the change itself writes it, and then it
reads as written. What the change was worked out from is what it lands on. -/
theorem landed_reads_hold {allowed closed : Bool} {S B : List Id} {ks : List Key}
    (hv : verdict (read U) allowed closed S (readAt U B ks) = .lands) (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hch : isChange U c = true) (hd : ∀ i ∈ S, (U i).depth < (U c).depth) {k : Key} (hk : k ∈ ks) :
    read U (c :: S) k = (writeAt U c k).getD (read U B k) := by
  have h := (verdict_lands.mp hv).2.2 (k, read U B k) (by simp only [readAt, List.mem_map]; exact ⟨k, hk, rfl⟩)
  rw [read_after_change U hC hc hch hd k, h]

/-- The registers that read differently in `S` than in `B`. -/
def changedSince (S B : List Id) : List Key :=
  (keysOf U S ++ keysOf U B).filter (fun k => read U S k != read U B k)

theorem mem_changedSince {S B : List Id} {k : Key} : k ∈ changedSince U S B ↔ read U S k ≠ read U B k := by
  simp only [changedSince, List.mem_filter, bne_iff_ne, ne_eq]
  constructor
  · exact fun h => h.2
  · intro h
    refine ⟨?_, h⟩
    apply Classical.byContradiction
    intro hn
    apply h
    rw [read_unwritten U (fun h' => hn (List.mem_append.mpr (Or.inl h'))),
      read_unwritten U (fun h' => hn (List.mem_append.mpr (Or.inr h')))]

/-! ## Views

A view is a name for a version: the main scene or an alternative. Its record is its name and the version it
started from, and never changes. Every event names the view it landed in. So what a view shows is worked out from
the events a device holds, and views need no merging of their own when events are shared. -/

/-- The version of view `v` on a device that holds the events `held`, where `start` is the version the view
started from. -/
def viewVersion (held start : List Id) (v : Nat) : List Id :=
  start ++ held.filter (fun i => (U i).view == v)

theorem mem_viewVersion {held start : List Id} {v : Nat} {i : Id} :
    i ∈ viewVersion U held start v ↔ i ∈ start ∨ (i ∈ held ∧ (U i).view = v) := by
  simp [viewVersion, List.mem_append, List.mem_filter]

/-- **H32 What is shared decides what a view shows.** Two devices that hold the same events and the same record
of a view give every register of that view the same value. -/
theorem view_converges {held held' start start' : List Id} {v : Nat} (hh : ∀ i, i ∈ held ↔ i ∈ held')
    (hs : ∀ i, i ∈ start ↔ i ∈ start') (k : Key) :
    value U (viewVersion U held start v) k = value U (viewVersion U held' start' v) k := by
  apply value_ext
  intro i
  rw [mem_viewVersion, mem_viewVersion, hh i, hs i]

/-- **H33 A view always shows a version.** If a device holds a valid set of events and the valid version a view
started from, and every event that names the view follows only events of the view, then what the device works out
for the view is valid, whatever arrived and in whatever order. The last condition is one a device can check
before it takes an event in. -/
theorem view_valid {held start : List Id} {v : Nat} (hH : Valid U held) (hS : Valid U start)
    (hwf : ∀ i ∈ held, (U i).view = v → ∀ p ∈ deps U i, p ∈ start ∨ (U p).view = v) :
    Valid U (viewVersion U held start v) := by
  refine ⟨?_, ?_, ?_⟩
  · intro i hi p hp
    rw [mem_viewVersion] at hi ⊢
    rcases hi with h | ⟨h, hv⟩
    · exact Or.inl (hS.closed i h p hp)
    · rcases hwf i h hv p hp with h' | h'
      · exact Or.inl h'
      · exact Or.inr ⟨hH.closed i h p hp, h'⟩
  · intro i hi p hp
    rcases (mem_viewVersion U).mp hi with h | ⟨h, _⟩
    · exact hS.deeper i h p hp
    · exact hH.deeper i h p hp
  · intro i hi t ht
    rcases (mem_viewVersion U).mp hi with h | ⟨h, _⟩
    · exact hS.marks i h t ht
    · exact hH.marks i h t ht

/-! ## Nothing changes without a recorded reason -/

/-- Event `i` touches register `k`: it writes `k`, or it marks a change that writes `k`. -/
def touches (k : Key) (i : Id) : Prop :=
  (writeAt U i k).isSome = true ∨ ∃ t ∈ targets U i, (writeAt U t k).isSome = true

/-- **H16 No silent change.** If a register differs between a set and a larger set, a recorded event in the
difference touches that register. (Stated as its contrapositive.) -/
theorem no_silent_change {S S' : List Id} (hsub : ∀ i ∈ S, i ∈ S') {k : Key}
    (h : ∀ i ∈ S', i ∉ S → ¬ touches U k i) : value U S' k = value U S k := by
  apply value_congr
  intro c hc
  have hmem : c ∈ S' ↔ c ∈ S := by
    constructor
    · intro hc'
      apply Classical.byContradiction
      intro hn
      exact h c hc' hn (Or.inl hc)
    · exact hsub c
  apply visible_congr U hmem
  apply undoLen_congr
  · intro i hi h0
    apply Classical.byContradiction
    intro hn
    exact h i hi hn (Or.inr ⟨c, markLen_pos_target U h0, hc⟩)
  · intro i hi _
    exact hsub i hi

/-- The registers an event touches, as a list. -/
def touched (i : Id) : List Key :=
  (writesOf U i).map Prod.fst ++ (targets U i).flatMap (fun t => (writesOf U t).map Prod.fst)

theorem mem_touched {k : Key} {i : Id} (h : touches U k i) : k ∈ touched U i := by
  simp only [touched, List.mem_append, List.mem_flatMap]
  rcases h with h | ⟨t, ht, h⟩
  · left
    cases hl : writeAt U i k with
    | none => simp [hl] at h
    | some v => exact mem_keys_of_lookup hl
  · right
    refine ⟨t, ht, ?_⟩
    cases hl : writeAt U t k with
    | none => simp [hl] at h
    | some v => exact mem_keys_of_lookup hl

/-- The registers touched by the events that `S` holds beyond `B`. Every answer to a proposal carries them for
the version `B` its author saw. The device finds them from the events alone, without reading `B`. -/
def touchedSince (S B : List Id) : List Key :=
  (S.filter (fun i => !B.contains i)).flatMap (touched U)

/-- **H34 The answer misses no change.** Every register that reads differently than in the version the author saw
is among the registers the answer carries. (A register that was changed and changed back is among them too.) -/
theorem changed_sub_touched {S B : List Id} (hsub : ∀ i ∈ B, i ∈ S) {k : Key}
    (h : read U S k ≠ read U B k) : k ∈ touchedSince U S B := by
  apply Classical.byContradiction
  intro hn
  apply h
  have hv : value U S k = value U B k := by
    apply no_silent_change U hsub
    intro i hi hiB ht
    apply hn
    simp only [touchedSince, List.mem_flatMap, List.mem_filter]
    exact ⟨i, ⟨hi, by simpa using hiB⟩, mem_touched U ht⟩
  simp [read, hv]

/-! ## Conflicts: more than one newest writer -/

/-- A tip of register `k`: a visible writer with no visible writer after it in causal order. A register with two
tips of different values was written concurrently; file registers surface that as a typed conflict. -/
def Tip (S : List Id) (k : Key) (c : Id) : Prop := c ∈ cands U S k ∧ ∀ d ∈ cands U S k, ¬ Anc U c d

/-- **H17 The shown value is one of the tips.** -/
theorem winner_tip {S : List Id} (hV : Valid U S) {k : Key} {w : Id} (hw : winner U S k = some w) :
    Tip U S k w :=
  ⟨(top_isTop U hw).1, fun _ hd => later_wins U hV hw hd⟩

/-- **H18 A write made on top of everything settles the register**: it becomes the only tip. -/
theorem resolve {S : List Id} {c : Id} (hV : Valid U (c :: S)) (hc : c ∉ S) (hch : isChange U c = true)
    (hall : ∀ x ∈ S, Anc U x c) {k : Key} (hw : (writeAt U c k).isSome = true) (x : Id) :
    Tip U (c :: S) k x ↔ x = c := by
  have hcm : c ∈ c :: S := by simp
  have hlen : undoLen U (c :: S) c = 0 := by
    rw [undoLen_cons_change U hch]
    have : undoLen U S c ≤ 0 := by
      rw [undoLen_le]
      intro i hi
      by_cases h0 : markLen U c i = 0
      · omega
      · have h1 := hV.deeper i (List.mem_cons_of_mem _ hi) c (markLen_pos_deps U h0)
        have h2 := (anc_in U hV (hall i hi) hcm).2
        omega
    omega
  have hcc : c ∈ cands U (c :: S) k := by
    rw [mem_cands, visible_iff]
    exact ⟨⟨hcm, hch, by rw [hlen]⟩, hw⟩
  constructor
  · rintro ⟨hx, hmax⟩
    apply Classical.byContradiction
    intro hne
    have hxm := ((visible_iff U).mp ((mem_cands U).mp hx).1).1
    rcases List.mem_cons.mp hxm with h | h
    · exact hne h
    · exact hmax c hcc (hall x h)
  · intro hx
    subst hx
    refine ⟨hcc, ?_⟩
    intro d hd ha
    have hdm := ((visible_iff U).mp ((mem_cands U).mp hd).1).1
    have := (anc_in U hV ha hdm)
    rcases List.mem_cons.mp hdm with h | h
    · subst h; omega
    · have h2 := (anc_in U hV (hall d h) hcm).2
      omega

/-! ## A version is named by its heads -/

/-- A head is a member nothing in the set depends on. -/
def isHead (S : List Id) (i : Id) : Bool := S.all (fun j => !(deps U j).contains i)

def heads (S : List Id) : List Id := S.filter (isHead U S)

theorem depth_bound (S : List Id) : ∃ M, ∀ i ∈ S, (U i).depth ≤ M := by
  induction S with
  | nil => exact ⟨0, by simp⟩
  | cons a S ih =>
    obtain ⟨M, hM⟩ := ih
    refine ⟨max M (U a).depth, ?_⟩
    intro i hi
    rcases List.mem_cons.mp hi with h | h
    · subst h; exact Nat.le_max_right _ _
    · exact Nat.le_trans (hM i h) (Nat.le_max_left _ _)

theorem not_head {S : List Id} {x : Id} (h : isHead U S x = false) : ∃ j ∈ S, x ∈ deps U j := by
  unfold isHead at h
  apply Classical.byContradiction
  intro hn
  have hall : S.all (fun j => !(deps U j).contains x) = true := by
    rw [List.all_eq_true]
    intro j hj
    have : x ∉ deps U j := fun hx => hn ⟨j, hj, hx⟩
    simp [this]
  rw [hall] at h
  exact absurd h (by simp)

/-- Every member is a head or in the causal past of a head. -/
theorem below_head {S : List Id} (hV : Valid U S) : ∀ x ∈ S, ∃ h ∈ heads U S, x = h ∨ Anc U x h := by
  obtain ⟨M, hM⟩ := depth_bound U S
  have key : ∀ n, ∀ x ∈ S, M - (U x).depth ≤ n → ∃ h ∈ heads U S, x = h ∨ Anc U x h := by
    intro n
    induction n with
    | zero =>
      intro x hx hn
      cases hh : isHead U S x with
      | true => exact ⟨x, by simp [heads, hx, hh], Or.inl rfl⟩
      | false =>
        obtain ⟨j, hj, hxj⟩ := not_head U hh
        have h1 := hV.deeper j hj x hxj
        have h2 := hM j hj
        omega
    | succ n ih =>
      intro x hx hn
      cases hh : isHead U S x with
      | true => exact ⟨x, by simp [heads, hx, hh], Or.inl rfl⟩
      | false =>
        obtain ⟨j, hj, hxj⟩ := not_head U hh
        have h1 := hV.deeper j hj x hxj
        have h2 := hM j hj
        obtain ⟨h, hh', hjh⟩ := ih j hj (by omega)
        refine ⟨h, hh', Or.inr ?_⟩
        rcases hjh with e | a
        · subst e; exact Anc.base hxj
        · exact anc_trans U (Anc.base hxj) a
  intro x hx
  exact key (M - (U x).depth) x hx (Nat.le_refl _)

/-- **H19 The heads name the version.** Two valid sets with the same heads hold the same events, so a token made
from the heads identifies one state exactly. -/
theorem heads_name_version {V V' : List Id} (hV : Valid U V) (hV' : Valid U V')
    (hh : ∀ h, h ∈ heads U V ↔ h ∈ heads U V') (x : Id) : x ∈ V ↔ x ∈ V' := by
  have one : ∀ {A B : List Id}, Valid U A → Valid U B → (∀ h, h ∈ heads U A → h ∈ heads U B) →
      x ∈ A → x ∈ B := by
    intro A B hA hB hAB hx
    obtain ⟨h, hhA, hxh⟩ := below_head U hA x hx
    have hhB : h ∈ B := (List.mem_filter.mp (hAB h hhA)).1
    rcases hxh with e | a
    · subst e; exact hhB
    · exact (anc_in U hB a hhB).1
  exact ⟨one hV hV' (fun h => (hh h).mp), one hV' hV (fun h => (hh h).mpr)⟩

/-! ## The steps the app computes -/

/-- **H20 The computed step back is exact for every register.** Over every register that an event of either
version writes, the change of `restoreWrites` makes the whole scene read as `V`. -/
theorem restore_plan_exact {S V : List Id} (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hd : ∀ i ∈ S, (U i).depth < (U c).depth)
    (hb : (U c).body = .change (restoreWrites U S V (keysOf U S ++ keysOf U V))) (k : Key) :
    read U (c :: S) k = read U V k := by
  apply restore_exact U hC hc hd hb
  by_cases h : k ∈ keysOf U S ++ keysOf U V
  · exact Or.inl h
  · right
    rw [read_unwritten U (fun h' => h (List.mem_append.mpr (Or.inl h'))),
      read_unwritten U (fun h' => h (List.mem_append.mpr (Or.inr h')))]

/-- **H21 A computed undo keeps later edits.** Hiding the visible changes picked by any test `g` leaves every
register whose present value came from a change that `g` does not pick. -/
theorem undo_plan_keeps {S : List Id} {m : Id} (g : Id → Bool)
    (h : MarkFor U S m (S.filter (fun x => visible U S x && g x))) {k : Key} {w : Id}
    (hw : winner U S k = some w) (hg : g w = false) : value U (m :: S) k = value U S k := by
  show value U ([m] ++ S) k = value U S k
  apply group_undo_keeps U (flips_mark U h) _ hw
  · intro hm
    have := (List.mem_filter.mp hm).2
    simp [hg] at this
  · intro x hx
    have := (List.mem_filter.mp hx).2
    simp only [Bool.and_eq_true] at this
    exact this.1

/-! ## Computable forms of validity and tips -/

/-- What a replica computes before it admits a set. -/
def validB (S : List Id) : Bool :=
  S.all (fun i =>
    (deps U i).all (fun p => S.contains p && decide ((U p).depth < (U i).depth)) &&
    (targets U i).all (fun t => isChange U t))

theorem validB_iff {S : List Id} : validB U S = true ↔ Valid U S := by
  simp only [validB, List.all_eq_true, Bool.and_eq_true, List.contains_iff_mem, decide_eq_true_eq]
  constructor
  · intro h
    exact ⟨fun i hi p hp => ((h i hi).1 p hp).1, fun i hi p hp => ((h i hi).1 p hp).2,
      fun i hi t ht => (h i hi).2 t ht⟩
  · intro hV i hi
    exact ⟨fun p hp => ⟨hV.closed i hi p hp, hV.deeper i hi p hp⟩, fun t ht => hV.marks i hi t ht⟩

/-- The tips of a register, computed. -/
def tips (S : List Id) (k : Key) : List Id :=
  (cands U S k).filter (fun c => (cands U S k).all (fun d => !ancB U (U d).depth c d))

/-- **H22 The computed tips are the tips.** -/
theorem mem_tips {S : List Id} (hV : Valid U S) {k : Key} {c : Id} : c ∈ tips U S k ↔ Tip U S k c := by
  simp only [tips, List.mem_filter, List.all_eq_true, Tip]
  constructor
  · rintro ⟨hc, hall⟩
    refine ⟨hc, fun d hd ha => ?_⟩
    have hdS := ((visible_iff U).mp ((mem_cands U).mp hd).1).1
    have := hall d hd
    rw [(ancB_iff U hV hdS).mpr ha] at this
    simp at this
  · rintro ⟨hc, hmax⟩
    refine ⟨hc, fun d hd => ?_⟩
    have hdS := ((visible_iff U).mp ((mem_cands U).mp hd).1).1
    cases hb : ancB U (U d).depth c d with
    | false => rfl
    | true => exact absurd ((ancB_iff U hV hdS).mp hb) (hmax d hd)

/-! ## Which step the Undo and Redo buttons pick

These are selection rules. Whatever they pick, H9–H21 say what the mark does. H23–H25 say that the two buttons
behave as a pair: Redo straight after Undo picks what Undo hid and returns the scene, and a new change turns Redo
off. -/

def dedup : List Id → List Id
  | [] => []
  | a :: l => if a ∈ dedup l then dedup l else a :: dedup l

theorem mem_dedup {l : List Id} {x : Id} : x ∈ dedup l ↔ x ∈ l := by
  induction l with
  | nil => simp [dedup]
  | cons a l ih =>
    simp only [dedup]
    by_cases h : a ∈ dedup l
    · simp only [h, ↓reduceIte, List.mem_cons, ih]
      constructor
      · intro hx; exact Or.inr hx
      · rintro (e | e)
        · subst e; exact ih.mp h
        · exact e
    · simp [h, ih]

theorem nodup_dedup (l : List Id) : (dedup l).Nodup := by
  induction l with
  | nil => simp [dedup]
  | cons a l ih =>
    simp only [dedup]
    by_cases h : a ∈ dedup l
    · simp [h, ih]
    · simp [h, ih]

/-- The visible changes in scope. -/
def visibleInScope (S : List Id) (scope : Origin → Bool) : List Id :=
  (dedup S).filter (fun c => visible U S c && scope (U c).origin)

theorem mem_visibleInScope {S : List Id} {scope : Origin → Bool} {c : Id} :
    c ∈ visibleInScope U S scope ↔ visible U S c = true ∧ scope (U c).origin = true := by
  simp only [visibleInScope, List.mem_filter, mem_dedup, Bool.and_eq_true]
  constructor
  · intro h; exact h.2
  · intro h; exact ⟨((visible_iff U).mp h.1).1, h⟩

/-- The changes the Undo button hides: the visible changes in scope made by the step of the newest one. -/
def undoTargets (S : List Id) (scope : Origin → Bool) : List Id :=
  match top U (visibleInScope U S scope) with
  | none => []
  | some n => (visibleInScope U S scope).filter (fun c => (U c).origin == (U n).origin)

theorem undoTargets_sub {S : List Id} {scope : Origin → Bool} {c : Id}
    (h : c ∈ undoTargets U S scope) : c ∈ visibleInScope U S scope := by
  unfold undoTargets at h
  cases ht : top U (visibleInScope U S scope) with
  | none => simp [ht] at h
  | some n =>
    simp only [ht] at h
    exact (List.mem_filter.mp h).1

theorem undoTargets_visible {S : List Id} {scope : Origin → Bool} {c : Id}
    (h : c ∈ undoTargets U S scope) : visible U S c = true :=
  ((mem_visibleInScope U).mp (undoTargets_sub U h)).1

theorem undoTargets_nodup (S : List Id) (scope : Origin → Bool) : (undoTargets U S scope).Nodup := by
  unfold undoTargets
  cases ht : top U (visibleInScope U S scope) with
  | none => simp
  | some n => exact List.Pairwise.filter _ (List.Pairwise.filter _ (nodup_dedup S))

/-- Mark `m` is what hides change `t` in `S` now: it records the greatest length for `t`, and that length is
odd. -/
def hides (S : List Id) (m t : Id) : Bool :=
  decide (m ∈ S) && decide (t ∈ S) && isChange U t && (markLen U t m == undoLen U S t) &&
    (undoLen U S t % 2 == 1)

theorem hides_iff {S : List Id} {m t : Id} :
    hides U S m t = true ↔
      m ∈ S ∧ t ∈ S ∧ isChange U t = true ∧ markLen U t m = undoLen U S t ∧ undoLen U S t % 2 = 1 := by
  simp [hides, and_assoc]

/-- The changes in scope that mark `m` hides now. -/
def hiddenBy (S : List Id) (scope : Origin → Bool) (m : Id) : List Id :=
  (dedup (targets U m)).filter (fun t => hides U S m t && scope (U t).origin)

theorem mem_hiddenBy {S : List Id} {scope : Origin → Bool} {m t : Id} :
    t ∈ hiddenBy U S scope m ↔ hides U S m t = true ∧ scope (U t).origin = true := by
  simp only [hiddenBy, List.mem_filter, mem_dedup, Bool.and_eq_true]
  constructor
  · intro h; exact h.2
  · intro h
    refine ⟨?_, h⟩
    have h' := (hides_iff U).mp h.1
    apply markLen_pos_target
    have h1 := h'.2.2.2.1
    have h2 := h'.2.2.2.2
    omega

/-- The marks that hide a change in scope now. -/
def hidingMarks (S : List Id) (scope : Origin → Bool) : List Id :=
  (dedup S).filter (fun m => !(hiddenBy U S scope m).isEmpty)

theorem mem_hidingMarks {S : List Id} {scope : Origin → Bool} {m : Id} :
    m ∈ hidingMarks U S scope ↔ m ∈ S ∧ ∃ t, t ∈ hiddenBy U S scope m := by
  simp only [hidingMarks, List.mem_filter, mem_dedup]
  constructor
  · rintro ⟨hm, hne⟩
    refine ⟨hm, ?_⟩
    cases hh : hiddenBy U S scope m with
    | nil => simp [hh] at hne
    | cons a l => exact ⟨a, by simp⟩
  · rintro ⟨hm, t, ht⟩
    refine ⟨hm, ?_⟩
    cases hh : hiddenBy U S scope m with
    | nil => simp [hh] at ht
    | cons a l => simp

/-- Mark `m` is newer than every visible change in scope. -/
def redoFresh (S : List Id) (scope : Origin → Bool) (m : Id) : Bool :=
  match top U (visibleInScope U S scope) with
  | none => true
  | some n => decide (before U n m)

/-- The changes the Redo button shows again: what the newest hiding mark hides, if that mark is newer than every
visible change in scope. A new change in scope therefore turns Redo off. -/
def redoTargets (S : List Id) (scope : Origin → Bool) : List Id :=
  match top U (hidingMarks U S scope) with
  | none => []
  | some m => if redoFresh U S scope m then hiddenBy U S scope m else []

theorem redoTargets_hidden {S : List Id} {scope : Origin → Bool} {c : Id}
    (h : c ∈ redoTargets U S scope) : c ∈ S ∧ isChange U c = true ∧ undoLen U S c % 2 = 1 := by
  unfold redoTargets at h
  cases ht : top U (hidingMarks U S scope) with
  | none => simp [ht] at h
  | some m =>
    simp only [ht] at h
    by_cases hf : redoFresh U S scope m = true
    · simp only [hf, ↓reduceIte] at h
      have h' := (hides_iff U).mp ((mem_hiddenBy U).mp h).1
      exact ⟨h'.2.1, h'.2.2.1, h'.2.2.2.2⟩
    · simp [hf] at h

theorem redoTargets_nodup (S : List Id) (scope : Origin → Bool) : (redoTargets U S scope).Nodup := by
  unfold redoTargets
  cases ht : top U (hidingMarks U S scope) with
  | none => simp
  | some m =>
    simp only
    by_cases hf : redoFresh U S scope m = true
    · simp only [hf, ↓reduceIte]; exact List.Pairwise.filter _ (nodup_dedup _)
    · simp [hf]

/-- **H23 Redo straight after Undo picks what Undo hid.** `m` is the mark an Undo press makes on top of `S`; it is
newer than everything in `S`, as any event made on top of `S` is. -/
theorem redo_after_undo {S : List Id} {scope : Origin → Bool} {m : Id}
    (hm : MarkFor U S m (undoTargets U S scope)) (hne : undoTargets U S scope ≠ [])
    (hnew : ∀ i ∈ S, before U i m) (c : Id) :
    c ∈ redoTargets U (m :: S) scope ↔ c ∈ undoTargets U S scope := by
  have hmark : isChange U m = false := markFor_isMark U hm
  have hhid : ∀ t, t ∈ hiddenBy U (m :: S) scope m ↔ t ∈ undoTargets U S scope := by
    intro t
    rw [mem_hiddenBy, hides_iff]
    constructor
    · rintro ⟨⟨_, _, _, hl, hodd⟩, _⟩
      have hlen := markFor_len U hm t
      by_cases ht : t ∈ undoTargets U S scope
      · exact ht
      · simp only [ht, ↓reduceIte] at hlen
        omega
    · intro ht
      have hv := (mem_visibleInScope U).mp (undoTargets_sub U ht)
      have hvis := (visible_iff U).mp hv.1
      have hlen : markLen U t m = undoLen U S t + 1 := by
        rw [markFor_len U hm t]
        simp only [ht, ↓reduceIte]
      have hul : undoLen U (m :: S) t = undoLen U S t + 1 := by
        simp only [undoLen, hlen]
        exact Nat.max_eq_left (by omega)
      refine ⟨⟨by simp, List.mem_cons_of_mem _ hvis.1, hvis.2.1, by rw [hlen, hul], ?_⟩, hv.2⟩
      rw [hul]
      have := hvis.2.2
      omega
  obtain ⟨t0, ht0⟩ := List.exists_mem_of_ne_nil _ hne
  have hmem : m ∈ hidingMarks U (m :: S) scope :=
    (mem_hidingMarks U).mpr ⟨by simp, t0, (hhid t0).mpr ht0⟩
  have htop : top U (hidingMarks U (m :: S) scope) = some m := by
    apply top_eq_of_isTop
    refine ⟨hmem, ?_⟩
    intro x hx
    rcases List.mem_cons.mp ((mem_hidingMarks U).mp hx).1 with e | e
    · exact Or.inl e
    · exact Or.inr (hnew x e)
  have hfresh : redoFresh U (m :: S) scope m = true := by
    unfold redoFresh
    cases hn : top U (visibleInScope U (m :: S) scope) with
    | none => rfl
    | some n =>
      have hn' := (visible_iff U).mp ((mem_visibleInScope U).mp (top_isTop U hn).1).1
      rcases List.mem_cons.mp hn'.1 with e | e
      · subst e
        rw [hmark] at hn'
        exact absurd hn'.2.1 (by simp)
      · simp [hnew n e]
  unfold redoTargets
  simp only [htop, hfresh, ↓reduceIte]
  exact hhid c

/-- **H24 Undo then Redo returns the scene.** The two presses, each as the app makes it, leave every register
as it was. -/
theorem undo_redo_round_trip {S : List Id} {scope : Origin → Bool} {m1 m2 : Id}
    (h1 : MarkFor U S m1 (undoTargets U S scope)) (hne : undoTargets U S scope ≠ [])
    (hnew : ∀ i ∈ S, before U i m1) (h2 : MarkFor U (m1 :: S) m2 (redoTargets U (m1 :: S) scope))
    (k : Key) : value U (m2 :: m1 :: S) k = value U S k := by
  have f1 := flips_mark U h1
  have f2 : Flips U ([m1] ++ S) [m2] (fun x => x ∈ undoTargets U S scope) :=
    flips_congr U (flips_mark U h2) (fun x => redo_after_undo U h1 hne hnew x)
  exact flips_twice U f1 f2 k

/-- **H25 A new change turns Redo off.** After a change in scope made on top of `S`, Redo picks nothing. -/
theorem change_clears_redo {S : List Id} {scope : Origin → Bool} {c : Id} (hC : Closed U S) (hc : c ∉ S)
    (hch : isChange U c = true) (hs : scope (U c).origin = true) (hnew : ∀ i ∈ S, before U i c) :
    redoTargets U (c :: S) scope = [] := by
  unfold redoTargets
  cases ht : top U (hidingMarks U (c :: S) scope) with
  | none => rfl
  | some m =>
    simp only
    obtain ⟨hmm, t, htm⟩ := (mem_hidingMarks U).mp (top_isTop U ht).1
    have hh := (hides_iff U).mp ((mem_hiddenBy U).mp htm).1
    have hmc : m ≠ c := by
      intro e
      subst e
      have h0 := markLen_change U hch t
      have h1 := hh.2.2.2.1
      have h2 := hh.2.2.2.2
      omega
    have hmS : m ∈ S := by
      rcases List.mem_cons.mp hmm with e | e
      · exact absurd e hmc
      · exact e
    have hcv : c ∈ visibleInScope U (c :: S) scope := by
      rw [mem_visibleInScope, visible_iff]
      exact ⟨⟨by simp, hch, by rw [undoLen_cons_change U hch, undoLen_fresh U hC hc]⟩, hs⟩
    have hfresh : redoFresh U (c :: S) scope m = false := by
      unfold redoFresh
      obtain ⟨n, hn⟩ := top_some_of_mem U hcv
      rw [hn]
      have hnt := top_isTop U hn
      have hnc : n = c := by
        have hn' := ((visible_iff U).mp ((mem_visibleInScope U).mp hnt.1).1).1
        rcases List.mem_cons.mp hn' with e | e
        · exact e
        · rcases hnt.2 c hcv with e2 | e2
          · exact e2.symm
          · exact absurd (hnew n e) (before_asymm U e2)
      subst hnc
      simp [before_asymm U (hnew m hmS)]
    simp [hfresh]

end
end Scene

/-! ## Axiom audit (generated by audit.py) -/
#print axioms Scene.writeAt_mark
#print axioms Scene.isChange_mark
#print axioms Scene.lensOf_change
#print axioms Scene.markLen_change
#print axioms Scene.writeAt_some_change
#print axioms Scene.mem_keys_of_lookup
#print axioms Scene.lookup_graph
#print axioms Scene.markLen_pos_target
#print axioms Scene.markLen_not_target
#print axioms Scene.markLen_pos_deps
#print axioms Scene.markLen_graph
#print axioms Scene.targets_graph
#print axioms Scene.undoLen_le
#print axioms Scene.undoLen_ge
#print axioms Scene.undoLen_append
#print axioms Scene.undoLen_mono
#print axioms Scene.undoLen_congr
#print axioms Scene.undoLen_cons_change
#print axioms Scene.undoLen_cons_zero
#print axioms Scene.visible_iff
#print axioms Scene.visible_congr_parity
#print axioms Scene.visible_congr
#print axioms Scene.before_irrefl
#print axioms Scene.before_trans
#print axioms Scene.before_asymm
#print axioms Scene.before_total
#print axioms Scene.before_of_depth
#print axioms Scene.top_none
#print axioms Scene.top_isTop
#print axioms Scene.top_some_of_mem
#print axioms Scene.isTop_unique
#print axioms Scene.top_eq_of_isTop
#print axioms Scene.top_ext
#print axioms Scene.mem_cands
#print axioms Scene.winner_congr
#print axioms Scene.value_congr
#print axioms Scene.visible_ext
#print axioms Scene.value_ext
#print axioms Scene.merge_comm
#print axioms Scene.merge_assoc
#print axioms Scene.merge_idem
#print axioms Scene.merge_absorb
#print axioms Scene.winner_spec
#print axioms Scene.winner_of_spec
#print axioms Scene.value_of_winner
#print axioms Scene.valid_nil
#print axioms Scene.valid_append
#print axioms Scene.valid_cons
#print axioms Scene.anc_trans
#print axioms Scene.anc_in
#print axioms Scene.later_wins
#print axioms Scene.ancB_sound
#print axioms Scene.ancB_complete
#print axioms Scene.ancB_iff
#print axioms Scene.frame_change
#print axioms Scene.frame_mark
#print axioms Scene.undoLen_fresh
#print axioms Scene.read_your_writes
#print axioms Scene.flips_congr
#print axioms Scene.flips_visible
#print axioms Scene.markFor_isMark
#print axioms Scene.markFor_len
#print axioms Scene.markFor_targets
#print axioms Scene.flips_mark
#print axioms Scene.flips_single
#print axioms Scene.undo_hides
#print axioms Scene.redo_shows
#print axioms Scene.group_undo_cands
#print axioms Scene.group_undo_keeps
#print axioms Scene.undo_keeps_later
#print axioms Scene.flips_twice
#print axioms Scene.undo_redo_neutral
#print axioms Scene.undo_idempotent
#print axioms Scene.undo_last_exact
#print axioms Scene.lookup_filter_graph
#print axioms Scene.read_after_change
#print axioms Scene.restore_exact
#print axioms Scene.restoreWrites_differ
#print axioms Scene.read_unwritten
#print axioms Scene.adopt_exact
#print axioms Scene.adopt_careful_keeps
#print axioms Scene.adopt_careful_fresh
#print axioms Scene.adopt_careful_surroundings
#print axioms Scene.mem_readsSince
#print axioms Scene.adopt_reads_carry
#print axioms Scene.adopt_keys_cover
#print axioms Scene.staleReads_nil
#print axioms Scene.verdict_lands
#print axioms Scene.verdict_outOfDate
#print axioms Scene.landed_reads_hold
#print axioms Scene.mem_changedSince
#print axioms Scene.mem_viewVersion
#print axioms Scene.view_converges
#print axioms Scene.view_valid
#print axioms Scene.no_silent_change
#print axioms Scene.mem_touched
#print axioms Scene.changed_sub_touched
#print axioms Scene.winner_tip
#print axioms Scene.resolve
#print axioms Scene.depth_bound
#print axioms Scene.not_head
#print axioms Scene.below_head
#print axioms Scene.heads_name_version
#print axioms Scene.restore_plan_exact
#print axioms Scene.undo_plan_keeps
#print axioms Scene.validB_iff
#print axioms Scene.mem_tips
#print axioms Scene.mem_dedup
#print axioms Scene.nodup_dedup
#print axioms Scene.mem_visibleInScope
#print axioms Scene.undoTargets_sub
#print axioms Scene.undoTargets_visible
#print axioms Scene.undoTargets_nodup
#print axioms Scene.hides_iff
#print axioms Scene.mem_hiddenBy
#print axioms Scene.mem_hidingMarks
#print axioms Scene.redoTargets_hidden
#print axioms Scene.redoTargets_nodup
#print axioms Scene.redo_after_undo
#print axioms Scene.undo_redo_round_trip
#print axioms Scene.change_clears_redo
