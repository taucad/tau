import Balance
import Combine
/-!
# Signals: numbers that change, and parts that begin

A number in a law may change: with the time, with what a person or a device gives, with the value or the rate of a
measure, or with the effort of another element. A part may begin at a time, as matter that is laid down later does, and end at one,
as what holds a print until it is taken off does.
A model with signals is, at each moment, a model with numbers made of the parts that are there, so everything that
holds for a model at a moment holds for it. What a signal brings in counts as coming from outside.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

/-- A signal. -/
inductive Signal (K : Type) (G : Type)
  | steady (c : K)
  | clock (f : K → K)
  | live (k : Nat)
  | value (m : Measure K G)
  | rate (m : Measure K G)
  | effort (id : Nat) (component : Nat)
  | plus (a b : Signal K G)
  | times (a b : Signal K G)
  | curve (f : K → K) (s : Signal K G)

/-- What comes from outside at a moment: the time, and what each person or device gives. -/
structure Outside (K : Type) where
  time : K
  live : Nat → K

/-- **Every signal has a value at every moment.** -/
def Signal.now (n : Nat) (μ : Moment K G) (o : Outside K) : Signal K G → K
  | .steady c => c
  | .clock f => f o.time
  | .live k => o.live k
  | .value m => m.val μ.see
  | .rate m => m.rate n μ.see μ.v
  | .effort id component => μ.eff id component
  | .plus a b => a.now n μ o + b.now n μ o
  | .times a b => a.now n μ o * b.now n μ o
  | .curve f s => f (s.now n μ o)

/-- A law whose numbers may be signals. What carries does not
change, and a bound that moves is a bound on the difference to a coordinate that is set, and so is a rest that moves.
A responding law can become stronger and weaker as a whole, by the signal `by_`. -/
inductive Shape (K : Type) (G : Type)
  | responds (by_ : Signal K G) (held : (Nat → K) → K) (still : (Nat → K) → Nat → K)
      (answer : (Nat → K) → (Nat → K) → Nat → K)
  | carries (m : K)
  | rubs (most : Signal K G)
  | bounds (lo hi : Option K)
  | passes (w : Nat → Nat → Signal K G)
  | gives (u : Nat → Signal K G)
  | sets (g dg ddg : Nat → Signal K G)

def Shape.now (n : Nat) (μ : Moment K G) (o : Outside K) : Shape K G → Law K
  | .responds by_ held still answer => (Law.responds held still answer).scaled (by_.now n μ o)
  | .carries m => .carries m
  | .rubs most => .rubs (most.now n μ o)
  | .bounds lo hi => .bounds lo hi
  | .passes w => .passes (fun j i => (w j i).now n μ o)
  | .gives u => .gives (fun j => (u j).now n μ o)
  | .sets g dg ddg => .sets (fun j => (g j).now n μ o) (fun j => (dg j).now n μ o) (fun j => (ddg j).now n μ o)

/-- One part of a model as it is written: `k` measures, one shape of law, perhaps an effort beyond which it lets go,
and perhaps a time at which it begins and one at which it ends. -/
structure Part (K : Type) (G : Type) where
  id : Nat
  k : Nat := 1
  measure : Nat → Measure K G
  shape : Shape K G
  most : Option K := none
  group : Option Nat := none
  back : Option K := none
  begins : Option K := none
  ends : Option K := none

def Part.now (n : Nat) (μ : Moment K G) (o : Outside K) (p : Part K G) : Element K G :=
  { id := p.id, k := p.k, measure := p.measure, law := p.shape.now n μ o, most := p.most, group := p.group, back := p.back }

open Classical in
/-- Whether a part is there at a time: it has begun, and it has not ended. -/
noncomputable def Part.here (t : K) (p : Part K G) : Bool :=
  (match p.begins with
    | none => true
    | some b => decide (b ≤ t)) &&
  (match p.ends with
    | none => true
    | some e => decide (t < e))

/-- The model with numbers that a written model is at a moment: the parts that are there, each with the values of
its signals. -/
noncomputable def present (n : Nat) (parts : List (Part K G)) (o : Outside K) (μ : Moment K G) : List (Element K G) :=
  (parts.filter (fun p => p.here o.time)).map (fun p => p.now n μ o)

