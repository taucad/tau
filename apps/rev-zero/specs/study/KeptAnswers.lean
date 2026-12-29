/-!
# Why an answer that is kept may stand in for a solve

`core/src/study/keep.rs` solves each load once, as if it were 1 and the material's stiffness were 1, and multiplies and
adds what it has kept. This is why that gives the answer to the study, and how far off the sum can be.

Nothing here knows a grid or an element. `a x y` is `x · K y` for the matrix `K` of a part whose stiffness is 1, and the
numbers are exact. Rounding is not part of it.
-/
namespace KeptAnswers

/-- Ways a part can be bent, or warmed, and the energy of the matrix. -/
structure Part (V : Type) where
  add : V → V → V
  scale : Rat → V → V
  a : V → V → Rat
  symm : ∀ x y, a x y = a y x
  add_left : ∀ x y z, a (add x y) z = a x z + a y z
  scale_left : ∀ c x z, a (scale c x) z = c * a x z
  nonneg : ∀ x, 0 ≤ a x x

variable {V : Type} (P : Part V)

/-- `u` answers `load` in a material of this stiffness: every small change `y` costs as much as the load gives. -/
def Answers (stiffness : Rat) (load : V → Rat) (u : V) : Prop := ∀ y, stiffness * P.a u y = load y

/-- One load. Solved for a size of 1 and a stiffness of 1, it serves every size and every stiffness. -/
theorem one_load {pull : V → Rat} {u : V} (h : Answers P 1 pull u) (size stiffness : Rat) (hs : stiffness ≠ 0) :
    Answers P stiffness (fun y => size * pull y) (P.scale (size / stiffness) u) := by
  intro y
  have := h y
  simp only [P.scale_left]
  rw [← this]
  grind

/-- Two answers add up. By repeating it, so does any number. -/
theorem two_loads {stiffness : Rat} {p q : V → Rat} {u v : V} (hu : Answers P stiffness p u)
    (hv : Answers P stiffness q v) : Answers P stiffness (fun y => p y + q y) (P.add u v) := by
  intro y
  have := hu y
  have := hv y
  rw [P.add_left]
  grind

/-- What is imposed where the part is held, such as a temperature, is a load `- stiffness * k y`: `k y` is what the
imposed values do to the free ones. The stiffness falls out, so its answer is used as it is and not divided. -/
theorem imposed {k : V → Rat} {u : V} (h : Answers P 1 (fun y => - k y) u) (stiffness : Rat) :
    Answers P stiffness (fun y => - (stiffness * k y)) u := by
  intro y
  have := h y
  simp only at this ⊢
  grind

/-- The whole of a study with one load, more of which follow by `two_loads`: what is imposed, and the load. -/
theorem study {k pull : V → Rat} {i u : V} (hi : Answers P 1 (fun y => - k y) i) (hu : Answers P 1 pull u)
    (size stiffness : Rat) (hs : stiffness ≠ 0) :
    Answers P stiffness (fun y => - (stiffness * k y) + size * pull y) (P.add i (P.scale (size / stiffness) u)) :=
  two_loads P (imposed P hi stiffness) (one_load P hu size stiffness hs)

/-- The energy of the air that takes heat away does not grow with the material, so the stiffness cannot be taken out:
no factor turns the answer of one material into that of another. One place, a film and a load of 1 each show it. -/
theorem film_keeps_it :
    ¬ ∀ film : Rat, ∃ c : Rat, ∀ size : Rat, 0 < size → ∀ u v : Rat, (1 + film) * u = 1 → (size + film) * v = 1 →
      v = c / size * u := by
  intro h
  obtain ⟨c, h⟩ := h 1
  have one := h 1 (by grind) (1 / 2) (1 / 2) (by grind) (by grind)
  have three := h 3 (by grind) (1 / 2) (1 / 4) (by grind) (by grind)
  grind

/-! ## How far off a sum is

Each kept answer is off by some error `e`, and all that is known is a bound on the energy of it. `Within e b` says that
the error is no larger than `b`, measured by the root of the energy, without taking a root. -/

def Within (e : V) (b : Rat) : Prop := 0 ≤ b ∧ P.a e e ≤ b * b

/-- The energy of a sum of two, spelled out. -/
theorem energy_of_sum (s t : Rat) (x y : V) :
    P.a (P.add (P.scale s x) (P.scale t y)) (P.add (P.scale s x) (P.scale t y))
      = s * s * P.a x x + 2 * (s * t) * P.a x y + t * t * P.a y y := by
  have h (z : V) : P.a (P.add (P.scale s x) (P.scale t y)) z = s * P.a x z + t * P.a y z := by
    rw [P.add_left, P.scale_left, P.scale_left]
  rw [h, P.symm x, P.symm y, h, h, P.symm y x]
  grind

/-- Cauchy and Schwarz: two errors work on each other no more than each does on itself. -/
theorem cross (x y : V) : P.a x y * P.a x y ≤ P.a x x * P.a y y := by
  have key (s t : Rat) : 0 ≤ s * s * P.a x x + 2 * (s * t) * P.a x y + t * t * P.a y y := by
    rw [← energy_of_sum]; exact P.nonneg _
  have hx := P.nonneg x
  generalize P.a x x = X at *
  generalize P.a y y = Y at *
  generalize P.a x y = m at *
  by_cases h0 : X = 0
  · have hm : m = 0 := by
      apply Classical.byContradiction
      intro hm
      have := key (-(Y + 1) / (2 * m)) 1
      have e : 2 * (-(Y + 1) / (2 * m) * 1) * m = -(Y + 1) := by grind
      rw [h0, e] at this
      grind
    rw [hm, h0]; simp
  · have hX : 0 < X := by grind
    have h1 := key m (-X)
    have h2 : 0 ≤ X * (X * Y - m * m) := by grind
    apply Classical.byContradiction
    intro hn
    have h3 : 0 < m * m - X * Y := by grind
    have h4 := Rat.mul_pos hX h3
    grind

