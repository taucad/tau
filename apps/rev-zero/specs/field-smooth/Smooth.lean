/-!
# One cube's bound holds for every grid

The smoother of the solver must know what the matrix can do at most, once its diagonal is divided out. If the number is too
small, each pass makes the error larger and the solve runs away. `core/` works the number out for the matrix of a single cube.
Here it is shown to hold for every part, every filling and every grid, coarse or fine, so nothing has to be estimated from the part.

The matrix `K` and its diagonal `D` are sums over the same cubes, each with its own matrix and corners. `energy` is a cube's
share of `x · K x`, `weight` its share of `x · D x`, for one and the same `x`.
-/
namespace Smooth

/-- What one cube adds, for some movement of the points. -/
structure Share where
  /-- How full the cube is, times its size. -/
  full : Rat
  energy : Rat
  weight : Rat

def energy (cubes : List Share) : Rat := cubes.foldr (fun c s => c.full * c.energy + s) 0
def weight (cubes : List Share) : Rat := cubes.foldr (fun c s => c.full * c.weight + s) 0

/-- If no cube has more than `most` times its weight, neither has the whole. -/
theorem bounded (most : Rat) (cubes : List Share) (full : ∀ c ∈ cubes, 0 ≤ c.full)
    (each : ∀ c ∈ cubes, c.energy ≤ most * c.weight) : energy cubes ≤ most * weight cubes := by
  induction cubes with
  | nil => simp [energy, weight]
  | cons c rest ih =>
    have tail := ih (fun d h => full d (List.mem_cons_of_mem _ h)) (fun d h => each d (List.mem_cons_of_mem _ h))
    have head := Rat.mul_le_mul_of_nonneg_left (each c List.mem_cons_self) (full c List.mem_cons_self)
    simp only [energy, weight, List.foldr] at tail ⊢
    grind

/-- The same with what holds each point back by itself, such as air that cools it. It is in the diagonal whole. -/
theorem bounded_with_film (most film : Rat) (cubes : List Share) (one : 1 ≤ most) (cools : 0 ≤ film)
    (full : ∀ c ∈ cubes, 0 ≤ c.full) (each : ∀ c ∈ cubes, c.energy ≤ most * c.weight) :
    energy cubes + film ≤ most * (weight cubes + film) := by
  have := bounded most cubes full each
  have := Rat.mul_le_mul_of_nonneg_right one cools
  grind

end Smooth

#print axioms Smooth.bounded
#print axioms Smooth.bounded_with_film
