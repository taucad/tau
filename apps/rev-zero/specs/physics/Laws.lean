import Balance
/-!
# What each law is

Every law has an answer wherever its measures can be, the laws that should have one answer have exactly one, the
energy that a law keeps is the one whose rate its account names, and a law that rubs works as hard against the
motion as any efforts within its bound can. Then the laws of one component that the everyday words need most: a
linear one, and one that answers up to a most.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

theorem sum_one (f : Nat → K) : sum 1 f = f 0 := by simp only [sum]; grind
theorem dot_one (x y : Nat → K) : dot 1 x y = x 0 * y 0 := sum_one _

/-- The square of a difference of two scaled lists, added up. -/
theorem dot_expand (k : Nat) (s t : K) (x y : Nat → K) :
    sum k (fun j => (s * x j - t * y j) * (s * x j - t * y j))
      = s * s * dot k x x + (-(2 * s * t)) * dot k x y + t * t * dot k y y := by
  unfold dot
  rw [← sum_times, ← sum_times, ← sum_times, ← sum_add, ← sum_add]
  exact sum_same (fun j _ => by grind)

/-- Where the measures of a law can be and how they can move: within its bounds and not through them, or where the
outside puts them. -/
def Law.Reach (k : Nat) : Law K → (h r a : Nat → K) → Prop
  | .bounds lo hi, h, r, a => ∀ j, j < k →
      (∀ x, lo = some x → x ≤ h j ∧ (h j = x → 0 ≤ r j ∧ (r j = 0 → 0 ≤ a j))) ∧
      (∀ y, hi = some y → h j ≤ y ∧ (h j = y → r j ≤ 0 ∧ (r j = 0 → a j ≤ 0)))
  | .sets g dg ddg, h, r, a => ∀ j, j < k → h j = g j ∧ r j = dg j ∧ a j = ddg j
  | _, _, _, _ => True

theorem size_sq (x : K) : size x * size x = x * x := by unfold size; split <;> grind

/-- **With one component, a law that rubs is the plain one:** an effort within `most`, against the motion, or
against the motion about to begin. -/
theorem rubs_one {most : K} (hm : 0 ≤ most) (h r a e : Nat → K) :
    (Law.rubs most).admits 1 h r a e ↔
      (-most ≤ e 0 ∧ e 0 ≤ most ∧ e 0 * r 0 = most * size (r 0) ∧ (r 0 = 0 → e 0 * a 0 = most * size (a 0))) := by
  simp only [Law.admits, dot_one]
  have sr := size_nonneg (r 0)
  have sa := size_nonneg (a 0)
  have qr := size_sq (r 0)
  have qa := size_sq (a 0)
  constructor
  · intro ⟨p, q, s, t⟩
    have up := le_of_squares hm (show e 0 * e 0 ≤ most * most by grind)
    have down := le_of_squares hm (show (-e 0) * (-e 0) ≤ most * most by grind)
    refine ⟨by grind, up, eq_of_squares q (mul_nonneg hm sr) (by grind), fun z => ?_⟩
    have := t (fun j hj => by have : j = 0 := by omega
                              subst this; exact z)
    exact eq_of_squares this.1 (mul_nonneg hm sa) (by grind)
  · intro ⟨p, q, s, t⟩
    have room := mul_nonneg (show 0 ≤ most - e 0 by grind) (show 0 ≤ most + e 0 by grind)
    have w := mul_nonneg hm sr
    refine ⟨by grind, by grind, ?_, fun z => ?_⟩
    · have : (e 0 * r 0) * (e 0 * r 0) = (most * size (r 0)) * (most * size (r 0)) := by rw [s]
      grind
    · have z0 := t (z 0 (by omega))
      have w' := mul_nonneg hm sa
      refine ⟨by grind, ?_⟩
      have : (e 0 * a 0) * (e 0 * a 0) = (most * size (a 0)) * (most * size (a 0)) := by rw [z0]
      grind

