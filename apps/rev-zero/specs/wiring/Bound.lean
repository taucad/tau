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

/-! ## A source whose minus is not held

A servo with a supply of its own: the supply's minus is joined to the ground by a wire, which has ohms. Such a source gives
power, so it is none of the elements above. But when nothing else than the source and given currents leads from one side of
it to the other, the volts of each side may be counted from a level of its own. -/

/-- `o` is the level that each point counts from. Every element has both ends on one level and only takes up power, or it is
such a source: its volts are the difference of the levels, and its current may be any. -/
def Sides (v o : Nat → Rat) (elements : List Element) : Prop :=
  ∀ e ∈ elements,
    (o e.one = o e.other ∧ (v e.other < v e.one → 0 ≤ e.amps) ∧ (v e.one < v e.other → e.amps ≤ 0))
      ∨ v e.one - v e.other = o e.one - o e.other

/-- Counted so, the circuit is a state as those above are, in which the source is a join. -/
theorem sides_state {n : Nat} {v o : Nat → Rat} {elements : List Element} {put : Nat → Rat} {c : Rat}
    (there : ∀ e ∈ elements, e.one < n ∧ e.other < n) (sides : Sides v o elements) (put_nonneg : ∀ p, 0 ≤ put p)
    (balanced : ∀ p, p < n → c < v p - o p → total elements (fun e => leaves e p) ≤ put p) :
    State n (fun p => v p - o p) elements put c := by
  refine { there := there, takes_up := ?_, put_nonneg := put_nonneg, balanced := balanced }
  intro e he
  rcases sides e he with ⟨level, more, less⟩ | source
  · constructor <;> intro h <;> grind
  · constructor <;> intro h <;> grind

/-- Such a source is on a way as a join is, with no ohms, in either direction. -/
theorem source_is_a_join {v o : Nat → Rat} {elements : List Element} {c ohms : Rat} {e : Element} (he : e ∈ elements)
    (source : v e.one - v e.other = o e.one - o e.other) :
    (Way (fun p => v p - o p) elements c e.other ohms → Way (fun p => v p - o p) elements c e.one ohms)
      ∧ (Way (fun p => v p - o p) elements c e.one ohms → Way (fun p => v p - o p) elements c e.other ohms) := by
  constructor <;> intro rest
  · have way := Way.on e he 0 ohms (by grind) (by grind) rest
    have same : ohms + 0 = ohms := by grind
    rwa [same] at way
  · have way := Way.back e he 0 ohms (by grind) (by grind) rest
    have same : ohms + 0 = ohms := by grind
    rwa [same] at way

/-- **The bound with a source of its own.** `m` is at or above every held metal as it is seen from the side of `p`: its volts
and by how much that side stands over its own. Then `p` is at most `m + put in x ohms`. The way in the hypothesis says that
much of the held metal that it ends at, and `balanced` of every other. -/
theorem most_own {n : Nat} {v o : Nat → Rat} {elements : List Element} {put : Nat → Rat} {m : Rat} {p : Nat} {ohms : Rat}
    (there : ∀ e ∈ elements, e.one < n ∧ e.other < n) (sides : Sides v o elements) (put_nonneg : ∀ p, 0 ≤ put p)
    (balanced : ∀ q, q < n → m < v q + (o p - o q) → total elements (fun e => leaves e q) ≤ put q)
    (way : Way (fun q => v q - o q) elements (m - o p) p ohms) : v p ≤ m + ohms * sumTo n put := by
  have s : State n (fun q => v q - o q) elements put (m - o p) :=
    sides_state there sides put_nonneg (fun q hq h => balanced q hq (by grind))
  have := (most s way).1
  grind

/-- The same where nothing is put in and something keeps the metal. -/
theorem most_own_kept {n : Nat} {v o : Nat → Rat} {elements : List Element} {put : Nat → Rat} {m : Rat} {p : Nat}
    (there : ∀ e ∈ elements, e.one < n ∧ e.other < n) (sides : Sides v o elements) (put_nonneg : ∀ p, 0 ≤ put p)
    (balanced : ∀ q, q < n → m < v q + (o p - o q) → total elements (fun e => leaves e q) ≤ put q)
    (none : sumTo n put = 0) (kept : Kept (fun q => v q - o q) elements (m - o p) p) : v p ≤ m := by
  have s : State n (fun q => v q - o q) elements put (m - o p) :=
    sides_state there sides put_nonneg (fun q hq h => balanced q hq (by grind))
  have := most_kept s none kept
  grind

