import Analysis
import Cube
import Elastic

/-!
# The count

What `count` in `core/analysis/src/check.rs` adds up, and why the two numbers made from it lie on either side of the truth.
The oracle runs this very definition, and the Rust code is compared with it, sum by sum, on the problems in `corpus/`.

Everything is a fraction here and a whole number there; the data are whole numbers in both. Lengths, forces and stiffnesses are
counted in the steps of the Rust code, which are powers of two, so a stiffness here has those steps in it already.
-/
namespace Analysis

/-- What the corners of one cube carry: `u c a` is the value of corner `c` in direction `a`. -/
abbrev Eight := Fin 8 → Nat → Rat

def four (k e : Fin 4 → Rat) : Rat := k 0 * e 0 + k 1 * e 1 + k 2 * e 2 + k 3 * e 3

/-- Adding up over a list. -/
def sum {A : Type} (l : List A) (f : A → Rat) : Rat := l.foldr (fun a s => f a + s) 0

/-- What a kind of cube has to prove about itself. `energy` and `cost` are 144 times the true ones, by the stiffness they go with. -/
structure Kind where
  axes : Nat
  energy : Eight → Fin 4 → Rat
  cost : Eight → Fin 4 → Rat
  balanced : Eight → Bool
  work : Eight → Eight → Rat
  form : (Fin 4 → Rat) → Eight → Eight → Rat
  worked : ∀ f u, work f u = sum (List.finRange 8) fun c => sum (List.range axes) fun a => f c a * u c a
  symm : ∀ k u v, form k u v = form k v u
  sub : ∀ k u v w, form k (fun c a => u c a - v c a) w = form k u w - form k v w
  own : ∀ k u, form k u u = four k (energy u) / 144
  nonneg : ∀ k u, (∀ n, 0 < k n) → 0 ≤ form k u u
  paid : ∀ k j f u, (∀ n, 0 < k n) → (∀ n, 1 ≤ k n * j n) → balanced f = true → 2 * work f u ≤ form k u u + four j (cost f) / 144

/-! ## The two kinds -/

section
open Elastic

def moves (u : Eight) : Moves := fun c a => u c a.val
def stiffOf (k : Fin 4 → Rat) : Stiff := ⟨k 0, k 1, k 2, k 3⟩

def solidEnergy (u : Eight) : Fin 4 → Rat :=
  let a := on (moves u) 0; let b := on (moves u) 1; let c := on (moves u) 2
  fun
  | 0 => 9 * (mx a + my b + mz c) ^ 2
  | 1 => 6 * ((mx a - my b) ^ 2 + (my b - mz c) ^ 2 + (mz c - mx a) ^ 2)
      + 9 * ((my c + mz b) ^ 2 + (mz a + mx c) ^ 2 + (mx b + my a) ^ 2)
      + 3 * ((mxy b - mzx c) ^ 2 + (myz c - mxy a) ^ 2 + (mzx a - myz b) ^ 2)
      + 3 * ((mzx b + mxy c) ^ 2 + (mxy c + myz a) ^ 2 + (myz a + mzx b) ^ 2)
  | 2 => 3 * ((mxy b + mzx c) ^ 2 + (myz c + mxy a) ^ 2 + (mzx a + myz b) ^ 2)
  | 3 => mxyz a ^ 2 + mxyz b ^ 2 + mxyz c ^ 2

def solidCost (f : Eight) : Fin 4 → Rat :=
  let a := on (moves f) 0; let b := on (moves f) 1; let c := on (moves f) 2
  fun
  | 0 => 4 * (mx a + my b + mz c) ^ 2
  | 1 => 6 * ((mx a - my b) ^ 2 + (my b - mz c) ^ 2 + (mz c - mx a) ^ 2)
      + 36 * (my c ^ 2 + mz a ^ 2 + mx b ^ 2)
      + 27 * ((mxy b - mzx c) ^ 2 + (myz c - mxy a) ^ 2 + (mzx a - myz b) ^ 2)
      + 27 * ((mzx b + mxy c - myz a) ^ 2 + (mxy c + myz a - mzx b) ^ 2 + (myz a + mzx b - mxy c) ^ 2)
  | 2 => 27 * ((mxy b + mzx c) ^ 2 + (myz c + mxy a) ^ 2 + (mzx a + myz b) ^ 2)
  | 3 => 324 * (mxyz a ^ 2 + mxyz b ^ 2 + mxyz c ^ 2)

