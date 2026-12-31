/-!
DrawnTable — the check of a drawn step (`packages/core/brep-table/src/drawn-check.ts`).

`outside`, `crossing`, `hole` and `overlap` mirror the four tests on the outline of one face, and on two faces.
Proved, for a face without a finding: every point of every trim is in the face's box, to within the slack
(`nothing_outside`); a point that two trims share is near an end of one of them, or the two only touch or are parallel
(`nothing_crosses`); and a hole made of lines lies in the outline, and in no other hole, whole, where it shares no point
with them (`hole_stays`, `hole_apart`). For `overlap` the other way: a finding is a point that both faces hold
(`overlap_true`).

Numbers. The proofs hold in every ordered field whose numbers from zero up have the roots that `root` gives (`Roots`),
so also for points whose coordinates are no fractions; the oracle runs the same definitions on fractions. Distances are
compared squared.

Bounds. The code has doubles read from 32-bit words. An arc comes with its two ends and with how much of its circle it
covers: the angles that give them are not modelled, and the test beside the code holds the ends against the records.
That a hole with arcs stays whole on one side is not proved, nor is anything said of a hole that touches the outline.
What a kernel would draw is not modelled at all.
-/
set_option linter.unusedSectionVars false
namespace DrawnTable
open Lean.Grind Std

/-- A point of a face's parameters, or a vector between two. -/
structure Pt (K : Type) where
  u : K
  v : K
deriving DecidableEq

/-- How much of its circle an arc covers: at most half, more than half, or all of it. -/
inductive Span where
  | minor | major | whole
deriving DecidableEq

/-- A trim. An arc has its centre, its radius and its ends, `p` to `q` counter-clockwise. -/
inductive Curve (K : Type) where
  | line (p q : Pt K)
  | arc (c : Pt K) (r : K) (p q : Pt K) (span : Span)

structure Box (K : Type) where
  u0 : K
  u1 : K
  v0 : K
  v1 : K

variable {K : Type} [Field K] [LE K] [LT K] [IsLinearOrder K] [LawfulOrderLT K] [OrderedRing K]
  [DecidableLE K] [DecidableLT K] [DecidableEq K]

@[grind] def Pt.sub (a b : Pt K) : Pt K := ⟨a.u - b.u, a.v - b.v⟩
@[grind] def Pt.cross (a b : Pt K) : K := a.u * b.v - a.v * b.u
@[grind] def Pt.dot (a b : Pt K) : K := a.u * b.u + a.v * b.v
/-- The point a share `t` of the way from `p` to `q`. -/
@[grind] def along (p q : Pt K) (t : K) : Pt K := ⟨p.u + t * (q.u - p.u), p.v + t * (q.v - p.v)⟩

/-- `root` gives a root of every number from zero up. -/
def Roots (root : K → K) : Prop := ∀ x, 0 ≤ x → root x * root x = x

/-! ### Curves -/

/-- Whether an arc from `p` to `q` holds the point `x` of its circle; all three are taken from the centre. -/
@[grind] def Holds (span : Span) (p q x : Pt K) : Prop :=
  match span with
  | .whole => True
  | .minor => 0 ≤ p.cross x ∧ 0 ≤ x.cross q
  | .major => ¬(0 < q.cross x ∧ 0 < x.cross p)

instance (span : Span) (p q x : Pt K) : Decidable (Holds span p q x) := by
  unfold Holds; cases span <;> infer_instance

/-- What a span says of the ends of its arc, taken from the centre. -/
@[grind] def Turns (span : Span) (p q : Pt K) : Prop :=
  match span with
  | .whole => True
  | .minor => p ≠ q ∧ 0 ≤ p.cross q
  | .major => 0 < q.cross p

def OnArc (c : Pt K) (p q : Pt K) (span : Span) (x : Pt K) : Prop := Holds span (p.sub c) (q.sub c) (x.sub c)
instance (c p q : Pt K) (span : Span) (x : Pt K) : Decidable (OnArc c p q span x) := by unfold OnArc; infer_instance

/-- The points of a trim. -/
def On : Curve K → Pt K → Prop
  | .line p q, x => ∃ t, 0 ≤ t ∧ t ≤ 1 ∧ x = along p q t
  | .arc c r p q span, x => (x.sub c).dot (x.sub c) = r * r ∧ OnArc c p q span x

/-- What the table says of an arc: its ends are on its circle, and turn by what its span says. -/
def Sound : Curve K → Prop
  | .line _ _ => True
  | .arc c r p q span => 0 < r ∧ (p.sub c).dot (p.sub c) = r * r ∧ (q.sub c).dot (q.sub c) = r * r ∧
    Turns span (p.sub c) (q.sub c)

@[grind] def low (a b : K) : K := if a < b then a else b
@[grind] def high (a b : K) : K := if a < b then b else a

/-- The box of a trim: its ends, and the points of its circle farthest along each axis that it holds. -/
def boxOf : Curve K → Box K
  | .line p q => ⟨low p.u q.u, high p.u q.u, low p.v q.v, high p.v q.v⟩
  | .arc c r p q span =>
    { u0 := if OnArc c p q span ⟨c.u - r, c.v⟩ then c.u - r else low p.u q.u
      u1 := if OnArc c p q span ⟨c.u + r, c.v⟩ then c.u + r else high p.u q.u
      v0 := if OnArc c p q span ⟨c.u, c.v - r⟩ then c.v - r else low p.v q.v
      v1 := if OnArc c p q span ⟨c.u, c.v + r⟩ then c.v + r else high p.v q.v }

@[grind] def Box.Has (b : Box K) (x : Pt K) : Prop := b.u0 ≤ x.u ∧ x.u ≤ b.u1 ∧ b.v0 ≤ x.v ∧ x.v ≤ b.v1

instance (b : Box K) (x : Pt K) : Decidable (b.Has x) := by unfold Box.Has; infer_instance

theorem mul_nn {a b : K} (ha : 0 ≤ a) (hb : 0 ≤ b) : 0 ≤ a * b := OrderedRing.mul_nonneg ha hb
theorem mul_pp {a b : K} (ha : 0 < a) (hb : 0 < b) : 0 < a * b := OrderedRing.mul_pos ha hb

theorem sq_nn (a : K) : 0 ≤ a * a := by
  by_cases h : 0 ≤ a
  · exact mul_nn h h
  · have := mul_pp (a := -a) (b := -a) (by grind) (by grind); grind

theorem lt_of_sq {a b : K} (ha : 0 ≤ a) (hb : 0 ≤ b) (h : a * a < b * b) : a < b := by
  by_cases c : a < b
  · exact c
  · have h1 := mul_nn (a := a - b) (b := a + b) (by grind) (by grind)
    grind

/-- Of two points of a circle in its upper half, the one farther right comes first. -/
theorem upper {p x : Pt K} (n : p.dot p = x.dot x) (hp : 0 < p.v) (hx : 0 ≤ x.v) (l : p.u < x.u) : p.cross x < 0 := by
  unfold Pt.cross; unfold Pt.dot at n
  by_cases c : 0 ≤ p.u
  · have h1 := mul_pp (a := x.u - p.u) (b := x.u + p.u) (by grind) (by grind)
    have h2 : x.v < p.v := lt_of_sq hx (by grind) (by grind)
    have h3 := mul_nn (a := p.u) (b := p.v - x.v) c (by grind)
    have h4 := mul_pp (a := p.v) (b := x.u - p.u) hp (by grind)
    grind
  · by_cases d : 0 ≤ x.u
    · have h1 := mul_nn (a := -p.u) (b := x.v) (by grind) hx
      have h2 := mul_nn (a := p.v) (b := x.u) (by grind) d
      by_cases e : x.u = 0
      · by_cases f : x.v = 0
        · have := mul_pp hp hp
          have := sq_nn p.u
          grind
        · have := mul_pp (a := -p.u) (b := x.v) (by grind) (by grind)
          grind
      · have := mul_pp (a := p.v) (b := x.u) hp (by grind)
        grind
    · have h1 := mul_pp (a := x.u - p.u) (b := -x.u - p.u) (by grind) (by grind)
      have h2 : p.v < x.v := lt_of_sq (by grind) hx (by grind)
      have h3 := mul_pp (a := -p.u) (b := x.v - p.v) (by grind) (by grind)
      have h4 := mul_pp (a := p.v) (b := x.u - p.u) hp (by grind)
      grind

theorem lower {p x : Pt K} (n : p.dot p = x.dot x) (hp : p.v < 0) (hx : x.v ≤ 0) (l : p.u < x.u) : 0 < p.cross x := by
  have := upper (p := ⟨p.u, -p.v⟩) (x := ⟨x.u, -x.v⟩) (by unfold Pt.dot at *; grind) (by grind) (by grind) l
  unfold Pt.cross at *; grind

/-- Two points of a circle in one open half with nothing between them are one. -/
theorem same_side {p q : Pt K} (n : p.dot p = q.dot q) (hp : 0 < p.v) (hq : 0 < q.v) (z : p.cross q = 0) : p = q := by
  have a : ¬ p.u < q.u := fun l => by have := upper n hp (by grind) l; grind
  have b : ¬ q.u < p.u := fun l => by have := upper n.symm hq (by grind) l; unfold Pt.cross at *; grind
  have e : p.u = q.u := by grind
  have f : p.v = q.v := by
    unfold Pt.dot at n
    have : ¬ p.v < q.v := fun l => by have := mul_pp (a := q.v - p.v) (b := q.v + p.v) (by grind) (by grind); grind
    have : ¬ q.v < p.v := fun l => by have := mul_pp (a := p.v - q.v) (b := q.v + p.v) (by grind) (by grind); grind
    grind
  cases p; cases q; simp_all

