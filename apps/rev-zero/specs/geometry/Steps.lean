import Fields
/-!
Every step that a `.field` file can have, written with the few that `F` knows, and what each comes to.

`core/src/claims/lower.rs` writes them the same way. A file's functions follow OpenSCAD: angles in degrees, `%` keeps the
sign of what is divided, `round` takes a half away from zero, and what is true is 1.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type} [Curves K]

namespace F
def num (n : Int) : F := .c n 0
/-- Less a number below zero is more, and the other way round, so that the same distance is written in one way. -/
def less (a b : F) : F := if b = num 0 then a else match b with | .c n d => if n < 0 then .add a (.c (-n) d) else .sub a b | _ => .sub a b
def more (a b : F) : F :=
  if b = num 0 then a else if a = num 0 then b
  else match b with | .c n d => if n < 0 then .sub a (.c (-n) d) else .add a b | _ => .add a b
def neg (a : F) : F := .mul (num (-1)) a
def abs (a : F) : F := .max (.max a a.neg) (num 0)
def up (a : F) : F := (F.floor a.neg).neg
/-- Towards zero. -/
def cutOff (a : F) : F := .sub (.max (num 0) (.floor a)) (.max (num 0) (.floor a.neg))
def round (a : F) : F := .sub (.max (num 0) (.floor (.add a (.c 1 1)))) (.max (num 0) (.floor (.sub (.c 1 1) a)))
def rest (a b : F) : F := .sub a (.mul b (F.div a b).cutOff)
def under (a b : F) : F := .sub (num 1) (.le b a)
def same (a b : F) : F := .min (.le a b) (.le b a)
def differ (a b : F) : F := .sub (num 1) (a.same b)
def truth (a : F) : F := a.differ (num 0)
def both (a b : F) : F := .min a.truth b.truth
def oneOf (a b : F) : F := .max a.truth b.truth
def sign (a : F) : F := .sub ((num 0).under a) (a.under (num 0))
def either (t a b : F) : F := .pick t.truth a b
def cos (a : F) : F := .sin (.add a (num 90))
def tan (a : F) : F := .div (.sin a) a.cos
def beyond (a : F) : F := .sqrt (.sub (num 1) (.mul a a))
def asin (a : F) : F := .angle a a.beyond
def acos (a : F) : F := .angle a.beyond a
def atan (a : F) : F := .angle a (num 1)
def log (a : F) : F := .div (.ln a) (.ln (num 10))
/-- A whole power, by squares. -/
def power (a : F) (n : Nat) : F :=
  if h : n = 0 then num 1 else if n = 1 then a
  else let half := a.power (n / 2); let s := F.mul half half; if n % 2 = 0 then s else .mul a s
termination_by n
decreasing_by omega
def anyPower (a b : F) : F := .exp (.mul b (.ln a))
end F

theorem num_eval (p : Nat → K) (n : Int) : (F.num n).eval p = (n : K) := whole_eval p rfl
theorem num0 (p : Nat → K) : (F.num 0).eval p = 0 := by rw [num_eval, cast_zero]
theorem num1 (p : Nat → K) : (F.num 1).eval p = 1 := by rw [num_eval, cast_one]
theorem half_eval (p : Nat → K) : (F.c 1 1).eval p + (F.c 1 1).eval p = 1 := by
  have a : (((2 ^ 1 : Nat) : Int) : K) = 1 + 1 := by rw [show ((2 ^ 1 : Nat) : Int) = 1 + 1 from rfl, cast_add, cast_one]
  have := pos_one (K := K)
  simp only [F.eval]; rw [a, cast_one]; grind
theorem turned_number (p : Nat → K) (n : Int) (d : Nat) : (F.c (-n) d).eval p = -(F.c n d).eval p := by
  simp only [F.eval, cast_neg]; grind
theorem less_means (p : Nat → K) (a b : F) : (a.less b).eval p = a.eval p - b.eval p := by
  unfold F.less; split
  · rename_i h; rw [h, num0]; grind
  · split
    · split
      · simp only [show ∀ x y : F, (F.add x y).eval p = x.eval p + y.eval p from fun _ _ => rfl, turned_number]; grind
      · rfl
    · rfl
