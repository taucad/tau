/-!
# The elastic cube

A solid cube of side 1 with three displacements at each corner, and nine inner modes that let it bend (Wilson's). The Rust code
works the inner modes out beforehand and keeps a 24 by 24 matrix. This file says what that matrix is in closed form, that it
never gives energy from nothing, and what forces can do on it at most.

`l` and `m` are Lamé's two numbers, both for stiffness. A point of the cube has coordinates from -1 to 1. Corner `i` counts x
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

theorem Elastic.mean_square (a b c d e f g : Rat) :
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

/-! ## Energy -/

/-- The three parts of a displacement. -/
def Elastic.on (u : Moves) (c : Fin 3) : Corners := fun i => u i c

/-- Inner modes: `b a c` moves the inside in direction `c` by `b a c * (1 - p ^ 2)`, `p` being the coordinate along `a`.
They are zero at the corners. Their slope along `a` is `-4 p`. -/
abbrev Elastic.Inner := Fin 3 → Fin 3 → Rat

theorem Elastic.inner_slope (p t : Rat) : (1 - (p + 2 * t) ^ 2) - (1 - p ^ 2) = t * (-4 * p) - 4 * t ^ 2 := by grind

/-- Twice the strain energy at a point: Hooke's law for a material that is alike in all directions. -/
def Elastic.density (l m : Rat) (u : Moves) (b : Inner) (x y z : Rat) : Rat :=
  let xx := dx (on u 0) y z - 4 * x * b 0 0
  let yy := dy (on u 1) x z - 4 * y * b 1 1
  let zz := dz (on u 2) x y - 4 * z * b 2 2
  let yz := (dy (on u 2) x z - 4 * y * b 1 2) + (dz (on u 1) x y - 4 * z * b 2 1)
  let zx := (dz (on u 0) x y - 4 * z * b 2 0) + (dx (on u 2) y z - 4 * x * b 0 2)
  let xy := (dx (on u 1) y z - 4 * x * b 0 1) + (dy (on u 0) x z - 4 * y * b 1 0)
  l * (xx + yy + zz) ^ 2 + 2 * m * (xx ^ 2 + yy ^ 2 + zz ^ 2) + m * (yz ^ 2 + zx ^ 2 + xy ^ 2)

/-- Twice the energy of the cube with its inner modes free. -/
def Elastic.full (l m : Rat) (u : Moves) (b : Inner) : Rat := mean (density l m u b)

/-- How a material answers: to a change of size, of shape, of a plate's size, and of the last, hourglass pattern. -/
structure Elastic.Stiff where
  size : Rat
  shape : Rat
  plate : Rat
  hour : Rat

def Elastic.stiff (l m : Rat) : Stiff := ⟨l + 2 / 3 * m, m, m * (3 * l + 2 * m) / (l + 2 * m), l + 4 * m⟩

/-- Twice the energy of the cube once the inner modes have settled. This is `u · K u`. -/
def Elastic.energy (k : Stiff) (u : Moves) : Rat :=
  let a := on u 0; let b := on u 1; let c := on u 2
  (k.size * (mx a + my b + mz c) ^ 2
    + 2 / 3 * k.shape * ((mx a - my b) ^ 2 + (my b - mz c) ^ 2 + (mz c - mx a) ^ 2)
    + k.shape * ((my c + mz b) ^ 2 + (mz a + mx c) ^ 2 + (mx b + my a) ^ 2)) / 16
  + (k.plate * ((mxy b + mzx c) ^ 2 + (myz c + mxy a) ^ 2 + (mzx a + myz b) ^ 2)
    + k.shape * ((mxy b - mzx c) ^ 2 + (myz c - mxy a) ^ 2 + (mzx a - myz b) ^ 2)
    + k.shape * ((mzx b + mxy c) ^ 2 + (mxy c + myz a) ^ 2 + (myz a + mzx b) ^ 2)) / 48
  + k.hour * (mxyz a ^ 2 + mxyz b ^ 2 + mxyz c ^ 2) / 144

/-- Where the inner modes settle. Across: the thickness a plate loses when it is bent. -/
def Elastic.settled (l m : Rat) (u : Moves) : Inner := fun a c =>
  let r := l / (l + 2 * m) / 16
  match a, c with
  | 0, 0 => r * (mxy (on u 1) + mzx (on u 2)) | 1, 1 => r * (myz (on u 2) + mxy (on u 0)) | 2, 2 => r * (mzx (on u 0) + myz (on u 1))
  | 0, 1 => mxy (on u 0) / 16 | 0, 2 => mzx (on u 0) / 16 | 1, 0 => mxy (on u 1) / 16
  | 1, 2 => myz (on u 1) / 16 | 2, 0 => mzx (on u 2) / 16 | 2, 1 => myz (on u 2) / 16

/-- Seven of the patterns inside the cube, which is all that a strain has. -/
def Elastic.seven (a b c d e f g x y z : Rat) : Rat := a + b * x + c * y + d * z + e * (y * z) + f * (z * x) + g * (x * y)

def Elastic.square (a b c d e f g : Rat) : Rat := a ^ 2 + (b ^ 2 + c ^ 2 + d ^ 2) / 3 + (e ^ 2 + f ^ 2 + g ^ 2) / 9

theorem Elastic.mean1_six (l m : Rat) (t p q r u v w : Rat → Rat) :
    mean1 (fun x => l * t x + 2 * m * (p x + q x + r x) + m * (u x + v x + w x))
      = l * mean1 t + 2 * m * (mean1 p + mean1 q + mean1 r) + m * (mean1 u + mean1 v + mean1 w) := by
  simp only [mean1, Rat.div_def]; grind

theorem Elastic.mean_six (l m : Rat) (t p q r u v w : Rat → Rat → Rat → Rat) :
    mean (fun x y z => l * t x y z + 2 * m * (p x y z + q x y z + r x y z) + m * (u x y z + v x y z + w x y z))
      = l * mean t + 2 * m * (mean p + mean q + mean r) + m * (mean u + mean v + mean w) := by
  unfold mean
  rw [← mean1_six]; congr 1; funext x
  rw [← mean1_six]; congr 1; funext y
  rw [← mean1_six]

theorem Elastic.full_squares (l m : Rat) (u : Moves) (b : Inner) :
    let a := on u 0; let e := on u 1; let c := on u 2
    full l m u b =
      l * square ((mx a + my e + mz c) / 4) ((mxy e + mzx c) / 4 - 4 * b 0 0) ((mxy a + myz c) / 4 - 4 * b 1 1)
            ((mzx a + myz e) / 4 - 4 * b 2 2) (mxyz a / 4) (mxyz e / 4) (mxyz c / 4)
      + 2 * m * (square (mx a / 4) (-4 * b 0 0) (mxy a / 4) (mzx a / 4) (mxyz a / 4) 0 0
        + square (my e / 4) (mxy e / 4) (-4 * b 1 1) (myz e / 4) 0 (mxyz e / 4) 0
        + square (mz c / 4) (mzx c / 4) (myz c / 4) (-4 * b 2 2) 0 0 (mxyz c / 4))
      + m * (square ((my c + mz e) / 4) ((mxy c + mzx e) / 4) (myz e / 4 - 4 * b 1 2) (myz c / 4 - 4 * b 2 1) 0 (mxyz c / 4) (mxyz e / 4)
        + square ((mz a + mx c) / 4) (mzx a / 4 - 4 * b 0 2) ((myz a + mxy c) / 4) (mzx c / 4 - 4 * b 2 0) (mxyz c / 4) 0 (mxyz a / 4)
        + square ((mx e + my a) / 4) (mxy a / 4 - 4 * b 0 1) (mxy e / 4 - 4 * b 1 0) ((mzx e + myz a) / 4) (mxyz e / 4) (mxyz a / 4) 0) := by
  intro a e c
  simp only [square, ← mean_square]
  rw [← mean_six]
  simp only [full]; congr 1; funext x y z
  simp only [density, dx, dy, dz, a, e, c]
  grind

theorem Elastic.sum_nonneg3 (x y z : Rat) : 0 ≤ x ^ 2 + y ^ 2 + z ^ 2 := by
  have := Lean.Grind.OrderedRing.sq_nonneg (a := x)
  have := Lean.Grind.OrderedRing.sq_nonneg (a := y)
  have := Lean.Grind.OrderedRing.sq_nonneg (a := z)
  grind

theorem Elastic.full_is (l m : Rat) (u : Moves) (b : Inner) (h : l + 2 * m ≠ 0) :
    full l m u b = energy (stiff l m) u + 16 / 3 * ((l + 2 * m) * ((b 0 0 - settled l m u 0 0) ^ 2
      + (b 1 1 - settled l m u 1 1) ^ 2 + (b 2 2 - settled l m u 2 2) ^ 2)
      + m * ((b 0 1 - settled l m u 0 1) ^ 2 + (b 0 2 - settled l m u 0 2) ^ 2 + (b 1 0 - settled l m u 1 0) ^ 2
      + (b 1 2 - settled l m u 1 2) ^ 2 + (b 2 0 - settled l m u 2 0) ^ 2 + (b 2 1 - settled l m u 2 1) ^ 2)) := by
  have h' : (l + 2 * m) * (l + 2 * m)⁻¹ = 1 := Rat.mul_inv_cancel _ h
  -- One direction of bending: the thickness `s` settles at a share `r` of the two bends `p` and `q`.
  have bend (p q s : Rat) : l * ((p + q) / 4 - 4 * s) ^ 2 + 2 * m * ((-4 * s) ^ 2 + (p / 4) ^ 2 + (q / 4) ^ 2) =
      ((stiff l m).plate * (p + q) ^ 2 + m * (p - q) ^ 2) / 16 + 16 * (l + 2 * m) * (s - l / (l + 2 * m) / 16 * (p + q)) ^ 2 := by
    simp only [stiff, Rat.div_def]; generalize (l + 2 * m)⁻¹ = w at *; grind
  have b1 := bend (mxy (on u 1)) (mzx (on u 2)) (b 0 0)
  have b2 := bend (mxy (on u 0)) (myz (on u 2)) (b 1 1)
  have b3 := bend (mzx (on u 0)) (myz (on u 1)) (b 2 2)
  rw [full_squares]
  simp only [square, energy, settled, show (stiff l m).size = l + 2 / 3 * m from rfl, show (stiff l m).shape = m from rfl,
    show (stiff l m).hour = l + 4 * m from rfl]
  rw [show myz (on u 2) + mxy (on u 0) = mxy (on u 0) + myz (on u 2) by grind]
  generalize b 0 0 - _ = s1 at *; generalize b 1 1 - _ = s2 at *; generalize b 2 2 - _ = s3 at *
  generalize (stiff l m).plate = P at *
  generalize mx (on u 0) = a1, my (on u 0) = a2, mz (on u 0) = a3, mxy (on u 0) = a4, myz (on u 0) = a5, mzx (on u 0) = a6, mxyz (on u 0) = a7 at *
  generalize mx (on u 1) = e1, my (on u 1) = e2, mz (on u 1) = e3, mxy (on u 1) = e4, myz (on u 1) = e5, mzx (on u 1) = e6, mxyz (on u 1) = e7 at *
  generalize mx (on u 2) = c1, my (on u 2) = c2, mz (on u 2) = c3, mxy (on u 2) = c4, myz (on u 2) = c5, mzx (on u 2) = c6, mxyz (on u 2) = c7 at *
  grind

/-- The energy is never less than what the closed form says, whatever the inner modes do. -/
theorem Elastic.least (l m : Rat) (u : Moves) (b : Inner) (hm : 0 ≤ m) (h : 0 < l + 2 * m) : energy (stiff l m) u ≤ full l m u b := by
  rw [full_is l m u b (by grind)]
  have := sum_nonneg3 (b 0 0 - settled l m u 0 0) (b 1 1 - settled l m u 1 1) (b 2 2 - settled l m u 2 2)
  have := Rat.mul_nonneg (Rat.le_of_lt h) this
  have := sum_nonneg3 (b 0 1 - settled l m u 0 1) (b 0 2 - settled l m u 0 2) (b 1 0 - settled l m u 1 0)
  have := Rat.mul_nonneg hm this
  have := sum_nonneg3 (b 1 2 - settled l m u 1 2) (b 2 0 - settled l m u 2 0) (b 2 1 - settled l m u 2 1)
  have := Rat.mul_nonneg hm this
  grind

/-- And settled inner modes reach it. -/
theorem Elastic.reached (l m : Rat) (u : Moves) (h : l + 2 * m ≠ 0) : full l m u (settled l m u) = energy (stiff l m) u := by
  rw [full_is l m u _ h]; grind

/-! ## No energy from nothing -/

def Elastic.Stiff.Positive (k : Stiff) : Prop := 0 < k.size ∧ 0 < k.shape ∧ 0 < k.plate ∧ 0 < k.hour

/-- Every real material passes: it resists a change of shape and a change of size. In terms of Poisson's ratio: between -1 and 1/2. -/
theorem Elastic.stiff_positive (l m : Rat) (hm : 0 < m) (h : 0 < 3 * l + 2 * m) : (stiff l m).Positive := by
  have h2 : 0 < l + 2 * m := by grind
  have := Rat.mul_pos (Rat.mul_pos hm h) (Rat.inv_pos.mpr h2)
  refine ⟨?_, hm, ?_, ?_⟩ <;> simp only [stiff, Rat.div_def] <;> grind

theorem Elastic.nonneg (k : Stiff) (h : k.Positive) (u : Moves) : 0 ≤ energy k u := by
  obtain ⟨h1, h2, h3, h4⟩ := h
  simp only [energy]
  generalize mx (on u 0) = a1, my (on u 0) = a2, mz (on u 0) = a3, mxy (on u 0) = a4, myz (on u 0) = a5, mzx (on u 0) = a6, mxyz (on u 0) = a7
  generalize mx (on u 1) = b1, my (on u 1) = b2, mz (on u 1) = b3, mxy (on u 1) = b4, myz (on u 1) = b5, mzx (on u 1) = b6, mxyz (on u 1) = b7
  generalize mx (on u 2) = c1, my (on u 2) = c2, mz (on u 2) = c3, mxy (on u 2) = c4, myz (on u 2) = c5, mzx (on u 2) = c6, mxyz (on u 2) = c7
  have := Rat.mul_nonneg (Rat.le_of_lt h1) (Lean.Grind.OrderedRing.sq_nonneg (a := a1 + b2 + c3))
  have := Rat.mul_nonneg (Rat.le_of_lt h2) (sum_nonneg3 (a1 - b2) (b2 - c3) (c3 - a1))
  have := Rat.mul_nonneg (Rat.le_of_lt h2) (sum_nonneg3 (c2 + b3) (a3 + c1) (b1 + a2))
  have := Rat.mul_nonneg (Rat.le_of_lt h3) (sum_nonneg3 (b4 + c6) (c5 + a4) (a6 + b5))
  have := Rat.mul_nonneg (Rat.le_of_lt h2) (sum_nonneg3 (b4 - c6) (c5 - a4) (a6 - b5))
  have := Rat.mul_nonneg (Rat.le_of_lt h2) (sum_nonneg3 (b6 + c4) (c4 + a5) (a5 + b6))
  have := Rat.mul_nonneg (Rat.le_of_lt h4) (sum_nonneg3 a7 b7 c7)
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

/-- The most that balanced forces can store in a cube whose answers to them are `j`, one over each stiffness. -/
def Elastic.cost (j : Stiff) (f : Moves) : Rat :=
  let a := on f 0; let b := on f 1; let c := on f 2
  (j.size / 9 * (mx a + my b + mz c) ^ 2
    + j.shape / 6 * ((mx a - my b) ^ 2 + (my b - mz c) ^ 2 + (mz c - mx a) ^ 2)
    + j.shape * (my c ^ 2 + mz a ^ 2 + mx b ^ 2)) / 4
  + 3 / 16 * (j.plate * ((mxy b + mzx c) ^ 2 + (myz c + mxy a) ^ 2 + (mzx a + myz b) ^ 2)
    + j.shape * ((mxy b - mzx c) ^ 2 + (myz c - mxy a) ^ 2 + (mzx a - myz b) ^ 2)
    + j.shape * ((mzx b + mxy c - myz a) ^ 2 + (mxy c + myz a - mzx b) ^ 2 + (myz a + mzx b - mxy c) ^ 2))
  + 9 / 4 * j.hour * (mxyz a ^ 2 + mxyz b ^ 2 + mxyz c ^ 2)

/-- Each number of `j` is at least one over that of `k`. Rounding `j` up is therefore always safe. -/
def Elastic.Gives (k j : Stiff) : Prop := 1 ≤ k.size * j.size ∧ 1 ≤ k.shape * j.shape ∧ 1 ≤ k.plate * j.plate ∧ 1 ≤ k.hour * j.hour

theorem Elastic.two_ways {k j : Rat} (hk : 0 < k) (h : 1 ≤ k * j) (x y : Rat) : 2 * x * y ≤ k * x ^ 2 + j * y ^ 2 := by
  have a : 0 ≤ (k * x - y) ^ 2 := Lean.Grind.OrderedRing.sq_nonneg
  have b := Rat.mul_nonneg (show 0 ≤ k * j - 1 by grind) (Lean.Grind.OrderedRing.sq_nonneg (a := y))
  have c : 0 ≤ k * (k * x ^ 2 + j * y ^ 2 - 2 * x * y) := by grind
  have := Rat.le_of_mul_le_mul_left (a := 0) (b := k * x ^ 2 + j * y ^ 2 - 2 * x * y) (c := k) (by grind) hk
  grind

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

/-- Whatever the cube does, the work of balanced forces on it is paid for by its energy and their cost. -/
theorem Elastic.paid (k j : Stiff) (hk : k.Positive) (h : Gives k j) (f u : Moves) (hf : Balanced f) :
    2 * work f u ≤ energy k u + cost j f := by
  have w := work_modes f u hf
  obtain ⟨p1, p2, p3, p4⟩ := hk
  obtain ⟨g1, g2, g3, g4⟩ := h
  simp only [energy, cost]
  generalize work f u = W at *
  generalize mx (on u 0) = a1, my (on u 0) = a2, mz (on u 0) = a3, mxy (on u 0) = a4, myz (on u 0) = a5, mzx (on u 0) = a6, mxyz (on u 0) = a7 at *
  generalize mx (on u 1) = b1, my (on u 1) = b2, mz (on u 1) = b3, mxy (on u 1) = b4, myz (on u 1) = b5, mzx (on u 1) = b6, mxyz (on u 1) = b7 at *
  generalize mx (on u 2) = c1, my (on u 2) = c2, mz (on u 2) = c3, mxy (on u 2) = c4, myz (on u 2) = c5, mzx (on u 2) = c6, mxyz (on u 2) = c7 at *
  generalize mx (on f 0) = r1, my (on f 0) = r2, mz (on f 0) = r3, mxy (on f 0) = r4, myz (on f 0) = r5, mzx (on f 0) = r6, mxyz (on f 0) = r7 at *
  generalize mx (on f 1) = s1, my (on f 1) = s2, mz (on f 1) = s3, mxy (on f 1) = s4, myz (on f 1) = s5, mzx (on f 1) = s6, mxyz (on f 1) = s7 at *
  generalize mx (on f 2) = t1, my (on f 2) = t2, mz (on f 2) = t3, mxy (on f 2) = t4, myz (on f 2) = t5, mzx (on f 2) = t6, mxyz (on f 2) = t7 at *
  have := two_ways p1 g1 (a1 + b2 + c3) (2 / 3 * (r1 + s2 + t3))
  have := two_ways p2 g2 (a1 - b2) (r1 - s2)
  have := two_ways p2 g2 (b2 - c3) (s2 - t3)
  have := two_ways p2 g2 (c3 - a1) (t3 - r1)
  have := two_ways p2 g2 (c2 + b3) (2 * t2)
  have := two_ways p2 g2 (a3 + c1) (2 * r3)
  have := two_ways p2 g2 (b1 + a2) (2 * s1)
  have := two_ways p3 g3 (b4 + c6) (3 * (s4 + t6))
  have := two_ways p3 g3 (c5 + a4) (3 * (t5 + r4))
  have := two_ways p3 g3 (a6 + b5) (3 * (r6 + s5))
  have := two_ways p2 g2 (b4 - c6) (3 * (s4 - t6))
  have := two_ways p2 g2 (c5 - a4) (3 * (t5 - r4))
  have := two_ways p2 g2 (a6 - b5) (3 * (r6 - s5))
  have := two_ways p2 g2 (b6 + c4) (3 * (s6 + t4 - r5))
  have := two_ways p2 g2 (c4 + a5) (3 * (t4 + r5 - s6))
  have := two_ways p2 g2 (a5 + b6) (3 * (r5 + s6 - t4))
  have := two_ways p4 g4 a7 (18 * r7)
  have := two_ways p4 g4 b7 (18 * s7)
  have := two_ways p4 g4 c7 (18 * t7)
  grind

/-! ## The forces a cube answers with -/

/-- Corner values from the strengths of seven patterns. The even pattern is absent: it would push. -/
def Elastic.spread (x y z xy yz zx xyz : Rat) : Corners
  | 0 => -x - y - z + xy + yz + zx - xyz | 1 => x - y - z - xy + yz - zx + xyz
  | 2 => -x + y - z - xy - yz + zx + xyz | 3 => x + y - z + xy - yz - zx - xyz
  | 4 => -x - y + z + xy - yz - zx + xyz | 5 => x - y + z - xy - yz + zx - xyz
  | 6 => -x + y + z - xy + yz - zx - xyz | 7 => x + y + z + xy + yz + zx + xyz

/-- `K u`: what must act on the corners to keep the cube as `u` has it. One definition for each direction. -/
def Elastic.pull_x (k : Stiff) (u : Moves) : Corners :=
  spread ((3 * k.size * (mx (on u 0) + my (on u 1) + mz (on u 2)) + 2 * k.shape * (2 * mx (on u 0) - my (on u 1) - mz (on u 2))) / 48)
    (k.shape * (mx (on u 1) + my (on u 0)) / 16) (k.shape * (mz (on u 0) + mx (on u 2)) / 16)
    ((k.plate * (myz (on u 2) + mxy (on u 0)) - k.shape * (myz (on u 2) - mxy (on u 0))) / 48)
    (k.shape * (2 * myz (on u 0) + mxy (on u 2) + mzx (on u 1)) / 48)
    ((k.plate * (mzx (on u 0) + myz (on u 1)) + k.shape * (mzx (on u 0) - myz (on u 1))) / 48) (k.hour * mxyz (on u 0) / 144)
def Elastic.pull_y (k : Stiff) (u : Moves) : Corners :=
  spread (k.shape * (mx (on u 1) + my (on u 0)) / 16)
    ((3 * k.size * (mx (on u 0) + my (on u 1) + mz (on u 2)) + 2 * k.shape * (2 * my (on u 1) - mz (on u 2) - mx (on u 0))) / 48)
    (k.shape * (my (on u 2) + mz (on u 1)) / 16)
    ((k.plate * (mxy (on u 1) + mzx (on u 2)) + k.shape * (mxy (on u 1) - mzx (on u 2))) / 48)
    ((k.plate * (mzx (on u 0) + myz (on u 1)) - k.shape * (mzx (on u 0) - myz (on u 1))) / 48)
    (k.shape * (2 * mzx (on u 1) + mxy (on u 2) + myz (on u 0)) / 48) (k.hour * mxyz (on u 1) / 144)
def Elastic.pull_z (k : Stiff) (u : Moves) : Corners :=
  spread (k.shape * (mz (on u 0) + mx (on u 2)) / 16) (k.shape * (my (on u 2) + mz (on u 1)) / 16)
    ((3 * k.size * (mx (on u 0) + my (on u 1) + mz (on u 2)) + 2 * k.shape * (2 * mz (on u 2) - mx (on u 0) - my (on u 1))) / 48)
    (k.shape * (2 * mxy (on u 2) + mzx (on u 1) + myz (on u 0)) / 48)
    ((k.plate * (myz (on u 2) + mxy (on u 0)) + k.shape * (myz (on u 2) - mxy (on u 0))) / 48)
    ((k.plate * (mxy (on u 1) + mzx (on u 2)) - k.shape * (mxy (on u 1) - mzx (on u 2))) / 48) (k.hour * mxyz (on u 2) / 144)
def Elastic.pull (k : Stiff) (u : Moves) : Moves := fun i c => match c with | 0 => pull_x k u i | 1 => pull_y k u i | 2 => pull_z k u i

theorem Elastic.on_x (k : Stiff) (u : Moves) : on (pull k u) 0 = pull_x k u := rfl
theorem Elastic.on_y (k : Stiff) (u : Moves) : on (pull k u) 1 = pull_y k u := rfl
theorem Elastic.on_z (k : Stiff) (u : Moves) : on (pull k u) 2 = pull_z k u := rfl

theorem Elastic.spread_modes (x y z xy yz zx xyz : Rat) :
    m0 (spread x y z xy yz zx xyz) = 0 ∧ mx (spread x y z xy yz zx xyz) = 8 * x ∧ my (spread x y z xy yz zx xyz) = 8 * y
    ∧ mz (spread x y z xy yz zx xyz) = 8 * z ∧ mxy (spread x y z xy yz zx xyz) = 8 * xy ∧ myz (spread x y z xy yz zx xyz) = 8 * yz
    ∧ mzx (spread x y z xy yz zx xyz) = 8 * zx ∧ mxyz (spread x y z xy yz zx xyz) = 8 * xyz := by
  simp only [m0, mx, my, mz, mxy, myz, mzx, mxyz, spread]; grind

/-- A cube never pushes or turns itself. -/
theorem Elastic.pull_balanced (k : Stiff) (u : Moves) : Balanced (pull k u) := by
  constructor <;> simp only [on_x, on_y, on_z, pull_x, pull_y, pull_z, spread_modes]

/-- Its work on its own movement is its energy. -/
theorem Elastic.work_pull (k : Stiff) (u : Moves) : work (pull k u) u = energy k u := by
  have h := work_modes (pull k u) u (pull_balanced k u)
  simp only [on_x, on_y, on_z, pull_x, pull_y, pull_z, spread_modes] at h
  simp only [energy]
  grind

/-- `K` is symmetric: what one movement does to another, the other does to it. -/
theorem Elastic.symmetric (k : Stiff) (u v : Moves) : work (pull k u) v = work (pull k v) u := by
  have h := work_modes (pull k u) v (pull_balanced k u)
  have h' := work_modes (pull k v) u (pull_balanced k v)
  simp only [on_x, on_y, on_z, pull_x, pull_y, pull_z, spread_modes] at h h'
  grind

/-- The cost of the cube's own forces is its energy, so a bound made from it wastes nothing. -/
theorem Elastic.cost_pull (k j : Stiff) (u : Moves) (h1 : k.size * j.size = 1) (h2 : k.shape * j.shape = 1) (h3 : k.plate * j.plate = 1)
    (h4 : k.hour * j.hour = 1) : cost j (pull k u) = energy k u := by
  have q {k j : Rat} (h : k * j = 1) (x : Rat) : j * (k * x) ^ 2 = k * x ^ 2 := by grind
  simp only [energy, cost, on_x, on_y, on_z, pull_x, pull_y, pull_z, spread_modes]
  simp only [← q h1]
  grind

end Analysis

#print axioms Analysis.Elastic.between_modes
#print axioms Analysis.Elastic.slope_x
#print axioms Analysis.Elastic.slope_y
#print axioms Analysis.Elastic.slope_z
#print axioms Analysis.Elastic.mean1_exact
#print axioms Analysis.Elastic.mean1_square
#print axioms Analysis.Elastic.mean1_add
#print axioms Analysis.Elastic.mean_square
#print axioms Analysis.Elastic.inner_slope
#print axioms Analysis.Elastic.mean1_six
#print axioms Analysis.Elastic.mean_six
#print axioms Analysis.Elastic.full_squares
#print axioms Analysis.Elastic.sum_nonneg3
#print axioms Analysis.Elastic.full_is
#print axioms Analysis.Elastic.least
#print axioms Analysis.Elastic.reached
#print axioms Analysis.Elastic.stiff_positive
#print axioms Analysis.Elastic.nonneg
#print axioms Analysis.Elastic.two_ways
#print axioms Analysis.Elastic.work_modes
#print axioms Analysis.Elastic.paid
#print axioms Analysis.Elastic.on_x
#print axioms Analysis.Elastic.on_y
#print axioms Analysis.Elastic.on_z
#print axioms Analysis.Elastic.spread_modes
#print axioms Analysis.Elastic.pull_balanced
#print axioms Analysis.Elastic.work_pull
#print axioms Analysis.Elastic.symmetric
#print axioms Analysis.Elastic.cost_pull
