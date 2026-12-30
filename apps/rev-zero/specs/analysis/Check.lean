import Analysis
import Cube
import Elastic
import Forms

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

/-- What a kind of cube has to prove about itself. It falls apart into tables; `modes` are the numbers that each table works on,
and `loads` is what forces put on it. -/
structure Kind where
  axes : Nat
  tables : Nat
  size : Nat → Nat
  modes : Eight → Nat → Nat → Rat
  loads : Eight → Nat → Nat → Rat
  balanced : Eight → Bool
  work : Eight → Eight → Rat
  worked : ∀ f u, work f u = sum (List.finRange 8) fun c => sum (List.range axes) fun a => f c a * u c a
  sub : ∀ u v k i, modes (fun c a => u c a - v c a) k i = modes u k i - modes v k i
  apart : ∀ f u, balanced f = true →
    16 * work f u = sum (List.range tables) fun k => sum (List.range (size k)) fun i => modes u k i * loads f k i

/-- The tables of one material, and the energy of one cube of it between two sets of values. -/
def Kind.form (T : Kind) (K : Nat → Table) (u v : Eight) : Rat :=
  sum (List.range T.tables) fun k => quad (T.size k) (K k) (T.modes u k) (T.modes v k)

/-- What the shares of one cube ask for, by the tables `J`. -/
def Kind.price (T : Kind) (J : Nat → Table) (f : Eight) : Rat :=
  sum (List.range T.tables) fun k => quad (T.size k) (J k) (T.loads f k) (T.loads f k)

/-- What is asked of the tables of a material: they are symmetric, and `J` pays for whatever forces do. -/
structure Kind.Fair (T : Kind) (K J : Nat → Table) : Prop where
  mirror : ∀ k, Mirror (K k)
  pays : ∀ k, k < T.tables → Pays (T.size k) (K k) (J k)

theorem pays_nonneg {n : Nat} {K J : Table} (h : Pays n K J) (x : Nat → Rat) : 0 ≤ quad n K x x := by
  have p := h x fun _ => 0
  have e : quad n J (fun _ => 0) (fun _ => 0) = 0 := by have := quad_scale n J 0 fun _ => 0; grind
  rw [e, sum_eq _ _ (fun _ => 0) (fun _ _ => by grind), sum_zero] at p; grind

theorem Kind.symm {T : Kind} {K : Nat → Table} (h : ∀ k, Mirror (K k)) (u v : Eight) : T.form K u v = T.form K v u :=
  sum_eq _ _ _ fun k _ => quad_mirror (h k) _ _

theorem Kind.form_sub (T : Kind) (K : Nat → Table) (u v w : Eight) :
    T.form K (fun c a => u c a - v c a) w = T.form K u w - T.form K v w := by
  simp only [Kind.form, ← sum_sub]
  exact sum_eq _ _ _ fun k _ => by
    rw [← quad_sub]; congr 1; funext i; exact T.sub u v k i

theorem Kind.nonneg {T : Kind} {K J : Nat → Table} (h : T.Fair K J) (u : Eight) : 0 ≤ T.form K u u := by
  have := sum_le (List.range T.tables) (fun _ => 0) (fun k => quad (T.size k) (K k) (T.modes u k) (T.modes u k)) fun k hk =>
    pays_nonneg (h.pays k (List.mem_range.mp hk)) _
  rw [sum_zero] at this; exact this

/-- `a` says how full the cube is, and `b` is at least one over it. -/
theorem Kind.paid {T : Kind} {K J : Nat → Table} (h : T.Fair K J) {a b : Rat} (ha : 0 < a) (hab : 1 ≤ a * b) (f u : Eight)
    (hf : T.balanced f = true) : 2 * T.work f u ≤ a * T.form K u u + b * T.price J f / 256 := by
  have w := T.apart f u hf
  have one := sum_le (List.range T.tables) (fun k => 1 / 8 * sum (List.range (T.size k)) fun i => T.modes u k i * T.loads f k i)
    (fun k => a * quad (T.size k) (K k) (T.modes u k) (T.modes u k) + b / 256 * quad (T.size k) (J k) (T.loads f k) (T.loads f k)) fun k hk => by
      have p := (h.pays k (List.mem_range.mp hk)).scaled ha hab (T.modes u k) fun i => 1 / 16 * T.loads f k i
      rw [quad_scale, sum_eq _ _ (fun i => 1 / 16 * (T.modes u k i * T.loads f k i)) (fun _ _ => by grind), sum_mul] at p
      grind
  rw [sum_mul, ← w, sum_add, sum_mul, sum_mul] at one
  simp only [Kind.form, Kind.price]; grind

