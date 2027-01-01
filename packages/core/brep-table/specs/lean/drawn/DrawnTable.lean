/-!
DrawnTable — the check of a drawn step (`packages/core/brep-table/src/drawn-check.ts`).

`outside`, `crossing`, `misplaced` and `overlap` mirror the four tests on the outline of one face, and on two faces.
Proved, for a face without a finding: every point of every trim is in the face's box, to within the slack
(`nothing_outside`); a point that two trims share is near an end of one of them, or the two only touch or are parallel
(`nothing_crosses`); and a trim of a hole lies in the outline, and in no other hole, whole, where it shares no point with
them (`hole_stays`, `hole_apart`). For `overlap` the other way: a finding is a point that both faces hold
(`overlap_true`).

Two solids that touch in the base and still do are no finding (`covers`): their faces there look opposite ways, and then no
point near is in both (`contact_apart`). Of two faces that lie over each other, nothing else passes (`covers_passes`), so a
contact that the base does not have is told of (`covers_new`). Where the two look the same way, each solid is in the other
(`covers_inside`). Faces that edges join are one solid's, and told of whichever way they look (`covers_joined`).

`hole_stays` and `hole_apart` rest on this: a trim, line or arc, is on one side of a closed run of lines and arcs that it
shares no point with (`trim_keeps_side`). For two arcs it is proved at the line where a point is as far, by its power,
from both circles: an arc is cut where it meets that line, and between the cuts one of the chords stands in for its arc
(`arcs_even`).

Numbers. The proofs hold in every ordered field whose numbers from zero up have the roots that `root` gives (`Roots`),
so also for points whose coordinates are no fractions; the oracle runs the same definitions on fractions. Distances are
compared squared.

Bounds. The code has doubles read from 32-bit words, and its loops close to within their rounding. An arc comes with its
two ends and with how much of its circle it covers: the angles that give them are not modelled, and the test beside the
code holds the ends against the records. Nor are the whole turns at which the code compares the loops of a closed face,
the pairs of the base that it does not tell of again, and the limits of its work; its unit tests have those. That two
trims share no point does not follow from `nothing_crosses`: of a trim that touches the outline or another hole, nothing
is said but for its own point. That the
flags of a table give the outsides of its solids, and that edges join no two solids, are premises; which faces a walk
along the edges joins is given, as `joined`. What a kernel would draw is not modelled at all.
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

/-- Whether a point is inside the circle of an arc. -/
def InDisc (c : Pt K) (r : K) (x : Pt K) : Prop := (x.sub c).dot (x.sub c) < r * r
instance (c : Pt K) (r : K) (x : Pt K) : Decidable (InDisc c r x) := by unfold InDisc; infer_instance

/-- Whether the ray from a point inside the circle of an arc leaves it through the arc from `p` to `q`, counter-clockwise:
by the levels of the ends, or, where the ray does not run between them, by the side of the chord the point is on. -/
def Leaves (n x p q : Pt K) : Prop :=
  let s0 := (p.sub x).cross n
  let s1 := (q.sub x).cross n
  let place := s0 * (q.sub x).dot n - s1 * (p.sub x).dot n
  if (0 < s0 ↔ ¬ 0 < s1) then s1 < s0 else place < 0 ∨ place = 0 ∧ (p.sub x).dot n < (q.sub x).dot n
instance (n x p q : Pt K) : Decidable (Leaves n x p q) := by unfold Leaves; infer_instance

/-- Whether the ray from `x` along `n` crosses a trim an odd number of times. An arc is its chord and its circle. -/
def Hits (n x : Pt K) : Curve K → Prop
  | .line p q => RayHits n x p q
  | .arc c r p q span => if span = .whole then InDisc c r x else if InDisc c r x then Leaves n x p q else RayHits n x p q
instance (n x : Pt K) (c : Curve K) : Decidable (Hits n x c) := by cases c <;> unfold Hits <;> infer_instance

/-- `isInCurves`: an odd number of crossings. -/
def inside (n x : Pt K) : List (Curve K) → Bool
  | [] => false
  | c :: rest => decide (Hits n x c) ^^ inside n x rest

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

/-! An arc, seen from the two ends of a way that it does not touch. What the chord says of it is `edge_way`; the circle
adds the points between the chord and the arc, `Right` of the chord. -/

/-- Right of the way from `p` to `q`; on it, the side to which the ray goes. -/
def Right (n x p q : Pt K) : Prop :=
  let side := (q.sub p).cross (x.sub p)
  let rise := (q.sub p).cross n
  side < 0 ∨ side = 0 ∧ (rise < 0 ∨ rise = 0 ∧ 0 < (q.sub p).dot n)
instance (n x p q : Pt K) : Decidable (Right n x p q) := by unfold Right; infer_instance

theorem sign_mul {a b : K} (h : 0 < b) : (a * b < 0 ↔ a < 0) ∧ (a * b = 0 ↔ a = 0) := by
  have p : a < 0 → a * b < 0 := fun l => by have := mul_pp (a := -a) (b := b) (by grind) h; grind
  have q : 0 < a → 0 < a * b := fun l => mul_pp l h
  have z : a = 0 → a * b = 0 := fun e => by rw [e]; grind
  have t : a < 0 ∨ a = 0 ∨ 0 < a := by grind
  generalize a * b = c at *
  grind

theorem place_side (n x p q : Pt K) :
    (p.sub x).cross n * (q.sub x).dot n - (q.sub x).cross n * (p.sub x).dot n =
      (q.sub p).cross (x.sub p) * n.dot n := by unfold Pt.sub Pt.cross Pt.dot; grind

theorem leaves_number {s0 s1 d0 d1 place side : K} (lt : place < 0 ↔ side < 0) (eq : place = 0 ↔ side = 0)
    (mid : place = 0 → (0 < s0 ↔ ¬ 0 < s1) ∨ s0 = s1) :
    (if (0 < s0 ↔ ¬ 0 < s1) then s1 < s0 else place < 0 ∨ place = 0 ∧ d0 < d1) ↔
      (((0 < s0 ↔ ¬ 0 < s1) ∧ if s1 < s0 then 0 < place else place < 0) ↔
        ¬ (side < 0 ∨ side = 0 ∧ (s1 - s0 < 0 ∨ s1 - s0 = 0 ∧ 0 < d1 - d0))) := by
  by_cases b : (0 < s0 ↔ ¬ 0 < s1)
  · simp only [b, ite_true, true_and]
    by_cases h : s1 < s0
    · simp only [h, ite_true]; grind
    · simp only [h, ite_false]; grind
  · simp only [b, ite_false, false_and]
    grind

theorem share_back {a b d m : K} (h : 0 < d) (e : a * d = m * b) : a = m / d * b := by
  have o : d * d⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  rw [Field.div_eq_mul_inv]; grind

theorem chord_depth {c p q : Pt K} {r : K} (np : (p.sub c).dot (p.sub c) = r * r) (nq : (q.sub c).dot (q.sub c) = r * r)
    (t : K) : t * (1 - t) * (q.sub p).dot (q.sub p) = r * r - ((along p q t).sub c).dot ((along p q t).sub c) := by
  unfold along Pt.sub Pt.dot at *; grind

/-- A point of the line through two points of a circle, inside the circle, is between the two. -/
theorem on_chord {c p q x : Pt K} {r : K} (np : (p.sub c).dot (p.sub c) = r * r) (nq : (q.sub c).dot (q.sub c) = r * r)
    (ne : p ≠ q) (disc : InDisc c r x) (line : (q.sub p).cross (x.sub p) = 0) :
    ∃ t, 0 < t ∧ t < 1 ∧ x = along p q t := by
  have d : 0 < (q.sub p).dot (q.sub p) := by
    have h1 := sq_nn (q.sub p).u
    have h2 := sq_nn (q.sub p).v
    by_cases z : 0 < (q.sub p).dot (q.sub p)
    · exact z
    · exfalso; apply ne
      have u : (q.sub p).u * (q.sub p).u = 0 := by unfold Pt.dot at z; grind
      have v : (q.sub p).v * (q.sub p).v = 0 := by unfold Pt.dot at z; grind
      have := Field.of_mul_eq_zero u
      have := Field.of_mul_eq_zero v
      cases p; cases q; simp only [Pt.sub, Pt.mk.injEq] at *; grind
  have e : x = along p q ((x.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p)) := by
    have hu : (x.sub p).u * (q.sub p).dot (q.sub p) = (x.sub p).dot (q.sub p) * (q.sub p).u := by
      unfold Pt.sub Pt.cross Pt.dot at *; grind
    have hv : (x.sub p).v * (q.sub p).dot (q.sub p) = (x.sub p).dot (q.sub p) * (q.sub p).v := by
      unfold Pt.sub Pt.cross Pt.dot at *; grind
    have hu := share_back d hu
    have hv := share_back d hv
    generalize (x.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p) = t at *
    cases x; unfold along; simp only [Pt.sub, Pt.mk.injEq] at *; constructor <;> grind
  generalize (x.sub p).dot (q.sub p) / (q.sub p).dot (q.sub p) = t at e
  have key : t * (1 - t) * (q.sub p).dot (q.sub p) = r * r - (x.sub c).dot (x.sub c) := by
    rw [e]; exact chord_depth np nq t
  have pos : 0 < t * (1 - t) * (q.sub p).dot (q.sub p) := by unfold InDisc at disc; grind
  have pos' : 0 < t * (1 - t) := by
    by_cases h : 0 < t * (1 - t)
    · exact h
    · have := mul_nn (a := -(t * (1 - t))) (b := (q.sub p).dot (q.sub p)) (by grind) (by grind)
      grind
  refine ⟨t, ?_, ?_, e⟩
  · by_cases h : 0 < t
    · exact h
    · have := mul_nn (a := -t) (b := 1 - t) (by grind) (by grind); grind
  · by_cases h : t < 1
    · exact h
    · have := mul_nn (a := t) (b := t - 1) (by grind) (by grind); grind

/-- Inside the circle, the arc is hit where its chord is, but for the points right of the chord. -/
theorem leaves_right {n c p q x : Pt K} {r : K} (nn : 0 < n.dot n) (np : (p.sub c).dot (p.sub c) = r * r)
    (nq : (q.sub c).dot (q.sub c) = r * r) (ne : p ≠ q) (disc : InDisc c r x) :
    Leaves n x p q ↔ (RayHits n x p q ↔ ¬ Right n x p q) := by
  have e := place_side n x p q
  obtain ⟨m1, m2⟩ := sign_mul (a := (q.sub p).cross (x.sub p)) nn
  have r : (q.sub p).cross n = (q.sub x).cross n - (p.sub x).cross n := by unfold Pt.sub Pt.cross; grind
  have l : (q.sub p).dot n = (q.sub x).dot n - (p.sub x).dot n := by unfold Pt.sub Pt.dot; grind
  have mid : (q.sub p).cross (x.sub p) = 0 →
      (0 < (p.sub x).cross n ↔ ¬ 0 < (q.sub x).cross n) ∨ (p.sub x).cross n = (q.sub x).cross n := by
    intro z
    obtain ⟨t, t0, t1, et⟩ := on_chord np nq ne disc z
    have h0 : (p.sub x).cross n = -(t * (q.sub p).cross n) := by rw [et]; unfold along Pt.sub Pt.cross; grind
    have h1 : (q.sub x).cross n = (1 - t) * (q.sub p).cross n := by rw [et]; unfold along Pt.sub Pt.cross; grind
    rw [h0, h1]
    generalize (q.sub p).cross n = m
    by_cases a : 0 < m
    · have := mul_pp t0 a; have := mul_pp (a := 1 - t) (by grind) a; left; grind
    · by_cases b : m = 0
      · right; rw [b]; grind
      · have := mul_pp (b := -m) t0 (by grind); have := mul_pp (a := 1 - t) (b := -m) (by grind) (by grind); left; grind
  rw [← m2] at mid
  rw [← e] at m1 m2 mid
  unfold Leaves RayHits Right
  simp only [r, l]
  exact leaves_number m1 m2 mid

theorem sq_zero {a : K} (h : a * a = 0) : a = 0 := by rcases Field.of_mul_eq_zero h with h | h <;> exact h

theorem apart {p q : Pt K} (ne : p ≠ q) : 0 < (q.sub p).dot (q.sub p) := by
  have h1 := sq_nn (q.sub p).u
  have h2 := sq_nn (q.sub p).v
  by_cases z : 0 < (q.sub p).dot (q.sub p)
  · exact z
  · exfalso; apply ne
    have := sq_zero (a := (q.sub p).u) (by unfold Pt.dot at z; grind)
    have := sq_zero (a := (q.sub p).v) (by unfold Pt.dot at z; grind)
    cases p; cases q; simp only [Pt.sub, Pt.mk.injEq] at *; grind

