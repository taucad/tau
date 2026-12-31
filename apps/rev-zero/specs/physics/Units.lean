import Laws
/-!
# Units

Every number has a dimension: powers of length, mass, time, temperature, current and angle. A change of units
multiplies a number by a factor that its dimension fixes. A law read in other units answers with the same effort
read in those units, so what a model means does not depend on the units it is written in.
-/
namespace Phys
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-- Powers of length, mass, time, temperature, current and angle. A count or a ratio has none. -/
structure Dim where
  length : Int := 0
  mass : Int := 0
  time : Int := 0
  warmth : Int := 0
  current : Int := 0
  angle : Int := 0
deriving DecidableEq, Repr

def Dim.mul (x y : Dim) : Dim :=
  ⟨x.length + y.length, x.mass + y.mass, x.time + y.time, x.warmth + y.warmth, x.current + y.current, x.angle + y.angle⟩
def Dim.inv (x : Dim) : Dim := ⟨-x.length, -x.mass, -x.time, -x.warmth, -x.current, -x.angle⟩

def Dim.ofTime : Dim := { time := 1 }
def Dim.ofEnergy : Dim := { length := 2, mass := 1, time := -2 }
def Dim.ofPower : Dim := { length := 2, mass := 1, time := -3 }

/-- How many new units go into one old unit, for each of the six. -/
structure Units (K : Type) [Number K] where
  length : K
  mass : K
  time : K
  warmth : K
  current : K
  angle : K
  hl : 0 < length
  hm : 0 < mass
  ht : 0 < time
  hw : 0 < warmth
  hc : 0 < current
  ha : 0 < angle

/-- The factor by which a number of dimension `d` changes. -/
noncomputable def Units.of (s : Units K) (d : Dim) : K :=
  s.length ^ d.length * s.mass ^ d.mass * s.time ^ d.time * s.warmth ^ d.warmth * s.current ^ d.current
    * s.angle ^ d.angle

/-- **The factor of a product is the product of the factors.** -/
theorem of_mul (s : Units K) (x y : Dim) : s.of (x.mul y) = s.of x * s.of y := by
  have h1 := s.hl; have h2 := s.hm; have h3 := s.ht; have h4 := s.hw; have h5 := s.hc; have h6 := s.ha
  simp only [Units.of, Dim.mul]
  rw [Field.zpow_add (by grind), Field.zpow_add (by grind), Field.zpow_add (by grind), Field.zpow_add (by grind),
    Field.zpow_add (by grind), Field.zpow_add (by grind)]
  grind

theorem npow_pos {x : K} (h : 0 < x) (n : Nat) : 0 < x ^ n := by
  induction n with
  | zero => rw [Semiring.pow_zero]; exact OrderedRing.zero_lt_one
  | succ n ih => rw [Semiring.pow_succ]; exact OrderedRing.mul_pos ih h

theorem zpow_pos {x : K} (h : 0 < x) (n : Int) : 0 < x ^ n := by
  match n with
  | (n : Nat) => rw [Field.zpow_natCast]; exact npow_pos h n
  | .negSucc n =>
    rw [Int.negSucc_eq, Field.zpow_neg, Field.IsOrdered.inv_pos_iff]
    have := npow_pos h (n + 1); rw [← Field.zpow_natCast] at this; exact this

/-- **A factor is more than nothing,** so a change of units can be undone and turns no number round. -/
theorem of_pos (s : Units K) (d : Dim) : 0 < s.of d :=
  OrderedRing.mul_pos (OrderedRing.mul_pos (OrderedRing.mul_pos (OrderedRing.mul_pos (OrderedRing.mul_pos
    (zpow_pos s.hl _) (zpow_pos s.hm _)) (zpow_pos s.ht _)) (zpow_pos s.hw _)) (zpow_pos s.hc _)) (zpow_pos s.ha _)

/-- **Effort times rate is power, whatever is measured.** A measure of any dimension `d` has an effort of the
dimension of energy over `d`, and their product changes with the units as power does. -/
theorem effort_times_rate (s : Units K) (d : Dim) :
    s.of (Dim.ofEnergy.mul d.inv) * s.of (d.mul Dim.ofTime.inv) = s.of Dim.ofPower := by
  rw [← of_mul]
  congr 1
  simp only [Dim.mul, Dim.inv, Dim.ofEnergy, Dim.ofTime, Dim.ofPower, Dim.mk.injEq]
  omega

/-! ## A law in other units -/

theorem scale_le {α x y : K} (p : 0 < α) : α * x ≤ α * y ↔ x ≤ y := by
  constructor
  · intro h
    apply Classical.byContradiction
    intro no
    have := OrderedRing.mul_pos p (show (0 : K) < x - y by grind)
    grind
  · intro h
    have := mul_nonneg (show (0 : K) ≤ α by grind) (show (0 : K) ≤ y - x by grind)
    grind

