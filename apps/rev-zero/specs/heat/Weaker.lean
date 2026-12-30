import Warm

/-!
# A bound for materials that conduct better one way than another

Wood along its grain, a printed part along its layers, or a law that a study brings. In a grid of such a material heat can pass
"the wrong way" between two corners of a cube, so what `Warm.lean` says of the warmest place does not hold for it.

`p` is a part of the same shape with the same films whose material conducts alike in all directions, and nowhere better than the
real one. The real one is `k`, with its films in it. Everything rests on `p`: what bounds it at one place also bounds the real one.
-/
namespace Warm

variable {N : Type} (p : Part N)

/-- How much two temperatures have to do with each other in `p`. Of one with itself it is the heat that it costs. -/
def Part.both (film s t : N → Rat) : Rat := total p.nodes (fun i => s i * p.gives film t i)

theorem total_square (l : List N) (k : N → N → Rat) (f : N → Rat) :
    total l (fun i => total l (fun j => k i j * (f i * f i))) = total l (fun i => f i * f i * total l (k i)) := by
  refine total_congr (fun i _ => ?_)
  rw [← total_scale]; exact total_congr (fun j _ => by grind)

theorem total_nonneg {l : List N} {f : N → Rat} (h : ∀ i ∈ l, 0 ≤ f i) : 0 ≤ total l f := by
  have := total_mono (l := l) (f := fun i => 0 * f i) (g := f) (fun i hi => by have := h i hi; grind)
  rw [total_scale] at this; grind

theorem Part.both_mirrors (film s t : N → Rat) : p.both film s t = p.both film t s := by
  unfold Part.both Part.gives Part.leaves
  have split (a b : N → Rat) : total p.nodes (fun i => a i * (total p.nodes (fun j => p.k i j * b j) + film i * b i))
      = total p.nodes (fun i => total p.nodes (fun j => a i * (p.k i j * b j))) + total p.nodes (fun i => film i * (a i * b i)) := by
    rw [← total_add]; exact total_congr (fun i _ => by rw [total_scale]; grind)
  rw [split, split, total_swap]
  congr 1
  · exact total_congr (fun i _ => total_congr (fun j _ => by rw [p.mirrors j i]; grind))
  · exact total_congr (fun i _ => by grind)

theorem Part.both_less (film s t u : N → Rat) (c : Rat) :
    p.both film s (fun i => t i - c * u i) = p.both film s t - c * p.both film s u := by
  unfold Part.both
  have (i : N) : p.gives film (fun j => t j - c * u j) i = p.gives film t i - c * p.gives film u i := by
    unfold Part.gives Part.leaves
    rw [total_congr (g := fun j => p.k i j * t j + (-c) * (p.k i j * u j)) (fun j _ => by grind), total_add, total_scale]; grind
  rw [total_congr (g := fun i => s i * p.gives film t i + (-c) * (s i * p.gives film u i)) (fun i _ => by rw [this i]; grind),
    total_add, total_scale]; grind

