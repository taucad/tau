/-!
# Heat on a grid

`nodes` are the nodes of a part. `k i j` is what passes to `i` for each kelvin at `j`: `k` as the engine adds it up from
its cubes, with what the films take in `film`. Numbers are exact fractions here. What a computer rounds is added on the
bad side by `core/src/heat/bound.rs`.
-/
namespace Warm

/-! ## Sums -/

variable {N : Type}

def total (nodes : List N) (f : N → Rat) : Rat := (nodes.map f).sum

theorem total_nil (f : N → Rat) : total [] f = 0 := rfl
theorem total_cons (a : N) (l : List N) (f : N → Rat) : total (a :: l) f = f a + total l f := by simp [total]

theorem total_add (l : List N) (f g : N → Rat) : total l (fun i => f i + g i) = total l f + total l g := by
  induction l with
  | nil => simp [total_nil]; grind
  | cons a l h => simp only [total_cons, h]; grind

theorem total_scale (l : List N) (c : Rat) (f : N → Rat) : total l (fun i => c * f i) = c * total l f := by
  induction l with
  | nil => simp [total_nil]
  | cons a l h => simp only [total_cons, h]; grind

theorem total_congr {l : List N} {f g : N → Rat} (h : ∀ i ∈ l, f i = g i) : total l f = total l g := by
  induction l with
  | nil => rfl
  | cons a l ih =>
    simp only [total_cons]
    rw [h a (by simp), ih (fun i hi => h i (by simp [hi]))]

theorem total_mono {l : List N} {f g : N → Rat} (h : ∀ i ∈ l, f i ≤ g i) : total l f ≤ total l g := by
  induction l with
  | nil => simp [total_nil]
  | cons a l ih =>
    simp only [total_cons]
    have := h a (by simp)
    have := ih (fun i hi => h i (by simp [hi]))
    grind

theorem total_swap (l m : List N) (f : N → N → Rat) :
    total l (fun i => total m (fun j => f i j)) = total m (fun j => total l (fun i => f i j)) := by
  induction l with
  | nil =>
    simp only [total_nil]
    induction m with
    | nil => rfl
    | cons a m h => simp only [total_cons, ← h]; grind
  | cons a l h => simp only [total_cons, h, total_add]

/-- Somewhere it is highest. -/
theorem highest {l : List N} (h : l ≠ []) (f : N → Rat) : ∃ i ∈ l, ∀ j ∈ l, f j ≤ f i := by
  induction l with
  | nil => exact absurd rfl h
  | cons a l ih =>
    by_cases e : l = []
    · subst e; exact ⟨a, by simp, by simp⟩
    · obtain ⟨i, hi, top⟩ := ih e
      by_cases c : f a ≤ f i
      · exact ⟨i, by simp [hi], by intro j hj; rcases List.mem_cons.mp hj with rfl | hj; exact c; exact top j hj⟩
      · refine ⟨a, by simp, ?_⟩
        intro j hj
        rcases List.mem_cons.mp hj with rfl | hj
        · exact Rat.le_refl
        · have := top j hj; grind

/-! ## What a cube passes on

The engine's matrix for a cube of side 1, times 12, for a material that conducts alike in all directions. -/

def apart (i j : Fin 8) : Nat := let d := i.val ^^^ j.val; d % 2 + d / 2 % 2 + d / 4
def times12 (i j : Fin 8) : Int := if apart i j = 0 then 4 else if apart i j = 1 then 0 else -1

/-- Heat at one corner never draws heat out of another one. -/
theorem cube_passes_on : ∀ i j : Fin 8, i ≠ j → times12 i j ≤ 0 := by decide
/-- A cube that is equally warm all over does nothing. -/
theorem cube_rests : ∀ i : Fin 8, ((List.finRange 8).map (times12 i)).sum = 0 := by decide
theorem cube_mirrors : ∀ i j : Fin 8, times12 i j = times12 j i := by decide

