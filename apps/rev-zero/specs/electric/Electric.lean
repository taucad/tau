/-!
# Electricity and magnetism: what the code rests on

The code is in `core/src/electric`. Numbers here are exact fractions. A computer rounds, and how much is measured on each
run (`core/examples/electric.rs`).
-/
namespace Electric

/-! ## A cube that holds two things

`f` of its length is of a material that passes `a` on, and the rest of one that passes `b` on. -/

/-- As if they lay one behind the other. This is what `Space::layered` works out. -/
def behind (f a b : Rat) : Rat := 1 / (f / a + (1 - f) / b)
/-- As if they lay side by side. -/
def beside (f a b : Rat) : Rat := f * a + (1 - f) * b

/-- What both layers lose together, for a flow `q` through one and then the other. -/
def drop (f a b q : Rat) : Rat := q * f / a + q * (1 - f) / b

theorem inv_pos' {a : Rat} (h : 0 < a) : 0 < a⁻¹ := Rat.inv_pos.mpr h

theorem resists {f a b : Rat} (ha : 0 < a) (hb : 0 < b) (h0 : 0 ≤ f) (h1 : f ≤ 1) : 0 < f / a + (1 - f) / b := by
  have ia := inv_pos' ha
  have ib := inv_pos' hb
  rw [Rat.div_def, Rat.div_def]
  have p := Rat.mul_nonneg h0 (Rat.le_of_lt ia)
  have q := Rat.mul_nonneg (show (0 : Rat) ≤ 1 - f by grind) (Rat.le_of_lt ib)
  by_cases h : f = 0
  · subst h; grind
  · have : 0 < f := by grind
    have := Rat.mul_pos this ia
    grind

/-- Where the flow crosses the layers, the one number for the cube is exact: it gives the flow for the whole drop. -/
theorem behind_exact {f a b q : Rat} (ha : 0 < a) (hb : 0 < b) (h0 : 0 ≤ f) (h1 : f ≤ 1) :
    behind f a b * drop f a b q = q := by
  have r := resists ha hb h0 h1
  have e : drop f a b q = q * (f / a + (1 - f) / b) := by simp only [drop, Rat.div_def]; grind
  have n : f / a + (1 - f) / b ≠ 0 := by grind
  have i := Rat.inv_mul_cancel _ n
  rw [e, behind, Rat.div_def]
  grind