/-- No temperatures give energy from nothing. -/
theorem Part.costs (film t : N → Rat) (takes : ∀ i ∈ p.nodes, 0 ≤ film i) : 0 ≤ p.both film t t := by
  -- Twice what it costs inside is the sum of `-k` times the square of each difference.
  let inside := total p.nodes (fun i => t i * p.leaves t i)
  have pairs : total p.nodes (fun i => total p.nodes (fun j => -(p.k i j) * ((t i - t j) * (t i - t j)))) = 2 * inside := by
    have a : total p.nodes (fun i => total p.nodes (fun j => p.k i j * (t i * t i))) = 0 := by
      rw [total_square, total_congr (g := fun i => 0 * (t i * t i)) (fun i hi => by rw [p.rests i hi]; grind), total_scale]; grind
    have b : total p.nodes (fun i => total p.nodes (fun j => p.k i j * (t j * t j))) = 0 := by
      rw [total_swap, ← a]
      exact total_congr (fun i _ => total_congr (fun j _ => by rw [p.mirrors j i]))
    have c : total p.nodes (fun i => total p.nodes (fun j => t i * (p.k i j * t j))) = inside :=
      total_congr (fun i _ => by rw [total_scale]; rfl)
    have e : total p.nodes (fun i => total p.nodes (fun j => -(p.k i j) * ((t i - t j) * (t i - t j))))
        = (-1) * total p.nodes (fun i => total p.nodes (fun j => p.k i j * (t i * t i)))
          + ((-1) * total p.nodes (fun i => total p.nodes (fun j => p.k i j * (t j * t j)))
          + 2 * total p.nodes (fun i => total p.nodes (fun j => t i * (p.k i j * t j)))) := by
      simp only [← total_scale, ← total_add]
      exact total_congr (fun i _ => total_congr (fun j _ => by grind))
    rw [e, a, b, c]; grind
  have positive : 0 ≤ 2 * inside := by
    rw [← pairs]
    refine total_nonneg (fun i hi => total_nonneg (fun j hj => ?_))
    have square (x : Rat) : 0 ≤ x * x := by
      by_cases h : 0 ≤ x
      · exact Rat.mul_nonneg h h
      · have := Rat.mul_nonneg (show 0 ≤ -x by grind) (show 0 ≤ -x by grind); grind
    by_cases e : i = j
    · subst e; grind
    · exact Rat.mul_nonneg (by have := p.passes_on i hi j hj e; grind) (square _)
  have films : 0 ≤ total p.nodes (fun i => film i * (t i * t i)) := by
    refine total_nonneg (fun i hi => Rat.mul_nonneg (takes i hi) ?_)
    by_cases h : 0 ≤ t i
    · exact Rat.mul_nonneg h h
    · have := Rat.mul_nonneg (show 0 ≤ -(t i) by grind) (show 0 ≤ -(t i) by grind); grind
  have : p.both film t t = inside + total p.nodes (fun i => film i * (t i * t i)) := by
    unfold Part.both Part.gives
    rw [← total_add]; exact total_congr (fun i _ => by grind)
  rw [this]; grind

/-- Cauchy and Schwarz: what two temperatures have to do with each other is no more than what they cost allows. -/
theorem Part.both_most (film s t : N → Rat) (takes : ∀ i ∈ p.nodes, 0 ≤ film i) :
    p.both film s t * p.both film s t ≤ p.both film s s * p.both film t t := by
  -- What `s - c t` costs is never below zero, whatever `c` is.
  have any (a b : N → Rat) (c : Rat) : 0 ≤ p.both film a a - 2 * c * p.both film a b + c * c * p.both film b b := by
    have h := p.costs film (fun i => a i - c * b i) takes
    rw [p.both_less, p.both_mirrors film _ a, p.both_mirrors film _ b, p.both_less, p.both_less, p.both_mirrors film b a] at h
    grind
  have cs := p.costs film s takes
  have ct := p.costs film t takes
  by_cases z : p.both film t t = 0
  · -- Then the two have nothing to do with each other, or a large `c` would give energy from nothing.
    have : p.both film s t = 0 := by
      apply Decidable.byContradiction
      intro ne
      have h := any s t ((p.both film s s + 1) * (p.both film s t)⁻¹)
      have inv := Rat.inv_mul_cancel _ ne
      rw [z] at h
      have e : 2 * ((p.both film s s + 1) * (p.both film s t)⁻¹) * p.both film s t = 2 * (p.both film s s + 1) := by
        have : 2 * ((p.both film s s + 1) * (p.both film s t)⁻¹) * p.both film s t
            = 2 * (p.both film s s + 1) * ((p.both film s t)⁻¹ * p.both film s t) := by grind
        rw [this, inv]; grind
      rw [e] at h; grind
    rw [this, z]; grind
  · have pos : 0 < p.both film t t := by grind
    have h := any s t (p.both film s t * (p.both film t t)⁻¹)
    have inv := Rat.inv_mul_cancel _ z
    have m := Rat.mul_nonneg h (Rat.le_of_lt pos)
    have e : (p.both film s s - 2 * (p.both film s t * (p.both film t t)⁻¹) * p.both film s t
          + p.both film s t * (p.both film t t)⁻¹ * (p.both film s t * (p.both film t t)⁻¹) * p.both film t t) * p.both film t t
        = p.both film s s * p.both film t t - 2 * (p.both film s t * p.both film s t) * ((p.both film t t)⁻¹ * p.both film t t)
          + p.both film s t * p.both film s t * (((p.both film t t)⁻¹ * p.both film t t) * ((p.both film t t)⁻¹ * p.both film t t)) := by grind
    rw [e, inv] at m; grind

