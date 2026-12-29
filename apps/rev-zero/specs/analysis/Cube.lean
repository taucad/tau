/-!
# The cube

Heat, charge and sound in a cube of side 1 with a value at each corner. `ke` is the matrix the Rust code uses, times 12.
-/
namespace Analysis

abbrev Cube.Corner := Fin 8
/-- In how many of the three directions two corners differ. -/
def Cube.apart (i j : Corner) : Nat := let d := i.val ^^^ j.val; d % 2 + d / 2 % 2 + d / 4
def Cube.times12 (i j : Corner) : Int := if apart i j = 0 then 4 else if apart i j = 1 then 0 else -1
def Cube.ke (i j : Corner) : Rat := times12 i j

def Cube.energy (u : Corner → Rat) : Rat :=
  (List.finRange 8).foldl (fun s i => (List.finRange 8).foldl (fun s j => s + u i * ke i j * u j) s) 0

theorem Cube.symmetric (i j : Corner) : ke i j = ke j i := by
  have : ∀ i j, times12 i j = times12 j i := by decide
  simp [ke, this i j]

/-- Heat that enters a cube leaves it: every row sums to nothing. -/
theorem Cube.balanced : ∀ i : Corner, (List.finRange 8).foldl (fun s j => s + times12 i j) 0 = 0 := by decide

/-- The 64 numbers, written out. -/
theorem Cube.entries : times12 0 0 = 4 ∧ times12 0 1 = 0 ∧ times12 0 2 = 0 ∧ times12 0 3 = -1 ∧ times12 0 4 = 0 ∧ times12 0 5 = -1 ∧
    times12 0 6 = -1 ∧ times12 0 7 = -1 ∧ times12 1 0 = 0 ∧ times12 1 1 = 4 ∧ times12 1 2 = -1 ∧ times12 1 3 = 0 ∧
    times12 1 4 = -1 ∧ times12 1 5 = 0 ∧ times12 1 6 = -1 ∧ times12 1 7 = -1 ∧ times12 2 0 = 0 ∧ times12 2 1 = -1 ∧
    times12 2 2 = 4 ∧ times12 2 3 = 0 ∧ times12 2 4 = -1 ∧ times12 2 5 = -1 ∧ times12 2 6 = 0 ∧ times12 2 7 = -1 ∧
    times12 3 0 = -1 ∧ times12 3 1 = 0 ∧ times12 3 2 = 0 ∧ times12 3 3 = 4 ∧ times12 3 4 = -1 ∧ times12 3 5 = -1 ∧
    times12 3 6 = -1 ∧ times12 3 7 = 0 ∧ times12 4 0 = 0 ∧ times12 4 1 = -1 ∧ times12 4 2 = -1 ∧ times12 4 3 = -1 ∧
    times12 4 4 = 4 ∧ times12 4 5 = 0 ∧ times12 4 6 = 0 ∧ times12 4 7 = -1 ∧ times12 5 0 = -1 ∧ times12 5 1 = 0 ∧
    times12 5 2 = -1 ∧ times12 5 3 = -1 ∧ times12 5 4 = 0 ∧ times12 5 5 = 4 ∧ times12 5 6 = -1 ∧ times12 5 7 = 0 ∧
    times12 6 0 = -1 ∧ times12 6 1 = -1 ∧ times12 6 2 = 0 ∧ times12 6 3 = -1 ∧ times12 6 4 = 0 ∧ times12 6 5 = -1 ∧
    times12 6 6 = 4 ∧ times12 6 7 = 0 ∧ times12 7 0 = -1 ∧ times12 7 1 = -1 ∧ times12 7 2 = -1 ∧ times12 7 3 = 0 ∧
    times12 7 4 = -1 ∧ times12 7 5 = 0 ∧ times12 7 6 = 0 ∧ times12 7 7 = 4 := by decide

/-- The energy is a sum of squares: one for each pair of corners across a face or through the middle. -/
theorem Cube.squares (u : Corner → Rat) : energy u =
    (u 0 - u 3)^2 + (u 0 - u 5)^2 + (u 0 - u 6)^2 + (u 0 - u 7)^2 + (u 1 - u 2)^2 + (u 1 - u 4)^2 + (u 1 - u 7)^2 + (u 1 - u 6)^2
    + (u 2 - u 4)^2 + (u 2 - u 7)^2 + (u 2 - u 5)^2 + (u 3 - u 5)^2 + (u 3 - u 6)^2 + (u 3 - u 4)^2 + (u 4 - u 7)^2 + (u 5 - u 6)^2 := by
  have l : List.finRange 8 = [0, 1, 2, 3, 4, 5, 6, 7] := by decide
  simp only [energy, l, List.foldl]
  have t : ∀ i j : Corner, ke i j = (times12 i j : Rat) := fun _ _ => rfl
  simp only [t, entries]
  grind

theorem Cube.nonneg (u : Corner → Rat) : 0 ≤ energy u := by
  rw [squares]
  have s : ∀ x : Rat, 0 ≤ x ^ 2 := fun x => by exact Lean.Grind.OrderedRing.sq_nonneg
  have := s (u 0 - u 3); have := s (u 0 - u 5); have := s (u 0 - u 6); have := s (u 0 - u 7)
  have := s (u 1 - u 2); have := s (u 1 - u 4); have := s (u 1 - u 7); have := s (u 1 - u 6)
  have := s (u 2 - u 4); have := s (u 2 - u 7); have := s (u 2 - u 5); have := s (u 3 - u 5)
  have := s (u 3 - u 6); have := s (u 3 - u 4); have := s (u 4 - u 7); have := s (u 5 - u 6)
  grind

