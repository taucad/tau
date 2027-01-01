/-!
Root — how far off a point that a Gauss-Newton solve found can be (`packages/core/brep-lift/src/solve.ts`, `newton`).

The solve ends with two guards. One holds each equation's residual under `limit`. The other holds the root's isolation
over its margin: the least curvature radius `r` of the vertex times the root of `det N / minors N`, where `N` is the sum
of `g gᵀ` over the gradients `g` of the equations, with the sign of the gradients' determinant against the base.
`isolation` here is that value times its own size, so that no square root is needed.

Proved: for `n` equations, while both guards pass with a limit `l` and a margin `m`, the error `e` of the point has
`m² |e|² ≤ n l² r²` (`root_near`), which for three is `3 l² r²` (`root_near_three`). With the limit and the margin of
the code that is under 7e-7 of `r` for three equations (`root_held_three`), at most 8e-7 for four (`root_held_four`),
under 9e-7 for five (`root_held_five`), and under 9.8e-7 for six and for any number (`root_held`), for the limit of more
than six falls as their number grows. The check at release lets a frame turn by 1e-6. The limit before, 1e-6 mm, let a
point be off by more than 1 % of `r` (`fault_ten`).

The namespace is that of the package's first module, which the runner's audit asks for.

Assumptions. First order: the residual of an equation is its gradient at the found point times the error, so what the
surfaces curve over the error is left out. `r` is the radius at the base and not at the drag. Numbers here are exact;
those of the code are doubles.
The sign is that of the first three gradients, where the code takes the three with the largest determinant at the base;
the bound holds with either sign.
-/

namespace VertexOwner

/-- A gradient, or a vector of space. -/
structure Row where
  x : Rat
  y : Rat
  z : Rat

def dot (a b : Row) : Rat := a.x * b.x + a.y * b.y + a.z * b.z

/-- The sum of a number over the equations. -/
def total (f : Row → Rat) : List Row → Rat
  | [] => 0
  | g :: rows => f g + total f rows

def xx (rows : List Row) : Rat := total (fun g => g.x * g.x) rows
def xy (rows : List Row) : Rat := total (fun g => g.x * g.y) rows
def xz (rows : List Row) : Rat := total (fun g => g.x * g.z) rows
def yy (rows : List Row) : Rat := total (fun g => g.y * g.y) rows
def yz (rows : List Row) : Rat := total (fun g => g.y * g.z) rows
def zz (rows : List Row) : Rat := total (fun g => g.z * g.z) rows

/-- The principal 2 by 2 minors of `N`, summed. -/
def minors (rows : List Row) : Rat :=
  (xx rows * yy rows - xy rows * xy rows) + (xx rows * zz rows - xz rows * xz rows)
    + (yy rows * zz rows - yz rows * yz rows)

/-- The determinant of `N`. -/
def det (rows : List Row) : Rat :=
  xx rows * (yy rows * zz rows - yz rows * yz rows) - xy rows * (xy rows * zz rows - yz rows * xz rows)
    + xz rows * (xy rows * yz rows - yy rows * xz rows)

/-- The determinant of the first three gradients, whose sign says which of two roots this is. -/
def side : List Row → Rat
  | a :: b :: c :: _ => a.x * (b.y * c.z - b.z * c.y) - a.y * (b.x * c.z - b.z * c.x) + a.z * (b.x * c.y - b.y * c.x)
  | _ => 0

/-- The isolation guard's value times its own size. -/
def isolation (rows : List Row) (r : Rat) : Rat :=
  let size := det rows / minors rows * (r * r)
  if 0 < side rows then size else -size

/-- The size of a number, and the largest of some. -/
def size (a : Rat) : Rat := if 0 ≤ a then a else -a
def worst : List Rat → Rat
  | [] => 0
  | a :: rest => if worst rest ≤ size a then size a else worst rest

/-- The most a root of `n` equations may leave of each, in mm, and the margin of its isolation (`scalar-core`). -/
def limit (n : Nat) : Rat := if n ≤ 6 then 4 / 100000000000 else 4 / 100000000000 * (6 / n)
def margin : Rat := 1 / 10000

/-- The residual guard's value. -/
def residual (values : List Rat) : Rat := limit values.length - worst values

/-! ## Sums over the equations -/