/-- Where it does not cross them, the cube passes on too little and never too much. -/
theorem behind_le_beside {f a b : Rat} (ha : 0 < a) (hb : 0 < b) (h0 : 0 ≤ f) (h1 : f ≤ 1) :
    behind f a b ≤ beside f a b := by
  have r := resists ha hb h0 h1
  have na : a ≠ 0 := by grind
  have nb : b ≠ 0 := by grind
  have ia := Rat.inv_mul_cancel _ na
  have ib := Rat.inv_mul_cancel _ nb
  have key : 1 ≤ beside f a b * (f / a + (1 - f) / b) := by
    -- what is over is `f (1 - f) (a - b)^2 / (a b)`
    have pa := inv_pos' ha
    have pb := inv_pos' hb
    have s : 0 ≤ (a - b) * (a - b) := by
      rcases (Rat.le_total (a := a - b) (b := 0)) with h | h
      · have := Rat.mul_nonneg (show 0 ≤ -(a - b) by grind) (show 0 ≤ -(a - b) by grind); grind
      · exact Rat.mul_nonneg h h
    have t := Rat.mul_nonneg (Rat.mul_nonneg h0 (show (0 : Rat) ≤ 1 - f by grind))
      (Rat.mul_nonneg s (Rat.le_of_lt (Rat.mul_pos pa pb)))
    have e : beside f a b * (f / a + (1 - f) / b) = 1 + f * (1 - f) * ((a - b) * (a - b) * (a⁻¹ * b⁻¹)) := by
      simp only [beside, Rat.div_def]
      have e1 : a * a⁻¹ = 1 := by grind
      have e2 : b * b⁻¹ = 1 := by grind
      grind
    grind
  have n : f / a + (1 - f) / b ≠ 0 := by grind
  have i := Rat.inv_mul_cancel _ n
  have m := Rat.mul_le_mul_of_nonneg_right key (Rat.le_of_lt (inv_pos' r))
  have c := Rat.mul_inv_cancel _ n
  rw [Rat.mul_assoc, c, Rat.one_mul, Rat.mul_one] at m
  rw [behind, Rat.div_def, Rat.one_mul]
  exact m

/-! ## Conductors and contacts

`u i` is the answer when place `i` is at 1 V and all others are at 0, and `one i` any field that is 1 V there and 0 at the
others, such as the one the solver starts from. -/

structure Product (V : Type) where
  sub : V → V → V
  a : V → V → Rat
  symm : ∀ x y, a x y = a y x
  sub_right : ∀ x y z, a x (sub y z) = a x y - a x z

/-- What goes into place `i` when only `j` is at 1 V is what goes into `j` when only `i` is. How far the numbers are from
that is an error that shows: `Terminals::askew`. -/
theorem same_back {V I : Type} (P : Product V) (Free : V → Prop) (u one : I → V)
    (balanced : ∀ j y, Free y → P.a (u j) y = 0) (given : ∀ i, Free (P.sub (u i) (one i))) (i j : I) :
    P.a (u j) (one i) = P.a (u i) (one j) := by
  have h1 := balanced j _ (given i)
  have h2 := balanced i _ (given j)
  rw [P.sub_right] at h1 h2
  have := P.symm (u i) (u j)
  grind

/-! ## Iron that fills up

Iron passes a strong field on less well than a weak one. The code guesses how well each cube does, solves, looks how strong
the field came out, and asks again. -/

/-- How well iron passes a field on that is `h` strong inside it (`Kind::at`). `more` is what it does with a weak one, less 1,
and `most` the most it can add. -/
def passes (more most h : Rat) : Rat := 1 + more * most / (most + more * h)

theorem below_pos {more most h : Rat} (hm : 0 ≤ more) (hs : 0 < most) (hh : 0 ≤ h) : 0 < most + more * h := by
  have := Rat.mul_nonneg hm hh; grind

/-- Never less than empty space. -/
theorem passes_ge_one {more most h : Rat} (hm : 0 ≤ more) (hs : 0 < most) (hh : 0 ≤ h) : 1 ≤ passes more most h := by
  have p := inv_pos' (below_pos hm hs hh)
  have := Rat.mul_nonneg (Rat.mul_nonneg hm (Rat.le_of_lt hs)) (Rat.le_of_lt p)
  rw [passes, Rat.div_def]; grind

/-- What it adds to the field, `(passes - 1) h`, stays under the most it can add. -/
theorem adds_at_most {more most h : Rat} (hm : 0 ≤ more) (hs : 0 < most) (hh : 0 ≤ h) :
    (passes more most h - 1) * h ≤ most := by
  have b := below_pos hm hs hh
  have p := inv_pos' b
  have n : most + more * h ≠ 0 := by grind
  have i := Rat.inv_mul_cancel _ n
  have := Rat.mul_nonneg (Rat.mul_nonneg (Rat.le_of_lt hs) (Rat.le_of_lt hs)) (Rat.le_of_lt p)
  have e : most - (passes more most h - 1) * h = most * most * (most + more * h)⁻¹ := by
    rw [passes, Rat.div_def]; grind
  grind

/-- The stronger the field, the less well it is passed on. -/
theorem passes_falls {more most h k : Rat} (hm : 0 ≤ more) (hs : 0 < most) (hh : 0 ≤ h) (hk : h ≤ k) :
    passes more most k ≤ passes more most h := by
  have b := below_pos hm hs hh
  have c := below_pos hm hs (Rat.le_trans hh hk)
  have pb := inv_pos' b
  have pc := inv_pos' c
  have ib := Rat.inv_mul_cancel _ (show most + more * h ≠ 0 by grind)
  have ic := Rat.inv_mul_cancel _ (show most + more * k ≠ 0 by grind)
  have t := Rat.mul_nonneg (Rat.mul_nonneg (Rat.mul_nonneg hm (Rat.le_of_lt hs)) (Rat.mul_nonneg hm (show (0 : Rat) ≤ k - h by grind)))
    (Rat.mul_nonneg (Rat.le_of_lt pb) (Rat.le_of_lt pc))
  have e : passes more most h - passes more most k
      = more * most * (more * (k - h)) * ((most + more * h)⁻¹ * (most + more * k)⁻¹) := by
    simp only [passes, Rat.div_def]; grind
  grind

def total {C : Type} (cubes : List C) (f : C → Rat) : Rat := (cubes.map f).sum

theorem total_le {C : Type} (cubes : List C) (f g : C → Rat) (h : ∀ c, f c ≤ g c) : total cubes f ≤ total cubes g := by
  induction cubes with
  | nil => simp [total]
  | cons c rest ih =>
    simp only [total, List.map_cons, List.sum_cons] at *
    have := h c; grind

theorem total_split {C : Type} (cubes : List C) (f g h : C → Rat) :
    total cubes (fun c => f c + (g c - h c)) = total cubes f + total cubes g - total cubes h := by
  induction cubes with
  | nil => simp only [total, List.map_nil, List.sum_nil]; grind
  | cons c rest ih => simp only [total, List.map_cons, List.sum_cons] at *; grind

/-- No round makes it worse. `size v c` is the square of the field in a cube, `energy` what the iron stores for it, and `slope`
how fast that grows, which is half of how well the field is passed on there. That the slope falls is `passes_falls`, and then
the energy lies under each of its tangents: `bends`. If `v` answers the problem with the slopes found at `u`, its energy is no
higher than that of `u`. -/
theorem round_helps {V C : Type} (cubes : List C) (size : V → C → Rat) (energy slope : C → Rat → Rat) (load : V → Rat)
    (bends : ∀ c s t, energy c t ≤ energy c s + slope c s * (t - s)) (u v : V)
    (solved : total cubes (fun c => slope c (size u c) * size v c) - load v
      ≤ total cubes (fun c => slope c (size u c) * size u c) - load u) :
    total cubes (fun c => energy c (size v c)) - load v ≤ total cubes (fun c => energy c (size u c)) - load u := by
  have h := total_le cubes (fun c => energy c (size v c))
    (fun c => energy c (size u c) + (slope c (size u c) * size v c - slope c (size u c) * size u c))
    (fun c => by have := bends c (size u c) (size v c); grind)
  rw [total_split] at h
  grind

/-! ## Circuits -/

/-- Something between two points, with so many amperes from the first to the second. -/
structure Element where
  one : Nat
  other : Nat
  amps : Rat

/-- What leaves a point through an element. -/
def leaves (e : Element) (p : Nat) : Rat := (if e.one = p then e.amps else 0) - (if e.other = p then e.amps else 0)

def sumTo : Nat → (Nat → Rat) → Rat
  | 0, _ => 0
  | n + 1, f => sumTo n f + f n

theorem sumTo_add (n : Nat) (f g : Nat → Rat) : sumTo n (fun p => f p + g p) = sumTo n f + sumTo n g := by
  induction n with
  | zero => simp only [sumTo]; grind
  | succ n ih => simp only [sumTo, ih]; grind

theorem sumTo_zero (n : Nat) (f : Nat → Rat) (h : ∀ p, p < n → f p = 0) : sumTo n f = 0 := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sumTo]; rw [ih (fun p hp => h p (by omega)), h n (by omega)]; grind

theorem sumTo_one (n q : Nat) (hq : q < n) (x : Rat) (v : Nat → Rat) :
    sumTo n (fun p => v p * (if q = p then x else 0)) = v q * x := by
  induction n with
  | zero => omega
  | succ n ih =>
    simp only [sumTo]
    by_cases h : q = n
    · subst h
      rw [sumTo_zero q _ (fun p hp => by rw [ite_eq_right (by omega)]; grind)]; simp only [ite_true]; grind
    · rw [ih (by omega), ite_eq_right h]; grind

theorem taken_by (n : Nat) (v : Nat → Rat) (e : Element) (h1 : e.one < n) (h2 : e.other < n) :
    sumTo n (fun p => v p * leaves e p) = (v e.one - v e.other) * e.amps := by
  have a := sumTo_one n e.one h1 e.amps v
  have b := sumTo_one n e.other h2 (-e.amps) v
  have s := sumTo_add n (fun p => v p * (if e.one = p then e.amps else 0)) (fun p => v p * (if e.other = p then -e.amps else 0))
  have eq : (fun p => v p * leaves e p)
      = (fun p => v p * (if e.one = p then e.amps else 0) + v p * (if e.other = p then -e.amps else 0)) := by
    funext p; simp only [leaves]; split <;> split <;> grind
  rw [eq, s, a, b]; grind

/-- When as much comes out of each point as goes in, the elements together take nothing: what a lamp gets, a battery gives.
So `Trace::unpaid` is nothing but error. -/
theorem all_is_paid (n : Nat) (v : Nat → Rat) (elements : List Element) (there : ∀ e ∈ elements, e.one < n ∧ e.other < n)
    (balanced : ∀ p, p < n → total elements (fun e => leaves e p) = 0) :
    total elements (fun e => (v e.one - v e.other) * e.amps) = 0 := by
  have swap : ∀ l : List Element, (∀ e ∈ l, e.one < n ∧ e.other < n) →
      total l (fun e => (v e.one - v e.other) * e.amps) = sumTo n (fun p => v p * total l (fun e => leaves e p)) := by
    intro l
    induction l with
    | nil => intro _; simp only [total, List.map_nil, List.sum_nil]; rw [sumTo_zero]; intro p _; grind
    | cons e rest ih =>
      intro h
      have he := h e (List.mem_cons_self ..)
      have hr := ih (fun x hx => h x (List.mem_cons_of_mem _ hx))
      simp only [total, List.map_cons, List.sum_cons] at *
      rw [hr, ← taken_by n v e he.1 he.2, ← sumTo_add]
      congr 1; funext p; grind
  rw [swap elements there]
  apply sumTo_zero
  intro p hp
  rw [balanced p hp]; grind

/-- The last point needs no sum of its own: if all others balance, so does it. The code leaves out point 0. -/
theorem last_point (n : Nat) (elements : List Element) (there : ∀ e ∈ elements, e.one < n + 1 ∧ e.other < n + 1)
    (balanced : ∀ p, p < n → total elements (fun e => leaves e p) = 0) : total elements (fun e => leaves e n) = 0 := by
  have all : ∀ l : List Element, (∀ e ∈ l, e.one < n + 1 ∧ e.other < n + 1) →
      sumTo (n + 1) (fun p => total l (fun e => leaves e p)) = 0 := by
    intro l
    induction l with
    | nil => intro _; apply sumTo_zero; intros; simp [total]
    | cons e rest ih =>
      intro h
      have he := h e (List.mem_cons_self ..)
      have hr := ih (fun x hx => h x (List.mem_cons_of_mem _ hx))
      have t := taken_by (n + 1) (fun _ => 1) e he.1 he.2
      simp only [Rat.one_mul] at t
      simp only [total, List.map_cons, List.sum_cons] at *
      rw [sumTo_add, hr, t]; grind
  have h := all elements there
  simp only [sumTo] at h
  rw [sumTo_zero n _ balanced] at h
  grind

/-! ## How far off a resistance and a loss can be

The check of an answer says for each place at a voltage how far off the current into it can be, when one place is at 1 V. Volts
count from the lowest, so none is below 0. -/

/-- A mix of numbers is off by no more than the same mix of what each can be off. Used for `Terminals::into_off`, and once
more for the watts, which are volts times amperes, added. -/
theorem mix_off {C : Type} (places : List C) (volts found exact off : C → Rat) (hv : ∀ c, 0 ≤ volts c)
    (h1 : ∀ c, exact c ≤ found c + off c) (h2 : ∀ c, found c ≤ exact c + off c) :
    total places (fun c => volts c * exact c) ≤ total places (fun c => volts c * found c) + total places (fun c => volts c * off c) ∧
    total places (fun c => volts c * found c) ≤ total places (fun c => volts c * exact c) + total places (fun c => volts c * off c) := by
  induction places with
  | nil => simp only [total, List.map_nil, List.sum_nil]; constructor <;> grind
  | cons c rest ih =>
    have a := Rat.mul_le_mul_of_nonneg_left (h1 c) (hv c)
    have b := Rat.mul_le_mul_of_nonneg_left (h2 c) (hv c)
    rw [Rat.mul_add] at a b
    simp only [total, List.map_cons, List.sum_cons] at *
    constructor <;> grind

/-- What passes at 1 V is off by a share `p` of itself. Then the resistance, which is one over it, is off by a share `q` with
`q * (1 - p) = p`, both up and down. The watts of a given current go with the resistance. -/
theorem turned_off {g g' r r' p q : Rat} (hr : 0 < r) (hr' : 0 < r') (one : r * g = 1) (one' : r' * g' = 1)
    (hp : 0 ≤ p) (hp1 : p < 1) (hq : q * (1 - p) = p) (low : (1 - p) * g ≤ g') (high : g' ≤ (1 + p) * g) :
    r' ≤ r * (1 + q) ∧ r * (1 - q) ≤ r' := by
  have a := Rat.mul_le_mul_of_nonneg_left low (Rat.le_of_lt (Rat.mul_pos hr hr'))
  have b := Rat.mul_le_mul_of_nonneg_left high (Rat.le_of_lt (Rat.mul_pos hr hr'))
  have a' : r' * (1 - p) ≤ r := by
    have e1 : r * r' * ((1 - p) * g) = r' * (1 - p) * (r * g) := by grind
    have e2 : r * r' * g' = r * (r' * g') := by grind
    rw [e1, e2, one, one'] at a; grind
  have b' : r ≤ r' * (1 + p) := by
    have e1 : r * r' * ((1 + p) * g) = r' * (1 + p) * (r * g) := by grind
    have e2 : r * r' * g' = r * (r' * g') := by grind
    rw [e1, e2, one, one'] at b; grind
  have hq0 : 0 ≤ q := by
    rcases @Rat.le_total 0 q with h | h
    · exact h
    · have s := Rat.mul_le_mul_of_nonneg_right h (show (0 : Rat) ≤ 1 - p by grind)
      rw [hq, Rat.zero_mul] at s
      have p0 : p = 0 := by grind
      subst p0; grind
  have pq : 0 ≤ p * q := Rat.mul_nonneg hp hq0
  constructor
  · have s := Rat.mul_le_mul_of_nonneg_right a' (show (0 : Rat) ≤ 1 + q by grind)
    have e : r' * (1 - p) * (1 + q) = r' := by
      have : r' * (1 - p) * (1 + q) = r' * (1 - p + q * (1 - p)) := by grind
      rw [this, hq]; grind
    rw [e] at s; exact s
  · have e : q - p = p * q := by grind
    have s := Rat.mul_nonneg hq0 (Rat.le_of_lt hr)
    rcases @Rat.le_total q 1 with h | h
    · have m := Rat.mul_le_mul_of_nonneg_right b' (show (0 : Rat) ≤ 1 - q by grind)
      have x : r' * (1 + p) * (1 - q) = r' - r' * (2 * (p * q)) := by grind
      have y := Rat.mul_nonneg (Rat.le_of_lt hr') pq
      rw [x] at m; grind
    · have m := Rat.mul_nonneg (Rat.le_of_lt hr) (show (0 : Rat) ≤ q - 1 by grind)
      grind

end Electric

#print axioms Electric.inv_pos'
#print axioms Electric.resists
#print axioms Electric.behind_exact
#print axioms Electric.behind_le_beside
#print axioms Electric.same_back
#print axioms Electric.below_pos
#print axioms Electric.passes_ge_one
#print axioms Electric.adds_at_most
#print axioms Electric.passes_falls
#print axioms Electric.total_le
#print axioms Electric.total_split
#print axioms Electric.round_helps
#print axioms Electric.sumTo_add
#print axioms Electric.sumTo_zero
#print axioms Electric.sumTo_one
#print axioms Electric.taken_by
#print axioms Electric.all_is_paid
#print axioms Electric.last_point
#print axioms Electric.mix_off
#print axioms Electric.turned_off