/-- With every volt, level and current turned round the sides are sides again, so the two theorems are also those of the
least. -/
theorem sides_turned {v o : Nat → Rat} {elements : List Element} (sides : Sides v o elements) :
    Sides (fun p => -v p) (fun p => -o p) (elements.map turned) := by
  intro e he
  obtain ⟨x, hx, rfl⟩ := List.mem_map.mp he
  rcases sides x hx with ⟨level, more, less⟩ | source
  · left; simp only [turned]; exact ⟨by grind, fun h => by grind, fun h => by grind⟩
  · right; simp only [turned]; grind

end Bound

/-!
# The ways of a supply

The code is `reach` in `core/src/protocol/wiring_rules.rs`: it marks the set that it begins at, and goes round all ways as many
times as there are sets, and at each way from a marked set it marks the set that the way leads to.
-/
namespace Bound

/-- What a chain of ways leads to. -/
inductive Leads (ways : List (Nat × Nat)) (start : Nat) : Nat → Prop where
  | here : Leads ways start start
  | on {a b : Nat} (way : (a, b) ∈ ways) (rest : Leads ways start a) : Leads ways start b

def follow (marked : Nat → Bool) (way : Nat × Nat) : Nat → Bool := fun set => marked set || (marked way.1 && set == way.2)

/-- Once round all ways. -/
def round (ways : List (Nat × Nat)) (marked : Nat → Bool) : Nat → Bool := ways.foldl follow marked

def rounds (ways : List (Nat × Nat)) : Nat → (Nat → Bool) → Nat → Bool
  | 0, marked => marked
  | n + 1, marked => round ways (rounds ways n marked)

theorem round_keeps (ways : List (Nat × Nat)) (marked : Nat → Bool) (set : Nat) (h : marked set = true) :
    round ways marked set = true := by
  induction ways generalizing marked with
  | nil => exact h
  | cons way rest ih => exact ih (follow marked way) (by simp [follow, h])

theorem round_follows (ways : List (Nat × Nat)) (marked : Nat → Bool) {a b : Nat} (way : (a, b) ∈ ways) (h : marked a = true) :
    round ways marked b = true := by
  induction ways generalizing marked with
  | nil => cases way
  | cons one rest ih =>
    rcases List.mem_cons.mp way with same | more
    · subst same; exact round_keeps rest _ b (by simp [follow, h])
    · exact ih (follow marked one) more (by simp [follow, h])