/-- What all cubes together do: each times how much it conducts, `much`, and with its corners at their nodes. -/
structure Part (N : Type) where
  nodes : List N
  k : N → N → Rat
  passes_on : ∀ i ∈ nodes, ∀ j ∈ nodes, i ≠ j → k i j ≤ 0
  rests : ∀ i ∈ nodes, total nodes (k i) = 0
  mirrors : ∀ i j, k i j = k j i

/-- One more cube, or any two parts laid over each other on the same nodes, is a part again. So what holds for each cube
holds for every grid of them, however full each one is. -/
def Part.with (p q : Part N) (same : p.nodes = q.nodes) (a b : Rat) (ha : 0 ≤ a) (hb : 0 ≤ b) : Part N where
  nodes := p.nodes
  k i j := a * p.k i j + b * q.k i j
  passes_on i hi j hj ne := by
    have h1 := Rat.mul_nonneg ha (show 0 ≤ -p.k i j by have := p.passes_on i hi j hj ne; grind)
    have h2 := Rat.mul_nonneg hb (show 0 ≤ -q.k i j by have := q.passes_on i (same ▸ hi) j (same ▸ hj) ne; grind)
    grind
  rests i hi := by
    rw [total_add, total_scale, total_scale, p.rests i hi, same, q.rests i (same ▸ hi)]; grind
  mirrors i j := by rw [p.mirrors i j, q.mirrors i j]

variable (p : Part N)

/-- What leaves node `i` through the material. -/
def Part.leaves (t : N → Rat) (i : N) : Rat := total p.nodes (fun j => p.k i j * t j)

/-- Nothing flows into the warmest place. -/
theorem Part.warmest_gives (t : N → Rat) {i : N} (hi : i ∈ p.nodes) (top : ∀ j ∈ p.nodes, t j ≤ t i) : 0 ≤ p.leaves t i := by
  have h : total p.nodes (fun j => t i * p.k i j) ≤ p.leaves t i := by
    refine total_mono (fun j hj => ?_)
    by_cases e : i = j
    · subst e; grind
    · have := Rat.mul_nonneg (show 0 ≤ -p.k i j by have := p.passes_on i hi j hj e; grind) (show 0 ≤ t i - t j by have := top j hj; grind)
      grind
  rw [total_scale, p.rests i hi] at h
  grind

/-- What leaves the nodes arrives at others: nothing is lost inside. -/
theorem Part.nothing_lost (t : N → Rat) : total p.nodes (p.leaves t) = 0 := by
  unfold Part.leaves
  rw [total_swap]
  have : ∀ j ∈ p.nodes, total p.nodes (fun i => p.k i j * t j) = 0 := by
    intro j hj
    rw [total_congr (g := fun i => t j * p.k j i) (fun i _ => by rw [p.mirrors i j]; grind), total_scale, p.rests j hj]
    grind
  rw [total_congr (g := fun _ => 0 * 0) (fun j hj => by rw [this j hj]; grind), total_scale]; grind

/-! ## A step in time

`holds i` is what node `i` stores for each kelvin, over the length of the step. `film i` is what the air takes there and `air i`
how warm that is. The step looks at the temperatures `new` at its end. -/

structure Part.Step (holds film air loads old new : N → Rat) : Prop where
  step : ∀ i ∈ p.nodes, p.leaves new i + holds i * (new i - old i) + film i * (new i - air i) = loads i

/-- However long the step is, no place gets warmer than the warmest of what it was and what touches it, unless heat is put in. -/
theorem Part.Step.never_warmer {holds film air loads old new : N → Rat} (s : p.Step holds film air loads old new) (m : Rat)
    (keeps : ∀ i ∈ p.nodes, 0 < holds i) (takes : ∀ i ∈ p.nodes, 0 ≤ film i) (none : ∀ i ∈ p.nodes, loads i ≤ 0)
    (was : ∀ i ∈ p.nodes, old i ≤ m) (outside : ∀ i ∈ p.nodes, air i ≤ m) : ∀ i ∈ p.nodes, new i ≤ m := by
  intro j hj
  obtain ⟨i, hi, top⟩ := highest (List.ne_nil_of_mem hj) new
  have h1 := p.warmest_gives new hi top
  have h2 := s.step i hi
  have h3 := none i hi
  have h4 := keeps i hi
  suffices new i ≤ m by have := top j hj; grind
  apply Decidable.byContradiction
  intro over
  have a : 0 < holds i * (new i - old i) := Rat.mul_pos h4 (by have := was i hi; grind)
  have b : 0 ≤ film i * (new i - air i) := Rat.mul_nonneg (takes i hi) (by have := outside i hi; grind)
  grind

