import Geo
/-!
What a formula of a model is, what it stands for, and when it has a value at all.

Lean's core only. Every theorem holds for any ordered field that has square roots, sines and the like (`Curves`), so for
the real numbers too, without these files having to know what a real number is.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast

/-- The start of the series of a sine, for an angle in radians. -/
def sinStart {K : Type} [Field K] (r : K) : K :=
  let u := r * r
  let n (k : Int) : K := (k : K)
  r * (1 - u / n 6 * (1 - u / n 20 * (1 - u / n 42 * (1 - u / n 72 * (1 - u / n 110)))))
/-- The start of the series of the exponential. -/
def expStart {K : Type} [Field K] (x : K) : K :=
  let n (k : Int) : K := (k : K)
  1 + x * (1 + x / n 2 * (1 + x / n 3 * (1 + x / n 4 * (1 + x / n 5 * (1 + x / n 6 * (1 + x / n 7 * (1 + x / n 8
    * (1 + x / n 9 * (1 + x / n 10 * (1 + x / n 11 * (1 + x / n 12)))))))))))

/-- What is assumed of the curves that a formula can use. All angles are in degrees, as in a model's text. Each line is a
known fact about the real numbers. -/
class Curves (K : Type) extends Number K where
  floor : K → Int
  floor_le : ∀ x, (floor x : K) ≤ x
  lt_floor : ∀ x, x < (floor x : K) + 1
  sin : K → K
  sin_half : ∀ x, sin (x + ((180 : Int) : K)) = - sin x
  sin_neg : ∀ x, sin (-x) = - sin x
  sin_mono : ∀ x y, -((90 : Int) : K) ≤ x → x ≤ y → y ≤ ((90 : Int) : K) → sin x ≤ sin y
  sin_pos : ∀ x, 0 < x → x < ((180 : Int) : K) → 0 < sin x
  sin_sub : ∀ x y, sin (x - y) = sin x * sin (y + ((90 : Int) : K)) - sin (x + ((90 : Int) : K)) * sin y
  /-- A degree in radians, and two numbers it lies between: 2^32 times it is 74961320.6. -/
  degree : K
  degree_low : ((74961320 : Int) : K) ≤ degree * ((4294967296 : Int) : K)
  degree_high : degree * ((4294967296 : Int) : K) ≤ ((74961321 : Int) : K)
  sin_low : ∀ x, 0 ≤ x → x ≤ ((90 : Int) : K) → sinStart (x * degree) ≤ sin x
  sin_high : ∀ x, 0 ≤ x → x ≤ ((90 : Int) : K) → sin x * ((16777216 : Int) : K) ≤ sinStart (x * degree) * ((16777216 : Int) : K) + 1
  /-- The direction of a point from the origin: `atan2(y, x)`. -/
  angle : K → K → K
  angle_low : ∀ y x, -((180 : Int) : K) ≤ angle y x
  angle_high : ∀ y x, angle y x ≤ ((180 : Int) : K)
  angle_y : ∀ y x, y = Number.sqrt (y * y + x * x) * sin (angle y x)
  angle_x : ∀ y x, x = Number.sqrt (y * y + x * x) * sin (angle y x + ((90 : Int) : K))
  exp : K → K
  exp_add : ∀ x y, exp (x + y) = exp x * exp y
  exp_pos : ∀ x, 0 < exp x
  exp_mono : ∀ x y, x < y → exp x < exp y
  exp_low : ∀ x, 0 ≤ x → x ≤ 1 → expStart x ≤ exp x
  exp_high : ∀ x, 0 ≤ x → x ≤ 1 → exp x * ((2147483648 : Int) : K) ≤ expStart x * ((2147483648 : Int) : K) + 1
  ln : K → K
  exp_ln : ∀ x, 0 < x → exp (ln x) = x

variable {K : Type}

/-! ## Numbers -/
section
variable [Number K]







theorem pos_one : (0 : K) < 1 := OrderedRing.zero_lt_one
theorem cast_lt {a b : Int} (h : a < b) : (a : K) < (b : K) := by
  have := cast_le (K := K) (show a + 1 ≤ b by omega); rw [cast_add, cast_one] at this
  have := pos_one (K := K); grind
theorem lt_of_cast {a b : Int} (h : (a : K) < (b : K)) : a < b := by
  rcases Int.lt_or_le a b with q | q
  · exact q
  · have := cast_le (K := K) q; grind
theorem cast_pos {a : Int} (h : 0 < a) : (0 : K) < (a : K) := by
  have := cast_lt (K := K) h; rwa [cast_zero] at this