def solidBalanced (f : Eight) : Bool :=
  let a := on (moves f) 0; let b := on (moves f) 1; let c := on (moves f) 2
  m0 a == 0 && m0 b == 0 && m0 c == 0 && my c == mz b && mz a == mx c && mx b == my a

theorem work_sub (f u v : Moves) : work f (fun c a => u c a - v c a) = work f u - work f v := by
  simp only [work]; grind

def solid : Kind where
  axes := 3
  energy := solidEnergy
  cost := solidCost
  balanced := solidBalanced
  work f u := work (moves f) (moves u)
  form k u v := work (pull (stiffOf k) (moves u)) (moves v)
  worked f u := by
    have l : List.finRange 8 = [0, 1, 2, 3, 4, 5, 6, 7] := by decide
    have r : List.range 3 = [0, 1, 2] := by decide
    simp only [l, r, sum, List.foldr, Elastic.work, moves, show (0 : Fin 3).val = 0 from rfl, show (1 : Fin 3).val = 1 from rfl,
      show (2 : Fin 3).val = 2 from rfl]; grind
  symm k u v := symmetric _ _ _
  sub k u v w := by
    rw [symmetric, symmetric _ (moves u), symmetric _ (moves v)]; exact work_sub _ _ _
  own k u := by
    rw [work_pull]; simp only [Elastic.energy, four, solidEnergy, stiffOf]
    generalize k 0 = p; generalize k 1 = q; generalize k 2 = r; generalize k 3 = s; grind
  nonneg k u h := by rw [work_pull]; exact Elastic.nonneg _ ⟨h 0, h 1, h 2, h 3⟩ _
  paid k j f u hk hj hf := by
    simp only [solidBalanced, Bool.and_eq_true, beq_iff_eq] at hf
    obtain ⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩ := hf
    have := Elastic.paid (stiffOf k) (stiffOf j) ⟨hk 0, hk 1, hk 2, hk 3⟩ ⟨hj 0, hj 1, hj 2, hj 3⟩ (moves f) (moves u)
      ⟨h1, h2, h3, h4, h5, h6⟩
    have same : Elastic.cost (stiffOf j) (moves f) = four j (solidCost f) / 144 := by
      simp only [Elastic.cost, four, solidCost, stiffOf]
      generalize j 0 = p; generalize j 1 = q; generalize j 2 = r; generalize j 3 = s; grind
    rw [work_pull, ← same]; exact this

end

section
open Cube

def values (u : Eight) : Corner → Rat := fun c => u c 0

def fluxEnergy (u : Eight) : Fin 4 → Rat
  | 0 => let v := values u
    9 * (mx v ^ 2 + my v ^ 2 + mz v ^ 2) + 6 * (mxy v ^ 2 + myz v ^ 2 + mzx v ^ 2) + 3 * mxyz v ^ 2
  | _ => 0

def fluxCost (f : Eight) : Fin 4 → Rat
  | 0 => let v := values f
    36 * (mx v ^ 2 + my v ^ 2 + mz v ^ 2) + 54 * (mxy v ^ 2 + myz v ^ 2 + mzx v ^ 2) + 108 * mxyz v ^ 2
  | _ => 0

def fluxForm (u v : Corner → Rat) : Rat :=
  (3 / 4 * (mx u * mx v + my u * my v + mz u * mz v) + 1 / 2 * (mxy u * mxy v + myz u * myz v + mzx u * mzx v)
    + 1 / 4 * (mxyz u * mxyz v)) / 12