theorem scale_lt {α x y : K} (p : 0 < α) : α * x < α * y ↔ x < y := by
  have := scale_le (x := y) (y := x) p
  grind

theorem scale_eq {α x y : K} (p : 0 < α) : α * x = α * y ↔ x = y := by
  have a := scale_le (x := y) (y := x) p
  have b := scale_le (x := x) (y := y) p
  grind

theorem size_scale {ρ : K} (p : 0 < ρ) (r : K) : size (ρ * r) = ρ * size r := by
  unfold size
  have := scale_le (x := 0) (y := r) p
  by_cases c : 0 ≤ r
  · have : 0 ≤ ρ * r := by grind
    simp only [c, this, ite_true]
  · have : ¬ 0 ≤ ρ * r := by grind
    simp only [c, this, ite_false]; grind

theorem dot_scale (k : Nat) (s t : K) (x y : Nat → K) :
    dot k (fun j => s * x j) (fun j => t * y j) = s * t * dot k x y := by
  unfold dot; rw [← sum_times]; exact sum_same (fun j _ => by grind)

/-- One component of a bound in other units. -/
theorem bounded_inUnits {α ρ γ β : K} (pa : 0 < α) (pr : 0 < ρ) (pg : 0 < γ) (pb : 0 < β) {lo hi : Option K}
    {h r a e : K} (ok : Bounded lo hi h r a e) :
    Bounded (lo.map (fun x => α * x)) (hi.map (fun x => α * x)) (α * h) (ρ * r) (γ * a) (β * e) := by
  have zr : ρ * r = 0 ↔ r = 0 := by have := scale_eq (x := r) (y := 0) pr; grind
  obtain ⟨a1, a2, a3, a4, a5, a6⟩ := ok
  have e1 := scale_le (x := e) (y := 0) pb
  have e2 := scale_le (x := 0) (y := e) pb
  have r1 := scale_le (x := 0) (y := r) pr
  have r2 := scale_le (x := r) (y := 0) pr
  have g1 := scale_le (x := 0) (y := a) pg
  have g2 := scale_le (x := a) (y := 0) pg
  refine ⟨fun x hx => ?_, fun y hy => ?_, fun free => ?_, fun free => ?_, by grind, fun z => ?_⟩
  · cases lo with
    | none => simp only [Option.map] at hx; exact nomatch hx
    | some v =>
      simp only [Option.map, Option.some.injEq] at hx
      subst hx
      have := a1 v rfl
      have := scale_le (x := v) (y := h) pa
      have := scale_eq (x := h) (y := v) pa
      grind
  · cases hi with
    | none => simp only [Option.map] at hy; exact nomatch hy
    | some v =>
      simp only [Option.map, Option.some.injEq] at hy
      subst hy
      have := a2 v rfl
      have := scale_le (x := h) (y := v) pa
      have := scale_eq (x := h) (y := v) pa
      grind
  · have : ∀ y, hi = some y → h < y := fun y hy => by
      have := free (α * y) (by simp only [hy, Option.map])
      exact (scale_lt pa).1 this
    have := a3 this
    grind
  · have : ∀ x, lo = some x → x < h := fun x hx => by
      have := free (α * x) (by simp only [hx, Option.map])
      exact (scale_lt pa).1 this
    have := a4 this
    grind
  · have := a6 (zr.1 z); grind

