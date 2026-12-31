import Core
/-!
# No energy from nothing

At any moment at which a model is solved, the power that comes in from outside is the rate at which the model's energy
grows plus what it turns into heat, and what it turns into heat is never less than nothing. This holds for any
measures and any number of coordinates, elements and components, because the efforts cancel at every coordinate.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

theorem dot_add_left (k : Nat) (x y z : Nat → K) : dot k (fun j => x j + y j) z = dot k x z + dot k y z := by
  unfold dot; rw [← sum_add]; exact sum_same (fun j _ => by grind)

/-- **The power one law takes is what it keeps and what it loses, less what it brings in.** -/
theorem law_power {k : Nat} {law : Law K} {h r a e : Nat → K} (ok : law.admits k h r a e) :
    dot k e r = law.keeps k h r a + law.loses k h r e - law.brings k r e := by
  cases law with
  | responds held still answer =>
    simp only [Law.admits] at ok
    simp only [Law.keeps, Law.loses, Law.brings, dot]
    rw [show sum k (fun j => still h j * r j) + sum k (fun j => (answer h r j - still h j) * r j) - 0
      = sum k (fun j => still h j * r j + (answer h r j - still h j) * r j) by rw [sum_add]; grind]
    exact sum_same (fun j hj => by rw [ok j hj]; grind)
  | carries m =>
    simp only [Law.admits] at ok
    simp only [Law.keeps, Law.loses, Law.brings, dot]
    rw [show m * sum k (fun j => a j * r j) + 0 - 0 = sum k (fun j => m * (a j * r j)) by rw [sum_times]; grind]
    exact sum_same (fun j hj => by rw [ok j hj]; grind)
  | rubs most => simp only [Law.keeps, Law.loses, Law.brings]; grind
  | passes w => simp only [Law.keeps, Law.loses, Law.brings]; grind
  | bounds lo hi =>
    simp only [Law.admits] at ok
    simp only [Law.keeps, Law.loses, Law.brings, dot]
    rw [sum_zero (fun j hj => (ok j hj).2.2.2.2.1)]; grind
  | gives u =>
    simp only [Law.admits] at ok
    simp only [Law.keeps, Law.loses, Law.brings, dot]
    rw [show (0 : K) + 0 - sum k (fun j => u j * r j) = sum k (fun j => (-1) * (u j * r j)) by rw [sum_times]; grind]
    exact sum_same (fun j hj => by rw [ok j hj]; grind)
  | sets g dg ddg =>
    simp only [Law.admits] at ok
    simp only [Law.keeps, Law.loses, Law.brings, dot]
    rw [show (0 : K) + 0 - -sum k (fun j => e j * dg j) = sum k (fun j => e j * dg j) by grind]
    exact sum_same (fun j hj => by rw [(ok j hj).2.1])

/-- A table that changes its sign when turned over makes no number of a list with itself. -/
theorem skew_nothing {k : Nat} {w : Nat → Nat → K} (skew : ∀ i j, i < k → j < k → w i j = -w j i) (r : Nat → K) :
    sum k (fun j => sum k (fun i => w j i * r i) * r j) = 0 := by
  have one : sum k (fun j => sum k (fun i => w j i * r i) * r j) = sum k (fun j => sum k (fun i => w j i * r i * r j)) :=
    sum_same (fun j _ => (sum_times_right k (r j) _).symm)
  have two : sum k (fun j => sum k (fun i => w j i * r i * r j)) = sum k (fun i => sum k (fun j => w j i * r i * r j)) :=
    sum_swap k k _
  have three : sum k (fun i => sum k (fun j => w j i * r i * r j))
      = sum k (fun i => (-1) * sum k (fun j => w i j * r j * r i)) :=
    sum_same (fun i hi => by
      rw [← sum_times]
      exact sum_same (fun j hj => by rw [skew j i hj hi]; grind))
  rw [sum_times] at three
  grind

