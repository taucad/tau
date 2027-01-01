/-!
# What a pin carries, and what a capacitor does to the volts

The code is `core/src/protocol/pin_current.rs` and `core/src/protocol/inrush.rs`. Both say something of a circuit without working
it out from one moment to the next. Here is why that holds, however many parts are on a way, however many capacitors stand side by
side, and however long it lasts. Numbers are exact fractions.
-/
namespace Islands

/-! ## Along a way -/

/-- The volts of each part on a way, added up. -/
def total : List Rat → Rat
  | [] => 0
  | one :: rest => one + total rest

/-- A way: the ohms of each part, and the volts that it keeps besides, as a diode does. -/
structure Step where
  ohms : Rat
  keeps : Rat

def ohms (way : List Step) : Rat := total (way.map Step.ohms)
def keeps (way : List Step) : Rat := total (way.map Step.keeps)

/-- The volts from one end of a way to the other while `amps` flow along it. -/
def across (amps : Rat) (way : List Step) : Rat := total (way.map fun one => amps * one.ohms + one.keeps)

theorem across_is (amps : Rat) (way : List Step) : across amps way = amps * ohms way + keeps way := by
  induction way with
  | nil => simp only [across, ohms, keeps, List.map, total]; grind
  | cons one rest ih =>
    simp only [across, ohms, keeps, List.map, total] at ih ⊢
    rw [ih]; grind

theorem keeps_nonneg (way : List Step) (h : ∀ one ∈ way, 0 ≤ one.keeps) : 0 ≤ keeps way := by
  induction way with
  | nil => simp only [keeps, List.map, total]; grind
  | cons one rest ih =>
    have := ih fun a ha => h a (List.mem_cons_of_mem _ ha)
    have := h one List.mem_cons_self
    simp only [keeps, List.map, total] at *; grind

/-- `through`: what flows times all the ohms is no more than the volts between the ends. What keeps volts only takes away. -/
theorem carries_no_more (amps : Rat) (way : List Step) (h : ∀ one ∈ way, 0 ≤ one.keeps) :
    amps * ohms way ≤ across amps way := by
  have := keeps_nonneg way h
  rw [across_is]; grind

/-- `surely`: where the way keeps no more than `most` as long as less than `stated` flows, either `stated` flows or so much that
the ohms use up all the volts that are left. -/
theorem carries_at_least (amps stated most : Rat) (way : List Step) (h : amps < stated → keeps way ≤ most) :
    stated ≤ amps ∨ across amps way - most ≤ amps * ohms way := by
  by_cases lt : amps < stated
  · have := h lt
    rw [across_is]; right; grind
  · left; grind

/-! ## Capacitors side by side

All of them stand between the same two metals. What the rest of the circuit does there in one state of its switches, loads and ranges
is volts that stand open behind ohms (`two_numbers` of `Corners.lean`). A capacitor is volts behind ohms, too, and its volts go
toward those of the metals. Time goes in steps, which may be as short as one likes: in each, a capacitor goes a share of the way. -/

/-- So much weight at so many volts. The weight is one over the ohms. -/
structure Behind where
  weight : Rat
  volts : Rat

def weights (all : List Behind) : Rat := total (all.map Behind.weight)
def pulls (all : List Behind) : Rat := total (all.map fun one => one.weight * one.volts)

/-- The volts that everything together brings: the mean by weight. -/
theorem mean_within (all : List Behind) (v low high : Rat) (w : ∀ one ∈ all, 0 ≤ one.weight)
    (inside : ∀ one ∈ all, low ≤ one.volts ∧ one.volts ≤ high) (some : 0 < weights all) (is : v * weights all = pulls all) :
    low ≤ v ∧ v ≤ high := by
  have both : low * weights all ≤ pulls all ∧ pulls all ≤ high * weights all ∧ 0 ≤ weights all := by
    clear some is
    induction all with
    | nil => simp only [weights, pulls, List.map, total]; grind
    | cons one rest ih =>
      have ⟨a, b, c⟩ := ih (fun x h => w x (List.mem_cons_of_mem _ h)) (fun x h => inside x (List.mem_cons_of_mem _ h))
      have hw := w one List.mem_cons_self
      have ⟨l, h⟩ := inside one List.mem_cons_self
      have := Rat.mul_le_mul_of_nonneg_left l hw
      have := Rat.mul_le_mul_of_nonneg_left h hw
      simp only [weights, pulls, List.map, total] at a b c ⊢
      grind
  constructor
  · exact Rat.le_of_mul_le_mul_right (c := weights all) (by rw [is]; exact both.1) some
  · exact Rat.le_of_mul_le_mul_right (c := weights all) (by rw [is]; exact both.2.1) some

/-- One step: a capacitor goes a share of the way to the volts of the metals. -/
def next (share v u : Rat) : Rat := u + share * (v - u)

theorem next_within (share v u low high : Rat) (s0 : 0 ≤ share) (s1 : share ≤ 1) (hv : low ≤ v ∧ v ≤ high)
    (hu : low ≤ u ∧ u ≤ high) : low ≤ next share v u ∧ next share v u ≤ high := by
  have a := Rat.mul_nonneg s0 (show 0 ≤ v - low by grind)
  have b := Rat.mul_nonneg (show 0 ≤ 1 - share by grind) (show 0 ≤ u - low by grind)
  have c := Rat.mul_nonneg s0 (show 0 ≤ high - v by grind)
  have d := Rat.mul_nonneg (show 0 ≤ 1 - share by grind) (show 0 ≤ high - u by grind)
  constructor <;> simp only [next] <;> grind

