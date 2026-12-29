/-!
What `@taucad/params` decides about the formulas of a model's `facts`: which unit a formula has, how far a rule lets a
parameter go, and in which order targets are worked out.

`src/facts.ts` holds the same decisions in TypeScript. `facts.differential.test.ts` compares the two over the traces in
`corpus/`. Numbers are fractions here and 64-bit floats there; the comparison uses numbers that both hold exactly.
-/
namespace Params

/-! ## Dimensions and changes of unit -/

/-- The power of each base: length, mass, time, angle, force, temperature. A force is a base of its own, because a
model writes newtons and never builds them from kilograms. -/
structure Dim where
  length : Int := 0
  mass : Int := 0
  time : Int := 0
  angle : Int := 0
  force : Int := 0
  heat : Int := 0
deriving DecidableEq, Repr

def Dim.none : Dim := {}
def Dim.add (a b : Dim) : Dim :=
  ⟨a.length + b.length, a.mass + b.mass, a.time + b.time, a.angle + b.angle, a.force + b.force, a.heat + b.heat⟩
def Dim.sub (a b : Dim) : Dim :=
  ⟨a.length - b.length, a.mass - b.mass, a.time - b.time, a.angle - b.angle, a.force - b.force, a.heat - b.heat⟩

theorem sub_add (a b : Dim) : (a.sub b).add b = a := by
  cases a; cases b; simp only [Dim.add, Dim.sub, Dim.mk.injEq]; omega
theorem add_sub (a b : Dim) : a.add (b.sub a) = b := by
  cases a; cases b; simp only [Dim.add, Dim.sub, Dim.mk.injEq]; omega
theorem sub_sub (a b : Dim) : a.sub (a.sub b) = b := by
  cases a; cases b; simp only [Dim.sub, Dim.mk.injEq]; omega

/-- Writing every number in other units: the factor of each dimension. -/
structure Rescale where
  factor : Dim → Rat
  positive : ∀ d, 0 < factor d
  product : ∀ a b, factor (a.add b) = factor a * factor b

theorem factor_sub (r : Rescale) (a b : Dim) : r.factor (a.sub b) * r.factor b = r.factor a := by
  rw [← r.product, sub_add]

/-! ## Formulas -/

/-- A formula of the parameters. `plain` is a number written without a unit, `given` one with its unit round it. -/
inductive Term
  | plain (q : Rat)
  | given (q : Rat) (d : Dim)
  | par (i : Nat)
  | neg (a : Term)
  | abs (a : Term)
  | add (a b : Term)
  | sub (a b : Term)
  | mul (a b : Term)
  | div (a b : Term)
  | min (a b : Term)
  | max (a b : Term)
deriving Repr

def least (a b : Rat) : Rat := if a ≤ b then a else b
def most (a b : Rat) : Rat := if a ≤ b then b else a
def size (a : Rat) : Rat := if 0 ≤ a then a else -a

def Term.value (p : Nat → Rat) : Term → Rat
  | .plain q | .given q _ => q
  | .par i => p i
  | .neg a => -a.value p
  | .abs a => size (a.value p)
  | .add a b => a.value p + b.value p
  | .sub a b => a.value p - b.value p
  | .mul a b => a.value p * b.value p
  | .div a b => a.value p / b.value p
  | .min a b => least (a.value p) (b.value p)
  | .max a b => most (a.value p) (b.value p)

/-- `Reads of e d r p v`: with the parameters measured as `of` says, `e` is a `d`, and worked out in the units of `r` it
gives `v`. A plain number may be of any dimension: this says there is a reading of the plain numbers, not which. -/
inductive Reads (of : Nat → Option Dim) (r : Rescale) (p : Nat → Rat) : Term → Dim → Rat → Prop
  | plain (q d) : Reads of r p (.plain q) d (r.factor d * q)
  | given (q d) : Reads of r p (.given q d) d (r.factor d * q)
  | par (i d) : of i = some d → Reads of r p (.par i) d (r.factor d * p i)
  | neg {a d x} : Reads of r p a d x → Reads of r p (.neg a) d (-x)
  | abs {a d x} : Reads of r p a d x → Reads of r p (.abs a) d (size x)
  | add {a b d x y} : Reads of r p a d x → Reads of r p b d y → Reads of r p (.add a b) d (x + y)
  | sub {a b d x y} : Reads of r p a d x → Reads of r p b d y → Reads of r p (.sub a b) d (x - y)
  | mul {a b d e x y} : Reads of r p a d x → Reads of r p b e y → Reads of r p (.mul a b) (d.add e) (x * y)
  | div {a b d e x y} : Reads of r p a d x → Reads of r p b e y → Reads of r p (.div a b) (d.sub e) (x / y)
  | min {a b d x y} : Reads of r p a d x → Reads of r p b d y → Reads of r p (.min a b) d (least x y)
  | max {a b d x y} : Reads of r p a d x → Reads of r p b d y → Reads of r p (.max a b) d (most x y)