/-! ## The two kinds -/

section
open Elastic

def moves (u : Eight) : Moves := fun c a => u c a.val

def solidBalanced (f : Eight) : Bool :=
  let a := on (moves f) 0; let b := on (moves f) 1; let c := on (moves f) 2
  m0 a == 0 && m0 b == 0 && m0 c == 0 && my c == mz b && mz a == mx c && mx b == my a

def solid : Kind where
  axes := 3
  tables := 5
  size := Elastic.size
  modes u := Elastic.modes (moves u)
  loads f := Elastic.loads (moves f)
  balanced := solidBalanced
  work f u := Elastic.work (moves f) (moves u)
  worked f u := by
    have l : List.finRange 8 = [0, 1, 2, 3, 4, 5, 6, 7] := by decide
    have r : List.range 3 = [0, 1, 2] := by decide
    simp only [l, r, sum, List.foldr, Elastic.work, moves, show (0 : Fin 3).val = 0 from rfl, show (1 : Fin 3).val = 1 from rfl,
      show (2 : Fin 3).val = 2 from rfl]; grind
  sub u v k i := by
    simp only [Elastic.modes]
    split <;> (try simp only [mx, my, mz, mxy, myz, mzx, mxyz, on, moves]) <;> grind
  apart f u hf := by
    simp only [solidBalanced, Bool.and_eq_true, beq_iff_eq] at hf
    obtain ⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩ := hf
    exact Elastic.work_is _ _ ⟨h1, h2, h3, h4, h5, h6⟩

def values (u : Eight) : Cube.Corner → Rat := fun c => u c 0

def flux : Kind where
  axes := 1
  tables := 3
  size := Cube.size
  modes u := Cube.modes (values u)
  loads f := Cube.loads (values f)
  balanced f := m0 (values f) == 0
  work f u := Cube.work (values f) (values u)
  worked f u := by
    have l : List.finRange 8 = [0, 1, 2, 3, 4, 5, 6, 7] := by decide
    have r : List.range 1 = [0] := by decide
    simp only [l, r, sum, List.foldr, Cube.work, values]; grind
  sub u v k i := by
    simp only [Cube.modes]
    split <;> (try simp only [mx, my, mz, mxy, myz, mzx, mxyz, values]) <;> grind
  apart f u hf := Cube.work_is _ _ (by simpa using hf)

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
  /-- By material, then by table: each product of two of its numbers, added up over the cubes. -/
  energy : Nat → Nat → Table
  cost : Nat → Nat → Table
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
      energy := fun m k i j => sum P.cells fun e =>
        if e.material = m then e.full * (P.kind.modes (P.see e field) k i * P.kind.modes (P.see e field) k j) else 0
      cost := fun m k i j => sum P.cells fun e =>
        if e.material = m then over e.full * (P.kind.loads e.share k i * P.kind.loads e.share k j) else 0
      work := sum (List.range P.many) fun i => (P.spots i).load * (P.spots i).value
      filmEnergy := sum (List.range P.many) fun i => (P.spots i).pull * (P.spots i).value ^ 2
      filmCost := sum (List.range P.many) fun i => over (P.spots i).pull * (P.spots i).film ^ 2
      rest := sum (List.range P.many) fun i => if (P.spots i).held then P.left i * (P.spots i).value else 0 }
  else none

/-! ## What the count says -/

/-- By how much a cube counts. -/
def Cell.part (e : Cell) : Rat := (e.full : Rat) / 2 ^ 20

/-- The energy of the whole part between two sets of values. `K` has the tables of each material. This is what the
solver's large matrix stands for. -/
def Part.form (K : Nat → Nat → Table) (u v : Nat → Rat) : Rat :=
  sum P.cells (fun e => e.part * P.kind.form (K e.material) (P.see e u) (P.see e v))
    + sum (List.range P.many) fun i => (P.spots i).pull * (u i * v i)

def Part.load (y : Nat → Rat) : Rat := sum (List.range P.many) fun i => (P.spots i).load * y i

/-- Zero wherever a value is given. -/
def Part.Free (y : Nat → Rat) : Prop := ∀ i, i < P.many → (P.spots i).held = true → y i = 0

theorem natCast_nonneg (n : Nat) : (0 : Rat) ≤ n := by exact_mod_cast Nat.zero_le n

theorem part_nonneg (e : Cell) : 0 ≤ e.part := by
  have := natCast_nonneg e.full; simp only [Cell.part]; grind