theorem minor_upper {p q x : Pt K} (np : p.dot p = x.dot x) (nq : q.dot q = x.dot x) (pq : p ≠ q)
    (w : 0 ≤ p.cross q) (hp : 0 < p.v) (a : 0 ≤ p.cross x) (b : 0 ≤ x.cross q) : x.u ≤ p.u ∨ x.u ≤ q.u := by
  by_cases l : p.u < x.u
  · by_cases l' : q.u < x.u
    · exfalso
      by_cases hx : 0 ≤ x.v
      · have := upper np hp hx l; grind
      · by_cases hq : 0 < q.v
        · have h1 := mul_nn (a := q.v) (b := p.cross x) (by grind) a
          have h2 := mul_nn (a := p.v) (b := x.cross q) (by grind) b
          by_cases z : p.cross q = 0
          · exact pq (same_side (np.trans nq.symm) hp hq z)
          · have h3 := mul_pp (a := -x.v) (b := p.cross q) (by grind) (by grind)
            unfold Pt.cross at *; grind
        · by_cases z : q.v = 0
          · -- `q` is an end of the diameter: the left one, or `x` would not be farther right.
            have h1 := mul_nn (a := -x.v) (b := x.cross q) (by grind) b
            have h2 : 0 ≤ -q.u := by
              by_cases s : 0 ≤ -q.u
              · exact s
              · have e : q.u * q.u = x.dot x := by unfold Pt.dot at *; grind
                have := mul_pp (a := x.u - q.u) (b := x.u + q.u) (by grind) (by grind)
                have := sq_nn x.v
                unfold Pt.dot at *; grind
            have h3 : p.cross q = -(p.v * q.u) := by unfold Pt.cross; grind
            have h4 : x.cross q = -(x.v * q.u) := by unfold Pt.cross; grind
            have h5 := mul_nn (a := -x.v) (b := -q.u) (by grind) h2
            by_cases s : q.u = 0
            · have := sq_nn x.u
              have := mul_pp (a := -x.v) (b := -x.v) (by grind) (by grind)
              unfold Pt.dot at *; grind
            · have := mul_pp (a := -x.v) (b := -q.u) (by grind) (by grind)
              grind
          · have := lower nq (by grind) (by grind) l'
            unfold Pt.cross at *; grind
    · right; grind
  · left; grind

/-- A point of an arc goes no farther right than its ends, or the arc holds the rightmost point of its circle. -/
theorem reach {p q x : Pt K} {r : K} {span : Span} (hr : 0 < r) (np : p.dot p = r * r) (nq : q.dot q = r * r)
    (nx : x.dot x = r * r)
    (w : Turns span p q)
    (on : Holds span p q x) (off : ¬ Holds span p q ⟨r, 0⟩) : x.u ≤ p.u ∨ x.u ≤ q.u := by
  cases span with
  | whole => exact absurd trivial off
  | minor =>
    obtain ⟨pq, w⟩ := w
    obtain ⟨a, b⟩ := on
    by_cases hp : 0 < p.v
    · exact minor_upper (by grind) (by grind) pq w hp a b
    · by_cases hq : q.v < 0
      · have := minor_upper (p := ⟨q.u, -q.v⟩) (q := ⟨p.u, -p.v⟩) (x := ⟨x.u, -x.v⟩) (by unfold Pt.dot at *; grind)
          (by unfold Pt.dot at *; grind) (by intro e; apply pq; cases p; cases q; simp at e ⊢; grind)
          (by unfold Pt.cross at *; grind) (by grind) (by unfold Pt.cross at *; grind) (by unfold Pt.cross at *; grind)
        grind
      · exfalso; apply off
        have h1 := mul_nn (a := -p.v) (b := r) (by grind) (by grind)
        have h2 := mul_nn (a := r) (b := q.v) (by grind) (by grind)
        constructor <;> unfold Pt.cross <;> grind
  | major =>
    have off : 0 < q.cross ⟨r, 0⟩ ∧ 0 < Pt.cross ⟨r, 0⟩ p := by unfold Holds at off; grind
    have hq : q.v < 0 := by
      by_cases c : q.v < 0
      · exact c
      · have := mul_nn (a := q.v) (b := r) (by grind) (by grind)
        unfold Pt.cross at off; grind
    have hp : 0 < p.v := by
      by_cases c : 0 < p.v
      · exact c
      · have := mul_nn (a := -p.v) (b := r) (by grind) (by grind)
        unfold Pt.cross at off; grind
    by_cases l : p.u < x.u
    · by_cases l' : q.u < x.u
      · exfalso; apply on
        by_cases hx : 0 ≤ x.v
        · have h1 := upper (np.trans nx.symm) hp hx l
          have h2 : 0 < x.cross p := by unfold Pt.cross at *; grind
          refine ⟨?_, h2⟩
          have h3 := mul_nn (a := x.v) (b := q.cross p) hx (by grind)
          have h4 := mul_pp (a := -q.v) (b := x.cross p) (by grind) h2
          by_cases c : 0 < q.cross x
          · exact c
          · have := mul_nn (a := p.v) (b := -q.cross x) (by grind) (by grind)
            unfold Pt.cross at *; grind
        · have h1 := lower (nq.trans nx.symm) hq (by grind) l'
          refine ⟨h1, ?_⟩
          have h3 := mul_pp (a := -x.v) (b := q.cross p) (by grind) w
          have h4 := mul_pp (a := p.v) (b := q.cross x) hp h1
          by_cases c : 0 < x.cross p
          · exact c
          · have := mul_nn (a := -q.v) (b := -x.cross p) (by grind) (by grind)
            unfold Pt.cross at *; grind
      · right; grind
    · left; grind

/-- A quarter turn, clockwise: it takes the top of a circle to its right. -/
def quarter (a : Pt K) : Pt K := ⟨a.v, -a.u⟩

theorem quarter_cross (a b : Pt K) : (quarter a).cross (quarter b) = a.cross b := by unfold quarter Pt.cross; grind
theorem quarter_dot (a b : Pt K) : (quarter a).dot (quarter b) = a.dot b := by unfold quarter Pt.dot; grind
theorem quarter_holds (span : Span) (p q x : Pt K) :
    Holds span (quarter p) (quarter q) (quarter x) ↔ Holds span p q x := by
  cases span <;> simp [Holds, quarter_cross]
theorem quarter_ne {p q : Pt K} (h : p ≠ q) : quarter p ≠ quarter q := by
  intro e; apply h; cases p; cases q; simp [quarter] at e ⊢; grind

/-- What `reach` says of each of the four sides. -/
theorem reach_all {p q x : Pt K} {r : K} {span : Span} (hr : 0 < r) (np : p.dot p = r * r) (nq : q.dot q = r * r)
    (nx : x.dot x = r * r)
    (w : Turns span p q)
    (on : Holds span p q x) :
    (¬ Holds span p q ⟨r, 0⟩ → x.u ≤ p.u ∨ x.u ≤ q.u) ∧ (¬ Holds span p q ⟨0, r⟩ → x.v ≤ p.v ∨ x.v ≤ q.v) ∧
    (¬ Holds span p q ⟨-r, 0⟩ → p.u ≤ x.u ∨ q.u ≤ x.u) ∧ (¬ Holds span p q ⟨0, -r⟩ → p.v ≤ x.v ∨ q.v ≤ x.v) := by
  have turn : ∀ {p q x : Pt K}, p.dot p = r * r → q.dot q = r * r → x.dot x = r * r →
      Turns span p q → Holds span p q x →
      (quarter p).dot (quarter p) = r * r ∧ (quarter q).dot (quarter q) = r * r ∧ (quarter x).dot (quarter x) = r * r ∧
      Turns span (quarter p) (quarter q) ∧ Holds span (quarter p) (quarter q) (quarter x) := by
    intro p q x a b c d e
    refine ⟨by rw [quarter_dot]; exact a, by rw [quarter_dot]; exact b, by rw [quarter_dot]; exact c, ?_,
      (quarter_holds span p q x).mpr e⟩
    cases span with
    | whole => trivial
    | minor => exact ⟨quarter_ne d.1, by rw [quarter_cross]; exact d.2⟩
    | major => show 0 < (quarter q).cross (quarter p); rw [quarter_cross]; exact d
  obtain ⟨a1, b1, c1, d1, e1⟩ := turn np nq nx w on
  obtain ⟨a2, b2, c2, d2, e2⟩ := turn a1 b1 c1 d1 e1
  obtain ⟨a3, b3, c3, d3, e3⟩ := turn a2 b2 c2 d2 e2
  have q1 : quarter (⟨0, r⟩ : Pt K) = ⟨r, 0⟩ := by simp [quarter]; grind
  have q2 : quarter (⟨-r, 0⟩ : Pt K) = ⟨0, r⟩ := by simp [quarter]; grind
  have q3 : quarter (⟨0, -r⟩ : Pt K) = ⟨-r, 0⟩ := by simp [quarter]; grind
  refine ⟨reach hr np nq nx w on, fun off => ?_, fun off => ?_, fun off => ?_⟩
  · have := reach hr a1 b1 c1 d1 e1 (by rw [← q1, quarter_holds]; exact off)
    simpa [quarter] using this
  · have := reach hr a2 b2 c2 d2 e2 (by rw [← q1, ← q2, quarter_holds, quarter_holds]; exact off)
    simp only [quarter] at this; grind
  · have := reach hr a3 b3 c3 d3 e3 (by rw [← q1, ← q2, ← q3, quarter_holds, quarter_holds, quarter_holds]; exact off)
    simp only [quarter] at this; grind

