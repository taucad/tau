/-!
# Numbers and sums

What is assumed of numbers, and sums over the coordinates of a model and over its elements. Core Lean only.
Every theorem of this folder holds for any ordered field, so for the real numbers too, and the rational numbers are the
witness that such numbers exist.
-/
namespace Phys
open Lean Grind

/-- What is assumed of numbers: they add, multiply, divide and are ordered as usual. -/
class Number (K : Type) extends Field K, LE K, LT K where
  linear : Std.IsLinearOrder K
  lawful : Std.LawfulOrderLT K
  ordered : OrderedRing K
attribute [instance] Number.linear Number.lawful Number.ordered

/-- The rational numbers are such numbers, so nothing below is about an empty class. -/
instance : Number Rat where
  linear := inferInstance
  lawful := inferInstance
  ordered := inferInstance

variable {K : Type} [Number K]

theorem square_nonneg (a : K) : 0 ≤ a * a := by
  have : 0 ≤ a ^ 2 := OrderedRing.sq_nonneg
  grind

theorem mul_nonneg {a b : K} (ha : 0 ≤ a) (hb : 0 ≤ b) : 0 ≤ a * b := OrderedRing.mul_nonneg ha hb

/-- The sum of `f 0` up to `f (n - 1)`: over the coordinates of a model. -/
def sum : Nat → (Nat → K) → K
  | 0, _ => 0
  | n + 1, f => sum n f + f n

theorem sum_add (n : Nat) (f g : Nat → K) : sum n (fun i => f i + g i) = sum n f + sum n g := by
  induction n with
  | zero => simp only [sum]; grind
  | succ n ih => simp only [sum, ih]; grind

theorem sum_times (n : Nat) (c : K) (f : Nat → K) : sum n (fun i => c * f i) = c * sum n f := by
  induction n with
  | zero => simp only [sum]; grind
  | succ n ih => simp only [sum, ih]; grind

theorem sum_same {n : Nat} {f g : Nat → K} (h : ∀ i, i < n → f i = g i) : sum n f = sum n g := by
  induction n with
  | zero => rfl
  | succ n ih =>
    simp only [sum]
    rw [ih (fun i hi => h i (by omega)), h n (by omega)]

theorem sum_none (n : Nat) : sum n (fun _ => (0 : K)) = 0 := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sum, ih]; grind

theorem sum_zero {n : Nat} {f : Nat → K} (h : ∀ i, i < n → f i = 0) : sum n f = 0 := by
  rw [sum_same h, sum_none]

/-- Two sums, one inside the other, can be taken in either order. -/
theorem sum_swap (n m : Nat) (f : Nat → Nat → K) :
    sum n (fun i => sum m (fun j => f i j)) = sum m (fun j => sum n (fun i => f i j)) := by
  induction n with
  | zero => simp only [sum]; rw [sum_none]
  | succ n ih => simp only [sum, ih]; rw [← sum_add]

/-- The sum over the elements of a model. -/
def total {E : Type} : List E → (E → K) → K
  | [], _ => 0
  | e :: l, f => f e + total l f

theorem total_add {E : Type} (l : List E) (f g : E → K) : total l (fun e => f e + g e) = total l f + total l g := by
  induction l with
  | nil => simp only [total]; grind
  | cons a l ih => simp only [total, ih]; grind

theorem total_times {E : Type} (l : List E) (c : K) (f : E → K) : total l (fun e => c * f e) = c * total l f := by
  induction l with
  | nil => simp only [total]; grind
  | cons a l ih => simp only [total, ih]; grind

theorem total_same {E : Type} {l : List E} {f g : E → K} (h : ∀ e ∈ l, f e = g e) : total l f = total l g := by
  induction l with
  | nil => rfl
  | cons a l ih =>
    simp only [total]
    rw [h a (List.mem_cons_self), ih (fun e he => h e (List.mem_cons_of_mem a he))]