/-- **No law is ever stuck.** Wherever its measures can be, a well formed law has efforts to answer with. For a law
that rubs this is shown for one component: with more, the answer lies along the motion and needs a root, which the
real numbers have and an ordered field need not. -/
theorem law_total {k : Nat} {law : Law K} (s : law.Sound k) (h r a : Nat → K) (reach : law.Reach k h r a)
    (single : ∀ most, law = .rubs most → k = 1) : ∃ e, law.admits k h r a e := by
  cases law with
  | responds held still answer => exact ⟨answer h r, fun _ _ => rfl⟩
  | carries m => exact ⟨fun j => m * a j, fun _ _ => rfl⟩
  | rubs most =>
    have one := single most rfl
    subst one
    simp only [Law.Sound] at s
    by_cases z : r 0 = 0
    · by_cases c : 0 ≤ a 0
      · refine ⟨fun _ => most, (rubs_one s h r a _).2 ?_⟩
        simp only [size, c, z, ite_true]; grind
      · refine ⟨fun _ => -most, (rubs_one s h r a _).2 ?_⟩
        simp only [size, c, z]; grind
    · by_cases c : 0 ≤ r 0
      · refine ⟨fun _ => most, (rubs_one s h r a _).2 ?_⟩
        simp only [size, c, ite_true]; grind
      · refine ⟨fun _ => -most, (rubs_one s h r a _).2 ?_⟩
        simp only [size, c]; grind
  | bounds lo hi =>
    simp only [Law.Reach] at reach
    refine ⟨fun _ => 0, fun j hj => ?_⟩
    have := reach j hj
    simp only [Bounded]
    grind
  | passes w => exact ⟨fun j => sum k (fun i => w j i * r i), fun _ _ => rfl⟩
  | gives u => exact ⟨fun j => -u j, fun _ _ => rfl⟩
  | sets g dg ddg => exact ⟨fun _ => 0, reach⟩

/-- Whether a law has one answer and no more. -/
def Law.Single : Law K → Prop
  | .responds _ _ _ => True
  | .carries _ => True
  | .passes _ => True
  | .gives _ => True
  | _ => False