theorem times_nonneg {a b : K} (ha : 0 ≤ a) (hb : 0 ≤ b) : 0 ≤ a * b := OrderedRing.mul_nonneg ha hb
theorem times_pos {a b : K} (ha : 0 < a) (hb : 0 < b) : 0 < a * b := OrderedRing.mul_pos ha hb

/-- Both sides may be divided by what is above zero. -/
theorem le_of_mul {a b c : K} (hc : 0 < c) (h : a * c ≤ b * c) : a ≤ b := by
  by_cases q : a ≤ b
  · exact q
  · have := times_pos (show 0 < a - b by grind) hc; grind
theorem times_le {a b c : K} (hc : 0 ≤ c) (h : a ≤ b) : a * c ≤ b * c := by
  have := times_nonneg (show 0 ≤ b - a by grind) hc; grind


end

/-! ## Formulas -/
/-- A formula. Axes 0, 1 and 2 are x, y and z of a point; the rest are the sliders of the model. Every step that a
`.field` file can have is made of these: `Steps.lean`. -/
inductive F
  | ax (i : Nat)
  /-- `n / 2^d`: every number a computer holds is one of these, exactly. -/
  | c (n : Int) (d : Nat)
  | add (a b : F) | sub (a b : F) | mul (a b : F) | div (a b : F) | min (a b : F) | max (a b : F)
  | sqrt (a : F) | sin (a : F) | angle (y x : F) | exp (a : F) | ln (a : F) | floor (a : F)
  /-- 1 when `a ≤ b`, else 0. -/
  | le (a b : F)
  /-- `a` when `t` is above 0, else `b`. -/
  | pick (t a b : F)
deriving Repr, BEq, DecidableEq, Inhabited

variable [Curves K]
open Classical in
noncomputable def F.eval (p : Nat → K) : F → K
  | .ax i => p i | .c n d => (n : K) / (((2 ^ d : Nat) : Int) : K)
  | .add a b => a.eval p + b.eval p
  | .sub a b => a.eval p - b.eval p
  | .mul a b => a.eval p * b.eval p
  | .div a b => a.eval p / b.eval p
  | .min a b => lesser (a.eval p) (b.eval p)
  | .max a b => greater (a.eval p) (b.eval p)
  | .sqrt a => Number.sqrt (a.eval p)
  | .sin a => Curves.sin (a.eval p)
  | .angle y x => Curves.angle (y.eval p) (x.eval p)
  | .exp a => Curves.exp (a.eval p)
  | .ln a => Curves.ln (a.eval p)
  | .floor a => (Curves.floor (a.eval p) : K)
  | .le a b => if a.eval p ≤ b.eval p then 1 else 0
  | .pick t a b => if 0 < t.eval p then a.eval p else b.eval p

/-- Whether the formula has a value at a point: nothing is divided by zero, no root or logarithm is taken of what has
none. Only the branch that is taken counts. -/
def F.ok (p : Nat → K) : F → Prop
  | .ax _ => True | .c _ _ => True
  | .add a b | .sub a b | .mul a b | .min a b | .max a b | .angle a b | .le a b => a.ok p ∧ b.ok p
  | .div a b => a.ok p ∧ b.ok p ∧ b.eval p ≠ 0
  | .sqrt a => a.ok p ∧ 0 ≤ a.eval p
  | .ln a => a.ok p ∧ 0 < a.eval p
  | .sin a | .exp a | .floor a => a.ok p
  | .pick t a b => t.ok p ∧ (0 < t.eval p → a.ok p) ∧ (¬ 0 < t.eval p → b.ok p)

theorem lesser_at_most (a b c : K) : lesser a b ≤ c ↔ a ≤ c ∨ b ≤ c := by simp only [lesser]; split <;> grind
theorem greater_at_most (a b c : K) : greater a b ≤ c ↔ a ≤ c ∧ b ≤ c := by simp only [greater]; split <;> grind
theorem greater_lt (a b c : K) : greater a b < c ↔ a < c ∧ b < c := by simp only [greater]; split <;> grind
theorem at_most_lesser (a b c : K) : c ≤ lesser a b ↔ c ≤ a ∧ c ≤ b := by simp only [lesser]; split <;> grind
theorem at_most_greater (a b c : K) : c ≤ greater a b ↔ c ≤ a ∨ c ≤ b := by simp only [greater]; split <;> grind
end Geo
#print axioms Geo.pos_one
#print axioms Geo.cast_lt
#print axioms Geo.lt_of_cast
#print axioms Geo.cast_pos
#print axioms Geo.times_nonneg
#print axioms Geo.times_pos
#print axioms Geo.le_of_mul
#print axioms Geo.times_le
#print axioms Geo.lesser_at_most
#print axioms Geo.greater_at_most
#print axioms Geo.greater_lt
#print axioms Geo.at_most_lesser
#print axioms Geo.at_most_greater