theorem scaled_le (k x y : Rat) (h : 0 < k) : k * x ≤ k * y ↔ x ≤ y :=
  ⟨fun a => Rat.le_of_mul_le_mul_left a h, fun a => Rat.mul_le_mul_of_nonneg_left a (Rat.le_of_lt h)⟩
theorem scaled_size (k x : Rat) (h : 0 < k) : size (k * x) = k * size x := by
  have e := scaled_le k 0 x h
  simp only [size]; grind
theorem scaled_least (k x y : Rat) (h : 0 < k) : least (k * x) (k * y) = k * least x y := by
  have e := scaled_le k x y h
  simp only [least]; grind
theorem scaled_most (k x y : Rat) (h : 0 < k) : most (k * x) (k * y) = k * most x y := by
  have e := scaled_le k x y h
  simp only [most]; grind
theorem scaled_div (k m n x y : Rat) (e : k * m = n) (hm : 0 < m) : (n * x) / (m * y) = k * (x / y) := by
  have m0 : m ≠ 0 := by grind
  subst e
  by_cases h : y = 0
  · subst h; simp [Rat.div_def]
  · simp only [Rat.div_def, Rat.inv_mul_rev]
    have : m * m⁻¹ = 1 := Rat.mul_inv_cancel m m0
    grind

/-- **A formula that has a unit means the same in every unit**: worked out in other units, the answer is the old answer
in the new unit. -/
theorem same_in_every_unit {of r p e d v} (h : Reads of r p e d v) : v = r.factor d * e.value p := by
  induction h with
  | plain | given | par => rfl
  | neg _ ih => simp only [Term.value, ih]; grind
  | abs _ ih => simp only [Term.value, ih, scaled_size _ _ (r.positive _)]
  | add _ _ ha hb => simp only [Term.value, ha, hb]; grind
  | sub _ _ ha hb => simp only [Term.value, ha, hb]; grind
  | mul _ _ ha hb => simp only [Term.value, ha, hb, r.product]; grind
  | div _ _ ha hb => rw [ha, hb]; exact scaled_div _ _ _ _ _ (factor_sub r _ _) (r.positive _)
  | min _ _ ha hb => simp only [Term.value, ha, hb, scaled_least _ _ _ (r.positive _)]
  | max _ _ ha hb => simp only [Term.value, ha, hb, scaled_most _ _ _ (r.positive _)]

/-! ## Finding the unit -/

/-- `is d loose`: it is a `d`. `loose` says that a plain number is a factor of it, which could be a size: in
`holes * 12` the 12 is millimetres for each hole. `ask`: two sides differ, and a loose number may explain it. `clash`:
they differ and nothing explains it. `unknown`: a parameter in it has no unit. -/
inductive Unit
  | is (d : Dim) (loose : Bool)
  | unknown
  | ask
  | clash
deriving DecidableEq, Repr

/-- Two things that have to be alike. A loose plain number takes the unit of what it stands beside. -/
def alike : Unit → Unit → Unit
  | .clash, _ | _, .clash => .clash
  | .ask, _ | _, .ask => .ask
  | .unknown, _ | _, .unknown => .unknown
  | .is d l, .is e m =>
    if d = e then .is d (l && m)
    else if l && d = Dim.none then .is e m
    else if m && e = Dim.none then .is d l
    else if l || m then .ask else .clash

def product (join : Dim → Dim → Dim) : Unit → Unit → Unit
  | .clash, _ | _, .clash => .clash
  | .ask, _ | _, .ask => .ask
  | .unknown, _ | _, .unknown => .unknown
  | .is d l, .is e m => .is (join d e) (l || m)

def Term.unit (of : Nat → Option Dim) : Term → Unit
  | .plain _ => .is Dim.none true
  | .given _ d => .is d false
  | .par i => match of i with | some d => .is d false | none => .unknown
  | .neg a | .abs a => a.unit of
  | .add a b | .sub a b | .min a b | .max a b => alike (a.unit of) (b.unit of)
  | .mul a b => product Dim.add (a.unit of) (b.unit of)
  | .div a b => product Dim.sub (a.unit of) (b.unit of)

/-- There is a reading of `e` as a `d`, in any units. -/
def Fits (of : Nat → Option Dim) (e : Term) (d : Dim) : Prop := ∀ r p, ∃ v, Reads of r p e d v