/-- A law read in other units. A value in the new units is `α` times the old, a rate `ρ` times, a second rate `γ`
times and an effort `β` times. `α'`, `ρ'` and `γ'` are one over `α`, `ρ` and `γ`. -/
def Law.inUnits (α α' ρ ρ' γ γ' β : K) : Law K → Law K
  | .responds held still answer =>
      .responds (fun x => α * β * held (fun j => α' * x j)) (fun x j => β * still (fun j => α' * x j) j)
        (fun x r j => β * answer (fun j => α' * x j) (fun j => ρ' * r j) j)
  | .carries m => .carries (β * m * γ')
  | .rubs most => .rubs (β * most)
  | .bounds lo hi => .bounds (lo.map (fun x => α * x)) (hi.map (fun x => α * x))
  | .passes w => .passes (fun j i => β * w j i * ρ')
  | .gives u => .gives (fun j => β * u j)
  | .sets g dg ddg => .sets (fun j => α * g j) (fun j => ρ * dg j) (fun j => γ * ddg j)

/-- **A law in other units answers with the same efforts in those units.** -/
theorem admits_inUnits {k : Nat} {α α' ρ ρ' γ γ' β : K} (pa : 0 < α) (ia : α' * α = 1) (pr : 0 < ρ) (ir : ρ' * ρ = 1)
    (pg : 0 < γ) (ig : γ' * γ = 1) (pb : 0 < β) {law : Law K} {h r a e : Nat → K} (ok : law.admits k h r a e) :
    (law.inUnits α α' ρ ρ' γ γ' β).admits k (fun j => α * h j) (fun j => ρ * r j) (fun j => γ * a j)
      (fun j => β * e j) := by
  have ua : (fun j => α' * (α * h j)) = h := funext (fun j => by grind)
  have ur : (fun j => ρ' * (ρ * r j)) = r := funext (fun j => by grind)
  cases law with
  | responds held still answer =>
    simp only [Law.admits, Law.inUnits, ua, ur] at ok ⊢
    exact fun j hj => by rw [ok j hj]
  | carries m =>
    simp only [Law.admits, Law.inUnits] at ok ⊢
    exact fun j hj => by rw [ok j hj]; grind
  | rubs most =>
    simp only [Law.admits, Law.inUnits, dot_scale] at ok ⊢
    obtain ⟨a1, a2, a3, a4⟩ := ok
    have bb := OrderedRing.mul_pos pb pb
    have br := OrderedRing.mul_pos pb pr
    have bg := OrderedRing.mul_pos pb pg
    refine ⟨?_, mul_nonneg (by grind) a2, by grind, fun z => ?_⟩
    · have := mul_nonneg (show (0 : K) ≤ β * β by grind) (show 0 ≤ most * most - dot k e e by grind)
      grind
    · have zero : ∀ j, j < k → r j = 0 := fun j hj => by
        have := z j hj
        have := scale_eq (x := r j) (y := 0) pr
        grind
      obtain ⟨p, q⟩ := a4 zero
      exact ⟨mul_nonneg (by grind) p, by grind⟩
  | bounds lo hi =>
    simp only [Law.admits, Law.inUnits] at ok ⊢
    exact fun j hj => bounded_inUnits pa pr pg pb (ok j hj)
  | passes w =>
    simp only [Law.admits, Law.inUnits] at ok ⊢
    intro j hj
    rw [ok j hj, ← sum_times]
    exact sum_same (fun i _ => by grind)
  | gives u =>
    simp only [Law.admits, Law.inUnits] at ok ⊢
    exact fun j hj => by rw [ok j hj]; grind
  | sets g dg ddg =>
    simp only [Law.admits, Law.inUnits] at ok ⊢
    exact fun j hj => by
      obtain ⟨a1, a2, a3⟩ := ok j hj
      rw [a1, a2, a3]
      exact ⟨rfl, rfl, rfl⟩

/-- **A well formed law is well formed in any units.** -/
theorem sound_inUnits {k : Nat} {α α' ρ ρ' γ γ' β : K} (pa : 0 < α) (ia : α' * α = 1) (pr : 0 < ρ) (ir : ρ' * ρ = 1)
    (pg' : 0 < γ') (pb : 0 < β) {law : Law K} (s : law.Sound k) : (law.inUnits α α' ρ ρ' γ γ' β).Sound k := by
  cases law with
  | responds held still answer =>
    simp only [Law.Sound, Law.inUnits] at s ⊢
    refine ⟨fun x y => ?_, fun h r => ?_⟩
    · have one := s.1 (fun j => α' * x j) (fun j => α' * y j)
      have key : sum k (fun j => β * still (fun j => α' * x j) j * (y j - x j))
          = (α * β) * sum k (fun j => still (fun j => α' * x j) j * (α' * y j - α' * x j)) := by
        rw [← sum_times]
        exact sum_same (fun j _ => by
          have : y j - x j = α * (α' * y j - α' * x j) := by grind
          rw [this]; grind)
      rw [key]
      generalize sum k (fun j => still (fun j => α' * x j) j * (α' * y j - α' * x j)) = d at one ⊢
      generalize held (fun j => α' * x j) = h1 at one ⊢
      generalize held (fun j => α' * y j) = h2 at one ⊢
      have := mul_nonneg (show (0 : K) ≤ α * β by have := OrderedRing.mul_pos pa pb; grind)
        (show 0 ≤ h2 - (h1 + d) by grind)
      grind
    · have one := s.2 (fun j => α' * h j) (fun j => ρ' * r j)
      have key : sum k (fun j => (β * answer (fun j => α' * h j) (fun j => ρ' * r j) j - β * still (fun j => α' * h j) j) * r j)
          = (β * ρ) * sum k (fun j => (answer (fun j => α' * h j) (fun j => ρ' * r j) j - still (fun j => α' * h j) j) * (ρ' * r j)) := by
        rw [← sum_times]
        exact sum_same (fun j _ => by
          have : r j = ρ * (ρ' * r j) := by grind
          generalize ρ' * r j = q at this ⊢
          rw [this]; grind)
      rw [key]
      exact mul_nonneg (by have := OrderedRing.mul_pos pb pr; grind) one
  | carries m =>
    simp only [Law.Sound, Law.inUnits] at s ⊢
    exact mul_nonneg (mul_nonneg (show (0 : K) ≤ β by grind) s) (show (0 : K) ≤ γ' by grind)
  | rubs most =>
    simp only [Law.Sound, Law.inUnits] at s ⊢
    exact mul_nonneg (show (0 : K) ≤ β by grind) s
  | bounds lo hi =>
    simp only [Law.Sound, Law.inUnits] at s ⊢
    intro x y hx hy
    cases lo with
    | none => simp only [Option.map] at hx; exact nomatch hx
    | some v =>
      cases hi with
      | none => simp only [Option.map] at hy; exact nomatch hy
      | some w =>
        simp only [Option.map, Option.some.injEq] at hx hy
        subst hx; subst hy
        exact (scale_le pa).2 (s v w rfl rfl)
  | passes w =>
    simp only [Law.Sound, Law.inUnits] at s ⊢
    exact fun i j hi hj => by rw [s i j hi hj]; grind
  | gives u => exact True.intro
  | sets g dg ddg => exact True.intro

/-- Reading a law in other units and then back in the first gives the law that there was. -/
theorem inUnits_back {α α' ρ ρ' γ γ' β β' : K} (ia : α' * α = 1) (ir : ρ' * ρ = 1) (ig : γ' * γ = 1)
    (ib : β' * β = 1) (law : Law K) :
    (law.inUnits α α' ρ ρ' γ γ' β).inUnits α' α ρ' ρ γ' γ β' = law := by
  have ua : ∀ x : Nat → K, (fun j => α' * (α * x j)) = x := fun x => funext (fun j => by grind)
  have ur : ∀ x : Nat → K, (fun j => ρ' * (ρ * x j)) = x := fun x => funext (fun j => by grind)
  cases law with
  | responds held still answer =>
    simp only [Law.inUnits, ua, ur]
    congr 1
    · funext x; grind
    · funext x j; grind
    · funext x r j; grind
  | carries m => simp only [Law.inUnits]; congr 1; grind
  | rubs most => simp only [Law.inUnits]; congr 1; grind
  | bounds lo hi =>
    simp only [Law.inUnits]
    congr 1
    · cases lo with
      | none => rfl
      | some v => simp only [Option.map]; congr 1; grind
    · cases hi with
      | none => rfl
      | some v => simp only [Option.map]; congr 1; grind
  | passes w => simp only [Law.inUnits]; congr 1; funext j i; grind
  | gives u => simp only [Law.inUnits]; congr 1; funext j; grind
  | sets g dg ddg => simp only [Law.inUnits]; congr 1 <;> funext j <;> grind

/-- **And the other way.** Efforts that answer the law in the new units answer it in the old ones. -/
theorem admits_inUnits_back {k : Nat} {α α' ρ ρ' γ γ' β β' : K} (pa : 0 < α') (ia : α' * α = 1) (pr : 0 < ρ')
    (ir : ρ' * ρ = 1) (pg : 0 < γ') (ig : γ' * γ = 1) (pb : 0 < β') (ib : β' * β = 1) {law : Law K} {h r a e : Nat → K}
    (ok : (law.inUnits α α' ρ ρ' γ γ' β).admits k (fun j => α * h j) (fun j => ρ * r j) (fun j => γ * a j)
      (fun j => β * e j)) : law.admits k h r a e := by
  have back := admits_inUnits (α := α') (α' := α) (ρ := ρ') (ρ' := ρ) (γ := γ') (γ' := γ) (β := β') pa (by grind) pr
    (by grind) pg (by grind) pb ok
  rw [inUnits_back ia ir ig ib] at back
  rw [show (fun j => α' * (α * h j)) = h from funext (fun j => by grind),
    show (fun j => ρ' * (ρ * r j)) = r from funext (fun j => by grind),
    show (fun j => γ' * (γ * a j)) = a from funext (fun j => by grind),
    show (fun j => β' * (β * e j)) = e from funext (fun j => by grind)] at back
  exact back

#print axioms Phys.of_mul
#print axioms Phys.npow_pos
#print axioms Phys.zpow_pos
#print axioms Phys.of_pos
#print axioms Phys.effort_times_rate
#print axioms Phys.scale_le
#print axioms Phys.scale_lt
#print axioms Phys.scale_eq
#print axioms Phys.size_scale
#print axioms Phys.dot_scale
#print axioms Phys.bounded_inUnits
#print axioms Phys.admits_inUnits
#print axioms Phys.sound_inUnits
#print axioms Phys.inUnits_back
#print axioms Phys.admits_inUnits_back
end Phys