theorem more_means (p : Nat → K) (a b : F) : (a.more b).eval p = a.eval p + b.eval p := by
  unfold F.more; split
  · rename_i h; rw [h, num0]; grind
  · split
    · rename_i h; rw [h, num0]; grind
    · split
      · split
        · simp only [show ∀ x y : F, (F.sub x y).eval p = x.eval p - y.eval p from fun _ _ => rfl, turned_number]; grind
        · rfl
      · rfl
theorem neg_means (p : Nat → K) (a : F) : a.neg.eval p = -a.eval p := by
  simp only [F.neg, F.eval, num_eval, cast_neg, cast_one]; grind
open Classical in
theorem abs_means (p : Nat → K) (a : F) : a.abs.eval p = if 0 ≤ a.eval p then a.eval p else -a.eval p := by
  simp only [F.abs, F.eval, neg_means, num0, greater]; grind
/-- `ceil`: the least whole number that is not below. -/
theorem up_means (p : Nat → K) (a : F) : ∃ n : Int, a.up.eval p = (n : K) ∧ a.eval p ≤ (n : K) ∧ (n : K) < a.eval p + 1 := by
  refine ⟨-Curves.floor (-a.eval p), ?_, ?_⟩
  · simp only [F.up, neg_means, F.eval, cast_neg]
  · have := Curves.floor_le (-a.eval p); have := Curves.lt_floor (-a.eval p); rw [cast_neg]; grind
theorem floor_not_neg {x : K} (h : 0 ≤ x) : (0 : K) ≤ (Curves.floor x : K) := by
  have := lt_of_cast (K := K) (a := 0) (b := Curves.floor x + 1) (by have := Curves.lt_floor x; rw [cast_zero, cast_add, cast_one]; grind)
  have := cast_le (K := K) (show 0 ≤ Curves.floor x by omega); rwa [cast_zero] at this
theorem floor_neg {x : K} (h : x < 1) : (Curves.floor x : K) ≤ 0 := by
  have := lt_of_cast (K := K) (a := Curves.floor x) (b := 1) (by have := Curves.floor_le x; rw [cast_one]; grind)
  have := cast_le (K := K) (show Curves.floor x ≤ 0 by omega); rwa [cast_zero] at this
open Classical in
theorem cutOff_means (p : Nat → K) (a : F) :
    a.cutOff.eval p = if 0 ≤ a.eval p then (Curves.floor (a.eval p) : K) else -(Curves.floor (-a.eval p) : K) := by
  simp only [F.cutOff, F.eval, neg_means, num0]
  have o := pos_one (K := K)
  split
  · rename_i h; have := floor_not_neg h; have := floor_neg (x := -a.eval p) (by grind); simp only [greater]; grind
  · rename_i h; have := floor_neg (x := a.eval p) (by grind); have := floor_not_neg (x := -a.eval p) (by grind); simp only [greater]; grind
theorem rest_means (p : Nat → K) (a b : F) : (a.rest b).eval p = a.eval p - b.eval p * (F.div a b).cutOff.eval p := by
  simp only [F.rest, F.eval]
/-- The nearest whole number, and from the middle the one that is further from zero. -/
theorem round_means (p : Nat → K) (a : F) : ∃ n : Int, a.round.eval p = (n : K) ∧
    (n : K) + (n : K) ≤ a.eval p + a.eval p + 1 ∧ a.eval p + a.eval p ≤ (n : K) + (n : K) + 1 := by
  have h := half_eval p; have o := pos_one (K := K)
  generalize e : (F.c 1 1).eval p = w at h
  have f1 := Curves.floor_le (a.eval p + w); have f2 := Curves.lt_floor (a.eval p + w)
  have g1 := Curves.floor_le (w - a.eval p); have g2 := Curves.lt_floor (w - a.eval p)
  by_cases q : 0 ≤ a.eval p
  · refine ⟨Curves.floor (a.eval p + w), ?_, by grind, by grind⟩
    have r : a.round.eval p = greater 0 (Curves.floor (a.eval p + w) : K) - greater 0 (Curves.floor (w - a.eval p) : K) := by
      simp only [F.round, F.eval, num0] at *; rw [e]
    have := floor_not_neg (x := a.eval p + w) (by grind); have := floor_neg (x := w - a.eval p) (by grind)
    rw [r]; simp only [greater]; grind
  · refine ⟨-Curves.floor (w - a.eval p), ?_, by rw [cast_neg]; grind, by rw [cast_neg]; grind⟩
    have r : a.round.eval p = greater 0 (Curves.floor (a.eval p + w) : K) - greater 0 (Curves.floor (w - a.eval p) : K) := by
      simp only [F.round, F.eval, num0] at *; rw [e]
    have := floor_neg (x := a.eval p + w) (by grind); have := floor_not_neg (x := w - a.eval p) (by grind)
    rw [r, cast_neg]; simp only [greater]; grind
