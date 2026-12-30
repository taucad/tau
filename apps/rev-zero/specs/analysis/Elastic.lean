import Forms

/-!
# The elastic cube

A solid cube of side 1 with three displacements at each corner, and nine inner modes that let it bend (Wilson's). The Rust code
works the inner modes out beforehand and keeps a 24 by 24 matrix. This file says that the matrix falls apart into five small
tables, and what forces can do on it at most. The material may differ by direction in any way, as wood and printed layers do.

`C` is the material: 6 by 6 numbers, for the strains xx, yy, zz, yz, zx, xy, of which the last three count both ways. A point of the cube has coordinates from -1 to 1. Corner `i` counts x
first, then y, then z, as in the Rust code.
-/
namespace Analysis

/-- One number at each corner. -/
abbrev Elastic.Corners := Fin 8 → Rat
/-- Three numbers at each corner: `u i c` is the displacement of corner `i` in direction `c`. -/
abbrev Elastic.Moves := Fin 8 → Fin 3 → Rat

/-! ## What a field of corner values looks like

Eight patterns of plus and minus over the corners. `mx` is the right half less the left half, and so on. -/

def Elastic.m0 (v : Corners) : Rat := v 0 + v 1 + v 2 + v 3 + v 4 + v 5 + v 6 + v 7
def Elastic.mx (v : Corners) : Rat := v 1 - v 0 + v 3 - v 2 + v 5 - v 4 + v 7 - v 6
def Elastic.my (v : Corners) : Rat := v 2 - v 0 + v 3 - v 1 + v 6 - v 4 + v 7 - v 5
def Elastic.mz (v : Corners) : Rat := v 4 - v 0 + v 5 - v 1 + v 6 - v 2 + v 7 - v 3
def Elastic.mxy (v : Corners) : Rat := v 0 - v 1 - v 2 + v 3 + v 4 - v 5 - v 6 + v 7
def Elastic.myz (v : Corners) : Rat := v 0 + v 1 - v 2 - v 3 - v 4 - v 5 + v 6 + v 7
def Elastic.mzx (v : Corners) : Rat := v 0 - v 1 + v 2 - v 3 - v 4 + v 5 - v 6 + v 7
def Elastic.mxyz (v : Corners) : Rat := v 1 - v 0 + v 2 - v 3 + v 4 - v 5 - v 6 + v 7

/-- The value between the corners, linear in each direction. -/
def Elastic.between (v : Corners) (x y z : Rat) : Rat :=
  (v 0 * (1 - x) * (1 - y) * (1 - z) + v 1 * (1 + x) * (1 - y) * (1 - z) + v 2 * (1 - x) * (1 + y) * (1 - z)
    + v 3 * (1 + x) * (1 + y) * (1 - z) + v 4 * (1 - x) * (1 - y) * (1 + z) + v 5 * (1 + x) * (1 - y) * (1 + z)
    + v 6 * (1 - x) * (1 + y) * (1 + z) + v 7 * (1 + x) * (1 + y) * (1 + z)) / 8

theorem Elastic.between_modes (v : Corners) (x y z : Rat) : between v x y z =
    (m0 v + mx v * x + my v * y + mz v * z + mxy v * (x * y) + myz v * (y * z) + mzx v * (z * x) + mxyz v * (x * y * z)) / 8 := by
  simp only [between, m0, mx, my, mz, mxy, myz, mzx, mxyz]; grind

/-- Slopes for a cube of side 1, where a step of `t` moves the coordinate by `2 t`. -/
def Elastic.dx (v : Corners) (y z : Rat) : Rat := (mx v + mxy v * y + mzx v * z + mxyz v * (y * z)) / 4
def Elastic.dy (v : Corners) (x z : Rat) : Rat := (my v + mxy v * x + myz v * z + mxyz v * (z * x)) / 4
def Elastic.dz (v : Corners) (x y : Rat) : Rat := (mz v + myz v * y + mzx v * x + mxyz v * (x * y)) / 4

theorem Elastic.slope_x (v : Corners) (x y z t : Rat) : between v (x + 2 * t) y z - between v x y z = t * dx v y z := by
  simp only [between_modes, dx]; grind
theorem Elastic.slope_y (v : Corners) (x y z t : Rat) : between v x (y + 2 * t) z - between v x y z = t * dy v x z := by
  simp only [between_modes, dy]; grind
theorem Elastic.slope_z (v : Corners) (x y z t : Rat) : between v x y (z + 2 * t) - between v x y z = t * dz v x y := by
  simp only [between_modes, dz]; grind

/-! ## The average over the cube -/

/-- Simpson's rule in one direction: exact up to third powers, and strain energy has second powers. -/
def Elastic.mean1 (f : Rat → Rat) : Rat := (f (-1) + 4 * f 0 + f 1) / 6
def Elastic.mean (f : Rat → Rat → Rat → Rat) : Rat := mean1 fun x => mean1 fun y => mean1 fun z => f x y z

/-- The average of `x ^ n` from -1 to 1 is `1 / (n + 1)` for even `n` and 0 for odd `n`. -/
theorem Elastic.mean1_exact (a b c d : Rat) : mean1 (fun x => a + b * x + c * x ^ 2 + d * x ^ 3) = a + c / 3 := by
  simp only [mean1]; grind

theorem Elastic.mean1_square (a b : Rat) : mean1 (fun x => (a + b * x) ^ 2) = a ^ 2 + b ^ 2 / 3 := by simp only [mean1]; grind

theorem Elastic.mean1_add (f g : Rat → Rat) (q : Rat) : mean1 (fun x => f x + g x / q) = mean1 f + mean1 g / q := by
  simp only [mean1, Rat.div_def]; grind

theorem Elastic.mean_square7 (a b c d e f g : Rat) :
    mean (fun x y z => (a + b * x + c * y + d * z + e * (y * z) + f * (z * x) + g * (x * y)) ^ 2)
      = a ^ 2 + (b ^ 2 + c ^ 2 + d ^ 2) / 3 + (e ^ 2 + f ^ 2 + g ^ 2) / 9 := by
  have hz : ∀ x y, mean1 (fun z => (a + b * x + c * y + d * z + e * (y * z) + f * (z * x) + g * (x * y)) ^ 2)
      = (a + b * x + c * y + g * (x * y)) ^ 2 + (d + e * y + f * x) ^ 2 / 3 := by
    intro x y; rw [← mean1_square]; congr 1; funext z; grind
  have hy : ∀ x, mean1 (fun y => (a + b * x + c * y + g * (x * y)) ^ 2 + (d + e * y + f * x) ^ 2 / 3)
      = (a + b * x) ^ 2 + (c + g * x) ^ 2 / 3 + ((d + f * x) ^ 2 + e ^ 2 / 3) / 3 := by
    intro x; rw [mean1_add, ← mean1_square, ← mean1_square]; congr 2 <;> (try congr 1) <;> funext y <;> grind
  have hx : mean1 (fun x => (a + b * x) ^ 2 + (c + g * x) ^ 2 / 3 + ((d + f * x) ^ 2 + e ^ 2 / 3) / 3)
      = a ^ 2 + (b ^ 2 + c ^ 2 + d ^ 2) / 3 + (e ^ 2 + f ^ 2 + g ^ 2) / 9 := by
    simp only [mean1]; grind
  rw [← hx]; unfold mean; congr 1; funext x; rw [← hy]; congr 1; funext y; exact hz x y

/-- Seven of the patterns inside the cube, which is all that a strain has. -/
def Elastic.seven (p : Nat → Rat) (x y z : Rat) : Rat :=
  p 0 + p 1 * x + p 2 * y + p 3 * z + p 4 * (y * z) + p 5 * (z * x) + p 6 * (x * y)

theorem Elastic.mean_square (p : Nat → Rat) : mean (fun x y z => seven p x y z ^ 2)
    = p 0 ^ 2 + (p 1 ^ 2 + p 2 ^ 2 + p 3 ^ 2) / 3 + (p 4 ^ 2 + p 5 ^ 2 + p 6 ^ 2) / 9 := by
  simp only [seven]; exact mean_square7 _ _ _ _ _ _ _

theorem Elastic.mean1_sum {A : Type} (l : List A) (f : A → Rat → Rat) : mean1 (fun x => sum l fun a => f a x) = sum l fun a => mean1 (f a) := by
  simp only [mean1]
  rw [← sum_mul, ← sum_add, ← sum_add, Rat.div_def, Rat.mul_comm, ← sum_mul]
  exact sum_eq _ _ _ fun a _ => by grind

theorem Elastic.mean_sum {A : Type} (l : List A) (f : A → Rat → Rat → Rat → Rat) :
    mean (fun x y z => sum l fun a => f a x y z) = sum l fun a => mean (f a) := by
  simp only [mean, mean1_sum]

theorem Elastic.mean_times (c : Rat) (f : Rat → Rat → Rat → Rat) : mean (fun x y z => c * f x y z) = c * mean f := by
  have one (f : Rat → Rat) : mean1 (fun x => c * f x) = c * mean1 f := by simp only [mean1]; grind
  simp only [mean, one]

/-- Different patterns do not see each other: only like meets like. -/
theorem Elastic.mean_product (p q : Nat → Rat) : mean (fun x y z => seven p x y z * seven q x y z)
    = p 0 * q 0 + (p 1 * q 1 + p 2 * q 2 + p 3 * q 3) / 3 + (p 4 * q 4 + p 5 * q 5 + p 6 * q 6) / 9 := by
  have h := mean_square fun i => p i + q i
  have hp := mean_square p
  have hq := mean_square q
  have e : mean (fun x y z => seven (fun i => p i + q i) x y z ^ 2)
      = mean (fun x y z => seven p x y z ^ 2) + 2 * mean (fun x y z => seven p x y z * seven q x y z) + mean (fun x y z => seven q x y z ^ 2) := by
    rw [← mean_times]
    have add (f g : Rat → Rat → Rat → Rat) : mean f + mean g = mean fun x y z => f x y z + g x y z := by
      have one (f g : Rat → Rat) : mean1 f + mean1 g = mean1 fun x => f x + g x := by simp only [mean1]; grind
      simp only [mean, one]
    rw [add, add]; congr 1; funext x y z; simp only [seven]; grind
  rw [e, hp, hq] at h; grind

/-- What a field of seven patterns stores in a table, pattern by pattern. -/
theorem Elastic.mean_quad (n : Nat) (A : Table) (p : Nat → Nat → Rat) :
    mean (fun x y z => quad n A (fun i => seven (fun k => p k i) x y z) fun i => seven (fun k => p k i) x y z)
      = quad n A (p 0) (p 0) + (quad n A (p 1) (p 1) + quad n A (p 2) (p 2) + quad n A (p 3) (p 3)) / 3
        + (quad n A (p 4) (p 4) + quad n A (p 5) (p 5) + quad n A (p 6) (p 6)) / 9 := by
  simp only [quad, mean_sum, mean_times, mean_product, Rat.div_def]
  rw [← sum_add, ← sum_add, ← sum_add, ← sum_add, Rat.mul_comm _ (3 : Rat)⁻¹, Rat.mul_comm _ (9 : Rat)⁻¹, ← sum_mul, ← sum_mul, ← sum_add, ← sum_add]
  exact sum_eq _ _ _ fun i _ => by
    rw [← sum_add, ← sum_add, ← sum_add, ← sum_add, ← sum_mul, ← sum_mul, ← sum_add, ← sum_add]
    exact sum_eq _ _ _ fun j _ => by grind

/-! ## Energy -/

/-- The three parts of a displacement. -/
def Elastic.on (u : Moves) (c : Fin 3) : Corners := fun i => u i c

/-- Inner modes: `b a c` moves the inside in direction `c` by `b a c * (1 - p ^ 2)`, `p` being the coordinate along `a`.
They are zero at the corners. Their slope along `a` is `-4 p`. -/
abbrev Elastic.Inner := Fin 3 → Fin 3 → Rat

theorem Elastic.inner_slope (p t : Rat) : (1 - (p + 2 * t) ^ 2) - (1 - p ^ 2) = t * (-4 * p) - 4 * t ^ 2 := by grind

/-- The strain at a point. -/
def Elastic.strain (u : Moves) (b : Inner) (x y z : Rat) : Nat → Rat
  | 0 => dx (on u 0) y z - 4 * x * b 0 0
  | 1 => dy (on u 1) x z - 4 * y * b 1 1
  | 2 => dz (on u 2) x y - 4 * z * b 2 2
  | 3 => (dy (on u 2) x z - 4 * y * b 1 2) + (dz (on u 1) x y - 4 * z * b 2 1)
  | 4 => (dz (on u 0) x y - 4 * z * b 2 0) + (dx (on u 2) y z - 4 * x * b 0 2)
  | 5 => (dx (on u 1) y z - 4 * x * b 0 1) + (dy (on u 0) x z - 4 * y * b 1 0)
  | _ => 0

/-- Twice the energy of the cube with its inner modes free: Hooke's law at every point, for any material. -/
def Elastic.full (C : Table) (u : Moves) (b : Inner) : Rat := mean fun x y z => quad 6 C (strain u b x y z) (strain u b x y z)

/-! The strain has seven patterns. The inner modes touch only those that grow along one axis, three strains for each. -/

/-- In which order the strains of one pattern come: the three that the corners give first, then the three that settle. -/
def Elastic.order : Nat → Nat → Nat
  | 1, 0 => 1 | 1, 1 => 2 | 1, 2 => 3 | 1, 3 => 0 | 1, 4 => 4 | 1, 5 => 5
  | 2, 0 => 0 | 2, 1 => 2 | 2, 2 => 4 | 2, 3 => 1 | 2, 4 => 3 | 2, 5 => 5
  | 3, 0 => 0 | 3, 1 => 1 | 3, 2 => 5 | 3, 3 => 2 | 3, 4 => 3 | 3, 5 => 4
  | _, i => i

/-- Which strain each of the three hourglass numbers is in, for each of the last three patterns. -/
def Elastic.twist : Nat → Nat → Nat
  | 0, 0 => 0 | 0, 1 => 5 | 0, _ => 4
  | 1, 0 => 5 | 1, 1 => 1 | 1, _ => 3
  | _, 0 => 4 | _, 1 => 3 | _, _ => 2

/-- With the last three of six values settled. -/
def Elastic.settled (A : Table) : Table := ((A.less 5).less 4).less 3

/-- They do settle: each has a number above zero in front of its square. -/
def Elastic.Settles (A : Table) : Prop := 0 < A 5 5 ∧ 0 < A.less 5 4 4 ∧ 0 < (A.less 5).less 4 3 3

/-- The five tables of a cube of side 1. The first is the material itself. -/
def Elastic.tables (C : Table) : Nat → Table
  | 0 => C.times (1 / 16)
  | 4 => fun i j => (C.pick (twist 0) i j + C.pick (twist 1) i j + C.pick (twist 2) i j) * (1 / 144)
  | k => (settled (C.pick (order k))).times (1 / 48)

/-- What each table works on, from the movements of the corners. -/
def Elastic.modes (u : Moves) : Nat → Nat → Rat
  | 0, 0 => mx (on u 0) | 0, 1 => my (on u 1) | 0, 2 => mz (on u 2)
  | 0, 3 => my (on u 2) + mz (on u 1) | 0, 4 => mz (on u 0) + mx (on u 2) | 0, 5 => mx (on u 1) + my (on u 0)
  | 1, 0 => mxy (on u 1) | 1, 1 => mzx (on u 2) | 1, 2 => mxy (on u 2) + mzx (on u 1)
  | 2, 0 => mxy (on u 0) | 2, 1 => myz (on u 2) | 2, 2 => myz (on u 0) + mxy (on u 2)
  | 3, 0 => mzx (on u 0) | 3, 1 => myz (on u 1) | 3, 2 => mzx (on u 1) + myz (on u 0)
  | 4, 0 => mxyz (on u 0) | 4, 1 => mxyz (on u 1) | 4, 2 => mxyz (on u 2)
  | _, _ => 0

def Elastic.size : Nat → Nat | 0 => 6 | _ => 3

/-- `u · K v`, where `K` is the 24 by 24 matrix. -/
def Elastic.form (K : Nat → Table) (u v : Moves) : Rat := sum (List.range 5) fun k => quad (size k) (K k) (modes u k) (modes v k)

theorem Elastic.tables_mirror {C : Table} (h : Mirror C) (k : Nat) : Mirror (tables C k) := by
  have p (f) := Table.pick_mirror h f
  unfold tables
  split
  · exact Table.times_mirror h _
  · intro i j; dsimp only; rw [p _ i j, p (twist 1) i j, p (twist 2) i j]
  · exact Table.times_mirror (Table.less_mirror (Table.less_mirror (Table.less_mirror (p _) _) _) _) _

theorem Elastic.settled_least {A : Table} (h : Mirror A) (s : Settles A) (v : Nat → Rat) : quad 3 (settled A) v v ≤ quad 6 A v v := by
  have h1 := Table.less_mirror h 5
  have h2 := Table.less_mirror h1 4
  exact Rat.le_trans (less_least (n := 3) h2 s.2.2 v) (Rat.le_trans (less_least (n := 4) h1 s.2.1 v) (less_least (n := 5) h s.1 v))

theorem Elastic.settled_reached {A : Table} (h : Mirror A) (s : Settles A) (p : Nat → Rat) :
    ∃ q : Nat → Rat, (∀ i, i < 3 → q i = p i) ∧ quad 6 A q q = quad 3 (settled A) p p := by
  have h1 := Table.less_mirror h 5
  have h2 := Table.less_mirror h1 4
  obtain ⟨t3, e3⟩ := less_reached (n := 3) h2 s.2.2 p
  obtain ⟨t4, e4⟩ := less_reached (n := 4) h1 s.2.1 fun i => if i = 3 then t3 else p i
  obtain ⟨t5, e5⟩ := less_reached (n := 5) h s.1 fun i => if i = 4 then t4 else if i = 3 then t3 else p i
  refine ⟨fun i => if i = 5 then t5 else if i = 4 then t4 else if i = 3 then t3 else p i, fun i hi => ?_, by rw [e5, e4, e3]; rfl⟩
  simp only [show ¬ i = 5 by omega, show ¬ i = 4 by omega, show ¬ i = 3 by omega, ite_false]

/-- The strain pattern by pattern: 1, x, y, z, yz, zx, xy. -/
def Elastic.patterns (u : Moves) (b : Inner) : Nat → Nat → Rat
  | 0, i => modes u 0 i / 4
  | 1, 0 => -4 * b 0 0 | 1, 1 => modes u 1 0 / 4 | 1, 2 => modes u 1 1 / 4 | 1, 3 => modes u 1 2 / 4
  | 1, 4 => mzx (on u 0) / 4 - 4 * b 0 2 | 1, 5 => mxy (on u 0) / 4 - 4 * b 0 1
  | 2, 0 => modes u 2 0 / 4 | 2, 1 => -4 * b 1 1 | 2, 2 => modes u 2 1 / 4 | 2, 4 => modes u 2 2 / 4
  | 2, 3 => myz (on u 1) / 4 - 4 * b 1 2 | 2, 5 => mxy (on u 1) / 4 - 4 * b 1 0
  | 3, 0 => modes u 3 0 / 4 | 3, 1 => modes u 3 1 / 4 | 3, 2 => -4 * b 2 2 | 3, 5 => modes u 3 2 / 4
  | 3, 3 => myz (on u 2) / 4 - 4 * b 2 1 | 3, 4 => mzx (on u 2) / 4 - 4 * b 2 0
  | 4, 0 => modes u 4 0 / 4 | 4, 5 => modes u 4 1 / 4 | 4, 4 => modes u 4 2 / 4
  | 5, 5 => modes u 4 0 / 4 | 5, 1 => modes u 4 1 / 4 | 5, 3 => modes u 4 2 / 4
  | 6, 4 => modes u 4 0 / 4 | 6, 3 => modes u 4 1 / 4 | 6, 2 => modes u 4 2 / 4
  | _, _ => 0

theorem Elastic.strain_is (u : Moves) (b : Inner) (x y z : Rat) (i : Nat) (hi : i < 6) :
    strain u b x y z i = seven (fun k => patterns u b k i) x y z := by
  match i, hi with
  | 0, _ | 1, _ | 2, _ | 3, _ | 4, _ | 5, _ => simp only [strain, seven, patterns, modes, dx, dy, dz]; grind

theorem Elastic.full_patterns (C : Table) (u : Moves) (b : Inner) : let q := fun k => quad 6 C (patterns u b k) (patterns u b k)
    full C u b = q 0 + (q 1 + q 2 + q 3) / 3 + (q 4 + q 5 + q 6) / 9 := by
  intro q
  rw [← mean_quad 6 C (patterns u b)]
  simp only [full]; congr 1; funext x y z
  exact quad_same (fun _ _ _ _ => rfl) (strain_is u b x y z)

theorem Elastic.quad_order (C : Table) (k : Nat) (hk : k = 1 ∨ k = 2 ∨ k = 3) (v : Nat → Rat) :
    quad 6 C v v = quad 6 (C.pick (order k)) (fun i => v (order k i)) fun i => v (order k i) := by
  have l : List.range 6 = [0, 1, 2, 3, 4, 5] := by decide
  rcases hk with h | h | h <;> subst h <;>
    simp only [quad, l, sum, List.foldr, Table.pick, order] <;> ac_rfl

theorem Elastic.hourglass (C : Table) (u : Moves) (b : Inner) :
    (quad 6 C (patterns u b 4) (patterns u b 4) + quad 6 C (patterns u b 5) (patterns u b 5) + quad 6 C (patterns u b 6) (patterns u b 6)) / 9
      = quad 3 (tables C 4) (modes u 4) (modes u 4) := by
  have l : List.range 6 = [0, 1, 2, 3, 4, 5] := by decide
  have r : List.range 3 = [0, 1, 2] := by decide
  simp only [quad, l, r, sum, List.foldr, Table.pick, twist, tables, patterns]; grind

/-- Whatever the inner modes do, the energy is never less than what the five tables say. -/
theorem Elastic.least {C : Table} (h : Mirror C) (s : ∀ k, k = 1 ∨ k = 2 ∨ k = 3 → Settles (C.pick (order k))) (u : Moves) (b : Inner) :
    form (tables C) u u ≤ full C u b := by
  have one (k : Nat) (hk : k = 1 ∨ k = 2 ∨ k = 3) :
      quad 3 (tables C k) (modes u k) (modes u k) ≤ quad 6 C (patterns u b k) (patterns u b k) / 3 := by
    have a := settled_least (Table.pick_mirror h _) (s k hk) fun i => patterns u b k (order k i)
    rw [← quad_order C k hk] at a
    have e : quad 3 (settled (C.pick (order k))) (fun i => patterns u b k (order k i)) (fun i => patterns u b k (order k i))
        = quad 3 (settled (C.pick (order k))) (fun i => 1 / 4 * modes u k i) fun i => 1 / 4 * modes u k i :=
      quad_same (fun _ _ _ _ => rfl) fun i hi => by
        rcases hk with h | h | h <;> subst h <;> match i, hi with | 0, _ | 1, _ | 2, _ => simp only [patterns, order]; grind
    rw [e, quad_scale] at a
    rw [show tables C k = (settled (C.pick (order k))).times (1 / 48) by rcases hk with h | h | h <;> subst h <;> rfl, quad_times]
    grind
  have h1 := one 1 (by simp); have h2 := one 2 (by simp); have h3 := one 3 (by simp)
  have h0 : quad 6 C (patterns u b 0) (patterns u b 0) = quad 6 (tables C 0) (modes u 0) (modes u 0) := by
    rw [quad_same (B := C) (y := fun i => 1 / 4 * modes u 0 i) (fun _ _ _ _ => rfl) fun i _ => by simp only [patterns]; grind, quad_scale]
    simp only [tables, quad_times]; grind
  have h4 := hourglass C u b
  have f := full_patterns C u b
  have l : List.range 5 = [0, 1, 2, 3, 4] := by decide
  simp only [form, l, sum, List.foldr, size] at *
  grind

/-- And there are inner modes that reach it. So the five tables are the matrix, and no guess at it. -/
theorem Elastic.reached {C : Table} (h : Mirror C) (s : ∀ k, k = 1 ∨ k = 2 ∨ k = 3 → Settles (C.pick (order k))) (u : Moves) :
    ∃ b, full C u b = form (tables C) u u := by
  have find (k : Nat) (hk : k = 1 ∨ k = 2 ∨ k = 3) := settled_reached (Table.pick_mirror h _) (s k hk) fun i => 1 / 4 * modes u k i
  obtain ⟨q1, a1, e1⟩ := find 1 (by simp)
  obtain ⟨q2, a2, e2⟩ := find 2 (by simp)
  obtain ⟨q3, a3, e3⟩ := find 3 (by simp)
  let b : Inner := fun a c => match a, c with
    | 0, 0 => -q1 3 / 4 | 0, 2 => (mzx (on u 0) / 4 - q1 4) / 4 | 0, 1 => (mxy (on u 0) / 4 - q1 5) / 4
    | 1, 1 => -q2 3 / 4 | 1, 2 => (myz (on u 1) / 4 - q2 4) / 4 | 1, 0 => (mxy (on u 1) / 4 - q2 5) / 4
    | 2, 2 => -q3 3 / 4 | 2, 1 => (myz (on u 2) / 4 - q3 4) / 4 | 2, 0 => (mzx (on u 2) / 4 - q3 5) / 4
  refine ⟨b, ?_⟩
  have one (k : Nat) (hk : k = 1 ∨ k = 2 ∨ k = 3) (q : Nat → Rat) (a : ∀ i, i < 6 → patterns u b k (order k i) = q i)
      (e : quad 6 (C.pick (order k)) q q = quad 3 (settled (C.pick (order k))) (fun i => 1 / 4 * modes u k i) fun i => 1 / 4 * modes u k i) :
      quad 6 C (patterns u b k) (patterns u b k) / 3 = quad 3 (tables C k) (modes u k) (modes u k) := by
    rw [quad_order C k hk, quad_same (fun _ _ _ _ => rfl) a, e, quad_scale,
      show tables C k = (settled (C.pick (order k))).times (1 / 48) by rcases hk with h | h | h <;> subst h <;> rfl, quad_times]
    grind
  have h1 := one 1 (by simp) q1 (fun i hi => by
    match i, hi with
    | 0, _ | 1, _ | 2, _ => rw [a1 _ (by omega)]; simp only [patterns, order]; grind
    | 3, _ | 4, _ | 5, _ => simp only [patterns, order, b]; grind) e1
  have h2 := one 2 (by simp) q2 (fun i hi => by
    match i, hi with
    | 0, _ | 1, _ | 2, _ => rw [a2 _ (by omega)]; simp only [patterns, order]; grind
    | 3, _ | 4, _ | 5, _ => simp only [patterns, order, b]; grind) e2
  have h3 := one 3 (by simp) q3 (fun i hi => by
    match i, hi with
    | 0, _ | 1, _ | 2, _ => rw [a3 _ (by omega)]; simp only [patterns, order]; grind
    | 3, _ | 4, _ | 5, _ => simp only [patterns, order, b]; grind) e3
  have h0 : quad 6 C (patterns u b 0) (patterns u b 0) = quad 6 (tables C 0) (modes u 0) (modes u 0) := by
    rw [quad_same (B := C) (y := fun i => 1 / 4 * modes u 0 i) (fun _ _ _ _ => rfl) fun i _ => by simp only [patterns]; grind, quad_scale]
    simp only [tables, quad_times]; grind
  have h4 := hourglass C u b
  have f := full_patterns C u b
  have l : List.range 5 = [0, 1, 2, 3, 4] := by decide
  simp only [form, l, sum, List.foldr, size] at *
  grind

/-! ## Forces -/

/-- The work of forces at the corners. -/
def Elastic.work (f u : Moves) : Rat :=
  f 0 0 * u 0 0 + f 1 0 * u 1 0 + f 2 0 * u 2 0 + f 3 0 * u 3 0 + f 4 0 * u 4 0 + f 5 0 * u 5 0 + f 6 0 * u 6 0 + f 7 0 * u 7 0
  + (f 0 1 * u 0 1 + f 1 1 * u 1 1 + f 2 1 * u 2 1 + f 3 1 * u 3 1 + f 4 1 * u 4 1 + f 5 1 * u 5 1 + f 6 1 * u 6 1 + f 7 1 * u 7 1)
  + (f 0 2 * u 0 2 + f 1 2 * u 1 2 + f 2 2 * u 2 2 + f 3 2 * u 3 2 + f 4 2 * u 4 2 + f 5 2 * u 5 2 + f 6 2 * u 6 2 + f 7 2 * u 7 2)

/-- Forces that neither push the cube away nor turn it. -/
structure Elastic.Balanced (f : Moves) : Prop where
  push_x : m0 (on f 0) = 0
  push_y : m0 (on f 1) = 0
  push_z : m0 (on f 2) = 0
  turn_x : my (on f 2) = mz (on f 1)
  turn_y : mz (on f 0) = mx (on f 2)
  turn_z : mx (on f 1) = my (on f 0)

theorem Elastic.work_modes (f u : Moves) (h : Balanced f) : 8 * work f u =
    mx (on f 0) * mx (on u 0) + my (on f 1) * my (on u 1) + mz (on f 2) * mz (on u 2)
    + my (on f 2) * (my (on u 2) + mz (on u 1)) + mz (on f 0) * (mz (on u 0) + mx (on u 2)) + mx (on f 1) * (mx (on u 1) + my (on u 0))
    + mxy (on f 0) * mxy (on u 0) + myz (on f 0) * myz (on u 0) + mzx (on f 0) * mzx (on u 0) + mxyz (on f 0) * mxyz (on u 0)
    + mxy (on f 1) * mxy (on u 1) + myz (on f 1) * myz (on u 1) + mzx (on f 1) * mzx (on u 1) + mxyz (on f 1) * mxyz (on u 1)
    + mxy (on f 2) * mxy (on u 2) + myz (on f 2) * myz (on u 2) + mzx (on f 2) * mzx (on u 2) + mxyz (on f 2) * mxyz (on u 2) := by
  obtain ⟨h1, h2, h3, h4, h5, h6⟩ := h
  have e (f v : Corners) : 8 * (f 0 * v 0 + f 1 * v 1 + f 2 * v 2 + f 3 * v 3 + f 4 * v 4 + f 5 * v 5 + f 6 * v 6 + f 7 * v 7) =
      m0 f * m0 v + mx f * mx v + my f * my v + mz f * mz v + mxy f * mxy v + myz f * myz v + mzx f * mzx v + mxyz f * mxyz v := by
    simp only [m0, mx, my, mz, mxy, myz, mzx, mxyz]; grind
  have := e (on f 0) (on u 0)
  have := e (on f 1) (on u 1)
  have := e (on f 2) (on u 2)
  simp only [on, work] at *
  grind

/-- What balanced forces put on each table. -/
def Elastic.loads (f : Moves) : Nat → Nat → Rat
  | 0, 0 => 2 * mx (on f 0) | 0, 1 => 2 * my (on f 1) | 0, 2 => 2 * mz (on f 2)
  | 0, 3 => 2 * my (on f 2) | 0, 4 => 2 * mz (on f 0) | 0, 5 => 2 * mx (on f 1)
  | 1, 0 => 2 * mxy (on f 1) | 1, 1 => 2 * mzx (on f 2) | 1, 2 => mxy (on f 2) + mzx (on f 1) - myz (on f 0)
  | 2, 0 => 2 * mxy (on f 0) | 2, 1 => 2 * myz (on f 2) | 2, 2 => myz (on f 0) + mxy (on f 2) - mzx (on f 1)
  | 3, 0 => 2 * mzx (on f 0) | 3, 1 => 2 * myz (on f 1) | 3, 2 => mzx (on f 1) + myz (on f 0) - mxy (on f 2)
  | 4, 0 => 2 * mxyz (on f 0) | 4, 1 => 2 * mxyz (on f 1) | 4, 2 => 2 * mxyz (on f 2)
  | _, _ => 0

/-- The work of balanced forces falls apart in the same way. -/
theorem Elastic.work_is (f u : Moves) (h : Balanced f) :
    16 * work f u = sum (List.range 5) fun k => sum (List.range (size k)) fun i => modes u k i * loads f k i := by
  have w := work_modes f u h
  have l : List.range 5 = [0, 1, 2, 3, 4] := by decide
  have six : List.range 6 = [0, 1, 2, 3, 4, 5] := by decide
  have three : List.range 3 = [0, 1, 2] := by decide
  simp only [l, six, three, sum, List.foldr, size, modes, loads]
  grind

end Analysis

#print axioms Analysis.Elastic.between_modes
#print axioms Analysis.Elastic.slope_x
#print axioms Analysis.Elastic.slope_y
#print axioms Analysis.Elastic.slope_z
#print axioms Analysis.Elastic.mean1_exact
#print axioms Analysis.Elastic.mean1_square
#print axioms Analysis.Elastic.mean1_add
#print axioms Analysis.Elastic.mean_square7
#print axioms Analysis.Elastic.mean_square
#print axioms Analysis.Elastic.mean1_sum
#print axioms Analysis.Elastic.mean_sum
#print axioms Analysis.Elastic.mean_times
#print axioms Analysis.Elastic.mean_product
#print axioms Analysis.Elastic.mean_quad
#print axioms Analysis.Elastic.inner_slope
#print axioms Analysis.Elastic.tables_mirror
#print axioms Analysis.Elastic.settled_least
#print axioms Analysis.Elastic.settled_reached
#print axioms Analysis.Elastic.strain_is
#print axioms Analysis.Elastic.full_patterns
#print axioms Analysis.Elastic.quad_order
#print axioms Analysis.Elastic.hourglass
#print axioms Analysis.Elastic.least
#print axioms Analysis.Elastic.reached
#print axioms Analysis.Elastic.work_modes
#print axioms Analysis.Elastic.work_is
