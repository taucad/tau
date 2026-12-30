import Analysis
/-!
# No shape of this weight does better

The search for a lighter shape is a rule of thumb, and nothing says that it finds the best one. This says how far off it can be.

A shape gives each cube an amount of material between the least it must have and the most it can hold, and all of them
together weigh no more than allowed. Whoever found `x`, and however, it gives a number that the work of the load is never
under, for every such shape on this grid at once.
-/
namespace Analysis

/-- One cube: what it must have, what it can hold, what a shape gives it, and the energy it would store if it were full. -/
structure Lighter.Cube where
  low : Rat
  high : Rat
  has : Rat
  energy : Rat

def Lighter.Allowed (c : Lighter.Cube) : Prop := c.low ≤ c.has ∧ c.has ≤ c.high

def Lighter.sum (f : Lighter.Cube → Rat) : List Lighter.Cube → Rat
  | [] => 0
  | c :: rest => f c + Lighter.sum f rest

/-- What a cube saves above the price, and nothing when it is not worth it. -/
def Lighter.gain (price : Rat) (c : Lighter.Cube) : Rat := if price ≤ c.energy then c.energy - price else 0

theorem Lighter.one (price : Rat) (c : Lighter.Cube) (h : Lighter.Allowed c) :
    (c.has - c.low) * c.energy ≤ price * (c.has - c.low) + (c.high - c.low) * Lighter.gain price c := by
  have h1 : 0 ≤ c.has - c.low := by have := h.1; grind
  have h2 : 0 ≤ c.high - c.has := by have := h.2; grind
  unfold Lighter.gain
  split
  · have h3 : 0 ≤ c.energy - price := by grind
    have := Rat.mul_nonneg h2 h3
    grind
  · have h3 : 0 ≤ price - c.energy := by grind
    have := Rat.mul_nonneg h1 h3
    grind

/-- What a price lets the material buy at most. `weight` is all there is. -/
def Lighter.most (price weight : Rat) (cubes : List Lighter.Cube) : Rat :=
  Lighter.sum (fun c => c.low * c.energy) cubes + price * (weight - Lighter.sum Lighter.Cube.low cubes)
    + Lighter.sum (fun c => (c.high - c.low) * Lighter.gain price c) cubes

theorem Lighter.listed (price : Rat) (cubes : List Lighter.Cube) (h : ∀ c ∈ cubes, Lighter.Allowed c) :
    Lighter.sum (fun c => c.has * c.energy) cubes ≤ Lighter.most price (Lighter.sum Lighter.Cube.has cubes) cubes := by
  induction cubes with
  | nil => simp only [Lighter.most, Lighter.sum]; grind
  | cons c rest ih =>
    have h1 := Lighter.one price c (h c List.mem_cons_self)
    have h2 := ih fun d hd => h d (List.mem_cons_of_mem _ hd)
    simp only [Lighter.most, Lighter.sum] at h2 ⊢
    grind

/-- Whatever the price, no shape that is allowed stores more. -/
theorem Lighter.bought {price weight : Rat} (hp : 0 ≤ price) (cubes : List Lighter.Cube) (h : ∀ c ∈ cubes, Lighter.Allowed c)
    (light : Lighter.sum Lighter.Cube.has cubes ≤ weight) : Lighter.sum (fun c => c.has * c.energy) cubes ≤ Lighter.most price weight cubes := by
  have h1 := Lighter.listed price cubes h
  have h2 : 0 ≤ weight - Lighter.sum Lighter.Cube.has cubes := by grind
  have h3 := Rat.mul_nonneg hp h2
  simp only [Lighter.most] at h1 ⊢
  grind

variable {V : Type}

/-- For every shape `E` that is allowed, with `u` its true answer: the work of the load is at least what any `x` says.
`stored` is that a cube with a part of its material is no stiffer than that part of a full one. -/
theorem Lighter.no_shape (E : Energy V) {load : V → Rat} {u : V} (hu : Answers E load u) (x : V) {price weight : Rat}
    (hp : 0 ≤ price) (cubes : List Lighter.Cube) (h : ∀ c ∈ cubes, Lighter.Allowed c) (light : Lighter.sum Lighter.Cube.has cubes ≤ weight)
    (stored : E.a x x ≤ Lighter.sum (fun c => c.has * c.energy) cubes) : 2 * load x - Lighter.most price weight cubes ≤ load u := by
  have h1 := never_above E hu x
  have h2 := Lighter.bought hp cubes h light
  grind

/-- The number in the code. `x` may be made larger or smaller as a whole, and the best size gives the square of the
load's work on `x` over the most that can be stored. -/
theorem Lighter.least (E : Energy V) (scale : Rat → V → V) (scalel : ∀ c x z, E.a (scale c x) z = c * E.a x z)
    {load : V → Rat} (lin : ∀ c x, load (scale c x) = c * load x) {u : V} (hu : Answers E load u) (x : V)
    {price weight : Rat} (hp : 0 ≤ price) (cubes : List Lighter.Cube) (h : ∀ c ∈ cubes, Lighter.Allowed c)
    (light : Lighter.sum Lighter.Cube.has cubes ≤ weight) (stored : E.a x x ≤ Lighter.sum (fun c => c.has * c.energy) cubes)
    (pos : 0 < Lighter.most price weight cubes) : load x * load x * (Lighter.most price weight cubes)⁻¹ ≤ load u := by
  have h1 := Lighter.bought hp cubes h light
  generalize Lighter.most price weight cubes = m at h1 pos ⊢
  have inv : m⁻¹ * m = 1 := Rat.inv_mul_cancel _ (by grind)
  have h2 := never_above E hu (scale (load x * m⁻¹) x)
  rw [lin, scalel, E.symm, scalel] at h2
  have h3 : 0 ≤ (load x * m⁻¹) * (load x * m⁻¹) := by
    rcases Rat.le_total (a := 0) (b := load x * m⁻¹) with p | p
    · exact Rat.mul_nonneg p p
    · have := Rat.mul_nonneg (show 0 ≤ -(load x * m⁻¹) by grind) (show 0 ≤ -(load x * m⁻¹) by grind)
      grind
  have h4 := Rat.mul_nonneg h3 (show 0 ≤ m - E.a x x by grind)
  have h5 : (load x * m⁻¹) * (load x * m⁻¹) * m = load x * load x * m⁻¹ := by grind
  grind

end Analysis

#print axioms Analysis.Lighter.one
#print axioms Analysis.Lighter.listed
#print axioms Analysis.Lighter.bought
#print axioms Analysis.Lighter.no_shape
#print axioms Analysis.Lighter.least