open Classical in
theorem under_means (p : Nat → K) (a b : F) : (a.under b).eval p = if a.eval p < b.eval p then 1 else 0 := by
  simp only [F.under, F.eval, num1]; split <;> split <;> grind
open Classical in
theorem same_means (p : Nat → K) (a b : F) : (a.same b).eval p = if a.eval p = b.eval p then 1 else 0 := by
  have := pos_one (K := K); simp only [F.same, F.eval, lesser]; grind
open Classical in
theorem differ_means (p : Nat → K) (a b : F) : (a.differ b).eval p = if a.eval p = b.eval p then 0 else 1 := by
  simp only [F.differ, F.eval, num1, same_means]; split <;> grind
open Classical in
theorem truth_means (p : Nat → K) (a : F) : a.truth.eval p = if a.eval p = 0 then 0 else 1 := by
  simp only [F.truth, differ_means, num0]
open Classical in
theorem both_means (p : Nat → K) (a b : F) : (a.both b).eval p = if a.eval p ≠ 0 ∧ b.eval p ≠ 0 then 1 else 0 := by
  have := pos_one (K := K); simp only [F.both, F.eval, truth_means, lesser]; grind
open Classical in
theorem oneOf_means (p : Nat → K) (a b : F) : (a.oneOf b).eval p = if a.eval p ≠ 0 ∨ b.eval p ≠ 0 then 1 else 0 := by
  have := pos_one (K := K); simp only [F.oneOf, F.eval, truth_means, greater]; grind
open Classical in
theorem sign_means (p : Nat → K) (a : F) : a.sign.eval p = if 0 < a.eval p then 1 else if a.eval p < 0 then -1 else 0 := by
  simp only [F.sign, F.eval, under_means, num0]; grind
open Classical in
theorem either_means (p : Nat → K) (t a b : F) : (t.either a b).eval p = if t.eval p ≠ 0 then a.eval p else b.eval p := by
  have := pos_one (K := K); simp only [F.either, F.eval, truth_means]; grind

/-! ## The other way round: what a sine, a cosine or a slope came from -/
theorem root_one : Number.sqrt (1 : K) = 1 := by
  have a := Number.sqrt_sq (1 : K) (by have := pos_one (K := K); grind); have b := Number.sqrt_nonneg (1 : K)
  generalize Number.sqrt (1 : K) = s at *
  have : (s - 1) * (s + 1) = 0 := by grind
  have : s + 1 ≠ 0 := by have := pos_one (K := K); grind
  grind
theorem cos_means (p : Nat → K) (a : F) : a.cos.eval p = Curves.sin (a.eval p + ((90 : Int) : K)) := by
  simp only [F.cos, F.eval, num_eval]
theorem beyond_means (p : Nat → K) (a : F) (h : a.eval p * a.eval p ≤ 1) :
    a.beyond.eval p * a.beyond.eval p = 1 - a.eval p * a.eval p ∧ 0 ≤ a.beyond.eval p := by
  simp only [F.beyond, F.eval, num1]; exact ⟨Number.sqrt_sq _ (by grind), Number.sqrt_nonneg _⟩
/-- The angle, from -90 to 90 degrees, that has the sine. -/
theorem asin_means (p : Nat → K) (a : F) (h : a.eval p * a.eval p ≤ 1) :
    Curves.sin (a.asin.eval p) = a.eval p ∧ 0 ≤ Curves.sin (a.asin.eval p + ((90 : Int) : K)) := by
  have b := beyond_means p a h
  have y := Curves.angle_y (a.eval p) (a.beyond.eval p); have x := Curves.angle_x (a.eval p) (a.beyond.eval p)
  have e : a.eval p * a.eval p + a.beyond.eval p * a.beyond.eval p = 1 := by grind
  rw [e, root_one] at x y
  have z : a.asin.eval p = Curves.angle (a.eval p) (a.beyond.eval p) := rfl
  rw [z]; grind