def Part.asEnergy {K J : Nat → Nat → Table} (h : ∀ m, P.kind.Fair (K m) (J m)) : Energy (Nat → Rat) where
  sub u v := fun i => u i - v i
  a := P.form K
  symm u v := by
    simp only [Part.form]; congr 1
    · exact sum_eq _ _ _ fun e _ => by rw [Kind.symm (h _).mirror]
    · exact sum_eq _ _ _ fun i _ => by grind
  sub_left u v w := by
    simp only [Part.form]
    have h1 : sum P.cells (fun e => e.part * P.kind.form (K e.material) (P.see e fun i => u i - v i) (P.see e w)) =
        sum P.cells fun e => e.part * P.kind.form (K e.material) (P.see e u) (P.see e w)
          - e.part * P.kind.form (K e.material) (P.see e v) (P.see e w) :=
      sum_eq _ _ _ fun e _ => by
        rw [show P.see e (fun i => u i - v i) = fun c a => P.see e u c a - P.see e v c a from rfl, Kind.form_sub]; grind
    have h2 : sum (List.range P.many) (fun i => ((P.spots i).pull : Rat) * ((u i - v i) * w i)) =
        sum (List.range P.many) fun i => (P.spots i).pull * (u i * w i) - (P.spots i).pull * (v i * w i) :=
      sum_eq _ _ _ fun i _ => by grind
    rw [h1, h2, sum_sub, sum_sub]; grind
  nonneg u := by
    simp only [Part.form]
    have h1 := sum_le P.cells (fun _ => 0) (fun e => e.part * P.kind.form (K e.material) (P.see e u) (P.see e u)) fun e _ =>
      Rat.mul_nonneg (part_nonneg e) (Kind.nonneg (h _) _)
    have h2 := sum_le (List.range P.many) (fun _ => 0) (fun i => ((P.spots i).pull : Rat) * (u i * u i)) fun i _ =>
      Rat.mul_nonneg (natCast_nonneg _) (by have := square_nonneg (u i); grind)
    rw [sum_zero] at h1 h2; grind

/-- Every number of the tables times the sum that belongs to it. -/
def Kind.against (T : Kind) (A S : Nat → Table) : Rat :=
  sum (List.range T.tables) fun k => sum (List.range (T.size k)) fun i => sum (List.range (T.size k)) fun j => A k i j * S k i j

/-- Adding up by material and then over the materials is adding up over the cubes. -/
theorem by_material (T : Kind) (l : List Cell) (M : Nat) (h : ∀ e, e ∈ l → e.material < M) (A : Nat → Nat → Table) (w : Cell → Rat)
    (p : Cell → Nat → Nat → Rat) :
    sum (List.range M) (fun m => T.against (A m) fun k i j => sum l fun e => if e.material = m then w e * (p e k i * p e k j) else 0)
      = sum l fun e => w e * sum (List.range T.tables) fun k => quad (T.size k) (A e.material k) (p e k) (p e k) := by
  have one (m : Nat) : T.against (A m) (fun k i j => sum l fun e => if e.material = m then w e * (p e k i * p e k j) else 0)
      = sum l fun e => if e.material = m then w e * sum (List.range T.tables) fun k => quad (T.size k) (A m k) (p e k) (p e k) else 0 := by
    have inner (e : Cell) : (if e.material = m then w e * sum (List.range T.tables) fun k => quad (T.size k) (A m k) (p e k) (p e k) else 0)
        = sum (List.range T.tables) fun k => sum (List.range (T.size k)) fun i => sum (List.range (T.size k)) fun j =>
            A m k i j * if e.material = m then w e * (p e k i * p e k j) else 0 := by
      by_cases c : e.material = m
      · simp only [c, ite_true, quad, ← sum_mul]
        exact sum_eq _ _ _ fun k _ => sum_eq _ _ _ fun i _ => sum_eq _ _ _ fun j _ => by grind
      · simp only [c, ite_false, Rat.mul_zero, sum_zero]
    rw [sum_eq l _ _ fun e _ => inner e, sum_swap]
    exact sum_eq _ _ _ fun k _ => Eq.trans
      (sum_eq _ _ _ fun i _ => Eq.trans (sum_eq _ _ _ fun j _ => (sum_mul l _ _).symm) (sum_swap l _ _).symm) (sum_swap l _ _).symm
  rw [sum_eq _ _ _ fun m _ => one m, sum_swap]
  exact sum_eq _ _ _ fun e he =>
    sum_pick M e.material (fun m => w e * sum (List.range T.tables) fun k => quad (T.size k) (A m k) (p e k) (p e k)) (h e he)