def flux : Kind where
  axes := 1
  energy := fluxEnergy
  cost := fluxCost
  balanced f := m0 (values f) == 0
  work f u := work (values f) (values u)
  form k u v := k 0 * fluxForm (values u) (values v)
  worked f u := by
    have l : List.finRange 8 = [0, 1, 2, 3, 4, 5, 6, 7] := by decide
    have r : List.range 1 = [0] := by decide
    simp only [l, r, sum, List.foldr, Cube.work, values]; grind
  symm k u v := by simp only [fluxForm]; grind
  sub k u v w := by
    have a : mx (values fun c a => u c a - v c a) = mx (values u) - mx (values v) := by simp only [values, mx]; grind
    have b : my (values fun c a => u c a - v c a) = my (values u) - my (values v) := by simp only [values, my]; grind
    have c : mz (values fun c a => u c a - v c a) = mz (values u) - mz (values v) := by simp only [values, mz]; grind
    have d : mxy (values fun c a => u c a - v c a) = mxy (values u) - mxy (values v) := by simp only [values, mxy]; grind
    have e : myz (values fun c a => u c a - v c a) = myz (values u) - myz (values v) := by simp only [values, myz]; grind
    have f : mzx (values fun c a => u c a - v c a) = mzx (values u) - mzx (values v) := by simp only [values, mzx]; grind
    have g : mxyz (values fun c a => u c a - v c a) = mxyz (values u) - mxyz (values v) := by simp only [values, mxyz]; grind
    simp only [fluxForm, a, b, c, d, e, f, g]; grind
  own k u := by simp only [fluxForm, four, fluxEnergy]; grind
  nonneg k u h := by
    have := Cube.nonneg (values u); rw [modes] at this
    exact Rat.mul_nonneg (Rat.le_of_lt (h 0)) (by simp only [fluxForm]; grind)
  paid k j f u hk hj hf := by
    have := Cube.paid (hk 0) (hj 0) (values f) (values u) (by simpa using hf)
    rw [modes] at this; simp only [fluxForm, four, fluxCost, Cube.cost] at *; grind

end

/-! ## A whole part -/

/-- One cube of the part. `share` is what it takes of the load. -/
structure Cell where
  corner : Fin 8 → Nat
  /-- In steps of `2 ^ -20`. -/
  full : Nat
  material : Nat
  share : Eight

/-- One value at a node, or one of its three. -/
structure Spot where
  load : Rat
  held : Bool
  pull : Nat
  /-- The answer that is checked. -/
  value : Rat
  /-- What flows into the film. -/
  film : Rat

structure Part where
  kind : Kind
  cells : List Cell
  /-- Values are numbered node by node, the three of a node side by side. -/
  spots : Nat → Spot
  many : Nat

variable (P : Part)

/-- What a cube sees of values that are numbered. -/
def Part.see (e : Cell) (u : Nat → Rat) : Eight := fun c a => u (e.corner c * P.kind.axes + a)

/-- One over a whole number, in steps of `2 ^ -40`, rounded up. -/
def over (n : Nat) : Nat := (2 ^ 40 + n - 1) / n

theorem over_enough {n : Nat} (h : 0 < n) : 2 ^ 40 ≤ over n * n := by
  have h1 := Nat.div_add_mod (2 ^ 40 + n - 1) n
  have h2 := Nat.mod_lt (2 ^ 40 + n - 1) h
  rw [Nat.mul_comm] at h1
  simp only [over]; omega

/-- Everything the bounds are made of. -/
structure Count where
  /-- By material, then by stiffness. -/
  energy : Nat → Fin 4 → Rat
  cost : Nat → Fin 4 → Rat
  work : Rat
  filmEnergy : Rat
  filmCost : Rat
  rest : Rat

/-- What all shares together leave at one value. -/
def Part.left (i : Nat) : Rat :=
  sum P.cells (fun e => sum (List.finRange 8) fun c => sum (List.range P.kind.axes) fun a =>
    if e.corner c * P.kind.axes + a = i then e.share c a else 0) + (P.spots i).film - (P.spots i).load

