import Root

/-!
Line — where a line crosses a cylinder, a cone or a sphere (`packages/core/brep-lift/src/solve.ts`, `crossings`).

Along the line the surface is `a t² + b t + c`. A vertex is one of its two roots, told at the base: `(-b - s·root) / 2a`
or `(-b + s·root) / 2a`, with `root` the root of the discriminant and `s` the sign of `b` at the base.

Proved: `crossings` gives these two, in this order, whatever sign `b` has now (`crossings_are`), so a vertex never changes
to the other root, and both lie on the surface (`crossings_on`). Nothing in them cancels: each is a quotient with
`|b| + root`, which is at least as large as either of its terms (`sum_keeps`), and an error `e` of the root of the
discriminant moves the near one by its share `e / (|b| + root)` and no more (`near_error`), the far one by `e / 2|a|`
(`far_error`).

`fault_cap` is what the code did before: it asked for the sign of `b` at the base alone. Once a circle had moved by its own
radius, to the other side of the origin, it divided by a difference in which only rounding was left.

The theorems are over the rational numbers; those of the code are doubles.
-/

namespace VertexOwner

/-- The sum that both roots are written with. -/
def crossingSum (b root : Rat) : Rat := size b + root

/-- The two roots, `side` being the sign of `b` at the base. -/
def crossings (a b c root side : Rat) : Rat × Rat :=
  let far := crossingSum b root / (a * 2)
  let near := c * 2 / crossingSum b root
  ((if 0 < b * -side then near else -far) * side, (if 0 < b * -side then far else -near) * side)

/-- What the code did before: one root is the other's partner in `c`, whatever the sign of `b` is now. -/
def crossingBefore (b c root side : Rat) : Rat := c / ((b + root * side) / -2)

theorem size_nonneg (a : Rat) : 0 ≤ size a := by
  unfold size
  split <;> grind

theorem sum_keeps {b root : Rat} (nonneg : 0 ≤ root) :
    size b ≤ crossingSum b root ∧ root ≤ crossingSum b root := by
  have := size_nonneg b
  unfold crossingSum
  grind

/-- A quotient is the number that gives its numerator. -/
theorem quotient_is {p q t : Rat} (some : q ≠ 0) (gives : t * q = p) : p / q = t := by
  rw [← gives, Rat.mul_div_cancel some]

/-- The near root, by `c`: the product of the two roots is `c / a`. -/
theorem near_is {a b c root : Rat} (some : a ≠ 0) (square : root * root = b * b - 4 * a * c)
    (over : 0 < crossingSum b root) :
    c * 2 / crossingSum b root = (size b - root) / (2 * a) := by
  have twice : 2 * a ≠ 0 := by grind
  refine quotient_is (by grind) ?_
  have back : (size b - root) / (2 * a) * (2 * a) = size b - root := Rat.div_mul_cancel twice
  have whole : size b * size b = b * b := by unfold size; split <;> grind
  have same : (size b - root) * crossingSum b root = c * 2 * (2 * a) := by unfold crossingSum; grind
  generalize (size b - root) / (2 * a) = q at back ⊢
  have scaled : 2 * a * (q * crossingSum b root - c * 2) = 0 := by grind
  rcases Rat.mul_eq_zero.mp scaled with none | none
  · exact absurd none twice
  · grind

/-- The two crossings are the two roots, in the order of the base, whatever sign `b` has. -/
theorem crossings_are {a b c root side : Rat} (some : a ≠ 0) (square : root * root = b * b - 4 * a * c)
    (over : 0 < crossingSum b root) (sides : side = 1 ∨ side = -1) :
    crossings a b c root side = ((-b - side * root) / (2 * a), (-b + side * root) / (2 * a)) := by
  have near := near_is some square over
  simp only [crossings, near, Rat.mul_comm a 2]
  simp only [crossingSum, size, Rat.div_def]
  rcases sides with rfl | rfl <;> split <;> split <;> simp only [Prod.mk.injEq] <;> constructor <;> grind

theorem root_on {a b c root t : Rat} (some : a ≠ 0) (square : root * root = b * b - 4 * a * c)
    (is : t * (2 * a) = -b + root ∨ t * (2 * a) = -b - root) : a * t * t + b * t + c = 0 := by
  have scaled : 4 * a * (a * t * t + b * t + c) = 0 := by rcases is with is | is <;> grind
  rcases Rat.mul_eq_zero.mp scaled with none | none
  · grind
  · exact none

/-- Both crossings lie on the surface. -/
theorem crossings_on {a b c root side : Rat} (some : a ≠ 0) (square : root * root = b * b - 4 * a * c)
    (over : 0 < crossingSum b root) (sides : side = 1 ∨ side = -1) :
    let t := crossings a b c root side
    a * t.1 * t.1 + b * t.1 + c = 0 ∧ a * t.2 * t.2 + b * t.2 + c = 0 := by
  have twice : 2 * a ≠ 0 := by grind
  simp only [crossings_are some square over sides]
  constructor <;> refine root_on some square ?_ <;> rw [Rat.div_mul_cancel twice] <;>
    rcases sides with rfl | rfl <;> grind

/-- An error of the root of the discriminant moves the near crossing by its share of the sum. -/
theorem near_error {b c root off : Rat} (over : 0 < crossingSum b root) (still : 0 < crossingSum b off) :
    (c * 2 / crossingSum b off - c * 2 / crossingSum b root) * crossingSum b off =
      c * 2 / crossingSum b root * (root - off) := by
  have one : c * 2 / crossingSum b off * crossingSum b off = c * 2 := Rat.div_mul_cancel (by grind)
  have two : c * 2 / crossingSum b root * crossingSum b root = c * 2 := Rat.div_mul_cancel (by grind)
  have apart : crossingSum b root - crossingSum b off = root - off := by unfold crossingSum; grind
  rw [← apart]
  grind

/-- It moves the far one by half of it over `a`. -/
theorem far_error {a b root off : Rat} :
    crossingSum b off / (a * 2) - crossingSum b root / (a * 2) = (off - root) / (a * 2) := by
  simp only [crossingSum, Rat.div_def]
  grind

/-- A circle of radius 3/10 whose centre is 3/10 + 2⁻⁵⁴ from the origin, with a root of the discriminant that is off by
2⁻⁵⁵, a quarter of its last digit: the crossing at 3/5 came out at 4/5, and is right to 1e-15 now. -/
theorem fault_cap :
    let bit : Rat := 1 / 18014398509481984
    let b := -2 * (3 / 10 + bit); let c := (3 / 10 + bit) * (3 / 10 + bit) - 3 / 10 * (3 / 10)
    let off := 3 / 5 + bit / 2
    3 / 5 * (3 / 5) = b * b - 4 * c ∧ 79 / 100 < crossingBefore b c off 1 ∧
      size ((crossings 1 b c off 1).2 - (3 / 5 + bit)) < 1 / 1000000000000000 := by
  decide +kernel

end VertexOwner

#print axioms VertexOwner.size_nonneg
#print axioms VertexOwner.sum_keeps
#print axioms VertexOwner.quotient_is
#print axioms VertexOwner.near_is
#print axioms VertexOwner.crossings_are
#print axioms VertexOwner.root_on
#print axioms VertexOwner.crossings_on
#print axioms VertexOwner.near_error
#print axioms VertexOwner.far_error
#print axioms VertexOwner.fault_cap