/-- What `k` gives off at `i`. Its films are in it, and nothing is asked of its signs. -/
def real (nodes : List N) (k : N → N → Rat) (t : N → Rat) (i : N) : Rat := total nodes (fun j => k i j * t j)

/-- The bound. `error` is how far an answer is from the true one, and `owes` what the answer leaves open: `solves`. `guess` gives
off at least that much in the weaker part, and `high` at least `least` everywhere. `spike` is where the weaker part comes to rest when
1 W enters at the place `n` that is asked about, and `rest` when `owes` does. Both exist because its matrix gives energy
from nothing nowhere, and neither is ever worked out: they are gone from what comes out. -/
theorem Part.off_weaker (film high : N → Rat) (takes : ∀ i ∈ p.nodes, 0 ≤ film i) (above : ∀ i ∈ p.nodes, 0 < high i)
    (least : Rat) (positive : 0 < least) (gives : ∀ i ∈ p.nodes, least ≤ p.gives film high i)
    (k : N → N → Rat) (weaker : ∀ t, p.both film t t ≤ total p.nodes (fun i => t i * real p.nodes k t i))
    (error owes most guess : N → Rat) (solves : ∀ i ∈ p.nodes, real p.nodes k error i = owes i)
    (within : ∀ i ∈ p.nodes, owes i ≤ most i ∧ -(owes i) ≤ most i) (enough : ∀ i ∈ p.nodes, most i ≤ p.gives film guess i)
    (rest : N → Rat) (rests : ∀ i ∈ p.nodes, p.gives film rest i = owes i)
    (n : N) (hn : n ∈ p.nodes) (one : N → Rat) (only : ∀ i ∈ p.nodes, 0 ≤ one i ∧ one i ≤ 1)
    (picks : ∀ t : N → Rat, total p.nodes (fun i => t i * one i) = t n)
    (spike : N → Rat) (spikes : ∀ i ∈ p.nodes, p.gives film spike i = one i) :
    least * (error n * error n) ≤ high n * total p.nodes (fun i => guess i * most i) := by
  have sure : ∀ i ∈ p.nodes, 0 < p.gives film high i := fun i hi => by have := gives i hi; grind
  -- The spike is nowhere higher than `high` allows.
  have spike_n : 0 ≤ spike n ∧ least * spike n ≤ high n := by
    have scaled (i : N) : p.gives film (fun j => high j - least * spike j) i = p.gives film high i - least * p.gives film spike i := by
      unfold Part.gives Part.leaves
      rw [total_congr (g := fun j => p.k i j * high j + (-least) * (p.k i j * spike j)) (fun j _ => by grind), total_add, total_scale]; grind
    constructor
    · exact p.not_below film high above sure spike (fun i hi => by rw [spikes i hi]; exact (only i hi).1) n hn
    · have := p.not_below film high above sure (fun j => high j - least * spike j) (fun i hi => by
        rw [scaled, spikes i hi]
        have a := gives i hi
        have b := Rat.mul_nonneg (Rat.le_of_lt positive) (show 0 ≤ 1 - one i by have := (only i hi).2; grind)
        grind) n hn
      grind
  -- What is left open costs no more than `guess` times it.
  have near : ∀ i ∈ p.nodes, rest i ≤ guess i ∧ -(rest i) ≤ guess i := by
    have zero (i : N) : p.gives film (fun _ => 0) i = 0 := by
      unfold Part.gives Part.leaves
      rw [total_congr (g := fun j => 0 * p.k i j) (fun j _ => by grind), total_scale]; grind
    intro i hi
    have := p.off film high above sure owes rest (fun _ => 0) guess rests (fun j hj => by
      rw [zero]; have := within j hj; have := enough j hj; constructor <;> grind) i hi
    grind
  have rest_most : p.both film rest rest ≤ total p.nodes (fun i => guess i * most i) := by
    refine total_mono (fun i hi => ?_)
    rw [rests i hi]
    have a := near i hi
    have b := within i hi
    -- Both numbers lie between plus and minus their own limit, so their product is no more than the limits'.
    have c := Rat.mul_nonneg (show 0 ≤ guess i - rest i by grind) (show 0 ≤ most i + owes i by grind)
    have d := Rat.mul_nonneg (show 0 ≤ guess i + rest i by grind) (show 0 ≤ most i - owes i by grind)
    grind
  -- What the error costs in the weaker part.
  have cost := p.costs film error takes
  have both : p.both film error error ≤ p.both film error rest := by
    have same : p.both film error rest = total p.nodes (fun i => error i * real p.nodes k error i) :=
      total_congr (fun i hi => by rw [solves i hi, rests i hi])
    rw [same]; exact weaker error
  have error_most : p.both film error error ≤ p.both film rest rest := by
    have h := p.both_most film error rest takes
    have r := p.costs film rest takes
    apply Decidable.byContradiction
    intro over
    have over : p.both film rest rest < p.both film error error := by grind
    have a := Rat.mul_nonneg (show 0 ≤ p.both film error rest - p.both film error error by grind)
      (show 0 ≤ p.both film error rest + p.both film error error by grind)
    have b := Rat.mul_pos (show 0 < p.both film error error by grind) (show 0 < p.both film error error - p.both film rest rest by grind)
    grind
  -- And at the one place.
  have at_n : p.both film error spike = error n := by
    rw [← picks error]; exact total_congr (fun i hi => by rw [spikes i hi])
  have self : p.both film spike spike = spike n := by
    rw [← picks spike]; exact total_congr (fun i hi => by rw [spikes i hi])
  have h := p.both_most film error spike takes
  rw [at_n, self] at h
  have a := Rat.mul_le_mul_of_nonneg_left h (Rat.le_of_lt positive)
  have b := Rat.mul_nonneg cost (show 0 ≤ high n - least * spike n by grind)
  have high_n := above n hn
  have c := Rat.mul_nonneg (Rat.le_of_lt high_n) (show 0 ≤ total p.nodes (fun i => guess i * most i) - p.both film error error by grind)
  grind

