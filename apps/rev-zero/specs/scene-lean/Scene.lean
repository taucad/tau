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

The theorems of this file are the laws the blueprint cites as H1–H46 (history; the number H37 is not used) and
are stated for every universe and every set, so they hold for any number of devices, agents, branches and any
order of arrival.
-/
namespace Scene

abbrev Id := Nat
abbrev Key := Nat
abbrev Val := Nat

/-- Who made an event and what it belongs to. `request` is the gesture, or the request to an assistant, that the
event serves, and `task` the piece of work it is part of; its author gives both. `step` is what Undo groups by,
and the device gives it when the event lands (`stepFor`). Used for grouping and for scope only. -/
structure Origin where
  actor : Nat
  step : Nat
  request : Nat := 0
  task : Nat := 0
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
  with care can ask for them later, on this device or another. A mark has none: what a value that a mark brings
  back was worked out from is kept by the change that wrote it (`adoptReads`). -/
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

/-! ## A list without repeats -/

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

/-- What a held event follows is held, in a closed set. -/
theorem anc_mem {S : List Id} (hC : Closed U S) {a b : Id} (h : Anc U a b) (hb : b ∈ S) : a ∈ S := by
  induction h with
  | base hd => exact hC _ hb _ hd
  | step _ hp ih => exact ih (hC _ hb _ hp)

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

/-- `m` is the mark one press makes on top of `S` for the changes `ts`: it is a mark, each of them gets one more
than its undo length in `S`, and no other change gets a length. Only what the mark says counts: the order of
its list, and of `ts`, and repeats in either do not matter. -/
def MarkFor (S : List Id) (m : Id) (ts : List Id) : Prop :=
  isChange U m = false ∧ ∀ c, markLen U c m = if c ∈ ts then undoLen U S c + 1 else 0

theorem markFor_isMark {S ts : List Id} {m : Id} (h : MarkFor U S m ts) : isChange U m = false := h.1

theorem markFor_len {S ts : List Id} {m : Id} (h : MarkFor U S m ts) (c : Id) :
    markLen U c m = if c ∈ ts then undoLen U S c + 1 else 0 := h.2 c

/-- The mark the app writes, a list with one entry for each change, is such a mark. -/
theorem markFor_of_body {S ts : List Id} {m : Id}
    (h : (U m).body = .mark (ts.map (fun t => (t, undoLen U S t + 1)))) : MarkFor U S m ts :=
  ⟨isChange_mark U h, fun c => markLen_graph U h c⟩