theorem total_none {E : Type} (l : List E) : total l (fun _ => (0 : K)) = 0 := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [total, ih]; grind

theorem total_nonneg {E : Type} {l : List E} {f : E → K} (h : ∀ e ∈ l, 0 ≤ f e) : 0 ≤ total l f := by
  induction l with
  | nil => simp only [total]; grind
  | cons a l ih =>
    simp only [total]
    have h1 := h a (List.mem_cons_self)
    have h2 := ih (fun e he => h e (List.mem_cons_of_mem a he))
    grind

theorem total_append {E : Type} (l m : List E) (f : E → K) : total (l ++ m) f = total l f + total m f := by
  induction l with
  | nil => simp only [total, List.nil_append]; grind
  | cons a l ih => simp only [total, List.cons_append, ih]; grind

/-- A sum over the elements does not depend on their order. -/
theorem total_perm {E : Type} {l m : List E} (p : l.Perm m) (f : E → K) : total l f = total m f := by
  induction p with
  | nil => rfl
  | cons a _ ih => simp only [total, ih]
  | swap a b l => simp only [total]; grind
  | trans _ _ ih1 ih2 => rw [ih1, ih2]

/-- A sum over coordinates of sums over elements is the sum over elements of sums over coordinates. -/
theorem sum_total {E : Type} (n : Nat) (l : List E) (f : Nat → E → K) :
    sum n (fun i => total l (fun e => f i e)) = total l (fun e => sum n (fun i => f i e)) := by
  induction l with
  | nil => simp only [total]; rw [sum_none]
  | cons a l ih => simp only [total]; rw [sum_add, ih]

/-- The product of two lists of numbers, component by component, added up. -/
def dot (k : Nat) (x y : Nat → K) : K := sum k (fun j => x j * y j)

theorem sum_nonneg {n : Nat} {f : Nat → K} (h : ∀ i, i < n → 0 ≤ f i) : 0 ≤ sum n f := by
  induction n with
  | zero => simp only [sum]; grind
  | succ n ih =>
    simp only [sum]
    have := ih (fun i hi => h i (by omega))
    have := h n (by omega)
    grind

/-- Terms that are not below nothing and add up to nothing are each nothing. -/
theorem sum_each_zero {n : Nat} {f : Nat → K} (nn : ∀ i, i < n → 0 ≤ f i) (z : sum n f = 0) : ∀ i, i < n → f i = 0 := by
  induction n with
  | zero => intro i hi; omega
  | succ n ih =>
    simp only [sum] at z
    have a := sum_nonneg (fun i hi => nn i (Nat.lt_succ_of_lt hi))
    have b := nn n (by omega)
    intro i hi
    by_cases c : i = n
    · subst c; grind
    · exact ih (fun i hi => nn i (by omega)) (by grind) i (by omega)

theorem dot_self_nonneg (k : Nat) (x : Nat → K) : 0 ≤ dot k x x := sum_nonneg (fun j _ => square_nonneg (x j))