/-- **A well formed law never turns heat back into motion,** and one that passes takes up nothing. -/
theorem law_loses {k : Nat} {law : Law K} (s : law.Sound k) {h r a e : Nat → K} (ok : law.admits k h r a e) :
    0 ≤ law.loses k h r e := by
  cases law with
  | responds held still answer => exact s.2 h r
  | rubs most => exact ok.2.1
  | passes w =>
    simp only [Law.admits] at ok
    simp only [Law.loses, dot]
    rw [sum_same (fun j hj => by rw [ok j hj]), skew_nothing s]
    grind
  | carries m => simp only [Law.loses]; grind
  | bounds lo hi => simp only [Law.loses]; grind
  | gives u => simp only [Law.loses]; grind
  | sets g dg ddg => simp only [Law.loses]; grind

/-- **A well formed law that passes neither keeps, loses nor brings.** Its power is nothing. -/
theorem passes_is_neutral {k : Nat} {w : Nat → Nat → K} (s : (Law.passes w).Sound k) {h r a e : Nat → K}
    (ok : (Law.passes w).admits k h r a e) : dot k e r = 0 := by
  simp only [Law.admits] at ok
  simp only [dot]
  rw [sum_same (fun j hj => by rw [ok j hj]), skew_nothing s]

/-- A law that has nothing to do with the outside brings nothing in. -/
theorem law_closed {k : Nat} {law : Law K} (c : law.Closed) (r e : Nat → K) : law.brings k r e = 0 := by
  cases law <;> simp only [Law.Closed, Law.brings] at * <;> grind

/-- **Efforts that cancel at every coordinate do no work in all, whichever way the coordinates move.** Engineers call it
virtual work, and Tellegen's theorem where currents flow. -/
theorem virtual_work (n : Nat) (model : List (Element K G)) (μ : Moment K G) (cancel : ∀ i, i < n → push model μ i = 0)
    (w : Nat → K) : total model (fun el => dot el.k (el.e μ) (fun j => (el.measure j).rate n μ.see w)) = 0 := by
  have swap : total model (fun el => dot el.k (el.e μ) (fun j => (el.measure j).rate n μ.see w))
      = sum n (fun i => w i * push model μ i) := by
    have inner : ∀ i, w i * push model μ i = total model (fun el => w i * el.push μ i) := by
      intro i; unfold push; rw [total_times]
    rw [sum_same (fun i _ => inner i), sum_total]
    apply total_same
    intro el _
    simp only [dot, Measure.rate, Element.push]
    have : sum n (fun i => w i * sum el.k (fun j => (el.measure j).row μ.see i * el.e μ j))
        = sum n (fun i => sum el.k (fun j => el.e μ j * ((el.measure j).row μ.see i * w i))) :=
      sum_same (fun i _ => by rw [← sum_times]; exact sum_same (fun j _ => by grind))
    rw [this, sum_swap]
    exact sum_same (fun j _ => by rw [sum_times])
  rw [swap]
  exact sum_zero (fun i hi => by rw [cancel i hi]; grind)

/-- **What a shift leaves alone, it keeps.** If moving the coordinates along `w` changes the measures of none of the
elements of the part `inner`, then the efforts of the rest do no work along `w` in all. For a shift of everything
in one direction this is the balance of momentum, for a turn of everything the balance of its moment, and for a
raise of every level by the same amount it says that what flows in flows out. -/
theorem shift_conserves {n : Nat} {inner outer : List (Element K G)} {μ : Moment K G} (s : Solves n (inner ++ outer) μ)
    (w : Nat → K) (still : ∀ el ∈ inner, ∀ j, j < el.k → (el.measure j).rate n μ.see w = 0) :
    total outer (fun el => dot el.k (el.e μ) (fun j => (el.measure j).rate n μ.see w)) = 0 := by
  have all := virtual_work n (inner ++ outer) μ s.2 w
  rw [total_append] at all
  have none : total inner (fun el => dot el.k (el.e μ) (fun j => (el.measure j).rate n μ.see w)) = 0 := by
    rw [total_same (g := fun _ => (0 : K)) (fun el m => by
      unfold dot
      exact sum_zero (fun j hj => by have := still el m j hj; simp only [this]; grind))]
    exact total_none inner
  grind