def Part.fair : Bool :=
  P.cells.all (fun e => decide (0 < e.full) && P.kind.balanced e.share
    && (List.finRange 8).all fun c => (List.range P.kind.axes).all fun a => decide (e.corner c * P.kind.axes + a < P.many))
  && (List.range P.many).all fun i =>
    ((P.spots i).held || P.left i == 0) && (decide (0 < (P.spots i).pull) || (P.spots i).film == 0)

def Part.count : Option Count :=
  if P.fair then
    let field := fun i => (P.spots i).value
    some {
      energy := fun m j => sum P.cells fun e => if e.material = m then e.full * P.kind.energy (P.see e field) j else 0
      cost := fun m j => sum P.cells fun e => if e.material = m then over e.full * P.kind.cost e.share j else 0
      work := sum (List.range P.many) fun i => (P.spots i).load * (P.spots i).value
      filmEnergy := sum (List.range P.many) fun i => (P.spots i).pull * (P.spots i).value ^ 2
      filmCost := sum (List.range P.many) fun i => over (P.spots i).pull * (P.spots i).film ^ 2
      rest := sum (List.range P.many) fun i => if (P.spots i).held then P.left i * (P.spots i).value else 0 }
  else none

/-! ## What the count says -/

theorem sum_cons {A : Type} (a : A) (l : List A) (f : A → Rat) : sum (a :: l) f = f a + sum l f := rfl

theorem sum_add {A : Type} (l : List A) (f g : A → Rat) : sum l (fun a => f a + g a) = sum l f + sum l g := by
  induction l with | nil => simp only [sum, List.foldr]; grind | cons a l h => simp only [sum_cons, h]; grind

theorem sum_sub {A : Type} (l : List A) (f g : A → Rat) : sum l (fun a => f a - g a) = sum l f - sum l g := by
  induction l with | nil => simp only [sum, List.foldr]; grind | cons a l h => simp only [sum_cons, h]; grind

theorem sum_mul {A : Type} (l : List A) (c : Rat) (f : A → Rat) : sum l (fun a => c * f a) = c * sum l f := by
  induction l with | nil => simp only [sum, List.foldr]; grind | cons a l h => simp only [sum_cons, h]; grind

theorem sum_le {A : Type} (l : List A) (f g : A → Rat) (h : ∀ a, a ∈ l → f a ≤ g a) : sum l f ≤ sum l g := by
  induction l with
  | nil => exact Rat.le_refl
  | cons a l ih =>
    have := h a (by simp); have := ih fun b hb => h b (by simp [hb])
    simp only [sum_cons]; grind

theorem sum_eq {A : Type} (l : List A) (f g : A → Rat) (h : ∀ a, a ∈ l → f a = g a) : sum l f = sum l g := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [sum_cons, h a (by simp), ih fun b hb => h b (by simp [hb])]

theorem sum_zero {A : Type} (l : List A) : sum l (fun _ => (0 : Rat)) = 0 := by
  induction l with | nil => rfl | cons a l h => simp only [sum_cons, h]; grind

theorem sum_swap {A B : Type} (l : List A) (r : List B) (f : A → B → Rat) :
    sum l (fun a => sum r (f a)) = sum r fun b => sum l fun a => f a b := by
  induction l with
  | nil => simp only [sum, List.foldr]; exact (sum_zero r).symm
  | cons a l h => simp only [sum_cons, h, sum_add]

/-- Picking one place out of a list of places gives what is there. -/
theorem sum_pick (n i : Nat) (f : Nat → Rat) (h : i < n) : sum (List.range n) (fun j => if i = j then f j else 0) = f i := by
  have app {A : Type} (l r : List A) (g : A → Rat) : sum (l ++ r) g = sum l g + sum r g := by
    induction l with | nil => simp only [sum, List.nil_append, List.foldr]; grind | cons a l ih => simp only [List.cons_append, sum_cons, ih]; grind
  induction n with
  | zero => omega
  | succ n ih =>
    rw [List.range_succ, app, show ∀ g : Nat → Rat, sum [n] g = g n from fun g => by simp only [sum, List.foldr]; grind]
    by_cases e : i = n
    · subst e
      rw [sum_eq _ _ (fun _ => 0) fun j hj => by have := List.mem_range.mp hj; rw [ite_eq_right (by omega)], sum_zero]; grind
    · rw [ih (by omega), ite_eq_right e]; grind