/-- Of two numbers that are not negative, the one with the larger square is the larger. -/
theorem below_of_squares {m c : Rat} (hc : 0 ≤ c) (h : m * m ≤ c * c) : m ≤ c := by
  apply Classical.byContradiction
  intro hn
  have h1 : 0 < m - c := by grind
  have h2 : 0 < m + c := by grind
  have := Rat.mul_pos h1 h2
  grind

theorem squares {x y : Rat} (hx : 0 ≤ x) (h : x ≤ y) : x * x ≤ y * y := by
  have h1 : 0 ≤ (y - x) * (y + x) := Rat.mul_nonneg (by grind) (by grind)
  grind

theorem products {x b y c : Rat} (hx : 0 ≤ x) (hy : 0 ≤ y) (h1 : x ≤ b) (h2 : y ≤ c) : x * y ≤ b * c := by
  have h3 : 0 ≤ (b - x) * c := Rat.mul_nonneg (by grind) (by grind)
  have h4 : 0 ≤ x * (c - y) := Rat.mul_nonneg hx (by grind)
  grind

/-- An answer that is used `c` times is off by `c` times as much, whichever way it is used. -/
theorem error_of_scale {x : V} {b : Rat} (h : Within P x b) (c c' : Rat) (hc : c' = c ∨ c' = -c) (h0 : 0 ≤ c') :
    Within P (P.scale c x) (c' * b) := by
  obtain ⟨hb, hx⟩ := h
  refine ⟨Rat.mul_nonneg h0 hb, ?_⟩
  rw [P.scale_left, P.symm, P.scale_left]
  have hs : c' * c' = c * c := by rcases hc with rfl | rfl <;> grind
  have := Rat.mul_nonneg (Rat.mul_nonneg h0 h0) (show 0 ≤ b * b - P.a x x by grind)
  have h1 : c * (c * P.a x x) = c' * c' * P.a x x := by rw [hs]; grind
  rw [h1]
  grind

/-- And a sum by no more than its parts together. So the bound of a mix is the sum over its loads of how many times each
is taken, times how far off its answer is. -/
theorem error_of_sum {x y : V} {b c : Rat} (hx : Within P x b) (hy : Within P y c) : Within P (P.add x y) (b + c) := by
  obtain ⟨hb, hxx⟩ := hx
  obtain ⟨hc, hyy⟩ := hy
  refine ⟨by grind, ?_⟩
  have h (z : V) : P.a (P.add x y) z = P.a x z + P.a y z := P.add_left x y z
  have hm := cross P x y
  have hp := products (P.nonneg x) (P.nonneg y) hxx hyy
  have : P.a x y ≤ b * c := below_of_squares (Rat.mul_nonneg hb hc) (by grind)
  rw [h, P.symm x, P.symm y, h, h, P.symm y x]
  grind

/-- When a mix is good enough. `sum` is what came out, `size` a number its size is not below, `u` the exact answer and
`e` the error: `sum = u + e`, and it is within `b`. If `b` is no more than `good` times what `size` leaves after `b` is
taken from it, then the error is no more than `good` times the size of the **exact** answer, which nobody has seen.

Loads that nearly cancel leave a small `size`, so there it takes better answers to the single loads. -/
theorem good_enough {sum u e : V} {size b good : Rat} (hsum : sum = P.add u e) (hsize : size * size ≤ P.a sum sum)
    (he : Within P e b) (hb : b ≤ size) (hg : 0 ≤ good) (h : b ≤ good * (size - b)) :
    P.a e e ≤ good * good * P.a u u := by
  obtain ⟨hb0, hee⟩ := he
  have hl (z : V) : P.a (P.add u e) z = P.a u z + P.a e z := P.add_left u e z
  have hs : P.a sum sum = P.a u u + 2 * P.a u e + P.a e e := by
    rw [hsum, hl, P.symm u, P.symm e, hl, hl, P.symm e u]; grind
  have hm := cross P u e
  have hu := P.nonneg u
  have hk : 0 ≤ size - b := by grind
  have low : (size - b) * (size - b) ≤ P.a u u := by
    apply Classical.byContradiction
    intro hn
    have h1 := products hu (P.nonneg e) (show P.a u u ≤ (size - b) * (size - b) by grind) hee
    have h2 : P.a u e ≤ (size - b) * b := below_of_squares (Rat.mul_nonneg hk hb0) (by grind)
    grind
  have h3 := squares hb0 h
  have h4 := Rat.mul_nonneg (Rat.mul_nonneg hg hg) (show 0 ≤ P.a u u - (size - b) * (size - b) by grind)
  grind

end KeptAnswers

#print axioms KeptAnswers.one_load
#print axioms KeptAnswers.two_loads
#print axioms KeptAnswers.imposed
#print axioms KeptAnswers.study
#print axioms KeptAnswers.film_keeps_it
#print axioms KeptAnswers.energy_of_sum
#print axioms KeptAnswers.cross
#print axioms KeptAnswers.below_of_squares
#print axioms KeptAnswers.squares
#print axioms KeptAnswers.products
#print axioms KeptAnswers.error_of_scale
#print axioms KeptAnswers.error_of_sum
#print axioms KeptAnswers.good_enough