/-- Any number of capacitors over any number of steps. In each step the rest of the circuit may be in another state: its volts
`rest` and its weight `strong` change as they like. `u` are the volts of the capacitors and `v` those of the metals. -/
structure Run (n : Nat) where
  strong : Nat → Rat
  rest : Nat → Rat
  weight : Nat → Rat
  share : Nat → Nat → Rat
  u : Nat → Nat → Rat
  v : Nat → Rat
  strong_pos : ∀ t, 0 < strong t
  weight_nonneg : ∀ i, 0 ≤ weight i
  shares : ∀ t i, 0 ≤ share t i ∧ share t i ≤ 1
  meets : ∀ t, v t * weights (⟨strong t, rest t⟩ :: (List.range n).map fun i => ⟨weight i, u t i⟩)
    = pulls (⟨strong t, rest t⟩ :: (List.range n).map fun i => ⟨weight i, u t i⟩)
  goes : ∀ t i, i < n → u (t + 1) i = next (share t i) (v t) (u t i)

theorem weights_nonneg (all : List Behind) (w : ∀ one ∈ all, 0 ≤ one.weight) : 0 ≤ weights all := by
  induction all with
  | nil => simp only [weights, List.map, total]; grind
  | cons one rest ih =>
    have := ih fun a h => w a (List.mem_cons_of_mem _ h)
    have := w one List.mem_cons_self
    simp only [weights, List.map, total] at *; grind

theorem metals_within {n : Nat} (run : Run n) (low high : Rat) (t : Nat) (e : low ≤ run.rest t ∧ run.rest t ≤ high)
    (h : ∀ i, i < n → low ≤ run.u t i ∧ run.u t i ≤ high) : low ≤ run.v t ∧ run.v t ≤ high := by
  refine mean_within _ (run.v t) low high ?_ ?_ ?_ (run.meets t)
  · intro one member
    rcases List.mem_cons.mp member with rfl | member
    · exact Rat.le_of_lt (run.strong_pos t)
    · obtain ⟨i, _, rfl⟩ := List.mem_map.mp member
      exact run.weight_nonneg i
  · intro one member
    rcases List.mem_cons.mp member with rfl | member
    · exact e
    · obtain ⟨i, inside, rfl⟩ := List.mem_map.mp member
      exact h i (List.mem_range.mp inside)
  · have := weights_nonneg ((List.range n).map fun i => (⟨run.weight i, run.u t i⟩ : Behind)) (by
      intro one member
      obtain ⟨i, _, rfl⟩ := List.mem_map.mp member
      exact run.weight_nonneg i)
    have := run.strong_pos t
    simp only [weights, List.map, total] at *; grind

/-- The volts of every capacitor, and those of the metals, never leave what the capacitors had at first and the rest brings
there alone. -/
theorem stays_within {n : Nat} (run : Run n) (low high : Rat) (e : ∀ t, low ≤ run.rest t ∧ run.rest t ≤ high)
    (first : ∀ i, i < n → low ≤ run.u 0 i ∧ run.u 0 i ≤ high) (t : Nat) :
    (∀ i, i < n → low ≤ run.u t i ∧ run.u t i ≤ high) ∧ low ≤ run.v t ∧ run.v t ≤ high := by
  have all : ∀ i, i < n → low ≤ run.u t i ∧ run.u t i ≤ high := by
    induction t with
    | zero => exact first
    | succ t ih =>
      intro i hi
      rw [run.goes t i hi]
      exact next_within _ _ _ _ _ (run.shares t i).1 (run.shares t i).2 (metals_within run low high t (e t) ih) (ih i hi)
  exact ⟨all, metals_within run low high t (e t) all⟩

/-- `left`: where a capacitor loses no more than `rate` volts in a second, it has lost no more than that times the seconds. -/
theorem falls_no_further (u long : Nat → Rat) (rate : Rat) (h : ∀ t, u t - rate * long t ≤ u (t + 1)) (t : Nat) :
    u 0 - rate * total ((List.range t).map long).reverse ≤ u t := by
  induction t with
  | zero => simp only [List.range_zero, List.map_nil, List.reverse_nil, total]; grind
  | succ t ih =>
    have := h t
    simp only [List.range_succ, List.map_append, List.map_cons, List.map_nil, List.reverse_append, List.reverse_cons, List.reverse_nil,
      List.nil_append, List.cons_append, total]
    grind

/-- `greatest`: a source of `e` volts behind `1 / g` ohms feeds the metals. In `first` the capacitors are empty and nothing takes
anything, and `v` is later: there is something in the capacitors, and the loads take `load`. Then the source gives no more than at
first and the load besides. `g + w` is the weight of everything that is there, and `w` that of all but the source. -/
theorem greatest_at_first (e g w first v load inside : Rat) (hg : 0 < g) (hw : 0 ≤ w) (hl : 0 ≤ load) (hi : 0 ≤ inside)
    (at_first : first * (g + w) = g * e) (later : v * (g + w) = g * e + inside - load) :
    g * (e - v) ≤ g * (e - first) + load := by
  have pos : 0 < g + w := by grind
  -- How far the metals sink below the first moment, times the whole weight, is no more than the load.
  have sink : (first - v) * (g + w) ≤ load := by grind
  by_cases up : first ≤ v
  · have := Rat.mul_nonneg (Rat.le_of_lt hg) (show 0 ≤ v - first by grind)
    grind
  · have := Rat.mul_nonneg hw (show 0 ≤ first - v by grind)
    grind

end Islands

#print axioms Islands.across_is
#print axioms Islands.keeps_nonneg
#print axioms Islands.carries_no_more
#print axioms Islands.carries_at_least
#print axioms Islands.mean_within
#print axioms Islands.next_within
#print axioms Islands.weights_nonneg
#print axioms Islands.metals_within
#print axioms Islands.stays_within
#print axioms Islands.falls_no_further
#print axioms Islands.greatest_at_first
