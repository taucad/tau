import Laws
/-!
# Laws made from laws

A law that responds can change its shape at a value: nothing below it and a slope above it, or nothing inside a band
and a slope on both sides. Such a law is sound when each piece is and the effort does not drop where they meet. A law
that only resists is sound when it never helps the motion. A law that lands on a bound and comes back slower loses
energy.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

open Classical in
/-- One shape up to `c` and another beyond it. -/
noncomputable def glued (c : K) (f g : K → K) (x : K) : K := if x ≤ c then f x else g x

/-- **Two sound pieces that meet make a sound whole.** The first piece is sound up to `c`, the second from `c` on,
the energies agree at `c`, and the effort at rest does not drop there. -/
theorem glue_sound {c : K} {held1 still1 held2 still2 : K → K}
    (left : ∀ x y, x ≤ c → y ≤ c → held1 x + still1 x * (y - x) ≤ held1 y)
    (right : ∀ x y, c ≤ x → c ≤ y → held2 x + still2 x * (y - x) ≤ held2 y)
    (meet : held1 c = held2 c) (grows : still1 c ≤ still2 c) :
    ∀ x y, glued c held1 held2 x + glued c still1 still2 x * (y - x) ≤ glued c held1 held2 y := by
  intro x y
  unfold glued
  by_cases hx : x ≤ c
  · by_cases hy : y ≤ c
    · simp only [hx, hy, ite_true]; exact left x y hx hy
    · simp only [hx, hy, ite_true, ite_false]
      have a := left x c hx (by grind)
      have a' := left c x (by grind) hx
      have b := right c y (by grind) (by grind)
      have slope : still1 x ≤ still1 c := by
        by_cases e : x = c
        · rw [e]; grind
        · apply Classical.byContradiction
          intro no
          have := OrderedRing.mul_pos (show (0 : K) < still1 x - still1 c by grind) (show (0 : K) < c - x by grind)
          grind
      have := mul_nonneg (show 0 ≤ still2 c - still1 x by grind) (show 0 ≤ y - c by grind)
      grind
  · by_cases hy : y ≤ c
    · simp only [hx, hy, ite_true, ite_false]
      have a := right x c (by grind) (by grind)
      have a' := right c x (by grind) (by grind)
      have b := left c y (by grind) hy
      have slope : still2 c ≤ still2 x := by
        apply Classical.byContradiction
        intro no
        have := OrderedRing.mul_pos (show (0 : K) < still2 c - still2 x by grind) (show (0 : K) < x - c by grind)
        grind
      have := mul_nonneg (show 0 ≤ still2 x - still1 c by grind) (show 0 ≤ c - y by grind)
      grind
    · simp only [hx, hy, ite_false]; exact right x y (by grind) (by grind)

/-- A law that stores with the stiffness `k` beyond `rest` and has no effort at rest before it. It takes no push. -/
noncomputable def One.beyond (k rest c : K) : One K :=
  One.mk (glued rest (fun _ => 0) (fun x => k * (x - rest) * (x - rest) / 2))
    (glued rest (fun _ => 0) (fun x => k * (x - rest)))
    (fun x r => glued rest (fun _ => 0) (fun x => k * (x - rest)) x + c * r)

/-- **A law that takes no push is sound.** -/
theorem beyond_sound {k rest c : K} (hk : 0 ≤ k) (hc : 0 ≤ c) : (One.beyond k rest c).Sound := by
  simp only [One.Sound, One.beyond]
  refine ⟨glue_sound (fun x y _ _ => by grind) (fun x y _ _ => ?_) (by grind) (by grind), fun h r => ?_⟩
  · have := mul_nonneg hk (square_nonneg (y - x)); grind
  · have := mul_nonneg hc (square_nonneg r); grind

/-- A law with no effort at rest inside the band from `lo` to `hi`, and the stiffness `k` on both sides of it. -/
noncomputable def One.band (k lo hi c : K) : One K :=
  One.mk
    (glued lo (fun x => k * (x - lo) * (x - lo) / 2) (glued hi (fun _ => 0) (fun x => k * (x - hi) * (x - hi) / 2)))
    (glued lo (fun x => k * (x - lo)) (glued hi (fun _ => 0) (fun x => k * (x - hi))))
    (fun x r => glued lo (fun x => k * (x - lo)) (glued hi (fun _ => 0) (fun x => k * (x - hi))) x + c * r)

/-- **A law with a band of rest is sound.** -/
theorem band_sound {k lo hi c : K} (hk : 0 ≤ k) (hc : 0 ≤ c) (order : lo ≤ hi) : (One.band k lo hi c).Sound := by
  simp only [One.Sound, One.band]
  have upper := glue_sound (c := hi) (held1 := fun _ => (0 : K)) (still1 := fun _ => (0 : K))
    (held2 := fun x => k * (x - hi) * (x - hi) / 2) (still2 := fun x => k * (x - hi))
    (fun x y _ _ => by grind) (fun x y _ _ => by have := mul_nonneg hk (square_nonneg (y - x)); grind) (by grind)
    (by grind)
  refine ⟨glue_sound (fun x y _ _ => ?_) (fun x y _ _ => upper x y) ?_ ?_, fun h r => ?_⟩
  · have := mul_nonneg hk (square_nonneg (y - x)); grind
  · simp only [glued, order, ite_true]; grind
  · simp only [glued, order, ite_true]; grind
  · have := mul_nonneg hc (square_nonneg r); grind