/-- What the answer promises: it fits, and a loose one fits whatever it stands beside. -/
def Promise (of : Nat → Option Dim) (e : Term) (d : Dim) (loose : Bool) : Prop :=
  Fits of e d ∧ (loose = true → ∀ any, Fits of e any)

theorem alike_sound {of a b u w d l} (ha : ∀ d l, u = .is d l → Promise of a d l) (hb : ∀ d l, w = .is d l → Promise of b d l)
    (h : alike u w = .is d l) : (Fits of a d ∧ Fits of b d) ∧ (l = true → ∀ any, Fits of a any ∧ Fits of b any) := by
  cases u <;> cases w <;> simp only [alike] at h <;> try contradiction
  rename_i d1 l1 d2 l2
  have pa := ha _ _ rfl
  have pb := hb _ _ rfl
  split at h
  · rename_i e; subst e; cases h
    exact ⟨⟨pa.1, pb.1⟩, fun t any => by simp at t; exact ⟨pa.2 t.1 any, pb.2 t.2 any⟩⟩
  · split at h
    · rename_i c; simp at c; cases h
      exact ⟨⟨pa.2 c.1 _, pb.1⟩, fun t any => ⟨pa.2 c.1 any, pb.2 t any⟩⟩
    · split at h
      · rename_i c; simp at c; cases h
        exact ⟨⟨pa.1, pb.2 c.1 _⟩, fun t any => ⟨pa.2 t any, pb.2 c.1 any⟩⟩
      · split at h <;> cases h

theorem product_sound {join u w d l} (h : product join u w = .is d l) :
    ∃ d1 l1 d2 l2, u = .is d1 l1 ∧ w = .is d2 l2 ∧ d = join d1 d2 ∧ l = (l1 || l2) := by
  cases u <;> cases w <;> simp only [product] at h <;> try contradiction
  cases h; exact ⟨_, _, _, _, rfl, rfl, rfl, rfl⟩

/-- **The unit found is one the formula has.** With `same_in_every_unit`: what is shown with a unit does not depend on the
units the model is written in. -/
theorem unit_sound (of : Nat → Option Dim) (e : Term) : ∀ d l, e.unit of = .is d l → Promise of e d l := by
  induction e with
  | plain q => intro d l h; exact ⟨fun r p => ⟨_, .plain q d⟩, fun _ any r p => ⟨_, .plain q any⟩⟩
  | given q d => intro e l h; cases h; exact ⟨fun r p => ⟨_, .given q d⟩, by simp⟩
  | par i =>
    intro d l h; simp only [Term.unit] at h; split at h
    · rename_i e; cases h; exact ⟨fun r p => ⟨_, .par i d e⟩, by simp⟩
    · cases h
  | neg a ih => intro d l h; exact ⟨fun r p => (((ih d l h).1 r p).elim fun _ x => ⟨_, .neg x⟩),
      fun t any r p => (((ih d l h).2 t any r p).elim fun _ x => ⟨_, .neg x⟩)⟩
  | abs a ih => intro d l h; exact ⟨fun r p => (((ih d l h).1 r p).elim fun _ x => ⟨_, .abs x⟩),
      fun t any r p => (((ih d l h).2 t any r p).elim fun _ x => ⟨_, .abs x⟩)⟩
  | add a b ha hb =>
    intro d l h; have s := alike_sound ha hb h
    exact ⟨fun r p => (s.1.1 r p).elim fun _ x => (s.1.2 r p).elim fun _ y => ⟨_, .add x y⟩,
      fun t any r p => ((s.2 t any).1 r p).elim fun _ x => ((s.2 t any).2 r p).elim fun _ y => ⟨_, .add x y⟩⟩
  | sub a b ha hb =>
    intro d l h; have s := alike_sound ha hb h
    exact ⟨fun r p => (s.1.1 r p).elim fun _ x => (s.1.2 r p).elim fun _ y => ⟨_, .sub x y⟩,
      fun t any r p => ((s.2 t any).1 r p).elim fun _ x => ((s.2 t any).2 r p).elim fun _ y => ⟨_, .sub x y⟩⟩
  | min a b ha hb =>
    intro d l h; have s := alike_sound ha hb h
    exact ⟨fun r p => (s.1.1 r p).elim fun _ x => (s.1.2 r p).elim fun _ y => ⟨_, .min x y⟩,
      fun t any r p => ((s.2 t any).1 r p).elim fun _ x => ((s.2 t any).2 r p).elim fun _ y => ⟨_, .min x y⟩⟩
  | max a b ha hb =>
    intro d l h; have s := alike_sound ha hb h
    exact ⟨fun r p => (s.1.1 r p).elim fun _ x => (s.1.2 r p).elim fun _ y => ⟨_, .max x y⟩,
      fun t any r p => ((s.2 t any).1 r p).elim fun _ x => ((s.2 t any).2 r p).elim fun _ y => ⟨_, .max x y⟩⟩
  | mul a b ha hb =>
    intro d l h; obtain ⟨d1, l1, d2, l2, h1, h2, rfl, rfl⟩ := product_sound h
    have pa := ha _ _ h1; have pb := hb _ _ h2
    refine ⟨fun r p => (pa.1 r p).elim fun _ x => (pb.1 r p).elim fun _ y => ⟨_, .mul x y⟩, fun t any r p => ?_⟩
    simp at t
    rcases t with t | t
    · obtain ⟨_, x⟩ := pa.2 t (any.sub d2) r p; obtain ⟨_, y⟩ := pb.1 r p
      have z := Reads.mul x y; rw [sub_add] at z; exact ⟨_, z⟩
    · obtain ⟨_, x⟩ := pa.1 r p; obtain ⟨_, y⟩ := pb.2 t (any.sub d1) r p
      have z := Reads.mul x y; rw [add_sub] at z; exact ⟨_, z⟩
  | div a b ha hb =>
    intro d l h; obtain ⟨d1, l1, d2, l2, h1, h2, rfl, rfl⟩ := product_sound h
    have pa := ha _ _ h1; have pb := hb _ _ h2
    refine ⟨fun r p => (pa.1 r p).elim fun _ x => (pb.1 r p).elim fun _ y => ⟨_, .div x y⟩, fun t any r p => ?_⟩
    simp at t
    rcases t with t | t
    · obtain ⟨_, x⟩ := pa.2 t (any.add d2) r p; obtain ⟨_, y⟩ := pb.1 r p
      have z := Reads.div x y
      have e : (any.add d2).sub d2 = any := by
        cases any; cases d2; simp only [Dim.add, Dim.sub, Dim.mk.injEq]; omega
      rw [e] at z; exact ⟨_, z⟩
    · obtain ⟨_, x⟩ := pa.1 r p; obtain ⟨_, y⟩ := pb.2 t (d1.sub any) r p
      have z := Reads.div x y; rw [sub_sub] at z; exact ⟨_, z⟩

