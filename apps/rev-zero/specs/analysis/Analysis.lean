/-!
# The answer carries its own proof

Nothing here trusts the solver. `K` is any stiffness written as a sum of energies that cannot be negative, `b` the load,
`u` the true answer (`K u = b`), and `x` whatever a solver, a GPU or a guess gave back.

The first half bounds the true answer from below with any `x`. The second half bounds it from above with any way of handing
the load through the pieces of the part to where it is held. Together they say how far `x` can be off.
-/
namespace Analysis

/-- A space of vectors with an energy product: what the grid's operator is, with no word on its size or shape. -/
structure Energy (V : Type) where
  sub : V → V → V
  /-- `a x y` is `x · K y`. -/
  a : V → V → Rat
  symm : ∀ x y, a x y = a y x
  sub_left : ∀ x y z, a (sub x y) z = a x z - a y z
  nonneg : ∀ x, 0 ≤ a x x

variable {V : Type} (E : Energy V)

/-- `load y` is `b · y`. `u` answers it when `y · K u = b · y` for every `y`. -/
def Answers (load : V → Rat) (u : V) : Prop := ∀ y, E.a u y = load y

/-- What is missing between the value read off `x` and the true one is exactly the energy of the error. -/
theorem gap {load : V → Rat} {u : V} (h : Answers E load u) (x : V) :
    load u - (2 * load x - E.a x x) = E.a (E.sub u x) (E.sub u x) := by
  have h1 := E.sub_left u x (E.sub u x)
  have h2 := E.symm u (E.sub u x)
  have h3 := E.symm x (E.sub u x)
  have h4 := E.sub_left u x u
  have h5 := E.sub_left u x x
  have h6 := E.symm x u
  have h7 := h u
  have h8 := h x
  grind

/-- However `x` was found, the true give under the load is at least this. -/
theorem never_above {load : V → Rat} {u : V} (h : Answers E load u) (x : V) :
    2 * load x - E.a x x ≤ load u := by
  have := gap E h x
  have := E.nonneg (E.sub u x)
  grind

/-- Two loads at once: the answers add. So a new mix of loads that were solved before costs no solve. -/
theorem mix (add : V → V → V) (scale : Rat → V → V)
    (addl : ∀ x y z, E.a (add x y) z = E.a x z + E.a y z) (scalel : ∀ c x z, E.a (scale c x) z = c * E.a x z)
    {p q : V → Rat} {u v : V} (hu : Answers E p u) (hv : Answers E q v) (c d : Rat) :
    Answers E (fun y => c * p y + d * q y) (add (scale c u) (scale d v)) := by
  intro y; rw [addl, scalel, scalel, hu y, hv y]

/-- A material `s` times as stiff gives `1/s` of the answer. No solve either. -/
theorem stiffer (scale : Rat → V → V) (scalel : ∀ c x z, E.a (scale c x) z = c * E.a x z)
    {load : V → Rat} {u : V} (h : Answers E load u) (s : Rat) (hs : s ≠ 0) :
    ∀ y, s * E.a (scale (1 / s) u) y = load y := by
  intro y; rw [scalel, h y]; grind

/-! ## From both sides

Some values are given: held at zero, or a wall kept at 100 degrees. `Free y` says that `y` is zero at all of those. The true
answer balances the load against every free `y`, and `x` differs from it by something free. -/

/-- What the solver looks for: twice the work of the load, less the energy. With everything held at zero it is the work itself. -/
def value (load : V → Rat) (x : V) : Rat := 2 * load x - E.a x x

structure Solves (Free : V → Prop) (load : V → Rat) (u : V) : Prop where
  answers : ∀ y, Free y → E.a u y = load y

/-- What `x` misses is the energy of its error, no more and no less. -/
theorem short {Free : V → Prop} {load : V → Rat} {u x : V} (h : Solves E Free load u)
    (hx : Free (E.sub u x)) (linear : load (E.sub u x) = load u - load x) :
    value E load u - value E load x = E.a (E.sub u x) (E.sub u x) := by
  have h1 := h.answers _ hx
  have h2 := E.sub_left u x (E.sub u x)
  have h3 := E.symm x (E.sub u x)
  have h4 := E.sub_left u x x
  have h5 := E.symm u (E.sub u x)
  have h6 := E.sub_left u x u
  have h7 := E.symm u x
  simp only [value]; grind

theorem below {Free : V → Prop} {load : V → Rat} {u x : V} (h : Solves E Free load u)
    (hx : Free (E.sub u x)) (linear : load (E.sub u x) = load u - load x) : value E load x ≤ value E load u := by
  have := short E h hx linear
  have := E.nonneg (E.sub u x)
  grind