/-- By how much a cube counts. -/
def Cell.part (e : Cell) : Rat := (e.full : Rat) / 2 ^ 20

/-- The energy of the whole part between two sets of values. `K` has the four stiffnesses of each material. This is what the
solver's large matrix stands for. -/
def Part.form (K : Nat → Fin 4 → Rat) (u v : Nat → Rat) : Rat :=
  sum P.cells (fun e => e.part * P.kind.form (K e.material) (P.see e u) (P.see e v))
    + sum (List.range P.many) fun i => (P.spots i).pull * (u i * v i)

def Part.load (y : Nat → Rat) : Rat := sum (List.range P.many) fun i => (P.spots i).load * y i

/-- Zero wherever a value is given. -/
def Part.Free (y : Nat → Rat) : Prop := ∀ i, i < P.many → (P.spots i).held = true → y i = 0

theorem square_nonneg (x : Rat) : 0 ≤ x ^ 2 := Lean.Grind.OrderedRing.sq_nonneg

theorem natCast_nonneg (n : Nat) : (0 : Rat) ≤ n := by exact_mod_cast Nat.zero_le n

theorem part_nonneg (e : Cell) : 0 ≤ e.part := by
  have := natCast_nonneg e.full; simp only [Cell.part]; grind

def Part.asEnergy (K : Nat → Fin 4 → Rat) (hK : ∀ m n, 0 < K m n) : Energy (Nat → Rat) where
  sub u v := fun i => u i - v i
  a := P.form K
  symm u v := by
    simp only [Part.form]; congr 1
    · exact sum_eq _ _ _ fun e _ => by rw [P.kind.symm]
    · exact sum_eq _ _ _ fun i _ => by grind
  sub_left u v w := by
    simp only [Part.form]
    have h1 : sum P.cells (fun e => e.part * P.kind.form (K e.material) (P.see e fun i => u i - v i) (P.see e w)) =
        sum P.cells fun e => e.part * P.kind.form (K e.material) (P.see e u) (P.see e w)
          - e.part * P.kind.form (K e.material) (P.see e v) (P.see e w) :=
      sum_eq _ _ _ fun e _ => by
        rw [show P.see e (fun i => u i - v i) = fun c a => P.see e u c a - P.see e v c a from rfl, P.kind.sub]; grind
    have h2 : sum (List.range P.many) (fun i => ((P.spots i).pull : Rat) * ((u i - v i) * w i)) =
        sum (List.range P.many) fun i => (P.spots i).pull * (u i * w i) - (P.spots i).pull * (v i * w i) :=
      sum_eq _ _ _ fun i _ => by grind
    rw [h1, h2, sum_sub, sum_sub]; grind
  nonneg u := by
    simp only [Part.form]
    have h1 := sum_le P.cells (fun _ => 0) (fun e => e.part * P.kind.form (K e.material) (P.see e u) (P.see e u)) fun e _ =>
      Rat.mul_nonneg (part_nonneg e) (P.kind.nonneg _ _ (hK _))
    have h2 := sum_le (List.range P.many) (fun _ => 0) (fun i => ((P.spots i).pull : Rat) * (u i * u i)) fun i _ =>
      Rat.mul_nonneg (natCast_nonneg _) (by have := square_nonneg (u i); grind)
    rw [sum_zero] at h1 h2; grind

