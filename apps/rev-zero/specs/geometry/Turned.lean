import Kinds
/-! Turned shapes, with turns that whole numbers give exactly. Four whole numbers make a turn, as a
quaternion does: `⟨2, 0, 0, 1⟩` turns about z so that 5 along x becomes 3 along x and 4 along y. No sine
is taken and nothing is rounded, so the checker takes a turned shape like any other. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

structure Turn where
  a : Int
  b : Int
  c : Int
  d : Int
deriving Repr, DecidableEq, Inhabited
def Turn.n (q : Turn) : Int := q.a*q.a + q.b*q.b + q.c*q.c + q.d*q.d
/-- The nine whole numbers of the turn, row by row. Divided by `n` they are its matrix. -/
def Turn.at (q : Turn) : Nat → Nat → Int
  | 0, 0 => q.a*q.a + q.b*q.b - q.c*q.c - q.d*q.d | 0, 1 => 2*(q.b*q.c - q.a*q.d) | 0, _ => 2*(q.b*q.d + q.a*q.c)
  | 1, 0 => 2*(q.b*q.c + q.a*q.d) | 1, 1 => q.a*q.a - q.b*q.b + q.c*q.c - q.d*q.d | 1, _ => 2*(q.c*q.d - q.a*q.b)
  | _, 0 => 2*(q.b*q.d - q.a*q.c) | _, 1 => 2*(q.c*q.d + q.a*q.b) | _, _ => q.a*q.a - q.b*q.b - q.c*q.c + q.d*q.d
/-- `n` times the turned point, and `n` times the point turned back. -/
def Turn.go' (q : Turn) (v : V K) : V K :=
  ⟨(q.at 0 0 : K)*v.x + (q.at 0 1 : K)*v.y + (q.at 0 2 : K)*v.z, (q.at 1 0 : K)*v.x + (q.at 1 1 : K)*v.y + (q.at 1 2 : K)*v.z,
   (q.at 2 0 : K)*v.x + (q.at 2 1 : K)*v.y + (q.at 2 2 : K)*v.z⟩
def Turn.back' (q : Turn) (v : V K) : V K :=
  ⟨(q.at 0 0 : K)*v.x + (q.at 1 0 : K)*v.y + (q.at 2 0 : K)*v.z, (q.at 0 1 : K)*v.x + (q.at 1 1 : K)*v.y + (q.at 2 1 : K)*v.z,
   (q.at 0 2 : K)*v.x + (q.at 1 2 : K)*v.y + (q.at 2 2 : K)*v.z⟩