/-! ## Rules -/

inductive Rule
  | le (a b : Term)
  | lt (a b : Term)
  | eq (a b : Term)
  | not (a : Rule)
  | and (a b : Rule)
  | or (a b : Rule)
deriving Repr

def Rule.holds (p : Nat → Rat) : Rule → Bool
  | .le a b => decide (a.value p ≤ b.value p)
  | .lt a b => decide (a.value p < b.value p)
  | .eq a b => decide (a.value p = b.value p)
  | .not a => !a.holds p
  | .and a b => a.holds p && b.holds p
  | .or a b => a.holds p || b.holds p

/-- A comparison that fits: both sides are read as one dimension, and compared in the units of `r`. -/
theorem comparison_in_every_unit {of r p a b d x y} (ha : Reads of r p a d x) (hb : Reads of r p b d y) :
    (x ≤ y ↔ a.value p ≤ b.value p) ∧ (x < y ↔ a.value p < b.value p) ∧ (x = y ↔ a.value p = b.value p) := by
  have k := r.positive d
  have e := scaled_le _ (a.value p) (b.value p) k
  have f := scaled_le _ (b.value p) (a.value p) k
  rw [same_in_every_unit ha, same_in_every_unit hb]
  grind

/-- **A rule that fits is a rule about the thing, not about its units**: there is a reading of both sides as one kind of
quantity, and in every unit the comparison comes out as it does here. -/
theorem rule_unit_sound (of : Nat → Option Dim) (a b : Term) (d l) (h : alike (a.unit of) (b.unit of) = .is d l) (r : Rescale)
    (p : Nat → Rat) : ∃ x y, Reads of r p a d x ∧ Reads of r p b d y ∧
      (x ≤ y ↔ a.value p ≤ b.value p) ∧ (x < y ↔ a.value p < b.value p) ∧ (x = y ↔ a.value p = b.value p) := by
  have s := alike_sound (unit_sound of a) (unit_sound of b) h
  obtain ⟨x, hx⟩ := s.1.1 r p
  obtain ⟨y, hy⟩ := s.1.2 r p
  exact ⟨x, y, hx, hy, comparison_in_every_unit hx hy⟩

/-! ## Limits: how far a rule lets one parameter go -/