/-- Adding up by material and then over the materials is adding up over the cubes. -/
theorem by_material (l : List Cell) (M : Nat) (h : ∀ e, e ∈ l → e.material < M) (k : Nat → Fin 4 → Rat) (f : Cell → Fin 4 → Rat) :
    sum (List.range M) (fun m => four (k m) fun j => sum l fun e => if e.material = m then f e j else 0)
      = sum l fun e => four (k e.material) (f e) := by
  have one (m : Nat) : four (k m) (fun j => sum l fun e => if e.material = m then f e j else 0)
      = sum l fun e => if e.material = m then four (k m) (f e) else 0 := by
    simp only [four, ← sum_mul, ← sum_add]
    exact sum_eq _ _ _ fun e _ => by by_cases c : e.material = m <;> simp only [c, ite_true, ite_false] <;> grind
  rw [sum_eq _ _ _ fun m _ => one m, sum_swap]
  exact sum_eq _ _ _ fun e he => sum_pick M e.material (fun m => four (k m) (f e)) (h e he)

/-- The two numbers. The Rust code makes them from the same sums, with every `K` and `J` rounded up. -/
def Count.least (c : Count) (M : Nat) (K : Nat → Fin 4 → Rat) : Rat :=
  2 * c.work - (sum (List.range M) (fun m => four (K m) (c.energy m)) / (144 * 2 ^ 20) + c.filmEnergy)
def Count.most (c : Count) (M : Nat) (J : Nat → Fin 4 → Rat) : Rat :=
  sum (List.range M) (fun m => four (J m) (c.cost m)) / (144 * 2 ^ 20) + c.filmCost / 2 ^ 40 - 2 * c.rest

variable {P}