/-! ## What can flow

The same bound as for a solid: the most that a balanced flow through a cube can cost. `mx` is the right half less the left half,
and so on; the names are those of `Elastic.lean`. -/

def Cube.m0 (v : Corner → Rat) : Rat := v 0 + v 1 + v 2 + v 3 + v 4 + v 5 + v 6 + v 7
def Cube.mx (v : Corner → Rat) : Rat := v 1 - v 0 + v 3 - v 2 + v 5 - v 4 + v 7 - v 6
def Cube.my (v : Corner → Rat) : Rat := v 2 - v 0 + v 3 - v 1 + v 6 - v 4 + v 7 - v 5
def Cube.mz (v : Corner → Rat) : Rat := v 4 - v 0 + v 5 - v 1 + v 6 - v 2 + v 7 - v 3
def Cube.mxy (v : Corner → Rat) : Rat := v 0 - v 1 - v 2 + v 3 + v 4 - v 5 - v 6 + v 7
def Cube.myz (v : Corner → Rat) : Rat := v 0 + v 1 - v 2 - v 3 - v 4 - v 5 + v 6 + v 7
def Cube.mzx (v : Corner → Rat) : Rat := v 0 - v 1 + v 2 - v 3 - v 4 + v 5 - v 6 + v 7
def Cube.mxyz (v : Corner → Rat) : Rat := v 1 - v 0 + v 2 - v 3 + v 4 - v 5 - v 6 + v 7

/-- `energy` is twelve times the true one, as `ke` is. In patterns it falls apart into seven squares. -/
theorem Cube.modes (u : Corner → Rat) : energy u =
    3 / 4 * (mx u ^ 2 + my u ^ 2 + mz u ^ 2) + 1 / 2 * (mxy u ^ 2 + myz u ^ 2 + mzx u ^ 2) + 1 / 4 * mxyz u ^ 2 := by
  rw [squares]; simp only [mx, my, mz, mxy, myz, mzx, mxyz]; grind

def Cube.work (f u : Corner → Rat) : Rat :=
  f 0 * u 0 + f 1 * u 1 + f 2 * u 2 + f 3 * u 3 + f 4 * u 4 + f 5 * u 5 + f 6 * u 6 + f 7 * u 7

def Cube.cost (f : Corner → Rat) : Rat :=
  1 / 4 * (mx f ^ 2 + my f ^ 2 + mz f ^ 2) + 3 / 8 * (mxy f ^ 2 + myz f ^ 2 + mzx f ^ 2) + 3 / 4 * mxyz f ^ 2

/-- Whatever the temperatures, a flow that leaves as much as it brings is paid for by the energy and its cost. `k` is how well the
cube conducts and `j` at least one over it. -/
theorem Cube.paid {k j : Rat} (hk : 0 < k) (h : 1 ≤ k * j) (f u : Corner → Rat) (hf : m0 f = 0) :
    2 * work f u ≤ k * (energy u / 12) + j * cost f := by
  have two (x y : Rat) : 2 * x * y ≤ k * x ^ 2 + j * y ^ 2 := by
    have a : 0 ≤ (k * x - y) ^ 2 := Lean.Grind.OrderedRing.sq_nonneg
    have b := Rat.mul_nonneg (show 0 ≤ k * j - 1 by grind) (Lean.Grind.OrderedRing.sq_nonneg (a := y))
    have c : 0 ≤ k * (k * x ^ 2 + j * y ^ 2 - 2 * x * y) := by grind
    have := Rat.le_of_mul_le_mul_left (a := 0) (b := k * x ^ 2 + j * y ^ 2 - 2 * x * y) (c := k) (by grind) hk
    grind
  have w : 8 * work f u = m0 f * m0 u + mx f * mx u + my f * my u + mz f * mz u + mxy f * mxy u + myz f * myz u + mzx f * mzx u
      + mxyz f * mxyz u := by
    simp only [work, m0, mx, my, mz, mxy, myz, mzx, mxyz]; grind
  rw [hf] at w
  rw [modes]; simp only [cost]
  have := two (mx u) (2 * mx f); have := two (my u) (2 * my f); have := two (mz u) (2 * mz f)
  have := two (mxy u) (3 * mxy f); have := two (myz u) (3 * myz f); have := two (mzx u) (3 * mzx f)
  have := two (mxyz u) (6 * mxyz f)
  grind

/-- Air that cools a node: `k` times its temperature flows off. The same again for one number. -/
theorem Cube.film_paid {k j : Rat} (hk : 0 < k) (h : 1 ≤ k * j) (f u : Rat) : 2 * (f * u) ≤ k * u ^ 2 + j * f ^ 2 := by
  have a : 0 ≤ (k * u - f) ^ 2 := Lean.Grind.OrderedRing.sq_nonneg
  have b := Rat.mul_nonneg (show 0 ≤ k * j - 1 by grind) (Lean.Grind.OrderedRing.sq_nonneg (a := f))
  have c : 0 ≤ k * (k * u ^ 2 + j * f ^ 2 - 2 * (f * u)) := by grind
  have := Rat.le_of_mul_le_mul_left (a := 0) (b := k * u ^ 2 + j * f ^ 2 - 2 * (f * u)) (c := k) (by grind) hk
  grind

end Analysis

#print axioms Analysis.Cube.symmetric
#print axioms Analysis.Cube.balanced
#print axioms Analysis.Cube.entries
#print axioms Analysis.Cube.squares
#print axioms Analysis.Cube.nonneg
#print axioms Analysis.Cube.modes
#print axioms Analysis.Cube.paid
#print axioms Analysis.Cube.film_paid