/-! ## Which part is weaker

What a cube costs is a mean over it: at each place the slope `x y z` times what the law makes of it, `law`, with weights that are
not below zero. -/

/-- A law that costs at least `least` for each slope makes a cube that does, however the mean is taken. -/
theorem mean_weaker (places : List N) (weight : N → Rat) (positive : ∀ i ∈ places, 0 ≤ weight i) (law : Rat → Rat → Rat → Rat) (least : Rat)
    (each : ∀ x y z, least * (x * x + y * y + z * z) ≤ law x y z) (x y z : N → Rat) :
    least * total places (fun i => weight i * (x i * x i + y i * y i + z i * z i)) ≤ total places (fun i => weight i * law (x i) (y i) (z i)) := by
  rw [← total_scale]
  refine total_mono (fun i hi => ?_)
  have := Rat.mul_nonneg (positive i hi) (show 0 ≤ law (x i) (y i) (z i) - least * (x i * x i + y i * y i + z i * z i) by
    have := each (x i) (y i) (z i); grind)
  grind

end Warm

#print axioms Warm.total_square
#print axioms Warm.total_nonneg
#print axioms Warm.Part.both_mirrors
#print axioms Warm.Part.both_less
#print axioms Warm.Part.costs
#print axioms Warm.Part.both_most
#print axioms Warm.Part.off_weaker
#print axioms Warm.mean_weaker