theorem side_le {a b r : K} (hr : 0 < r) (h : a * a + b * b = r * r) : a ≤ r ∧ -r ≤ a := by
  have := sq_nn b
  constructor
  · by_cases c : a ≤ r
    · exact c
    · have := mul_pp (a := a - r) (b := a + r) (by grind) (by grind); grind
  · by_cases c : -r ≤ a
    · exact c
    · have := mul_pp (a := -a - r) (b := r - a) (by grind) (by grind); grind

/-- The box of a trim holds each of its points. -/
theorem box_holds {c : Curve K} {x : Pt K} (s : Sound c) (on : On c x) : (boxOf c).Has x := by
  cases c with
  | line p q =>
    obtain ⟨t, t0, t1, rfl⟩ := on
    have key : ∀ a b : K, low a b ≤ a + t * (b - a) ∧ a + t * (b - a) ≤ high a b := by
      intro a b
      unfold low high
      split
      · have := mul_nn (a := t) (b := b - a) t0 (by grind)
        have := mul_nn (a := 1 - t) (b := b - a) (by grind) (by grind)
        constructor <;> grind
      · have := mul_nn (a := t) (b := a - b) t0 (by grind)
        have := mul_nn (a := 1 - t) (b := a - b) (by grind) (by grind)
        constructor <;> grind
    exact ⟨(key p.u q.u).1, (key p.u q.u).2, (key p.v q.v).1, (key p.v q.v).2⟩
  | arc c r p q span =>
    obtain ⟨hr, np, nq, w⟩ := s
    obtain ⟨nx, on⟩ := on
    obtain ⟨a, b, a', b'⟩ := reach_all hr np nq nx w on
    have hu := side_le hr nx
    have hv := side_le (a := (x.sub c).v) (b := (x.sub c).u) hr (by unfold Pt.dot at nx; grind)
    have e1 : (⟨c.u + r, c.v⟩ : Pt K).sub c = ⟨r, 0⟩ := by simp [Pt.sub]; grind
    have e2 : (⟨c.u, c.v + r⟩ : Pt K).sub c = ⟨0, r⟩ := by simp [Pt.sub]; grind
    have e3 : (⟨c.u - r, c.v⟩ : Pt K).sub c = ⟨-r, 0⟩ := by simp [Pt.sub]; grind
    have e4 : (⟨c.u, c.v - r⟩ : Pt K).sub c = ⟨0, -r⟩ := by simp [Pt.sub]; grind
    simp only [boxOf, OnArc, e1, e2, e3, e4]
    refine ⟨?_, ?_, ?_, ?_⟩ <;> dsimp only
    · split
      · unfold Pt.sub at hu; grind
      · have := a' (by assumption); unfold Pt.sub low at *; grind
    · split
      · unfold Pt.sub at hu; grind
      · have := a (by assumption); unfold Pt.sub high at *; grind
    · split
      · unfold Pt.sub at hv; grind
      · have := b' (by assumption); unfold Pt.sub low at *; grind
    · split
      · unfold Pt.sub at hv; grind
      · have := b (by assumption); unfold Pt.sub high at *; grind

/-! ### Crossings -/

/-- Whether a point is farther than `e` from both ends of a trim. -/
@[grind] def OffEnds (e : K) : Curve K → Pt K → Prop
  | .line p q, x | .arc _ _ p q _, x =>
    e * e < (x.sub p).dot (x.sub p) ∧ e * e < (x.sub q).dot (x.sub q)
instance (e : K) (c : Curve K) (x : Pt K) : Decidable (OffEnds e c x) := by
  cases c <;> unfold OffEnds <;> infer_instance