/-- **A law that responds, carries, passes or gives has exactly one answer.** The others leave it to the rest of the
model. -/
theorem law_single {k : Nat} {law : Law K} (one : law.Single) {h r a e e' : Nat → K} (x : law.admits k h r a e)
    (y : law.admits k h r a e') : ∀ j, j < k → e j = e' j := by
  intro j hj
  cases law <;> simp only [Law.Single, Law.admits] at * <;> rw [x j hj, y j hj]

/-- **A law that rubs works as hard against the motion as any efforts within its bound can.** -/
theorem rubs_most {k : Nat} {most : K} {h r a e : Nat → K} (ok : (Law.rubs most).admits k h r a e) {f : Nat → K}
    (inside : dot k f f ≤ most * most) : dot k f r ≤ dot k e r := by
  have cs := dot_squared k f r
  have rr := dot_self_nonneg k r
  have := mul_nonneg (show 0 ≤ most * most - dot k f f by grind) rr
  exact le_of_squares ok.2.1 (by rw [ok.2.2.1]; grind)

/-- **The efforts of a law that rubs lie along the motion:** each effort times the square of the speed is the power
times its own rate. -/
theorem rubs_along {k : Nat} {most : K} {h r a e : Nat → K} (ok : (Law.rubs most).admits k h r a e) :
    ∀ j, j < k → dot k r r * e j = dot k e r * r j := by
  have rr := dot_self_nonneg k r
  have ee := dot_self_nonneg k e
  have cs := dot_squared k e r
  have room := mul_nonneg (show 0 ≤ most * most - dot k e e by have := ok.1; grind) rr
  have eq := ok.2.2.1
  have tight : dot k e e * dot k r r = dot k e r * dot k e r := by grind
  have expand := dot_expand k (dot k r r) (dot k e r) e r
  have zero : sum k (fun j => (dot k r r * e j - dot k e r * r j) * (dot k r r * e j - dot k e r * r j)) = 0 := by
    rw [expand]
    have : dot k r r * dot k r r * dot k e e = dot k r r * (dot k e r * dot k e r) := by rw [← tight]; grind
    rw [this]; grind
  intro j hj
  have each := sum_each_zero (fun j _ => square_nonneg _) zero j hj
  have : dot k r r * e j - dot k e r * r j = 0 := by
    apply Classical.byContradiction
    intro no
    have := cancel_right each no
    exact no this
  grind

/-- **What a responding law keeps is its energy.** Over any change `d` of its measures, the energy grows by no less
than the efforts at rest before times `d`, and by no more than the efforts at rest after times `d`. -/
theorem responds_keeps {k : Nat} {held : (Nat → K) → K} {still : (Nat → K) → Nat → K}
    {answer : (Nat → K) → (Nat → K) → Nat → K} (s : (Law.responds held still answer).Sound k) (h d : Nat → K) :
    dot k (still h) d ≤ held (fun j => h j + d j) - held h ∧
      held (fun j => h j + d j) - held h ≤ dot k (still (fun j => h j + d j)) d := by
  have one := s.1 h (fun j => h j + d j)
  have two := s.1 (fun j => h j + d j) h
  have e1 : sum k (fun j => still h j * (h j + d j - h j)) = dot k (still h) d :=
    sum_same (fun j _ => by grind)
  have e2 : sum k (fun j => still (fun j => h j + d j) j * (h j - (h j + d j)))
      = (-1) * dot k (still (fun j => h j + d j)) d := by
    unfold dot; rw [← sum_times]; exact sum_same (fun j _ => by grind)
  rw [e1] at one
  rw [e2] at two
  constructor <;> grind

/-- **What a carrying law keeps is its energy,** exactly: after a time `t` at the second rates `a` the energy has
grown by `t` times what the account names, and by a part with `t * t` that vanishes faster. -/
theorem carries_keeps (k : Nat) (m t : K) (r a : Nat → K) :
    (Law.carries m).held k r (fun j => r j + t * a j) - (Law.carries m).held k r r
      = t * (Law.carries m).keeps k r r a + t * t * (m * dot k a a / 2) := by
  simp only [Law.held, Law.keeps]
  have : dot k (fun j => r j + t * a j) (fun j => r j + t * a j) = dot k r r + (2 * t) * dot k a r + (t * t) * dot k a a := by
    unfold dot
    rw [← sum_times, ← sum_times, ← sum_add, ← sum_add]
    exact sum_same (fun j _ => by grind)
  rw [this]; grind

/-! ## Laws of one component -/

/-- A responding law of one component: its energy, its effort at rest and its answer. -/
structure One (K : Type) where
  held : K → K
  still : K → K
  answer : K → K → K

/-- When it is well formed: `still` is a slope of `held` everywhere, and the rest of the answer never helps the
motion. -/
@[reducible] def One.Sound (o : One K) : Prop :=
  (∀ x y, o.held x + o.still x * (y - x) ≤ o.held y) ∧ (∀ h r, 0 ≤ (o.answer h r - o.still h) * r)

/-- It as a law. -/
def One.law (o : One K) : Law K :=
  .responds (fun x => o.held (x 0)) (fun x _ => o.still (x 0)) (fun x r _ => o.answer (x 0) (r 0))

theorem one_admits (o : One K) (h r a e : Nat → K) : o.law.admits 1 h r a e ↔ e 0 = o.answer (h 0) (r 0) := by
  simp only [One.law, Law.admits]
  constructor
  · intro x; exact x 0 (by omega)
  · intro x j hj
    have : j = 0 := by omega
    subst this; exact x

/-- **A law of one component that is well formed is a well formed law.** -/
theorem one_sound {o : One K} (s : o.Sound) : o.law.Sound 1 := by
  simp only [One.law, Law.Sound, sum_one]
  exact ⟨fun x y => s.1 (x 0) (y 0), fun h r => s.2 (h 0) (r 0)⟩

/-- A law that stores with the stiffness `k` about `rest` and resists with `c`. -/
def One.linear (k rest c : K) : One K :=
  One.mk (fun x => k * (x - rest) * (x - rest) / 2) (fun x => k * (x - rest)) (fun x r => k * (x - rest) + c * r)

/-- **A linear law is sound when its stiffness and its resistance are not below nothing.** -/
theorem linear_sound {k rest c : K} (hk : 0 ≤ k) (hc : 0 ≤ c) : (One.linear k rest c).Sound := by
  constructor
  · intro x y
    simp only [One.linear]
    have := mul_nonneg hk (square_nonneg (y - x))
    grind
  · intro h r
    simp only [One.linear]
    have := mul_nonneg hc (square_nonneg r)
    grind

/-- Why the condition is needed: a stiffness below nothing gives energy for nothing. -/
theorem negative_stiffness_is_unsound : ¬ (One.linear (-1 : Rat) 0 0).Sound := by
  intro s
  have := s.1 0 1
  simp only [One.linear] at this
  grind

open Classical in
/-- A number kept between `-most` and `most`. -/
noncomputable def clamp (most x : K) : K := if x < -most then -most else if most < x then most else x

theorem clamp_grows {most x y : K} (hm : 0 ≤ most) (h : x ≤ y) : clamp most x ≤ clamp most y := by
  unfold clamp; split <;> split <;> grind

open Classical in
/-- The energy behind an effort that is `x` up to `most` and no more beyond: a square in the middle, a straight line
outside. -/
noncomputable def capped (most x : K) : K :=
  if x < -most then -(most * x) - most * most / 2 else if most < x then most * x - most * most / 2 else x * x / 2

/-- The clamped number is the slope of that energy, everywhere. -/
theorem capped_slope {most : K} (hm : 0 ≤ most) (a b : K) : capped most a + clamp most a * (b - a) ≤ capped most b := by
  have s1 := square_nonneg (b - a)
  have s2 := square_nonneg (most - a)
  have s3 := square_nonneg (most + a)
  have s4 := square_nonneg (b - most)
  have s5 := square_nonneg (b + most)
  unfold capped clamp
  by_cases a1 : a < -most
  · by_cases b1 : b < -most
    · simp only [a1, b1, ite_true]; grind
    · by_cases b2 : most < b
      · have := mul_nonneg hm (show 0 ≤ b by grind)
        simp only [a1, b1, b2, ite_true, ite_false]; grind
      · simp only [a1, b1, b2, ite_true, ite_false]; grind
  · by_cases a2 : most < a
    · by_cases b1 : b < -most
      · have := mul_nonneg hm (show 0 ≤ -b by grind)
        simp only [a1, a2, b1, ite_true, ite_false]; grind
      · by_cases b2 : most < b
        · simp only [a1, a2, b1, b2, ite_true, ite_false]; grind
        · simp only [a1, a2, b1, b2, ite_true, ite_false]; grind
    · by_cases b1 : b < -most
      · have := mul_nonneg (show 0 ≤ most + a by grind) (show 0 ≤ -most - b by grind)
        simp only [a1, a2, b1, ite_true, ite_false]; grind
      · by_cases b2 : most < b
        · have := mul_nonneg (show 0 ≤ most - a by grind) (show 0 ≤ b - most by grind)
          simp only [a1, a2, b1, b2, ite_true, ite_false]; grind
        · simp only [a1, a2, b1, b2, ite_false]; grind

/-- A law that stores with the stiffness `k` about `rest` and resists with `c`, and whose effort is never beyond
`most`. `j` is one over `k`. -/
noncomputable def One.upTo (k j rest c most : K) : One K :=
  One.mk (fun x => j * capped most (k * (x - rest))) (fun x => clamp most (k * (x - rest)))
    (fun x r => clamp most (k * (x - rest) + c * r))

/-- **A law that answers up to a most is sound.** It keeps the energy `capped`, and what the limit cuts off is lost and
never gained. -/
theorem upTo_sound {k j rest c most : K} (hj : 0 ≤ j) (inv : k * j = 1) (hc : 0 ≤ c) (hm : 0 ≤ most) :
    (One.upTo k j rest c most).Sound := by
  constructor
  · intro x y
    simp only [One.upTo]
    have slope := capped_slope hm (k * (x - rest)) (k * (y - rest))
    have scaled := OrderedRing.mul_le_mul_of_nonneg_left slope hj
    have : y - x = j * (k * (y - rest) - k * (x - rest)) := by
      have : y - x = (k * j) * (y - x) := by rw [inv]; grind
      grind
    rw [this]
    grind
  · intro h r
    simp only [One.upTo]
    by_cases c0 : 0 ≤ r
    · have up := clamp_grows hm (show k * (h - rest) ≤ k * (h - rest) + c * r by have := mul_nonneg hc c0; grind)
      have := mul_nonneg (show 0 ≤ clamp most (k * (h - rest) + c * r) - clamp most (k * (h - rest)) by grind) c0
      grind
    · have down := clamp_grows hm (show k * (h - rest) + c * r ≤ k * (h - rest) by
        have := mul_nonneg hc (show 0 ≤ -r by grind); grind)
      have := mul_nonneg (show 0 ≤ clamp most (k * (h - rest)) - clamp most (k * (h - rest) + c * r) by grind)
        (show 0 ≤ -r by grind)
      grind

/-- A lift that a thing has below a level and loses on the way up through it: `lift` below, nothing above, and in
between the share of the height `high` that is still below. `j` is one over `lift / high`. -/
noncomputable def One.afloat (lift high j level : K) : One K :=
  let u := One.upTo (lift / high) j level 0 (lift / 2)
  One.mk (fun x => u.held x - lift / 2 * x) (fun x => u.still x - lift / 2) (fun x r => u.answer x r - lift / 2)

theorem afloat_sound {lift high j level : K} (hj : 0 ≤ j) (inv : lift / high * j = 1) (hl : 0 ≤ lift) :
    (One.afloat lift high j level).Sound := by
  have s := upTo_sound (rest := level) (c := 0) (most := lift / 2) hj inv (by grind) (by grind)
  refine ⟨fun x y => ?_, fun h r => ?_⟩
  · have := s.1 x y; simp only [One.afloat]; grind
  · have := s.2 h r; simp only [One.afloat]; grind

/-- Such a law exists: with a stiffness of 2, a resistance of 1 and a most of 3. -/
theorem upTo_exists : (One.upTo (2 : Rat) (1 / 2) 0 1 3).Sound :=
  upTo_sound (by grind) (by grind) (by grind) (by grind)


#print axioms Phys.sum_one
#print axioms Phys.dot_one
#print axioms Phys.dot_expand
#print axioms Phys.size_sq
#print axioms Phys.rubs_one
#print axioms Phys.law_total
#print axioms Phys.law_single
#print axioms Phys.rubs_most
#print axioms Phys.rubs_along
#print axioms Phys.responds_keeps
#print axioms Phys.carries_keeps
#print axioms Phys.one_admits
#print axioms Phys.one_sound
#print axioms Phys.linear_sound
#print axioms Phys.negative_stiffness_is_unsound
#print axioms Phys.clamp_grows
#print axioms Phys.capped_slope
#print axioms Phys.upTo_sound
#print axioms Phys.afloat_sound
#print axioms Phys.upTo_exists
end Phys