/-- 0: the parameter is not in it. 1: straight. 2: anything else. -/
def Term.degree (i : Nat) : Term → Nat
  | .plain _ | .given _ _ => 0
  | .par j => if j = i then 1 else 0
  | .neg a => a.degree i
  | .abs a => if a.degree i = 0 then 0 else 2
  | .add a b | .sub a b => Nat.max (a.degree i) (b.degree i)
  | .mul a b => a.degree i + b.degree i
  | .div a b => if b.degree i = 0 then a.degree i else 2
  | .min a b | .max a b => if a.degree i = 0 ∧ b.degree i = 0 then 0 else 2

/-- The settings with parameter `i` at `x`. -/
def set (p : Nat → Rat) (i : Nat) (x : Rat) : Nat → Rat := fun j => if j = i then x else p j

theorem degree_zero (i : Nat) (p : Nat → Rat) (e : Term) (h : e.degree i = 0) (x y : Rat) :
    e.value (set p i x) = e.value (set p i y) := by
  induction e with
  | plain | given => rfl
  | par j => simp only [Term.degree] at h; simp only [Term.value, set]; grind
  | neg a ih => simp only [Term.degree] at h; simp only [Term.value, ih h]
  | abs a ih => simp only [Term.degree] at h; simp only [Term.value, ih (by grind)]
  | add a b ha hb | sub a b ha hb | mul a b ha hb | div a b ha hb | min a b ha hb | max a b ha hb =>
    simp only [Term.degree] at h
    simp only [Term.value, ha (by grind), hb (by grind)]

/-- Straight: from 0 to `x` it changes `x` times as much as from 0 to 1. -/
theorem degree_one (i : Nat) (p : Nat → Rat) (e : Term) (h : e.degree i ≤ 1) (x : Rat) :
    e.value (set p i x) = e.value (set p i 0) + x * (e.value (set p i 1) - e.value (set p i 0)) := by
  induction e with
  | plain | given => simp only [Term.value]; grind
  | par j => simp only [Term.value, set]; grind
  | neg a ih => simp only [Term.degree] at h; have := ih h; simp only [Term.value]; grind
  | abs a ih =>
    have z : (Term.abs a).degree i = 0 := by simp only [Term.degree] at h ⊢; grind
    rw [degree_zero i p _ z x 0, degree_zero i p _ z 1 0]; grind
  | add a b ha hb | sub a b ha hb =>
    simp only [Term.degree] at h
    have := ha (by grind); have := hb (by grind)
    simp only [Term.value]; grind
  | mul a b ha hb =>
    simp only [Term.degree] at h
    by_cases z : a.degree i = 0
    · have := hb (by omega)
      have e0 := degree_zero i p a z x 0; have e1 := degree_zero i p a z 1 0
      simp only [Term.value, e0, e1]; grind
    · have z : b.degree i = 0 := by omega
      have := ha (by omega)
      have e0 := degree_zero i p b z x 0; have e1 := degree_zero i p b z 1 0
      simp only [Term.value, e0, e1]; grind
  | div a b ha hb =>
    simp only [Term.degree] at h
    split at h
    · rename_i z
      have := ha h
      have e0 := degree_zero i p b z x 0; have e1 := degree_zero i p b z 1 0
      simp only [Term.value, e0, e1, Rat.div_def]; grind
    · omega
  | min a b ha hb =>
    have z : (Term.min a b).degree i = 0 := by simp only [Term.degree] at h ⊢; grind
    rw [degree_zero i p _ z x 0, degree_zero i p _ z 1 0]; grind
  | max a b ha hb =>
    have z : (Term.max a b).degree i = 0 := by simp only [Term.degree] at h ⊢; grind
    rw [degree_zero i p _ z x 0, degree_zero i p _ z 1 0]; grind

/-- An end for a slider. -/
structure Limit where
  isMost : Bool
  at' : Rat
deriving DecidableEq, Repr

def Limit.allows (l : Limit) (x : Rat) : Prop := if l.isMost then x ≤ l.at' else l.at' ≤ x

/-- Where `a` reaches `b` as parameter `i` moves and the others stay. -/
def limitOf (a b : Term) (i : Nat) (p : Nat → Rat) : List Limit :=
  let gap := Term.sub a b
  if gap.degree i ≠ 1 then [] else
    let zero := gap.value (set p i 0)
    let slope := gap.value (set p i 1) - zero
    if slope = 0 then [] else [⟨decide (0 < slope), -zero / slope⟩]

def Rule.limits (i : Nat) (p : Nat → Rat) : Rule → List Limit
  | .le a b | .lt a b => limitOf a b i p
  | .and a b => a.limits i p ++ b.limits i p
  | .eq _ _ | .not _ | .or _ _ => []

