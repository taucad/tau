import Laws
/-!
# One motion

Where things are and how fast they move may leave a model more than one set of efforts: a thing held at four places does
not say how its weight is shared. It never leaves more than one motion. Of two answers to the same model at the same
moment, every element that carries has the same second rates in both.

The reason is that no law lets its efforts fall as its second rates grow.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

/-- One component of a bound does not let its effort fall as its second rate grows. -/
theorem bounded_monotone {lo hi : Option K} {h r a a' e e' : K} (x : Bounded lo hi h r a e) (y : Bounded lo hi h r a' e') :
    0 ≤ (e - e') * (a - a') := by
  obtain ⟨xl, xh, xe, xf, xr, xa⟩ := x
  obtain ⟨yl, yh, ye, yf, yr, ya⟩ := y
  by_cases z : r = 0
  · have xa := xa z
    have ya := ya z
    by_cases atlo : ∃ v, lo = some v ∧ h = v
    · obtain ⟨v, lv, hv⟩ := atlo
      have a1 := ((xl v lv).2 hv).2 z
      have a2 := ((yl v lv).2 hv).2 z
      by_cases athi : ∃ w, hi = some w ∧ h = w
      · obtain ⟨w, hw, hhw⟩ := athi
        have b1 := ((xh w hw).2 hhw).2 z
        have b2 := ((yh w hw).2 hhw).2 z
        have : a = a' := by grind
        rw [this]; grind
      · have free : ∀ w, hi = some w → h < w := fun w hw => by
          have := (xh w hw).1
          have : h ≠ w := fun e => athi ⟨w, hw, e⟩
          grind
        have e1 := xe free
        have e2 := ye free
        have p := mul_nonneg (show 0 ≤ -e by grind) a2
        have q := mul_nonneg (show 0 ≤ -e' by grind) a1
        grind
    · have free : ∀ v, lo = some v → v < h := fun v lv => by
        have := (xl v lv).1
        have : h ≠ v := fun e => atlo ⟨v, lv, e⟩
        grind
      have e1 := xf free
      have e2 := yf free
      by_cases athi : ∃ w, hi = some w ∧ h = w
      · obtain ⟨w, hw, hhw⟩ := athi
        have b1 := ((xh w hw).2 hhw).2 z
        have b2 := ((yh w hw).2 hhw).2 z
        have p := mul_nonneg e1 (show 0 ≤ -a' by grind)
        have q := mul_nonneg e2 (show 0 ≤ -a by grind)
        grind
      · have free' : ∀ w, hi = some w → h < w := fun w hw => by
          have := (xh w hw).1
          have : h ≠ w := fun e => athi ⟨w, hw, e⟩
          grind
        have := xe free'
        have := ye free'
        have : e = e' := by grind
        rw [this]; grind
  · have := cancel_right xr z
    have := cancel_right yr z
    have : e = e' := by grind
    rw [this]; grind

/-- The product of two differences, added up, in four parts. -/
theorem dot_differences (k : Nat) (e e' a a' : Nat → K) :
    sum k (fun j => (e j - e' j) * (a j - a' j)) = dot k e a + (-1) * dot k e a' + (-1) * dot k e' a + dot k e' a' := by
  unfold dot
  rw [← sum_times, ← sum_times, ← sum_add, ← sum_add, ← sum_add]
  exact sum_same (fun j _ => by grind)

/-- Of two answers of a law that rubs while something moves, the efforts are the same. -/
theorem rubs_moving_single {k : Nat} {most : K} {h r a a' e e' : Nat → K} (x : (Law.rubs most).admits k h r a e)
    (y : (Law.rubs most).admits k h r a' e') {c : Nat} (hc : c < k) (moves : r c ≠ 0) : ∀ j, j < k → e j = e' j := by
  have rr := dot_self_nonneg k r
  have pos : dot k r r ≠ 0 := by
    intro zero
    have := sum_each_zero (f := fun j => r j * r j) (fun j _ => square_nonneg (r j)) zero c hc
    exact moves (by
      apply Classical.byContradiction
      intro no
      exact no (cancel_right this no))
  have same : dot k e r = dot k e' r := eq_of_squares x.2.1 y.2.1 (by rw [x.2.2.1, y.2.2.1])
  intro j hj
  have one := rubs_along x j hj
  have two := rubs_along y j hj
  have : (e j - e' j) * dot k r r = 0 := by rw [same] at one; grind
  have := cancel_right this pos
  grind

/-- **No law lets its efforts fall as its second rates grow.** Of two answers of one well formed law at the same
values and rates, the differences of the efforts times the differences of the second rates add up to no less than
nothing. -/
theorem law_monotone {k : Nat} {law : Law K} (s : law.Sound k) {h r a a' e e' : Nat → K} (x : law.admits k h r a e)
    (y : law.admits k h r a' e') : 0 ≤ sum k (fun j => (e j - e' j) * (a j - a' j)) := by
  have same_gives : (∀ j, j < k → e j = e' j) → 0 ≤ sum k (fun j => (e j - e' j) * (a j - a' j)) := fun eq => by
    rw [sum_zero (fun j hj => by rw [eq j hj]; grind)]; grind
  cases law with
  | responds held still answer => exact same_gives (fun j hj => by rw [x j hj, y j hj])
  | passes w => exact same_gives (fun j hj => by rw [x j hj, y j hj])
  | gives u => exact same_gives (fun j hj => by rw [x j hj, y j hj])
  | carries m =>
    simp only [Law.Sound] at s
    exact sum_nonneg (fun j hj => by
      have := mul_nonneg s (square_nonneg (a j - a' j))
      rw [x j hj, y j hj]; grind)
  | bounds lo hi => exact sum_nonneg (fun j hj => bounded_monotone (x j hj) (y j hj))
  | sets g dg ddg =>
    rw [sum_zero (fun j hj => by rw [(x j hj).2.2, (y j hj).2.2]; grind)]; grind
  | rubs most =>
    simp only [Law.Sound] at s
    by_cases z : ∀ j, j < k → r j = 0
    · obtain ⟨p1, q1⟩ := x.2.2.2 z
      obtain ⟨p2, q2⟩ := y.2.2.2 z
      have aa := dot_self_nonneg k a
      have aa' := dot_self_nonneg k a'
      have c1 := dot_squared k e a'
      have c2 := dot_squared k e' a
      have r1 := mul_nonneg (show 0 ≤ most * most - dot k e e by have := x.1; grind) aa'
      have r2 := mul_nonneg (show 0 ≤ most * most - dot k e' e' by have := y.1; grind) aa
      have cross1 : dot k e a' ≤ dot k e' a' := le_of_squares p2 (by grind)
      have cross2 : dot k e' a ≤ dot k e a := le_of_squares p1 (by grind)
      rw [dot_differences]
      grind
    · have : ∃ c, c < k ∧ r c ≠ 0 := by
        apply Classical.byContradiction
        intro no
        exact z (fun j hj => Classical.byContradiction (fun ne => no ⟨j, hj, ne⟩))
      obtain ⟨c, hc, moves⟩ := this
      exact same_gives (rubs_moving_single x y hc moves)

/-- **A model has one motion.** Take two answers to the same model at the same moment: geometry sees the same, the
coordinates move at the same speeds, and the same elements have let go. Then for every element, the differences of
the two sets of efforts times the differences of the two sets of second rates add up to nothing. -/
theorem answers_agree {n : Nat} {model : List (Element K G)} {μ ν : Moment K G} (sound : ∀ el ∈ model, el.law.Sound el.k)
    (see : ν.see = μ.see) (v : ν.v = μ.v) (gone : ν.gone = μ.gone) (s : Solves n model μ) (t : Solves n model ν) :
    ∀ el ∈ model, sum el.k (fun j => (el.e μ j - el.e ν j) * (el.a n μ j - el.a n ν j)) = 0 := by
  have gap : ∀ (el : Element K G) (j : Nat),
      el.a n μ j - el.a n ν j = (el.measure j).rate n μ.see (fun i => μ.acc i - ν.acc i) := by
    intro el j
    simp only [Element.a, Measure.gain, Measure.rate, see]
    have : sum n (fun i => (el.measure j).row μ.see i * (μ.acc i - ν.acc i))
        = sum n (fun i => (el.measure j).row μ.see i * μ.acc i)
          + (-1) * sum n (fun i => (el.measure j).row μ.see i * ν.acc i) := by
      rw [← sum_times, ← sum_add]
      exact sum_same (fun i _ => by grind)
    rw [this]; grind
  have one := virtual_work n model μ s.2 (fun i => μ.acc i - ν.acc i)
  have two := virtual_work n model ν t.2 (fun i => μ.acc i - ν.acc i)
  rw [see] at two
  have all : total model (fun el => sum el.k (fun j => (el.e μ j - el.e ν j) * (el.a n μ j - el.a n ν j))) = 0 := by
    have : total model (fun el => sum el.k (fun j => (el.e μ j - el.e ν j) * (el.a n μ j - el.a n ν j)))
        = total model (fun el => dot el.k (el.e μ) (fun j => (el.measure j).rate n μ.see (fun i => μ.acc i - ν.acc i))
            + (-1) * dot el.k (el.e ν) (fun j => (el.measure j).rate n μ.see (fun i => μ.acc i - ν.acc i))) :=
      total_same (fun el _ => by
        unfold dot
        rw [← sum_times, ← sum_add]
        exact sum_same (fun j _ => by rw [gap el j]; grind))
    rw [this, total_add, total_times, one, two]; grind
  refine total_each_zero (fun el m => ?_) all
  have kx := s.1 el m
  have ky := t.1 el m
  unfold Element.Kept at kx ky
  rw [show el.off ν = el.off μ by unfold Element.off; rw [gone]] at ky
  by_cases g : el.off μ = true
  · simp only [g, ite_true] at kx ky
    rw [sum_zero (fun j hj => by rw [kx j hj, ky j hj]; grind)]; grind
  · simp only [g] at kx ky
    have same_h : el.h ν = el.h μ := by unfold Element.h; rw [see]
    have same_r : el.r n ν = el.r n μ := by unfold Element.r; rw [see, v]
    rw [same_h, same_r] at ky
    exact law_monotone (sound el m) kx.1 ky.1

/-- **Whatever carries moves one way.** In two answers to the same model at the same moment, an element that carries
more than nothing and has not let go has the same second rates, and so the same efforts. -/
theorem motion_is_one {n : Nat} {model : List (Element K G)} {μ ν : Moment K G} (sound : ∀ el ∈ model, el.law.Sound el.k)
    (see : ν.see = μ.see) (v : ν.v = μ.v) (gone : ν.gone = μ.gone) (s : Solves n model μ) (t : Solves n model ν)
    {el : Element K G} (m : el ∈ model) {mass : K} (carries : el.law = .carries mass) (some : 0 < mass)
    (here : el.off μ = false) : ∀ j, j < el.k → el.a n μ j = el.a n ν j ∧ el.e μ j = el.e ν j := by
  have zero := answers_agree sound see v gone s t el m
  have kx := s.1 el m
  have ky := t.1 el m
  unfold Element.Kept at kx ky
  rw [show el.off ν = el.off μ by unfold Element.off; rw [gone]] at ky
  simp only [here, carries, Law.admits] at kx ky
  have ex := kx.1
  have ey := ky.1
  have squares : sum el.k (fun j => (el.a n μ j - el.a n ν j) * (el.a n μ j - el.a n ν j)) = 0 := by
    have : sum el.k (fun j => (el.e μ j - el.e ν j) * (el.a n μ j - el.a n ν j))
        = mass * sum el.k (fun j => (el.a n μ j - el.a n ν j) * (el.a n μ j - el.a n ν j)) := by
      rw [← sum_times]
      exact sum_same (fun j hj => by rw [ex j hj, ey j hj]; grind)
    rw [this] at zero
    have z' : sum el.k (fun j => (el.a n μ j - el.a n ν j) * (el.a n μ j - el.a n ν j)) * mass = 0 := by grind
    exact cancel_right z' (by grind)
  intro j hj
  have sq := sum_each_zero (fun j _ => square_nonneg _) squares j hj
  have same : el.a n μ j = el.a n ν j := by
    by_cases d : el.a n μ j - el.a n ν j = 0
    · grind
    · have := cancel_right sq d
      grind
  exact ⟨same, by rw [ex j hj, ey j hj, same]⟩

#print axioms Phys.bounded_monotone
#print axioms Phys.dot_differences
#print axioms Phys.rubs_moving_single
#print axioms Phys.law_monotone
#print axioms Phys.answers_agree
#print axioms Phys.motion_is_one
end Phys