def V.by (v : V K) (k : K) : V K := ⟨k*v.x, k*v.y, k*v.z⟩
def Turn.go (q : Turn) (v : V K) : V K := (q.go' v).by (q.n : K)⁻¹
def Turn.back (q : Turn) (v : V K) : V K := (q.back' v).by (q.n : K)⁻¹
theorem n_pos (q : Turn) (h : 0 < q.n) : 0 < (q.n : K) := by
  have := cast_le (K := K) (show (1:Int) ≤ q.n by omega); have := one_pos (K := K); grind
theorem cast_two : ((2 : Int) : K) = 1 + 1 := by rw [show (2:Int) = 1 + 1 from rfl, cast_add, cast_one]
/-- A turn moves space without bending it: undone by turning back, and every distance stays. -/
theorem turn_motion (q : Turn) (h : 0 < q.n) : Motion (1 : K) q.go q.back := by
  have p := n_pos (K := K) q h
  have i : (q.n : K) * (q.n : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have e : (q.n : K) = (q.a:K)*q.a + (q.b:K)*q.b + (q.c:K)*q.c + (q.d:K)*q.d := by simp only [Turn.n, cast_add, cast_mul]
  have t := cast_two (K := K)
  constructor
  · intro v
    apply vext <;> simp only [Turn.go, Turn.back, Turn.go', Turn.back', V.by, Turn.at, cast_add, cast_sub, cast_mul, t] <;>
      generalize (q.n : K)⁻¹ = m at * <;> generalize (q.n : K) = n at * <;> subst e <;> clear p t <;> grind
  · intro v
    apply vext <;> simp only [Turn.go, Turn.back, Turn.go', Turn.back', V.by, Turn.at, cast_add, cast_sub, cast_mul, t] <;>
      generalize (q.n : K)⁻¹ = m at * <;> generalize (q.n : K) = n at * <;> subst e <;> clear p t <;> grind
  · intro v w
    simp only [dist, Turn.go, Turn.go', V.by, Turn.at, cast_add, cast_sub, cast_mul, t]
    generalize (q.n : K)⁻¹ = m at *; generalize (q.n : K) = n at *
    have ex : ∀ a b : K, m*a - m*b = m*(a - b) := by intro a b; grind
    subst e; clear p t; grind

/-- A whole multiple, also of a negative number. -/
def timesI (z : Int) (e : E) : E := if 0 ≤ z then times z.toNat e else .sub (.c 0) (times (-z).toNat e)
theorem timesI_eval (p : Nat → K) (z : Int) (e : E) : (timesI z e).eval p = (z : K) * e.eval p := by
  have c : ∀ n : Nat, (n : K) = ((n : Int) : K) := fun n => (Ring.intCast_natCast n).symm
  unfold timesI; split
  · rename_i h; rw [times_eval, c, Int.toNat_of_nonneg h]
  · rename_i h; simp only [E.eval]; rw [times_eval, c, Int.toNat_of_nonneg (by omega), cast_neg, cast_zero]; grind
/-- The turned shape, as a formula: `n` times as large in value, and so of the same sign everywhere. -/
def E.turned (q : Turn) : E → E
  | .ax 0 => .add (.add (timesI (q.at 0 0) (.ax 0)) (timesI (q.at 1 0) (.ax 1))) (timesI (q.at 2 0) (.ax 2))
  | .ax 1 => .add (.add (timesI (q.at 0 1) (.ax 0)) (timesI (q.at 1 1) (.ax 1))) (timesI (q.at 2 1) (.ax 2))
  | .ax 2 => .add (.add (timesI (q.at 0 2) (.ax 0)) (timesI (q.at 1 2) (.ax 1))) (timesI (q.at 2 2) (.ax 2))
  | .ax (i + 3) => timesI q.n (.ax (i + 3)) | .c k => .c (q.n * k)
  | .add x y => .add (x.turned q) (y.turned q) | .sub x y => .sub (x.turned q) (y.turned q)
  | .min x y => .min (x.turned q) (y.turned q) | .max x y => .max (x.turned q) (y.turned q)
  | .hyp x y => .hyp (x.turned q) (y.turned q)
theorem turned_eval (q : Turn) (h : 0 < q.n) (v : V K) (s : Nat → K) (e : E) :
    (e.turned q).eval (glue v s) = (q.n : K) * e.eval (glue (q.back v) s) := by
  have p := n_pos (K := K) q h
  have i : (q.n : K) * (q.n : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  induction e with
  | ax j =>
    match j with
    | 0 | 1 | 2 =>
      simp only [E.turned, E.eval, timesI_eval, glue, Turn.back, Turn.back', V.by]
      rw [← Semiring.mul_assoc, i]; grind
    | j + 3 => simp only [E.turned, timesI_eval]; rfl
  | c k => simp only [E.turned, E.eval, cast_mul]
  | add x y hx hy | sub x y hx hy | min x y hx hy | max x y hx hy | hyp x y hx hy =>
    simp only [E.turned, E.eval, hx, hy]
    first | exact root_scale _ _ _ (by grind) | exact lesser_scale _ _ _ p | exact greater_scale _ _ _ p | grind
/-- **A point is in the turned shape when, turned back, it is in the shape.** So claims about parts at an
angle to each other are claims like any other. -/
theorem turned_means (q : Turn) (h : 0 < q.n) (e : E) (s : Nat → K) (v : V K) : (e.turned q).space s v ↔ e.space s (q.back v) := by
  simp only [E.space, E.solid, turned_eval q h]
  have := Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := e.eval (glue (q.back v) s)) (b := 0) (n_pos (K := K) q h)
  grind
/-- What stands for a part stands for it turned as well. -/
theorem Represents.turned {M : V K → Prop} {e : E} {s : Nat → K} {f : K} (h : Represents M (e.space s) f) (q : Turn) (hq : 0 < q.n) :
    Represents (fun v => M (q.back v)) ((e.turned q).space s) f := by
  have := h.placed (k := 1) (by have := OrderedRing.zero_lt_one (R := K); grind) (turn_motion q hq)
  have e1 : (e.turned q).space s = fun v => e.space s (q.back v) := by funext v; exact propext (turned_means q hq e s v)
  rw [e1]; rwa [show (1 : K) * f = f by grind] at this

/-! ## Two parts at different angles -/
/-- What has to be at most zero everywhere. Each shape is weighed by the other's `n`, so that the material of
both counts alike and equal parts cancel. -/
def clearGoal (a b : E) (q r : Turn) (d : Nat) : E :=
  .min (.sub (.c 1) (a.turned q)) (.sub (.c (q.n * (r.n * d))) (.add (timesI r.n (a.turned q)) (timesI q.n (b.turned r))))
def clearTurned (w : Box) (t : Tree) (a b : E) (q r : Turn) (d : Nat) : Bool :=
  decide (0 < q.n) && decide (0 < r.n) && b.gentle [0, 1, 2] && Geo.check (clearGoal a b q r d).norm t w
theorem glue_self (p : Nat → K) : glue ⟨p 0, p 1, p 2⟩ p = p := by funext j; match j with | 0 | 1 | 2 | j + 3 => rfl
/-- **If the check says yes, the two turned shapes keep `d` apart**, in every setting of the sliders. -/
theorem clearTurned_sound (w : Box) (t : Tree) (a b : E) (q r : Turn) (d : Nat) (h : clearTurned w t a b q r d = true) :
    (Claim.clear (a.turned q) (b.turned r) d).means K w := by
  simp only [clearTurned, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨hq, hr⟩, g⟩, h⟩ := h
  intro p p' hp _ same ha hb
  have k := check_sound (K := K) _ t w h p hp
  have n := n_pos (K := K) q hq; have m := n_pos (K := K) r hr; have o := one_pos (K := K)
  simp only [clearGoal, E.eval, lesser_le, timesI_eval, cast_mul] at k
  simp only [E.solid] at ha hb
  rw [← glue_self p, turned_eval r hr] at k
  rw [← glue_self p', turned_eval r hr] at hb
  rw [glue_self p] at k
  generalize (a.turned q).eval p = A at *
  let x := b.eval (glue (r.back ⟨p 0, p 1, p 2⟩) p)
  let y := b.eval (glue (r.back ⟨p' 0, p' 1, p' 2⟩) p')
  have k2 : (q.n : K) * ((r.n : K) * ((d : Int) : K)) ≤ (r.n : K) * A + (q.n : K) * ((r.n : K) * x) := by
    rcases k with k | k
    · grind
    · grind
  have z := OrderedRing.mul_nonneg (show 0 ≤ (r.n : K) by grind) (show 0 ≤ -A by grind)
  have k3 : (q.n : K) * ((r.n : K) * ((d : Int) : K)) ≤ (q.n : K) * ((r.n : K) * x) := by grind
  have k4 := (Field.IsOrdered.mul_le_mul_iff_of_pos_left m).1 ((Field.IsOrdered.mul_le_mul_iff_of_pos_left n).1 k3)
  have y0 : y ≤ 0 := by
    have : (r.n : K) * y ≤ (r.n : K) * 0 := by grind
    exact (Field.IsOrdered.mul_le_mul_iff_of_pos_left m).1 this
  have l := gentle_sound b _ g (glue (r.back ⟨p 0, p 1, p 2⟩) p) (glue (r.back ⟨p' 0, p' 1, p' 2⟩) p') (fun i hi _ => by
    match i with
    | 0 | 1 | 2 => simp at hi
    | i + 3 => exact same (i + 3) (by simp))
  have e : dist2 (glue (r.back ⟨p 0, p 1, p 2⟩) p) (glue (r.back ⟨p' 0, p' 1, p' 2⟩) p') [0, 1, 2] = dist2 p p' [0, 1, 2] := by
    have mo := turn_motion (K := K) r hr
    have := mo.dist (r.back ⟨p 0, p 1, p 2⟩) (r.back ⟨p' 0, p' 1, p' 2⟩)
    rw [mo.redo, mo.redo] at this
    have f : ∀ (u v : V K) (s s' : Nat → K), dist2 (glue u s) (glue v s') [0, 1, 2] = dist u v := by intro u v s s'; simp only [dist2, glue, dist]; grind
    rw [f, show dist2 p p' [0, 1, 2] = dist ⟨p 0, p 1, p 2⟩ ⟨p' 0, p' 1, p' 2⟩ by simp only [dist2, dist]; grind, this]; grind
  rw [e] at l
  have d0 := cast_le (K := K) (show (0:Int) ≤ d by omega); rw [cast_zero] at d0
  have := sq_le d0 (show ((d : Int) : K) ≤ x - y by grind)
  grind
end Geo

#print axioms Geo.n_pos
#print axioms Geo.cast_two
#print axioms Geo.turn_motion
#print axioms Geo.timesI_eval
#print axioms Geo.turned_eval
#print axioms Geo.turned_means
#print axioms Geo.Represents.turned
#print axioms Geo.glue_self
#print axioms Geo.clearTurned_sound
