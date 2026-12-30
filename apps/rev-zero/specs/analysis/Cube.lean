import Elastic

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

/-! ## In patterns

The same as for a solid: the cube falls apart into three small tables, for a material that conducts in any way it likes. The
patterns are those of `Elastic.lean`. -/

section
open Elastic

/-- `energy` is twelve times the true one, as `ke` is. In patterns it falls apart into seven squares. -/
theorem Cube.squares7 (u : Corner → Rat) : energy u =
    3 / 4 * (mx u ^ 2 + my u ^ 2 + mz u ^ 2) + 1 / 2 * (mxy u ^ 2 + myz u ^ 2 + mzx u ^ 2) + 1 / 4 * mxyz u ^ 2 := by
  rw [squares]; simp only [mx, my, mz, mxy, myz, mzx, mxyz]; grind

/-- How fast the value rises at a point, along each axis. -/
def Cube.rise (u : Corner → Rat) (x y z : Rat) : Nat → Rat
  | 0 => dx u y z | 1 => dy u x z | 2 => dz u x y | _ => 0

/-- Twice the energy of the cube, with `C` the 3 by 3 numbers of the material. -/
def Cube.full (C : Table) (u : Corner → Rat) : Rat := mean fun x y z => quad 3 C (rise u x y z) (rise u x y z)

def Cube.tables (C : Table) : Nat → Table
  | 0 => C.times (1 / 16)
  | 1 => fun i j => (match i, j with
    | 0, 0 => C 0 0 + C 1 1 | 1, 1 => C 1 1 + C 2 2 | 2, 2 => C 0 0 + C 2 2
    | 0, 1 => C 0 2 | 1, 0 => C 0 2 | 0, 2 => C 1 2 | 2, 0 => C 1 2 | 1, 2 => C 0 1 | 2, 1 => C 0 1 | _, _ => 0) * (1 / 48)
  | _ => fun i j => if i = 0 ∧ j = 0 then (C 0 0 + C 1 1 + C 2 2) * (1 / 144) else 0

def Cube.modes (u : Corner → Rat) : Nat → Nat → Rat
  | 0, 0 => mx u | 0, 1 => my u | 0, 2 => mz u
  | 1, 0 => mxy u | 1, 1 => myz u | 1, 2 => mzx u
  | 2, 0 => mxyz u
  | _, _ => 0

def Cube.size : Nat → Nat | 0 => 3 | 1 => 3 | _ => 1

def Cube.form (K : Nat → Table) (u v : Corner → Rat) : Rat := sum (List.range 3) fun k => quad (size k) (K k) (modes u k) (modes v k)

theorem Cube.tables_mirror {C : Table} (h : Mirror C) (k : Nat) : Mirror (tables C k) := by
  unfold tables
  split
  · exact Table.times_mirror h _
  · intro i j; dsimp only; congr 1; split <;> (try split) <;> simp_all
  · intro i j; dsimp only; simp only [And.comm]

/-- The slope pattern by pattern: 1, x, y, z, yz, zx, xy. -/
def Cube.patterns (u : Corner → Rat) : Nat → Nat → Rat
  | 0, i => modes u 0 i / 4
  | 1, 1 => mxy u / 4 | 1, 2 => mzx u / 4
  | 2, 0 => mxy u / 4 | 2, 2 => myz u / 4
  | 3, 0 => mzx u / 4 | 3, 1 => myz u / 4
  | 4, 0 => mxyz u / 4 | 5, 1 => mxyz u / 4 | 6, 2 => mxyz u / 4
  | _, _ => 0

/-- The three tables are the cube. -/
theorem Cube.full_is {C : Table} (h : Mirror C) (u : Corner → Rat) : full C u = form (tables C) u u := by
  have e : full C u = mean fun x y z => quad 3 C (fun i => seven (fun k => patterns u k i) x y z) fun i => seven (fun k => patterns u k i) x y z := by
    simp only [full]; congr 1; funext x y z
    exact quad_same (fun _ _ _ _ => rfl) fun i hi => by
      match i, hi with
      | 0, _ | 1, _ | 2, _ => simp only [rise, seven, patterns, modes, dx, dy, dz]; grind
  have h1 := h 0 1; have h2 := h 0 2; have h3 := h 1 2
  have five : List.range 3 = [0, 1, 2] := by decide
  have o : List.range 1 = [0] := by decide
  rw [e, mean_quad]
  simp only [form, quad, five, o, sum, List.foldr, size, tables, patterns, modes, Table.times, and_self, ite_true]
  grind

/-- For a material that is alike in all directions this is `k` times the matrix above. -/
theorem Cube.alike (k : Rat) (u : Corner → Rat) : full (fun i j => if i = j then k else 0) u = k * (energy u / 12) := by
  rw [full_is (fun i j => by simp only [eq_comm]), squares7]
  have five : List.range 3 = [0, 1, 2] := by decide
  have o : List.range 1 = [0] := by decide
  simp [form, quad, five, o, sum, List.foldr, size, tables, modes, Table.times]
  grind

def Cube.work (f u : Corner → Rat) : Rat :=
  f 0 * u 0 + f 1 * u 1 + f 2 * u 2 + f 3 * u 3 + f 4 * u 4 + f 5 * u 5 + f 6 * u 6 + f 7 * u 7

def Cube.loads (f : Corner → Rat) (k i : Nat) : Rat := 2 * modes f k i

theorem Cube.work_is (f u : Corner → Rat) (h : m0 f = 0) :
    16 * work f u = sum (List.range 3) fun k => sum (List.range (size k)) fun i => modes u k i * loads f k i := by
  have w : 8 * work f u = m0 f * m0 u + mx f * mx u + my f * my u + mz f * mz u + mxy f * mxy u + myz f * myz u + mzx f * mzx u
      + mxyz f * mxyz u := by
    simp only [work, m0, mx, my, mz, mxy, myz, mzx, mxyz]; grind
  rw [h] at w
  have five : List.range 3 = [0, 1, 2] := by decide
  have o : List.range 1 = [0] := by decide
  simp only [five, o, sum, List.foldr, size, modes, loads]
  grind

end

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
#print axioms Analysis.Cube.squares7
#print axioms Analysis.Cube.tables_mirror
#print axioms Analysis.Cube.full_is
#print axioms Analysis.Cube.alike
#print axioms Analysis.Cube.work_is
#print axioms Analysis.Cube.film_paid