/-- A law that keeps nothing and resists by a curve of the rate. -/
def One.resists (f : K → K) : One K := One.mk (fun _ => 0) (fun _ => 0) (fun _ r => f r)

/-- **A law that only resists is sound when its curve never helps the motion.** -/
theorem resists_sound {f : K → K} (against : ∀ r, 0 ≤ f r * r) : (One.resists f).Sound := by
  simp only [One.Sound, One.resists]
  exact ⟨fun x y => by grind, fun h r => by have := against r; grind⟩

/-- **Landing loses energy.** What carries `m` arrives at a bound at the rates `r` and leaves at `back` times those
rates the other way. With `back` between nothing and one, the energy it has does not grow. -/
theorem landing_loses {k : Nat} {m back : K} (r : Nat → K) (hm : 0 ≤ m) (lo : 0 ≤ back) (hi : back ≤ 1) :
    (Law.carries m).held k r (fun j => -(back * r j)) ≤ (Law.carries m).held k r r := by
  simp only [Law.held]
  have : dot k (fun j => -(back * r j)) (fun j => -(back * r j)) = (back * back) * dot k r r := by
    unfold dot; rw [← sum_times]; exact sum_same (fun j _ => by grind)
  rw [this]
  have rr := dot_self_nonneg k r
  have a := mul_nonneg (mul_nonneg hm rr) (show 0 ≤ 1 - back by grind)
  have b := mul_nonneg (mul_nonneg (mul_nonneg hm rr) lo) (show 0 ≤ 1 - back by grind)
  grind

/-! ## An effort of several components that is never beyond a most -/

/-- `y` is the point nearest to `z` among those whose size is within `most`: `z` itself when it is, and otherwise as
far out along `z` as `most` allows. It is said without a root. -/
def Nearest (k : Nat) (most : K) (z y : Nat → K) : Prop :=
  dot k y y ≤ most * most ∧ ∃ t, 0 ≤ t ∧ (∀ j, j < k → z j - y j = t * y j) ∧ t * (most * most - dot k y y) = 0

/-- No point within `most` is further out along what `z` is beyond `y`. -/
theorem nearest_is_furthest {k : Nat} {most : K} {z y w : Nat → K} (near : Nearest k most z y)
    (inside : dot k w w ≤ most * most) : sum k (fun j => (z j - y j) * (w j - y j)) ≤ 0 := by
  obtain ⟨within, t, ht, beyond, full⟩ := near
  have e : sum k (fun j => (z j - y j) * (w j - y j)) = t * (dot k w y - dot k y y) := by
    have : sum k (fun j => (z j - y j) * (w j - y j)) = sum k (fun j => t * (w j * y j) + (-t) * (y j * y j)) :=
      sum_same (fun j hj => by rw [beyond j hj]; grind)
    rw [this, sum_add, sum_times, sum_times]; unfold dot; grind
  rw [e]
  by_cases zero : t = 0
  · rw [zero]; grind
  · have tight : dot k y y = most * most := by
      have := cancel_right (x := most * most - dot k y y) (r := t) (by grind) zero
      grind
    have cs := dot_squared k w y
    have yy := dot_self_nonneg k y
    have room := mul_nonneg (show 0 ≤ most * most - dot k w w by grind) yy
    have : dot k w y ≤ dot k y y := by
      by_cases neg : dot k w y ≤ 0
      · grind
      · exact le_of_squares yy (by rw [tight] at cs room ⊢; grind)
    have := mul_nonneg ht (show 0 ≤ dot k y y - dot k w y by grind)
    grind

/-- Two nearest points never part against the way that what they are nearest to parts. -/
theorem nearest_grows {k : Nat} {most : K} {z z' y y' : Nat → K} (a : Nearest k most z y) (b : Nearest k most z' y') :
    0 ≤ sum k (fun j => (y' j - y j) * (z' j - z j)) := by
  have one := nearest_is_furthest a b.1
  have two := nearest_is_furthest b a.1
  have sq := sum_nonneg (n := k) (f := fun j => (y' j - y j) * (y' j - y j)) (fun j _ => square_nonneg _)
  have : sum k (fun j => (y' j - y j) * (z' j - z j))
      = (-1) * sum k (fun j => (z j - y j) * (y' j - y j)) + (-1) * sum k (fun j => (z' j - y' j) * (y j - y' j))
        + sum k (fun j => (y' j - y j) * (y' j - y j)) := by
    rw [← sum_times, ← sum_times, ← sum_add, ← sum_add]
    exact sum_same (fun j _ => by grind)
  grind