/-- The angle, from 0 to 180 degrees, that has the cosine. -/
theorem acos_means (p : Nat → K) (a : F) (h : a.eval p * a.eval p ≤ 1) :
    Curves.sin (a.acos.eval p + ((90 : Int) : K)) = a.eval p ∧ 0 ≤ Curves.sin (a.acos.eval p) := by
  have b := beyond_means p a h
  have y := Curves.angle_y (a.beyond.eval p) (a.eval p); have x := Curves.angle_x (a.beyond.eval p) (a.eval p)
  have e : a.beyond.eval p * a.beyond.eval p + a.eval p * a.eval p = 1 := by grind
  rw [e, root_one] at x y
  have z : a.acos.eval p = Curves.angle (a.beyond.eval p) (a.eval p) := rfl
  rw [z]; grind
theorem atan_means (p : Nat → K) (a : F) :
    Curves.sin (a.atan.eval p) = a.eval p * Curves.sin (a.atan.eval p + ((90 : Int) : K)) ∧ 0 < Curves.sin (a.atan.eval p + ((90 : Int) : K)) := by
  have y := Curves.angle_y (a.eval p) 1; have x := Curves.angle_x (a.eval p) 1
  have o := pos_one (K := K)
  have n := far (a.eval p) (1 : K) (.inr (by grind))
  have s := sign_of n x o
  have z : a.atan.eval p = Curves.angle (a.eval p) 1 := by simp only [F.atan, F.eval, num1]
  rw [z]; refine ⟨?_, s⟩
  generalize Number.sqrt (a.eval p * a.eval p + 1 * 1) = r at *
  have : r * (Curves.sin (Curves.angle (a.eval p) 1) - a.eval p * Curves.sin (Curves.angle (a.eval p) 1 + ((90 : Int) : K))) = 0 := by grind
  grind
/-- Ten to the power of it gives the number back. -/
theorem log_means (p : Nat → K) (a : F) (h : 0 < a.eval p) (n : Curves.ln ((10 : Int) : K) ≠ 0) :
    Curves.exp (a.log.eval p * Curves.ln ((10 : Int) : K)) = a.eval p := by
  simp only [F.log, F.eval, num_eval]
  have : Curves.ln (a.eval p) / Curves.ln ((10 : Int) : K) * Curves.ln ((10 : Int) : K) = Curves.ln (a.eval p) := by grind
  rw [this]; exact Curves.exp_ln _ h
theorem power_means (p : Nat → K) (a : F) (n : Nat) : (a.power n).eval p = a.eval p ^ n := by
  induction n using Nat.strongRecOn with
  | _ n ih =>
    unfold F.power; split
    · rename_i h; subst h; rw [num1]; grind
    · split
      · rename_i h; subst h; grind
      · have e := ih (n / 2) (by omega)
        have two : a.eval p ^ (n / 2) * a.eval p ^ (n / 2) = a.eval p ^ (n / 2 + n / 2) := (Semiring.pow_add _ _ _).symm
        simp only; split
        · simp only [F.eval, e, two]; congr 1; omega
        · simp only [F.eval, e, two]
          have : a.eval p ^ n = a.eval p ^ (n / 2 + n / 2 + 1) := by congr 1; omega
          rw [this, Semiring.pow_succ]; grind
end Geo
#print axioms Geo.num_eval
#print axioms Geo.num0
#print axioms Geo.num1
#print axioms Geo.half_eval
#print axioms Geo.turned_number
#print axioms Geo.less_means
#print axioms Geo.more_means
#print axioms Geo.neg_means
#print axioms Geo.abs_means
#print axioms Geo.up_means
#print axioms Geo.floor_not_neg
#print axioms Geo.floor_neg
#print axioms Geo.cutOff_means
#print axioms Geo.rest_means
#print axioms Geo.round_means
#print axioms Geo.under_means
#print axioms Geo.same_means
#print axioms Geo.differ_means
#print axioms Geo.truth_means
#print axioms Geo.both_means
#print axioms Geo.oneOf_means
#print axioms Geo.sign_means
#print axioms Geo.either_means
#print axioms Geo.root_one
#print axioms Geo.cos_means
#print axioms Geo.beyond_means
#print axioms Geo.asin_means
#print axioms Geo.acos_means
#print axioms Geo.atan_means
#print axioms Geo.log_means
#print axioms Geo.power_means