/-- Whether two trims have no crossing to look for: lines whose directions differ by a sine of at most `g`, and circles
that a line or a circle misses or enters by less than `e`. -/
def Touch (e g : K) : Curve K → Curve K → Prop
  | .line p q, .line p' q' =>
    let d := q.sub p
    let d' := q'.sub p'
    d.cross d' * d.cross d' ≤ g * g * d.dot d * d'.dot d'
  | .line p q, .arc c r _ _ _ | .arc c r _ _ _, .line p q =>
    let d := q.sub p
    let side := (c.sub p).cross d
    ¬ 0 < d.dot d ∨ r - e < 0 ∨ (r - e) * (r - e) * d.dot d < side * side
  | .arc c r _ _ _, .arc c' r' _ _ _ =>
    let w := c'.sub c
    let near := (if r < r' then r' - r else r - r') + e
    r + r' - e < 0 ∨ (r + r' - e) * (r + r' - e) < w.dot w ∨ w.dot w < near * near ∨ w.dot w = 0
instance (e g : K) (a b : Curve K) : Decidable (Touch e g a b) := by
  cases a <;> cases b <;> unfold Touch <;> infer_instance

/-- The number whose root says how far apart the two crossings are. -/
def radicand : Curve K → Curve K → K
  | .line _ _, .line _ _ => 0
  | .line p q, .arc c r _ _ _ | .arc c r _ _ _, .line p q =>
    let d := q.sub p
    let side := (c.sub p).cross d
    (r * r - side * side / d.dot d) / d.dot d
  | .arc c r _ _ _, .arc c' r' _ _ _ =>
    let w := c'.sub c
    let part := (w.dot w + r * r - r' * r') / (2 * w.dot w)
    r * r / w.dot w - part * part

/-- The point where two trims can cross, by the root `h` of their radicand or its negative. -/
def meeting (h : K) : Curve K → Curve K → Pt K
  | .line p q, .line p' q' =>
    let d := q.sub p
    let d' := q'.sub p'
    along p q ((p'.sub p).cross d' / d.cross d')
  | .line p q, .arc c _ _ _ _ | .arc c _ _ _ _, .line p q =>
    let d := q.sub p
    along p q ((c.sub p).dot d / d.dot d + h)
  | .arc c r _ _ _, .arc c' r' _ _ _ =>
    let w := c'.sub c
    let part := (w.dot w + r * r - r' * r') / (2 * w.dot w)
    ⟨c.u + part * w.u - h * w.v, c.v + part * w.v + h * w.u⟩

/-- Whether a trim holds a point that its line or its circle holds. -/
def Reaches : Curve K → Pt K → Prop
  | .line p q, x => 0 ≤ (x.sub p).dot (q.sub p) ∧ 0 ≤ (q.sub x).dot (q.sub p)
  | .arc c _ p q span, x => OnArc c p q span x
instance (c : Curve K) (x : Pt K) : Decidable (Reaches c x) := by cases c <;> unfold Reaches <;> infer_instance

/-- `doCurvesCross`, with a root of the radicand given. -/
def Crosses (e g h : K) (a b : Curve K) : Prop :=
  ¬ Touch e g a b ∧ ∃ s ∈ [h, -h], Reaches a (meeting s a b) ∧ Reaches b (meeting s a b) ∧
    OffEnds e a (meeting s a b) ∧ OffEnds e b (meeting s a b)
instance (e g h : K) (a b : Curve K) : Decidable (Crosses e g h a b) := by unfold Crosses; infer_instance

theorem on_reaches {c : Curve K} {x : Pt K} (on : On c x) : Reaches c x := by
  cases c with
  | line p q =>
    obtain ⟨t, t0, t1, rfl⟩ := on
    have n : 0 ≤ (q.sub p).dot (q.sub p) := by
      have := sq_nn (q.sub p).u; have := sq_nn (q.sub p).v; unfold Pt.dot; grind
    have h1 := mul_nn t0 n
    have h2 := mul_nn (a := 1 - t) (by grind) n
    constructor <;> unfold along Pt.sub Pt.dot at * <;> grind
  | arc c r p q span => exact on.2

theorem same_square {a b : K} (h : a * a = b * b) : a = b ∨ a = -b := by
  have : (a - b) * (a + b) = 0 := by grind
  rcases Field.of_mul_eq_zero this with h | h
  · left; grind
  · right; grind

theorem line_circle {p q c x : Pt K} {r t h : K} (n : (q.sub p).dot (q.sub p) ≠ 0) (e : x = along p q t)
    (on : (x.sub c).dot (x.sub c) = r * r)
    (hh : h * h = (r * r - (c.sub p).cross (q.sub p) * (c.sub p).cross (q.sub p) / (q.sub p).dot (q.sub p)) /
      (q.sub p).dot (q.sub p)) :
    t = (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p) + h ∨
    t = (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p) + -h := by
  have : (t - (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p)) *
      (t - (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p)) = h * h := by
    rw [hh]; subst e; unfold along Pt.sub Pt.dot Pt.cross at *; grind
  rcases same_square this with h | h
  · left; grind
  · right; grind

theorem half_share {d m n : K} (nz : d ≠ 0) (e : 2 * n = m) : n / d = m / (2 * d) := by
  have : (2 : K) * d ≠ 0 := by
    intro z
    have : (0 : K) < 1 := OrderedRing.zero_lt_one
    by_cases p : 0 < d
    · grind
    · grind
  subst e
  have h1 : (2 * n) / (2 * d) * (2 * d) = n / d * (2 * d) := by grind
  have h2 : ((2 * n) / (2 * d) - n / d) * (2 * d) = 0 := by grind
  rcases Field.of_mul_eq_zero h2 with h | h <;> grind
theorem square_share {d m n r : K} (nz : d ≠ 0) (e : m * m + n * n = r * r * d) :
    m / d * (m / d) = r * r / d - n / d * (n / d) := by grind
theorem split_share {d m n a b y : K} (nz : d ≠ 0) (e : y * d = n * a + m * b) : y = n / d * a + m / d * b := by grind

/-- A point that two trims share, where they do not only touch, is one of the two meetings. -/
theorem shared_is_meeting {e g h : K} {a b : Curve K} {x : Pt K} (oa : On a x) (ob : On b x) (nt : ¬ Touch e g a b)
    (hh : h * h = radicand a b) : x = meeting h a b ∨ x = meeting (-h) a b := by
  cases a with
  | line p q =>
    cases b with
    | line p' q' =>
      obtain ⟨t, _, _, rfl⟩ := oa
      obtain ⟨s, _, _, es⟩ := ob
      left
      have n : (q.sub p).cross (q'.sub p') ≠ 0 := by
        intro z; apply nt; simp only [Touch, z]
        have h1 := sq_nn g
        have h2 : 0 ≤ (q.sub p).dot (q.sub p) := by
          have := sq_nn (q.sub p).u; have := sq_nn (q.sub p).v; unfold Pt.dot; grind
        have h3 : 0 ≤ (q'.sub p').dot (q'.sub p') := by
          have := sq_nn (q'.sub p').u; have := sq_nn (q'.sub p').v; unfold Pt.dot; grind
        have := mul_nn (mul_nn h1 h2) h3
        grind
      have et : t = (p'.sub p).cross (q'.sub p') / (q.sub p).cross (q'.sub p') := by
        simp only [along, Pt.mk.injEq] at es
        unfold Pt.cross Pt.sub at *; grind
      simp only [meeting]; rw [← et]
    | arc c r p' q' span =>
      obtain ⟨t, _, _, e1⟩ := oa
      have n : (q.sub p).dot (q.sub p) ≠ 0 := by simp only [Touch] at nt; grind
      rcases line_circle n e1 ob.1 hh with h | h
      · left; rw [e1, h]; rfl
      · right; rw [e1, h]; rfl
  | arc c r p' q' span =>
    cases b with
    | line p q =>
      obtain ⟨t, _, _, e1⟩ := ob
      have n : (q.sub p).dot (q.sub p) ≠ 0 := by simp only [Touch] at nt; grind
      rcases line_circle n e1 oa.1 hh with h | h
      · left; rw [e1, h]; rfl
      · right; rw [e1, h]; rfl
    | arc c' r' p q span' =>
      have n : (c'.sub c).dot (c'.sub c) ≠ 0 := by simp only [Touch] at nt; grind
      have h1 := oa.1
      have h2 := ob.1
      have ep : (x.sub c).dot (c'.sub c) / (c'.sub c).dot (c'.sub c) =
          ((c'.sub c).dot (c'.sub c) + r * r - r' * r') / (2 * (c'.sub c).dot (c'.sub c)) :=
        half_share n (by unfold Pt.dot Pt.sub at *; grind)
      have eq : ((c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c)) *
          ((c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c)) = h * h := by
        rw [hh]; simp only [radicand]; rw [← ep]
        exact square_share n (by unfold Pt.dot Pt.cross Pt.sub at *; grind)
      have place : ∀ s, (c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c) = s →
          x = meeting s (.arc c r p' q' span) (.arc c' r' p q span') := by
        intro s hs
        simp only [meeting]; rw [← ep, ← hs]
        have eu : (x.sub c).u = (x.sub c).dot (c'.sub c) / (c'.sub c).dot (c'.sub c) * (c'.sub c).u +
          (c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c) * -(c'.sub c).v :=
          split_share n (by unfold Pt.dot Pt.cross Pt.sub at *; grind)
        have ev : (x.sub c).v = (x.sub c).dot (c'.sub c) / (c'.sub c).dot (c'.sub c) * (c'.sub c).v +
          (c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c) * (c'.sub c).u :=
          split_share n (by unfold Pt.dot Pt.cross Pt.sub at *; grind)
        have xu : x.u = c.u + (x.sub c).u := by unfold Pt.sub; grind
        have xv : x.v = c.v + (x.sub c).v := by unfold Pt.sub; grind
        rw [show x = ⟨x.u, x.v⟩ from rfl]
        simp only [Pt.mk.injEq]
        constructor
        · rw [xu, eu]; grind
        · rw [xv, ev]; grind
      rcases same_square eq with h | h
      · left; exact place _ h
      · right; exact place _ h

/-- Without a finding, a point that two trims share is near an end of one, or they only touch. -/
theorem no_crossing {e g h : K} {a b : Curve K} {x : Pt K} (none : ¬ Crosses e g h a b) (hh : h * h = radicand a b)
    (oa : On a x) (ob : On b x) : Touch e g a b ∨ ¬ OffEnds e a x ∨ ¬ OffEnds e b x := by
  by_cases nt : Touch e g a b
  · exact .inl nt
  · by_cases na : OffEnds e a x
    · by_cases nb : OffEnds e b x
      · exfalso; apply none
        refine ⟨nt, ?_⟩
        rcases shared_is_meeting oa ob nt hh with m | m
        · exact ⟨h, by simp, by rw [← m]; exact ⟨on_reaches oa, on_reaches ob, na, nb⟩⟩
        · exact ⟨-h, by simp, by rw [← m]; exact ⟨on_reaches oa, on_reaches ob, na, nb⟩⟩
      · exact .inr (.inr nb)
    · exact .inr (.inl na)

theorem radicand_nn {e g : K} {a b : Curve K} {x : Pt K} (oa : On a x) (ob : On b x) (nt : ¬ Touch e g a b) :
    0 ≤ radicand a b := by
  have share : ∀ {p q c : Pt K} {r t : K}, (q.sub p).dot (q.sub p) ≠ 0 → x = along p q t →
      (x.sub c).dot (x.sub c) = r * r →
      0 ≤ (r * r - (c.sub p).cross (q.sub p) * (c.sub p).cross (q.sub p) / (q.sub p).dot (q.sub p)) /
        (q.sub p).dot (q.sub p) := by
    intro p q c r t n e on
    have := sq_nn (t - (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p))
    have : (t - (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p)) *
      (t - (c.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p)) =
      (r * r - (c.sub p).cross (q.sub p) * (c.sub p).cross (q.sub p) / (q.sub p).dot (q.sub p)) /
      (q.sub p).dot (q.sub p) := by
      subst e; unfold along Pt.sub Pt.dot Pt.cross at *; grind
    grind
  cases a with
  | line p q =>
    cases b with
    | line p' q' => simp [radicand]
    | arc c r p' q' span =>
      obtain ⟨t, _, _, e1⟩ := oa
      exact share (by simp only [Touch] at nt; grind) e1 ob.1
  | arc c r p' q' span =>
    cases b with
    | line p q =>
      obtain ⟨t, _, _, e1⟩ := ob
      exact share (by simp only [Touch] at nt; grind) e1 oa.1
    | arc c' r' p q span' =>
      have n : (c'.sub c).dot (c'.sub c) ≠ 0 := by simp only [Touch] at nt; grind
      have h1 := oa.1
      have h2 := ob.1
      have := sq_nn ((c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c))
      have : (c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c) *
          ((c'.sub c).cross (x.sub c) / (c'.sub c).dot (c'.sub c)) =
          radicand (.arc c r p' q' span) (.arc c' r' p q span') := by
        simp only [radicand]
        rw [← half_share (n := (x.sub c).dot (c'.sub c)) n (by unfold Pt.dot Pt.sub at *; grind)]
        exact square_share n (by unfold Pt.dot Pt.cross Pt.sub at *; grind)
      grind

/-! ### Holes -/

/-- Whether the ray from `x` along `n` crosses the line from `a` to `b`. -/
def RayHits (n x a b : Pt K) : Prop :=
  let s0 := (a.sub x).cross n
  let s1 := (b.sub x).cross n
  let place := s0 * (b.sub x).dot n - s1 * (a.sub x).dot n
  (0 < s0 ↔ ¬ 0 < s1) ∧ if s1 < s0 then 0 < place else place < 0
instance (n x a b : Pt K) : Decidable (RayHits n x a b) := by unfold RayHits; infer_instance

/-- How often the ray from `x` along the unit vector `n` crosses a trim, `h` a root of what is left of its radius. -/
def rayCount (root : K → K) (n x : Pt K) : Curve K → Nat
  | .line p q => if RayHits n x p q then 1 else 0
  | .arc c r p q span =>
    let w := c.sub x
    let left := r * r - w.cross n * w.cross n
    if 0 < left then
      ([root left, -root left].filter fun h =>
        decide (0 < w.dot n + h ∧ OnArc c p q span ⟨x.u + (w.dot n + h) * n.u, x.v + (w.dot n + h) * n.v⟩)).length
    else 0

/-- `isInCurves`: an odd number of crossings. -/
def inside (root : K → K) (n x : Pt K) (loop : List (Curve K)) : Bool :=
  (loop.map (rayCount root n x)).foldr (fun k odd => (k % 2 == 1) ^^ odd) false

/-- Two straight pieces, each given by a start and a way, share a point. -/
def Share (a b x y : Pt K) : Prop := ∃ t s, 0 ≤ t ∧ t ≤ 1 ∧ 0 ≤ s ∧ s ≤ 1 ∧ along a b t = along x y s

theorem between {d1 d2 : K} (h1 : 0 < d1) (h2 : d2 ≤ 0) : 0 ≤ d1 / (d1 - d2) ∧ d1 / (d1 - d2) ≤ 1 := by
  have p : 0 < d1 - d2 := by grind
  have i : 0 < (d1 - d2)⁻¹ := Field.IsOrdered.inv_pos_iff.mpr p
  have h3 := mul_pp h1 i
  have h4 := mul_nn (a := -d2) (b := (d1 - d2)⁻¹) (by grind) (by grind)
  constructor <;> grind

theorem mix {a b l : K} (l0 : 0 ≤ l) (l1 : l ≤ 1) (a0 : 0 ≤ a) (a1 : a ≤ 1) (b0 : 0 ≤ b) (b1 : b ≤ 1) :
    0 ≤ a + l * (b - a) ∧ a + l * (b - a) ≤ 1 := by
  have := mul_nn (a := 1 - l) (b := a) (by grind) a0
  have := mul_nn l0 b0
  have := mul_nn (a := 1 - l) (b := 1 - a) (by grind) (by grind)
  have := mul_nn (a := l) (b := 1 - b) l0 (by grind)
  constructor <;> grind

/-- How far two pieces are apart along `n`, at shares of them. -/
def gap (n a b x y : Pt K) (t s : K) : K := ((along a b t).sub (along x y s)).dot n
def Level (n a b x y : Pt K) (t s : K) : Prop := ((along a b t).sub (along x y s)).cross n = 0

/-- Pieces that share no point keep their order along `n` wherever they are level. -/
theorem order_kept {n a b x y : Pt K} (nz : n.dot n ≠ 0) (free : ¬ Share a b x y) {t s t' s' : K}
    (t0 : 0 ≤ t) (t1 : t ≤ 1) (s0 : 0 ≤ s) (s1 : s ≤ 1) (t0' : 0 ≤ t') (t1' : t' ≤ 1) (s0' : 0 ≤ s') (s1' : s' ≤ 1)
    (l : Level n a b x y t s) (l' : Level n a b x y t' s') (h : 0 < gap n a b x y t s) : 0 < gap n a b x y t' s' := by
  by_cases c : 0 < gap n a b x y t' s'
  · exact c
  · exfalso; apply free
    let d1 := gap n a b x y t s
    let d2 := gap n a b x y t' s'
    have p : d1 - d2 ≠ 0 := by simp only [d1, d2]; grind
    obtain ⟨m0, m1⟩ := between (d1 := d1) (d2 := d2) h (by simp only [d2]; grind)
    let m := d1 / (d1 - d2)
    have em : d1 + m * (d2 - d1) = 0 := by simp only [m]; grind
    obtain ⟨u0, u1⟩ := mix (l := m) m0 m1 t0 t1 t0' t1'
    obtain ⟨v0, v1⟩ := mix (l := m) m0 m1 s0 s1 s0' s1'
    refine ⟨_, _, u0, u1, v0, v1, ?_⟩
    have g : gap n a b x y (t + m * (t' - t)) (s + m * (s' - s)) = d1 + m * (d2 - d1) := by
      simp only [d1, d2]; unfold gap along Pt.sub Pt.dot; grind
    have k : ((along a b (t + m * (t' - t))).sub (along x y (s + m * (s' - s)))).cross n = 0 := by
      have e : ((along a b (t + m * (t' - t))).sub (along x y (s + m * (s' - s)))).cross n =
        ((along a b t).sub (along x y s)).cross n + m * (((along a b t').sub (along x y s')).cross n -
          ((along a b t).sub (along x y s)).cross n) := by unfold along Pt.sub Pt.cross; grind
      unfold Level at l l'; rw [e, l, l']; grind
    rw [em] at g; unfold gap at g
    generalize along a b (t + m * (t' - t)) = A at *
    generalize along x y (s + m * (s' - s)) = X at *
    have zu : (A.u - X.u) * n.dot n = 0 := by unfold Pt.sub Pt.dot Pt.cross at *; grind
    have zv : (A.v - X.v) * n.dot n = 0 := by unfold Pt.sub Pt.dot Pt.cross at *; grind
    have := (Field.of_mul_eq_zero zu).resolve_right nz
    have := (Field.of_mul_eq_zero zv).resolve_right nz
    cases A; cases X; simp only [Pt.mk.injEq]; grind

theorem order_same {n a b x y : Pt K} (nz : n.dot n ≠ 0) (free : ¬ Share a b x y) {t s t' s' : K}
    (t0 : 0 ≤ t) (t1 : t ≤ 1) (s0 : 0 ≤ s) (s1 : s ≤ 1) (t0' : 0 ≤ t') (t1' : t' ≤ 1) (s0' : 0 ≤ s') (s1' : s' ≤ 1)
    (l : Level n a b x y t s) (l' : Level n a b x y t' s') : 0 < gap n a b x y t s ↔ 0 < gap n a b x y t' s' :=
  ⟨order_kept nz free t0 t1 s0 s1 t0' t1' s0' s1' l l', order_kept nz free t0' t1' s0' s1' t0 t1 s0 s1 l' l⟩

/-- Of what lies beside the way from `x` up to `y`, the part ahead along `n`. -/
def Ahead (n x y z : Pt K) : Prop :=
  0 < (z.sub x).cross n ∧ ¬ 0 < (z.sub y).cross n ∧
    0 < (z.sub x).dot n * (y.sub x).cross n - (y.sub x).dot n * (z.sub x).cross n
instance (n x y z : Pt K) : Decidable (Ahead n x y z) := by unfold Ahead; infer_instance

theorem share_01 {a b : K} (h : 0 < b) (h0 : 0 ≤ a) (h1 : a ≤ b) : 0 ≤ a / b ∧ a / b ≤ 1 := by
  have i : 0 < b⁻¹ := Field.IsOrdered.inv_pos_iff.mpr h
  have o : b * b⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have := mul_nn h0 (b := b⁻¹) (by grind)
  have := mul_nn (a := b - a) (b := b⁻¹) (by grind) (by grind)
  rw [Field.div_eq_mul_inv]
  constructor <;> grind

theorem pos_share {a b : K} (h : 0 < b) : 0 < a / b ↔ 0 < a := by
  have i : 0 < b⁻¹ := Field.IsOrdered.inv_pos_iff.mpr h
  constructor
  · intro p; have := mul_pp p h; rwa [show a / b * b = a by grind] at this
  · intro p; have := mul_pp p i; grind

theorem share_out {a b w m : K} (h : w ≠ 0) : a - b / w * m = (a * w - m * b) / w := by
  have o : w * w⁻¹ = 1 := Field.mul_inv_cancel h
  rw [Field.div_eq_mul_inv, Field.div_eq_mul_inv]; grind

theorem ray_swap (n x a b : Pt K) : RayHits n x a b ↔ RayHits n x b a := by unfold RayHits; grind

/-- Where a line rises through the level of `x`, the ray hits it when it is ahead there. -/
theorem at_start {n x y a b : Pt K} (la : ¬ 0 < (a.sub x).cross n) (lb : 0 < (b.sub x).cross n) :
    ∃ t, 0 ≤ t ∧ t ≤ 1 ∧ Level n a b x y t 0 ∧ (0 < gap n a b x y t 0 ↔ RayHits n x a b) := by
  have h : 0 < (b.sub x).cross n - (a.sub x).cross n := by grind
  obtain ⟨t0, t1⟩ := share_01 (a := -(a.sub x).cross n) h (by grind) (by grind)
  refine ⟨_, t0, t1, ?_, ?_⟩
  · unfold Level along Pt.sub Pt.cross at *; grind
  · have g : gap n a b x y (-(a.sub x).cross n / ((b.sub x).cross n - (a.sub x).cross n)) 0 =
        ((b.sub x).cross n * (a.sub x).dot n - (a.sub x).cross n * (b.sub x).dot n) /
          ((b.sub x).cross n - (a.sub x).cross n) := by
      have e : gap n a b x y (-(a.sub x).cross n / ((b.sub x).cross n - (a.sub x).cross n)) 0 =
        (a.sub x).dot n + -(a.sub x).cross n / ((b.sub x).cross n - (a.sub x).cross n) *
          ((b.sub x).dot n - (a.sub x).dot n) := by unfold gap along Pt.sub Pt.dot; grind
      rw [e]; grind
    rw [g, pos_share h]; unfold RayHits; grind

theorem at_end {n x y a b : Pt K} (la : ¬ 0 < (a.sub y).cross n) (lb : 0 < (b.sub y).cross n) :
    ∃ t, 0 ≤ t ∧ t ≤ 1 ∧ Level n a b x y t 1 ∧ (0 < gap n a b x y t 1 ↔ RayHits n y a b) := by
  have e : along x y 1 = along y x 0 := by unfold along; simp only [Pt.mk.injEq]; grind
  obtain ⟨t, t0, t1, l, g⟩ := at_start (y := x) la lb
  refine ⟨t, t0, t1, ?_, ?_⟩
  · unfold Level at *; rw [e]; exact l
  · unfold gap at *; rw [e]; exact g

/-- A point beside the way from `x` up to `y` is ahead of it when it is ahead of the way's point at its level. -/
theorem beside {n x y z : Pt K} (lx : 0 < (z.sub x).cross n) (ly : ¬ 0 < (z.sub y).cross n) :
    ∃ s, 0 ≤ s ∧ s ≤ 1 ∧ (z.sub (along x y s)).cross n = 0 ∧ (0 < (z.sub (along x y s)).dot n ↔ Ahead n x y z) := by
  have e : (z.sub y).cross n = (z.sub x).cross n - (y.sub x).cross n := by unfold Pt.sub Pt.cross; grind
  have h : 0 < (y.sub x).cross n := by grind
  obtain ⟨s0, s1⟩ := share_01 (a := (z.sub x).cross n) h (by grind) (by grind)
  refine ⟨_, s0, s1, ?_, ?_⟩
  · have : (z.sub (along x y ((z.sub x).cross n / (y.sub x).cross n))).cross n =
      (z.sub x).cross n - (z.sub x).cross n / (y.sub x).cross n * (y.sub x).cross n := by
      unfold along Pt.sub Pt.cross; grind
    rw [this]; grind
  · have : (z.sub (along x y ((z.sub x).cross n / (y.sub x).cross n))).dot n =
      ((z.sub x).dot n * (y.sub x).cross n - (y.sub x).dot n * (z.sub x).cross n) / (y.sub x).cross n := by
      have : (z.sub (along x y ((z.sub x).cross n / (y.sub x).cross n))).dot n =
        (z.sub x).dot n - (z.sub x).cross n / (y.sub x).cross n * (y.sub x).dot n := by
        unfold along Pt.sub Pt.dot; grind
      rw [this, share_out (by grind)]
    rw [this, pos_share h]; unfold Ahead; grind

theorem along_0 (a b : Pt K) : along a b 0 = a := by cases a; unfold along; simp only [Pt.mk.injEq]; grind
theorem along_1 (a b : Pt K) : along a b 1 = b := by cases b; unfold along; simp only [Pt.mk.injEq]; grind

theorem share_flip {a b x y : Pt K} (h : Share b a x y) : Share a b x y := by
  obtain ⟨t, s, t0, t1, s0, s1, e⟩ := h
  refine ⟨1 - t, s, by grind, by grind, s0, s1, ?_⟩
  rw [← e]; unfold along; simp only [Pt.mk.injEq]; grind
theorem share_turn {a b x y : Pt K} (h : Share a b y x) : Share a b x y := by
  obtain ⟨t, s, t0, t1, s0, s1, e⟩ := h
  refine ⟨t, 1 - s, t0, t1, by grind, by grind, ?_⟩
  rw [e]; unfold along; simp only [Pt.mk.injEq]; grind

/-- One line of an outline, seen from the two ends of a way up that it does not touch. -/
theorem edge_up {n x y a b : Pt K} (nz : n.dot n ≠ 0) (free : ¬ Share a b x y) (up : 0 ≤ (y.sub x).cross n)
    (rise : (a.sub x).cross n ≤ (b.sub x).cross n) :
    (RayHits n x a b ↔ RayHits n y a b) ↔ (Ahead n x y a ↔ Ahead n x y b) := by
  have ea : (a.sub y).cross n = (a.sub x).cross n - (y.sub x).cross n := by unfold Pt.sub Pt.cross; grind
  have eb : (b.sub y).cross n = (b.sub x).cross n - (y.sub x).cross n := by unfold Pt.sub Pt.cross; grind
  have missX : (0 < (a.sub x).cross n ↔ 0 < (b.sub x).cross n) → ¬ RayHits n x a b := by unfold RayHits; grind
  have missY : (0 < (a.sub y).cross n ↔ 0 < (b.sub y).cross n) → ¬ RayHits n y a b := by unfold RayHits; grind
  have notA : ¬ (0 < (a.sub x).cross n ∧ ¬ 0 < (a.sub y).cross n) → ¬ Ahead n x y a := by unfold Ahead; grind
  have notB : ¬ (0 < (b.sub x).cross n ∧ ¬ 0 < (b.sub y).cross n) → ¬ Ahead n x y b := by unfold Ahead; grind
  have zero : (0 : K) ≤ 0 := by grind
  have one : (0 : K) ≤ 1 := OrderedRing.zero_le_one
  have one' : (1 : K) ≤ 1 := by grind
  by_cases ax : 0 < (a.sub x).cross n
  · by_cases ay : 0 < (a.sub y).cross n
    · grind
    · obtain ⟨s, s0, s1, l, g⟩ := beside ax ay
      rw [← along_0 a b] at l g
      by_cases byy : 0 < (b.sub y).cross n
      · obtain ⟨t, t0, t1, l', g'⟩ := at_end (x := x) ay byy
        have := order_same nz free zero one s0 s1 t0 t1 one one' l l'
        unfold gap at this g'
        rw [along_0] at g
        rw [along_0] at this
        grind
      · obtain ⟨s', s0', s1', l', g'⟩ := beside (x := x) (y := y) (z := b) (by grind) byy
        rw [← along_1 a b] at l' g'
        have := order_same nz free zero one s0 s1 one one' s0' s1' l l'
        unfold gap at this
        rw [along_0] at g this
        rw [along_1] at g' this
        grind
  · by_cases bx : 0 < (b.sub x).cross n
    · obtain ⟨t, t0, t1, l, g⟩ := at_start (y := y) ax bx
      by_cases byy : 0 < (b.sub y).cross n
      · obtain ⟨t', t0', t1', l', g'⟩ := at_end (x := x) (a := a) (b := b) (y := y) (by grind) byy
        have := order_same nz free t0 t1 zero one t0' t1' one one' l l'
        grind
      · obtain ⟨s', s0', s1', l', g'⟩ := beside bx byy
        rw [← along_1 a b] at l' g'
        have := order_same nz free t0 t1 zero one one one' s0' s1' l l'
        unfold gap at this g
        rw [along_1] at g' this
        grind
    · grind

theorem edge_way {n x y a b : Pt K} (nz : n.dot n ≠ 0) (free : ¬ Share a b x y) (up : 0 ≤ (y.sub x).cross n) :
    (RayHits n x a b ↔ RayHits n y a b) ↔ (Ahead n x y a ↔ Ahead n x y b) := by
  by_cases rise : (a.sub x).cross n ≤ (b.sub x).cross n
  · exact edge_up nz free up rise
  · have := edge_up (a := b) (b := a) nz (fun h => free (share_flip h)) up (by grind)
    rw [ray_swap n x a b, ray_swap n y a b, this]; grind

/-- The lines from `p` through some points and back to `first`. -/
def polygon (first : Pt K) : Pt K → List (Pt K) → List (Curve K)
  | p, [] => [.line p first]
  | p, q :: rest => .line p q :: polygon first q rest

/-- Two lines share no point. -/
def Free (c d : Curve K) : Prop :=
  match c, d with
  | .line a b, .line x y => ¬ Share a b x y
  | _, _ => False

theorem inside_cons (root : K → K) (n x a b : Pt K) (rest : List (Curve K)) :
    inside root n x (.line a b :: rest) = (decide (RayHits n x a b) ^^ inside root n x rest) := by
  unfold inside rayCount
  by_cases h : RayHits n x a b <;> simp [h, List.foldr]

theorem polygon_up {root : K → K} {n x y first : Pt K} (nz : n.dot n ≠ 0) (up : 0 ≤ (y.sub x).cross n) :
    ∀ (rest : List (Pt K)) (p : Pt K), (∀ c ∈ polygon first p rest, Free c (.line x y)) →
      (inside root n x (polygon first p rest) ^^ inside root n y (polygon first p rest)) =
        (decide (Ahead n x y p) ^^ decide (Ahead n x y first)) := by
  have step : ∀ a b : Pt K, Free (.line a b) (.line x y) →
      (decide (RayHits n x a b) ^^ decide (RayHits n y a b)) = (decide (Ahead n x y a) ^^ decide (Ahead n x y b)) := by
    intro a b free
    have := edge_way nz free up
    by_cases h1 : RayHits n x a b <;> by_cases h2 : RayHits n y a b <;> by_cases h3 : Ahead n x y a <;>
      by_cases h4 : Ahead n x y b <;> simp_all
  intro rest
  induction rest with
  | nil =>
    intro p free
    have := step p first (free _ (by simp [polygon]))
    simp only [polygon, inside_cons]; simpa [inside] using this
  | cons q rest ih =>
    intro p free
    have h1 := step p q (free _ (by simp [polygon]))
    have h2 := ih q (fun c m => free c (by simp [polygon, m]))
    simp only [polygon, inside_cons]
    generalize inside root n x (polygon first q rest) = i1 at *
    generalize inside root n y (polygon first q rest) = i2 at *
    revert h1 h2
    generalize decide (RayHits n x p q) = r1
    generalize decide (RayHits n y p q) = r2
    generalize decide (Ahead n x y p) = a1
    generalize decide (Ahead n x y q) = a2
    generalize decide (Ahead n x y first) = a3
    revert i1 i2 r1 r2 a1 a2 a3; decide

/-- Going straight without touching a polygon, one stays inside it, or outside. -/
theorem polygon_steady {root : K → K} {n x y p : Pt K} {rest : List (Pt K)} (nz : n.dot n ≠ 0)
    (free : ∀ c ∈ polygon p p rest, Free c (.line x y)) :
    inside root n x (polygon p p rest) = inside root n y (polygon p p rest) := by
  by_cases up : 0 ≤ (y.sub x).cross n
  · have := polygon_up (root := root) nz up rest p free
    revert this; generalize inside root n x _ = a; generalize inside root n y _ = b
    generalize decide (Ahead n x y p) = c; revert a b c; decide
  · have back : ∀ c ∈ polygon p p rest, Free c (.line y x) := by
      intro c m
      have := free c m
      cases c with
      | line a b => exact fun h => this (share_turn h)
      | arc => exact this
    have := polygon_up (root := root) nz (x := y) (y := x) (by unfold Pt.sub Pt.cross at *; grind) rest p back
    revert this; generalize inside root n x _ = a; generalize inside root n y _ = b
    generalize decide (Ahead n y x p) = c; revert a b c; decide

theorem share_part {a b x y : Pt K} {t : K} (t0 : 0 ≤ t) (t1 : t ≤ 1) (h : Share a b x (along x y t)) :
    Share a b x y := by
  obtain ⟨s, u, s0, s1, u0, u1, e⟩ := h
  have := mul_nn u0 t0
  have := mul_nn (a := 1 - u) (b := t) (by grind) t0
  refine ⟨s, u * t, s0, s1, by grind, by grind, ?_⟩
  rw [e]; unfold along; simp only [Pt.mk.injEq]; grind

/-- Every point of a hole made of lines is on one side of an outline of lines that the hole does not touch. -/
theorem hole_one_side {root : K → K} {n p : Pt K} {rest : List (Pt K)} (nz : n.dot n ≠ 0) (first : Pt K) :
    ∀ (hole : List (Pt K)) (q : Pt K),
      (∀ c ∈ polygon p p rest, ∀ d ∈ polygon first q hole, Free c d) →
      ∀ d ∈ polygon first q hole, ∀ x, On d x →
        inside root n x (polygon p p rest) = inside root n q (polygon p p rest) := by
  have piece : ∀ a b x : Pt K, (∀ c ∈ polygon p p rest, Free c (.line a b)) → On (.line a b) x →
      inside root n x (polygon p p rest) = inside root n a (polygon p p rest) := by
    intro a b x free on
    obtain ⟨t, t0, t1, rfl⟩ := on
    refine (polygon_steady nz fun c m => ?_).symm
    have := free c m
    cases c with
    | line => exact fun h => this (share_part t0 t1 h)
    | arc => exact this
  intro hole
  induction hole with
  | nil =>
    intro q free d m x on
    simp only [polygon, List.mem_singleton] at m; subst m
    exact piece q first x (fun c mc => free c mc _ (by simp [polygon])) on
  | cons r hole ih =>
    intro q free d m x on
    have here := fun c mc => free c mc (.line q r) (by simp [polygon])
    simp only [polygon, List.mem_cons] at m
    rcases m with rfl | m
    · exact piece q r x here on
    · rw [ih r (fun c mc d md => free c mc d (by simp [polygon, md])) d m x on]
      exact piece q r r here ⟨1, OrderedRing.zero_le_one, by grind, (along_1 q r).symm⟩

/-! ### A face -/

/-- The numbers that the tests are given: how near an end a crossing is a joint, the least sine of two directions, and
the direction of the ray. -/
structure Limits (K : Type) where
  e : K
  g : K
  n : Pt K

/-- A face's outline: the loop with the largest box, and the other loops, its holes. -/
structure Face (K : Type) where
  box : Box K
  /-- What a trim may leave the box by, along `u` and `v`. -/
  slack : Pt K
  outline : List (Curve K)
  holes : List (List (Curve K))

def Face.trims (f : Face K) : List (Curve K) := f.outline ++ f.holes.flatten

/-- The point of a loop that stands for it: a share of 0.37 along a line, or the start of an arc. -/
def sample : List (Curve K) → Pt K
  | [] => ⟨0, 0⟩
  | .line p q :: _ => along p q (37 / 100)
  | .arc _ _ p _ _ :: _ => p

def Within (box : Box K) (slack : Pt K) (b : Box K) : Prop :=
  box.u0 - slack.u ≤ b.u0 ∧ b.u1 ≤ box.u1 + slack.u ∧ box.v0 - slack.v ≤ b.v0 ∧ b.v1 ≤ box.v1 + slack.v
instance (box : Box K) (slack : Pt K) (b : Box K) : Decidable (Within box slack b) := by unfold Within; infer_instance

def outside (f : Face K) : Bool := f.trims.any fun c => !decide (Within f.box f.slack (boxOf c))

def pairs {α : Type} (test : α → α → Bool) : List α → Bool
  | [] => false
  | a :: rest => rest.any (test a) || pairs test rest

def crossing (l : Limits K) (root : K → K) (f : Face K) : Bool :=
  pairs (fun a b => decide (Crosses l.e l.g (root (radicand a b)) a b)) f.trims

def misplaced (l : Limits K) (root : K → K) (f : Face K) : Bool :=
  f.holes.any (fun h => !inside root l.n (sample h) f.outline) ||
    pairs (fun h k => inside root l.n (sample h) k || inside root l.n (sample k) h) f.holes

theorem pairs_none {α : Type} {test : α → α → Bool} : ∀ {l : List α}, pairs test l = false →
    l.Pairwise fun a b => test a b = false := by
  intro l
  induction l with
  | nil => intro _; exact .nil
  | cons a rest ih =>
    intro h
    simp only [pairs, Bool.or_eq_false_iff, List.any_eq_false] at h
    exact .cons (fun b m => by have := h.1 b m; simpa using this) (ih h.2)

/-- **V.** Without a finding, every point of every trim is in the face's box, to within the slack. -/
theorem nothing_outside {f : Face K} (none : outside f = false) {c : Curve K} (m : c ∈ f.trims) (s : Sound c)
    {x : Pt K} (on : On c x) :
    f.box.u0 - f.slack.u ≤ x.u ∧ x.u ≤ f.box.u1 + f.slack.u ∧ f.box.v0 - f.slack.v ≤ x.v ∧
      x.v ≤ f.box.v1 + f.slack.v := by
  have h := box_holds s on
  have w : Within f.box f.slack (boxOf c) := by
    unfold outside at none; rw [List.any_eq_false] at none
    have := none c m; simpa using this
  unfold Within at w; unfold Box.Has at h; grind

/-- **L.** Without a finding, a point that two trims of the face share is within `e` of an end of one of them, or the
two only touch, or are parallel. -/
theorem nothing_crosses {l : Limits K} {root : K → K} (roots : Roots root) {f : Face K}
    (none : crossing l root f = false) :
    f.trims.Pairwise fun a b => ∀ x, On a x → On b x →
      Touch l.e l.g a b ∨ ¬ OffEnds l.e a x ∨ ¬ OffEnds l.e b x := by
  refine (pairs_none none).imp ?_
  intro a b h x oa ob
  by_cases nt : Touch l.e l.g a b
  · exact .inl nt
  · exact no_crossing (by simpa using h) (roots _ (radicand_nn oa ob nt)) oa ob

/-- A loop made of lines. -/
def Lined (loop : List (Curve K)) : Prop := ∃ p rest, loop = polygon p p rest

/-- No line of one loop has a point of the other. -/
def Clear (a b : List (Curve K)) : Prop := ∀ c ∈ a, ∀ d ∈ b, Free c d

theorem sample_on {p : Pt K} {rest : List (Pt K)} :
    ∃ d ∈ polygon p p rest, On d (sample (polygon p p rest)) := by
  have o : (0 : K) < 1 := OrderedRing.zero_lt_one
  have h : (0 : K) ≤ 37 / 100 ∧ (37 / 100 : K) ≤ 1 :=
    share_01 (by grind) (by grind) (by grind)
  cases rest with
  | nil => exact ⟨.line p p, by simp [polygon], 37 / 100, h.1, h.2, rfl⟩
  | cons q rest => exact ⟨.line p q, by simp [polygon], 37 / 100, h.1, h.2, rfl⟩

/-- A hole of lines that does not touch a loop of lines is where its sample is, whole. -/
theorem hole_whole {root : K → K} {n : Pt K} (nz : n.dot n ≠ 0) {loop hole : List (Curve K)} (a : Lined loop)
    (b : Lined hole) (clear : Clear loop hole) {d : Curve K} (m : d ∈ hole) {x : Pt K} (on : On d x) :
    inside root n x loop = inside root n (sample hole) loop := by
  obtain ⟨p, rest, rfl⟩ := a
  obtain ⟨q, more, rfl⟩ := b
  obtain ⟨d', m', on'⟩ := sample_on (p := q) (rest := more)
  rw [hole_one_side nz q more q clear d m x on, hole_one_side nz q more q clear d' m' _ on']

/-- **N.** Without a finding, a hole lies whole in the outline, where both are made of lines and do not touch. -/
theorem hole_stays {l : Limits K} (nz : l.n.dot l.n ≠ 0) {root : K → K} {f : Face K}
    (none : misplaced l root f = false) {hole : List (Curve K)} (mh : hole ∈ f.holes) (a : Lined f.outline)
    (b : Lined hole) (clear : Clear f.outline hole) {d : Curve K} (m : d ∈ hole) {x : Pt K} (on : On d x) :
    inside root l.n x f.outline = true := by
  rw [hole_whole nz a b clear m on]
  simp only [misplaced, Bool.or_eq_false_iff, List.any_eq_false] at none
  have := none.1 hole mh; simpa using this

/-- **N.** Without a finding, no hole has a point in another, where both are made of lines and do not touch. -/
theorem hole_apart {l : Limits K} (nz : l.n.dot l.n ≠ 0) {root : K → K} {f : Face K}
    (none : misplaced l root f = false) :
    f.holes.Pairwise fun h k => Lined h → Lined k →
      (Clear k h → ∀ d ∈ h, ∀ x, On d x → inside root l.n x k = false) ∧
      (Clear h k → ∀ d ∈ k, ∀ x, On d x → inside root l.n x h = false) := by
  simp only [misplaced, Bool.or_eq_false_iff] at none
  refine (pairs_none none.2).imp ?_
  intro h k t a b
  simp only [Bool.or_eq_false_iff] at t
  exact ⟨fun clear d m x on => by rw [hole_whole nz b a clear m on]; exact t.1,
    fun clear d m x on => by rw [hole_whole nz a b clear m on]; exact t.2⟩

/-! ### Two faces on one surface -/

structure Vec (K : Type) where
  x : K
  y : K
  z : K
@[grind] def Vec.dot (a b : Vec K) : K := a.x * b.x + a.y * b.y + a.z * b.z
@[grind] def Vec.sub (a b : Vec K) : Vec K := ⟨a.x - b.x, a.y - b.y, a.z - b.z⟩

/-- A trimmed surface: its point at two parameters, the parameters it finds for a point, and what of it is face. -/
structure Placed (K : Type) where
  at_ : Pt K → Vec K
  find : Vec K → Pt K
  holds : Pt K → Bool

/-- What `doFacesOverlap` tests at one sample of `a`. -/
def meetsAt (e : K) (a b : Placed K) (x : Pt K) : Bool :=
  let there := a.at_ x
  let y := b.find there
  let apart := (b.at_ y).sub there
  b.holds y && a.holds x && decide (apart.dot apart ≤ e * e)

/-- A plane's frame: its origin and its two unit directions. -/
structure Frame (K : Type) where
  o : Vec K
  x : Vec K
  y : Vec K

def Frame.at_ (f : Frame K) (p : Pt K) : Vec K :=
  ⟨f.o.x + p.u * f.x.x + p.v * f.y.x, f.o.y + p.u * f.x.y + p.v * f.y.y, f.o.z + p.u * f.x.z + p.v * f.y.z⟩
def Frame.find (f : Frame K) (a : Vec K) : Pt K := ⟨(a.sub f.o).dot f.x, (a.sub f.o).dot f.y⟩

/-- The part of the box of `a`'s plane that the box of `b` can reach. -/
def sharedBox (a b : Frame K) (boxA boxB : Box K) : Box K :=
  let corner u v := a.find (b.at_ ⟨u, v⟩)
  let c := [corner boxB.u0 boxB.v0, corner boxB.u1 boxB.v0, corner boxB.u0 boxB.v1, corner boxB.u1 boxB.v1]
  { u0 := c.foldl (fun m p => low m p.u) (corner boxB.u0 boxB.v0).u |> high boxA.u0
    u1 := c.foldl (fun m p => high m p.u) (corner boxB.u0 boxB.v0).u |> low boxA.u1
    v0 := c.foldl (fun m p => low m p.v) (corner boxB.u0 boxB.v0).v |> high boxA.v0
    v1 := c.foldl (fun m p => high m p.v) (corner boxB.u0 boxB.v0).v |> low boxA.v1 }

/-- The 25 samples in a box, none for one narrower than `e`. -/
def samplesIn (e : K) (b : Box K) : List (Pt K) :=
  if b.u1 - b.u0 < e ∨ b.v1 - b.v0 < e then [] else
    [0, 1, 2, 3, 4].flatMap fun i => [0, 1, 2, 3, 4].map fun j =>
      ⟨b.u0 + (b.u1 - b.u0) * ((i + 113 / 100) / (63 / 10)), b.v0 + (b.v1 - b.v0) * ((j + 121 / 100) / (63 / 10))⟩

/-- A plane face: in its box, and inside an odd number of its loops. -/
def Face.on (l : Limits K) (root : K → K) (f : Face K) (frame : Frame K) : Placed K where
  at_ := frame.at_
  find := frame.find
  holds x := decide (f.box.Has x) &&
    (f.outline :: f.holes).foldr (fun loop odd => inside root l.n x loop ^^ odd) false

def overlap (e : K) (a b : Placed K) (samples : List (Pt K)) : Bool := samples.any (meetsAt e a b)

/-- **S.** A finding is true, whatever the surfaces: each face has a point, and the two are at most `e` apart. -/
theorem overlap_true {e : K} {a b : Placed K} {samples : List (Pt K)} (found : overlap e a b samples = true) :
    ∃ x y, a.holds x = true ∧ b.holds y = true ∧ ((b.at_ y).sub (a.at_ x)).dot ((b.at_ y).sub (a.at_ x)) ≤ e * e := by
  simp only [overlap, List.any_eq_true] at found
  obtain ⟨x, _, h⟩ := found
  simp only [meetsAt, Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨x, _, h.1.2, h.1.1, h.2⟩

/-- A plane finds the parameters of its own points, so a true overlap of planes on one plane is seen where it is
sampled. -/
theorem frame_find {f : Frame K} (xx : f.x.dot f.x = 1) (yy : f.y.dot f.y = 1) (xy : f.x.dot f.y = 0) (p : Pt K) :
    f.find (f.at_ p) = p := by
  cases p; unfold Frame.find Frame.at_ Vec.sub Vec.dot at *; simp only [Pt.mk.injEq]; constructor <;> grind

/-! ### What the tests must not say -/

/-- The test of crossings alone lets a hole leave its outline whole, and the test of holes sees it. -/
theorem moved_hole_seen : let l : Limits Rat := ⟨1 / 10000, 1 / 1000000000, ⟨225 / 353, 272 / 353⟩⟩
    let square (u v s : Rat) := polygon (⟨u, v⟩ : Pt Rat) ⟨u, v⟩ [⟨u + s, v⟩, ⟨u + s, v + s⟩, ⟨u, v + s⟩]
    let f : Face Rat := ⟨⟨0, 9, 0, 9⟩, ⟨0, 0⟩, square 0 0 4, [square 6 6 1]⟩
    crossing l id f = false ∧ misplaced l id f = true := by decide +kernel

/-- A hole half out of its outline is seen as a crossing, though its sample is inside. -/
theorem half_out_seen : let l : Limits Rat := ⟨1 / 10000, 1 / 1000000000, ⟨225 / 353, 272 / 353⟩⟩
    let square (u v s : Rat) := polygon (⟨u, v⟩ : Pt Rat) ⟨u, v⟩ [⟨u + s, v⟩, ⟨u + s, v + s⟩, ⟨u, v + s⟩]
    let f : Face Rat := ⟨⟨0, 9, 0, 9⟩, ⟨0, 0⟩, square 0 0 4, [square 3 2 1.5]⟩
    crossing l id f = true ∧ misplaced l id f = false := by decide +kernel

end DrawnTable

#print axioms DrawnTable.mul_nn
#print axioms DrawnTable.mul_pp
#print axioms DrawnTable.sq_nn
#print axioms DrawnTable.lt_of_sq
#print axioms DrawnTable.upper
#print axioms DrawnTable.lower
#print axioms DrawnTable.same_side
#print axioms DrawnTable.minor_upper
#print axioms DrawnTable.reach
#print axioms DrawnTable.quarter_cross
#print axioms DrawnTable.quarter_dot
#print axioms DrawnTable.quarter_holds
#print axioms DrawnTable.quarter_ne
#print axioms DrawnTable.reach_all
#print axioms DrawnTable.side_le
#print axioms DrawnTable.box_holds
#print axioms DrawnTable.on_reaches
#print axioms DrawnTable.same_square
#print axioms DrawnTable.line_circle
#print axioms DrawnTable.half_share
#print axioms DrawnTable.square_share
#print axioms DrawnTable.split_share
#print axioms DrawnTable.shared_is_meeting
#print axioms DrawnTable.no_crossing
#print axioms DrawnTable.radicand_nn
#print axioms DrawnTable.between
#print axioms DrawnTable.mix
#print axioms DrawnTable.order_kept
#print axioms DrawnTable.order_same
#print axioms DrawnTable.share_01
#print axioms DrawnTable.pos_share
#print axioms DrawnTable.share_out
#print axioms DrawnTable.ray_swap
#print axioms DrawnTable.at_start
#print axioms DrawnTable.at_end
#print axioms DrawnTable.beside
#print axioms DrawnTable.along_0
#print axioms DrawnTable.along_1
#print axioms DrawnTable.share_flip
#print axioms DrawnTable.share_turn
#print axioms DrawnTable.edge_up
#print axioms DrawnTable.edge_way
#print axioms DrawnTable.inside_cons
#print axioms DrawnTable.polygon_up
#print axioms DrawnTable.polygon_steady
#print axioms DrawnTable.share_part
#print axioms DrawnTable.hole_one_side
#print axioms DrawnTable.pairs_none
#print axioms DrawnTable.nothing_outside
#print axioms DrawnTable.nothing_crosses
#print axioms DrawnTable.sample_on
#print axioms DrawnTable.hole_whole
#print axioms DrawnTable.hole_stays
#print axioms DrawnTable.hole_apart
#print axioms DrawnTable.overlap_true
#print axioms DrawnTable.frame_find
#print axioms DrawnTable.moved_hole_seen
#print axioms DrawnTable.half_out_seen