/-- `way_over`, by the levels `sY - tm` and `sY + (1 - t)m` of `p` and `q` and the sine `w` of the two ways. -/
theorem way_signs {a a' b b' y m k w sw sw' : K} (ha : 0 ≤ a) (ha' : 0 ≤ a') (hy : y = a + a')
    (hb : (0 < b ↔ 0 < m) ∧ (b < 0 ↔ m < 0)) (hb' : (0 < b' ↔ 0 < m) ∧ (b' < 0 ↔ m < 0)) (hm : m = b + b')
    (h1 : (0 < sw ↔ 0 < w ∧ sw ≠ 0) ∧ (sw < 0 ↔ w < 0 ∧ sw ≠ 0)) (h1' : (0 < sw' ↔ w < 0 ∧ sw' ≠ 0) ∧ (sw' < 0 ↔ 0 < w ∧ sw' ≠ 0))
    (z : sw = 0 → w = 0 ∨ a = 0) (z' : sw' = 0 → w = 0 ∨ a' = 0) (zz : ¬ (sw = 0 ∧ sw' = 0 ∧ w ≠ 0))
    (flat : m = 0 → k ≠ 0 ∧ (0 < y → (0 < w ↔ 0 < k) ∧ (w < 0 ↔ k < 0) ∧ (sw = 0 ↔ a = 0) ∧ (sw' = 0 ↔ a' = 0)) ∧
      (y = 0 → w = 0)) :
    ((((0 < a - b ↔ ¬ 0 < a + b') ∧ if a + b' < a - b then 0 < sw else sw < 0) ↔
        ¬ (sw < 0 ∨ sw = 0 ∧ (m < 0 ∨ m = 0 ∧ 0 < k))) ↔
      (((0 < -a' - b ↔ ¬ 0 < b' - a') ∧ if b' - a' < -a' - b then 0 < sw' else sw' < 0) ↔
        ¬ (sw' < 0 ∨ sw' = 0 ∧ (m < 0 ∨ m = 0 ∧ 0 < k)))) ↔
      ((0 < a - b ∧ ¬ 0 < -a' - b ∧ w < 0) ↔ (0 < a + b' ∧ ¬ 0 < b' - a' ∧ 0 < w)) := by
  by_cases m0 : m = 0
  · obtain ⟨k0, f1, f2⟩ := flat m0
    have b0 : b = 0 := by grind
    have b0' : b' = 0 := by grind
    clear flat hb hb' z z'
    subst b0 b0' hy
    by_cases y0 : 0 < a + a'
    · obtain ⟨g1, g2, g3, g4⟩ := f1 y0
      clear f1 f2; grind
    · have := f2 (by grind); grind
  · by_cases mp : 0 < m
    · have n1 : ¬ a + b' < a - b := by grind
      have n2 : ¬ b' - a' < -a' - b := by grind
      simp only [n1, n2, ite_false]; grind
    · have n1 : a + b' < a - b := by grind
      have n2 : b' - a' < -a' - b := by grind
      simp only [n1, n2, ite_true]; grind

theorem sign_scale {a b : K} (h : 0 < b) : (0 < b * a ↔ 0 < a) ∧ (b * a < 0 ↔ a < 0) := by
  have h1 := sign_mul (a := a) h
  have h2 := sign_mul (a := -a) h
  constructor <;> grind

/-- Where a way up passes between `p` and `q`, their being ahead of it changes as the sides of its two ends do. -/
theorem way_over {n p q x y : Pt K} {t s : K} (nn : 0 < n.dot n) (ne : p ≠ q) (t0 : 0 < t) (t1 : t < 1) (s0 : 0 ≤ s)
    (s1 : s ≤ 1) (z : along p q t = along x y s) (up : 0 ≤ (y.sub x).cross n) :
    ((RayHits n x p q ↔ ¬ Right n x p q) ↔ (RayHits n y p q ↔ ¬ Right n y p q)) ↔
      (Ahead n x y p ↔ Ahead n x y q) := by
  have zu : p.u + t * (q.u - p.u) = x.u + s * (y.u - x.u) := by unfold along at z; exact congrArg Pt.u z
  have zv : p.v + t * (q.v - p.v) = x.v + s * (y.v - x.v) := by unfold along at z; exact congrArg Pt.v z
  let w := (y.sub x).cross (q.sub p)
  let m := (q.sub p).cross n
  let k := (q.sub p).dot n
  let y' := (y.sub x).cross n
  have px : (p.sub x).cross n = s * y' - t * m := by simp only [y', m]; unfold Pt.sub Pt.cross; grind
  have qx : (q.sub x).cross n = s * y' + (1 - t) * m := by simp only [y', m]; unfold Pt.sub Pt.cross; grind
  have py : (p.sub y).cross n = -((1 - s) * y') - t * m := by simp only [y', m]; unfold Pt.sub Pt.cross; grind
  have qy : (q.sub y).cross n = (1 - t) * m - (1 - s) * y' := by simp only [y', m]; unfold Pt.sub Pt.cross; grind
  have sx : (q.sub p).cross (x.sub p) = s * w := by simp only [w]; unfold Pt.sub Pt.cross; grind
  have sy : (q.sub p).cross (y.sub p) = (1 - s) * -w := by simp only [w]; unfold Pt.sub Pt.cross; grind
  have ap : (p.sub x).dot n * (y.sub x).cross n - (y.sub x).dot n * (p.sub x).cross n = t * (-w * n.dot n) := by
    simp only [w]; unfold Pt.sub Pt.cross Pt.dot; grind
  have aq : (q.sub x).dot n * (y.sub x).cross n - (y.sub x).dot n * (q.sub x).cross n = (1 - t) * (w * n.dot n) := by
    simp only [w]; unfold Pt.sub Pt.cross Pt.dot; grind
  have hx := place_side n x p q
  have hy := place_side n y p q
  rw [sx] at hx; rw [sy] at hy
  have flat : w * n.dot n = y' * k - m * (y.sub x).dot n := by
    simp only [w, y', m, k]; unfold Pt.sub Pt.cross Pt.dot; grind
  have size : m * m + k * k = (q.sub p).dot (q.sub p) * n.dot n := by
    simp only [m, k]; unfold Pt.sub Pt.cross Pt.dot; grind
  have big := mul_pp (apart ne) nn
  have t1' : 0 < 1 - t := by grind
  have o1 := sign_mul (a := s * w) nn
  have o2 := sign_mul (a := -(s * w)) nn
  have o3 := sign_mul (a := (1 - s) * -w) nn
  have o4 := sign_mul (a := -((1 - s) * -w)) nn
  have pp1 : 0 < s * w * n.dot n ↔ 0 < s * w := by grind
  have pp2 : 0 < (1 - s) * -w * n.dot n ↔ 0 < (1 - s) * -w := by grind
  have ap' : 0 < t * (-w * n.dot n) ↔ w < 0 := by
    rw [(sign_scale t0).1]; have := sign_mul (a := w) nn; grind
  have aq' : 0 < (1 - t) * (w * n.dot n) ↔ 0 < w := by
    rw [(sign_scale t1').1]; have := sign_mul (a := -w) nn; grind
  unfold RayHits Right Ahead
  simp only [hx, hy, ap, aq, sx, sy, pp1, pp2, ap', aq', o1.1, o3.1]
  rw [px, qx, py, qy]
  have side : ∀ {l : K}, 0 ≤ l → ∀ v : K, (0 < l * v ↔ 0 < v ∧ l * v ≠ 0) ∧ (l * v < 0 ↔ v < 0 ∧ l * v ≠ 0) := by
    intro l l0 v
    by_cases e : 0 < l
    · have := sign_scale (a := v) e; grind
    · have : l = 0 := by grind
      rw [this]; grind
  have zero : ∀ l v : K, l * v = 0 → l = 0 ∨ v = 0 := fun l v h => Field.of_mul_eq_zero h
  have s1' : 0 ≤ 1 - s := by grind
  refine way_signs (y := y') (m := m) (k := k) (w := w) (mul_nn s0 up) (mul_nn s1' up) (by grind) (sign_scale t0)
    (sign_scale t1') (by grind) (side s0 w) ?_ ?_ ?_ ?_ ?_
  · have := side s1' (-w); grind
  · intro e; rcases zero _ _ e with h | h
    · right; rw [h]; grind
    · left; exact h
  · intro e; rcases zero _ _ e with h | h
    · right; rw [h]; grind
    · left; grind
  · rintro ⟨e, e', no⟩
    have := (zero _ _ e).resolve_right no
    have := (zero _ _ e').resolve_right (by grind)
    grind
  · intro m0
    have k0 : k ≠ 0 := by intro k0; rw [m0, k0] at size; grind
    rw [m0] at flat
    have flat : w * n.dot n = y' * k := by grind
    refine ⟨k0, fun yp => ?_, fun y0 => ?_⟩
    · have h1 := sign_scale (a := k) yp
      have h2 := sign_mul (a := w) nn
      have h3 := sign_mul (a := -w) nn
      have w0 : w ≠ 0 := by grind
      refine ⟨by grind, by grind, ?_, ?_⟩
      · constructor <;> intro e
        · rw [(zero _ _ e).resolve_right w0]; grind
        · rw [(zero _ _ e).resolve_right (by grind)]; grind
      · constructor <;> intro e
        · rw [(zero _ _ e).resolve_right (by grind)]; grind
        · rw [(zero _ _ e).resolve_right (by grind)]; grind
    · rw [y0] at flat
      exact (sign_mul nn).2.mp (by grind)

/-- From inside a circle to a point that is not, a straight way meets the circle. -/
theorem exit {root : K → K} (roots : Roots root) {c a b : Pt K} {r : K} (ha : InDisc c r a) (hb : ¬ InDisc c r b) :
    ∃ t, 0 ≤ t ∧ t ≤ 1 ∧ ((along a b t).sub c).dot ((along a b t).sub c) = r * r := by
  let A := (b.sub a).dot (b.sub a)
  let B := (a.sub c).dot (b.sub a)
  let C := (a.sub c).dot (a.sub c) - r * r
  have value : ∀ t, ((along a b t).sub c).dot ((along a b t).sub c) - r * r = A * t * t + 2 * B * t + C := by
    intro t; simp only [A, B, C]; unfold along Pt.sub Pt.dot; grind
  have c0 : C < 0 := by simp only [C]; unfold InDisc at ha; grind
  have f1 : 0 ≤ A + 2 * B + C := by
    have := value 1; rw [along_1] at this; unfold InDisc at hb; grind
  have a0 : 0 < A := apart (by intro e; subst e; exact hb ha)
  have ac := mul_pp (a := -C) (b := A) (by grind) a0
  have bb := sq_nn B
  have real := roots (B * B - A * C) (by grind)
  generalize root (B * B - A * C) = h at real
  have key : ∀ g : K, 0 ≤ g → g * g = B * B - A * C → ∃ t, 0 ≤ t ∧ t ≤ 1 ∧
      ((along a b t).sub c).dot ((along a b t).sub c) = r * r := by
    intro g g0 gg
    have low : 0 ≤ g - B := by
      by_cases l : 0 ≤ g - B
      · exact l
      · have := mul_pp (a := B - g) (b := B + g) (by grind) (by grind); grind
    have ab : 0 < A + B := by grind
    have top : g - B ≤ A := by
      by_cases l : g - B ≤ A
      · exact l
      · have h1 := mul_pp (a := g - (A + B)) (b := g + (A + B)) (by grind) (by grind)
        have h2 := mul_nn (a := A) (b := A + 2 * B + C) (by grind) f1
        grind
    obtain ⟨t0, t1⟩ := share_01 a0 low top
    refine ⟨(g - B) / A, t0, t1, ?_⟩
    have v := value ((g - B) / A)
    have e : A * ((g - B) / A) = g - B := by
      have o : A * A⁻¹ = 1 := Field.mul_inv_cancel (by grind)
      rw [Field.div_eq_mul_inv]; grind
    generalize (g - B) / A = t at *
    have : A * (A * t * t + 2 * B * t + C) = 0 := by
      have : A * (A * t * t + 2 * B * t + C) = (A * t) * (A * t) + 2 * B * (A * t) + A * C := by grind
      rw [this, e]; grind
    have := (Field.of_mul_eq_zero this).resolve_left (by grind)
    grind
  by_cases h0 : 0 ≤ h
  · exact key h h0 real
  · exact key (-h) (by grind) (by grind)

/-- Of three points of a circle, one that is a sum of shares of the others has them equal, or less than the shares. -/
theorem shares {x y z : Pt K} {r a b g : K} (nx : x.dot x = r * r) (ny : y.dot y = r * r) (nz : z.dot z = r * r)
    (hb : 0 < b) (hg : 0 < g) (u : a * x.u = b * y.u + g * z.u) (v : a * x.v = b * y.v + g * z.v) (l : b + g ≤ a) :
    y = z := by
  have h1 : a * a * (r * r) = b * b * (r * r) + g * g * (r * r) + 2 * (b * g) * y.dot z := by
    have e : a * a * (r * r) = (a * x.u) * (a * x.u) + (a * x.v) * (a * x.v) := by rw [← nx]; unfold Pt.dot; grind
    rw [e, u, v]; unfold Pt.dot at *; grind
  have h2 := mul_nn (a := a - (b + g)) (b := a + (b + g)) (by grind) (by grind)
  have h3 := mul_nn h2 (sq_nn r)
  have bg := mul_pp hb hg
  have h4 : 0 ≤ (b * g) * (y.dot z - r * r) := by grind
  have h5 : 0 ≤ y.dot z - r * r := by
    by_cases l : 0 ≤ y.dot z - r * r
    · exact l
    · have := mul_pp (b := -(y.dot z - r * r)) bg (by grind); grind
  have h6 : (z.sub y).dot (z.sub y) = 2 * (r * r) - 2 * y.dot z := by unfold Pt.sub Pt.dot at *; grind
  by_cases e : y = z
  · exact e
  · have := apart e; grind

theorem one_way {x y : Pt K} {r a b : K} (hr : 0 < r) (nx : x.dot x = r * r) (ny : y.dot y = r * r) (ha : 0 < a)
    (hb : 0 < b) (u : a * x.u = b * y.u) (v : a * x.v = b * y.v) : x = y := by
  have h1 : (a * a - b * b) * (r * r) = 0 := by
    have e : a * a * (r * r) = (a * x.u) * (a * x.u) + (a * x.v) * (a * x.v) := by rw [← nx]; unfold Pt.dot; grind
    rw [u, v] at e; unfold Pt.dot at *; grind
  have rr := mul_pp hr hr
  have h2 := (Field.of_mul_eq_zero h1).resolve_right (by grind)
  have ab : a = b := by rcases same_square (a := a) (b := b) (by grind) with h | h <;> grind
  subst ab
  have hu : a * (x.u - y.u) = 0 := by grind
  have hv : a * (x.v - y.v) = 0 := by grind
  have := (Field.of_mul_eq_zero hu).resolve_left (by grind)
  have := (Field.of_mul_eq_zero hv).resolve_left (by grind)
  cases x; cases y; simp only [Pt.mk.injEq]; grind

/-- A point of the circle right of the chord, or on it, is on the arc. -/
theorem right_on_arc {p q x : Pt K} {r : K} {span : Span} (hr : 0 < r) (np : p.dot p = r * r) (nq : q.dot q = r * r)
    (nx : x.dot x = r * r) (w : Turns span p q) (h : (q.sub p).cross (x.sub p) ≤ 0) : Holds span p q x := by
  have h : 0 ≤ x.cross q + q.cross p + p.cross x := by unfold Pt.sub Pt.cross at *; grind
  have iu : x.cross q * p.u + q.cross p * x.u + p.cross x * q.u = 0 := by unfold Pt.cross; grind
  have iv : x.cross q * p.v + q.cross p * x.v + p.cross x * q.v = 0 := by unfold Pt.cross; grind
  have self : ∀ a : Pt K, a.cross a = 0 := by intro a; unfold Pt.cross; grind
  have flip : ∀ a b : Pt K, a.cross b = -b.cross a := by intro a b; unfold Pt.cross; grind
  cases span with
  | whole => trivial
  | minor =>
    obtain ⟨pq, w⟩ := w
    have w' : q.cross p ≤ 0 := by rw [flip]; grind
    by_cases z : q.cross p = 0
    · -- The ends are opposite.
      by_cases g : 0 ≤ p.cross x
      · by_cases a : 0 ≤ x.cross q
        · exact ⟨g, a⟩
        · exact absurd (one_way (a := p.cross x) (b := -x.cross q) hr nq np (by grind) (by grind) (by grind) (by grind)).symm pq
      · exact absurd (one_way (a := x.cross q) (b := -p.cross x) hr np nq (by grind) (by grind) (by grind) (by grind)) pq
    · by_cases g : 0 ≤ p.cross x
      · by_cases a : 0 ≤ x.cross q
        · exact ⟨g, a⟩
        · have := shares (x := q) (y := x) (z := p) (r := r) (a := p.cross x) (b := -q.cross p) (g := -x.cross q) nq nx np
            (by grind) (by grind) (by grind) (by grind) (by grind)
          subst this; rw [self] at g h; grind
      · have := shares (x := p) (y := x) (z := q) (r := r) (a := x.cross q) (b := -q.cross p) (g := -p.cross x) np nx nq
          (by grind) (by grind) (by grind) (by grind) (by grind)
        subst this; rw [self] at h; grind
  | major =>
    rintro ⟨a, b⟩
    have w : 0 < q.cross p := w
    have := shares (x := x) (y := p) (z := q) (r := r) (a := q.cross p) (b := q.cross x) (g := x.cross p) nx np nq a b
      (by have := flip q x; have := flip x p; grind) (by have := flip q x; have := flip x p; grind)
      (by have := flip q x; have := flip x p; grind)
    subst this; rw [self] at w; grind

/-- Two trims, or a trim and a way, have no point in common. -/
def Free (c d : Curve K) : Prop := ∀ x, On c x → ¬ On d x

theorem along_between {a b : Pt K} {t s l : K} : along (along a b t) (along a b s) l = along a b (t + l * (s - t)) := by
  unfold along; simp only [Pt.mk.injEq]; constructor <;> grind

theorem along_back {a b : Pt K} {t : K} : along b a t = along a b (1 - t) := by
  unfold along; simp only [Pt.mk.injEq]; constructor <;> grind

theorem side_along (p q x y : Pt K) (t : K) :
    (q.sub p).cross ((along x y t).sub p) = (q.sub p).cross (x.sub p) + t * ((q.sub p).cross (y.sub p) - (q.sub p).cross (x.sub p)) := by
  unfold along Pt.sub Pt.cross; grind

theorem side_mix {a b t : K} (t0 : 0 ≤ t) (t1 : t ≤ 1) (ha : a ≤ 0) (hb : b ≤ 0) : a + t * (b - a) ≤ 0 := by
  have := mul_nn t0 (b := -b) (by grind)
  have := mul_nn (a := 1 - t) (b := -a) (by grind) (by grind)
  grind

/-- A way that starts inside the circle, stays right of the chord and does not touch the arc ends inside the circle. -/
theorem stays_in {root : K → K} (roots : Roots root) {c p q a b : Pt K} {r : K} {span : Span}
    (s : Sound (.arc c r p q span)) (free : Free (.arc c r p q span) (.line a b)) (ha : InDisc c r a)
    (la : (q.sub p).cross (a.sub p) ≤ 0) (lb : (q.sub p).cross (b.sub p) ≤ 0) : InDisc c r b := by
  by_cases hb : InDisc c r b
  · exact hb
  · exfalso
    obtain ⟨t, t0, t1, e⟩ := exit roots ha hb
    obtain ⟨hr, np, nq, w⟩ := s
    refine free (along a b t) ⟨e, right_on_arc hr np nq e w ?_⟩ ⟨t, t0, t1, rfl⟩
    have h := side_mix t0 t1 la lb
    rw [← side_along] at h
    unfold Pt.sub Pt.cross at *; grind

theorem free_part {c : Curve K} {x y : Pt K} (free : Free c (.line x y)) {t s : K} (t0 : 0 ≤ t) (t1 : t ≤ 1) (s0 : 0 ≤ s)
    (s1 : s ≤ 1) : Free c (.line (along x y t) (along x y s)) := by
  intro z oz ⟨l, l0, l1, e⟩
  refine free z oz ⟨t + l * (s - t), ?_, ?_, by rw [e, along_between]⟩
  · exact (mix l0 l1 t0 t1 s0 s1).1
  · exact (mix l0 l1 t0 t1 s0 s1).2

theorem ends_on {c p q : Pt K} {r : K} {span : Span} (s : Sound (.arc c r p q span)) :
    On (.arc c r p q span) p ∧ On (.arc c r p q span) q := by
  obtain ⟨hr, np, nq, w⟩ := s
  have self : ∀ a : Pt K, a.cross a = 0 := by intro a; unfold Pt.cross; grind
  refine ⟨⟨np, ?_⟩, ⟨nq, ?_⟩⟩ <;> cases span <;> simp only [OnArc, Holds, Turns, self] at * <;> grind

/-- What the circle adds to the chord is there at both ends of a way that touches neither the arc nor the chord. -/
theorem cap_steady {root : K → K} (roots : Roots root) {n c p q x y : Pt K} {r : K} {span : Span}
    (s : Sound (.arc c r p q span)) (ne : p ≠ q) (free : Free (.arc c r p q span) (.line x y)) (chord : ¬ Share p q x y) :
    (InDisc c r x ∧ Right n x p q) → (InDisc c r y ∧ Right n y p q) := by
  rintro ⟨dx, rx⟩
  obtain ⟨hr, np, nq, w⟩ := id s
  have zero : (0 : K) ≤ 0 := by grind
  have one : (0 : K) ≤ 1 := OrderedRing.zero_le_one
  have one' : (1 : K) ≤ 1 := by grind
  have off : ∀ t, 0 ≤ t → t ≤ 1 → InDisc c r (along x y t) → (q.sub p).cross ((along x y t).sub p) ≠ 0 := by
    intro t t0 t1 d e
    obtain ⟨l, l0, l1, el⟩ := on_chord np nq ne d e
    exact chord ⟨l, t, by grind, by grind, t0, t1, el.symm⟩
  have lx : (q.sub p).cross (x.sub p) < 0 := by
    have := off 0 zero one (by rw [along_0]; exact dx)
    rw [along_0] at this; unfold Right at rx; grind
  by_cases ly : (q.sub p).cross (y.sub p) ≤ 0
  · have dy := stays_in roots s free dx (by grind) ly
    have := off 1 one one' (by rw [along_1]; exact dy)
    rw [along_1] at this
    exact ⟨dy, by unfold Right; grind⟩
  · exfalso
    have den : 0 < (q.sub p).cross (y.sub p) - (q.sub p).cross (x.sub p) := by grind
    obtain ⟨t0, t1⟩ := share_01 (a := -(q.sub p).cross (x.sub p)) den (by grind) (by grind)
    have e : (q.sub p).cross ((along x y (-(q.sub p).cross (x.sub p) / ((q.sub p).cross (y.sub p) - (q.sub p).cross (x.sub p)))).sub p) = 0 := by
      rw [side_along]
      have o := Field.mul_inv_cancel (a := (q.sub p).cross (y.sub p) - (q.sub p).cross (x.sub p)) (by grind)
      rw [Field.div_eq_mul_inv]; grind
    generalize -(q.sub p).cross (x.sub p) / ((q.sub p).cross (y.sub p) - (q.sub p).cross (x.sub p)) = t at *
    refine off t t0 t1 (stays_in roots s ?_ dx (by grind) (by rw [e]; exact zero)) e
    have := free_part free zero one t0 t1
    rwa [along_0] at this

theorem free_back {c : Curve K} {x y : Pt K} (free : Free c (.line x y)) : Free c (.line y x) := by
  have := free_part free (t := 1) (s := 0) OrderedRing.zero_le_one (by grind) (by grind) OrderedRing.zero_le_one
  rwa [along_0, along_1] at this

/-- One arc of an outline, seen from the two ends of a way up that it does not touch. -/
theorem arc_way {root : K → K} (roots : Roots root) {n c p q x y : Pt K} {r : K} {span : Span} (nn : 0 < n.dot n)
    (s : Sound (.arc c r p q span)) (part : span ≠ .whole) (free : Free (.arc c r p q span) (.line x y))
    (up : 0 ≤ (y.sub x).cross n) :
    (Hits n x (.arc c r p q span) ↔ Hits n y (.arc c r p q span)) ↔ (Ahead n x y p ↔ Ahead n x y q) := by
  obtain ⟨hr, np, nq, w⟩ := id s
  have ne : p ≠ q := by
    cases span with
    | whole => exact absurd rfl part
    | minor => rintro rfl; exact w.1 rfl
    | major => rintro rfl; have w : 0 < (p.sub c).cross (p.sub c) := w; unfold Pt.cross at w; grind
  have hits : ∀ z, Hits n z (.arc c r p q span) ↔ (RayHits n z p q ↔ ¬ (InDisc c r z ∧ Right n z p q)) := by
    intro z
    simp only [Hits, part, ite_false]
    by_cases d : InDisc c r z
    · simp only [d, ite_true, true_and]; exact leaves_right nn np nq ne d
    · simp only [d, ite_false, false_and]; grind
  rw [hits x, hits y]
  by_cases chord : Share p q x y
  · obtain ⟨t, l, t0, t1, l0, l1, e⟩ := chord
    obtain ⟨op, oq⟩ := ends_on s
    have way : On (.line x y) (along p q t) := ⟨l, l0, l1, e⟩
    have t0' : 0 < t := by
      by_cases h : t = 0
      · subst h; rw [along_0] at way; exact absurd way (free p op)
      · grind
    have t1' : t < 1 := by
      by_cases h : t = 1
      · subst h; rw [along_1] at way; exact absurd way (free q oq)
      · grind
    have dz : InDisc c r (along p q t) := by
      have h1 := mul_pp (mul_pp t0' (b := 1 - t) (by grind)) (apart ne)
      rw [chord_depth np nq] at h1; unfold InDisc; grind
    have lz : (q.sub p).cross ((along p q t).sub p) = 0 := by unfold along Pt.sub Pt.cross; grind
    have zero : (0 : K) ≤ 0 := by grind
    have one : (0 : K) ≤ 1 := OrderedRing.zero_le_one
    have one' : (1 : K) ≤ 1 := by grind
    have inX : Right n x p q → InDisc c r x := fun h => by
      have f := free_part free l0 l1 zero one
      rw [along_0, ← e] at f
      exact stays_in roots s f dz (by rw [lz]; exact zero) (by unfold Right at h; grind)
    have inY : Right n y p q → InDisc c r y := fun h => by
      have f := free_part free l0 l1 one one'
      rw [along_1, ← e] at f
      exact stays_in roots s f dz (by rw [lz]; exact zero) (by unfold Right at h; grind)
    have := way_over nn ne t0' t1' l0 l1 e up
    grind
  · have h1 := cap_steady (n := n) roots s ne free chord
    have h2 := cap_steady (n := n) roots s ne (free_back free) (fun h => chord (share_turn h))
    have h3 := edge_way (n := n) (by grind) chord up
    grind

/-! ### Loops of lines and arcs -/

/-- Whether a trim goes from `a` to `b`, along it or back. A whole circle goes from any point to itself. -/
def Ends : Curve K → Pt K → Pt K → Prop
  | .line p q, a, b => a = p ∧ b = q ∨ a = q ∧ b = p
  | .arc _ _ p q span, a, b => if span = .whole then a = b else a = p ∧ b = q ∨ a = q ∧ b = p

/-- The trims go one after the other from `p` to `last`. -/
def Chain (last : Pt K) : Pt K → List (Curve K) → Prop
  | p, [] => p = last
  | p, c :: rest => ∃ q, Ends c p q ∧ Chain last q rest

/-- A closed run of lines and arcs. -/
def Closed (loop : List (Curve K)) : Prop := (∃ p, Chain p p loop) ∧ ∀ c ∈ loop, Sound c

/-- One trim of an outline, seen from the two ends of a way up that it does not touch. -/
theorem trim_way {root : K → K} (roots : Roots root) {n x y a b : Pt K} {c : Curve K} (nn : 0 < n.dot n) (s : Sound c)
    (ends : Ends c a b) (free : Free c (.line x y)) (up : 0 ≤ (y.sub x).cross n) :
    (Hits n x c ↔ Hits n y c) ↔ (Ahead n x y a ↔ Ahead n x y b) := by
  cases c with
  | line p q =>
    have no : ¬ Share p q x y := fun ⟨t, l, t0, t1, l0, l1, e⟩ => free _ ⟨t, t0, t1, rfl⟩ ⟨l, l0, l1, e⟩
    have := edge_way (n := n) (by grind) no up
    simp only [Hits]
    rcases ends with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ <;> grind
  | arc c r p q span =>
    by_cases whole : span = .whole
    · subst whole
      simp only [Ends, ite_true] at ends
      subst ends
      have out : ∀ {x y : Pt K}, Free (.arc c r p q .whole) (.line x y) → InDisc c r x → InDisc c r y := by
        intro x y free dx
        by_cases dy : InDisc c r y
        · exact dy
        · obtain ⟨t, t0, t1, e⟩ := exit roots dx dy
          exact absurd ⟨t, t0, t1, rfl⟩ (free _ ⟨e, trivial⟩)
      have h1 := out free
      have h2 := out (free_back free)
      simp only [Hits, ite_true]
      grind
    · have := arc_way roots nn s whole free up
      simp only [Ends, whole, ite_false] at ends
      rcases ends with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ <;> grind

theorem chain_up {root : K → K} (roots : Roots root) {n x y last : Pt K} (nn : 0 < n.dot n)
    (up : 0 ≤ (y.sub x).cross n) : ∀ (loop : List (Curve K)) (p : Pt K), Chain last p loop → (∀ c ∈ loop, Sound c) →
      (∀ c ∈ loop, Free c (.line x y)) →
      (inside n x loop ^^ inside n y loop) = (decide (Ahead n x y p) ^^ decide (Ahead n x y last)) := by
  intro loop
  induction loop with
  | nil => intro p e _ _; cases e; simp [inside]
  | cons c rest ih =>
    intro p ⟨q, ends, chain⟩ sound free
    have h1 := trim_way roots nn (sound c (by simp)) ends (free c (by simp)) up
    have h2 := ih q chain (fun d m => sound d (by simp [m])) (fun d m => free d (by simp [m]))
    simp only [inside]
    generalize inside n x rest = i1 at *
    generalize inside n y rest = i2 at *
    by_cases a1 : Hits n x c <;> by_cases a2 : Hits n y c <;> by_cases a3 : Ahead n x y p <;>
      by_cases a4 : Ahead n x y q <;> simp_all

/-- Going straight without touching a closed run of lines and arcs, one stays inside it, or outside. -/
theorem loop_steady {root : K → K} (roots : Roots root) {n x y : Pt K} {loop : List (Curve K)} (nn : 0 < n.dot n)
    (closed : Closed loop) (free : ∀ c ∈ loop, Free c (.line x y)) : inside n x loop = inside n y loop := by
  obtain ⟨⟨p, chain⟩, sound⟩ := closed
  by_cases up : 0 ≤ (y.sub x).cross n
  · have := chain_up roots nn up loop p chain sound free
    revert this; generalize inside n x _ = a; generalize inside n y _ = b
    generalize decide (Ahead n x y p) = c; revert a b c; decide
  · have := chain_up roots nn (x := y) (y := x) (by unfold Pt.sub Pt.cross at *; grind) loop p chain sound
      (fun c m => free_back (free c m))
    revert this; generalize inside n x _ = a; generalize inside n y _ = b
    generalize decide (Ahead n y x p) = c; revert a b c; decide

/-- A trim that a loop does not touch is on one side of it. -/
def KeepsSide (n : Pt K) (d : Curve K) : Prop :=
  ∀ loop, Closed loop → (∀ c ∈ loop, Free c d) → ∀ x y, On d x → On d y → inside n x loop = inside n y loop

/-- So is a line, whatever the loop is made of. -/
theorem line_keeps_side {root : K → K} (roots : Roots root) {n : Pt K} (nn : 0 < n.dot n) (a b : Pt K) :
    KeepsSide n (.line a b) := by
  rintro loop closed free x y ⟨t, t0, t1, rfl⟩ ⟨s, s0, s1, rfl⟩
  exact loop_steady roots nn closed fun c m => free_part (free c m) t0 t1 s0 s1

/-! ### An arc cut in two -/

/-- A sum of points with weights is no farther from the centre than its parts are, by what lies between them. -/
theorem weigh {w x y z : Pt K} {k g h : K} (eu : (k + g + h) * w.u = k * x.u + g * y.u + h * z.u)
    (ev : (k + g + h) * w.v = k * x.v + g * y.v + h * z.v) :
    (k + g + h) * (k + g + h) * w.dot w = (k + g + h) * (k * x.dot x + g * y.dot y + h * z.dot z) -
      (k * g * (y.sub x).dot (y.sub x) + k * h * (z.sub x).dot (z.sub x) + g * h * (z.sub y).dot (z.sub y)) := by
  have : (k + g + h) * (k + g + h) * w.dot w =
      ((k + g + h) * w.u) * ((k + g + h) * w.u) + ((k + g + h) * w.v) * ((k + g + h) * w.v) := by unfold Pt.dot; grind
  rw [this, eu, ev]; unfold Pt.sub Pt.dot; grind

theorem dot_nn (p : Pt K) : 0 ≤ p.dot p := by
  have := sq_nn p.u; have := sq_nn p.v; unfold Pt.dot; grind

/-- So no point of the circle is such a sum with a part inside it. -/
theorem weigh_in {w x y z : Pt K} {k g h R : K} (eu : (k + g + h) * w.u = k * x.u + g * y.u + h * z.u)
    (ev : (k + g + h) * w.v = k * x.v + g * y.v + h * z.v) (hk : 0 < k) (hg : 0 ≤ g) (hh : 0 ≤ h) (nx : x.dot x < R)
    (ny : y.dot y = R) (nz : z.dot z = R) (nw : w.dot w = R) : False := by
  have e := weigh eu ev
  rw [nw, ny, nz] at e
  have h1 := mul_nn (mul_nn (Std.le_of_lt hk) hg) (dot_nn (y.sub x))
  have h2 := mul_nn (mul_nn (Std.le_of_lt hk) hh) (dot_nn (z.sub x))
  have h3 := mul_nn (mul_nn hg hh) (dot_nn (z.sub y))
  have h4 := mul_pp (mul_pp (a := k + g + h) (by grind) hk) (b := R - x.dot x) (by grind)
  generalize k * g * _ = a1 at *; generalize k * h * _ = a2 at *; generalize g * h * _ = a3 at *
  generalize x.dot x = X at *
  grind

/-- And one with parts on the circle alone has no two of them apart. -/
theorem weigh_on {w x y z : Pt K} {k g h R : K} (eu : (k + g + h) * w.u = k * x.u + g * y.u + h * z.u)
    (ev : (k + g + h) * w.v = k * x.v + g * y.v + h * z.v) (hk : 0 ≤ k) (hg : 0 ≤ g) (hh : 0 ≤ h) (nx : x.dot x = R)
    (ny : y.dot y = R) (nz : z.dot z = R) (nw : R ≤ w.dot w) :
    k * g * (y.sub x).dot (y.sub x) = 0 ∧ k * h * (z.sub x).dot (z.sub x) = 0 ∧ g * h * (z.sub y).dot (z.sub y) = 0 := by
  have e := weigh eu ev
  rw [nx, ny, nz] at e
  have h1 := mul_nn (mul_nn hk hg) (dot_nn (y.sub x))
  have h2 := mul_nn (mul_nn hk hh) (dot_nn (z.sub x))
  have h3 := mul_nn (mul_nn hg hh) (dot_nn (z.sub y))
  have h4 := mul_nn (sq_nn (k + g + h)) (b := w.dot w - R) (by grind)
  generalize k * g * _ = a1 at *; generalize k * h * _ = a2 at *; generalize g * h * _ = a3 at *
  generalize w.dot w = W at *
  refine ⟨?_, ?_, ?_⟩ <;> grind

theorem pair_zero {a b : K} {p q : Pt K} (h : a * b * (q.sub p).dot (q.sub p) = 0) (ne : p ≠ q) : a = 0 ∨ b = 0 := by
  have := apart ne
  exact Field.of_mul_eq_zero ((Field.of_mul_eq_zero h).resolve_right (by grind))

/-- The sides of a point to the three chords between three points. -/
def side (p q x : Pt K) : K := (q.sub p).cross (x.sub p)

theorem side_sum (p z q x : Pt K) : side p z x + side z q x - side p q x = -side p q z := by
  unfold side Pt.sub Pt.cross; grind
theorem side_u (p z q x : Pt K) :
    -side p q z * x.u = side z q x * p.u + -side p q x * z.u + side p z x * q.u := by unfold side Pt.sub Pt.cross; grind
theorem side_v (p z q x : Pt K) :
    -side p q z * x.v = side z q x * p.v + -side p q x * z.v + side p z x * q.v := by unfold side Pt.sub Pt.cross; grind

/-- Inside the circle, right of the chord to `z` is right of the whole chord, and left of the other. -/
theorem in_sides {p z q x : Pt K} {R : K} (np : p.dot p = R) (nz : z.dot z = R) (nq : q.dot q = R) (nx : x.dot x < R)
    (cut : side p q z < 0) :
    (side p z x ≤ 0 → side p q x < 0 ∧ 0 < side z q x) ∧ (side z q x ≤ 0 → side p q x < 0 ∧ 0 < side p z x) := by
  have e := side_sum p z q x
  have u := side_u p z q x
  have v := side_v p z q x
  generalize side p z x = a at *; generalize side z q x = b at *; generalize side p q x = s at *
  generalize side p q z = k at *
  have s0 : a ≤ 0 → ¬ 0 ≤ s := fun a0 s0 => weigh_in (w := p) (x := x) (y := z) (z := q) (k := -k) (g := s) (h := -a)
    (by rw [show -k + s + -a = b by grind]; grind) (by rw [show -k + s + -a = b by grind]; grind) (by grind) s0 (by grind) nx nz nq np
  have s1 : b ≤ 0 → ¬ 0 ≤ s := fun b0 s0 => weigh_in (w := q) (x := x) (y := z) (z := p) (k := -k) (g := s) (h := -b)
    (by rw [show -k + s + -b = a by grind]; grind) (by rw [show -k + s + -b = a by grind]; grind) (by grind) s0 (by grind) nx nz np nq
  have s2 : a ≤ 0 → ¬ b ≤ 0 := fun a0 b0 => weigh_in (w := z) (x := x) (y := p) (z := q) (k := -k) (g := -b) (h := -a)
    (by rw [show -k + -b + -a = -s by grind]; grind) (by rw [show -k + -b + -a = -s by grind]; grind) (by grind) (by grind) (by grind) nx np nq nz
  refine ⟨fun h => ⟨?_, ?_⟩, fun h => ⟨?_, ?_⟩⟩ <;> grind

/-- A point that is not inside the circle, nor one of the three, is not between the chords. -/
theorem out_sides {p z q x : Pt K} {R : K} (np : p.dot p = R) (nz : z.dot z = R) (nq : q.dot q = R) (nx : R ≤ x.dot x)
    (cut : side p q z < 0) (xp : x ≠ p) (xz : x ≠ z) (xq : x ≠ q) :
    ¬ (0 ≤ side p z x ∧ 0 ≤ side z q x ∧ side p q x ≤ 0) := by
  rintro ⟨a0, b0, s0⟩
  have pz : p ≠ z := by rintro rfl; unfold side Pt.sub Pt.cross at cut; grind
  have zq : z ≠ q := by rintro rfl; unfold side Pt.sub Pt.cross at cut; grind
  have pq : p ≠ q := by rintro rfl; unfold side Pt.sub Pt.cross at cut; grind
  have e := side_sum p z q x
  have u := side_u p z q x
  have v := side_v p z q x
  generalize side p z x = a at *; generalize side z q x = b at *; generalize side p q x = s at *
  generalize side p q z = k at *
  have sum : b + -s + a = -k := by grind
  obtain ⟨h1, h2, h3⟩ := weigh_on (w := x) (x := p) (y := z) (z := q) (k := b) (g := -s) (h := a)
    (by rw [sum]; exact u) (by rw [sum]; exact v) b0 (by grind) a0 np nz nq nx
  have h1 := pair_zero h1 pz
  have h2 := pair_zero h2 pq
  have h3 := pair_zero h3 zq
  have same : ∀ {y : Pt K}, -k * x.u = -k * y.u → -k * x.v = -k * y.v → x = y := by
    intro y hu hv
    have hu : k * (x.u - y.u) = 0 := by grind
    have hv : k * (x.v - y.v) = 0 := by grind
    have := (Field.of_mul_eq_zero hu).resolve_left (by grind)
    have := (Field.of_mul_eq_zero hv).resolve_left (by grind)
    cases x; cases y; simp only [Pt.mk.injEq]; grind
  by_cases b1 : b = 0
  · by_cases a1 : a = 0
    · exact xz (same (by grind) (by grind))
    · exact xq (same (by grind) (by grind))
  · exact xp (same (by grind) (by grind))

/-- The sign of a product, by those of its factors. -/
theorem signs (a b : K) : (0 < a → 0 < b → 0 < a * b) ∧ (0 < a → b < 0 → a * b < 0) ∧ (a < 0 → 0 < b → a * b < 0) ∧
    (a < 0 → b < 0 → 0 < a * b) ∧ (a = 0 → a * b = 0) ∧ (b = 0 → a * b = 0) := by
  refine ⟨mul_pp, fun h g => ?_, fun h g => ?_, fun h g => ?_, fun h => by rw [h]; grind, fun h => by rw [h]; grind⟩
  · have := mul_pp h (b := -b) (by grind); grind
  · have := mul_pp (a := -a) (by grind) g; grind
  · have := mul_pp (a := -a) (b := -b) (by grind) (by grind); grind

/-- Inside the circle, by the levels of the three and what lies along the ray. -/
theorem leaves_add {sp sz sq dp dz dq A B S : K} (eA : A = sp * dz - sz * dp) (eB : B = sz * dq - sq * dz)
    (eS : S = sp * dq - sq * dp) (h1 : A ≤ 0 → S < 0 ∧ 0 < B) (h2 : B ≤ 0 → S < 0 ∧ 0 < A) :
    (if (0 < sp ↔ ¬ 0 < sq) then sq < sp else S < 0 ∨ S = 0 ∧ dp < dq) ↔
      ((if (0 < sp ↔ ¬ 0 < sz) then sz < sp else A < 0 ∨ A = 0 ∧ dp < dz) ↔
        ¬ (if (0 < sz ↔ ¬ 0 < sq) then sq < sz else B < 0 ∨ B = 0 ∧ dz < dq)) := by
  have r : B * sp - S * sz + A * sq = 0 := by rw [eA, eB, eS]; grind
  have t1 := signs B sp; have t2 := signs S sz; have t3 := signs A sq
  have u1 := signs sp dz; have u2 := signs sz dp; have u3 := signs sz dq; have u4 := signs sq dz
  have u5 := signs sp dq; have u6 := signs sq dp
  generalize B * sp = b1 at *; generalize S * sz = b2 at *; generalize A * sq = b3 at *
  generalize sp * dz = c1 at *; generalize sz * dp = c2 at *; generalize sz * dq = c3 at *
  generalize sq * dz = c4 at *; generalize sp * dq = c5 at *; generalize sq * dp = c6 at *
  by_cases p : 0 < sp <;> by_cases z : 0 < sz <;> by_cases q : 0 < sq <;>
    simp only [p, z, q, not_true_eq_false, not_false_eq_true, iff_true, iff_false, ite_true, ite_false] <;> grind (splits := 30)

theorem hits_add {sp sz sq dp dz dq A B S : K} (eA : A = sp * dz - sz * dp) (eB : B = sz * dq - sq * dz)
    (eS : S = sp * dq - sq * dp) (h : ¬ (0 ≤ A ∧ 0 ≤ B ∧ S ≤ 0)) (k : 0 < A + B - S) :
    ((0 < sp ↔ ¬ 0 < sq) ∧ if sq < sp then 0 < S else S < 0) ↔
      (((0 < sp ↔ ¬ 0 < sz) ∧ if sz < sp then 0 < A else A < 0) ↔
        ¬ ((0 < sz ↔ ¬ 0 < sq) ∧ if sq < sz then 0 < B else B < 0)) := by
  have r : B * sp - S * sz + A * sq = 0 := by rw [eA, eB, eS]; grind
  have t1 := signs B sp; have t2 := signs S sz; have t3 := signs A sq
  clear eA eB eS
  generalize B * sp = b1 at *; generalize S * sz = b2 at *; generalize A * sq = b3 at *
  by_cases p : 0 < sp <;> by_cases z : 0 < sz <;> by_cases q : 0 < sq <;>
    simp only [p, z, q, not_true_eq_false, not_false_eq_true, iff_true, iff_false, true_and, false_and] <;> grind (splits := 30)

theorem side_centre (c p q x : Pt K) : side (p.sub c) (q.sub c) (x.sub c) = side p q x := by
  unfold side Pt.sub Pt.cross; grind

/-- A point of the circle on the line of a chord is one of its ends. -/
theorem side_zero {p q x : Pt K} {R : K} (np : p.dot p = R) (nq : q.dot q = R) (nx : x.dot x = R)
    (h : side p q x = 0) (ne : p ≠ q) : x = p ∨ x = q := by
  by_cases e : x = p
  · exact .inl e
  · right
    have ep := apart (p := p) (q := x) (Ne.symm e)
    have h1 : ((x.sub p).dot (x.sub p)) * (x.sub q).dot (q.sub p) = 0 := by
      unfold side Pt.sub Pt.cross at h; unfold Pt.sub Pt.dot at *; grind
    have h2 := (Field.of_mul_eq_zero h1).resolve_left (by grind)
    by_cases f : x = q
    · exact f
    · exfalso
      have := apart (p := q) (q := x) (Ne.symm f)
      have h3 : ((x.sub q).dot (x.sub q)) * (q.sub p).dot (q.sub p) = 0 := by
        unfold side Pt.sub Pt.cross at h; unfold Pt.sub Pt.dot at *; grind
      have := apart ne
      rcases Field.of_mul_eq_zero h3 with h | h <;> grind

/-- What an arc's span says, by the side of its chord. -/
theorem on_side {p q x : Pt K} {r : K} {span : Span} (hr : 0 < r) (part : span ≠ .whole) (np : p.dot p = r * r)
    (nq : q.dot q = r * r) (nx : x.dot x = r * r) (w : Turns span p q) (h : Holds span p q x) : side p q x ≤ 0 := by
  have e : side p q x = -(p.cross x + x.cross q - p.cross q) := by unfold side Pt.sub Pt.cross; grind
  have hu : p.cross q * x.u = x.cross q * p.u + p.cross x * q.u := by unfold Pt.cross; grind
  have hv : p.cross q * x.v = x.cross q * p.v + p.cross x * q.v := by unfold Pt.cross; grind
  have flip : ∀ a b : Pt K, a.cross b = -b.cross a := by intro a b; unfold Pt.cross; grind
  have rr := mul_pp hr hr
  have none : (⟨0, 0⟩ : Pt K).dot ⟨0, 0⟩ < r * r := by unfold Pt.dot; grind
  by_cases l : side p q x ≤ 0
  · exact l
  · exfalso
    cases span with
    | whole => exact part rfl
    | minor =>
      obtain ⟨h1, h2⟩ := h
      generalize p.cross q = a at *; generalize p.cross x = b at *; generalize x.cross q = d at *
      exact weigh_in (w := x) (x := ⟨0, 0⟩) (y := p) (z := q) (k := a - b - d) (g := d) (h := b)
        (by grind) (by grind) (by grind) h2 h1 none np nq nx
    | major =>
      have w : 0 < q.cross p := w
      have h : ¬ (0 < q.cross x ∧ 0 < x.cross p) := h
      rw [flip] at w
      rw [flip q x, flip x p] at h
      generalize p.cross q = a at *; generalize p.cross x = b at *; generalize x.cross q = d at *
      by_cases d0 : 0 ≤ d
      · exact weigh_in (w := q) (x := ⟨0, 0⟩) (y := x) (z := p) (k := a - b - d) (g := -a) (h := d)
          (by grind) (by grind) (by grind) (by grind) d0 none nx np nq
      · exact weigh_in (w := p) (x := ⟨0, 0⟩) (y := x) (z := q) (k := a - b - d) (g := -a) (h := b)
          (by grind) (by grind) (by grind) (by grind) (by grind) none nx nq np

/-- The points of an arc that is not a whole circle: those of its circle right of its chord. -/
theorem on_arc {c p q x : Pt K} {r : K} {span : Span} (s : Sound (.arc c r p q span)) (part : span ≠ .whole) :
    On (.arc c r p q span) x ↔ (x.sub c).dot (x.sub c) = r * r ∧ side p q x ≤ 0 := by
  obtain ⟨hr, np, nq, w⟩ := s
  constructor
  · rintro ⟨nx, h⟩
    refine ⟨nx, ?_⟩
    rw [← side_centre c]; exact on_side hr part np nq nx w h
  · rintro ⟨nx, h⟩
    refine ⟨nx, right_on_arc hr np nq nx w ?_⟩
    rw [← side_centre c] at h; exact h

theorem ends_apart {c p q : Pt K} {r : K} {span : Span} (s : Sound (.arc c r p q span)) (part : span ≠ .whole) : p ≠ q := by
  obtain ⟨hr, np, nq, w⟩ := s
  cases span with
  | whole => exact absurd rfl part
  | minor => rintro rfl; exact w.1 rfl
  | major => rintro rfl; have w : 0 < (p.sub c).cross (p.sub c) := w; unfold Pt.cross at w; grind

theorem sub_ne {c p q : Pt K} (ne : p ≠ q) : p.sub c ≠ q.sub c := by
  intro e; apply ne; cases p; cases q; simp only [Pt.sub, Pt.mk.injEq] at *; grind

/-- Between any two points of a circle there is an arc. -/
theorem arc_between {c p q : Pt K} {r : K} (hr : 0 < r) (np : (p.sub c).dot (p.sub c) = r * r)
    (nq : (q.sub c).dot (q.sub c) = r * r) (ne : p ≠ q) : ∃ span, span ≠ .whole ∧ Sound (.arc c r p q span) := by
  by_cases h : 0 ≤ (p.sub c).cross (q.sub c)
  · exact ⟨.minor, by simp, hr, np, nq, sub_ne ne, h⟩
  · exact ⟨.major, by simp, hr, np, nq, by unfold Turns; unfold Pt.cross at *; grind⟩

/-- On the circle, right of the whole chord is right of one of the two chords to `z`. -/
theorem sides_split {p z q x : Pt K} {R : K} (np : p.dot p = R) (nz : z.dot z = R) (nq : q.dot q = R) (nx : x.dot x = R)
    (cut : side p q z < 0) : side p q x ≤ 0 ↔ side p z x ≤ 0 ∨ side z q x ≤ 0 := by
  have e := side_sum p z q x
  have u := side_u p z q x
  have v := side_v p z q x
  have zero : ∀ a b : Pt K, side a b a = 0 ∧ side a b b = 0 := by intro a b; unfold side Pt.sub Pt.cross; grind
  have zz : side p q x = 0 ∨ x ≠ p ∧ x ≠ q := by
    by_cases a : x = p
    · left; rw [a]; exact (zero p q).1
    · by_cases b : x = q
      · left; rw [b]; exact (zero p q).2
      · exact .inr ⟨a, b⟩
  by_cases xz : x = z
  · subst xz; simp only [(zero p x).2]; constructor
    · intro _; left; grind
    · intro _; grind
  constructor
  · intro s
    by_cases a : side p z x ≤ 0
    · exact .inl a
    · by_cases b : side z q x ≤ 0
      · exact .inr b
      · exfalso
        refine out_sides np nz nq (by grind) cut ?_ xz ?_ ⟨by grind, by grind, s⟩
        · rintro rfl; rw [(zero _ _).1] at a; grind
        · rintro rfl; rw [(zero _ _).2] at b; grind
  · intro ab
    by_cases s : side p q x ≤ 0
    · exact s
    · exfalso
      generalize side p q z = t at *; generalize side p z x = A at *; generalize side z q x = B at *
      generalize side p q x = S at *
      rcases ab with a | b
      · have := weigh_on (w := p) (x := x) (y := z) (z := q) (k := -t) (g := S) (h := -A) (by grind) (by grind)
          (by grind) (by grind) (by grind) nx nz nq (by grind)
        rcases pair_zero this.1 xz with h | h <;> grind
      · have := weigh_on (w := q) (x := x) (y := z) (z := p) (k := -t) (g := S) (h := -B) (by grind) (by grind)
          (by grind) (by grind) (by grind) nx nz np (by grind)
        rcases pair_zero this.1 xz with h | h <;> grind

/-- An arc cut at one of its points: two arcs with the points it has, and the ray crosses it where it crosses one. -/
theorem cut {c p q z : Pt K} {r : K} {span : Span} (s : Sound (.arc c r p q span)) (part : span ≠ .whole)
    (on : On (.arc c r p q span) z) (zp : z ≠ p) (zq : z ≠ q) : ∃ s1 s2, s1 ≠ .whole ∧ s2 ≠ .whole ∧
      Sound (.arc c r p z s1) ∧ Sound (.arc c r z q s2) ∧
      (∀ w, On (.arc c r p q span) w ↔ On (.arc c r p z s1) w ∨ On (.arc c r z q s2) w) ∧
      ∀ n x, 0 < n.dot n → ¬ On (.arc c r p q span) x →
        (Hits n x (.arc c r p q span) ↔ (Hits n x (.arc c r p z s1) ↔ ¬ Hits n x (.arc c r z q s2))) := by
  have pq := ends_apart s part
  have onC := fun x => on_arc (x := x) s part
  obtain ⟨hr, np, nq, w⟩ := id s
  obtain ⟨nz, right⟩ := (onC z).mp on
  have deep : side p q z < 0 := by
    by_cases e : side p q z = 0
    · rw [← side_centre c] at e
      rcases side_zero np nq nz e (sub_ne pq) with h | h
      · exact absurd h (sub_ne zp)
      · exact absurd h (sub_ne zq)
    · grind
  obtain ⟨s1, p1, d1⟩ := arc_between hr np nz (Ne.symm zp)
  obtain ⟨s2, p2, d2⟩ := arc_between hr nz nq zq
  have deep' : side (p.sub c) (q.sub c) (z.sub c) < 0 := by rw [side_centre]; exact deep
  refine ⟨s1, s2, p1, p2, d1, d2, ?_, ?_⟩
  · intro w
    rw [onC, on_arc d1 p1, on_arc d2 p2]
    by_cases nw : (w.sub c).dot (w.sub c) = r * r
    · simp only [nw, true_and]
      rw [← side_centre c p q w, ← side_centre c p z w, ← side_centre c z q w]
      exact sides_split np nz nq nw deep'
    · simp only [nw, false_and, or_self]
  · intro n x nn off
    have eA := place_side n x p z
    have eB := place_side n x z q
    have eS := place_side n x p q
    change _ = side p z x * _ at eA
    change _ = side z q x * _ at eB
    change _ = side p q x * _ at eS
    have mA := sign_mul (a := side p z x) nn
    have mB := sign_mul (a := side z q x) nn
    have mS := sign_mul (a := side p q x) nn
    simp only [Hits, part, p1, p2, ite_false]
    by_cases disc : InDisc c r x
    · simp only [disc, ite_true]
      have f := in_sides np nz nq disc deep'
      rw [side_centre, side_centre, side_centre] at f
      unfold Leaves
      refine leaves_add rfl rfl rfl ?_ ?_ <;> rw [eA, eB, eS] <;> clear eA eB eS <;> grind
    · simp only [disc, ite_false]
      have off' : ∀ {y : Pt K}, On (.arc c r p q span) y → x.sub c ≠ y.sub c := by
        intro y oy e; apply off
        have : x = y := by cases x; cases y; simp only [Pt.sub, Pt.mk.injEq] at *; grind
        rw [this]; exact oy
      have o := out_sides np nz nq (x := x.sub c) (by unfold InDisc at disc; grind) deep' (off' (ends_on s).1) (off' on)
        (off' (ends_on s).2)
      have sum := side_sum p z q x
      rw [side_centre, side_centre, side_centre] at o
      unfold RayHits
      refine hits_add rfl rfl rfl ?_ ?_
      · rw [eA, eB, eS]; clear eA eB eS; grind
      · rw [eA, eB, eS]
        have := mul_pp (a := side p z x + side z q x - side p q x) (by rw [sum]; grind) nn
        clear eA eB eS; grind

/-! ### Two arcs that share no point -/

def Pt.neg (n : Pt K) : Pt K := ⟨-n.u, -n.v⟩
theorem neg_neg (n : Pt K) : n.neg.neg = n := by cases n; unfold Pt.neg; simp only [Pt.mk.injEq]; grind
theorem neg_dot (n : Pt K) : n.neg.dot n.neg = n.dot n := by unfold Pt.neg Pt.dot; grind

/-- A point ahead of a way up is one from which the ray back crosses the way. -/
theorem ahead_back {n x y z : Pt K} (up : 0 ≤ (y.sub x).cross n) : Ahead n x y z ↔ RayHits n.neg z x y := by
  have e1 : (x.sub z).cross n.neg = (z.sub x).cross n := by unfold Pt.neg Pt.sub Pt.cross; grind
  have e2 : (y.sub z).cross n.neg = (z.sub y).cross n := by unfold Pt.neg Pt.sub Pt.cross; grind
  have e3 : (y.sub x).cross n = (z.sub x).cross n - (z.sub y).cross n := by unfold Pt.sub Pt.cross; grind
  have e4 : (z.sub x).cross n * (y.sub z).dot n.neg - (z.sub y).cross n * (x.sub z).dot n.neg =
      (z.sub x).cross n * (z.sub y).dot n - (z.sub y).cross n * (z.sub x).dot n := by
    unfold Pt.neg Pt.sub Pt.dot; grind
  have e5 : (z.sub x).dot n * (y.sub x).cross n - (y.sub x).dot n * (z.sub x).cross n =
      (z.sub x).cross n * (z.sub y).dot n - (z.sub y).cross n * (z.sub x).dot n := by
    rw [e3]; unfold Pt.sub Pt.dot; grind
  unfold Ahead RayHits
  simp only [e1, e2, e4, e5]
  grind

/-- `arc_way` whichever way the line goes. -/
theorem arc_line {root : K → K} (roots : Roots root) {n c p q x y : Pt K} {r : K} {span : Span} (nn : 0 < n.dot n)
    (s : Sound (.arc c r p q span)) (part : span ≠ .whole) (free : Free (.arc c r p q span) (.line x y)) :
    (Hits n x (.arc c r p q span) ↔ Hits n y (.arc c r p q span)) ↔ (RayHits n.neg p x y ↔ RayHits n.neg q x y) := by
  by_cases up : 0 ≤ (y.sub x).cross n
  · rw [← ahead_back up, ← ahead_back up]; exact arc_way roots nn s part free up
  · have up : 0 ≤ (x.sub y).cross n := by unfold Pt.sub Pt.cross at *; grind
    rw [ray_swap _ p, ray_swap _ q, ← ahead_back up, ← ahead_back up]
    have := arc_way roots nn s part (free_back free) up
    grind

theorem line_line {n a b x y : Pt K} (nn : 0 < n.dot n) (free : ¬ Share a b x y) :
    (RayHits n x a b ↔ RayHits n y a b) ↔ (RayHits n.neg a x y ↔ RayHits n.neg b x y) := by
  by_cases up : 0 ≤ (y.sub x).cross n
  · rw [← ahead_back up, ← ahead_back up]; have := edge_way (n := n) (by grind) free up; grind
  · have up : 0 ≤ (x.sub y).cross n := by unfold Pt.sub Pt.cross at *; grind
    rw [ray_swap _ a, ray_swap _ b, ← ahead_back up, ← ahead_back up]
    have := edge_way (n := n) (by grind) (fun h => free (share_turn h)) up
    grind

/-- How far outside a circle a point is, squared. -/
def pow (c : Pt K) (r : K) (x : Pt K) : K := (x.sub c).dot (x.sub c) - r * r

/-- Between two circles that is even along a line. -/
theorem pow_along (c d : Pt K) (r s : K) (a b : Pt K) (t : K) : pow c r (along a b t) - pow d s (along a b t) =
    (1 - t) * (pow c r a - pow d s a) + t * (pow c r b - pow d s b) := by unfold pow along Pt.sub Pt.dot; grind

/-- Two points far from each other are not both near a third. -/
theorem far {a b : Pt K} : b.dot b ≤ 2 * (⟨a.u + b.u, a.v + b.v⟩ : Pt K).dot ⟨a.u + b.u, a.v + b.v⟩ + 2 * a.dot a := by
  have := sq_nn (2 * a.u + b.u); have := sq_nn (2 * a.v + b.v); unfold Pt.dot; grind

/-- Where the ends of an arc are on two sides of a line, the line meets the arc. Here the line is where two circles are as
far away. -/
theorem arc_root {root : K → K} (roots : Roots root) {c d p q : Pt K} {r s : K} {span : Span}
    (snd : Sound (.arc c r p q span)) (part : span ≠ .whole)
    (mixed : pow c r p - pow d s p < 0 ∧ 0 < pow c r q - pow d s q ∨ 0 < pow c r p - pow d s p ∧ pow c r q - pow d s q < 0) :
    ∃ z, On (.arc c r p q span) z ∧ pow c r z - pow d s z = 0 := by
  have ne := ends_apart snd part
  have onC := fun x => on_arc (x := x) snd part
  obtain ⟨hr, np, nq, w⟩ := id snd
  obtain ⟨t, t0, t1, ft⟩ : ∃ t, 0 < t ∧ t < 1 ∧ pow c r (along p q t) - pow d s (along p q t) = 0 := by
    simp only [pow_along]
    generalize pow c r p - pow d s p = a at *
    generalize pow c r q - pow d s q = b at *
    have den : a - b ≠ 0 := by grind
    have o : (a - b) * (a - b)⁻¹ = 1 := Field.mul_inv_cancel den
    refine ⟨a * (a - b)⁻¹, ?_, ?_, by grind⟩
    · rcases mixed with ⟨h1, h2⟩ | ⟨h1, h2⟩
      · have i : (a - b)⁻¹ < 0 := by
          have : 0 < (b - a)⁻¹ := Field.IsOrdered.inv_pos_iff.mpr (by grind)
          have o2 : (b - a) * (b - a)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
          have : (a - b) * ((a - b)⁻¹ + (b - a)⁻¹) = 0 := by grind
          have := (Field.of_mul_eq_zero this).resolve_left den
          grind
        have := mul_pp (a := -a) (b := -(a - b)⁻¹) (by grind) (by grind); grind
      · exact mul_pp h1 (Field.IsOrdered.inv_pos_iff.mpr (by grind))
    · rcases mixed with ⟨h1, h2⟩ | ⟨h1, h2⟩
      · have i : (a - b)⁻¹ < 0 := by
          have : 0 < (b - a)⁻¹ := Field.IsOrdered.inv_pos_iff.mpr (by grind)
          have o2 : (b - a) * (b - a)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
          have : (a - b) * ((a - b)⁻¹ + (b - a)⁻¹) = 0 := by grind
          have := (Field.of_mul_eq_zero this).resolve_left den
          grind
        have := mul_pp (a := b) (b := -(a - b)⁻¹) (by grind) (by grind); grind
      · have := mul_pp (a := -b) (b := (a - b)⁻¹) (by grind) (Field.IsOrdered.inv_pos_iff.mpr (by grind)); grind
  have disc : InDisc c r (along p q t) := by
    have h1 := mul_pp (mul_pp t0 (b := 1 - t) (by grind)) (apart ne)
    rw [chord_depth np nq] at h1; unfold InDisc; grind
  have lz : side p q (along p q t) = 0 := by unfold side along Pt.sub Pt.cross; grind
  generalize along p q t = m at *
  -- A direction along the line, right of the chord or on it.
  obtain ⟨v, v0, right, flat⟩ : ∃ v : Pt K, 0 < v.dot v ∧ (q.sub p).cross v ≤ 0 ∧ (d.sub c).dot v = 0 := by
    have g : 0 < (d.sub c).dot (d.sub c) := by
      by_cases e : c = d
      · exfalso; subst e; unfold pow at mixed; grind
      · exact apart e
    have h1 : (⟨(d.sub c).v, -(d.sub c).u⟩ : Pt K).dot ⟨(d.sub c).v, -(d.sub c).u⟩ = (d.sub c).dot (d.sub c) := by
      unfold Pt.dot; grind
    have h2 : (⟨-(d.sub c).v, (d.sub c).u⟩ : Pt K).dot ⟨-(d.sub c).v, (d.sub c).u⟩ = (d.sub c).dot (d.sub c) := by
      unfold Pt.dot; grind
    by_cases h : (q.sub p).cross ⟨(d.sub c).v, -(d.sub c).u⟩ ≤ 0
    · exact ⟨_, by rw [h1]; exact g, h, by unfold Pt.dot; grind⟩
    · exact ⟨_, by rw [h2]; exact g, by unfold Pt.cross at *; grind, by unfold Pt.dot; grind⟩
  -- Far enough along it is outside.
  have i : 0 < (v.dot v)⁻¹ := Field.IsOrdered.inv_pos_iff.mpr v0
  have o : v.dot v * (v.dot v)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  let M := 2 * r * (1 + (v.dot v)⁻¹)
  have M0 : 0 < M := mul_pp (by grind) (by grind)
  have rr := mul_pp hr hr
  have big : 4 * (r * r) ≤ (⟨M * v.u, M * v.v⟩ : Pt K).dot ⟨M * v.u, M * v.v⟩ := by
    have e : (⟨M * v.u, M * v.v⟩ : Pt K).dot ⟨M * v.u, M * v.v⟩ = M * M * v.dot v := by unfold Pt.dot; grind
    have e2 : M * M * v.dot v = 4 * (r * r) * (v.dot v + 2 + (v.dot v)⁻¹) := by simp only [M]; grind
    rw [e, e2]
    have := mul_pp rr (b := v.dot v + 1 + (v.dot v)⁻¹) (by have : (0 : K) < 1 := OrderedRing.zero_lt_one; grind)
    grind
  have out : ¬ InDisc c r ⟨m.u + M * v.u, m.v + M * v.v⟩ := by
    intro h
    have := far (a := m.sub c) (b := ⟨M * v.u, M * v.v⟩)
    have e : (⟨(m.sub c).u + M * v.u, (m.sub c).v + M * v.v⟩ : Pt K) = (⟨m.u + M * v.u, m.v + M * v.v⟩ : Pt K).sub c := by
      unfold Pt.sub; simp only [Pt.mk.injEq]; grind
    simp only [e] at this
    unfold InDisc at *; grind
  obtain ⟨l, l0, l1, on⟩ := exit roots disc out
  refine ⟨_, (onC _).mpr ⟨on, ?_⟩, ?_⟩
  · have e : side p q (along m ⟨m.u + M * v.u, m.v + M * v.v⟩ l) = side p q m + l * M * (q.sub p).cross v := by
      unfold side along Pt.sub Pt.cross; grind
    have := mul_nn (mul_nn l0 (by grind : 0 ≤ M)) (b := -(q.sub p).cross v) (by grind)
    rw [e, lz]; grind
  · have e : pow c r (along m ⟨m.u + M * v.u, m.v + M * v.v⟩ l) - pow d s (along m ⟨m.u + M * v.u, m.v + M * v.v⟩ l) =
        pow c r m - pow d s m + 2 * (l * M) * (d.sub c).dot v := by unfold pow along Pt.sub Pt.dot; grind
    rw [e, ft, flat]; grind

/-- What two trims, `c` from `p` to `q` and `e` from `x` to `y`, say of each other: the rays along `n` from the ends of `e`
meet `c` alike where the rays back from the ends of `c` meet `e` alike. -/
def Fair (n : Pt K) (c e : Curve K) (p q x y : Pt K) : Prop :=
  (Hits n x c ↔ Hits n y c) ↔ (Hits n.neg p e ↔ Hits n.neg q e)

theorem free_swap {c e : Curve K} (free : Free c e) : Free e c := fun z a b => free z b a

/-- A chord between two points of a disc meets the circle at its ends alone. -/
theorem chord_free {c x y p q : Pt K} {r : K} {span : Span}
    (hp : pow c r p ≤ 0) (hq : pow c r q ≤ 0) (op : ¬ On (.arc c r x y span) p) (oq : ¬ On (.arc c r x y span) q) :
    Free (.arc c r x y span) (.line p q) := by
  rintro z oz ⟨t, t0, t1, rfl⟩
  have nz := oz.1
  by_cases a : t = 0
  · subst a; rw [along_0] at oz; exact op oz
  by_cases b : t = 1
  · subst b; rw [along_1] at oz; exact oq oz
  by_cases pq : p = q
  · subst pq; rw [show along p p t = p by cases p; unfold along; simp only [Pt.mk.injEq]; grind] at oz; exact op oz
  have h1 := mul_pp (mul_pp (a := t) (b := 1 - t) (by grind) (by grind)) (apart pq)
  have h2 := mul_nn (a := 1 - t) (b := -pow c r p) (by grind) (by grind)
  have h3 := mul_nn (a := t) (b := -pow c r q) (by grind) (by grind)
  have e : ((along p q t).sub c).dot ((along p q t).sub c) - r * r =
      (1 - t) * pow c r p + t * pow c r q - t * (1 - t) * (q.sub p).dot (q.sub p) := by
    unfold pow along Pt.sub Pt.dot; grind
  grind

/-- Chords of two arcs that share no point do not cross where the ends of the one and those of the other are on two sides
of the line at which the circles are as far away. -/
theorem chords_apart {c d p q x y : Pt K} {r s : K} {s1 s2 : Span} (a : Sound (.arc c r p q s1)) (p1 : s1 ≠ .whole)
    (b : Sound (.arc d s x y s2)) (free : Free (.arc c r p q s1) (.arc d s x y s2)) (g : K) (g0 : g ≠ 0)
    (hp : 0 ≤ g * (pow c r p - pow d s p)) (hq : 0 ≤ g * (pow c r q - pow d s q))
    (hx : g * (pow c r x - pow d s x) ≤ 0) (hy : g * (pow c r y - pow d s y) ≤ 0) : ¬ Share p q x y := by
  rintro ⟨t, l, t0, t1, l0, l1, e⟩
  have onC := fun x => on_arc (x := x) a p1
  obtain ⟨ox, oy⟩ := ends_on b
  have f1 := pow_along c d r s p q t
  have f2 := pow_along c d r s x y l
  rw [e] at f1
  have left : ∀ z, On (.arc d s x y s2) z → g * (pow c r z - pow d s z) = 0 → 0 < side p q z := by
    intro z oz h
    have h := (Field.of_mul_eq_zero h).resolve_left g0
    have := oz.1
    have off : ¬ (side p q z ≤ 0) := fun k => free z ((onC z).mpr ⟨by unfold pow at h; grind, k⟩) oz
    grind
  have m1 := mul_nn (a := 1 - t) (by grind) hp
  have m2 := mul_nn t0 hq
  have m3 := mul_nn (a := 1 - l) (b := -(g * (pow c r x - pow d s x))) (by grind) (by grind)
  have m4 := mul_nn l0 (b := -(g * (pow c r y - pow d s y))) (by grind)
  have even : (1 - t) * (g * (pow c r p - pow d s p)) + t * (g * (pow c r q - pow d s q)) =
      (1 - l) * (g * (pow c r x - pow d s x)) + l * (g * (pow c r y - pow d s y)) := by
    have : g * ((1 - t) * (pow c r p - pow d s p) + t * (pow c r q - pow d s q)) =
        g * ((1 - l) * (pow c r x - pow d s x) + l * (pow c r y - pow d s y)) := by rw [← f1, ← f2]
    clear f1 f2; grind
  clear f1 f2
  have zx : (1 - l) * (g * (pow c r x - pow d s x)) = 0 := by grind
  have zy : l * (g * (pow c r y - pow d s y)) = 0 := by grind
  have on : (1 - l) * side p q x + l * side p q y = 0 := by
    have h1 : side p q (along x y l) = (1 - l) * side p q x + l * side p q y := by
      unfold side along Pt.sub Pt.cross; grind
    rw [← h1, ← e]; unfold side along Pt.sub Pt.cross; grind
  rcases Field.of_mul_eq_zero zx with h | h
  · have : l = 1 := by grind
    subst this
    have := left y oy (by grind); grind
  · have lx := left x ox h
    rcases Field.of_mul_eq_zero zy with k | k
    · subst k; grind
    · have ly := left y oy k
      by_cases l1' : l = 1
      · subst l1'; grind
      · have := mul_pp (a := 1 - l) (b := side p q x) (by grind) lx
        have := mul_nn l0 (b := side p q y) (by grind)
        grind

/-- Two arcs, each with its ends on one side of that line. -/
theorem arcs_even {root : K → K} (roots : Roots root) {n c d p q x y : Pt K} {r s : K} {s1 s2 : Span} (nn : 0 < n.dot n)
    (a : Sound (.arc c r p q s1)) (p1 : s1 ≠ .whole) (b : Sound (.arc d s x y s2)) (p2 : s2 ≠ .whole)
    (free : Free (.arc c r p q s1) (.arc d s x y s2))
    (hc : 0 ≤ pow c r p - pow d s p ∧ 0 ≤ pow c r q - pow d s q ∨ pow c r p - pow d s p ≤ 0 ∧ pow c r q - pow d s q ≤ 0)
    (he : 0 ≤ pow c r x - pow d s x ∧ 0 ≤ pow c r y - pow d s y ∨ pow c r x - pow d s x ≤ 0 ∧ pow c r y - pow d s y ≤ 0) :
    Fair n (.arc c r p q s1) (.arc d s x y s2) p q x y := by
  obtain ⟨op, oq⟩ := ends_on a
  obtain ⟨ox, oy⟩ := ends_on b
  have np : pow c r p = 0 := by have := op.1; unfold pow; grind
  have nq : pow c r q = 0 := by have := oq.1; unfold pow; grind
  have nx : pow d s x = 0 := by have := ox.1; unfold pow; grind
  have ny : pow d s y = 0 := by have := oy.1; unfold pow; grind
  have nn' : 0 < n.neg.dot n.neg := by rw [neg_dot]; exact nn
  -- The ends of the one in the disc of the other: the line between them does not touch the other.
  have inE : 0 ≤ pow c r p - pow d s p ∧ 0 ≤ pow c r q - pow d s q →
      ((Hits n.neg p (.arc d s x y s2) ↔ Hits n.neg q (.arc d s x y s2)) ↔ (RayHits n x p q ↔ RayHits n y p q)) := by
    intro h
    have := arc_line roots nn' b p2 (chord_free (p := p) (q := q) (by grind) (by grind) (free p op) (free q oq))
    rwa [neg_neg] at this
  have inC : pow c r x - pow d s x ≤ 0 ∧ pow c r y - pow d s y ≤ 0 →
      ((Hits n x (.arc c r p q s1) ↔ Hits n y (.arc c r p q s1)) ↔ (RayHits n.neg p x y ↔ RayHits n.neg q x y)) := by
    intro h
    exact arc_line roots nn a p1 (chord_free (p := x) (q := y) (by grind) (by grind) (fun o => free x o ox)
      (fun o => free y o oy))
  -- Out of the disc of the other: the other is its chord.
  have outE : ∀ z, pow c r z = 0 → pow c r z - pow d s z ≤ 0 → (Hits n.neg z (.arc d s x y s2) ↔ RayHits n.neg z x y) := by
    intro z h1 h2
    have : ¬ InDisc d s z := by unfold InDisc; unfold pow at *; grind
    simp only [Hits, p2, this, ite_false]
  have outC : ∀ z, pow d s z = 0 → 0 ≤ pow c r z - pow d s z → (Hits n z (.arc c r p q s1) ↔ RayHits n z p q) := by
    intro z h1 h2
    have : ¬ InDisc c r z := by unfold InDisc; unfold pow at *; grind
    simp only [Hits, p1, this, ite_false]
  unfold Fair
  rcases hc with hc | hc <;> rcases he with he | he
  · rw [inE hc, outC x nx he.1, outC y ny he.2]
  · have := line_line nn (chords_apart a p1 b free 1 (by have : (0 : K) < 1 := OrderedRing.zero_lt_one; grind)
      (by grind) (by grind) (by grind) (by grind))
    rw [inE hc, inC he]; grind
  · have := line_line nn (chords_apart a p1 b free (-1) (by have : (0 : K) < 1 := OrderedRing.zero_lt_one; grind)
      (by grind) (by grind) (by grind) (by grind))
    rw [outC x nx he.1, outC y ny he.2, outE p np hc.1, outE q nq hc.2]; exact this
  · rw [inC he, outE p np hc.1, outE q nq hc.2]

/-- Either the ends of an arc are on one side, or it can be cut where it turns to the other. -/
theorem even_or_cut {root : K → K} (roots : Roots root) {c d p q : Pt K} {r s : K} {span : Span}
    (snd : Sound (.arc c r p q span)) (part : span ≠ .whole) :
    (0 ≤ pow c r p - pow d s p ∧ 0 ≤ pow c r q - pow d s q ∨ pow c r p - pow d s p ≤ 0 ∧ pow c r q - pow d s q ≤ 0) ∨
      ∃ z, On (.arc c r p q span) z ∧ pow c r z - pow d s z = 0 ∧ z ≠ p ∧ z ≠ q := by
  by_cases m : pow c r p - pow d s p < 0 ∧ 0 < pow c r q - pow d s q ∨ 0 < pow c r p - pow d s p ∧ pow c r q - pow d s q < 0
  · right
    obtain ⟨z, oz, hz⟩ := arc_root roots snd part m
    refine ⟨z, oz, hz, ?_, ?_⟩ <;> rintro rfl <;> grind
  · left; grind

theorem arcs_half {root : K → K} (roots : Roots root) {n c d p q x y : Pt K} {r s : K} {s1 s2 : Span} (nn : 0 < n.dot n)
    (a : Sound (.arc c r p q s1)) (p1 : s1 ≠ .whole) (b : Sound (.arc d s x y s2)) (p2 : s2 ≠ .whole)
    (free : Free (.arc c r p q s1) (.arc d s x y s2))
    (he : 0 ≤ pow c r x - pow d s x ∧ 0 ≤ pow c r y - pow d s y ∨ pow c r x - pow d s x ≤ 0 ∧ pow c r y - pow d s y ≤ 0) :
    Fair n (.arc c r p q s1) (.arc d s x y s2) p q x y := by
  rcases even_or_cut roots (d := d) (s := s) a p1 with hc | ⟨z, oz, hz, zp, zq⟩
  · exact arcs_even roots nn a p1 b p2 free hc he
  · obtain ⟨t1, t2, q1, q2, a1, a2, all, hits⟩ := cut a p1 oz zp zq
    have h1 := arcs_even (n := n) roots nn a1 q1 b p2 (fun w o => free w ((all w).mpr (.inl o))) (by grind) he
    have h2 := arcs_even (n := n) roots nn a2 q2 b p2 (fun w o => free w ((all w).mpr (.inr o))) (by grind) he
    have hx := hits n x nn (fun o => free x o (ends_on b).1)
    have hy := hits n y nn (fun o => free y o (ends_on b).2)
    unfold Fair at *
    clear all hits free he
    grind

theorem arcs_way {root : K → K} (roots : Roots root) {n c d p q x y : Pt K} {r s : K} {s1 s2 : Span} (nn : 0 < n.dot n)
    (a : Sound (.arc c r p q s1)) (p1 : s1 ≠ .whole) (b : Sound (.arc d s x y s2)) (p2 : s2 ≠ .whole)
    (free : Free (.arc c r p q s1) (.arc d s x y s2)) : Fair n (.arc c r p q s1) (.arc d s x y s2) p q x y := by
  rcases even_or_cut roots (d := c) (s := r) b p2 with he | ⟨z, oz, hz, zp, zq⟩
  · exact arcs_half roots nn a p1 b p2 free (by grind)
  · obtain ⟨t1, t2, q1, q2, b1, b2, all, hits⟩ := cut b p2 oz zp zq
    have h1 := arcs_half (n := n) roots nn a p1 b1 q1 (fun w o m => free w o ((all w).mpr (.inl m))) (by grind)
    have h2 := arcs_half (n := n) roots nn a p1 b2 q2 (fun w o m => free w o ((all w).mpr (.inr m))) (by grind)
    have nn' : 0 < n.neg.dot n.neg := by rw [neg_dot]; exact nn
    have hp := hits n.neg p nn' (free p (ends_on a).1)
    have hq := hits n.neg q nn' (free q (ends_on a).2)
    unfold Fair at *
    clear all hits free
    grind

/-- One trim of a loop, seen from the two ends of an arc that it does not touch. -/
theorem trim_fair {root : K → K} (roots : Roots root) {n d x y p q : Pt K} {s : K} {span : Span} {c : Curve K}
    (nn : 0 < n.dot n) (a : Sound c) (ends : Ends c p q) (b : Sound (.arc d s x y span)) (part : span ≠ .whole)
    (free : Free c (.arc d s x y span)) : Fair n c (.arc d s x y span) p q x y := by
  have nn' : 0 < n.neg.dot n.neg := by rw [neg_dot]; exact nn
  cases c with
  | line p' q' =>
    have := arc_line roots nn' b part (free_swap free)
    rw [neg_neg] at this
    unfold Fair; simp only [Hits] at *
    rcases ends with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ <;> grind
  | arc c r p' q' s1 =>
    by_cases whole : s1 = .whole
    · subst whole
      simp only [Ends, ite_true] at ends
      subst ends
      obtain ⟨ox, oy⟩ := ends_on b
      have off : ∀ z, On (.arc d s x y span) z → pow d s z - pow c r z ≠ 0 := by
        intro z oz h
        refine free z ⟨?_, trivial⟩ oz
        have := oz.1
        unfold pow at h; grind
      have h1 := off x ox
      have h2 := off y oy
      have h3 : ¬ _ := fun m => let ⟨z, oz, hz⟩ := arc_root (d := c) (s := r) roots b part m; off z oz hz
      have h4 := ox.1
      have h5 := oy.1
      unfold Fair
      simp only [Hits, ite_true, InDisc]
      unfold pow at *
      grind
    · have := arcs_way (n := n) roots nn a whole b part free
      simp only [Ends, whole, ite_false] at ends
      unfold Fair at *
      rcases ends with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ <;> grind

theorem chain_fair {root : K → K} (roots : Roots root) {n d x y last : Pt K} {s : K} {span : Span} (nn : 0 < n.dot n)
    (b : Sound (.arc d s x y span)) (part : span ≠ .whole) : ∀ (loop : List (Curve K)) (p : Pt K), Chain last p loop →
      (∀ c ∈ loop, Sound c) → (∀ c ∈ loop, Free c (.arc d s x y span)) →
      (inside n x loop ^^ inside n y loop) =
        (decide (Hits n.neg p (.arc d s x y span)) ^^ decide (Hits n.neg last (.arc d s x y span))) := by
  intro loop
  induction loop with
  | nil => intro p e _ _; cases e; simp [inside]
  | cons c rest ih =>
    intro p ⟨q, ends, chain⟩ sound free
    have h1 := trim_fair (n := n) roots nn (sound c (by simp)) ends b part (free c (by simp))
    have h2 := ih q chain (fun d m => sound d (by simp [m])) (fun d m => free d (by simp [m]))
    unfold Fair at h1
    simp only [inside]
    generalize inside n x rest = i1 at *
    generalize inside n y rest = i2 at *
    generalize Curve.arc d s x y span = e at *
    by_cases a1 : Hits n x c <;> by_cases a2 : Hits n y c <;> by_cases a3 : Hits n.neg p e <;>
      by_cases a4 : Hits n.neg q e <;> simp_all

/-- Between two points of an arc runs a part of it, one way or the other. -/
theorem part_between {c a b x y : Pt K} {r : K} {span : Span} (s : Sound (.arc c r a b span))
    (ox : On (.arc c r a b span) x) (oy : On (.arc c r a b span) y) (ne : x ≠ y) :
    ∃ s', s' ≠ .whole ∧ ((Sound (.arc c r x y s') ∧ ∀ w, On (.arc c r x y s') w → On (.arc c r a b span) w) ∨
      (Sound (.arc c r y x s') ∧ ∀ w, On (.arc c r y x s') w → On (.arc c r a b span) w)) := by
  by_cases part : span = .whole
  · subst part
    obtain ⟨s', p', snd⟩ := arc_between s.1 ox.1 oy.1 ne
    exact ⟨s', p', .inl ⟨snd, fun w o => ⟨o.1, trivial⟩⟩⟩
  · -- From an end of an arc to a point of it.
    have first : ∀ {a b z : Pt K} {span : Span}, Sound (.arc c r a b span) → span ≠ .whole → On (.arc c r a b span) z →
        z ≠ a → ∃ s', s' ≠ .whole ∧ Sound (.arc c r a z s') ∧ ∀ w, On (.arc c r a z s') w → On (.arc c r a b span) w := by
      intro a b z span s part oz za
      by_cases zb : z = b
      · subst zb; exact ⟨span, part, s, fun _ o => o⟩
      · obtain ⟨s1, _, p1, _, h1, _, all, _⟩ := cut s part oz za zb
        exact ⟨s1, p1, h1, fun w o => (all w).mpr (.inl o)⟩
    have second : ∀ {a b z : Pt K} {span : Span}, Sound (.arc c r a b span) → span ≠ .whole → On (.arc c r a b span) z →
        z ≠ b → ∃ s', s' ≠ .whole ∧ Sound (.arc c r z b s') ∧ ∀ w, On (.arc c r z b s') w → On (.arc c r a b span) w := by
      intro a b z span s part oz zb
      by_cases za : z = a
      · subst za; exact ⟨span, part, s, fun _ o => o⟩
      · obtain ⟨_, s2, _, p2, _, h2, all, _⟩ := cut s part oz za zb
        exact ⟨s2, p2, h2, fun w o => (all w).mpr (.inr o)⟩
    by_cases xa : x = a
    · subst xa
      obtain ⟨s', p', h, sub⟩ := first s part oy (Ne.symm ne)
      exact ⟨s', p', .inl ⟨h, sub⟩⟩
    · by_cases xb : x = b
      · subst xb
        obtain ⟨s', p', h, sub⟩ := second s part oy (Ne.symm ne)
        exact ⟨s', p', .inr ⟨h, sub⟩⟩
      · obtain ⟨s1, s2, p1, p2, h1, h2, all, _⟩ := cut s part ox xa xb
        rcases (all y).mp oy with o | o
        · obtain ⟨s', p', h, sub⟩ := second h1 p1 o (Ne.symm ne)
          exact ⟨s', p', .inr ⟨h, fun w o => (all w).mpr (.inl (sub w o))⟩⟩
        · obtain ⟨s', p', h, sub⟩ := first h2 p2 o (Ne.symm ne)
          exact ⟨s', p', .inl ⟨h, fun w o => (all w).mpr (.inr (sub w o))⟩⟩

/-- So is an arc of a hole: one that shares no point with a closed run of lines and arcs is on one side of it. Without
`Roots` it is false: two circles can cross where no fraction is. -/
theorem arc_keeps_side {root : K → K} (roots : Roots root) {n : Pt K} (nn : 0 < n.dot n) {c p q : Pt K} {r : K}
    {span : Span} (s : Sound (.arc c r p q span)) : KeepsSide n (.arc c r p q span) := by
  have go : ∀ {loop : List (Curve K)} {x y : Pt K} {s' : Span}, Closed loop → s' ≠ .whole → Sound (.arc c r x y s') →
      (∀ c' ∈ loop, Free c' (.arc c r x y s')) → inside n x loop = inside n y loop := by
    intro loop x y s' ⟨⟨a, chain⟩, sound⟩ part b free
    have := chain_fair (n := n) roots nn b part loop a chain sound free
    revert this; generalize inside n x _ = i; generalize inside n y _ = j
    generalize decide (Hits n.neg a _) = k; revert i j k; decide
  intro loop closed free x y ox oy
  by_cases ne : x = y
  · rw [ne]
  · obtain ⟨s', part, ⟨b, sub⟩ | ⟨b, sub⟩⟩ := part_between s ox oy ne
    · exact go closed part b fun c' m w o o' => free c' m w o (sub w o')
    · exact (go closed part b fun c' m w o o' => free c' m w o (sub w o')).symm

/-- So is every trim. -/
theorem trim_keeps_side {root : K → K} (roots : Roots root) {n : Pt K} (nn : 0 < n.dot n)
    {d : Curve K} (s : Sound d) : KeepsSide n d := by
  cases d with
  | line a b => exact line_keeps_side roots nn a b
  | arc c r p q span => exact arc_keeps_side roots nn s

/-- Where the circle around the origin through `p` meets a way from `p` between its tangent and the chord to `q`. -/
def between_ends (p q : Pt K) : Pt K :=
  let way : Pt K := ⟨2 * (q.u - p.u) - p.v, 2 * (q.v - p.v) + p.u⟩
  let share := 2 * p.dot way / way.dot way
  ⟨p.u - share * way.u, p.v - share * way.v⟩

/-- The point of a trim that stands for it, off its ends: a share of 0.37 along a line; on a whole circle, along the
ray; and on an arc `between_ends`. -/
def sample (n : Pt K) : Curve K → Pt K
  | .line p q => along p q (37 / 100)
  | .arc c r p q span =>
    let x := if span = .whole then ⟨r * n.u, r * n.v⟩ else between_ends (p.sub c) (q.sub c)
    ⟨c.u + x.u, c.v + x.v⟩

/-- The sides of `between_ends`, by the sine `b` and the cosine `a` of the ends. -/
theorem between_sides {R a b d s x : K} (rr : 0 < R) (whole : a * a + b * b = R * R) (size : d = 9 * R + 4 * b - 8 * a)
    (hs : 0 < d → s * d = 4 * (a - R)) (hx : x = b + s * (a + 2 * b)) :
    0 < d ∧ (0 ≤ b → 0 ≤ -(s * (R + 2 * b)) ∧ 0 ≤ x) ∧ (b < 0 → ¬ (0 < -x ∧ 0 < s * (R + 2 * b))) := by
  have d0 : 0 < d := by
    rw [size]
    by_cases d : 0 < 9 * R + 4 * b - 8 * a
    · exact d
    · have h1 := mul_nn (a := 8 * a - 4 * b - 9 * R) (b := 8 * a - 4 * b + 9 * R) (by grind) (by grind)
      have h2 := sq_nn (a + 2 * b)
      have h3 := mul_pp rr rr
      grind
  have hs := hs d0
  have ra : 0 ≤ R - a := by
    by_cases h : 0 ≤ R - a
    · exact h
    · have := mul_pp (a := a - R) (b := a + R) (by grind) (by grind); have := sq_nn b; grind
  have depth : x * d = R * (b + 4 * (R - a)) := by
    have : x * d = b * d + s * d * (a + 2 * b) := by rw [hx]; grind
    rw [this, hs, size]; grind
  have s0 : 0 ≤ -s := by
    by_cases h : 0 ≤ -s
    · exact h
    · have := mul_pp (a := s) (b := d) (by grind) d0; grind
  clear hs hx size
  refine ⟨d0, fun b0 => ⟨?_, ?_⟩, fun b0 => ?_⟩
  · have := mul_nn s0 (b := R + 2 * b) (by grind); grind
  · by_cases h : 0 ≤ x
    · exact h
    · have := mul_pp (a := -x) (b := d) (by grind) d0
      have := mul_nn (a := R) (b := b + 4 * (R - a)) (by grind) (by grind)
      grind
  · rintro ⟨h1, h2⟩
    have g1 := mul_pp h1 d0
    have g2 : b + 4 * (R - a) < 0 := by
      by_cases h : b + 4 * (R - a) < 0
      · exact h
      · have := mul_nn (a := R) (b := b + 4 * (R - a)) (by grind) (by grind); grind
    have g3 : R + 2 * b < 0 := by
      by_cases h : R + 2 * b < 0
      · exact h
      · have := mul_nn s0 (b := R + 2 * b) (by grind); grind
    have g4 := mul_nn (a := R - a) (b := R - a) ra ra
    have g5 := mul_pp (a := -b - 4 * (R - a)) (b := R) (by grind) rr
    have g6 := mul_pp (a := -b) (b := -(R + 2 * b)) (by grind) (by grind)
    clear depth s0 h1 h2 g1 g3
    grind

theorem between_ends_on {p q : Pt K} {r : K} {span : Span} (hr : 0 < r) (np : p.dot p = r * r) (nq : q.dot q = r * r)
    (w : Turns span p q) (part : span ≠ .whole) :
    (between_ends p q).dot (between_ends p q) = r * r ∧ Holds span p q (between_ends p q) := by
  let way : Pt K := ⟨2 * (q.u - p.u) - p.v, 2 * (q.v - p.v) + p.u⟩
  let share := 2 * p.dot way / way.dot way
  have size : way.dot way = 9 * (r * r) + 4 * p.cross q - 8 * p.dot q := by
    simp only [way]; unfold Pt.dot Pt.cross at *; grind
  have pw : p.dot way = 2 * (p.dot q - r * r) := by simp only [way]; unfold Pt.dot at *; grind
  have cw : p.cross way = r * r + 2 * p.cross q := by simp only [way]; unfold Pt.dot Pt.cross at *; grind
  have wq : way.cross q = -p.dot q - 2 * p.cross q := by simp only [way]; unfold Pt.dot Pt.cross at *; grind
  have whole : p.dot q * p.dot q + p.cross q * p.cross q = r * r * (r * r) := by
    have : p.dot q * p.dot q + p.cross q * p.cross q = p.dot p * q.dot q := by unfold Pt.dot Pt.cross; grind
    rw [this, np, nq]
  have hs : 0 < way.dot way → share * way.dot way = 2 * p.dot way := by
    intro d0
    have o := Field.mul_inv_cancel (a := way.dot way) (by grind)
    simp only [share]; rw [Field.div_eq_mul_inv]
    generalize (way.dot way)⁻¹ = i at *; generalize way.dot way = d at *; generalize p.dot way = e at *
    clear np nq size pw cw wq whole; grind
  have xd : (between_ends p q).dot (between_ends p q) =
      p.dot p - share * (2 * p.dot way) + share * (share * way.dot way) := by
    simp only [between_ends, share, way]; unfold Pt.dot; grind
  have px : p.cross (between_ends p q) = -(share * p.cross way) := by
    simp only [between_ends, share, way]; unfold Pt.cross; grind
  have xq : (between_ends p q).cross q = p.cross q - share * way.cross q := by
    simp only [between_ends, share, way]; unfold Pt.cross; grind
  have flip : ∀ a b : Pt K, a.cross b = -b.cross a := by intro a b; unfold Pt.cross; grind
  obtain ⟨d0, h1, h2⟩ := between_sides (s := share) (x := (between_ends p q).cross q) (mul_pp hr hr) whole size
    (fun d0 => by rw [hs d0, pw]; generalize p.dot q = a; generalize r * r = R; clear np nq size pw cw wq whole hs xd; grind)
    (by rw [xq, wq]; generalize p.dot q = a; generalize p.cross q = b; clear np nq size pw cw wq whole hs xd; grind)
  refine ⟨by rw [xd, hs d0, np]; generalize p.dot way = e; clear np nq size pw cw wq whole hs xd; grind, ?_⟩
  cases span with
  | whole => exact absurd rfl part
  | minor =>
    obtain ⟨g1, g2⟩ := h1 w.2
    exact ⟨by rw [px, cw]; exact g1, g2⟩
  | major =>
    have w : 0 < q.cross p := w
    rintro ⟨g1, g2⟩
    refine h2 (by rw [flip] at w; grind) ⟨by rw [← flip]; exact g1, ?_⟩
    rw [flip, px, cw] at g2
    generalize share * (r * r + 2 * p.cross q) = e at *; clear np nq size pw cw wq whole hs xd; grind

/-- The point of a trim is on it. -/
theorem sample_on {n : Pt K} (unit : n.dot n = 1) {d : Curve K} (s : Sound d) : On d (sample n d) := by
  cases d with
  | line p q =>
    have o : (0 : K) < 1 := OrderedRing.zero_lt_one
    have h : (0 : K) ≤ 37 / 100 ∧ (37 / 100 : K) ≤ 1 := share_01 (by grind) (by grind) (by grind)
    exact ⟨37 / 100, h.1, h.2, rfl⟩
  | arc c r p q span =>
    obtain ⟨hr, np, nq, w⟩ := s
    have centred : ∀ x : Pt K, (⟨c.u + x.u, c.v + x.v⟩ : Pt K).sub c = x := by
      intro x; cases x; simp only [Pt.sub, Pt.mk.injEq]; grind
    by_cases whole : span = .whole
    · subst whole
      refine ⟨?_, trivial⟩
      have e := centred ⟨r * n.u, r * n.v⟩
      simp only [sample, ite_true] at *; rw [e]; unfold Pt.dot at *; grind
    · have h := between_ends_on hr np nq w whole
      simp only [sample, whole, ite_false]
      exact ⟨by rw [centred]; exact h.1, by unfold OnArc; rw [centred]; exact h.2⟩
/-! ### A face -/

/-- The numbers that the tests are given: how near an end a crossing is a joint, the least sine of two directions, and
the direction of the ray. -/
structure Limits (K : Type) where
  e : K
  g : K
  n : Pt K

/-- A face's outline: its outer loop, and the other loops, its holes. -/
structure Face (K : Type) where
  box : Box K
  /-- What a trim may leave the box by, along `u` and `v`. -/
  slack : Pt K
  outline : List (Curve K)
  holes : List (List (Curve K))

def Face.trims (f : Face K) : List (Curve K) := f.outline ++ f.holes.flatten

def Within (box : Box K) (slack : Pt K) (b : Box K) : Prop :=
  box.u0 - slack.u ≤ b.u0 ∧ b.u1 ≤ box.u1 + slack.u ∧ box.v0 - slack.v ≤ b.v0 ∧ b.v1 ≤ box.v1 + slack.v
instance (box : Box K) (slack : Pt K) (b : Box K) : Decidable (Within box slack b) := by unfold Within; infer_instance

def outside (f : Face K) : Bool := f.trims.any fun c => !decide (Within f.box f.slack (boxOf c))

def pairs {α : Type} (test : α → α → Bool) : List α → Bool
  | [] => false
  | a :: rest => rest.any (test a) || pairs test rest

def crossing (l : Limits K) (root : K → K) (f : Face K) : Bool :=
  pairs (fun a b => decide (Crosses l.e l.g (root (radicand a b)) a b)) f.trims

/-- The box of a loop. -/
def loopBox (loop : List (Curve K)) : Box K :=
  match loop.map boxOf with
  | [] => ⟨0, 0, 0, 0⟩
  | b :: rest => rest.foldl (fun m c => ⟨low m.u0 c.u0, high m.u1 c.u1, low m.v0 c.v0, high m.v1 c.v1⟩) b

def Near (e a b : K) : Prop := a - b < e ∧ b - a < e
/-- Whether two boxes are one, to within `e`. -/
def OneBox (e : K) (a b : Box K) : Prop := Near e a.u0 b.u0 ∧ Near e a.u1 b.u1 ∧ Near e a.v0 b.v0 ∧ Near e a.v1 b.v1
instance (e : K) (a b : Box K) : Decidable (OneBox e a b) := by unfold OneBox Near; infer_instance

/-- Whether the point of a trim of `hole` is inside `loop`. -/
def hasPointIn (n : Pt K) (hole loop : List (Curve K)) : Bool := hole.any fun d => inside n (sample n d) loop

def misplaced (l : Limits K) (f : Face K) : Bool :=
  f.holes.any (fun h => h.any fun d => !inside l.n (sample l.n d) f.outline) ||
    pairs (fun h k => decide (OneBox l.e (loopBox h) (loopBox k)) || hasPointIn l.n h k || hasPointIn l.n k h) f.holes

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

/-- **N.** Without a finding, a trim of a hole lies whole in the outline, where it does not touch it. -/
theorem hole_stays {l : Limits K} {root : K → K} (roots : Roots root) (unit : l.n.dot l.n = 1) {f : Face K} (none : misplaced l f = false)
    (closed : Closed f.outline) {hole : List (Curve K)} (mh : hole ∈ f.holes) {d : Curve K} (m : d ∈ hole) (s : Sound d)
    (clear : ∀ c ∈ f.outline, Free c d) {x : Pt K} (on : On d x) :
    inside l.n x f.outline = true := by
  rw [trim_keeps_side roots (by rw [unit]; exact OrderedRing.zero_lt_one) s f.outline closed clear x (sample l.n d) on (sample_on unit s)]
  simp only [misplaced, Bool.or_eq_false_iff, List.any_eq_false] at none
  have := none.1 hole mh; simp only [List.any_eq_true, _root_.not_exists, _root_.not_and] at this
  have := this d m; simpa using this

/-- **N.** Without a finding, no trim of a hole has a point in another hole that it does not touch. -/
theorem hole_apart {l : Limits K} {root : K → K} (roots : Roots root) (unit : l.n.dot l.n = 1) {f : Face K} (none : misplaced l f = false) :
    f.holes.Pairwise fun h k => ∀ a b, (a = h ∧ b = k ∨ a = k ∧ b = h) → Closed b → ∀ d ∈ a, Sound d →
      (∀ c ∈ b, Free c d) → ∀ x, On d x → inside l.n x b = false := by
  simp only [misplaced, Bool.or_eq_false_iff] at none
  refine (pairs_none none.2).imp ?_
  intro h k t a b which closed d m s clear x on
  simp only [Bool.or_eq_false_iff, hasPointIn, List.any_eq_false] at t
  rw [trim_keeps_side roots (by rw [unit]; exact OrderedRing.zero_lt_one) s b closed clear x (sample l.n d) on (sample_on unit s)]
  rcases which with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩
  · have := t.1.2 d m; simpa using this
  · have := t.2 d m; simpa using this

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
def Face.on (l : Limits K) (f : Face K) (frame : Frame K) : Placed K where
  at_ := frame.at_
  find := frame.find
  holds x := decide (f.box.Has x) &&
    (f.outline :: f.holes).foldr (fun loop odd => inside l.n x loop ^^ odd) false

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

/-! ### Two solids that touch

A face has its solid behind it: near one of its points, off its edges, the solid is what lies against its outside `n`. -/

@[grind] def Vec.neg (a : Vec K) : Vec K := ⟨-a.x, -a.y, -a.z⟩
@[grind] def Vec.cross (a b : Vec K) : Vec K := ⟨a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x⟩
@[grind] def Vec.scale (k : K) (a : Vec K) : Vec K := ⟨k * a.x, k * a.y, k * a.z⟩

/-- The outside of a plane face, by its flag `reversed`. -/
def Frame.out (f : Frame K) (reversed : Bool) : Vec K := let z := f.x.cross f.y; if reversed then z.neg else z

def Behind (o n y : Vec K) : Prop := (y.sub o).dot n < 0

/-- Whether two faces on one surface, with the outsides `n` and `m`, are where two solids touch. `joined` says that edges
lead from the one to the other, or that it is not known. -/
def contact (n m : Vec K) (joined : Bool) : Bool := !joined && decide (n.dot m < 0)

/-- Whether two faces of the base are a contact that a step may keep. -/
def rested (e : K) (a b : Placed K) (n m : Vec K) (joined : Bool) (samples : List (Pt K)) : Bool :=
  contact n m joined && overlap e a b samples

/-- What the check says of two faces on one surface. `known` is what `rested` said of the two in the base. -/
def covers (e : K) (a b : Placed K) (n m : Vec K) (joined known : Bool) (samples : List (Pt K)) : Bool :=
  !(known && contact n m joined) && overlap e a b samples

/-- What it says of the base itself: an overlap that is no contact. -/
theorem covers_base {e : K} {a b : Placed K} {n m : Vec K} {joined : Bool} {samples : List (Pt K)} :
    covers e a b n m joined (rested e a b n m joined samples) samples =
      (!contact n m joined && overlap e a b samples) := by
  unfold covers rested; cases contact n m joined <;> cases overlap e a b samples <;> rfl

/-- Of two faces that lie over each other, only a contact that was one in the base passes. -/
theorem covers_passes {e : K} {a b : Placed K} {n m : Vec K} {joined known : Bool} {samples : List (Pt K)}
    (over : overlap e a b samples = true) (passes : covers e a b n m joined known samples = false) :
    known = true ∧ contact n m joined = true := by
  simpa [covers, over] using passes

/-- A contact that the base does not have is told of, as any overlap. -/
theorem covers_new {e : K} {a b : Placed K} {n m : Vec K} {joined : Bool} {samples : List (Pt K)} :
    covers e a b n m joined false samples = overlap e a b samples := by simp [covers]

theorem dot_scale (a n : Vec K) (k : K) : a.dot (n.scale k) = k * a.dot n := by grind

theorem dot_self (n : Vec K) : 0 ≤ n.dot n := by
  have square (a : K) : 0 ≤ a * a := by
    have := signs a a
    rcases (by grind : 0 < a ∨ a = 0 ∨ a < 0) with h | h | h
    · have := this.1 h h; grind
    · grind
    · have := this.2.2.2.1 h h; grind
  have := square n.x; have := square n.y; have := square n.z; unfold Vec.dot; grind

/-- **S.** What the check lets pass as a contact is one: no point near it is in both solids. On one surface the two
outsides are parallel. -/
theorem contact_apart {n m : Vec K} {k : K} {joined : Bool} (one : m = n.scale k) (touch : contact n m joined = true)
    (o y : Vec K) : ¬(Behind o n y ∧ Behind o m y) := by
  simp only [contact, Bool.and_eq_true, decide_eq_true_eq] at touch
  have away := touch.2
  subst one
  rw [dot_scale] at away
  have square := dot_self n
  rintro ⟨h, h'⟩
  unfold Behind at h h'
  rw [dot_scale] at h'
  generalize n.dot n = s at *
  generalize (y.sub o).dot n = t at *
  have a := signs k s
  have b := signs k t
  rcases (by grind : 0 < k ∨ k = 0 ∨ k < 0) with c | c | c
  · rcases (by grind : s = 0 ∨ 0 < s) with d | d
    · grind
    · have := a.1 c d; grind
  · grind
  · have := b.2.2.2.1 c h; grind

/-- **S.** And where the check tells of two faces that were a contact in the base, and that no edges join, what is behind
the one is behind the other: near the point that both hold, each solid is in the other. -/
theorem covers_inside {e : K} {a b : Placed K} {n m : Vec K} {k : K} {samples : List (Pt K)} (one : m = n.scale k)
    (some : n.dot m ≠ 0) (found : covers e a b n m false true samples = true) :
    (∃ x y, a.holds x = true ∧ b.holds y = true ∧ ((b.at_ y).sub (a.at_ x)).dot ((b.at_ y).sub (a.at_ x)) ≤ e * e) ∧
    ∀ o y, Behind o n y → Behind o m y := by
  simp only [covers, contact, Bool.and_eq_true, Bool.not_eq_true', Bool.not_false, Bool.true_and,
    decide_eq_false_iff_not] at found
  refine ⟨overlap_true found.2, fun o y h => ?_⟩
  have same := found.1
  subst one
  rw [dot_scale] at same some
  have square := dot_self n
  unfold Behind at h ⊢
  rw [dot_scale]
  generalize n.dot n = s at *
  generalize (y.sub o).dot n = t at *
  have a := signs k s
  have b := signs k t
  rcases (by grind : 0 < k ∨ k = 0 ∨ k < 0) with c | c | c
  · exact b.2.1 c h
  · grind
  · rcases (by grind : s = 0 ∨ 0 < s) with d | d
    · grind
    · have := a.2.2.1 c d; grind

/-- Faces that edges join are one solid's, and told of whichever way they look. -/
theorem covers_joined {e : K} {a b : Placed K} {n m : Vec K} {known : Bool} {samples : List (Pt K)} :
    covers e a b n m true known samples = overlap e a b samples := by simp [covers, contact]

/-! ### What the tests must not miss

Two holes that touch cross nowhere but at their ends, so `crossing` alone does not say that they share no point. -/

def limits : Limits Rat := ⟨1 / 10000, 1 / 1000000000, ⟨225 / 353, 272 / 353⟩⟩

/-- The lines from `p` through some points and back to `first`. -/
def polygon (first : Pt K) : Pt K → List (Pt K) → List (Curve K)
  | p, [] => [.line p first]
  | p, q :: rest => .line p q :: polygon first q rest

def rectangle (a b c d : Rat) : List (Curve Rat) := polygon ⟨a, c⟩ ⟨a, c⟩ [⟨b, c⟩, ⟨b, d⟩, ⟨a, d⟩]

/-- A slot with round ends, of radius 1, from `u` to `u + 4` between the centres of its ends. -/
def slot (u : Rat) : List (Curve Rat) :=
  [.line ⟨u, 2⟩ ⟨u + 4, 2⟩, .arc ⟨u + 4, 3⟩ 1 ⟨u + 4, 2⟩ ⟨u + 4, 4⟩ .minor, .line ⟨u + 4, 4⟩ ⟨u, 4⟩,
    .arc ⟨u, 3⟩ 1 ⟨u, 4⟩ ⟨u, 2⟩ .minor]

/-- The answers for a plane of 30 by 20 with an outline and holes. -/
def answers (outline : List (Curve Rat)) (holes : List (List (Curve Rat))) : Bool × Bool × Bool :=
  let f : Face Rat := ⟨⟨0, 30, 0, 20⟩, ⟨0, 0⟩, outline, holes⟩
  (outside f, crossing limits id f, misplaced limits f)

/-- A hole that left its outline whole. -/
theorem moved_hole_seen : answers (rectangle 0 4 0 4) [rectangle 6 7 6 7] = (false, false, true) := by decide +kernel

/-- A hole half in the notch of an L, its edges level with the notch's. -/
theorem notch_seen : answers (polygon ⟨0, 0⟩ ⟨0, 0⟩ [⟨20, 0⟩, ⟨20, 10⟩, ⟨10, 10⟩, ⟨10, 20⟩, ⟨0, 20⟩])
    [rectangle 6 14 10 20] = (false, false, true) := by decide +kernel

/-- Two equal holes, one half over the other along their edges. -/
theorem level_seen : answers (rectangle 0 30 0 20) [rectangle 3 7 3 7, rectangle 5 9 3 7] = (false, false, true) := by
  decide +kernel

/-- Two equal slots, one half over the other: the points of their arcs see it, and the ends of the arcs would not. -/
theorem slots_seen : answers (rectangle 0 30 0 20) [slot 3, slot 5] = (false, false, true) := by decide +kernel

/-- Two holes in one place, whose points are all on each other's edges. -/
theorem same_place_seen : answers (rectangle 0 30 0 20) [slot 3, slot 3] = (false, false, true) := by decide +kernel

/-- A hole in its place, beside another. -/
theorem sound_passes : answers (rectangle 0 30 0 20) [slot 3, slot 10] = (false, false, false) := by decide +kernel

/-- The sides of two trays, 20 and 18 high, on one plane; `reversed` turns the outside of the second round, and `known` says
that the two touch in the base. -/
def sides (reversed joined known : Bool) : Bool :=
  let side (height : Rat) : Face Rat := ⟨⟨0, 30, 0, height⟩, ⟨0, 0⟩, rectangle 0 30 0 height, []⟩
  let frame : Frame Rat := ⟨⟨0, 0, 0⟩, ⟨0, 1, 0⟩, ⟨0, 0, 1⟩⟩
  covers limits.e ((side 20).on limits frame) ((side 18).on limits frame) (frame.out false) (frame.out reversed) joined known
    (samplesIn limits.e (sharedBox frame frame (side 20).box (side 18).box))

/-- Two trays side by side touch, and did in the base: no finding. -/
theorem touching_passes : sides true false true = false := by decide +kernel

/-- Two that come to touch in the drag are seen: a fuse makes one solid of them. -/
theorem come_to_touch_seen : sides true false false = true := by decide +kernel

/-- Two trays on one side of the plane run into each other. -/
theorem level_sides_seen : sides false false true = true := by decide +kernel

/-- A solid that lies against itself is seen too. -/
theorem thin_wall_seen : sides true true true = true := by decide +kernel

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
#print axioms DrawnTable.sign_mul
#print axioms DrawnTable.place_side
#print axioms DrawnTable.leaves_number
#print axioms DrawnTable.share_back
#print axioms DrawnTable.chord_depth
#print axioms DrawnTable.on_chord
#print axioms DrawnTable.leaves_right
#print axioms DrawnTable.sq_zero
#print axioms DrawnTable.apart
#print axioms DrawnTable.way_signs
#print axioms DrawnTable.sign_scale
#print axioms DrawnTable.way_over
#print axioms DrawnTable.exit
#print axioms DrawnTable.shares
#print axioms DrawnTable.one_way
#print axioms DrawnTable.right_on_arc
#print axioms DrawnTable.along_between
#print axioms DrawnTable.along_back
#print axioms DrawnTable.side_along
#print axioms DrawnTable.side_mix
#print axioms DrawnTable.stays_in
#print axioms DrawnTable.free_part
#print axioms DrawnTable.ends_on
#print axioms DrawnTable.cap_steady
#print axioms DrawnTable.free_back
#print axioms DrawnTable.arc_way
#print axioms DrawnTable.trim_way
#print axioms DrawnTable.chain_up
#print axioms DrawnTable.loop_steady
#print axioms DrawnTable.line_keeps_side
#print axioms DrawnTable.weigh
#print axioms DrawnTable.dot_nn
#print axioms DrawnTable.weigh_in
#print axioms DrawnTable.weigh_on
#print axioms DrawnTable.pair_zero
#print axioms DrawnTable.side_sum
#print axioms DrawnTable.side_u
#print axioms DrawnTable.side_v
#print axioms DrawnTable.in_sides
#print axioms DrawnTable.out_sides
#print axioms DrawnTable.signs
#print axioms DrawnTable.leaves_add
#print axioms DrawnTable.hits_add
#print axioms DrawnTable.side_centre
#print axioms DrawnTable.side_zero
#print axioms DrawnTable.on_side
#print axioms DrawnTable.on_arc
#print axioms DrawnTable.ends_apart
#print axioms DrawnTable.sub_ne
#print axioms DrawnTable.arc_between
#print axioms DrawnTable.sides_split
#print axioms DrawnTable.cut
#print axioms DrawnTable.neg_neg
#print axioms DrawnTable.neg_dot
#print axioms DrawnTable.ahead_back
#print axioms DrawnTable.arc_line
#print axioms DrawnTable.line_line
#print axioms DrawnTable.pow_along
#print axioms DrawnTable.far
#print axioms DrawnTable.arc_root
#print axioms DrawnTable.free_swap
#print axioms DrawnTable.chord_free
#print axioms DrawnTable.chords_apart
#print axioms DrawnTable.arcs_even
#print axioms DrawnTable.even_or_cut
#print axioms DrawnTable.arcs_half
#print axioms DrawnTable.arcs_way
#print axioms DrawnTable.trim_fair
#print axioms DrawnTable.chain_fair
#print axioms DrawnTable.part_between
#print axioms DrawnTable.arc_keeps_side
#print axioms DrawnTable.trim_keeps_side
#print axioms DrawnTable.between_sides
#print axioms DrawnTable.between_ends_on
#print axioms DrawnTable.sample_on
#print axioms DrawnTable.pairs_none
#print axioms DrawnTable.nothing_outside
#print axioms DrawnTable.nothing_crosses
#print axioms DrawnTable.hole_stays
#print axioms DrawnTable.hole_apart
#print axioms DrawnTable.overlap_true
#print axioms DrawnTable.frame_find
#print axioms DrawnTable.moved_hole_seen
#print axioms DrawnTable.notch_seen
#print axioms DrawnTable.level_seen
#print axioms DrawnTable.slots_seen
#print axioms DrawnTable.same_place_seen
#print axioms DrawnTable.sound_passes
#print axioms DrawnTable.dot_scale
#print axioms DrawnTable.dot_self
#print axioms DrawnTable.contact_apart
#print axioms DrawnTable.covers_base
#print axioms DrawnTable.covers_passes
#print axioms DrawnTable.covers_new
#print axioms DrawnTable.covers_inside
#print axioms DrawnTable.covers_joined
#print axioms DrawnTable.touching_passes
#print axioms DrawnTable.come_to_touch_seen
#print axioms DrawnTable.level_sides_seen
#print axioms DrawnTable.thin_wall_seen