theorem square_nonneg (a : Rat) : 0 ≤ a * a := by
  by_cases h : 0 ≤ a
  · exact Rat.mul_nonneg h h
  · have := Rat.mul_nonneg (a := -a) (b := -a) (by grind) (by grind)
    grind

theorem total_sq_nonneg (u : Row → Rat) (rows : List Row) : 0 ≤ total (fun g => u g * u g) rows := by
  induction rows with
  | nil => simp [total]
  | cons g rows ih =>
    have := square_nonneg (u g)
    simp only [total]
    grind

theorem total_mixed (u v : Row → Rat) (a b : Rat) (rows : List Row) :
    total (fun g => (a * v g - b * u g) * (a * v g - b * u g)) rows =
      a * a * total (fun g => v g * v g) rows - 2 * a * b * total (fun g => u g * v g) rows
        + b * b * total (fun g => u g * u g) rows := by
  induction rows with
  | nil => simp [total]; grind
  | cons g rows ih => simp only [total, ih]; grind

/-- Cauchy's inequality. -/
theorem total_cauchy (u v : Row → Rat) (rows : List Row) :
    total (fun g => u g * v g) rows * total (fun g => u g * v g) rows ≤
      total (fun g => u g * u g) rows * total (fun g => v g * v g) rows := by
  induction rows with
  | nil => simp [total]
  | cons g rows ih =>
    have mixed := total_sq_nonneg (fun h => u g * v h - v g * u h) rows
    rw [total_mixed] at mixed
    simp only [total]
    grind

/-- What `N` gives between two vectors, from the gradients. -/
theorem total_dot (a b : Row) (rows : List Row) :
    total (fun g => dot g a * dot g b) rows =
      a.x * (xx rows * b.x + xy rows * b.y + xz rows * b.z) + a.y * (xy rows * b.x + yy rows * b.y + yz rows * b.z)
        + a.z * (xz rows * b.x + yz rows * b.y + zz rows * b.z) := by
  simp only [xx, xy, xz, yy, yz, zz]
  induction rows with
  | nil => simp only [total]; grind
  | cons g rows ih =>
    simp only [total]
    rw [ih]
    simp only [dot]
    grind

/-- The columns of the adjugate of `N`. -/
def adjugate (rows : List Row) : Row × Row × Row :=
  (⟨yy rows * zz rows - yz rows * yz rows, xz rows * yz rows - xy rows * zz rows, xy rows * yz rows - xz rows * yy rows⟩,
    ⟨xz rows * yz rows - xy rows * zz rows, xx rows * zz rows - xz rows * xz rows, xy rows * xz rows - xx rows * yz rows⟩,
    ⟨xy rows * yz rows - xz rows * yy rows, xy rows * xz rows - xx rows * yz rows, xx rows * yy rows - xy rows * xy rows⟩)

/-- What is left of the equations, squared and summed, at an error of `e`. -/
def left (rows : List Row) (e : Row) : Rat := total (fun g => dot g e * dot g e) rows

theorem column (rows : List Row) (e : Row) :
    det rows * e.x * (det rows * e.x) ≤ det rows * (adjugate rows).1.x * left rows e ∧
    det rows * e.y * (det rows * e.y) ≤ det rows * (adjugate rows).2.1.y * left rows e ∧
    det rows * e.z * (det rows * e.z) ≤ det rows * (adjugate rows).2.2.z * left rows e := by
  refine ⟨?_, ?_, ?_⟩
  · have h := total_cauchy (fun g => dot g (adjugate rows).1) (fun g => dot g e) rows
    rw [total_dot, total_dot] at h
    have one : ∀ p q : Rat, p = det rows * e.x → q = det rows * (adjugate rows).1.x →
        p * p ≤ q * left rows e → det rows * e.x * (det rows * e.x) ≤ det rows * (adjugate rows).1.x * left rows e := by
      intro p q hp hq; rw [hp, hq]; exact id
    exact one _ _ (by simp only [adjugate, det]; grind) (by simp only [adjugate, det]; grind) h
  · have h := total_cauchy (fun g => dot g (adjugate rows).2.1) (fun g => dot g e) rows
    rw [total_dot, total_dot] at h
    have one : ∀ p q : Rat, p = det rows * e.y → q = det rows * (adjugate rows).2.1.y →
        p * p ≤ q * left rows e → det rows * e.y * (det rows * e.y) ≤ det rows * (adjugate rows).2.1.y * left rows e := by
      intro p q hp hq; rw [hp, hq]; exact id
    exact one _ _ (by simp only [adjugate, det]; grind) (by simp only [adjugate, det]; grind) h
  · have h := total_cauchy (fun g => dot g (adjugate rows).2.2) (fun g => dot g e) rows
    rw [total_dot, total_dot] at h
    have one : ∀ p q : Rat, p = det rows * e.z → q = det rows * (adjugate rows).2.2.z →
        p * p ≤ q * left rows e → det rows * e.z * (det rows * e.z) ≤ det rows * (adjugate rows).2.2.z * left rows e := by
      intro p q hp hq; rw [hp, hq]; exact id
    exact one _ _ (by simp only [adjugate, det]; grind) (by simp only [adjugate, det]; grind) h