/-- The same press on the same set, held in another order, is the same mark. -/
theorem markFor_congr {S S' ts ts' : List Id} {m : Id} (h : MarkFor U S m ts) (hS : ∀ i, i ∈ S ↔ i ∈ S')
    (ht : ∀ c, c ∈ ts ↔ c ∈ ts') : MarkFor U S' m ts' := by
  refine ⟨h.1, fun c => ?_⟩
  have hl : undoLen U S' c = undoLen U S c :=
    undoLen_congr U (fun i hi _ => (hS i).mpr hi) (fun i hi _ => (hS i).mp hi)
  rw [h.2 c, hl]
  by_cases hc : c ∈ ts
  · simp [hc, (ht c).mp hc]
  · have : c ∉ ts' := fun h' => hc ((ht c).mpr h')
    simp [hc, this]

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
theorem undo_idempotent {S : List Id} {m1 m2 : Id} (h2 : isChange U m2 = false)
    (he : ∀ c, markLen U c m2 = markLen U c m1) (k : Key) :
    value U (m2 :: m1 :: S) k = value U (m1 :: S) k := by
  apply value_congr
  intro x hx
  have hch := writeAt_some_change U hx
  have hn2 : x ≠ m2 := by intro h; subst h; simp [h2] at hch
  apply visible_congr U (by simp [hn2])
  simp only [undoLen, he x]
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

/-- Change `c` writes what the list `ws` gives: the same value for each register that `ws` lists, and nothing
else. Only what the change writes counts: the order of its own list, and repeats in it, do not matter. -/
def WritesAs (c : Id) (ws : List (Key × Val)) : Prop :=
  isChange U c = true ∧ ∀ k, writeAt U c k = ws.lookup k

/-- The change the app writes, with exactly that list, is such a change. -/
theorem writesAs_of_body {c : Id} {ws : List (Key × Val)} (h : (U c).body = .change ws) : WritesAs U c ws :=
  ⟨by simp [isChange, h], fun k => by simp [writeAt, writesOf, h]⟩

/-- The writes of going back to version `V`, over the registers `ks`: each register that reads differently now
gets what it reads as in `V`. -/
def restoreWrites (S V : List Id) (ks : List Key) : List (Key × Val) :=
  (ks.filter (fun k => read U S k != read U V k)).map (fun k => (k, read U V k))

/-- **H15 Going back is exact.** One change on top of `S` with the writes of `restoreWrites` makes every listed
register read as it does in `V`, and a register that already read the same still does. `V` can be any version:
an earlier one of this view, or one of another view or device. History grows and nothing is rewritten. One Undo
takes that change back (`undo_last_exact`). -/
theorem restore_exact {S V : List Id} {ks : List Key} (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hd : ∀ i ∈ S, (U i).depth < (U c).depth) (hb : WritesAs U c (restoreWrites U S V ks))
    {k : Key} (hk : k ∈ ks ∨ read U S k = read U V k) : read U (c :: S) k = read U V k := by
  have hch : isChange U c = true := hb.1
  have hw : writeAt U c k =
      if k ∈ ks ∧ (read U S k != read U V k) = true then some (read U V k) else none := by
    rw [hb.2 k]
    simp only [restoreWrites]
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

/-- What going back to `V` is worked out from: for each register it writes, the reads of the change that gave
that register its value in `V`. The one change keeps them as its own reads. -/
def restoreReads (S V : List Id) (ks : List Key) : List Key :=
  ((restoreWrites U S V ks).map Prod.fst).flatMap
    (fun k => match winner U V k with
      | some w => (U w).reads
      | none => [])

/-- **H36 Going back keeps what the old values were worked out from.** When going back writes a register, whatever
the change that gave it its old value had read is among the reads the one change keeps. So care still asks for
those registers when the view is taken into another later (`reads_carry`). -/
theorem restore_reads_carry {S V : List Id} {ks : List Key} {k r : Key} {w : Id} (hk : k ∈ ks)
    (hne : read U S k ≠ read U V k) (hw : winner U V k = some w) (hr : r ∈ (U w).reads) :
    r ∈ restoreReads U S V ks := by
  simp only [restoreReads, List.mem_flatMap, List.mem_map]
  refine ⟨k, ⟨(k, read U V k), ?_, rfl⟩, by simp [hw, hr]⟩
  simp only [restoreWrites, List.mem_map, List.mem_filter, bne_iff_ne, ne_eq]
  exact ⟨k, ⟨hk, hne⟩, rfl⟩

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

/-- The registers a taking-in depends on: those of `ks` that the alternative changed, and the registers `rs` that
it was worked out from. The device hands it `adoptReads`. -/
def adoptDepends (A F : List Id) (ks rs : List Key) : List Key :=
  ks.filter (fun k => read U A k != read U F k) ++ rs

/-- The registers that stop taking in with care: the alternative changed them or was worked out from them, and the
target now reads as neither the value the alternative started from nor the alternative's own. Taking in with care
is refused when there is one. -/
def adoptConflicts (M A F : List Id) (ks rs : List Key) : List Key :=
  (adoptDepends U A F ks rs).filter (fun k => read U M k != read U F k && read U M k != read U A k)

/-- **H26 Taking an alternative in is exact.** After the one change, every listed register that the alternative
changed reads as in the alternative, and every other register reads as it did. One Undo takes that change back
(`undo_last_exact`). -/
theorem adopt_exact {M A F : List Id} {ks : List Key} (hC : Closed U M) {c : Id} (hc : c ∉ M)
    (hd : ∀ i ∈ M, (U i).depth < (U c).depth) (hb : WritesAs U c (adoptWrites U M A F ks)) (k : Key) :
    read U (c :: M) k = if k ∈ ks ∧ read U A k ≠ read U F k then read U A k else read U M k := by
  have hch : isChange U c = true := hb.1
  have hw : writeAt U c k =
      if k ∈ ks ∧ (read U A k != read U F k && read U M k != read U A k) = true
      then some (read U A k) else none := by
    rw [hb.2 k]
    simp only [adoptWrites]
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

/-- Taking in with care keeps what the target has made different: when there is no conflict, a register that the
target reads otherwise than the alternative's start still reads as the target had it. Care compares values. A
register that the target changed and then set back to the value it had when the alternative started reads as the
start does, so this law says nothing of it, and the alternative's value for it is written. -/
theorem adopt_careful_keeps {M A F : List Id} {ks rs : List Key} (hC : Closed U M) {c : Id} (hc : c ∉ M)
    (hd : ∀ i ∈ M, (U i).depth < (U c).depth) (hb : WritesAs U c (adoptWrites U M A F ks))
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
    (hd : ∀ i ∈ M, (U i).depth < (U c).depth) (hb : WritesAs U c (adoptWrites U M A F ks))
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

/-- What the events of an alternative read: the reads of the events it holds beyond the version it started
from. -/
def readsSince (A F : List Id) : List Key :=
  (A.filter (fun i => !F.contains i)).flatMap (fun i => (U i).reads)

theorem mem_readsSince {A F : List Id} {k : Key} :
    k ∈ readsSince U A F ↔ ∃ i, i ∈ A ∧ i ∉ F ∧ k ∈ (U i).reads := by
  simp [readsSince, List.mem_flatMap, List.mem_filter, and_assoc]

/-- What alternative `A`, started at `F`, was worked out from, over the registers `ks`: what its own events
read, and what was read by the change that gives each register it changed the value it has there. The second
part is for a value that Undo or Redo brought back in the alternative. A mark keeps no reads, and the change it
uncovers can be older than the alternative, so no event of the alternative carries what that value was worked out
from. Care is handed this list, and the one change that takes the alternative in keeps it as its own reads. -/
def adoptReads (A F : List Id) (ks : List Key) : List Key :=
  readsSince U A F ++ restoreReads U F A ks

/-- Whatever an event of an alternative kept as its reads is among what the alternative was worked out from. -/
theorem reads_carry {X F : List Id} {ks : List Key} {c : Id} (hc : c ∈ X) (hF : c ∉ F) {k : Key}
    (hk : k ∈ (U c).reads) : k ∈ adoptReads U X F ks :=
  List.mem_append.mpr (Or.inl ((mem_readsSince U).mpr ⟨c, hc, hF, hk⟩))

/-- **H44 Care covers a value that was brought back.** When the alternative reads a listed register otherwise
than its start, whatever the change that gives it that value there had read is among what the alternative was
worked out from, whether that change was made in the alternative or before it started. So a value that Undo or
Redo brought back in an alternative is taken in with the same care as one that was written there. -/
theorem adopt_reads_winner {A F : List Id} {ks : List Key} {k r : Key} {w : Id} (hk : k ∈ ks)
    (hne : read U A k ≠ read U F k) (hw : winner U A k = some w) (hr : r ∈ (U w).reads) :
    r ∈ adoptReads U A F ks :=
  List.mem_append.mpr (Or.inr (restore_reads_carry U hk (fun e => hne e.symm) hw hr))

/-- **H44** With no conflict, every register that such a change had read reads in the target as it did when the
alternative started or as it does in the alternative. -/
theorem adopt_careful_winner {M A F : List Id} {ks : List Key}
    (hno : adoptConflicts U M A F ks (adoptReads U A F ks) = []) {k r : Key} {w : Id} (hk : k ∈ ks)
    (hne : read U A k ≠ read U F k) (hw : winner U A k = some w) (hr : r ∈ (U w).reads) :
    read U M r = read U F r ∨ read U M r = read U A r :=
  adopt_careful_fresh U hno (List.mem_append.mpr (Or.inr (adopt_reads_winner U hk hne hw hr)))

/-- **H31 Care carries through an alternative taken into another.** The one change that takes an alternative in
keeps, as its own reads, what that alternative was worked out from. When the view it landed in is itself taken in
later, care asks for those registers too: nothing is forgotten because the first alternative's events stayed
behind. -/
theorem adopt_reads_carry {X F Y G : List Id} {ks ks' : List Key} {c : Id} (hc : c ∈ X) (hF : c ∉ F)
    (hr : (U c).reads = adoptReads U Y G ks') {k : Key} (hk : k ∈ adoptReads U Y G ks') :
    k ∈ adoptReads U X F ks :=
  reads_carry U hc hF (by rw [hr]; exact hk)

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

/-- The device's answer to a proposal, and to going back or taking an alternative in. -/
inductive Verdict where
  | lands
  /-- Allowed, and nothing needed writing: no event is made. A proposal ends so when every value it asks for is there
  already; one that names nothing to write is malformed. -/
  | unchanged
  | malformed
  | notAllowed
  | closed
  /-- The person's hand is on registers this would read or write. Nothing it read has changed, so its author
  waits for the view's next version instead of looking again. -/
  | held (registers : List Key)
  | outOfDate (changed : List Key)
  | conflict (registers : List Key)

/-- The answer to a proposal: refused when it is not well formed (`wellFormed` below), then when its author may not
write in the view now, then when the view is closed, then when something it read reads differently now. Otherwise
it lands. `allowed` is what the device's table of rights says at this moment, whatever it said when the proposal
was made. -/
def verdict (rd : List Id → Key → Val) (formed allowed closed : Bool) (S : List Id) (rs : List (Key × Val)) :
    Verdict :=
  if formed = false then .malformed
  else if allowed = false then .notAllowed
  else if closed = true then .closed
  else if staleReads rd S rs = [] then .lands
  else .outOfDate (staleReads rd S rs)

theorem staleReads_nil {rd : List Id → Key → Val} {S : List Id} {rs : List (Key × Val)} :
    staleReads rd S rs = [] ↔ ∀ p ∈ rs, rd S p.1 = p.2 := by
  simp [staleReads, List.filter_eq_nil_iff]

/-- **H28 A proposal lands exactly when it may.** It lands if and only if it is well formed, its author may write
in the view now, the view is open, and everything it read still reads as the value it recorded. -/
theorem verdict_lands {rd : List Id → Key → Val} {formed allowed closed : Bool} {S : List Id}
    {rs : List (Key × Val)} :
    verdict rd formed allowed closed S rs = .lands ↔
      formed = true ∧ allowed = true ∧ closed = false ∧ ∀ p ∈ rs, rd S p.1 = p.2 := by
  rw [← staleReads_nil]
  unfold verdict
  cases formed <;> cases allowed <;> cases closed <;> simp

/-- **H29 No false refusal.** A proposal is refused as out of date only with the things it read that really read
differently now, and there is at least one. A change to something it did not read never refuses it. -/
theorem verdict_outOfDate {rd : List Id → Key → Val} {formed allowed closed : Bool} {S : List Id}
    {rs : List (Key × Val)} {changed : List Key}
    (h : verdict rd formed allowed closed S rs = .outOfDate changed) :
    changed ≠ [] ∧ ∀ k, k ∈ changed ↔ ∃ v, (k, v) ∈ rs ∧ rd S k ≠ v := by
  unfold verdict at h
  split at h
  · cases h
  · split at h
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

/-- The answers come in one order: a proposal that is not well formed is told so whatever else holds; one from an
author who may not write is told that before anything about the view; and a closed view is said to be closed before
anything is compared. -/
theorem verdict_order {rd : List Id → Key → Val} {formed allowed closed : Bool} {S : List Id}
    {rs : List (Key × Val)} :
    (formed = false → verdict rd formed allowed closed S rs = .malformed) ∧
    (formed = true → allowed = false → verdict rd formed allowed closed S rs = .notAllowed) ∧
    (formed = true → allowed = true → closed = true → verdict rd formed allowed closed S rs = .closed) := by
  unfold verdict
  cases formed <;> cases allowed <;> cases closed <;> simp

/-- What reading the registers `ks` in version `B` gives: each with the value it has there. -/
def readAt (B : List Id) (ks : List Key) : List (Key × Val) := ks.map (fun k => (k, read U B k))

/-- **H30 No lost update.** A proposal read the registers `ks` in version `B`. When it lands, as one change on top
of the view, every one of them still reads as it did in `B`, unless the change itself writes it, and then it
reads as written. What the change was worked out from is what it lands on. -/
theorem landed_reads_hold {formed allowed closed : Bool} {S B : List Id} {ks : List Key}
    (hv : verdict (read U) formed allowed closed S (readAt U B ks) = .lands) (hC : Closed U S) {c : Id}
    (hc : c ∉ S) (hch : isChange U c = true) (hd : ∀ i ∈ S, (U i).depth < (U c).depth) {k : Key} (hk : k ∈ ks) :
    read U (c :: S) k = (writeAt U c k).getD (read U B k) := by
  have h := (verdict_lands.mp hv).2.2.2 (k, read U B k) (by simp only [readAt, List.mem_map]; exact ⟨k, hk, rfl⟩)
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

/-- The registers touched by the events that `S` holds beyond `B`. Every answer to a call that names a base
carries them for that base. The device finds them from the events alone, without reading a value of `B`. -/
def touchedSince (S B : List Id) : List Key :=
  (S.filter (fun i => !B.contains i)).flatMap (touched U)

/-- **H34 The answer misses no change.** Every register that reads differently than in the version a call names
as its base is among the registers the answer carries. (A register that was changed and changed back is among them
too.) So a runtime that shows its agent the registers an answer carries has shown it everything that differs
between the base it named and the version of that answer. -/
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

/-- **H34 between any two versions.** A register that reads differently in two versions is touched by an event
that only one of them has. So the registers to look at again, when a surface turns from one version to another,
are found from the events alone, whichever way it turns: forward, back, or to another branch. -/
theorem changed_sub_touched_either {A B : List Id} {k : Key} (h : read U A k ≠ read U B k) :
    k ∈ touchedSince U A B ++ touchedSince U B A := by
  have hCA : ∀ i ∈ A.filter (fun i => B.contains i), i ∈ A := fun i hi => (List.mem_filter.mp hi).1
  have hCB : ∀ i ∈ A.filter (fun i => B.contains i), i ∈ B := fun i hi => by
    simpa using (List.mem_filter.mp hi).2
  by_cases hA : read U A k = read U (A.filter (fun i => B.contains i)) k
  · have hB : read U B k ≠ read U (A.filter (fun i => B.contains i)) k := fun e => h (hA.trans e.symm)
    have ht := changed_sub_touched U hCB hB
    apply List.mem_append_right
    simp only [touchedSince, List.mem_flatMap, List.mem_filter] at ht ⊢
    obtain ⟨i, ⟨hiB, hiC⟩, hk⟩ := ht
    have hnA : i ∉ A := fun hA' => by
      have hc : (A.filter (fun i => B.contains i)).contains i = true :=
        List.contains_iff_mem.mpr (List.mem_filter.mpr ⟨hA', List.contains_iff_mem.mpr hiB⟩)
      rw [hc] at hiC
      exact Bool.noConfusion hiC
    exact ⟨i, ⟨hiB, by simpa using hnA⟩, hk⟩
  · have ht := changed_sub_touched U hCA hA
    apply List.mem_append_left
    simp only [touchedSince, List.mem_flatMap, List.mem_filter] at ht ⊢
    obtain ⟨i, ⟨hiA, hiC⟩, hk⟩ := ht
    have hnB : i ∉ B := fun hB' => by
      have hc : (A.filter (fun i => B.contains i)).contains i = true :=
        List.contains_iff_mem.mpr (List.mem_filter.mpr ⟨hiA, List.contains_iff_mem.mpr hB'⟩)
      rw [hc] at hiC
      exact Bool.noConfusion hiC
    exact ⟨i, ⟨hiA, by simpa using hnB⟩, hk⟩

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

/-- **H35 An event made on top of a version is after all of it.** If an event follows the newest events of a valid
version `S` (every head of `S` is among its parents) and is deeper than each of its parents, then it is deeper than
every event of `S`, later than every one in the order, and every one is in its past. These are the conditions that
the laws about a new event ask for (H8, H15, H18, H20, H23 to H27, H30), so they hold for every event a device makes
as the design says: on top of what the view shows, one deeper than its deepest parent. -/
theorem on_top {S : List Id} (hV : Valid U S) {c : Id} (hp : ∀ h ∈ heads U S, h ∈ (U c).parents)
    (hdp : ∀ p ∈ (U c).parents, (U p).depth < (U c).depth) :
    (∀ i ∈ S, (U i).depth < (U c).depth) ∧ (∀ i ∈ S, before U i c) ∧ (∀ i ∈ S, Anc U i c) := by
  have key : ∀ i ∈ S, (U i).depth < (U c).depth ∧ Anc U i c := by
    intro i hi
    obtain ⟨h, hh, hih⟩ := below_head U hV i hi
    have hpar : h ∈ (U c).parents := hp h hh
    have hdep : h ∈ deps U c := List.mem_append.mpr (Or.inr hpar)
    have hhS : h ∈ S := (List.mem_filter.mp hh).1
    rcases hih with e | a
    · subst e; exact ⟨hdp _ hpar, Anc.base hdep⟩
    · exact ⟨Nat.lt_trans (anc_in U hV a hhS).2 (hdp _ hpar), Anc.step a hdep⟩
  exact ⟨fun i hi => (key i hi).1, fun i hi => before_of_depth U (key i hi).1, fun i hi => (key i hi).2⟩

/-! ## The steps the app computes -/

/-- **H20 The computed going back is exact for every register.** Over every register that an event of either
version writes, the change of `restoreWrites` makes the whole scene read as `V`. -/
theorem restore_plan_exact {S V : List Id} (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hd : ∀ i ∈ S, (U i).depth < (U c).depth)
    (hb : WritesAs U c (restoreWrites U S V (keysOf U S ++ keysOf U V))) (k : Key) :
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

/-- A register is flagged when one of its tips gives another value than the one shown: it was written apart and
the writes disagree. Tips that agree need no word. -/
def flagged (S : List Id) (k : Key) : Bool := (tips U S k).any (fun c => writeAt U c k != value U S k)

/-- **H40 A flag means a disagreement.** A register is not flagged exactly when every one of its tips wrote the
value that is shown. -/
theorem flagged_false_iff {S : List Id} (hV : Valid U S) {k : Key} :
    flagged U S k = false ↔ ∀ c, Tip U S k c → writeAt U c k = value U S k := by
  simp only [flagged, List.any_eq_false, bne_iff_ne, ne_eq, Decidable.not_not]
  constructor
  · intro h c hc; exact h c ((mem_tips U hV).mpr hc)
  · intro h c hc; exact h c ((mem_tips U hV).mp hc)

/-! ## The other answers: well formed, taking in with care, an agent going back -/

/-- A proposal is well formed when it writes something, writes no register twice, says for every register it
writes what its author saw there (a write reads what it overwrites, so each register written is among the reads),
and names as its base a version its view has had: a valid set of events that the view holds. -/
def wellFormed (S B : List Id) (rs ws : List (Key × Val)) : Bool :=
  !ws.isEmpty && decide ((ws.map Prod.fst).Nodup) && ws.all (fun w => (rs.map Prod.fst).contains w.1) &&
    validB U B && B.all (fun i => S.contains i)

theorem wellFormed_iff {S B : List Id} {rs ws : List (Key × Val)} :
    wellFormed U S B rs ws = true ↔
      ws ≠ [] ∧ (ws.map Prod.fst).Nodup ∧ (∀ w ∈ ws, w.1 ∈ rs.map Prod.fst) ∧ Valid U B ∧ ∀ i ∈ B, i ∈ S := by
  simp only [wellFormed, Bool.and_eq_true, Bool.not_eq_true', List.isEmpty_eq_false_iff, decide_eq_true_eq,
    validB_iff, List.all_eq_true, List.contains_iff_mem, and_assoc]

/-- What a proposal that is granted writes: each register that it gives another value than its author saw there. A
value that is there already is no change, so no press of Undo finds a step that changed nothing. -/
def newWrites (rs ws : List (Key × Val)) : List (Key × Val) := ws.filter (fun w => !rs.contains w)

/-- The device's answer to a proposal to a view that is at `S` now, which says it read `rs` and writes `ws`. It
is decided by what it read alone. The base `B` it names is only checked to be a version of the view: the answer
says what was touched since then (`touchedSince`), and no value is taken from it. -/
def decideProposal (allowed closed : Bool) (S B : List Id) (rs ws : List (Key × Val)) : Verdict :=
  match verdict (read U) (wellFormed U S B rs ws) allowed closed S rs with
  | .lands => if newWrites rs ws = [] then .unchanged else .lands
  | refused => refused

/-- **H42 Nothing is overwritten unseen.** A proposal lands exactly when it is well formed, its author may write in
the view now, the view is open, everything it read still reads as the value it recorded, and it asks for a value
that is not there already. -/
theorem decideProposal_lands {allowed closed : Bool} {S B : List Id} {rs ws : List (Key × Val)} :
    decideProposal U allowed closed S B rs ws = .lands ↔
      wellFormed U S B rs ws = true ∧ allowed = true ∧ closed = false ∧ (∀ p ∈ rs, read U S p.1 = p.2) ∧
        newWrites rs ws ≠ [] := by
  unfold decideProposal
  constructor
  · intro h
    split at h
    · rename_i hv
      obtain ⟨a, b, c, d⟩ := verdict_lands.mp hv
      refine ⟨a, b, c, d, ?_⟩
      intro hn
      simp [hn] at h
    · rename_i hv
      exact absurd h hv
  · rintro ⟨a, b, c, d, e⟩
    rw [verdict_lands.mpr ⟨a, b, c, d⟩]
    simp [e]

/-- **H42** When a proposal lands, every register it writes reads, in the view it lands on, as a value its author
recorded for it. So a value that somebody changed after the author read it is never replaced: the proposal says
what it saw there, and that is compared like every other read. A proposal that leaves it out is malformed. -/
theorem proposal_writes_seen {allowed closed : Bool} {S B : List Id} {rs ws : List (Key × Val)}
    (h : decideProposal U allowed closed S B rs ws = .lands) {w : Key × Val} (hw : w ∈ ws) :
    (w.1, read U S w.1) ∈ rs := by
  obtain ⟨hf, _, _, hr, _⟩ := (decideProposal_lands U).mp h
  obtain ⟨_, _, hin, _, _⟩ := (wellFormed_iff U).mp hf
  obtain ⟨q, hq, hk⟩ := List.mem_map.mp (hin w hw)
  have hv := hr q hq
  rw [hk] at hv
  have hqe : q = (w.1, read U S w.1) := by
    cases q with
    | mk a b =>
      simp only at hk hv
      subst hk
      subst hv
      rfl
  rw [← hqe]
  exact hq

/-- **H42** The base decides nothing. Two proposals that differ only in the version they name as base, each a
version of the view, get the same answer. -/
theorem decideProposal_base {allowed closed : Bool} {S B B' : List Id} {rs ws : List (Key × Val)}
    (hB : wellFormed U S B rs ws = true) (hB' : wellFormed U S B' rs ws = true) :
    decideProposal U allowed closed S B rs ws = decideProposal U allowed closed S B' rs ws := by
  unfold decideProposal
  rw [hB, hB']

/-- **H42** A proposal is refused as out of date only with the things it read that really read differently now,
and there is at least one. -/
theorem decideProposal_outOfDate {allowed closed : Bool} {S B : List Id} {rs ws : List (Key × Val)}
    {changed : List Key} (h : decideProposal U allowed closed S B rs ws = .outOfDate changed) :
    changed ≠ [] ∧ ∀ k, k ∈ changed ↔ ∃ v, (k, v) ∈ rs ∧ read U S k ≠ v := by
  unfold decideProposal at h
  split at h
  · split at h <;> cases h
  · exact verdict_outOfDate h

theorem lookup_newWrites (rs ws : List (Key × Val)) (hn : (ws.map Prod.fst).Nodup) (k : Key) :
    (newWrites rs ws).lookup k = (ws.lookup k).filter (fun v => !rs.contains (k, v)) := by
  induction ws with
  | nil => rfl
  | cons w ws ih =>
    obtain ⟨j, v⟩ := w
    simp only [List.map_cons, List.nodup_cons] at hn
    have ih := ih hn.2
    have hcons : newWrites rs ((j, v) :: ws) =
        if rs.contains (j, v) = true then newWrites rs ws else (j, v) :: newWrites rs ws := by
      unfold newWrites
      rw [List.filter_cons]
      cases rs.contains (j, v) <;> rfl
    rw [hcons]
    by_cases hj : k = j
    · subst hj
      have hnone : ws.lookup k = none := by
        cases hl : ws.lookup k with
        | none => rfl
        | some x => exact absurd (mem_keys_of_lookup hl) hn.1
      rw [hnone] at ih
      cases hc : rs.contains (k, v)
      · simp only [Bool.false_eq_true, ↓reduceIte, List.lookup_cons, beq_self_eq_true, Option.filter, hc,
          Bool.not_false]
      · simp only [↓reduceIte, ih, List.lookup_cons, beq_self_eq_true, Option.filter, hc, Bool.not_true,
          Bool.false_eq_true]
    · have hb : (k == j) = false := by simpa using hj
      cases hc : rs.contains (j, v)
      · simp only [Bool.false_eq_true, ↓reduceIte, List.lookup_cons, hb, ih]
      · simp only [↓reduceIte, List.lookup_cons, hb, ih]

/-- **H45 A value that is there already is no change.** When a proposal is granted, one change on top of the view that
writes only `newWrites` makes every register the proposal names read as it asked, and every other register reads as
before. So what is left out is missed by nobody. -/
theorem newWrites_exact {S B : List Id} {rs ws : List (Key × Val)} (hf : wellFormed U S B rs ws = true)
    (hr : ∀ p ∈ rs, read U S p.1 = p.2) (hC : Closed U S) {c : Id} (hc : c ∉ S)
    (hd : ∀ i ∈ S, (U i).depth < (U c).depth) (hb : WritesAs U c (newWrites rs ws)) (k : Key) :
    read U (c :: S) k = (ws.lookup k).getD (read U S k) := by
  obtain ⟨_, hn, _, _, _⟩ := (wellFormed_iff U).mp hf
  rw [read_after_change U hC hc hb.1 hd k, hb.2 k, lookup_newWrites rs ws hn k]
  cases hl : ws.lookup k with
  | none => rfl
  | some v =>
    by_cases hm : (k, v) ∈ rs
    · simp [Option.filter, hm, hr (k, v) hm]
    · simp [Option.filter, hm]

/-- **H45** And the answer is "unchanged" exactly when the proposal is granted and everything it asks for is there. -/
theorem decideProposal_unchanged {allowed closed : Bool} {S B : List Id} {rs ws : List (Key × Val)} :
    decideProposal U allowed closed S B rs ws = .unchanged ↔
      wellFormed U S B rs ws = true ∧ allowed = true ∧ closed = false ∧ (∀ p ∈ rs, read U S p.1 = p.2) ∧
        ∀ w ∈ ws, w ∈ rs := by
  have he : newWrites rs ws = [] ↔ ∀ w ∈ ws, w ∈ rs := by
    simp [newWrites, List.filter_eq_nil_iff]
  unfold decideProposal
  rw [← he]
  constructor
  · intro h
    split at h
    · rename_i hv
      obtain ⟨a, b, c, d⟩ := verdict_lands.mp hv
      refine ⟨a, b, c, d, ?_⟩
      apply Classical.byContradiction
      intro hn
      simp [hn] at h
    · exfalso
      unfold verdict at h
      repeat' split at h
      all_goals cases h
  · rintro ⟨a, b, c, d, e⟩
    rw [verdict_lands.mpr ⟨a, b, c, d⟩]
    simp [e]

/-- The answer to taking an alternative in with care. Malformed when the ask could never be right, whoever made
it: `formed` is false for taking the main view in.
Then refused when its author may not, then when the target view is closed, then when care finds a conflict, with
the registers. Otherwise it lands, as one change with the writes `ws`; when there is nothing to write, no event is
made and the answer says so. The order is the one of `verdict`. -/
def careVerdict (formed allowed closed : Bool) (conflicts : List Key) (ws : List (Key × Val)) : Verdict :=
  if formed = false then .malformed
  else if allowed = false then .notAllowed
  else if closed = true then .closed
  else if conflicts.isEmpty = false then .conflict conflicts
  else if ws.isEmpty = true then .unchanged
  else .lands

/-- **H38** The answers of taking in come in the order of `verdict`: malformed whatever else holds, then not
allowed, then closed, and only then a conflict, with exactly the registers care found. -/
theorem careVerdict_order {formed allowed closed : Bool} {conflicts : List Key} {ws : List (Key × Val)} :
    (formed = false → careVerdict formed allowed closed conflicts ws = .malformed) ∧
    (formed = true → allowed = false → careVerdict formed allowed closed conflicts ws = .notAllowed) ∧
    (formed = true → allowed = true → closed = true → careVerdict formed allowed closed conflicts ws = .closed) ∧
    (formed = true → allowed = true → closed = false → conflicts ≠ [] →
      careVerdict formed allowed closed conflicts ws = .conflict conflicts) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro h; simp [careVerdict, h]
  · intro h1 h2; simp [careVerdict, h1, h2]
  · intro h1 h2 h3; simp [careVerdict, h1, h2, h3]
  · intro h1 h2 h3 h4
    cases conflicts with
    | nil => exact absurd rfl h4
    | cons a t => simp [careVerdict, h1, h2, h3]

/-- **H38 With care, it lands exactly when nothing conflicts** and there is something to write. -/
theorem careVerdict_lands {formed allowed closed : Bool} {conflicts : List Key} {ws : List (Key × Val)} :
    careVerdict formed allowed closed conflicts ws = .lands ↔
      formed = true ∧ allowed = true ∧ closed = false ∧ conflicts = [] ∧ ws ≠ [] := by
  unfold careVerdict
  cases formed <;> cases allowed <;> cases closed <;> cases conflicts <;> cases ws <;> simp

/-- **H38** No event is made exactly when it was allowed, nothing conflicts and there is nothing to write. -/
theorem careVerdict_unchanged {formed allowed closed : Bool} {conflicts : List Key} {ws : List (Key × Val)} :
    careVerdict formed allowed closed conflicts ws = .unchanged ↔
      formed = true ∧ allowed = true ∧ closed = false ∧ conflicts = [] ∧ ws = [] := by
  unfold careVerdict
  cases formed <;> cases allowed <;> cases closed <;> cases conflicts <;> cases ws <;> simp

/-- **H38** A refusal for a conflict names exactly the registers care found, and there is at least one. -/
theorem careVerdict_conflict {formed allowed closed : Bool} {conflicts registers : List Key}
    {ws : List (Key × Val)} (h : careVerdict formed allowed closed conflicts ws = .conflict registers) :
    registers = conflicts ∧ conflicts ≠ [] := by
  unfold careVerdict at h
  cases formed with
  | false => simp at h
  | true =>
    cases allowed with
    | false => simp at h
    | true =>
      cases closed with
      | true => simp at h
      | false =>
        cases conflicts with
        | nil => cases ws <;> simp at h
        | cons x xs =>
          simp at h
          exact ⟨h.symm, by simp⟩

/-- The writes of going back from `S` to `V`, over every register that `S` writes. For a version `V` that `S`
holds, these are all the registers that can read differently. -/
def backWrites (S V : List Id) : List (Key × Val) := restoreWrites U S V (dedup (keysOf U S))

/-- Whether an agent's going back names what it could mean: `V`, where it goes back to, and `B`, the version its
author names as seen, are each a version of this same view: a valid set of events that the view, at `S`, holds. -/
def backFormed (S B V : List Id) : Bool :=
  (validB U V && V.all (fun i => S.contains i)) && (validB U B && B.all (fun i => S.contains i))

/-- The answer to an agent's going back to version `V` in a view that is at `S`, when the agent names `B` as the
version it has seen. Malformed unless `V` and `B` are versions of this same view. Then rights and closing. Then
out of date, with what was touched since, when the view holds an event beyond `B`. Then it lands as one change,
or makes no event when the view already reads as `V`. The device cannot know what an agent has seen: the law is
about the version the agent names, and its runtime names one of which it has shown the agent everything. -/
def backVerdict (allowed closed : Bool) (S B V : List Id) : Verdict :=
  if backFormed U S B V = false then .malformed
  else if allowed = false then .notAllowed
  else if closed = true then .closed
  else if S.all (fun i => B.contains i) = false then .outOfDate (touchedSince U S B)
  else if (backWrites U S V).isEmpty = true then .unchanged
  else .lands

/-- **H38** The answers of an agent's going back come in the order of `verdict`: malformed whatever else holds,
then not allowed, then closed, and only then out of date, with what was touched since the base. -/
theorem backVerdict_order {allowed closed : Bool} {S B V : List Id} :
    (backFormed U S B V = false → backVerdict U allowed closed S B V = .malformed) ∧
    (backFormed U S B V = true → allowed = false → backVerdict U allowed closed S B V = .notAllowed) ∧
    (backFormed U S B V = true → allowed = true → closed = true → backVerdict U allowed closed S B V = .closed) ∧
    (backFormed U S B V = true → allowed = true → closed = false → S.all (fun i => B.contains i) = false →
      backVerdict U allowed closed S B V = .outOfDate (touchedSince U S B)) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro h; simp [backVerdict, h]
  · intro h1 h2; simp [backVerdict, h1, h2]
  · intro h1 h2 h3; simp [backVerdict, h1, h2, h3]
  · intro h1 h2 h3 h4
    unfold backVerdict
    rw [h1, h2, h3, h4]
    rfl

/-- What every answer of an agent's going back other than a refusal means: the version it goes back to and the
version it names as seen are each one the view has had, it may write there now, the view is open, and the view
holds no event beyond the version named as seen. -/
def BackMay (allowed closed : Bool) (S B V : List Id) : Prop :=
  (Valid U V ∧ ∀ i ∈ V, i ∈ S) ∧ (Valid U B ∧ ∀ i ∈ B, i ∈ S) ∧ allowed = true ∧ closed = false ∧ ∀ i ∈ S, i ∈ B

theorem backVerdict_cases {allowed closed : Bool} {S B V : List Id} :
    (backVerdict U allowed closed S B V = .lands ↔ BackMay U allowed closed S B V ∧ backWrites U S V ≠ []) ∧
    (backVerdict U allowed closed S B V = .unchanged ↔ BackMay U allowed closed S B V ∧ backWrites U S V = [])
    := by
  have hVb : backFormed U S B V = true ↔ (Valid U V ∧ ∀ i ∈ V, i ∈ S) ∧ (Valid U B ∧ ∀ i ∈ B, i ∈ S) := by
    simp only [backFormed, Bool.and_eq_true, validB_iff, List.all_eq_true, List.contains_iff_mem]
  have hSb : S.all (fun i => B.contains i) = true ↔ ∀ i ∈ S, i ∈ B := by
    simp only [List.all_eq_true, List.contains_iff_mem]
  unfold backVerdict BackMay
  cases hV : backFormed U S B V with
  | false =>
    have hno : ¬ ((Valid U V ∧ ∀ i ∈ V, i ∈ S) ∧ (Valid U B ∧ ∀ i ∈ B, i ∈ S)) := fun h => by
      rw [hVb.mpr h] at hV
      cases hV
    constructor
    · constructor
      · intro h; simp at h
      · intro h; exact absurd ⟨h.1.1, h.1.2.1⟩ hno
    · constructor
      · intro h; simp at h
      · intro h; exact absurd ⟨h.1.1, h.1.2.1⟩ hno
  | true =>
    have hVV := hVb.mp hV
    cases allowed with
    | false =>
      constructor
      · constructor
        · intro h; simp at h
        · intro h; exact absurd h.1.2.2.1 (by simp)
      · constructor
        · intro h; simp at h
        · intro h; exact absurd h.1.2.2.1 (by simp)
    | true =>
      cases closed with
      | true =>
        constructor
        · constructor
          · intro h; simp at h
          · intro h; exact absurd h.1.2.2.2.1 (by simp)
        · constructor
          · intro h; simp at h
          · intro h; exact absurd h.1.2.2.2.1 (by simp)
      | false =>
        cases hall : S.all (fun i => B.contains i) with
        | false =>
          have hno : ¬ ∀ i ∈ S, i ∈ B := fun h => by
            rw [hSb.mpr h] at hall
            cases hall
          constructor
          · constructor
            · intro h; simp at h
            · intro h; exact absurd h.1.2.2.2.2 hno
          · constructor
            · intro h; simp at h
            · intro h; exact absurd h.1.2.2.2.2 hno
        | true =>
          have hsub := hSb.mp hall
          have hmay : (Valid U V ∧ ∀ i ∈ V, i ∈ S) ∧ (Valid U B ∧ ∀ i ∈ B, i ∈ S) ∧ true = true ∧
              false = false ∧ ∀ i ∈ S, i ∈ B :=
            ⟨hVV.1, hVV.2, rfl, rfl, hsub⟩
          cases hw : backWrites U S V with
          | nil =>
            constructor
            · constructor
              · intro h; simp at h
              · intro h; exact absurd rfl h.2
            · constructor
              · intro _; exact ⟨hmay, rfl⟩
              · intro _; simp
          | cons x xs =>
            constructor
            · constructor
              · intro _; exact ⟨hmay, by simp⟩
              · intro _; simp
            · constructor
              · intro h; simp at h
              · intro h; simp at h

/-- **H38 An agent goes back only within its view, and only from the version it names as seen.** Its going back
lands exactly when the version it goes back to and the version it names as seen are each one the view has had, it
may write there now, the view is open, the view holds no event beyond the version named as seen, and some
register reads differently there. -/
theorem backVerdict_lands {allowed closed : Bool} {S B V : List Id} :
    backVerdict U allowed closed S B V = .lands ↔ BackMay U allowed closed S B V ∧ backWrites U S V ≠ [] :=
  (backVerdict_cases U).1

/-- **H38** It makes no event exactly when all of that holds and the view already reads as the version named. -/
theorem backVerdict_unchanged {allowed closed : Bool} {S B V : List Id} :
    backVerdict U allowed closed S B V = .unchanged ↔ BackMay U allowed closed S B V ∧ backWrites U S V = [] :=
  (backVerdict_cases U).2

/-- **H38** When an agent's going back lands, the view reads exactly as in the version its author named as seen,
in every register. -/
theorem back_lands_on_seen {allowed closed : Bool} {S B V : List Id}
    (h : backVerdict U allowed closed S B V = .lands) (k : Key) :
    read U S k = read U B k := by
  have hall := ((backVerdict_lands U).mp h).1
  have : value U S k = value U B k := value_ext U (fun i => ⟨hall.2.2.2.2 i, hall.2.1.2 i⟩) k
  simp [read, this]

/-- **H38** With no event made, the view already reads as the version named, in every register. -/
theorem back_unchanged_reads {allowed closed : Bool} {S B V : List Id}
    (h : backVerdict U allowed closed S B V = .unchanged) (k : Key) : read U S k = read U V k := by
  obtain ⟨hm, hw⟩ := (backVerdict_unchanged U).mp h
  apply Classical.byContradiction
  intro hne
  have hk : k ∈ keysOf U S := by
    apply Classical.byContradiction
    intro hnk
    have hnV : k ∉ keysOf U V := by
      intro hkV
      simp only [keysOf, List.mem_flatMap] at hkV hnk
      obtain ⟨i, hi, hik⟩ := hkV
      exact hnk ⟨i, hm.1.2 i hi, hik⟩
    exact hne ((read_unwritten U hnk).trans (read_unwritten U hnV).symm)
  have : (k, read U V k) ∈ backWrites U S V := by
    simp only [backWrites, restoreWrites, List.mem_map, List.mem_filter, mem_dedup, bne_iff_ne, ne_eq]
    exact ⟨k, ⟨hk, hne⟩, rfl⟩
  rw [hw] at this
  simp at this

/-! ## Steps are named by the device -/

/-- The step the device gives a change of `request` that lands on top of `S`: the step of the newest event of `S`
when that event is a change of the same request and every other event of `S` came before it, and the unused name
`fresh` otherwise. So the changes of one request share a step exactly while nothing else lands between them, and
the device needs to remember nothing to name a step. On one device the newest event always has every other one
behind it. Where events arrive, one that was made beside the newest has not, and then a new step begins. -/
def stepFor (S : List Id) (request fresh : Nat) : Nat :=
  match top U S with
  | some n =>
    if isChange U n && (U n).origin.request == request && (heads U S).all (· == n) then (U n).origin.step else fresh
  | none => fresh

/-- The steps of `S` are unbroken runs: between two events of one step, in the order, every event of `S` belongs
to that step. -/
def Runs (S : List Id) : Prop :=
  ∀ a ∈ S, ∀ b ∈ S, (U a).origin.step = (U b).origin.step →
    ∀ x ∈ S, before U a x → before U x b → (U x).origin.step = (U a).origin.step

theorem runs_nil : Runs U [] := by
  intro a ha; simp at ha

/-- **H39 A step is an unbroken run.** If the steps of `S` are unbroken, the new event is later than every event
of `S`, and it carries the step that `stepFor` gives, with a fresh name that no event of `S` carries, then the
steps are unbroken afterwards too. So on one device, whatever lands in between, Undo's step is the newest run of
changes and never part of an older one. -/
theorem runs_cons {S : List Id} (hR : Runs U S) {c : Id} {request fresh : Nat} (hnew : ∀ i ∈ S, before U i c)
    (hf : ∀ i ∈ S, (U i).origin.step ≠ fresh) (hs : (U c).origin.step = stepFor U S request fresh) :
    Runs U (c :: S) := by
  intro a ha b hb hab x hx hax hxb
  rcases List.mem_cons.mp hx with hxc | hxS
  · -- nothing of `S` is after the new event
    subst hxc
    rcases List.mem_cons.mp hb with hbc | hbS
    · subst hbc; exact absurd hxb (before_irrefl U _)
    · exact absurd hxb (before_asymm U (hnew b hbS))
  · rcases List.mem_cons.mp ha with hac | haS
    · subst hac; exact absurd hax (before_asymm U (hnew x hxS))
    · rcases List.mem_cons.mp hb with hbc | hbS
      · subst hbc
        -- `a` shares the new event's step, so the new event joined the step of the newest event of `S`
        unfold stepFor at hs
        cases ht : top U S with
        | none => rw [ht] at hs; exact absurd (hab.trans hs) (hf a haS)
        | some n =>
          rw [ht] at hs
          simp only at hs
          cases hj : (isChange U n && (U n).origin.request == request && (heads U S).all (· == n)) with
          | true =>
            simp only [hj, ↓reduceIte] at hs
            have hn := top_isTop U ht
            rcases hn.2 x hxS with e | e
            · rw [e, ← hs, hab]
            · exact hR a haS n hn.1 (hab.trans hs) x hxS hax e
          | false =>
            simp only [hj, Bool.false_eq_true, ↓reduceIte] at hs
            exact absurd (hab.trans hs) (hf a haS)
      · exact hR a haS b hbS hab x hxS hax hxb

/-- No step of `S` was made around another one: what follows one change of a step, and is followed by another, belongs
to that step. This asks what each event followed and never which of two is later, so devices agree on it. -/
def Whole (S : List Id) : Prop :=
  ∀ a ∈ S, ∀ b ∈ S, (U a).origin.step = (U b).origin.step →
    ∀ x ∈ S, Anc U a x → Anc U x b → (U x).origin.step = (U a).origin.step

theorem whole_nil : Whole U [] := by
  intro a ha; simp at ha

/-- **H46 A step is not made around another one.** A change that follows what a device holds, and carries the step
that `stepFor` gives there, keeps the steps whole, whatever has arrived. -/
theorem whole_cons {S : List Id} (hV : Valid U S) (hW : Whole U S) {c : Id} {request fresh : Nat} (hc : c ∉ S)
    (hp : ∀ p ∈ deps U c, p ∈ S) (hf : ∀ i ∈ S, (U i).origin.step ≠ fresh)
    (hs : (U c).origin.step = stepFor U S request fresh) : Whole U (c :: S) := by
  intro a ha b hb hab x hx hax hxb
  rcases List.mem_cons.mp hb with hbc | hbS
  · subst hbc
    rcases List.mem_cons.mp hx with hxc | hxS
    · rw [hxc, hab]
    · have haS : a ∈ S := anc_mem U hV.closed hax hxS
      unfold stepFor at hs
      cases ht : top U S with
      | none => rw [ht] at hs; exact absurd (hab.trans hs) (hf a haS)
      | some n =>
        rw [ht] at hs
        simp only at hs
        cases hj : (isChange U n && (U n).origin.request == request && (heads U S).all (· == n)) with
        | false =>
          simp only [hj, Bool.false_eq_true, ↓reduceIte] at hs
          exact absurd (hab.trans hs) (hf a haS)
        | true =>
          simp only [hj, ↓reduceIte] at hs
          simp only [Bool.and_eq_true, List.all_eq_true, beq_iff_eq] at hj
          have hn := (top_isTop U ht).1
          have below : ∀ p ∈ S, p = n ∨ Anc U p n := by
            intro p hpS
            obtain ⟨h, hh, hph⟩ := below_head U hV p hpS
            rw [hj.2 h hh] at hph
            exact hph
          have hxn : x = n ∨ Anc U x n := below x hxS
          rcases hxn with e | e
          · rw [e, ← hs, hab]
          · exact hW a haS n hn (hab.trans hs) x hxS hax e
  · have hxS : x ∈ S := anc_mem U hV.closed hxb hbS
    exact hW a (anc_mem U hV.closed hax hxS) b hbS hab x hxS hax hxb

/-- **H46, arrival.** Two devices whose steps are whole have whole steps when either takes in what the other has. -/
theorem whole_append {A B : List Id} (hA : Valid U A) (hB : Valid U B) (wA : Whole U A) (wB : Whole U B) :
    Whole U (A ++ B) := by
  intro a _ b hb hab x _ hax hxb
  rcases List.mem_append.mp hb with h | h
  · have hx := anc_mem U hA.closed hxb h
    exact wA a (anc_mem U hA.closed hax hx) b h hab x hx hax hxb
  · have hx := anc_mem U hB.closed hxb h
    exact wB a (anc_mem U hB.closed hax hx) b h hab x hx hax hxb

/-! ## Which step the Undo and Redo buttons pick

These are selection rules. Whatever they pick, H9–H21 say what the mark does. H23–H25 say that the two buttons
behave as a pair: Redo straight after Undo picks what Undo hid and returns the scene, and a new change turns Redo
off. -/

/-- The visible changes in scope. -/
def visibleInScope (S : List Id) (scope : Origin → Bool) : List Id :=
  (dedup S).filter (fun c => visible U S c && scope (U c).origin)

theorem mem_visibleInScope {S : List Id} {scope : Origin → Bool} {c : Id} :
    c ∈ visibleInScope U S scope ↔ visible U S c = true ∧ scope (U c).origin = true := by
  simp only [visibleInScope, List.mem_filter, mem_dedup, Bool.and_eq_true]
  constructor
  · intro h; exact h.2
  · intro h; exact ⟨((visible_iff U).mp h.1).1, h⟩

/-- The changes the Undo button hides: the visible changes in scope of the step of the newest one. A step is
named by its token alone, whoever made its changes. -/
def undoTargets (S : List Id) (scope : Origin → Bool) : List Id :=
  match top U (visibleInScope U S scope) with
  | none => []
  | some n => (visibleInScope U S scope).filter (fun c => (U c).origin.step == (U n).origin.step)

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

/-- The press that made mark `m` had seen every change in scope that counts now: each is in the mark's past. This
asks what the press followed and never which of two addresses is greater, so every device that holds the same
events answers alike. -/
def redoFresh (S : List Id) (scope : Origin → Bool) (m : Id) : Bool :=
  (visibleInScope U S scope).all (fun c => ancB U (U m).depth c m)

/-- The presses that Redo can take back: the hiding marks whose press had seen every change in scope that counts
now. -/
def freshMarks (S : List Id) (scope : Origin → Bool) : List Id :=
  (hidingMarks U S scope).filter (fun m => redoFresh U S scope m)

theorem mem_freshMarks {S : List Id} {scope : Origin → Bool} {m : Id} :
    m ∈ freshMarks U S scope ↔ m ∈ hidingMarks U S scope ∧ redoFresh U S scope m = true := by
  simp [freshMarks, List.mem_filter]

/-- The changes the Redo button shows again: what the newest of those presses hides. A new change in scope
therefore turns Redo off, wherever it was made. The order of two events is asked only to choose which of several
such presses is taken back first, never to say whether the button is on (`redo_on_iff`). -/
def redoTargets (S : List Id) (scope : Origin → Bool) : List Id :=
  match top U (freshMarks U S scope) with
  | none => []
  | some m => hiddenBy U S scope m

theorem redoTargets_hidden {S : List Id} {scope : Origin → Bool} {c : Id}
    (h : c ∈ redoTargets U S scope) : c ∈ S ∧ isChange U c = true ∧ undoLen U S c % 2 = 1 := by
  unfold redoTargets at h
  cases ht : top U (freshMarks U S scope) with
  | none => simp [ht] at h
  | some m =>
    simp only [ht] at h
    have h' := (hides_iff U).mp ((mem_hiddenBy U).mp h).1
    exact ⟨h'.2.1, h'.2.2.1, h'.2.2.2.2⟩

theorem redoTargets_nodup (S : List Id) (scope : Origin → Bool) : (redoTargets U S scope).Nodup := by
  unfold redoTargets
  cases ht : top U (freshMarks U S scope) with
  | none => simp
  | some m => exact List.Pairwise.filter _ (nodup_dedup _)

/-- **H41 Whether Redo is on does not ask which of two addresses is greater.** Redo picks something exactly when
some press that still hides a change in scope had seen every change in scope that counts now. Neither side of
that sentence compares two events, so every device that holds the same events has the button on or off alike,
whatever their addresses. -/
theorem redo_on_iff {S : List Id} {scope : Origin → Bool} :
    redoTargets U S scope ≠ [] ↔ ∃ m ∈ hidingMarks U S scope, redoFresh U S scope m = true := by
  unfold redoTargets
  constructor
  · intro h
    cases ht : top U (freshMarks U S scope) with
    | none => simp [ht] at h
    | some m => exact ⟨m, ((mem_freshMarks U).mp (top_isTop U ht).1).1, ((mem_freshMarks U).mp (top_isTop U ht).1).2⟩
  · rintro ⟨m, hm, hf⟩
    obtain ⟨n, hn⟩ := top_some_of_mem U ((mem_freshMarks U).mpr ⟨hm, hf⟩)
    simp only [hn]
    obtain ⟨_, t, ht⟩ := (mem_hidingMarks U).mp ((mem_freshMarks U).mp (top_isTop U hn).1).1
    intro h0
    rw [h0] at ht
    simp at ht

/-- **H23 Redo straight after Undo picks what Undo hid.** `m` is the mark an Undo press makes on top of `S`; it is
newer than everything in `S`, as any event made on top of `S` is. -/
theorem redo_after_undo {S : List Id} {scope : Origin → Bool} {m : Id}
    (hm : MarkFor U S m (undoTargets U S scope)) (hne : undoTargets U S scope ≠ [])
    (hnew : ∀ i ∈ S, before U i m) (hV : Valid U (m :: S)) (hpast : ∀ i ∈ S, Anc U i m) (c : Id) :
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
  have hfresh : redoFresh U (m :: S) scope m = true := by
    unfold redoFresh
    rw [List.all_eq_true]
    intro n hn
    have hn' := (visible_iff U).mp ((mem_visibleInScope U).mp hn).1
    rcases List.mem_cons.mp hn'.1 with e | e
    · subst e
      rw [hmark] at hn'
      exact absurd hn'.2.1 (by simp)
    · exact (ancB_iff U hV (by simp)).mpr (hpast n e)
  have htop : top U (freshMarks U (m :: S) scope) = some m := by
    apply top_eq_of_isTop
    refine ⟨(mem_freshMarks U).mpr ⟨hmem, hfresh⟩, ?_⟩
    intro x hx
    rcases List.mem_cons.mp ((mem_hidingMarks U).mp ((mem_freshMarks U).mp hx).1).1 with e | e
    · exact Or.inl e
    · exact Or.inr (hnew x e)
  unfold redoTargets
  simp only [htop]
  exact hhid c

/-- **H24 Undo then Redo returns the scene.** The two presses, each as the app makes it, leave every register
as it was. -/
theorem undo_redo_round_trip {S : List Id} {scope : Origin → Bool} {m1 m2 : Id}
    (h1 : MarkFor U S m1 (undoTargets U S scope)) (hne : undoTargets U S scope ≠ [])
    (hnew : ∀ i ∈ S, before U i m1) (hV : Valid U (m1 :: S)) (hpast : ∀ i ∈ S, Anc U i m1)
    (h2 : MarkFor U (m1 :: S) m2 (redoTargets U (m1 :: S) scope))
    (k : Key) : value U (m2 :: m1 :: S) k = value U S k := by
  have f1 := flips_mark U h1
  have f2 : Flips U ([m1] ++ S) [m2] (fun x => x ∈ undoTargets U S scope) :=
    flips_congr U (flips_mark U h2) (fun x => redo_after_undo U h1 hne hnew hV hpast x)
  exact flips_twice U f1 f2 k

/-- **H25 A new change turns Redo off.** After a change in scope that the device did not hold, whether it was made
here on top of `S` or arrives from another device, Redo picks nothing. -/
theorem change_clears_redo {S : List Id} {scope : Origin → Bool} {c : Id} (hC : Closed U S) (hc : c ∉ S)
    (hch : isChange U c = true) (hs : scope (U c).origin = true) :
    redoTargets U (c :: S) scope = [] := by
  apply Classical.byContradiction
  intro hne
  obtain ⟨m, hm, hf⟩ := (redo_on_iff U).mp hne
  obtain ⟨hmm, t, htm⟩ := (mem_hidingMarks U).mp hm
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
  unfold redoFresh at hf
  rw [List.all_eq_true] at hf
  exact hc (anc_mem U hC (ancB_sound U (hf c hcv)) hmS)

/-! ## What the person's hand is on

A draft is the person's unfinished edit: registers of the view on their screen that show a value which is not an
event yet. While it lasts, an ask of an assistant that would read or write one of those registers in that view is
not decided against the view. It is answered `held`, with the registers. That is another answer than out of date:
nothing the assistant read has changed, so looking again would show it the same, and what it should do is wait for
the view's next version. No model need run for that.

`touched` is all that the ask would read or write. For a proposal that is what it read, which holds what it writes
(`wellFormed`). For taking an alternative in it is, in the target, what the alternative changed and what it was
worked out from (`adoptDepends`). For what concerns a whole view (going back in it, closing it, taking it in as
the source) it is every register, so any hand in the view holds it. -/

/-- The registers of `touched` that the hand is on. -/
def underHand (hand touched : List Key) : List Key := touched.filter (fun k => hand.contains k)

theorem mem_underHand {hand touched : List Key} {k : Key} :
    k ∈ underHand hand touched ↔ k ∈ touched ∧ k ∈ hand := by
  simp [underHand, List.mem_filter]

theorem underHand_nil {hand touched : List Key} :
    underHand hand touched = [] ↔ ∀ k ∈ touched, k ∉ hand := by
  constructor
  · intro he k hk hh
    have hm : k ∈ underHand hand touched := mem_underHand.mpr ⟨hk, hh⟩
    rw [he] at hm
    cases hm
  · intro h
    apply List.filter_eq_nil_iff.mpr
    intro k hk
    simpa using h k hk

/-- The device's answer while the person's hand is on `hand`, to an ask that would read or write `touched` and
would be answered `v` without the hand. What does not depend on the values in the view is said first, as ever. -/
def withHand (hand touched : List Key) (v : Verdict) : Verdict :=
  match v with
  | .malformed => .malformed
  | .notAllowed => .notAllowed
  | .closed => .closed
  | v => if underHand hand touched = [] then v else .held (underHand hand touched)

/-- **H43 Nothing lands under the hand.** An ask that makes an event, or that ends without one because nothing
needed writing, touches no register the person's hand is on. -/
theorem withHand_lands {hand touched : List Key} {v : Verdict}
    (h : withHand hand touched v = .lands ∨ withHand hand touched v = .unchanged) :
    (v = .lands ∨ v = .unchanged) ∧ ∀ k ∈ touched, k ∉ hand := by
  by_cases he : underHand hand touched = []
  · refine ⟨?_, underHand_nil.mp he⟩
    cases v <;> simp [withHand, he] at h ⊢
  · exfalso
    cases v <;> simp [withHand, he] at h

/-- **H43** With no hand on anything it touches, an ask gets the answer it would get anyway. So a draft holds up
only what touches it, and with no draft nothing changes. -/
theorem withHand_apart {hand touched : List Key} {v : Verdict} (h : ∀ k ∈ touched, k ∉ hand) :
    withHand hand touched v = v := by
  have he := underHand_nil.mpr h
  cases v <;> simp [withHand, he]

/-- **H43** The answer `held` names exactly the registers the ask touches that the hand is on, and there is at
least one. It is given only where the ask would otherwise have been decided against the view: an ask that could
never be right, one whose author may not write there and one of a closed view get the answer they would get with
no hand anywhere. -/
theorem withHand_held {hand touched ks : List Key} {v : Verdict} (hv : ∀ r, v ≠ .held r)
    (h : withHand hand touched v = .held ks) :
    ks = underHand hand touched ∧ ks ≠ [] ∧ v ≠ .malformed ∧ v ≠ .notAllowed ∧ v ≠ .closed := by
  by_cases he : underHand hand touched = []
  · cases v with
    | held r => exact absurd rfl (hv r)
    | _ => simp [withHand, he] at h
  · cases v <;> simp [withHand, he] at h <;> (subst h; exact ⟨rfl, he, by simp, by simp, by simp⟩)

/-- **H43** The hand comes before what is compared: an ask that touches a register under the hand is answered
`held` whether or not something it read has changed. Its author waits until the hand lifts and asks again, and
learns then whether anything it read has changed. -/
theorem withHand_first {hand touched : List Key} {v : Verdict} (hne : underHand hand touched ≠ [])
    (h1 : v ≠ .malformed) (h2 : v ≠ .notAllowed) (h3 : v ≠ .closed) :
    withHand hand touched v = .held (underHand hand touched) := by
  cases v <;> simp [withHand, hne] at h1 h2 h3 ⊢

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
#print axioms Scene.mem_dedup
#print axioms Scene.nodup_dedup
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
#print axioms Scene.anc_mem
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
#print axioms Scene.markFor_of_body
#print axioms Scene.markFor_congr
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
#print axioms Scene.writesAs_of_body
#print axioms Scene.restore_exact
#print axioms Scene.restoreWrites_differ
#print axioms Scene.restore_reads_carry
#print axioms Scene.read_unwritten
#print axioms Scene.adopt_exact
#print axioms Scene.adopt_careful_keeps
#print axioms Scene.adopt_careful_fresh
#print axioms Scene.adopt_careful_surroundings
#print axioms Scene.mem_readsSince
#print axioms Scene.reads_carry
#print axioms Scene.adopt_reads_winner
#print axioms Scene.adopt_careful_winner
#print axioms Scene.adopt_reads_carry
#print axioms Scene.adopt_keys_cover
#print axioms Scene.staleReads_nil
#print axioms Scene.verdict_lands
#print axioms Scene.verdict_outOfDate
#print axioms Scene.verdict_order
#print axioms Scene.landed_reads_hold
#print axioms Scene.mem_changedSince
#print axioms Scene.mem_viewVersion
#print axioms Scene.view_converges
#print axioms Scene.view_valid
#print axioms Scene.no_silent_change
#print axioms Scene.mem_touched
#print axioms Scene.changed_sub_touched
#print axioms Scene.changed_sub_touched_either
#print axioms Scene.winner_tip
#print axioms Scene.resolve
#print axioms Scene.depth_bound
#print axioms Scene.not_head
#print axioms Scene.below_head
#print axioms Scene.heads_name_version
#print axioms Scene.on_top
#print axioms Scene.restore_plan_exact
#print axioms Scene.undo_plan_keeps
#print axioms Scene.validB_iff
#print axioms Scene.mem_tips
#print axioms Scene.flagged_false_iff
#print axioms Scene.wellFormed_iff
#print axioms Scene.decideProposal_lands
#print axioms Scene.proposal_writes_seen
#print axioms Scene.decideProposal_base
#print axioms Scene.decideProposal_outOfDate
#print axioms Scene.lookup_newWrites
#print axioms Scene.newWrites_exact
#print axioms Scene.decideProposal_unchanged
#print axioms Scene.careVerdict_order
#print axioms Scene.careVerdict_lands
#print axioms Scene.careVerdict_unchanged
#print axioms Scene.careVerdict_conflict
#print axioms Scene.backVerdict_order
#print axioms Scene.backVerdict_cases
#print axioms Scene.backVerdict_lands
#print axioms Scene.backVerdict_unchanged
#print axioms Scene.back_lands_on_seen
#print axioms Scene.back_unchanged_reads
#print axioms Scene.runs_nil
#print axioms Scene.runs_cons
#print axioms Scene.whole_nil
#print axioms Scene.whole_cons
#print axioms Scene.whole_append
#print axioms Scene.mem_visibleInScope
#print axioms Scene.undoTargets_sub
#print axioms Scene.undoTargets_visible
#print axioms Scene.undoTargets_nodup
#print axioms Scene.hides_iff
#print axioms Scene.mem_hiddenBy
#print axioms Scene.mem_hidingMarks
#print axioms Scene.mem_freshMarks
#print axioms Scene.redoTargets_hidden
#print axioms Scene.redoTargets_nodup
#print axioms Scene.redo_on_iff
#print axioms Scene.redo_after_undo
#print axioms Scene.undo_redo_round_trip
#print axioms Scene.change_clears_redo
#print axioms Scene.mem_underHand
#print axioms Scene.underHand_nil
#print axioms Scene.withHand_lands
#print axioms Scene.withHand_apart
#print axioms Scene.withHand_held
#print axioms Scene.withHand_first
