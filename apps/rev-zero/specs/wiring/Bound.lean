/-!
# The bound of `survives`: what it rests on

The code is `bounds` in `core/src/protocol/wiring_rules.rs`. It says how many volts a metal can have without solving the
circuit. Numbers here are exact fractions, and a circuit is points and elements with their currents in one state.
-/
namespace Bound

/-- Something between two points, with so many amperes from the first to the second. -/
structure Element where
  one : Nat
  other : Nat
  amps : Rat

/-- What leaves a point through an element. -/
def leaves (e : Element) (p : Nat) : Rat := (if e.one = p then e.amps else 0) - (if e.other = p then e.amps else 0)

def total (elements : List Element) (f : Element → Rat) : Rat := (elements.map f).sum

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

theorem sumTo_le (n : Nat) (f g : Nat → Rat) (h : ∀ p, p < n → f p ≤ g p) : sumTo n f ≤ sumTo n g := by
  induction n with
  | zero => simp [sumTo]
  | succ n ih =>
    simp only [sumTo]
    have a := ih (fun p hp => h p (by omega))
    have b := h n (by omega)
    grind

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

theorem taken_by (n : Nat) (w : Nat → Rat) (e : Element) (h1 : e.one < n) (h2 : e.other < n) :
    sumTo n (fun p => w p * leaves e p) = (w e.one - w e.other) * e.amps := by
  have a := sumTo_one n e.one h1 e.amps w
  have b := sumTo_one n e.other h2 (-e.amps) w
  have s := sumTo_add n (fun p => w p * (if e.one = p then e.amps else 0)) (fun p => w p * (if e.other = p then -e.amps else 0))
  have eq : (fun p => w p * leaves e p)
      = (fun p => w p * (if e.one = p then e.amps else 0) + w p * (if e.other = p then -e.amps else 0)) := by
    funext p; simp only [leaves]; split <;> split <;> grind
  rw [eq, s, a, b]; grind

/-- Counting by elements is counting by points, whatever each point weighs. -/
theorem weighed (n : Nat) (w : Nat → Rat) (l : List Element) (there : ∀ e ∈ l, e.one < n ∧ e.other < n) :
    total l (fun e => (w e.one - w e.other) * e.amps) = sumTo n (fun p => w p * total l (fun e => leaves e p)) := by
  induction l with
  | nil => simp only [total, List.map_nil, List.sum_nil]; rw [sumTo_zero]; intro p _; grind
  | cons e rest ih =>
    have he := there e (List.mem_cons_self ..)
    have hr := ih (fun x hx => there x (List.mem_cons_of_mem _ hx))
    simp only [total, List.map_cons, List.sum_cons] at *
    rw [hr, ← taken_by n w e he.1 he.2, ← sumTo_add]
    congr 1; funext p; grind

/-- One of a list of things that are none below nought is at most all of them together. -/
theorem one_le_total (l : List Element) (f : Element → Rat) (h : ∀ e ∈ l, 0 ≤ f e) : ∀ e ∈ l, f e ≤ total l f := by
  induction l with
  | nil => intro e he; cases he
  | cons x rest ih =>
    intro e he
    have hx := h x (List.mem_cons_self ..)
    have hr : ∀ y ∈ rest, 0 ≤ f y := fun y hy => h y (List.mem_cons_of_mem _ hy)
    have all : 0 ≤ total rest f := by
      clear ih he
      induction rest with
      | nil => simp [total]
      | cons y more ih2 =>
        have hy := hr y (List.mem_cons_self ..)
        have := ih2 (fun z hz => h z (by simp at hz ⊢; grind)) (fun z hz => hr z (List.mem_cons_of_mem _ hz))
        simp only [total, List.map_cons, List.sum_cons] at *
        grind
    simp only [total, List.map_cons, List.sum_cons] at *
    rcases List.mem_cons.mp he with rfl | hin
    · grind
    · have := ih hr e hin; grind