theorem element_power (n : Nat) (el : Element K G) (μ : Moment K G) (kept : el.Kept n μ) :
    el.power n μ = el.keeps n μ + el.loses n μ - el.brings n μ := by
  unfold Element.Kept at kept
  unfold Element.keeps Element.loses Element.brings Element.power
  by_cases g : el.off μ = true
  · simp only [g, ite_true] at kept ⊢
    unfold dot
    rw [sum_zero (fun j hj => by rw [kept j hj]; grind)]; grind
  · simp only [g] at kept ⊢
    exact law_power kept.1

theorem element_loses (n : Nat) (el : Element K G) (μ : Moment K G) (s : el.law.Sound el.k) (kept : el.Kept n μ) :
    0 ≤ el.loses n μ := by
  unfold Element.Kept at kept
  unfold Element.loses
  by_cases g : el.off μ = true
  · simp only [g, ite_true]; grind
  · simp only [g] at kept ⊢
    exact law_loses s kept.1

/-- **The power balance of a whole model.** What comes in from outside is what the model keeps and what it loses. -/
theorem power_balance {n : Nat} {model : List (Element K G)} {μ : Moment K G} (s : Solves n model μ) :
    total model (fun el => el.brings n μ) = total model (fun el => el.keeps n μ) + total model (fun el => el.loses n μ) := by
  have work : total model (fun el => el.power n μ) = 0 := virtual_work n model μ s.2 μ.v
  have each : total model (fun el => el.power n μ)
      = total model (fun el => (el.keeps n μ + el.loses n μ) + (-1) * el.brings n μ) :=
    total_same (fun el h => by rw [element_power n el μ (s.1 el h)]; grind)
  rw [each, total_add, total_add, total_times] at work
  grind

/-- **The second law.** A model of well formed laws never loses less than nothing. -/
theorem second_law {n : Nat} {model : List (Element K G)} {μ : Moment K G} (sound : ∀ el ∈ model, el.law.Sound el.k)
    (s : Solves n model μ) : 0 ≤ total model (fun el => el.loses n μ) :=
  total_nonneg (fun el h => element_loses n el μ (sound el h) (s.1 el h))

/-- **The energy of a model grows no faster than power comes in.** -/
theorem kept_at_most_brought {n : Nat} {model : List (Element K G)} {μ : Moment K G}
    (sound : ∀ el ∈ model, el.law.Sound el.k) (s : Solves n model μ) :
    total model (fun el => el.keeps n μ) ≤ total model (fun el => el.brings n μ) := by
  have b := power_balance s
  have l := second_law sound s
  grind

/-- **No energy from nothing.** A model of well formed laws with nothing from outside never gains energy. -/
theorem no_energy_from_nothing {n : Nat} {model : List (Element K G)} {μ : Moment K G}
    (sound : ∀ el ∈ model, el.law.Sound el.k) (closed : ∀ el ∈ model, el.law.Closed) (s : Solves n model μ) :
    total model (fun el => el.keeps n μ) ≤ 0 := by
  have b := kept_at_most_brought sound s
  have none : total model (fun el => el.brings n μ) = 0 := by
    have : total model (fun el => el.brings n μ) = total model (fun _ => (0 : K)) :=
      total_same (fun el h => by
        unfold Element.brings
        by_cases g : el.off μ = true
        · simp only [g, ite_true]
        · simp only [g]; exact law_closed (closed el h) _ _)
    rw [this, total_none]
  grind

#print axioms Phys.dot_add_left
#print axioms Phys.law_power
#print axioms Phys.skew_nothing
#print axioms Phys.law_loses
#print axioms Phys.passes_is_neutral
#print axioms Phys.law_closed
#print axioms Phys.virtual_work
#print axioms Phys.shift_conserves
#print axioms Phys.element_power
#print axioms Phys.element_loses
#print axioms Phys.power_balance
#print axioms Phys.second_law
#print axioms Phys.kept_at_most_brought
#print axioms Phys.no_energy_from_nothing
end Phys