/-- Two runs of the same step differ as a step would in which nothing is put in and the air has zero. -/
theorem Part.Step.difference {holds film air loads old new old' new' : N → Rat} (s : p.Step holds film air loads old new)
    (s' : p.Step holds film air loads old' new') :
    p.Step holds film (fun _ => 0) (fun _ => 0) (fun i => old i - old' i) (fun i => new i - new' i) where
  step i hi := by
    have h : p.leaves (fun j => new j - new' j) i = p.leaves new i - p.leaves new' i := by
      unfold Part.leaves
      rw [total_congr (g := fun j => p.k i j * new j + (-1) * (p.k i j * new' j)) (fun j _ => by grind), total_add, total_scale]; grind
    have := s.step i hi; have := s'.step i hi
    rw [h]; grind

/-- Errors over time only add up. `exact` is where the steps lead without any error. The run was `before` off when this step
began, `kept` is where the step leads from there without an error of its own, and `answer` is no more than `more` from that. -/
theorem Part.Step.errors_add {holds film air loads old exact was kept answer : N → Rat} (s : p.Step holds film air loads old exact)
    (s' : p.Step holds film air loads was kept) (keeps : ∀ i ∈ p.nodes, 0 < holds i) (takes : ∀ i ∈ p.nodes, 0 ≤ film i)
    (before more : Rat) (sound : 0 ≤ before) (off : ∀ i ∈ p.nodes, old i - was i ≤ before ∧ was i - old i ≤ before)
    (own : ∀ i ∈ p.nodes, kept i - answer i ≤ more ∧ answer i - kept i ≤ more) :
    ∀ i ∈ p.nodes, exact i - answer i ≤ before + more ∧ answer i - exact i ≤ before + more := by
  intro i hi
  have one := Part.Step.never_warmer p (Part.Step.difference p s s') before keeps takes (fun _ _ => by grind) (fun j hj => (off j hj).1) (fun _ _ => sound) i hi
  have two := Part.Step.never_warmer p (Part.Step.difference p s' s) before keeps takes (fun _ _ => by grind) (fun j hj => (off j hj).2) (fun _ _ => sound) i hi
  have := own i hi
  constructor <;> grind

/-- What the part stores more after a step is what was put in less what the air took. -/
theorem Part.Step.nothing_lost {holds film air loads old new : N → Rat} (s : p.Step holds film air loads old new) :
    total p.nodes (fun i => holds i * (new i - old i)) = total p.nodes loads - total p.nodes (fun i => film i * (new i - air i)) := by
  have h := total_congr s.step
  rw [total_add, total_add, p.nothing_lost] at h
  grind

/-! ## How far off an answer is

`film` is all that a node gives to the outside for each kelvin, in a step also what it stores. -/

def Part.gives (film t : N → Rat) (i : N) : Rat := p.leaves t i + film i * t i

theorem Part.gives_less (film s t : N → Rat) (i : N) : p.gives film (fun j => s j - t j) i = p.gives film s i - p.gives film t i := by
  have : p.leaves (fun j => s j - t j) i = p.leaves s i - p.leaves t i := by
    unfold Part.leaves
    rw [total_congr (g := fun j => p.k i j * s j + (-1) * (p.k i j * t j)) (fun j _ => by grind), total_add, total_scale]; grind
  unfold Part.gives; rw [this]; grind

/-- If some temperatures `high`, all above zero, give heat off everywhere, then whatever gives off nowhere less than nothing
is nowhere below zero. -/
theorem Part.not_below (film high : N → Rat) (above : ∀ i ∈ p.nodes, 0 < high i) (gives : ∀ i ∈ p.nodes, 0 < p.gives film high i)
    (t : N → Rat) (h : ∀ i ∈ p.nodes, 0 ≤ p.gives film t i) : ∀ i ∈ p.nodes, 0 ≤ t i := by
  intro j hj
  -- Where `t` is lowest against `high`.
  obtain ⟨i, hi, top⟩ := highest (List.ne_nil_of_mem hj) (fun n => -(t n) * (high n)⁻¹)
  have inv (n : N) (hn : n ∈ p.nodes) : (high n)⁻¹ * high n = 1 := Rat.inv_mul_cancel _ (by have := above n hn; grind)
  let c := -(t i) * (high i)⁻¹
  have least : ∀ n ∈ p.nodes, 0 ≤ t n + c * high n := by
    intro n hn
    have h1 := top n hn
    have h2 := Rat.mul_nonneg (show 0 ≤ c - -(t n) * (high n)⁻¹ by show 0 ≤ -(t i) * (high i)⁻¹ - _; grind) (Rat.le_of_lt (above n hn))
    have h3 : -(t n) * (high n)⁻¹ * high n = -(t n) := by rw [Rat.mul_assoc, inv n hn]; grind
    have h4 : (c - -(t n) * (high n)⁻¹) * high n = c * high n - -(t n) * (high n)⁻¹ * high n := by grind
    rw [h4, h3] at h2; grind
  have zero : t i + c * high i = 0 := by
    show t i + -(t i) * (high i)⁻¹ * high i = 0
    rw [Rat.mul_assoc, inv i hi]; grind
  suffices c ≤ 0 by
    have h1 := least j hj
    have h2 := Rat.mul_nonneg (show 0 ≤ -c by grind) (Rat.le_of_lt (above j hj))
    grind
  apply Decidable.byContradiction
  intro pos
  -- There the sum of both would be zero and lowest, so nothing flows out of it, and yet both together give something off.
  have low := p.warmest_gives (fun n => -(t n + c * high n)) hi (fun n hn => by have := least n hn; grind)
  have split : p.leaves (fun n => -(t n + c * high n)) i = -(p.leaves t i) - c * p.leaves high i := by
    unfold Part.leaves
    rw [total_congr (g := fun n => (-1) * (p.k i n * t n) + (-c) * (p.k i n * high n)) (fun n _ => by grind), total_add, total_scale, total_scale]
    grind
  rw [split] at low
  have a := h i hi
  have b := Rat.mul_pos (show 0 < c by grind) (gives i hi)
  unfold Part.gives at a b
  have z : film i * (t i + c * high i) = 0 := by rw [zero]; grind
  grind

/-- `answer` leaves something open at each node, and `true` nothing. If temperatures `guess` give off at least as much as is
open everywhere, then no node is off by more than `guess` has there. It does not matter how any of the three was found. -/
theorem Part.off (film high : N → Rat) (above : ∀ i ∈ p.nodes, 0 < high i) (gives : ∀ i ∈ p.nodes, 0 < p.gives film high i)
    (acts exact answer guess : N → Rat) (solves : ∀ i ∈ p.nodes, p.gives film exact i = acts i)
    (enough : ∀ i ∈ p.nodes, acts i - p.gives film answer i ≤ p.gives film guess i ∧ p.gives film answer i - acts i ≤ p.gives film guess i) :
    ∀ i ∈ p.nodes, exact i - answer i ≤ guess i ∧ answer i - exact i ≤ guess i := by
  intro i hi
  have one := p.not_below film high above gives (fun j => guess j - (exact j - answer j)) (fun j hj => by
    rw [p.gives_less film guess (fun j => exact j - answer j), p.gives_less]
    have := (enough j hj).1; have := solves j hj; grind) i hi
  have two := p.not_below film high above gives (fun j => guess j - (answer j - exact j)) (fun j hj => by
    rw [p.gives_less film guess (fun j => answer j - exact j), p.gives_less]
    have := (enough j hj).2; have := solves j hj; grind) i hi
  constructor <;> grind

/-- What makes up for a guess that gives off too little: `lacks` times `high`, where that is enough at every node. -/
theorem Part.made_up (film high guess owes : N → Rat) (lacks : Rat) (i : N)
    (h : owes i - p.gives film guess i ≤ lacks * p.gives film high i) :
    owes i ≤ p.gives film (fun j => guess j + lacks * high j) i := by
  have : p.leaves (fun j => guess j + lacks * high j) i = p.leaves guess i + lacks * p.leaves high i := by
    unfold Part.leaves
    rw [total_congr (g := fun j => p.k i j * guess j + lacks * (p.k i j * high j)) (fun j _ => by grind), total_add, total_scale]
  unfold Part.gives at *; rw [this]; grind

/-! ## Melting

A material keeps what heat it has, and its temperature follows from that. -/

structure Melts where
  takes : Rat
  solid : Rat
  liquid : Rat
  width : Rat
  sound : 0 < takes ∧ 0 < solid ∧ 0 < liquid ∧ 0 < width

/-- `Melts::warm` and `Melts::heat`, counted from the melting point. -/
def Melts.warm (m : Melts) (heat : Rat) : Rat :=
  if heat ≤ 0 then heat / m.solid else if heat < m.takes then m.width * heat / m.takes else m.width + (heat - m.takes) / m.liquid
def Melts.heat (m : Melts) (warm : Rat) : Rat :=
  if warm ≤ 0 then warm * m.solid else if warm < m.width then warm / m.width * m.takes else m.takes + (warm - m.width) * m.liquid

/-- The heat that belongs to a temperature gives that temperature back, so nothing is gained or lost by starting from one. -/
theorem Melts.back (m : Melts) (t : Rat) : m.warm (m.heat t) = t := by
  obtain ⟨h1, h2, h3, h4⟩ := m.sound
  have i1 := Rat.inv_mul_cancel m.takes (by grind)
  have i2 := Rat.inv_mul_cancel m.solid (by grind)
  have i3 := Rat.inv_mul_cancel m.liquid (by grind)
  have i4 := Rat.inv_mul_cancel m.width (by grind)
  unfold Melts.heat
  by_cases a : t ≤ 0
  · have : t * m.solid ≤ 0 := by have := Rat.mul_nonneg (show 0 ≤ -t by grind) (Rat.le_of_lt h2); grind
    simp only [a, ite_true, Melts.warm, this, Rat.div_def, Rat.mul_assoc, Rat.mul_comm m.solid, i2]; grind
  · by_cases b : t < m.width
    · have w := Rat.inv_pos.mpr h4
      have p1 : 0 < t / m.width * m.takes := by rw [Rat.div_def]; exact Rat.mul_pos (Rat.mul_pos (by grind) w) h1
      have p2 : t / m.width * m.takes < m.takes := by
        have := Rat.mul_pos (Rat.mul_pos (show 0 < m.width - t by grind) w) h1
        have same : (m.width - t) * m.width⁻¹ * m.takes = m.takes - t * m.width⁻¹ * m.takes := by
          have : (m.width - t) * m.width⁻¹ = 1 - t * m.width⁻¹ := by grind
          rw [this]; grind
        rw [Rat.div_def]; grind
      have : m.width * (t / m.width * m.takes) / m.takes = t := by rw [Rat.div_def, Rat.div_def]; grind
      simp only [a, b, ite_true, ite_false, Melts.warm, show ¬ t / m.width * m.takes ≤ 0 by grind, p2, this]
    · have := Rat.mul_nonneg (show 0 ≤ t - m.width by grind) (Rat.le_of_lt h3)
      have e : (m.takes + (t - m.width) * m.liquid - m.takes) / m.liquid = t - m.width := by rw [Rat.div_def]; grind
      simp only [a, b, ite_false, Melts.warm, show ¬ m.takes + (t - m.width) * m.liquid ≤ 0 by grind,
        show ¬ m.takes + (t - m.width) * m.liquid < m.takes by grind, e]
      grind

/-! ## Surfaces that radiate to each other

`sees i j` is the area of piece `i` times the share of its view that `j` fills, as `core/src/heat/radiate.rs` counts it with
rays. Each ray counts for both ends alike, so `sees` is symmetric whatever the rays hit. The room is one more piece. -/

structure Seen (N : Type) where
  pieces : List N
  sees : N → N → Rat
  both : ∀ i j, sees i j = sees j i

variable (s : Seen N)

/-- Counting each ray for both ends makes any count symmetric, and correcting both ends of a pair alike keeps it so. -/
theorem halved_is_both (met : N → N → Rat) (by_ : N → Rat) :
    ∀ i j, by_ i * by_ j * ((met i j + met j i) / 2) = by_ j * by_ i * ((met j i + met i j) / 2) := by
  intro i j; rw [Rat.div_def, Rat.div_def]; grind

/-- What a piece gives off, less what it gets, when `leaves j` is all that leaves `j` for each square metre. -/
def Seen.gives (leaves : N → Rat) (i : N) : Rat := total s.pieces (fun j => s.sees i j * (leaves i - leaves j))

/-- Whatever the pieces are and however few rays there were: what some give, others get. -/
theorem Seen.nothing_lost (leaves : N → Rat) : total s.pieces (s.gives leaves) = 0 := by
  unfold Seen.gives
  have h := total_swap s.pieces s.pieces (fun i j => s.sees i j * (leaves i - leaves j))
  have turned : (fun j => total s.pieces (fun i => s.sees i j * (leaves i - leaves j)))
      = fun j => (-1) * total s.pieces (fun i => s.sees j i * (leaves j - leaves i)) := by
    funext j; rw [← total_scale]
    congr 1; funext i; rw [s.both i j]; grind
  rw [turned, total_scale] at h
  grind

/-- Things that are equally warm give each other nothing. For a grey piece what leaves is what it emits and what it throws back;
when all it gets is `b`, what a black one of its temperature emits, `b` leaves it, whatever share `e` it emits itself. -/
theorem grey_at_rest (e b : Rat) : e * b + (1 - e) * b = b := by grind

theorem Seen.rest (b : Rat) (i : N) : s.gives (fun _ => b) i = 0 := by
  unfold Seen.gives
  have : (fun j => s.sees i j * (b - b)) = fun j => 0 * s.sees i j := by funext j; grind
  rw [this, total_scale]; grind

/-- A grey piece loses `e (b - gets)`, and that is what leaves it less what it gets. So the two ways to count, in the code and
above, are one. -/
theorem same_count (e b gets : Rat) : e * (b - gets) = (e * b + (1 - e) * gets) - gets := by grind

end Warm

#print axioms Warm.total_nil
#print axioms Warm.total_cons
#print axioms Warm.total_add
#print axioms Warm.total_scale
#print axioms Warm.total_congr
#print axioms Warm.total_mono
#print axioms Warm.total_swap
#print axioms Warm.highest
#print axioms Warm.cube_passes_on
#print axioms Warm.cube_rests
#print axioms Warm.cube_mirrors
#print axioms Warm.Part.warmest_gives
#print axioms Warm.Part.nothing_lost
#print axioms Warm.Part.Step.never_warmer
#print axioms Warm.Part.Step.nothing_lost
#print axioms Warm.Part.Step.difference
#print axioms Warm.Part.Step.errors_add
#print axioms Warm.Part.gives_less
#print axioms Warm.Part.not_below
#print axioms Warm.Part.off
#print axioms Warm.Part.made_up
#print axioms Warm.Melts.back
#print axioms Warm.halved_is_both
#print axioms Warm.Seen.nothing_lost
#print axioms Warm.grey_at_rest
#print axioms Warm.Seen.rest
#print axioms Warm.same_count
#print axioms Warm.Part.with