/-- A law of `k` components with the stiffness `s`, the resistance `c` and no effort of a size beyond `most`. `i` is one
over `s`, and `held z` is the point nearest to `z` within `most`. -/
def Law.heldWithin (k : Nat) (s i c : K) (held : (Nat → K) → Nat → K) : Law K :=
  .responds (fun x => dot k (held (fun j => s * x j)) x - i * dot k (held (fun j => s * x j)) (held (fun j => s * x j)) / 2)
    (fun x => held (fun j => s * x j)) (fun x r => held (fun j => s * x j + c * r j))

/-- **A law of several components that answers up to a most is sound.** -/
theorem heldWithin_sound {k : Nat} {s i c most : K} {held : (Nat → K) → Nat → K} (near : ∀ z, Nearest k most z (held z))
    (hs : 0 < s) (inv : s * i = 1) (hc : 0 ≤ c) : (Law.heldWithin k s i c held).Sound k := by
  have hi : 0 < i := by
    apply Classical.byContradiction
    intro no
    have := mul_nonneg (show 0 ≤ s by grind) (show 0 ≤ -i by grind)
    have := OrderedRing.zero_lt_one (R := K)
    grind
  constructor
  · intro x y
    have far := nearest_is_furthest (near (fun j => s * y j)) (near (fun j => s * x j)).1
    simp only
    generalize held (fun j => s * x j) = p at far ⊢
    generalize held (fun j => s * y j) = q at far ⊢
    have sq := sum_nonneg (n := k) (f := fun j => (p j - q j) * (p j - q j)) (fun j _ => square_nonneg _)
    have e1 : sum k (fun j => p j * (y j - x j)) = dot k p y + (-1) * dot k p x := by
      unfold dot; rw [← sum_times, ← sum_add]; exact sum_same (fun j _ => by grind)
    have e2 : sum k (fun j => (s * y j - q j) * (p j - q j))
        = s * dot k p y + (-s) * dot k q y + (-1) * dot k q p + dot k q q := by
      unfold dot; rw [← sum_times, ← sum_times, ← sum_times, ← sum_add, ← sum_add, ← sum_add]
      exact sum_same (fun j _ => by grind)
    have e3 : sum k (fun j => (p j - q j) * (p j - q j)) = dot k p p + (-2) * dot k q p + dot k q q := by
      unfold dot; rw [← sum_times, ← sum_add, ← sum_add]; exact sum_same (fun j _ => by grind)
    rw [e2] at far; rw [e3] at sq; rw [e1]
    have key := mul_nonneg (show 0 ≤ i by grind)
      (show 0 ≤ s * dot k q y - s * dot k p y + dot k q p - dot k q q by grind)
    have key2 := mul_nonneg (show 0 ≤ i by grind) sq
    have a : i * (s * dot k q y) = dot k q y := by grind
    have b : i * (s * dot k p y) = dot k p y := by grind
    grind
  · intro h r
    simp only
    have grows := nearest_grows (near (fun j => s * h j)) (near (fun j => s * h j + c * r j))
    have e : sum k (fun j => (held (fun j => s * h j + c * r j) j - held (fun j => s * h j) j) * (s * h j + c * r j - s * h j))
        = c * sum k (fun j => (held (fun j => s * h j + c * r j) j - held (fun j => s * h j) j) * r j) := by
      rw [← sum_times]; exact sum_same (fun j _ => by grind)
    rw [e] at grows
    by_cases none : c = 0
    · subst none
      exact sum_nonneg (fun j _ => by
        have : (fun j => s * h j + 0 * r j) = fun j => s * h j := funext (fun j => by grind)
        rw [this]; grind)
    apply Classical.byContradiction
    intro no
    have := OrderedRing.mul_pos (show 0 < c by grind) (show (0 : K) < -sum k (fun j => (held (fun j => s * h j + c * r j) j - held (fun j => s * h j) j) * r j) by grind)
    grind

/-- **A thing cut in two runs gives way as the whole did.** Two runs that carry the same effort `t`, each as many
times stiffer than the whole as it is shorter, together give way by the effort over the stiffness of the whole. -/
theorem runs_in_series {k length one two x1 x2 t : K} (h1 : one ≠ 0) (h2 : two ≠ 0) (hl : length ≠ 0)
    (all : one + two = length) (a : t = k * length / one * x1) (b : t = k * length / two * x2) : t = k * (x1 + x2) := by
  have a' : t * one = k * length * x1 := by rw [a]; grind
  have b' : t * two = k * length * x2 := by rw [b]; grind
  have : (t - k * (x1 + x2)) * length = 0 := by
    have : t * length = t * one + t * two := by rw [← all]; grind
    grind
  have := cancel_right this hl
  grind

#print axioms Phys.glue_sound
#print axioms Phys.beyond_sound
#print axioms Phys.band_sound
#print axioms Phys.resists_sound
#print axioms Phys.landing_loses
#print axioms Phys.nearest_is_furthest
#print axioms Phys.nearest_grows
#print axioms Phys.heldWithin_sound
#print axioms Phys.runs_in_series
end Phys