theorem minors_nonneg (rows : List Row) : 0 ≤ minors rows := by
  have a := total_cauchy (fun g => g.x) (fun g => g.y) rows
  have b := total_cauchy (fun g => g.x) (fun g => g.z) rows
  have c := total_cauchy (fun g => g.y) (fun g => g.z) rows
  simp only [minors, xx, xy, xz, yy, yz, zz]
  grind

theorem dot_nonneg (e : Row) : 0 ≤ dot e e := by
  have a := square_nonneg e.x
  have b := square_nonneg e.y
  have c := square_nonneg e.z
  simp only [dot]
  grind

/-- While every equation leaves at most `l`, `n` of them leave `n l²`. -/
theorem left_le {l : Rat} {e : Row} (rows : List Row) (held : ∀ g ∈ rows, -l ≤ dot g e ∧ dot g e ≤ l) :
    left rows e ≤ rows.length * (l * l) := by
  induction rows with
  | nil => simp [left, total]
  | cons g rows ih =>
    have rest := ih fun h among => held h (List.mem_cons_of_mem g among)
    have ⟨low, high⟩ := held g List.mem_cons_self
    have one : dot g e * dot g e ≤ l * l := by
      have := Rat.mul_nonneg (a := l - dot g e) (b := l + dot g e) (by grind) (by grind)
      grind
    simp only [left, total, List.length_cons] at rest ⊢
    have count : ((rows.length + 1 : Nat) : Rat) = (rows.length : Rat) + 1 := by simp
    rw [count]
    grind

/-- `N` takes nothing away, so its determinant is not under zero while a minor is over it. -/
theorem det_minors (rows : List Row) : 0 ≤ det rows * minors rows := by
  have each : ∀ a : Row, 0 ≤ total (fun g => dot g a * dot g a) rows := fun a => total_sq_nonneg _ rows
  have a := each (adjugate rows).1
  have b := each (adjugate rows).2.1
  have c := each (adjugate rows).2.2
  rw [total_dot] at a b c
  simp only [adjugate, det, minors] at a b c ⊢
  grind

/-- The determinant times the error's square is at most the minors times what the equations leave. -/
theorem det_error {rows : List Row} (e : Row) (pos : 0 < det rows) :
    det rows * dot e e ≤ minors rows * left rows e := by
  have ⟨a, b, c⟩ := column rows e
  refine Rat.le_of_mul_le_mul_left (c := det rows) ?_ pos
  simp only [dot, minors]
  simp only [adjugate] at a b c
  grind