theorem free_off {u : Nat → Rat} (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    P.Free fun i => u i - (P.spots i).value := fun i hi h => by
  show u i - (P.spots i).value = 0
  rw [given i hi h]; grind

theorem load_off (u : Nat → Rat) :
    P.load (fun i => u i - (P.spots i).value) = P.load u - P.load fun i => (P.spots i).value := by
  simp only [Part.load, ← sum_sub]; exact sum_eq _ _ _ fun i _ => by grind

theorem least_is {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K : Nat → Fin 4 → Rat} (hK : ∀ m n, 0 < K m n) :
    c.least M K = value (P.asEnergy K hK) P.load fun i => (P.spots i).value := by
  simp only [Part.count] at hc
  split at hc
  case isFalse => exact absurd hc (by simp)
  case isTrue fair =>
  have hc := (Option.some.inj hc).symm
  have w : c.work = P.load fun i => (P.spots i).value := by rw [hc]; rfl
  have m := by_material P.cells M hM K fun e => fun j => (e.full : Rat) * P.kind.energy (P.see e fun i => (P.spots i).value) j
  have e1 : sum P.cells (fun e => e.part * P.kind.form (K e.material) (P.see e fun i => (P.spots i).value) (P.see e fun i => (P.spots i).value))
      = 1 / (144 * 2 ^ 20) * sum P.cells fun e => four (K e.material) fun j =>
          (e.full : Rat) * P.kind.energy (P.see e fun i => (P.spots i).value) j := by
    rw [← sum_mul]; exact sum_eq _ _ _ fun e _ => by rw [P.kind.own]; simp only [Cell.part, four]; grind
  have f : c.filmEnergy = sum (List.range P.many) fun i => (P.spots i).pull * ((P.spots i).value * (P.spots i).value) := by
    rw [hc]; exact sum_eq _ _ _ fun i _ => by grind
  simp only [Count.least, value]
  rw [show (P.asEnergy K hK).a = P.form K from rfl]
  simp only [Part.form]
  rw [e1, w, f, ← m, show c.energy = _ from by rw [hc]]; grind

/-- From below: any answer will do that has the values that are given. -/
theorem least_holds {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K : Nat → Fin 4 → Rat} (hK : ∀ m n, 0 < K m n) {u : Nat → Rat}
    (truth : Solves (P.asEnergy K hK) P.Free P.load u)
    (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    c.least M K ≤ value (P.asEnergy K hK) P.load u := by
  rw [least_is hc hM hK]
  exact below (P.asEnergy K hK) truth (free_off given) (load_off u)

/-- From above: any shares will do that balance, and that add up to the load wherever nothing is given. -/
theorem most_holds {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K J : Nat → Fin 4 → Rat} (hK : ∀ m n, 0 < K m n) (hJ : ∀ m n, 1 ≤ K m n * J m n) {u : Nat → Rat}
    (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    value (P.asEnergy K hK) P.load u ≤ c.most M J := by
  simp only [Part.count] at hc
  split at hc
  case isFalse => exact absurd hc (by simp)
  case isTrue fair =>
  have hc := (Option.some.inj hc).symm
  simp only [Part.fair, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq, List.mem_range, Bool.or_eq_true, beq_iff_eq] at fair
  obtain ⟨cells, spots⟩ := fair
  let share (y : Nat → Rat) : Rat :=
    sum P.cells (fun e => P.kind.work e.share (P.see e y)) + sum (List.range P.many) fun i => (P.spots i).film * y i
  let cost : Rat := sum P.cells (fun e => over e.full * four (J e.material) (P.kind.cost e.share)) / (144 * 2 ^ 20)
    + sum (List.range P.many) (fun i => over (P.spots i).pull * (P.spots i).film ^ 2) / 2 ^ 40
  have enough {n : Nat} (h : 0 < n) : (2 : Rat) ^ 40 ≤ over n * n := by exact_mod_cast over_enough h
  have pos {n : Nat} (h : 0 < n) : (0 : Rat) < n := by exact_mod_cast h
  -- Each cube pays for its share, and each film for its flow.
  have paid (y : Nat → Rat) : 2 * share y ≤ P.form K y y + cost := by
    have h1 := sum_le P.cells (fun e => 2 * P.kind.work e.share (P.see e y))
      (fun e => e.part * P.kind.form (K e.material) (P.see e y) (P.see e y)
        + 1 / (144 * 2 ^ 20) * (over e.full * four (J e.material) (P.kind.cost e.share))) fun e he => by
      obtain ⟨⟨full, bal⟩, _⟩ := cells e he
      have fp := pos full
      have pp : 0 < e.part := by simp only [Cell.part]; grind
      have op := enough full
      have := P.kind.paid (fun n => e.part * K e.material n) (fun n => over e.full / 2 ^ 20 * J e.material n) e.share (P.see e y)
        (fun n => Rat.mul_pos pp (hK _ n))
        (fun n => by
          have a : 1 ≤ e.part * (over e.full / 2 ^ 20) := by simp only [Cell.part]; grind
          have b := Rat.mul_le_mul_of_nonneg_left (hJ e.material n) (show 0 ≤ e.part * (over e.full / 2 ^ 20) by grind)
          grind) bal
      rw [P.kind.own] at this ⊢
      simp only [four] at *; grind
    have h2 := sum_le (List.range P.many) (fun i => 2 * ((P.spots i).film * y i))
      (fun i => (P.spots i).pull * (y i * y i) + 1 / 2 ^ 40 * (over (P.spots i).pull * (P.spots i).film ^ 2)) fun i hi => by
      rcases (spots i (List.mem_range.mp hi)).2 with h | h
      · have := Cube.film_paid (pos h) (j := over (P.spots i).pull / 2 ^ 40) (by have := enough h; grind) (P.spots i).film (y i)
        grind
      · have a := Rat.mul_nonneg (natCast_nonneg (P.spots i).pull) (square_nonneg (y i))
        rw [h]; grind
    rw [sum_mul, sum_add, sum_mul] at h1 h2
    simp only [share, cost, Part.form]; grind
  -- Together they are the load, and what is left at given values is known.
  have adds : share u = P.load u + c.rest := by
    have h1 : sum P.cells (fun e => P.kind.work e.share (P.see e u)) = sum (List.range P.many) fun i =>
        sum P.cells (fun e => sum (List.finRange 8) fun c => sum (List.range P.kind.axes) fun a =>
          if e.corner c * P.kind.axes + a = i then e.share c a else 0) * u i := by
      have r (i : Nat) (x : Rat) : x * u i = u i * x := Rat.mul_comm _ _
      rw [sum_eq (List.range P.many) _ _ fun i _ => r i _]
      simp only [← sum_mul]
      refine Eq.trans ?_ (sum_swap P.cells (List.range P.many) _)
      exact sum_eq _ _ _ fun e he => by
        rw [P.kind.worked]
        refine Eq.trans ?_ (sum_swap (List.finRange 8) (List.range P.many) _)
        exact sum_eq _ _ _ fun c hc => by
          refine Eq.trans ?_ (sum_swap (List.range P.kind.axes) (List.range P.many) _)
          exact sum_eq _ _ _ fun a ha => by
            have := sum_pick P.many (e.corner c * P.kind.axes + a) (fun i => u i * e.share c a)
              ((cells e he).2 c hc a (List.mem_range.mp ha))
            rw [show e.share c a * P.see e u c a = u (e.corner c * P.kind.axes + a) * e.share c a from Rat.mul_comm _ _, ← this]
            exact sum_eq _ _ _ fun i _ => by split <;> grind
    have h2 : c.rest = sum (List.range P.many) fun i => P.left i * u i := by
      rw [hc]; exact sum_eq _ _ _ fun i hi => by
        have hi := List.mem_range.mp hi
        cases h : (P.spots i).held with
        | true => rw [given i hi h]; simp
        | false =>
          rcases (spots i hi).1 with g | g
          · rw [h] at g; exact absurd g (by simp)
          · rw [g]; simp
    simp only [share, Part.load]
    rw [h1, h2, ← sum_add, ← sum_add]
    exact sum_eq _ _ _ fun i _ => by simp only [Part.left]; grind
  have high := above (P.asEnergy K hK) ⟨share, cost, c.rest, paid, adds⟩
  have m := by_material P.cells M hM J fun e => fun j => (over e.full : Rat) * P.kind.cost e.share j
  have same : c.most M J = cost - 2 * c.rest := by
    have q : sum P.cells (fun e => over e.full * four (J e.material) (P.kind.cost e.share))
        = sum P.cells fun e => four (J e.material) fun j => (over e.full : Rat) * P.kind.cost e.share j :=
      sum_eq _ _ _ fun e _ => by simp only [four]; grind
    simp only [Count.most, cost]
    rw [q, ← m, show c.cost = _ from by rw [hc], show c.filmCost = _ from by rw [hc]]
  rw [same]; exact high

/-- Both at once: how far the answer is from the true one, as energy. -/
theorem answer_off {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K J : Nat → Fin 4 → Rat} (hK : ∀ m n, 0 < K m n) (hJ : ∀ m n, 1 ≤ K m n * J m n) {u : Nat → Rat}
    (truth : Solves (P.asEnergy K hK) P.Free P.load u)
    (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    let e := fun i => u i - (P.spots i).value
    P.form K e e ≤ c.most M J - c.least M K := by
  intro e
  have high := most_holds hc hM hK hJ given
  have low := least_is hc hM hK
  have gap := short (P.asEnergy K hK) (x := fun i => (P.spots i).value) truth (free_off given) (load_off u)
  rw [← low] at gap
  have : P.form K e e = (P.asEnergy K hK).a e e := rfl
  rw [this, show e = (P.asEnergy K hK).sub u fun i => (P.spots i).value from rfl, ← gap]; grind

end Analysis

#print axioms Analysis.work_sub
#print axioms Analysis.over_enough
#print axioms Analysis.sum_cons
#print axioms Analysis.sum_add
#print axioms Analysis.sum_sub
#print axioms Analysis.sum_mul
#print axioms Analysis.sum_le
#print axioms Analysis.sum_eq
#print axioms Analysis.sum_zero
#print axioms Analysis.sum_swap
#print axioms Analysis.sum_pick
#print axioms Analysis.square_nonneg
#print axioms Analysis.natCast_nonneg
#print axioms Analysis.part_nonneg
#print axioms Analysis.by_material
#print axioms Analysis.free_off
#print axioms Analysis.load_off
#print axioms Analysis.least_is
#print axioms Analysis.least_holds
#print axioms Analysis.most_holds
#print axioms Analysis.answer_off