/-- 1 for a point above the level, 0 for one at or below it. -/
def above (v : Nat → Rat) (c : Rat) (p : Nat) : Rat := if c < v p then 1 else 0

/-- A circuit in one state, and a level `c`.

`takes_up`: every element only takes up power, so its current goes from the higher point to the lower.
`balanced`: at every point above the level, no more leaves through the elements than `put p`, which is what is put in
there from elsewhere at most. This is where the level is at or above every held metal: a held point does not balance,
so none may be above the level. -/
structure State (n : Nat) (v : Nat → Rat) (elements : List Element) (put : Nat → Rat) (c : Rat) : Prop where
  there : ∀ e ∈ elements, e.one < n ∧ e.other < n
  takes_up : ∀ e ∈ elements, (v e.other < v e.one → 0 ≤ e.amps) ∧ (v e.one < v e.other → e.amps ≤ 0)
  put_nonneg : ∀ p, 0 ≤ put p
  balanced : ∀ p, p < n → c < v p → total elements (fun e => leaves e p) ≤ put p

/-- All that crosses the level, counted by elements, is at most all that is put in. -/
theorem crosses_le {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (s : State n v elements put c) :
    total elements (fun e => (above v c e.one - above v c e.other) * e.amps) ≤ sumTo n put := by
  rw [weighed n (above v c) elements s.there]
  apply sumTo_le
  intro p hp
  simp only [above]
  split
  · have := s.balanced p hp (by assumption); grind
  · have := s.put_nonneg p; grind

theorem crossing_nonneg {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (s : State n v elements put c) : ∀ e ∈ elements, 0 ≤ (above v c e.one - above v c e.other) * e.amps := by
  intro e he
  have t := s.takes_up e he
  simp only [above]
  split <;> split <;> grind

/-- **The main step.** No single element carries more across the level, downward, than all that is put in. -/
theorem crossing {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (s : State n v elements put c) (e : Element) (he : e ∈ elements) (up : c < v e.one) (down : v e.other ≤ c) :
    e.amps ≤ sumTo n put := by
  have a := one_le_total elements _ (crossing_nonneg s) e he
  have b := crosses_le s
  have high : above v c e.one = 1 := by simp only [above]; rw [ite_eq_left]; exact up
  have low : above v c e.other = 0 := by simp only [above]; rw [ite_eq_right]; grind
  rw [high, low] at a
  grind

/-- The same for an element that is written the other way round. -/
theorem crossing_back {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (s : State n v elements put c) (e : Element) (he : e ∈ elements) (up : c < v e.other) (down : v e.one ≤ c) :
    -e.amps ≤ sumTo n put := by
  have a := one_le_total elements _ (crossing_nonneg s) e he
  have b := crosses_le s
  have high : above v c e.other = 1 := by simp only [above]; rw [ite_eq_left]; exact up
  have low : above v c e.one = 0 := by simp only [above]; rw [ite_eq_right]; grind
  rw [high, low] at a
  grind

/-- A higher level is a level too. -/
theorem State.higher {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c d : Rat}
    (s : State n v elements put c) (h : c ≤ d) : State n v elements put d :=
  { there := s.there, takes_up := s.takes_up, put_nonneg := s.put_nonneg,
    balanced := fun p hp hd => s.balanced p hp (by grind) }

theorem put_all_nonneg (n : Nat) (put : Nat → Rat) (h : ∀ p, 0 ≤ put p) : 0 ≤ sumTo n put := by
  induction n with
  | zero => simp [sumTo]
  | succ n ih => simp only [sumTo]; have := h n; grind

/-- A way of resistors from a point to one at or below the level, with its ohms. An element is a resistor of `r` ohms
when the volts across it are `r` times its amperes. -/
inductive Way (v : Nat → Rat) (elements : List Element) (c : Rat) : Nat → Rat → Prop where
  | held (p : Nat) (h : v p ≤ c) : Way v elements c p 0
  | on (e : Element) (he : e ∈ elements) (r ohms : Rat) (hr : 0 ≤ r) (ohm : v e.one - v e.other = r * e.amps)
      (rest : Way v elements c e.other ohms) : Way v elements c e.one (ohms + r)
  | back (e : Element) (he : e ∈ elements) (r ohms : Rat) (hr : 0 ≤ r) (ohm : v e.one - v e.other = r * e.amps)
      (rest : Way v elements c e.one ohms) : Way v elements c e.other (ohms + r)

/-- **The bound along resistors.** A point is above the level by at most what is put in, times the ohms of a way of
resistors from it to a point that is not above the level. This is `greatest held + put in x ohms`. -/
theorem most {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (s : State n v elements put c) {p : Nat} {ohms : Rat} (way : Way v elements c p ohms) :
    v p ≤ c + ohms * sumTo n put ∧ 0 ≤ ohms := by
  have all := put_all_nonneg n put s.put_nonneg
  induction way with
  | held p h => constructor <;> grind
  | on e he r ohms hr ohm rest ih =>
    obtain ⟨far, pos⟩ := ih
    have lift := Rat.mul_nonneg pos all
    have step := Rat.mul_nonneg hr all
    refine ⟨?_, by grind⟩
    by_cases up : c + ohms * sumTo n put < v e.one
    · have carried := crossing (s.higher (show c ≤ c + ohms * sumTo n put by grind)) e he up far
      have := Rat.mul_le_mul_of_nonneg_left carried hr
      grind
    · grind
  | back e he r ohms hr ohm rest ih =>
    obtain ⟨far, pos⟩ := ih
    have lift := Rat.mul_nonneg pos all
    have step := Rat.mul_nonneg hr all
    refine ⟨?_, by grind⟩
    by_cases up : c + ohms * sumTo n put < v e.other
    · have carried := crossing_back (s.higher (show c ≤ c + ohms * sumTo n put by grind)) e he up far
      have := Rat.mul_le_mul_of_nonneg_left carried hr
      grind
    · grind

/-- What keeps a point from standing above the level when nothing is put in: a chain of elements to a point at or
below it, each of which carries some current whenever its near end is above its far end. A resistor does, either way;
a diode does from its anode; a part that always takes some current does from its supply. -/
inductive Kept (v : Nat → Rat) (elements : List Element) (c : Rat) : Nat → Prop where
  | held (p : Nat) (h : v p ≤ c) : Kept v elements c p
  | on (e : Element) (he : e ∈ elements) (sure : v e.other < v e.one → 0 < e.amps)
      (rest : Kept v elements c e.other) : Kept v elements c e.one
  | back (e : Element) (he : e ∈ elements) (sure : v e.one < v e.other → e.amps < 0)
      (rest : Kept v elements c e.one) : Kept v elements c e.other

/-- **The bound where nothing is put in.** Such a point is not above the level. This is `greatest held`, for a metal
that only a diode or a part's draw ties down. -/
theorem most_kept {n : Nat} {v : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (s : State n v elements put c) (none : sumTo n put = 0) {p : Nat} (kept : Kept v elements c p) : v p ≤ c := by
  induction kept with
  | held p h => exact h
  | on e he sure rest ih =>
    by_cases up : c < v e.one
    · have carried := crossing s e he up ih
      have := sure (by grind)
      grind
    · grind
  | back e he sure rest ih =>
    by_cases up : c < v e.other
    · have carried := crossing_back s e he up ih
      have := sure (by grind)
      grind
    · grind

/-! ## The least

The circuit with every volt and every current turned round is a circuit too, and its greatest is the least of this one. -/

def turned (e : Element) : Element := { one := e.one, other := e.other, amps := -e.amps }

theorem total_turned (l : List Element) (p : Nat) :
    total (l.map turned) (fun e => leaves e p) = -total l (fun e => leaves e p) := by
  induction l with
  | nil => simp [total]
  | cons e rest ih =>
    simp only [total, List.map_cons, List.sum_cons] at *
    rw [ih]; simp only [leaves, turned]; grind

/-- A level from below: at every point under it, no more comes in through the elements than `taken p`, which is what is
taken out there to elsewhere at most. Then the turned circuit is a state at the level `-c`. -/
theorem turned_state {n : Nat} {v : Nat → Rat} {elements : List Element} {taken : Nat → Rat} {c : Rat}
    (there : ∀ e ∈ elements, e.one < n ∧ e.other < n)
    (takes_up : ∀ e ∈ elements, (v e.other < v e.one → 0 ≤ e.amps) ∧ (v e.one < v e.other → e.amps ≤ 0))
    (taken_nonneg : ∀ p, 0 ≤ taken p)
    (balanced : ∀ p, p < n → v p < c → -total elements (fun e => leaves e p) ≤ taken p) :
    State n (fun p => -v p) (elements.map turned) taken (-c) := by
  refine { there := ?_, takes_up := ?_, put_nonneg := taken_nonneg, balanced := ?_ }
  · intro e he
    obtain ⟨x, hx, rfl⟩ := List.mem_map.mp he
    exact there x hx
  · intro e he
    obtain ⟨x, hx, rfl⟩ := List.mem_map.mp he
    have := takes_up x hx
    simp only [turned]
    constructor <;> intro h <;> grind
  · intro p hp hc
    rw [total_turned]
    exact balanced p hp (by grind)

/-- **The least along resistors**, for a way in the turned circuit: `least held - taken out x ohms`. -/
theorem least {n : Nat} {v : Nat → Rat} {elements : List Element} {taken : Nat → Rat} {c : Rat}
    (there : ∀ e ∈ elements, e.one < n ∧ e.other < n)
    (takes_up : ∀ e ∈ elements, (v e.other < v e.one → 0 ≤ e.amps) ∧ (v e.one < v e.other → e.amps ≤ 0))
    (taken_nonneg : ∀ p, 0 ≤ taken p)
    (balanced : ∀ p, p < n → v p < c → -total elements (fun e => leaves e p) ≤ taken p)
    {p : Nat} {ohms : Rat} (way : Way (fun p => -v p) (elements.map turned) (-c) p ohms) :
    c - ohms * sumTo n taken ≤ v p := by
  have := (most (turned_state there takes_up taken_nonneg balanced) way).1
  grind

/-- **The least where nothing is taken out.** -/
theorem least_kept {n : Nat} {v : Nat → Rat} {elements : List Element} {taken : Nat → Rat} {c : Rat}
    (there : ∀ e ∈ elements, e.one < n ∧ e.other < n)
    (takes_up : ∀ e ∈ elements, (v e.other < v e.one → 0 ≤ e.amps) ∧ (v e.one < v e.other → e.amps ≤ 0))
    (taken_nonneg : ∀ p, 0 ≤ taken p)
    (balanced : ∀ p, p < n → v p < c → -total elements (fun e => leaves e p) ≤ taken p)
    (none : sumTo n taken = 0) {p : Nat} (kept : Kept (fun p => -v p) (elements.map turned) (-c) p) : c ≤ v p := by
  have := most_kept (turned_state there takes_up taken_nonneg balanced) none kept
  grind

end Bound

#print axioms Bound.crossing
#print axioms Bound.crossing_back
#print axioms Bound.most
#print axioms Bound.most_kept
#print axioms Bound.least
#print axioms Bound.least_kept
#print axioms Bound.sumTo_add
#print axioms Bound.sumTo_zero
#print axioms Bound.sumTo_le
#print axioms Bound.sumTo_one
#print axioms Bound.taken_by
#print axioms Bound.weighed
#print axioms Bound.one_le_total
#print axioms Bound.crosses_le
#print axioms Bound.crossing_nonneg
#print axioms Bound.State.higher
#print axioms Bound.put_all_nonneg
#print axioms Bound.total_turned
#print axioms Bound.turned_state