/-- The product of two lists is never more, squared, than the products of each with itself. -/
theorem dot_squared (k : Nat) (x y : Nat → K) : dot k x y * dot k x y ≤ dot k x x * dot k y y := by
  have expand : ∀ s t : K, sum k (fun j => (s * x j - t * y j) * (s * x j - t * y j))
      = s * s * dot k x x + (-(2 * s * t)) * dot k x y + t * t * dot k y y := by
    intro s t
    unfold dot
    rw [← sum_times, ← sum_times, ← sum_times, ← sum_add, ← sum_add]
    exact sum_same (fun j _ => by grind)
  have nn : ∀ s t : K, 0 ≤ sum k (fun j => (s * x j - t * y j) * (s * x j - t * y j)) :=
    fun s t => sum_nonneg (fun j _ => square_nonneg _)
  have X := dot_self_nonneg k x
  have Y := dot_self_nonneg k y
  have one := nn (dot k y y) (dot k x y)
  rw [expand] at one
  have two := nn (dot k x y) (dot k x x)
  rw [expand] at two
  have plus := nn 1 1
  rw [expand] at plus
  have minus := nn 1 (-1)
  rw [expand] at minus
  apply Classical.byContradiction
  intro no
  -- Y (XY - P²) ≥ 0 and X (XY - P²) ≥ 0, with XY < P².
  have gap : dot k x x * dot k y y - dot k x y * dot k x y < 0 := by grind
  by_cases hy : dot k y y = 0
  · by_cases hx : dot k x x = 0
    · have : dot k x y = 0 := by grind
      rw [this, hx] at no; grind
    · have px : 0 < dot k x x := by grind
      have := OrderedRing.mul_pos px (show (0 : K) < -(dot k x x * dot k y y - dot k x y * dot k x y) by grind)
      grind
  · have py : 0 < dot k y y := by grind
    have := OrderedRing.mul_pos py (show (0 : K) < -(dot k x x * dot k y y - dot k x y * dot k x y) by grind)
    grind

theorem le_of_squares {x y : K} (hy : 0 ≤ y) (h : x * x ≤ y * y) : x ≤ y := by
  apply Classical.byContradiction
  intro no
  have := OrderedRing.mul_pos (show (0 : K) < x - y by grind) (show (0 : K) < x + y by grind)
  grind

theorem eq_of_squares {x y : K} (hx : 0 ≤ x) (hy : 0 ≤ y) (h : x * x = y * y) : x = y := by
  have a := le_of_squares hy (show x * x ≤ y * y by grind)
  have b := le_of_squares hx (show y * y ≤ x * x by grind)
  grind

theorem cancel_right {x r : K} (h : x * r = 0) (nz : r ≠ 0) : x = 0 := by
  have : x * r * r⁻¹ = 0 := by rw [h]; grind
  grind

/-- Terms that are not below nothing and add up to nothing are each nothing, over a list. -/
theorem total_each_zero {E : Type} {l : List E} {f : E → K} (nn : ∀ x ∈ l, 0 ≤ f x) (z : total l f = 0) :
    ∀ x ∈ l, f x = 0 := by
  induction l with
  | nil => intro x h; exact nomatch h
  | cons a l ih =>
    simp only [total] at z
    have h1 := nn a List.mem_cons_self
    have h2 : 0 ≤ total l f := total_nonneg (fun e he => nn e (List.mem_cons_of_mem a he))
    intro x hx
    cases List.mem_cons.1 hx with
    | inl e => subst e; grind
    | inr m => exact ih (fun e he => nn e (List.mem_cons_of_mem a he)) (by grind) x m

theorem sum_times_right (n : Nat) (c : K) (f : Nat → K) : sum n (fun i => f i * c) = sum n f * c := by
  have := sum_times n c f
  rw [show (fun i => f i * c) = (fun i => c * f i) from funext (fun i => by grind), this]
  grind

#print axioms Phys.square_nonneg
#print axioms Phys.mul_nonneg
#print axioms Phys.sum_add
#print axioms Phys.sum_times
#print axioms Phys.sum_same
#print axioms Phys.sum_none
#print axioms Phys.sum_zero
#print axioms Phys.sum_swap
#print axioms Phys.total_add
#print axioms Phys.total_times
#print axioms Phys.total_same
#print axioms Phys.total_none
#print axioms Phys.total_nonneg
#print axioms Phys.total_append
#print axioms Phys.total_perm
#print axioms Phys.sum_total
#print axioms Phys.sum_nonneg
#print axioms Phys.sum_each_zero
#print axioms Phys.dot_self_nonneg
#print axioms Phys.dot_squared
#print axioms Phys.le_of_squares
#print axioms Phys.eq_of_squares
#print axioms Phys.cancel_right
#print axioms Phys.total_each_zero
#print axioms Phys.sum_times_right
end Phys