/-- The guard's value is over its margin only where the minors and the determinant are over zero. -/
theorem isolation_pos {rows : List Row} {m r : Rat} (apart : m * m < isolation rows r) :
    0 < minors rows ∧ 0 < det rows ∧ m * m * minors rows < det rows * (r * r) := by
  have low := minors_nonneg rows
  have both := det_minors rows
  have far := square_nonneg m
  have radius := square_nonneg r
  have some : minors rows ≠ 0 := by
    intro none
    simp only [isolation, none, Rat.div_def, Rat.inv_zero, Rat.mul_zero, Rat.zero_mul] at apart
    split at apart <;> grind
  have over : 0 < minors rows := by grind
  have least : 0 ≤ det rows := by
    refine Rat.le_of_mul_le_mul_left (c := minors rows) ?_ over
    grind
  have share : det rows / minors rows * minors rows = det rows := Rat.div_mul_cancel some
  have ratio : 0 ≤ det rows / minors rows := by
    rw [Rat.div_def]
    exact Rat.mul_nonneg least (Rat.le_of_lt (Rat.inv_pos.mpr over))
  have whole := Rat.mul_nonneg ratio radius
  have size : m * m < det rows / minors rows * (r * r) := by
    simp only [isolation] at apart
    split at apart <;> grind
  have scaled := Rat.mul_lt_mul_of_pos_right size over
  have last : m * m * minors rows < det rows * (r * r) := by
    rw [← share]
    generalize det rows / minors rows = q at scaled
    grind
  have zero := Rat.mul_nonneg far low
  refine ⟨over, ?_, last⟩
  have : det rows ≠ 0 := by
    intro none
    rw [none] at last
    grind
  grind

/-- The error of a point whose equations leave at most `l`, and whose isolation is over `m`. -/
theorem root_near {rows : List Row} {e : Row} {l m r : Rat}
    (held : ∀ g ∈ rows, -l ≤ dot g e ∧ dot g e ≤ l) (apart : m * m < isolation rows r) :
    m * m * dot e e ≤ rows.length * (l * l) * (r * r) := by
  have ⟨over, pos, close⟩ := isolation_pos apart
  have first := Rat.mul_le_mul_of_nonneg_right (Rat.le_of_lt close) (dot_nonneg e)
  have second := Rat.mul_le_mul_of_nonneg_right (det_error e pos) (square_nonneg r)
  have third := Rat.mul_le_mul_of_nonneg_left (left_le rows held) (Rat.mul_nonneg (Rat.le_of_lt over) (square_nonneg r))
  refine Rat.le_of_mul_le_mul_left (c := minors rows) ?_ over
  grind

theorem root_near_three {a b c e : Row} {l m r : Rat}
    (held : ∀ g ∈ [a, b, c], -l ≤ dot g e ∧ dot g e ≤ l) (apart : m * m < isolation [a, b, c] r) :
    m * m * dot e e ≤ 3 * (l * l) * (r * r) := root_near held apart

/-! ## With the numbers of the code -/

theorem worst_le (values : List Rat) : ∀ v ∈ values, -worst values ≤ v ∧ v ≤ worst values := by
  induction values with
  | nil => simp
  | cons a rest ih =>
    intro v among
    simp only [worst, size]
    rcases List.mem_cons.mp among with rfl | among
    · split <;> split <;> grind
    · have := ih v among
      split <;> split <;> grind

/-- What the residual guard says of each equation. -/
theorem residual_held {values : List Rat} (passes : 0 < residual values) :
    ∀ v ∈ values, -limit values.length ≤ v ∧ v ≤ limit values.length := by
  intro v among
  have := worst_le values v among
  simp only [residual] at passes
  grind

/-- `n` equations together leave at most what six do. -/
theorem limit_most (n : Nat) : (n : Rat) * (limit n * limit n) ≤ 96 / 10000000000000000000000 := by
  unfold limit
  split
  · next few =>
    have count : (n : Rat) ≤ 6 := by exact_mod_cast few
    grind
  · next many =>
    have count : (6 : Rat) < n := by exact_mod_cast Nat.lt_of_not_le many
    have some : (n : Rat) ≠ 0 := by grind
    have share : (6 / n : Rat) * n = 6 := Rat.div_mul_cancel some
    have pos : (0 : Rat) ≤ 6 / n := by
      rw [Rat.div_def]
      exact Rat.mul_nonneg (by grind) (Rat.le_of_lt (Rat.inv_pos.mpr (by grind)))
    generalize (6 / n : Rat) = q at *
    have less : q ≤ 1 := by
      refine Rat.le_of_mul_le_mul_right (c := (n : Rat)) ?_ (by grind)
      grind
    have : (n : Rat) * (4 / 100000000000 * q * (4 / 100000000000 * q)) = 96 / 10000000000000000000000 * q := by grind
    rw [this]
    grind