/-- The two numbers. The Rust code makes them from the same sums, with the tables between two bounds. -/
def Part.least (c : Count) (M : Nat) (K : Nat → Nat → Table) : Rat :=
  2 * c.work - (sum (List.range M) (fun m => P.kind.against (K m) (c.energy m)) / 2 ^ 20 + c.filmEnergy)
def Part.most (c : Count) (M : Nat) (J : Nat → Nat → Table) : Rat :=
  sum (List.range M) (fun m => P.kind.against (J m) (c.cost m)) / (256 * 2 ^ 20) + c.filmCost / 2 ^ 40 - 2 * c.rest

variable {P}

theorem free_off {u : Nat → Rat} (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    P.Free fun i => u i - (P.spots i).value := fun i hi h => by
  show u i - (P.spots i).value = 0
  rw [given i hi h]; grind

theorem load_off (u : Nat → Rat) :
    P.load (fun i => u i - (P.spots i).value) = P.load u - P.load fun i => (P.spots i).value := by
  simp only [Part.load, ← sum_sub]; exact sum_eq _ _ _ fun i _ => by grind

theorem least_is {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K J : Nat → Nat → Table} (hK : ∀ m, P.kind.Fair (K m) (J m)) :
    P.least c M K = value (P.asEnergy hK) P.load fun i => (P.spots i).value := by
  simp only [Part.count] at hc
  split at hc
  case isFalse => exact absurd hc (by simp)
  case isTrue fair =>
  have hc := (Option.some.inj hc).symm
  have w : c.work = P.load fun i => (P.spots i).value := by rw [hc]; rfl
  have m := by_material P.kind P.cells M hM K (fun e => (e.full : Rat)) fun e => P.kind.modes (P.see e fun i => (P.spots i).value)
  have e1 : sum P.cells (fun e => e.part * P.kind.form (K e.material) (P.see e fun i => (P.spots i).value) (P.see e fun i => (P.spots i).value))
      = 1 / 2 ^ 20 * sum P.cells fun e => (e.full : Rat) * P.kind.form (K e.material) (P.see e fun i => (P.spots i).value) (P.see e fun i => (P.spots i).value) := by
    rw [← sum_mul]; exact sum_eq _ _ _ fun e _ => by simp only [Cell.part]; grind
  have f : c.filmEnergy = sum (List.range P.many) fun i => (P.spots i).pull * ((P.spots i).value * (P.spots i).value) := by
    rw [hc]; exact sum_eq _ _ _ fun i _ => by grind
  simp only [Part.least, value]
  rw [show (P.asEnergy hK).a = P.form K from rfl]
  simp only [Part.form]
  simp only [Kind.form] at e1 ⊢
  rw [e1, w, f, ← m, show c.energy = _ from by rw [hc]]; grind

/-- From below: any answer will do that has the values that are given. -/
theorem least_holds {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K J : Nat → Nat → Table} (hK : ∀ m, P.kind.Fair (K m) (J m)) {u : Nat → Rat}
    (truth : Solves (P.asEnergy hK) P.Free P.load u)
    (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    P.least c M K ≤ value (P.asEnergy hK) P.load u := by
  rw [least_is hc hM hK]
  exact below (P.asEnergy hK) truth (free_off given) (load_off u)

/-- From above: any shares will do that balance, and that add up to the load wherever nothing is given. -/
theorem most_holds {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K J : Nat → Nat → Table} (hK : ∀ m, P.kind.Fair (K m) (J m)) {u : Nat → Rat}
    (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    value (P.asEnergy hK) P.load u ≤ P.most c M J := by
  simp only [Part.count] at hc
  split at hc
  case isFalse => exact absurd hc (by simp)
  case isTrue fair =>
  have hc := (Option.some.inj hc).symm
  simp only [Part.fair, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq, List.mem_range, Bool.or_eq_true, beq_iff_eq] at fair
  obtain ⟨cells, spots⟩ := fair
  let share (y : Nat → Rat) : Rat :=
    sum P.cells (fun e => P.kind.work e.share (P.see e y)) + sum (List.range P.many) fun i => (P.spots i).film * y i
  let cost : Rat := sum P.cells (fun e => over e.full * P.kind.price (J e.material) e.share) / (256 * 2 ^ 20)
    + sum (List.range P.many) (fun i => over (P.spots i).pull * (P.spots i).film ^ 2) / 2 ^ 40
  have enough {n : Nat} (h : 0 < n) : (2 : Rat) ^ 40 ≤ over n * n := by exact_mod_cast over_enough h
  have pos {n : Nat} (h : 0 < n) : (0 : Rat) < n := by exact_mod_cast h
  -- Each cube pays for its share, and each film for its flow.
  have paid (y : Nat → Rat) : 2 * share y ≤ P.form K y y + cost := by
    have h1 := sum_le P.cells (fun e => 2 * P.kind.work e.share (P.see e y))
      (fun e => e.part * P.kind.form (K e.material) (P.see e y) (P.see e y)
        + 1 / (256 * 2 ^ 20) * (over e.full * P.kind.price (J e.material) e.share)) fun e he => by
      obtain ⟨⟨full, bal⟩, _⟩ := cells e he
      have fp := pos full
      have pp : 0 < e.part := by simp only [Cell.part]; grind
      have op := enough full
      have := Kind.paid (hK e.material) pp (b := over e.full / 2 ^ 20) (by simp only [Cell.part]; grind) e.share (P.see e y) bal
      grind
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
  have high := above (P.asEnergy hK) ⟨share, cost, c.rest, paid, adds⟩
  have m := by_material P.kind P.cells M hM J (fun e => (over e.full : Rat)) fun e => P.kind.loads e.share
  have same : P.most c M J = cost - 2 * c.rest := by
    simp only [Part.most, cost, Kind.price]
    rw [← m, show c.cost = _ from by rw [hc], show c.filmCost = _ from by rw [hc]]
  rw [same]; exact high

/-- Both at once: how far the answer is from the true one, as energy. -/
theorem answer_off {c : Count} (hc : P.count = some c) {M : Nat} (hM : ∀ e, e ∈ P.cells → e.material < M)
    {K J : Nat → Nat → Table} (hK : ∀ m, P.kind.Fair (K m) (J m)) {u : Nat → Rat}
    (truth : Solves (P.asEnergy hK) P.Free P.load u)
    (given : ∀ i, i < P.many → (P.spots i).held = true → u i = (P.spots i).value) :
    let e := fun i => u i - (P.spots i).value
    P.form K e e ≤ P.most c M J - P.least c M K := by
  intro e
  have high := most_holds hc hM hK given
  have low := least_is hc hM hK
  have gap := short (P.asEnergy hK) (x := fun i => (P.spots i).value) truth (free_off given) (load_off u)
  rw [← low] at gap
  have : P.form K e e = (P.asEnergy hK).a e e := rfl
  rw [this, show e = (P.asEnergy hK).sub u fun i => (P.spots i).value from rfl, ← gap]; grind

/-! ## The tables of a material

What the Rust code finds out about each material before it counts: with these, `Kind.Fair` holds. -/

theorem solid_fair {C : Table} (h : Mirror C) {J : Nat → Table} (hJ : ∀ k, Mirror (J k))
    (f : ∀ k, k < 5 → Firm (Elastic.size k + Elastic.size k) (tied (Elastic.size k) (Elastic.tables C k) (J k))) :
    solid.Fair (Elastic.tables C) J :=
  ⟨Elastic.tables_mirror h, fun k hk => firm_pays (Elastic.tables_mirror h k) (hJ k) (f k hk)⟩

theorem flux_fair {C : Table} (h : Mirror C) {J : Nat → Table} (hJ : ∀ k, Mirror (J k))
    (f : ∀ k, k < 3 → Firm (Cube.size k + Cube.size k) (tied (Cube.size k) (Cube.tables C k) (J k))) :
    flux.Fair (Cube.tables C) J :=
  ⟨Cube.tables_mirror h, fun k hk => firm_pays (Cube.tables_mirror h k) (hJ k) (f k hk)⟩

end Analysis

#print axioms Analysis.pays_nonneg
#print axioms Analysis.Kind.symm
#print axioms Analysis.Kind.form_sub
#print axioms Analysis.Kind.nonneg
#print axioms Analysis.Kind.paid
#print axioms Analysis.over_enough
#print axioms Analysis.natCast_nonneg
#print axioms Analysis.part_nonneg
#print axioms Analysis.by_material
#print axioms Analysis.free_off
#print axioms Analysis.load_off
#print axioms Analysis.least_is
#print axioms Analysis.least_holds
#print axioms Analysis.most_holds
#print axioms Analysis.answer_off
#print axioms Analysis.solid_fair
#print axioms Analysis.flux_fair