/-- Efforts belong to parts that are there: where no part of the model has a component, a moment has no effort. So a
signal that reads the effort of a part that is not there reads nought. -/
def Quiet (model : List (Element K G)) (μ : Moment K G) : Prop :=
  ∀ id j, (∀ el ∈ model, el.id = id → el.k ≤ j) → μ.eff id j = 0

/-- **What a written model means at a moment.** -/
def Holds (n : Nat) (parts : List (Part K G)) (o : Outside K) (μ : Moment K G) : Prop :=
  Solves n (present n parts o μ) μ ∧ Quiet (present n parts o μ) μ

/-- The parts whose effort a signal reads, with the component. -/
def Signal.reads : Signal K G → List (Nat × Nat)
  | .effort id component => [(id, component)]
  | .plus a b => a.reads ++ b.reads
  | .times a b => a.reads ++ b.reads
  | .curve _ s => s.reads
  | _ => []

/-- The signals in a shape, for `k` components. -/
def Shape.signals (k : Nat) : Shape K G → List (Signal K G)
  | .responds by_ _ _ _ => [by_]
  | .carries _ => []
  | .rubs most => [most]
  | .bounds _ _ => []
  | .passes w => (List.range k).flatMap (fun j => (List.range k).map (w j))
  | .gives u => (List.range k).map u
  | .sets g dg ddg => (List.range k).flatMap (fun j => [g j, dg j, ddg j])

/-- **When a written model can be read.** No two parts have the same number, every effort that a signal reads is of a
part that the model has, a part with a most is in a group, and in every group something has a most. What fails this is
refused by name, and never answered with nought. -/
structure Written (parts : List (Part K G)) : Prop where
  apart : (parts.map Part.id).Nodup
  known : ∀ p ∈ parts, ∀ s ∈ p.shape.signals p.k, ∀ r ∈ s.reads, ∃ q ∈ parts, q.id = r.1 ∧ r.2 < q.k
  grouped : ∀ p ∈ parts, p.most ≠ none → p.group ≠ none
  weak : ∀ p ∈ parts, ∀ g, p.group = some g → ∃ q ∈ parts, q.group = some g ∧ q.most ≠ none

/-- **An effort that is read is there, or the part it is of is not there and it is nought.** -/
theorem effort_is_known {n : Nat} {parts : List (Part K G)} (w : Written parts) {o : Outside K} {μ : Moment K G}
    (s : Holds n parts o μ) {q : Part K G} (m : q ∈ parts) (later : q.here o.time = false) (j : Nat) : μ.eff q.id j = 0 := by
  refine s.2 q.id j (fun el mem same => ?_)
  unfold present at mem
  obtain ⟨p, hp, rfl⟩ := List.mem_map.1 mem
  obtain ⟨hp, there⟩ := List.mem_filter.1 hp
  have one : p = q := by
    have inj : ∀ (l : List (Part K G)), (l.map Part.id).Nodup → p ∈ l → q ∈ l → p.id = q.id → p = q := by
      intro l
      induction l with
      | nil => intro _ h; exact nomatch h
      | cons a l ih =>
        intro nd hp hq e
        rw [List.map_cons, List.nodup_cons] at nd
        cases List.mem_cons.1 hp with
        | inl pa =>
          cases List.mem_cons.1 hq with
          | inl qa => rw [pa, qa]
          | inr hq' => exact absurd (List.mem_map.2 ⟨q, hq', by rw [← e, pa]⟩) nd.1
        | inr hp' =>
          cases List.mem_cons.1 hq with
          | inl qa => exact absurd (List.mem_map.2 ⟨p, hp', by rw [e, qa]⟩) nd.1
          | inr hq' => exact ih nd.2 hp' hq' e
    exact inj parts w.apart hp m same
  subst one
  rw [later] at there
  exact nomatch there

/-- The order in which the parts are written does not matter. -/
theorem holds_reordered {n : Nat} {a b : List (Part K G)} (p : a.Perm b) (o : Outside K) (μ : Moment K G) :
    Holds n a o μ ↔ Holds n b o μ := by
  have same : ∀ x, x ∈ present n a o μ ↔ x ∈ present n b o μ := fun x => ((p.filter _).map _).mem_iff
  unfold Holds Quiet
  rw [show Solves n (present n a o μ) μ ↔ Solves n (present n b o μ) μ from solves_reordered ((p.filter _).map _) μ]
  simp only [same]

/-- **The power balance holds at every moment, whatever the signals do.** -/
theorem holds_balance {n : Nat} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G} (s : Holds n parts o μ) :
    total (present n parts o μ) (fun el => el.brings n μ)
      = total (present n parts o μ) (fun el => el.keeps n μ) + total (present n parts o μ) (fun el => el.loses n μ) :=
  power_balance s.1