/-- Both guards of the code pass, for so many equations. -/
theorem root_held_by {rows : List Row} {e : Row} {r : Rat}
    (passes : 0 < residual (rows.map fun g => dot g e)) (apart : margin * margin < isolation rows r) :
    margin * margin * dot e e ≤ rows.length * (limit rows.length * limit rows.length) * (r * r) := by
  have held := residual_held passes
  rw [List.length_map] at held
  exact root_near (fun g among => held _ (List.mem_map_of_mem among)) apart

/-- Any number of equations: under 9.8e-7 of `r`. -/
theorem root_held {rows : List Row} {e : Row} {r : Rat}
    (passes : 0 < residual (rows.map fun g => dot g e)) (apart : margin * margin < isolation rows r) :
    dot e e ≤ (98 / 100000000 * r) * (98 / 100000000 * r) := by
  have near := root_held_by passes apart
  have most := Rat.mul_le_mul_of_nonneg_right (limit_most rows.length) (square_nonneg r)
  have radius := square_nonneg r
  simp only [margin] at near
  grind

/-- Three: under 7e-7 of it. -/
theorem root_held_three {rows : List Row} {e : Row} {r : Rat} (three : rows.length = 3)
    (passes : 0 < residual (rows.map fun g => dot g e)) (apart : margin * margin < isolation rows r) :
    dot e e ≤ (7 / 10000000 * r) * (7 / 10000000 * r) := by
  have near := root_held_by passes apart
  have radius := square_nonneg r
  simp [three, margin, limit] at near
  grind

/-- Four: at most 8e-7 of it. -/
theorem root_held_four {rows : List Row} {e : Row} {r : Rat} (four : rows.length = 4)
    (passes : 0 < residual (rows.map fun g => dot g e)) (apart : margin * margin < isolation rows r) :
    dot e e ≤ (8 / 10000000 * r) * (8 / 10000000 * r) := by
  have near := root_held_by passes apart
  have radius := square_nonneg r
  simp [four, margin, limit] at near
  grind

/-- Five: under 9e-7 of it. -/
theorem root_held_five {rows : List Row} {e : Row} {r : Rat} (five : rows.length = 5)
    (passes : 0 < residual (rows.map fun g => dot g e)) (apart : margin * margin < isolation rows r) :
    dot e e ≤ (9 / 10000000 * r) * (9 / 10000000 * r) := by
  have near := root_held_by passes apart
  have radius := square_nonneg r
  simp [five, margin, limit] at near
  grind

/-- Two circles of radius 1 that nearly touch, in a plane: unit gradients that lean 1/13750 to either
side. A point off by 0.0137 across them leaves under 1e-6 of each equation, and the root is isolated by more than the
margin. -/
theorem fault_ten :
    let k : Rat := 1 / 27500
    let c := (1 - k * k) / (1 + k * k); let s := 2 * k / (1 + k * k)
    let rows : List Row := [⟨c, -s, 0⟩, ⟨c, s, 0⟩, ⟨0, 0, 1⟩]
    let e : Row := ⟨0, -137 / 10000, 0⟩
    c * c + s * s = 1 ∧ margin * margin < isolation rows 1 ∧
      worst (rows.map fun g => dot g e) < 1 / 1000000 ∧ (1 / 100 : Rat) * (1 / 100) < dot e e := by
  decide +kernel

end VertexOwner

#print axioms VertexOwner.square_nonneg
#print axioms VertexOwner.total_sq_nonneg
#print axioms VertexOwner.total_mixed
#print axioms VertexOwner.total_cauchy
#print axioms VertexOwner.total_dot
#print axioms VertexOwner.column
#print axioms VertexOwner.minors_nonneg
#print axioms VertexOwner.dot_nonneg
#print axioms VertexOwner.left_le
#print axioms VertexOwner.det_minors
#print axioms VertexOwner.det_error
#print axioms VertexOwner.isolation_pos
#print axioms VertexOwner.root_near
#print axioms VertexOwner.root_near_three
#print axioms VertexOwner.worst_le
#print axioms VertexOwner.residual_held
#print axioms VertexOwner.limit_most
#print axioms VertexOwner.root_held_by
#print axioms VertexOwner.root_held
#print axioms VertexOwner.root_held_three
#print axioms VertexOwner.root_held_four
#print axioms VertexOwner.root_held_five
#print axioms VertexOwner.fault_ten