theorem limit_exact (a b : Term) (i : Nat) (p : Nat → Rat) (l : Limit) (h : l ∈ limitOf a b i p) (x : Rat) :
    l.allows x ↔ a.value (set p i x) ≤ b.value (set p i x) := by
  simp only [limitOf] at h
  split at h
  · simp at h
  · rename_i g
    have g : (Term.sub a b).degree i = 1 := by simpa using g
    have s := degree_one i p (.sub a b) (by omega) x
    split at h
    · simp at h
    · rename_i n
      simp only [List.mem_singleton] at h; subst h
      generalize (Term.sub a b).value (set p i 0) = z at *
      generalize (Term.sub a b).value (set p i 1) - z = k at *
      simp only [Term.value] at s
      have c : k * k⁻¹ = 1 := Rat.mul_inv_cancel k n
      have e : k * (-z / k) = -z := by rw [Rat.div_def]; grind
      by_cases pos : 0 < k
      · have m := scaled_le k x (-z / k) pos
        simp only [Limit.allows, pos, decide_true, ite_true]; grind
      · have m := scaled_le (-k) (-z / k) x (by grind)
        simp only [Limit.allows, pos, decide_false]; grind

/-- **A live limit never takes away a setting that keeps the rule.** -/
theorem limits_sound (u : Rule) (i : Nat) (p : Nat → Rat) (x : Rat) (h : u.holds (set p i x) = true) :
    ∀ l ∈ u.limits i p, l.allows x := by
  induction u with
  | le a b => intro l m; simp only [Rule.holds, decide_eq_true_eq] at h; exact (limit_exact a b i p l m x).2 h
  | lt a b => intro l m; simp only [Rule.holds, decide_eq_true_eq] at h; exact (limit_exact a b i p l m x).2 (by grind)
  | and a b ha hb =>
    intro l m; simp only [Rule.holds, Bool.and_eq_true] at h; simp only [Rule.limits, List.mem_append] at m
    exact m.elim (ha h.1 l) (hb h.2 l)
  | eq | not | or => intro l m; simp [Rule.limits] at m

/-! ## Room: where a slider ends -/

/-- A setting that a slider with this step can stand on. -/
def OnStep (step x : Rat) : Prop := ∃ k : Int, x = k * step

/-- The last step before an end. -/
def Limit.snap (step : Rat) (l : Limit) : Limit :=
  ⟨l.isMost, (if l.isMost then (l.at' / step).floor else (l.at' / step).ceil) * step⟩