/-- The load handed on through the pieces of a part. `share y` is the work of all those forces on `y`. On whatever is free they
add up to the load; where a value is given they may leave a rest, whose work on the true answer, `rest`, is known because that
value is. `paid` is what each kind of piece proves for itself (`Kind.paid`, `Cube.film_paid`), added up over the pieces. -/
structure Handed (load : V → Rat) (u : V) where
  share : V → Rat
  cost : Rat
  rest : Rat
  paid : ∀ y, 2 * share y ≤ E.a y y + cost
  adds : share u = load u + rest

/-- However the load was handed on, the true value is at most this. -/
theorem above {load : V → Rat} {u : V} (H : Handed E load u) : value E load u ≤ H.cost - 2 * H.rest := by
  have := H.paid u
  have := H.adds
  simp only [value]; grind

/-- So the energy of the error is at most the distance between the two bounds, and both come from what was checked. -/
theorem off {Free : V → Prop} {load : V → Rat} {u x : V} (h : Solves E Free load u) (hx : Free (E.sub u x))
    (linear : load (E.sub u x) = load u - load x) (H : Handed E load u) :
    E.a (E.sub u x) (E.sub u x) ≤ H.cost - 2 * H.rest - value E load x := by
  have := short E h hx linear
  have := above E H
  grind

/-- Any other number read off the answer, such as how far one point moves. `probe` is that number for each `y`, handed through the
pieces from a load of its own with cost `c`; on what is free the two are the same. The square of its error is at most `c` times the energy of the error. -/
theorem off_at (scale : Rat → V → V) (scalel : ∀ c x z, E.a (scale c x) z = c * E.a x z)
    {probe : V → Rat} (lin : ∀ c x, probe (scale c x) = c * probe x) {c : Rat} (hc : ∀ y, 2 * probe y ≤ E.a y y + c) (e : V) :
    probe e ^ 2 ≤ c * E.a e e := by
  have key (t : Rat) : 2 * (t * probe e) ≤ t * (t * E.a e e) + c := by
    have h := hc (scale t e)
    rw [lin, scalel, E.symm, scalel] at h; exact h
  have pos := E.nonneg e
  have h0 := key 0
  by_cases z : E.a e e = 0
  · rw [z]
    by_cases p : probe e = 0
    · rw [p]; grind
    · have h2 := key ((c + 1) * (probe e)⁻¹)
      have h3 : (probe e)⁻¹ * probe e = 1 := Rat.inv_mul_cancel _ p
      rw [z, Rat.mul_assoc, h3] at h2; grind
  · have inv : (E.a e e)⁻¹ * E.a e e = 1 := Rat.inv_mul_cancel _ z
    have h := key ((E.a e e)⁻¹ * probe e)
    have h' := Rat.mul_le_mul_of_nonneg_left h pos
    have l : E.a e e * (2 * ((E.a e e)⁻¹ * probe e * probe e)) = 2 * probe e ^ 2 := by grind
    have r : E.a e e * ((E.a e e)⁻¹ * probe e * ((E.a e e)⁻¹ * probe e * E.a e e) + c) = probe e ^ 2 + c * E.a e e := by grind
    rw [l, r] at h'; grind

/-- One single reading, such as how far a corner moves: `probe` reads it off any set of values. Take `probe` as if it were a load,
and let `w` be the true answer to it, with zero wherever a value is given. A check of that second problem gives a number `c` that
its value is never over. Then the square of the reading's error is at most `c` times the energy of the error. -/
theorem reading {Free : V → Prop} {probe : V → Rat} {w e : V} (scale : Rat → V → V)
    (scalel : ∀ c x z, E.a (scale c x) z = c * E.a x z) (h : Solves E Free probe w) (hw : Free w) (he : Free e) {c : Rat}
    (most : value E probe w ≤ c) : probe e ^ 2 ≤ c * E.a e e := by
  have own := h.answers w hw
  have at_e := h.answers e he
  have size : E.a w w ≤ c := by simp only [value] at most; grind
  have key := off_at E scale scalel (probe := fun y => E.a w y)
    (fun t x => by show E.a w (scale t x) = _; rw [E.symm, scalel, E.symm]) (c := E.a w w)
    (fun y => by
      have h1 := E.nonneg (E.sub w y)
      have h2 := E.sub_left w y (E.sub w y)
      have h3 := E.symm w (E.sub w y)
      have h4 := E.symm y (E.sub w y)
      have h5 := E.sub_left w y w
      have h6 := E.sub_left w y y
      have h7 := E.symm w y
      show 2 * E.a w y ≤ _
      grind) e
  have more := Rat.mul_le_mul_of_nonneg_right size (E.nonneg e)
  rw [← at_e]; exact Rat.le_trans key more

end Analysis

#print axioms Analysis.gap
#print axioms Analysis.never_above
#print axioms Analysis.mix
#print axioms Analysis.stiffer
#print axioms Analysis.short
#print axioms Analysis.below
#print axioms Analysis.above
#print axioms Analysis.off
#print axioms Analysis.off_at
#print axioms Analysis.reading