theorem round_leads (ways all : List (Nat × Nat)) (part : ∀ way ∈ ways, way ∈ all) (start : Nat) (marked : Nat → Bool)
    (sound : ∀ set, marked set = true → Leads all start set) : ∀ set, round ways marked set = true → Leads all start set := by
  induction ways generalizing marked with
  | nil => exact sound
  | cons one rest ih =>
    apply ih (fun way h => part way (List.mem_cons_of_mem _ h)) (follow marked one)
    intro set h
    simp only [follow, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at h
    rcases h with old | ⟨from_one, same⟩
    · exact sound set old
    · subst same; exact Leads.on (part one (List.mem_cons_self ..)) (sound _ from_one)

def count : Nat → (Nat → Bool) → Nat
  | 0, _ => 0
  | n + 1, marked => count n marked + (if marked n then 1 else 0)

theorem count_le (n : Nat) (marked : Nat → Bool) : count n marked ≤ n := by
  induction n with
  | zero => simp [count]
  | succ n ih => simp only [count]; split <;> omega

theorem count_grows (n : Nat) (one other : Nat → Bool) (more : ∀ set, one set = true → other set = true) :
    count n one ≤ count n other ∧ ((∃ set, set < n ∧ one set = false ∧ other set = true) → count n one < count n other) := by
  induction n with
  | zero => exact ⟨Nat.le_refl _, fun ⟨_, h, _⟩ => absurd h (by omega)⟩
  | succ n ih =>
    have last : (if one n then 1 else 0) ≤ (if other n then 1 else 0) := by
      by_cases h : one n = true
      · simp [h, more n h]
      · simp [h]
    refine ⟨by simp only [count]; omega, ?_⟩
    rintro ⟨set, hs, off, now⟩
    simp only [count]
    by_cases h : set = n
    · subst h; have := ih.1; simp [off, now]; omega
    · have := ih.2 ⟨set, by omega, off, now⟩; omega

/-- After so many rounds, either one more changes nothing, or one set more than that is marked. -/
theorem grows_or_closed (n : Nat) (ways : List (Nat × Nat)) (there : ∀ way ∈ ways, way.2 < n) (marked : Nat → Bool) (start : Nat)
    (hs : start < n) (h : marked start = true) (k : Nat) :
    (∀ way ∈ ways, rounds ways k marked way.1 = true → rounds ways k marked way.2 = true) ∨ k < count n (rounds ways k marked) := by
  induction k with
  | zero =>
    right
    have none : count n (fun _ => false) = 0 := by
      clear hs there h
      induction n with
      | zero => rfl
      | succ n ih => simp [count, ih]
    have := (count_grows n (fun _ => false) marked (by simp)).2 ⟨start, hs, rfl, h⟩
    simp only [rounds]; omega
  | succ k ih =>
    by_cases closed : ∀ way ∈ ways, rounds ways k marked way.1 = true → rounds ways k marked way.2 = true
    · left
      have same : ∀ (rest : List (Nat × Nat)) (now : Nat → Bool), (∀ way ∈ rest, now way.1 = true → now way.2 = true) →
          round rest now = now := by
        intro rest
        induction rest with
        | nil => intros; rfl
        | cons one rest ih2 =>
          intro now all
          have still : follow now one = now := by
            funext set
            simp only [follow]
            by_cases at_one : now one.1 = true
            · by_cases same : set = one.2
              · subst same; simp [all one (List.mem_cons_self ..) at_one]
              · simp [same]
            · simp [at_one]
          show round rest (follow now one) = now
          rw [still]; exact ih2 now (fun way hw => all way (List.mem_cons_of_mem _ hw))
      simp only [rounds]; rw [same ways _ closed]; exact closed
    · right
      have grew := ih.resolve_left closed
      have ⟨way, hw, on, off⟩ : ∃ way ∈ ways, rounds ways k marked way.1 = true ∧ rounds ways k marked way.2 = false := by
        simp only [Classical.not_forall] at closed
        obtain ⟨way, hw, on, off⟩ := closed
        exact ⟨way, hw, on, by simpa using off⟩
      have := (count_grows n _ (round ways (rounds ways k marked)) (round_keeps ways _)).2
        ⟨way.2, there way hw, off, round_follows ways _ hw on⟩
      simp only [rounds]; omega

/-- **`reach` marks exactly what a chain of ways leads to**, for any number of sets and of ways: `n` sets, and `n` rounds. -/
theorem reached (n : Nat) (ways : List (Nat × Nat)) (there : ∀ way ∈ ways, way.2 < n) (start : Nat) (hs : start < n) (set : Nat) :
    rounds ways n (fun set => set == start) set = true ↔ Leads ways start set := by
  constructor
  · have sound : ∀ k set, rounds ways k (fun set => set == start) set = true → Leads ways start set := by
      intro k
      induction k with
      | zero => intro set h; simp only [rounds, beq_iff_eq] at h; subst h; exact Leads.here
      | succ k ih => exact round_leads ways ways (fun _ h => h) start _ ih
    exact sound n set
  · intro leads
    have closed := (grows_or_closed n ways there (fun set => set == start) start hs (by simp) n).resolve_right
      (by have := count_le n (rounds ways n (fun set => set == start)); omega)
    have first : ∀ k, rounds ways k (fun set => set == start) start = true := by
      intro k
      induction k with
      | zero => simp [rounds]
      | succ k ih => exact round_keeps ways _ start ih
    induction leads with
    | here => exact first n
    | on way _ ih => exact closed _ way ih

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
#print axioms Bound.sides_state
#print axioms Bound.source_is_a_join
#print axioms Bound.most_own
#print axioms Bound.most_own_kept
#print axioms Bound.sides_turned
#print axioms Bound.round_keeps
#print axioms Bound.round_follows
#print axioms Bound.round_leads
#print axioms Bound.count_le
#print axioms Bound.count_grows
#print axioms Bound.grows_or_closed
#print axioms Bound.reached