theorem snap_sound (step : Rat) (s : 0 < step) (l : Limit) (x : Rat) (g : OnStep step x) (h : l.allows x) :
    (l.snap step).allows x := by
  obtain ⟨k, rfl⟩ := g
  have c : step * step⁻¹ = 1 := Rat.mul_inv_cancel step (by grind)
  have e : step * (l.at' / step) = l.at' := by rw [Rat.div_def]; grind
  cases m : l.isMost
  · simp only [Limit.allows, Limit.snap, m] at h ⊢
    have h : l.at' / step ≤ (k : Rat) := (scaled_le step _ _ s).1 (by grind)
    have := (scaled_le step _ _ s).2 (Rat.intCast_le_intCast.2 (Rat.ceil_le_iff.2 h)); grind
  · simp only [Limit.allows, Limit.snap, m, ite_true] at h ⊢
    have h : (k : Rat) ≤ l.at' / step := (scaled_le step _ _ s).1 (by grind)
    have := (scaled_le step _ _ s).2 (Rat.intCast_le_intCast.2 (Rat.le_floor_iff.2 h)); grind

/-- The ends of a slider, where it has them. -/
structure Room where
  low : Option Rat
  high : Option Rat
deriving DecidableEq, Repr

def Room.has (r : Room) (x : Rat) : Prop := (∀ a ∈ r.low, a ≤ x) ∧ ∀ b ∈ r.high, x ≤ b

def Room.narrow (r : Room) (l : Limit) : Room :=
  if l.isMost then { r with high := some (match r.high with | some b => min b l.at' | none => l.at') }
  else { r with low := some (match r.low with | some a => max a l.at' | none => l.at') }

theorem narrow_has (r : Room) (l : Limit) (x : Rat) : (r.narrow l).has x ↔ r.has x ∧ l.allows x := by
  obtain ⟨low, high⟩ := r
  cases m : l.isMost <;> cases low <;> cases high <;>
    simp only [Room.narrow, Room.has, Limit.allows, m, ite_true, Bool.false_eq_true, ite_false, Option.mem_def,
      Option.some.injEq, reduceCtorEq, false_implies, implies_true, forall_eq', true_and, and_true] <;> grind

/-- The range, less what breaks a rule; the whole range when that leaves nothing. -/
def Rule.room (u : Rule) (i : Nat) (p : Nat → Rat) (step : Option Rat) (whole : Room) : Room :=
  let ends := (u.limits i p).map fun l => match step with | some s => l.snap s | none => l
  let r := ends.foldl Room.narrow whole
  match r.low, r.high with
  | some a, some b => if b < a then whole else r
  | _, _ => r

theorem foldl_has (ends : List Limit) (r : Room) (x : Rat) :
    (ends.foldl Room.narrow r).has x ↔ r.has x ∧ ∀ l ∈ ends, l.allows x := by
  induction ends generalizing r with
  | nil => simp
  | cons l ls ih => simp only [List.foldl_cons, ih, narrow_has, List.forall_mem_cons]; exact and_assoc

/-- **A slider still reaches every setting in the range, on a step, that keeps the rules.** -/
theorem room_sound (u : Rule) (i : Nat) (p : Nat → Rat) (step : Option Rat) (whole : Room) (x : Rat)
    (s : ∀ s ∈ step, 0 < s ∧ OnStep s x) (w : whole.has x) (h : u.holds (set p i x) = true) :
    (u.room i p step whole).has x := by
  have k := (foldl_has ((u.limits i p).map fun l => match step with | some s => l.snap s | none => l) whole x).2
    ⟨w, by
      intro _ m
      obtain ⟨l, n, rfl⟩ := List.mem_map.1 m
      have a := limits_sound u i p x h l n
      cases step with
      | none => exact a
      | some t => exact snap_sound t (s t rfl).1 l x (s t rfl).2 a⟩
  simp only [Rule.room]
  split
  · split
    · exact w
    · exact k
  · exact k

/-- **A slider never leaves the parameter's own range.** -/
theorem room_inside (u : Rule) (i : Nat) (p : Nat → Rat) (step : Option Rat) (whole : Room) (x : Rat)
    (h : (u.room i p step whole).has x) : whole.has x := by
  simp only [Rule.room] at h
  split at h
  · split at h
    · exact h
    · exact ((foldl_has _ _ _).1 h).1
  · exact ((foldl_has _ _ _).1 h).1

/-! ## Targets: which is worked out first -/

/-- Work out, again and again, the first target that waits for none of those left. `error` gives those that are stuck. -/
def settle (waits : Nat → List Nat) : Nat → List Nat → List Nat → Except (List Nat) (List Nat)
  | _, [], done => .ok done
  | 0, rest, _ => .error rest
  | n + 1, rest, done =>
    match rest.find? fun t => (waits t).all fun w => !rest.contains w with
    | some t => settle waits n (rest.erase t) (done ++ [t])
    | none => .error rest

def order (waits : Nat → List Nat) (all : List Nat) : Except (List Nat) (List Nat) := settle waits all.length all []

/-- Nothing comes before something it waits for. -/
def InOrder (waits : Nat → List Nat) (all done : List Nat) : Prop :=
  ∀ before t after, done = before ++ t :: after → ∀ w ∈ waits t, w ∈ all → w ∈ before

theorem settle_sound (waits : Nat → List Nat) (all : List Nat) : ∀ n rest done l,
    (∀ t ∈ all, t ∈ done ∨ t ∈ rest) → InOrder waits all done → settle waits n rest done = .ok l →
    InOrder waits all l ∧ ∀ t ∈ all, t ∈ l := by
  intro n
  induction n with
  | zero =>
    intro rest done l c o h
    cases rest with
    | nil => simp only [settle, Except.ok.injEq] at h; subst h; exact ⟨o, fun t m => by simpa using c t m⟩
    | cons => simp [settle] at h
  | succ n ih =>
    intro rest done l c o h
    cases rest with
    | nil => simp only [settle, Except.ok.injEq] at h; subst h; exact ⟨o, fun t m => by simpa using c t m⟩
    | cons a r =>
      simp only [settle] at h
      split at h
      · rename_i t f
        have free := List.find?_some f
        simp only [List.all_eq_true, Bool.not_eq_true', List.contains_eq_mem, decide_eq_false_iff_not] at free
        refine ih _ _ l ?_ ?_ h
        · intro x m
          rcases c x m with d | d
          · exact .inl (by simp [d])
          · by_cases e : x = t
            · exact .inl (by simp [e])
            · exact .inr ((List.mem_erase_of_ne e).2 d)
        · intro before x after e w hw ha
          rcases List.append_eq_append_iff.1 e with ⟨k, e1, e2⟩ | ⟨k, e1, e2⟩
          · cases k with
            | nil =>
              simp at e1 e2; obtain ⟨rfl, _⟩ := e2; subst e1
              exact (c w ha).elim id fun d => absurd d (free w hw)
            | cons => simp at e2
          · cases k with
            | nil =>
              simp at e1 e2; obtain ⟨rfl, _⟩ := e2; subst e1
              exact (c w ha).elim id fun d => absurd d (free w hw)
            | cons y k => simp at e2; obtain ⟨rfl, _⟩ := e2; exact o before x k e1 w hw ha
      · cases h

/-- **The order is right**: every target comes after those it waits for, and none is left out. -/
theorem order_sound (waits : Nat → List Nat) (all l : List Nat) (h : order waits all = .ok l) :
    InOrder waits all l ∧ ∀ t ∈ all, t ∈ l :=
  settle_sound waits all _ all [] l (fun _ m => .inr m) (by intro b t a e; simp at e) h

theorem settle_stuck (waits : Nat → List Nat) : ∀ n rest done s, rest.length ≤ n → settle waits n rest done = .error s →
    s ≠ [] ∧ ∀ t ∈ s, ∃ w ∈ waits t, w ∈ s := by
  intro n
  induction n with
  | zero => intro rest done s len h; cases rest <;> simp [settle] at h len
  | succ n ih =>
    intro rest done s len h
    cases rest with
    | nil => simp [settle] at h
    | cons a r =>
      simp only [settle] at h
      split at h
      · rename_i t f
        refine ih _ _ s ?_ h
        have := List.length_erase_of_mem (List.mem_of_find?_eq_some f); simp at this len ⊢; omega
      · rename_i f
        simp only [Except.error.injEq] at h; subst h
        refine ⟨by simp, fun t m => ?_⟩
        have q := List.find?_eq_none.1 f t m
        simp only [List.all_eq_true, Bool.not_eq_true', List.contains_eq_mem, decide_eq_false_iff_not] at q
        exact Classical.byContradiction fun no => q fun w hw d => no ⟨w, hw, d⟩

/-- **A refusal is deserved**: each of the targets named waits for another one named, so they go round in a circle. -/
theorem order_refusal (waits : Nat → List Nat) (all s : List Nat) (h : order waits all = .error s) :
    s ≠ [] ∧ ∀ t ∈ s, ∃ w ∈ waits t, w ∈ s :=
  settle_stuck waits _ all [] s (Nat.le_refl _) h

/-! ## The rules refuse something -/

def mm : Dim := { length := 1 }
def gram : Dim := { mass := 1 }
/-- Parameters 0 and 1 are lengths, 2 counts, 3 has no unit. -/
def sample : Nat → Option Dim | 0 | 1 => some mm | 2 => some Dim.none | _ => none

theorem length_plus_mass : (Term.add (.par 0) (.given 3 gram)).unit sample = .clash := by decide
theorem square_for_length : alike ((Term.mul (.par 0) (.par 1)).unit sample) ((Term.par 1).unit sample) = .clash := by decide
theorem plain_beside_length : (Term.add (.par 0) (.plain 50)).unit sample = .is mm false := by decide
theorem each_hole : alike ((Term.mul (.par 2) (.plain 12)).unit sample) ((Term.par 0).unit sample) = .is mm false := by decide
theorem hidden_size : alike ((Term.mul (.mul (.par 0) (.par 1)) (.plain 20)).unit sample) ((Term.par 0).unit sample) = .ask := by decide

end Params

#print axioms Params.sub_add
#print axioms Params.add_sub
#print axioms Params.sub_sub
#print axioms Params.factor_sub
#print axioms Params.scaled_le
#print axioms Params.scaled_size
#print axioms Params.scaled_least
#print axioms Params.scaled_most
#print axioms Params.scaled_div
#print axioms Params.same_in_every_unit
#print axioms Params.alike_sound
#print axioms Params.product_sound
#print axioms Params.unit_sound
#print axioms Params.comparison_in_every_unit
#print axioms Params.rule_unit_sound
#print axioms Params.degree_zero
#print axioms Params.degree_one
#print axioms Params.limit_exact
#print axioms Params.limits_sound
#print axioms Params.snap_sound
#print axioms Params.narrow_has
#print axioms Params.foldl_has
#print axioms Params.room_sound
#print axioms Params.room_inside
#print axioms Params.settle_sound
#print axioms Params.order_sound
#print axioms Params.settle_stuck
#print axioms Params.order_refusal
#print axioms Params.length_plus_mass
#print axioms Params.square_for_length
#print axioms Params.plain_beside_length
#print axioms Params.each_hole
#print axioms Params.hidden_size