/-- **A part that has not begun is not there.** Before its time, the model means what it means without it. -/
theorem not_begun_is_absent {n : Nat} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G} {p : Part K G} {b : K}
    (later : p.begins = some b) (before : o.time < b) : Holds n (p :: parts) o μ ↔ Holds n parts o μ := by
  have : p.here o.time = false := by
    have no : ¬ b ≤ o.time := by grind
    simp only [Part.here, later, no, decide_false, Bool.false_and]
  unfold Holds present
  rw [List.filter_cons_of_neg (by simp only [this, Bool.false_eq_true, not_false_eq_true])]

/-- **A part that has ended is not there.** From its end on, the model means what it means without it. -/
theorem ended_is_absent {n : Nat} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G} {p : Part K G} {e : K}
    (over : p.ends = some e) (after : e ≤ o.time) : Holds n (p :: parts) o μ ↔ Holds n parts o μ := by
  have : p.here o.time = false := by
    have no : ¬ o.time < e := by grind
    simp only [Part.here, over, no, decide_false, Bool.and_false]
  unfold Holds present
  rw [List.filter_cons_of_neg (by simp only [this, Bool.false_eq_true, not_false_eq_true])]

/-- **And one that is there counts.** -/
theorem begun_is_present {n : Nat} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G} {p : Part K G}
    (there : p.here o.time = true) :
    present n (p :: parts) o μ = p.now n μ o :: present n parts o μ := by
  unfold present
  rw [List.filter_cons_of_pos there, List.map_cons]

/-- Whether a shape is well formed at a moment, for `k` components. -/
def Shape.SoundAt (k n : Nat) (μ : Moment K G) (o : Outside K) (sh : Shape K G) : Prop := (sh.now n μ o).Sound k

/-- **What holds a thing off decides how hard it can be rubbed.** A part bounds one measure from below, and another
rubs with at most `grip` times the effort of the first. Whenever the model holds, the second is well formed: the
first only ever pushes away, so the most that the second rubs with is never below nothing. -/
theorem grip_sound {n : Nat} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G} (s : Holds n parts o μ)
    {floor : Part K G} (m : floor ∈ parts) (there : floor.here o.time = true) (one : floor.k = 1) {lo : K}
    (one_sided : floor.shape = .bounds (some lo) none) {grip : K} (hg : 0 ≤ grip) (k : Nat) :
    (Shape.rubs (.times (.steady (-grip)) (.effort floor.id 0)) : Shape K G).SoundAt k n μ o := by
  have kept := s.1.1 (floor.now n μ o) (List.mem_map.2 ⟨floor, List.mem_filter.2 ⟨m, there⟩, rfl⟩)
  unfold Element.Kept at kept
  simp only [Shape.SoundAt, Shape.now, Signal.now, Law.Sound]
  have neg : μ.eff floor.id 0 ≤ 0 := by
    by_cases g : (floor.now n μ o).off μ = true
    · rw [ite_eq_left g] at kept
      have zero : μ.eff floor.id 0 = 0 := kept 0 (by show 0 < floor.k; omega)
      rw [zero]; grind
    · rw [ite_eq_right g] at kept
      simp only [Part.now, one_sided, Shape.now, Law.admits, Element.e] at kept
      exact (kept.1 0 (by omega)).2.2.1 (fun y hy => nomatch hy)
  have := mul_nonneg hg (show 0 ≤ -μ.eff floor.id 0 by grind)
  grind

#print axioms Phys.effort_is_known
#print axioms Phys.holds_reordered
#print axioms Phys.holds_balance
#print axioms Phys.not_begun_is_absent
#print axioms Phys.ended_is_absent
#print axioms Phys.begun_is_present
#print axioms Phys.grip_sound
end Phys
