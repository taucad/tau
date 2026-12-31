import Words
/-!
# The words of a circuit, written in the core

A join, a wire, a breadboard, a real source, a regulator, what a part draws, a pin that is driven and one that reads, a value,
a channel, and a servo with its line of torque. Each is written as parts of the core, and beside it stands what it means,
said of the volts between points and of what everything else takes out of them, and a theorem that its parts mean that.

The coordinate of a point is what its voltage has added up to, so its rate is its volts (`Is.parts`). `Takes` is the current
that the rest of a model takes out of a point. Nothing here says that currents add up: that is the balance of efforts.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

/-! ## Tools -/

/-- Each number that a model keeps for itself is a coordinate. Nothing is said of what else geometry sees. -/
def Owns (μ : Moment K Prim) : Prop := ∀ i j, (μ.see (.own i)).row j = if j = i then 1 else 0

theorem at_owns (q v acc : Nat → K) (eff : Nat → Nat → K) : Owns (at_ q v acc eff) := fun _ _ => rfl

/-- What the parts `rest` take out of the coordinate `i` at a moment. For a point of a circuit it is a current, and for a
joint a torque. -/
noncomputable def Takes (n : Nat) (rest : List (P K)) (o : Outside K) (μ : Moment K Prim) (i : Nat) : K :=
  push (present n rest o μ) μ i

/-- A model that holds, seen from some of its parts: each of them is kept, and what they push with at a coordinate is what the
rest takes there, the other way. -/
theorem seen_from {n : Nat} {ps rest : List (P K)} {o : Outside K} {μ : Moment K Prim}
    (here : ∀ p ∈ ps, p.here o.time = true) (s : Holds n (ps ++ rest) o μ) :
    (∀ p ∈ ps, (p.now n μ o).Kept n μ) ∧
      ∀ i, i < n → total ps (fun p => (p.now n μ o).push μ i) + Takes n rest o μ i = 0 := by
  have all : present n (ps ++ rest) o μ = ps.map (fun p => p.now n μ o) ++ present n rest o μ := by
    unfold present
    rw [List.filter_append, List.map_append, List.filter_eq_self.2 here]
  have mapped : ∀ (l : List (P K)) (i : Nat),
      push (l.map (fun p => p.now n μ o)) μ i = total l (fun p => (p.now n μ o).push μ i) := by
    intro l i
    induction l with
    | nil => rfl
    | cons a l ih => simp only [push, List.map_cons, total] at ih ⊢; rw [ih]
  obtain ⟨⟨kept, cancel⟩, _⟩ := s
  rw [all] at kept cancel
  refine ⟨fun p m => kept _ (List.mem_append_left _ (List.mem_map.2 ⟨p, m, rfl⟩)), fun i hi => ?_⟩
  have := cancel i hi
  rw [push_together, mapped] at this
  exact this

theorem one_here (id : Nat) (m : M K) (sh : Shape K Prim) (t : K) : (one id m sh).here t = true := rfl

/-- What a kept part of one measure says. -/
theorem one_kept {n id : Nat} {m : M K} {sh : Shape K Prim} {o : Outside K} {μ : Moment K Prim}
    (kept : ((one id m sh).now n μ o).Kept n μ) :
    (sh.now n μ o).admits 1 (fun _ => m.val μ.see) (fun _ => m.rate n μ.see μ.v) (fun _ => m.gain n μ.see μ.acc) (μ.eff id) :=
  no_group_holds rfl kept

theorem one_push (n id : Nat) (m : M K) (sh : Shape K Prim) (o : Outside K) (μ : Moment K Prim) (i : Nat) :
    ((one id m sh).now n μ o).push μ i = m.row μ.see i * μ.eff id 0 := sum_one _

theorem own_rate {n : Nat} {μ : Moment K Prim} (w : Owns μ) {i : Nat} (hi : i < n) :
    (Measure.prim (Prim.own i) : M K).rate n μ.see μ.v = μ.v i := by
  simp only [Measure.rate, Measure.row]
  rw [sum_same (g := fun j => (if j = i then 1 else 0) * μ.v j) (fun j _ => by rw [w i j])]
  exact sum_pick hi μ.v

/-- The volts from `b` up to `a`. -/
theorem across_rate {n : Nat} {μ : Moment K Prim} (w : Owns μ) {a b : Nat} (ha : a < n) (hb : b < n) :
    (across a b : M K).rate n μ.see μ.v = μ.v a - μ.v b := by
  simp only [across, less]
  rw [rate_plus, rate_times, own_rate w ha, own_rate w hb]; grind

theorem across_row {μ : Moment K Prim} (w : Owns μ) (a b i : Nat) :
    (across a b : M K).row μ.see i = (if i = a then 1 else 0) - (if i = b then 1 else 0) := by
  simp only [across, less, Measure.row, w a i, w b i]; grind

theorem heldBetween_within {lo hi : K} (order : lo ≤ hi) (x : K) :
    lo ≤ heldBetween (some (lo, hi)) x ∧ heldBetween (some (lo, hi)) x ≤ hi ∧
      (lo ≤ x → x ≤ hi → heldBetween (some (lo, hi)) x = x) := by
  simp only [heldBetween]
  by_cases a : x < lo
  · simp only [a, ite_true]; grind
  · by_cases b : hi < x
    · simp only [a, b, ite_true, ite_false]; grind
    · simp only [a, b, ite_false]; grind

theorem over_nonneg {a b : K} (ha : 0 ≤ a) (hb : 0 < b) : 0 ≤ a / b := by
  apply Classical.byContradiction
  intro no
  have := OrderedRing.mul_pos hb (show (0 : K) < -(a / b) by grind)
  have : b * (a / b) = a := by grind
  grind

/-! ## What joins -/

/-- A seat, a strip or a solder point: two points that are one metal. -/
def join (id a b : Nat) : P K := lock id (across a b)

/-- **What is joined is at one voltage, and what goes in at one comes out at the other.** That is all that a join says: any
current through it is answered. -/
theorem join_means {n id a b : Nat} (ha : a < n) (hb : b < n) (ab : a ≠ b) {rest : List (P K)} {o : Outside K}
    {μ : Moment K Prim} (w : Owns μ) (s : Holds n ([join id a b] ++ rest) o μ) :
    μ.v a = μ.v b ∧ Takes n rest o μ a = -Takes n rest o μ b := by
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by cases List.mem_singleton.1 m; rfl) s
  have k := one_kept (kept _ List.mem_cons_self)
  simp only [Shape.now, Law.admits, all_one] at k
  have r := (lock_means k).2.1
  rw [across_rate w ha hb] at r
  have pa := bal a ha
  have pb := bal b hb
  simp only [total, join, lock, lockAt, one_push, across_row w] at pa pb
  exact ⟨by grind, by grind⟩

/-- A join takes any current, and says of its measure that it is nought and stays so. -/
theorem join_takes_any (id a b n : Nat) (μ : Moment K Prim) (o : Outside K) (h r acc e : Nat → K) :
    ((join id a b).shape.now n μ o).admits 1 h r acc e ↔ h 0 = 0 ∧ r 0 = 0 ∧ acc 0 = 0 := by
  simp only [join, lock, lockAt, one, Shape.now, Law.admits, all_one]
  refine ⟨lock_means, fun ⟨x, y, z⟩ => ?_⟩
  simp only [Bounded, x, y, z]
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩ <;> grind

/-- A breadboard: each strip is a list of holes, and its first hole is joined to each of the others. `id` is the number of the
first join, and the strip that comes next goes on from there. -/
def strips (id : Nat) : List (List Nat) → List (P K)
  | [] => []
  | [] :: more => strips id more
  | (a :: holes) :: more => (holes.mapIdx (fun i b => join (id + i) a b)) ++ strips (id + holes.length) more

/-- **A breadboard joins two holes exactly where they are in one strip.** Every part of it is a join of two holes of one
strip, so there is nothing between strips, and all the holes of a strip are at the voltage of its first. -/
theorem strips_mean (board : List (List Nat)) : ∀ id : Nat,
    (∀ p ∈ (strips id board : List (P K)), ∃ strip ∈ board, ∃ a ∈ strip, ∃ b ∈ strip, ∃ i, p = join i a b) ∧
    (∀ (n : Nat) (o : Outside K) (μ : Moment K Prim), Owns μ → (∀ strip ∈ board, ∀ a ∈ strip, a < n) →
      (∀ p ∈ (strips id board : List (P K)), (p.now n μ o).Kept n μ) →
      ∀ strip ∈ board, ∀ a ∈ strip, ∀ b ∈ strip, μ.v a = μ.v b) := by
  induction board with
  | nil => intro id; exact ⟨fun p m => (nomatch m), fun _ _ _ _ _ _ _ m => (nomatch m)⟩
  | cons strip more ih =>
    intro id
    cases strip with
    | nil =>
      obtain ⟨one, two⟩ := ih id
      refine ⟨fun p m => ?_, fun n o μ w within kept strip m => ?_⟩
      · obtain ⟨s, hs, rest⟩ := one p m
        exact ⟨s, List.mem_cons_of_mem _ hs, rest⟩
      · cases List.mem_cons.1 m with
        | inl e => subst e; intro a ha; exact nomatch ha
        | inr m => exact two n o μ w (fun s hs => within s (List.mem_cons_of_mem _ hs)) kept strip m
    | cons first holes =>
      obtain ⟨one, two⟩ := ih (id + holes.length)
      refine ⟨fun p m => ?_, fun n o μ w within kept strip m => ?_⟩
      · cases List.mem_append.1 m with
        | inl m =>
          obtain ⟨i, hi, e⟩ := List.mem_mapIdx.1 m
          exact ⟨_, List.mem_cons_self, first, List.mem_cons_self, holes[i], List.mem_cons_of_mem _ (List.getElem_mem hi),
            id + i, e.symm⟩
        | inr m =>
          obtain ⟨s, hs, rest⟩ := one p m
          exact ⟨s, List.mem_cons_of_mem _ hs, rest⟩
      · cases List.mem_cons.1 m with
        | inr m =>
          exact two n o μ w (fun s hs => within s (List.mem_cons_of_mem _ hs))
            (fun p hp => kept p (List.mem_append_right _ hp)) strip m
        | inl e =>
          subst e
          have like : ∀ b ∈ first :: holes, μ.v b = μ.v first := by
            intro b hb
            cases List.mem_cons.1 hb with
            | inl e => rw [e]
            | inr hb =>
              obtain ⟨i, hi, e⟩ := List.getElem_of_mem hb
              have k := one_kept (kept (join (id + i) first b)
                (List.mem_append_left _ (List.mem_mapIdx.2 ⟨i, hi, by rw [e]⟩)))
              simp only [Shape.now, Law.admits, all_one] at k
              have r := (lock_means k).2.1
              rw [across_rate w (within _ List.mem_cons_self _ List.mem_cons_self)
                (within _ List.mem_cons_self _ (List.mem_cons_of_mem _ hb))] at r
              grind
          intro a ha b hb
          rw [like a ha, like b hb]

/-- A wire or a trace: ohm metres of its material, metres, and square metres. -/
structure Wire (K : Type) where
  resistivity : K
  length : K
  area : K

def Wire.ohms (w : Wire K) : K := w.resistivity * w.length / w.area

/-- A wire resists, as a resistor does. -/
def Wire.part (id a b : Nat) (w : Wire K) : P K := one id (across a b) (oneShape (One.resists (fun r => r / w.ohms)))

/-- **A wire is Ohm's law with the resistance that its material, its length and its area give.** What the rest takes out at
`b` comes in at `a`, and the volts from `b` up to `a` are that current times the ohm metres and the length, over the area. So
a wire twice as long loses twice as much, and one twice as thick half as much. It takes up power and never gives any. -/
theorem wire_means (wire : Wire K) (hr : 0 < wire.resistivity) (hl : 0 < wire.length) (hs : 0 < wire.area)
    {n id a b : Nat} (ha : a < n) (hb : b < n) (ab : a ≠ b) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim}
    (w : Owns μ) (s : Holds n ([wire.part id a b] ++ rest) o μ) :
    Takes n rest o μ a = -Takes n rest o μ b ∧
      (μ.v a - μ.v b) * wire.area = Takes n rest o μ b * (wire.resistivity * wire.length) ∧
      0 ≤ (μ.v a - μ.v b) * Takes n rest o μ b := by
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by cases List.mem_singleton.1 m; rfl) s
  have k := (oneShape_admits _ _ _ _ _ _ _ _).1 (one_kept (kept _ List.mem_cons_self))
  simp only [One.resists] at k
  rw [across_rate w ha hb] at k
  have pa := bal a ha
  have pb := bal b hb
  simp only [total, Wire.part, one_push, across_row w] at pa pb
  have rl := OrderedRing.mul_pos hr hl
  have law : (μ.v a - μ.v b) * wire.area = Takes n rest o μ b * (wire.resistivity * wire.length) := by
    have e : Takes n rest o μ b = (μ.v a - μ.v b) / wire.ohms := by rw [← k]; grind
    rw [e]; unfold Wire.ohms
    generalize wire.resistivity * wire.length = x at rl
    have : wire.area ≠ 0 := by grind
    have : x ≠ 0 := by grind
    have : x / wire.area * (wire.area / x) = 1 := by grind
    have : (μ.v a - μ.v b) / (x / wire.area) = (μ.v a - μ.v b) * (wire.area / x) := by grind
    grind
  refine ⟨by grind, law, ?_⟩
  generalize Takes n rest o μ b = i at *
  generalize μ.v a - μ.v b = u at *
  have e : u = i * (wire.resistivity * wire.length / wire.area) := by grind
  have := mul_nonneg (square_nonneg i) (over_nonneg (show 0 ≤ wire.resistivity * wire.length by grind) hs)
  rw [e]; grind

/-! ## What feeds -/

/-- A source as it is: a course of volts from its minus up to its plus, behind a resistance. -/
structure Source (K : Type) where
  volts : Course K
  ohms : K

open Classical in
/-- A source with a resistance has a point `inside` that nothing else touches: its volts are set there, and the resistance
lies between there and its plus. One without a resistance has its volts set at its plus. -/
noncomputable def Source.parts (id plus minus inside : Nat) (s : Source K) : List (P K) :=
  let sets := sets1 (.clock s.volts.sum) (.clock s.volts.value) (.clock s.volts.slope)
  if s.ohms = 0 then [one id (across plus minus) sets]
  else [one id (across inside minus) sets, one (id + 1) (across plus inside) (oneShape (One.resists (fun r => r / s.ohms)))]

/-- **A source gives its stated volts less the drop inside.** What the rest takes out of its plus comes back at its minus, and
the volts between the two are those of the course at the time less that current times the ohms. -/
theorem source_means (source : Source K) {n id plus minus inside : Nat} (hp : plus < n) (hm : minus < n) (hi : inside < n)
    (pm : plus ≠ minus) (pi : plus ≠ inside) (mi : minus ≠ inside) {rest : List (P K)} {o : Outside K}
    {μ : Moment K Prim} (w : Owns μ) (alone : Takes n rest o μ inside = 0)
    (s : Holds n (source.parts id plus minus inside ++ rest) o μ) :
    μ.v plus - μ.v minus = source.volts.value o.time - source.ohms * Takes n rest o μ plus ∧
      Takes n rest o μ minus = -Takes n rest o μ plus := by
  by_cases z : source.ohms = 0
  · simp only [Source.parts, z, ite_true] at s ⊢
    obtain ⟨kept, bal⟩ := seen_from (fun p m => by cases List.mem_singleton.1 m; rfl) s
    have k := one_kept (kept _ List.mem_cons_self)
    simp only [sets1, Shape.now, Signal.now, Law.admits, all_one] at k
    rw [across_rate w hp hm] at k
    have a := bal plus hp
    have b := bal minus hm
    simp only [total, one_push, across_row w] at a b
    exact ⟨by grind, by grind⟩
  · simp only [Source.parts, z, ite_false] at s ⊢
    obtain ⟨kept, bal⟩ := seen_from (fun p m => by
      simp only [List.mem_cons, List.not_mem_nil, or_false] at m
      rcases m with rfl | rfl <;> rfl) s
    have k := one_kept (kept _ List.mem_cons_self)
    have k2 := (oneShape_admits _ _ _ _ _ _ _ _).1 (one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self)))
    simp only [sets1, Shape.now, Signal.now, Law.admits, all_one] at k
    simp only [One.resists] at k2
    rw [across_rate w hi hm] at k
    rw [across_rate w hp hi] at k2
    have a := bal plus hp
    have b := bal minus hm
    have c := bal inside hi
    simp only [total, one_push, across_row w] at a b c
    have drop : source.ohms * μ.eff (id + 1) 0 = μ.v plus - μ.v inside := by rw [k2]; grind
    have same : μ.eff (id + 1) 0 = -Takes n rest o μ plus := by grind
    rw [same] at drop
    exact ⟨by grind, by grind⟩

/-- What a part takes by itself, from its least to its most. A least below nought says that it may give as much back. -/
structure Draw (K : Type) where
  least : K
  most : K

/-- Where between the two it stands is a signal, `asks`, which nothing in a circuit fixes. -/
noncomputable def Draw.now (asks : Signal K Prim) (d : Draw K) : Signal K Prim :=
  .curve (heldBetween (some (d.least, d.most))) asks

open Classical in
/-- One while a current flows through the part and nought while none does. What a part uses up flows only while its supply is
above its return, so it never pulls the one below the other. A part that also gives back does so whatever the volts. -/
noncomputable def Draw.flows (supply back : Nat) (d : Draw K) : Signal K Prim :=
  if d.least < 0 then .steady 1 else .curve (fun u => if 0 < u then 1 else 0) (.rate (across supply back))
noncomputable def Draw.part (id supply back : Nat) (asks : Signal K Prim) (d : Draw K) : P K :=
  one id (across supply back) (gives1 (.times (.steady (-1)) (.times (d.flows supply back) (d.now asks))))

open Classical in
theorem flows_now (d : Draw K) (n supply back : Nat) (μ : Moment K Prim) (o : Outside K) :
    (d.flows supply back).now n μ o
      = if d.least < 0 ∨ 0 < (across supply back : M K).rate n μ.see μ.v then 1 else 0 := by
  unfold Draw.flows
  by_cases low : d.least < 0
  · simp only [low, true_or, ite_true, Signal.now]
  · simp only [low, false_or, ite_false, Signal.now]
    congr

/-- **A part draws no less than its least and no more than its most while its supply is above its return, and nothing at all
when it is not.** Any current between the two is one that it may draw. What it takes at its supply it gives back at its
return, and it uses up power and never makes any. Only a part whose least is below nought, which may give back, draws
whatever the volts. -/
theorem draw_means (d : Draw K) (order : d.least ≤ d.most) (asks : Signal K Prim) {n id supply back : Nat} (hs : supply < n)
    (hb : back < n) (sb : supply ≠ back) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (s : Holds n ([d.part id supply back asks] ++ rest) o μ) :
    let taken := -Takes n rest o μ supply
    let over := μ.v supply - μ.v back
    Takes n rest o μ back = taken ∧
      (0 < over ∨ d.least < 0 → d.least ≤ taken ∧ taken ≤ d.most ∧
        (d.least ≤ asks.now n μ o → asks.now n μ o ≤ d.most → taken = asks.now n μ o)) ∧
      (0 ≤ d.least → ¬ 0 < over → taken = 0) ∧ (0 ≤ d.least → 0 ≤ over * taken) := by
  intro taken over
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by cases List.mem_singleton.1 m; rfl) s
  have k := one_kept (kept _ List.mem_cons_self)
  simp only [gives1, Shape.now, Signal.now, Law.admits, all_one, flows_now] at k
  rw [across_rate w hs hb] at k
  simp only [Draw.now, Signal.now] at k
  have a := bal supply hs
  have b := bal back hb
  simp only [total, Draw.part, one_push, across_row w] at a b
  obtain ⟨x, y, z⟩ := heldBetween_within order (asks.now n μ o)
  have gone : Takes n rest o μ back = taken := by grind
  by_cases up : d.least < 0 ∨ 0 < μ.v supply - μ.v back
  · simp only [up, ite_true] at k
    have e : taken = heldBetween (some (d.least, d.most)) (asks.now n μ o) := by grind
    refine ⟨gone, fun _ => by rw [e]; exact ⟨x, y, z⟩, fun h0 no => ?_, fun h0 => ?_⟩
    · rcases up with up | up
      · grind
      · exact absurd up no
    · rcases up with up | up
      · grind
      · exact mul_nonneg (show 0 ≤ over by grind) (by rw [e]; grind)
  · simp only [up, ite_false] at k
    have e : taken = 0 := by grind
    refine ⟨gone, fun h => ?_, fun _ _ => e, fun _ => by rw [e]; grind⟩
    exact absurd (h.symm) up

/-- How a regulator makes its volts. A linear one takes the current that it gives and needs its input so far above its
output. A switching one takes the power that it gives, over the least share of it that comes out. -/
inductive Way (K : Type)
  | Linear (dropout : K)
  | Switching (efficiency : K)

structure Regulator (K : Type) where
  way : Way K
  volts : K
  least : K
  own : Draw K

/-- The amperes that it takes for each that it gives. A switching one is counted at the least volts of its input, where it
takes the most. -/
def Regulator.ratio (g : Regulator K) : K :=
  match g.way with
  | .Linear _ => 1
  | .Switching efficiency => g.volts / (efficiency * g.least)

open Classical in
/-- What it takes for the current `through` that runs through its output from there to its return, which is below nought
when it gives. A current that is pushed into its output from outside is not given back at its input. -/
noncomputable def Regulator.converts (g : Regulator K) (through : K) : K := if through < 0 then g.ratio * -through else 0

/-- Its output is held at its volts over its return. Its input takes what `converts` says and its own draw. -/
noncomputable def Regulator.parts (id input output back : Nat) (asks : Signal K Prim) (g : Regulator K) : List (P K) :=
  [one id (across output back) (sets1 (.clock (fun t => g.volts * t)) (.steady g.volts) (.steady 0)),
   one (id + 1) (across input back)
     (gives1 (.times (.steady (-1)) (.plus (.curve g.converts (.effort id 0)) (g.own.now asks))))]

/-- What the reader holds of a regulator's numbers. -/
def Regulator.Fair (g : Regulator K) : Prop :=
  0 ≤ g.volts ∧ 0 < g.least ∧ 0 ≤ g.own.least ∧ g.own.least ≤ g.own.most ∧
    (match g.way with
      | .Linear dropout => 0 ≤ dropout
      | .Switching efficiency => 0 < efficiency ∧ efficiency ≤ 1)

/-- The needed check of its input: at or above its least, and for a linear one so far above its output. -/
def Regulator.Fed (g : Regulator K) (volts : K) : Prop :=
  g.least ≤ volts ∧ (match g.way with
    | .Linear dropout => g.volts + dropout ≤ volts
    | .Switching _ => True)

/-- **A regulator holds its output at its volts, and while its input is fed it gives no more power than it takes.** What
the rest takes out of its output is what it gives, and what it takes is what the rest gives at its input. The volts at its
output stand whatever the input is, so they mean something only beside the check that the input is fed. -/
theorem regulator_means (g : Regulator K) (fair : g.Fair) (asks : Signal K Prim) {n id input output back : Nat}
    (hi : input < n) (ho : output < n) (hb : back < n) (io : input ≠ output) (ib : input ≠ back) (ob : output ≠ back)
    {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (s : Holds n (g.parts id input output back asks ++ rest) o μ) :
    let given := Takes n rest o μ output
    let taken := -Takes n rest o μ input
    μ.v output - μ.v back = g.volts ∧ g.own.least ≤ taken ∧ Takes n rest o μ back = taken - given ∧
      (0 ≤ given → g.ratio * given + g.own.least ≤ taken ∧ taken ≤ g.ratio * given + g.own.most) ∧
      (g.Fed (μ.v input - μ.v back) → g.volts * given ≤ (μ.v input - μ.v back) * taken) := by
  intro given taken
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by
    simp only [Regulator.parts, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl <;> rfl) s
  have k := one_kept (kept _ List.mem_cons_self)
  have k2 := one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self))
  simp only [sets1, Shape.now, Signal.now, Law.admits, all_one] at k
  simp only [gives1, Draw.now, Shape.now, Signal.now, Law.admits, all_one] at k2
  rw [across_rate w ho hb] at k
  have a := bal input hi
  have b := bal output ho
  have c := bal back hb
  simp only [total, Regulator.parts, one_push, across_row w] at a b c
  obtain ⟨hv, hl, own0, order, hw⟩ := fair
  obtain ⟨x, y, _⟩ := heldBetween_within order (asks.now n μ o)
  generalize heldBetween (some (g.own.least, g.own.most)) (asks.now n μ o) = own at k2 x y
  have out : μ.eff id 0 = -given := by grind
  have inn : taken = g.converts (-given) + own := by rw [← out]; grind
  have back' : Takes n rest o μ back = taken - given := by grind
  have r0 : 0 ≤ g.ratio := by
    unfold Regulator.ratio
    cases e : g.way with
    | Linear dropout => simp only; have := OrderedRing.zero_lt_one (R := K); grind
    | Switching efficiency =>
      simp only [e] at hw ⊢
      exact over_nonneg hv (OrderedRing.mul_pos hw.1 hl)
  refine ⟨k.2.1, ?_, back', fun pos => ?_, fun fed => ?_⟩
  · rw [inn]; unfold Regulator.converts
    by_cases p : -given < 0
    · have := mul_nonneg r0 (show 0 ≤ - -given by grind)
      simp only [p, ite_true]; grind
    · simp only [p, ite_false]; grind
  · have : g.converts (-given) = g.ratio * given := by
      unfold Regulator.converts
      by_cases p : -given < 0
      · simp only [p, ite_true]; grind
      · have : given = 0 := by grind
        rw [this]; grind
    rw [inn, this]; grind
  · obtain ⟨enough, above⟩ := fed
    generalize μ.v input - μ.v back = u at enough above ⊢
    have own_pays := mul_nonneg (show 0 ≤ u by grind) (show 0 ≤ own by grind)
    rw [inn]; unfold Regulator.converts
    by_cases p : -given < 0
    · simp only [p, ite_true]
      have key : g.volts ≤ u * g.ratio := by
        unfold Regulator.ratio
        cases e : g.way with
        | Linear dropout => simp only [e] at hw above ⊢; grind
        | Switching efficiency =>
          simp only [e] at hw ⊢
          obtain ⟨e0, e1⟩ := hw
          have el := OrderedRing.mul_pos e0 hl
          have one := over_nonneg hv el
          have : (efficiency * g.least) * (g.volts / (efficiency * g.least)) = g.volts := by grind
          have less := mul_nonneg (show 0 ≤ 1 - efficiency by grind) (show 0 ≤ g.least by grind)
          have := mul_nonneg one (show 0 ≤ u - efficiency * g.least by grind)
          grind
      have := mul_nonneg (show 0 ≤ u * g.ratio - g.volts by grind) (show 0 ≤ given by grind)
      grind
    · simp only [p, ite_false]
      have := mul_nonneg hv (show 0 ≤ -given by grind)
      grind

/-- **Without the check of its input a regulator gives power that nobody pays for.** A linear one with no draw of its own
that is fed below its volts gives more than it takes, as soon as it gives anything. -/
theorem regulator_unfed (g : Regulator K) (linear : g.way = .Linear 0) (fair : g.Fair) (own : g.own.most = 0) (asks : Signal K Prim)
    {n id input output back : Nat} (hi : input < n) (ho : output < n) (hb : back < n) (io : input ≠ output) (ib : input ≠ back)
    (ob : output ≠ back) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (s : Holds n (g.parts id input output back asks ++ rest) o μ) (gives : 0 < Takes n rest o μ output)
    (low : μ.v input - μ.v back < g.volts) :
    (μ.v input - μ.v back) * -Takes n rest o μ input < g.volts * Takes n rest o μ output := by
  obtain ⟨_, _, _, both, _⟩ := regulator_means g fair asks hi ho hb io ib ob w s
  have b := both (by grind)
  have r1 : g.ratio = 1 := by simp only [Regulator.ratio, linear]
  have o0 := fair.2.2.1
  rw [r1, own] at b
  have : -Takes n rest o μ input = Takes n rest o μ output := by grind
  rw [this]
  have := OrderedRing.mul_pos (show (0 : K) < g.volts - (μ.v input - μ.v back) by grind) gives
  grind

/-- **A diode takes up power and never gives any, and forward it is a difference between nought and its stated volts.**
`volts` and `amperes` are the point that is stated of it, and its curve rises and passes through nought and through that
point. -/
theorem diode_between {leak softness volts amperes : K} {bent : K → K → K → K}
    (rising : ∀ x y, x < y → bent leak softness x < bent leak softness y) (still : bent leak softness 0 = 0)
    (point : bent leak softness volts = amperes) (id a b n : Nat) (course : Wave K → Course K) (μ : Moment K Prim) (o : Outside K)
    (h r acc e : Nat → K)
    (ok : ∀ p ∈ (Is.Diode leak softness).parts id a b course bent, (p.shape.now n μ o).admits 1 h r acc e) :
    0 ≤ e 0 * r 0 ∧ (0 ≤ e 0 → e 0 ≤ amperes → 0 ≤ r 0 ∧ r 0 ≤ volts) := by
  have law : e 0 = bent leak softness (r 0) :=
    (circuit_means (.Diode leak softness) id a b n course bent μ o h r acc e _ List.mem_cons_self).1 (ok _ List.mem_cons_self)
  have low := rising (r 0) 0
  have high := rising 0 (r 0)
  have beyond := rising volts (r 0)
  refine ⟨?_, fun forward most => ⟨by grind, by grind⟩⟩
  by_cases up : 0 ≤ r 0
  · by_cases z : r 0 = 0
    · rw [z]; grind
    · exact mul_nonneg (by grind) up
  · have := mul_nonneg (show 0 ≤ -e 0 by grind) (show 0 ≤ -r 0 by grind)
    grind

/-! ## At rest

What the steady solver is given. In one state of a circuit at rest, with each range at one of its ends, everything between two
points is one of three things. -/

/-- What a law is while nothing changes. The volts are those of the first point over the second, and the amperes run through
it from the first to the second. A closed switch is nought ohms. A source, a regulator's output and a diode that conducts
are a difference of volts. -/
inductive Stood (K : Type)
  | Ohms (ohms : K)
  | Gap (volts : K)
  | Flows (amps : K)

/-- Gives the rate of what `own` counts to the points as a current, and the volts between them to `own`. -/
def counting (id a b own : Nat) : P K :=
  { id := id, k := 2, measure := fun j => if j = 0 then across a b else .prim (.own own),
    shape := .passes (fun j i => .steady (if j = 0 then (if i = 0 then 0 else 1) else (if i = 0 then -1 else 0))) }

/-- Ohms are said without a division, so that fractions stay exact and nought is a number like another: `own` counts what has
passed through, and its rate is the current. -/
def Stood.parts (id a b own : Nat) : Stood K → List (P K)
  | .Ohms ohms =>
      [counting id a b own, one (id + 1) (.prim (.own own)) (oneShape (One.resists (fun r => ohms * r)))]
  | .Gap volts => [one id (across a b) (sets1 (.clock (fun t => volts * t)) (.steady volts) (.steady 0))]
  | .Flows amps => [one id (across a b) (gives1 (.steady (-amps)))]

/-- What each says of the volts `u` across it and the current `i` through it. -/
def Stood.says (u i : K) : Stood K → Prop
  | .Ohms ohms => u = ohms * i
  | .Gap volts => u = volts
  | .Flows amps => i = amps

theorem sum_two (f : Nat → K) : sum 2 f = f 0 + f 1 := by simp only [sum]; grind

theorem counting_push (n id a b own : Nat) (o : Outside K) (μ : Moment K Prim) (i : Nat) :
    ((counting id a b own).now n μ o).push μ i = (across a b : M K).row μ.see i * μ.eff id 0 + (μ.see (.own own)).row i * μ.eff id 1 := by
  simp only [Element.push, Part.now, counting, sum_two, Element.e, ite_true, show ¬ (1 : Nat) = 0 by omega, ite_false, Measure.row]

theorem counting_kept {n id a b own : Nat} {o : Outside K} {μ : Moment K Prim} (w : Owns μ) (ha : a < n) (hb : b < n) (ho : own < n)
    (kept : ((counting id a b own).now n μ o).Kept n μ) : μ.eff id 0 = μ.v own ∧ μ.eff id 1 = -(μ.v a - μ.v b) := by
  have k := no_group_holds rfl kept
  simp only [Part.now, counting, Shape.now, Signal.now, Law.admits] at k
  have k0 := k 0 (by omega)
  have k1 := k 1 (by omega)
  simp only [sum_two, Element.r, Element.e, ite_true, show ¬ (1 : Nat) = 0 by omega, ite_false, across_rate w ha hb, own_rate w ho] at k0 k1
  exact ⟨by grind, by grind⟩

/-- **At rest a law is Ohm's, a given difference or a given current.** What goes in at the one point comes out at the other,
and with ohms that are not below nought it takes up power. -/
theorem stood_means (law : Stood K) {n id a b own : Nat} (ha : a < n) (hb : b < n) (ho : own < n) (ab : a ≠ b) (ao : own ≠ a)
    (bo : own ≠ b) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ) (alone : Takes n rest o μ own = 0)
    (s : Holds n (law.parts id a b own ++ rest) o μ) :
    Takes n rest o μ a = -Takes n rest o μ b ∧ law.says (μ.v a - μ.v b) (Takes n rest o μ b) ∧
      (∀ ohms, law = .Ohms ohms → 0 ≤ ohms → 0 ≤ (μ.v a - μ.v b) * Takes n rest o μ b) := by
  cases law with
  | Ohms ohms =>
    simp only [Stood.parts] at s
    obtain ⟨kept, bal⟩ := seen_from (fun p m => by
      simp only [List.mem_cons, List.not_mem_nil, or_false] at m
      rcases m with rfl | rfl <;> rfl) s
    obtain ⟨k0, k1⟩ := counting_kept w ha hb ho (kept _ List.mem_cons_self)
    have k2 := (oneShape_admits _ _ _ _ _ _ _ _).1 (one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self)))
    simp only [One.resists] at k2
    rw [own_rate w ho] at k2
    have pa := bal a ha
    have pb := bal b hb
    have pc := bal own ho
    simp only [total, one_push, counting_push, across_row w, Measure.row, w own _] at pa pb pc
    simp only [ab, Ne.symm ab, ao, Ne.symm ao, bo, Ne.symm bo, ite_true, ite_false] at pa pb pc
    clear kept bal s
    have i : Takes n rest o μ b = μ.v own := by grind
    have u : μ.v a - μ.v b = ohms * μ.v own := by grind
    refine ⟨by grind, by simp only [Stood.says]; rw [i, u], fun x e h0 => ?_⟩
    cases e
    rw [i, u]
    have := mul_nonneg h0 (square_nonneg (μ.v own)); grind
  | Gap volts =>
    simp only [Stood.parts] at s
    obtain ⟨kept, bal⟩ := seen_from (fun p m => by cases List.mem_singleton.1 m; rfl) s
    have k := one_kept (kept _ List.mem_cons_self)
    simp only [sets1, Shape.now, Signal.now, Law.admits, all_one] at k
    rw [across_rate w ha hb] at k
    have pa := bal a ha
    have pb := bal b hb
    simp only [total, one_push, across_row w] at pa pb
    exact ⟨by grind, k.2.1, fun _ e => nomatch e⟩
  | Flows amps =>
    simp only [Stood.parts] at s
    obtain ⟨kept, bal⟩ := seen_from (fun p m => by cases List.mem_singleton.1 m; rfl) s
    have k := one_kept (kept _ List.mem_cons_self)
    simp only [gives1, Shape.now, Signal.now, Law.admits, all_one] at k
    have pa := bal a ha
    have pb := bal b hb
    simp only [total, one_push, across_row w] at pa pb
    exact ⟨by grind, by simp only [Stood.says]; grind, fun _ e => nomatch e⟩

/-! ## Pins and programs -/

/-- What a program does with one pin: a level that is high while its number is not nought, or a wave of a period that is
high for a width. The width is a signal, because the program moves it. Both in seconds. -/
inductive Channel (K : Type)
  | Level (number : Signal K Prim)
  | Wave (period : K) (width : Signal K Prim)

open Classical in
/-- How long ago the last period began. -/
noncomputable def sinceStart (period t : K) : K :=
  if there : ∃ k : Nat, num k * period ≤ t ∧ t < num (k + 1) * period then t - num (Classical.choose there) * period else 0

open Classical in
/-- One while the pin is told to be high and nought while it is told to be low. -/
noncomputable def Channel.high : Channel K → Signal K Prim
  | .Level number => .curve (fun x => if x = 0 then 0 else 1) number
  | .Wave period width =>
      .curve (fun x => if 0 < x then 1 else 0) (.plus width (.times (.steady (-1)) (.clock (sinceStart period))))

theorem num_grows {a b : Nat} (h : a ≤ b) : (num a : K) ≤ num b := by
  induction h with
  | refl => exact Std.IsPreorder.le_refl _
  | step _ ih => simp only [num]; have := OrderedRing.zero_lt_one (R := K); grind

theorem sinceStart_is {period s : K} (hp : 0 < period) (h0 : 0 ≤ s) (h1 : s < period) (k : Nat) :
    sinceStart period (num k * period + s) = s := by
  have there : ∃ j : Nat, num j * period ≤ num k * period + s ∧ num k * period + s < num (j + 1) * period :=
    ⟨k, by grind, by simp only [num]; grind⟩
  unfold sinceStart
  rw [dite_eq_left there]
  obtain ⟨lo, hi⟩ := Classical.choose_spec there
  generalize Classical.choose there = j at lo hi ⊢
  have grown : ∀ {a b : Nat}, a ≤ b → (num a : K) * period ≤ num b * period := fun {a b} h => by
    have := num_grows (K := K) h
    have := mul_nonneg (show (0 : K) ≤ num b - num a by grind) (show 0 ≤ period by grind)
    grind
  have : j = k := by
    rcases Nat.lt_trichotomy j k with c | c | c
    · have := grown (show j + 1 ≤ k by omega); grind
    · exact c
    · have := grown (show k + 1 ≤ j by omega)
      simp only [num] at this; grind
  subst this; grind

open Classical in
/-- **A wave has its period and its width.** From the start of each period the pin is high for the width and low for the
rest, and every period is like the first. A width of nought or less is low all the time and one of a whole period or more
is high all the time. A level is high exactly while its number is not nought. -/
theorem channel_means (n : Nat) (μ : Moment K Prim) (live : Nat → K) (number width : Signal K Prim) (period : K)
    (hp : 0 < period) :
    (∀ t, (Channel.Level number).high.now n μ ⟨t, live⟩ = if number.now n μ ⟨t, live⟩ = 0 then 0 else 1) ∧
    (∀ (k : Nat) (s : K), 0 ≤ s → s < period →
      (Channel.Wave period width).high.now n μ ⟨num k * period + s, live⟩
        = if s < width.now n μ ⟨num k * period + s, live⟩ then 1 else 0) := by
  refine ⟨fun t => rfl, fun k s h0 h1 => ?_⟩
  simp only [Channel.high, Signal.now, sinceStart_is hp h0 h1 k]
  generalize width.now n μ ⟨num k * period + s, live⟩ = x
  by_cases c : s < x
  · have : 0 < x + -1 * s := by grind
    simp only [c, this, ite_true]
  · have : ¬ 0 < x + -1 * s := by grind
    simp only [c, this, ite_false]

open Classical in
/-- A channel says high or low and nothing between. -/
theorem channel_says (c : Channel K) (n : Nat) (μ : Moment K Prim) (o : Outside K) :
    c.high.now n μ o = 1 ∨ c.high.now n μ o = 0 := by
  have either : ∀ (p : Prop) [Decidable p] (x y : K), (if p then x else y) = x ∨ (if p then x else y) = y := by
    intro p _ x y; by_cases c : p <;> simp [c]
  cases c with
  | Level number => exact (either _ _ _).symm
  | Wave period width => exact either _ _ _

/-- A pin that a program drives, by the resistance behind it. When it is told to be high that lies between the pin and the
pin of its domain, and when it is told to be low between the pin and its part's return. -/
def driven (id pin domain back : Nat) (ohms : K) (high : Signal K Prim) : List (P K) :=
  [one id (across pin domain) (.responds high (fun _ => 0) (fun _ _ => 0) (fun _ r _ => r 0 / ohms)),
   one (id + 1) (across pin back)
     (.responds (.plus (.steady 1) (.times (.steady (-1)) high)) (fun _ => 0) (fun _ _ => 0) (fun _ r _ => r 0 / ohms))]

/-- **A driven pin is at its rail when high and at its return when low, less the drop behind it.** So while what it gives
is within `limit` it gives at least `gives_high` and at most `gives_low`, where the reader has checked that the drop at
the limit leaves that: the two conditions `rail` and `floor`. What it gives comes from its rail, and what it takes goes to
its return. -/
theorem driven_means {ohms limit gives_high gives_low : K} (h0 : 0 < ohms) (high : Signal K Prim) {n id pin domain back : Nat}
    (hp : pin < n) (hd : domain < n) (hb : back < n) (pd : pin ≠ domain) (pb : pin ≠ back) (db : domain ≠ back)
    {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (s : Holds n (driven id pin domain back ohms high ++ rest) o μ) :
    let given := Takes n rest o μ pin
    (high.now n μ o = 1 → μ.v pin - μ.v back = (μ.v domain - μ.v back) - ohms * given ∧
      Takes n rest o μ domain = -given ∧ Takes n rest o μ back = 0 ∧
      (gives_high + ohms * limit ≤ μ.v domain - μ.v back → given ≤ limit → gives_high ≤ μ.v pin - μ.v back)) ∧
    (high.now n μ o = 0 → μ.v pin - μ.v back = -(ohms * given) ∧
      Takes n rest o μ back = -given ∧ Takes n rest o μ domain = 0 ∧
      (ohms * limit ≤ gives_low → -given ≤ limit → μ.v pin - μ.v back ≤ gives_low)) := by
  intro given
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by
    simp only [driven, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl <;> rfl) s
  have k := one_kept (kept _ List.mem_cons_self)
  have k2 := one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self))
  simp only [Shape.now, Signal.now, Law.scaled, Law.admits, all_one] at k k2
  rw [across_rate w hp hd] at k
  rw [across_rate w hp hb] at k2
  have a := bal pin hp
  have b := bal domain hd
  have c := bal back hb
  simp only [total, driven, one_push, across_row w] at a b c
  constructor
  · intro one
    rw [one] at k k2
    have z : μ.eff (id + 1) 0 = 0 := by grind
    have g : μ.eff id 0 = -given := by grind
    have drop : ohms * -given = μ.v pin - μ.v domain := by rw [← g, k]; grind
    have law : μ.v pin - μ.v back = (μ.v domain - μ.v back) - ohms * given := by grind
    refine ⟨law, by grind, by grind, fun rail within => ?_⟩
    have := mul_nonneg (show 0 ≤ ohms by grind) (show 0 ≤ limit - given by grind)
    grind
  · intro nought
    rw [nought] at k k2
    have z : μ.eff id 0 = 0 := by grind
    have g : μ.eff (id + 1) 0 = -given := by grind
    have drop : ohms * -given = μ.v pin - μ.v back := by rw [← g, k2]; grind
    refine ⟨by grind, by grind, by grind, fun floor within => ?_⟩
    have := mul_nonneg (show 0 ≤ ohms by grind) (show 0 ≤ limit + given by grind)
    grind

open Classical in
/-- **A driven pin brings no power in.** Both of its laws only resist, and neither has to do with the outside, so what it
gives its rail pays for. -/
theorem driven_sound {ohms : K} (h0 : 0 < ohms) (c : Channel K) (id pin domain back n : Nat) (μ : Moment K Prim) (o : Outside K) :
    ∀ p ∈ driven id pin domain back ohms c.high, (p.shape.now n μ o).Sound 1 ∧ (p.shape.now n μ o).Closed := by
  have resists : ∀ (by_ x : K), (by_ = 1 ∨ by_ = 0) → 0 ≤ (by_ * (x / ohms) - by_ * 0) * x := by
    intro by_ x one
    have q := over_nonneg (square_nonneg x) h0
    have : x / ohms * x = x * x / ohms := by grind
    rcases one with e | e <;> rw [e] <;> grind
  have says := channel_says c n μ o
  intro p m
  simp only [driven, List.mem_cons, List.not_mem_nil, or_false] at m
  rcases m with rfl | rfl <;>
    simp only [one, Shape.now, Signal.now, Law.scaled, Law.Sound, Law.Closed, sum_one, and_true] <;>
    refine ⟨fun x y => by grind, fun h r => resists _ _ ?_⟩
  · exact says
  · rcases says with e | e <;> rw [e] <;> grind

/-- A pin that reads: the volts from which it is high, those up to which it is low, the most that it leaks, and what it
carries. `splits` is the curve by which it tells high from low. -/
structure Reader (K : Type) where
  high : K
  low : K
  leak : K
  farads : K
  splits : K → K

/-- What is stated of the curve: one from `high` up, nought from `low` down. Between the two nothing is said of it. -/
def Reader.Splits (d : Reader K) : Prop := (∀ x, d.high ≤ x → d.splits x = 1) ∧ (∀ x, x ≤ d.low → d.splits x = 0)

/-- It leaks between its pin and its part's return, by as much as `asks` says and either way, and it carries a little. -/
noncomputable def Reader.parts (id pin back : Nat) (asks : Signal K Prim) (d : Reader K) : List (P K) :=
  [(Draw.mk (-d.leak) d.leak).part id pin back asks, one (id + 1) (across pin back) (.carries d.farads)]

/-- What it reads. -/
def Reader.reads (pin back : Nat) (d : Reader K) : Signal K Prim := .curve d.splits (.rate (across pin back))

/-- **A pin that reads is high from one voltage up and low from another down, counted from its part's return, and leaks no
more than is stated.** What goes into it is the leak, and what it carries times how fast its volts change. -/
theorem reader_means (d : Reader K) (splits : d.Splits) (leaks : 0 ≤ d.leak) (asks : Signal K Prim) {n id pin back : Nat}
    (hp : pin < n) (hb : back < n) (pb : pin ≠ back) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (s : Holds n (d.parts id pin back asks ++ rest) o μ) :
    (d.high ≤ μ.v pin - μ.v back → (d.reads pin back).now n μ o = 1) ∧
    (μ.v pin - μ.v back ≤ d.low → (d.reads pin back).now n μ o = 0) ∧
    ∃ leak, -d.leak ≤ leak ∧ leak ≤ d.leak ∧
      -Takes n rest o μ pin = leak + d.farads * (across pin back : M K).gain n μ.see μ.acc ∧
      Takes n rest o μ back = -Takes n rest o μ pin := by
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by
    simp only [Reader.parts, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl <;> rfl) s
  have k := one_kept (kept _ List.mem_cons_self)
  have k2 := one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self))
  simp only [gives1, Draw.now, Shape.now, Signal.now, Law.admits, all_one, flows_now] at k k2
  have a := bal pin hp
  have b := bal back hb
  simp only [total, Reader.parts, Draw.part, one_push, across_row w] at a b
  obtain ⟨x, y, _⟩ := heldBetween_within (show -d.leak ≤ d.leak by grind) (asks.now n μ o)
  simp only [Reader.reads, Signal.now, across_rate w hp hb]
  exact ⟨splits.1 _, splits.2 _, _, x, y, by grind, by grind⟩

/-- **There is such a curve exactly when a pin reads low below where it reads high.** One whose two numbers meet or cross
would have to read both at once, so the reader of the file refuses it. -/
theorem reader_exists (high low : K) : (∃ splits, (Reader.mk high low 0 0 splits).Splits) ↔ low < high := by
  constructor
  · rintro ⟨splits, up, down⟩
    apply Classical.byContradiction
    intro no
    have a := up high (by grind)
    have b := down high (by simp only at *; grind)
    have := OrderedRing.zero_lt_one (R := K)
    simp only at a b; grind
  · intro order
    exact ⟨fun x => open Classical in if high ≤ x then 1 else 0, fun x hx => by simp only at hx ⊢; simp only [hx, ite_true],
      fun x hx => by have : ¬ high ≤ x := by simp only at hx; grind
                     simp only [this, ite_false]⟩

/-- A value of a program: its least, its most, and how far it may go in a second. One without that may jump. -/
structure Value (K : Type) where
  least : K
  most : K
  perSecond : Option K

/-- What is wanted of it, held between its least and its most. -/
noncomputable def Value.wants (wanted : Signal K Prim) (v : Value K) : Signal K Prim :=
  .curve (heldBetween (some (v.least, v.most))) wanted

/-- Where a value stands. One that may jump is what is wanted. One that may not is a coordinate `x` that the model keeps. -/
noncomputable def Value.now (x : Nat) (wanted : Signal K Prim) (v : Value K) : Signal K Prim :=
  match v.perSecond with
  | none => v.wants wanted
  | some _ => .value (.prim (.own x))

/-- The coordinate resists by its own rate, so it changes at the rate that it is given: as fast as would bring it in one
`tick` to what is wanted, and no faster than it may. It is bounded by its least and its most. -/
noncomputable def Value.parts (id x : Nat) (tick : K) (wanted : Signal K Prim) (v : Value K) : List (P K) :=
  match v.perSecond with
  | none => []
  | some far =>
      [one id (.prim (.own x)) (oneShape (One.resists (fun r => r))),
       one (id + 1) (.prim (.own x)) (gives1 (.curve (clamp far)
         (.times (.steady (1 / tick)) (.plus (v.wants wanted) (.times (.steady (-1)) (.value (.prim (.own x)))))))),
       one (id + 2) (.prim (.own x)) (.bounds (some v.least) (some v.most))]

/-- **A value that may jump is what is wanted of it, held between its least and its most.** -/
theorem value_jumps (v : Value K) (order : v.least ≤ v.most) (jumps : v.perSecond = none) (x n : Nat) (wanted : Signal K Prim)
    (μ : Moment K Prim) (o : Outside K) :
    v.least ≤ (v.now x wanted).now n μ o ∧ (v.now x wanted).now n μ o ≤ v.most ∧
      (v.least ≤ wanted.now n μ o → wanted.now n μ o ≤ v.most → (v.now x wanted).now n μ o = wanted.now n μ o) := by
  simp only [Value.now, jumps, Value.wants, Signal.now]
  exact heldBetween_within order _

/-- **A value is between its least and its most and changes no faster than is stated, and one tick on at its rate it is
where the board has it.** The board goes toward what is wanted, no further than it may in a tick, and then holds the
number between its least and its most (`tick` of `core/link/src/table.rs`, here without its rounding to whole millionths).
-/
theorem value_means (v : Value K) (order : v.least ≤ v.most) {far tick : K} (paced : v.perSecond = some far) (hf : 0 ≤ far)
    (ht : 0 < tick) (wanted : Signal K Prim) {n id x : Nat} (hx : x < n) {rest : List (P K)} {o : Outside K}
    {μ : Moment K Prim} (w : Owns μ) (alone : Takes n rest o μ x = 0)
    (s : Holds n (v.parts id x tick wanted ++ rest) o μ) :
    let stands := (v.now x wanted).now n μ o
    v.least ≤ stands ∧ stands ≤ v.most ∧ -far ≤ μ.v x ∧ μ.v x ≤ far ∧
      stands + tick * μ.v x
        = heldBetween (some (v.least, v.most)) (stands + clamp (far * tick) (wanted.now n μ o - stands)) := by
  simp only [Value.parts, paced] at s
  simp only [Value.now, paced, Signal.now, Measure.val]
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by
    simp only [List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl | rfl <;> rfl) s
  have k := (oneShape_admits _ _ _ _ _ _ _ _).1 (one_kept (kept _ List.mem_cons_self))
  have k2 := one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self))
  have k3 := one_kept (kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self)))
  simp only [One.resists] at k
  simp only [gives1, Value.wants, Shape.now, Signal.now, Law.admits, all_one] at k2 k3
  rw [own_rate w hx] at k k3
  simp only [Measure.val] at k2 k3
  have b := bal x hx
  simp only [total, one_push, Measure.row, w x x, ite_true] at b
  generalize (μ.see (.own x)).val = q at *
  generalize wanted.now n μ o = u at *
  obtain ⟨lo, hi, below, above, work, _⟩ := k3
  have lo := lo _ rfl
  have hi := hi _ rfl
  obtain ⟨h1, h2, _⟩ := heldBetween_within order u
  have inv : 0 ≤ 1 / tick := over_nonneg (by have := OrderedRing.zero_lt_one (R := K); grind) ht
  have rate : μ.v x = clamp far (1 / tick * (heldBetween (some (v.least, v.most)) u - q)) - μ.eff (id + 2) 0 := by
    rw [show heldBetween (some (v.least, v.most)) u - q = heldBetween (some (v.least, v.most)) u + -1 * q by grind]; grind
  have grows := fun {a b : K} (h : a ≤ b) => clamp_grows hf h
  have zero : clamp far (0 : K) = 0 := by unfold clamp; split <;> (try split) <;> grind
  -- The bound bears nothing: at an end the rate that is given points away from it.
  have idle : μ.eff (id + 2) 0 = 0 := by
    apply Classical.byContradiction
    intro no
    have still : μ.v x = 0 := cancel_right (x := μ.v x) (r := μ.eff (id + 2) 0) (by grind) no
    rw [still] at rate
    by_cases top : q = v.most
    · have := mul_nonneg inv (show 0 ≤ q - heldBetween (some (v.least, v.most)) u by grind)
      have g := grows (show 1 / tick * (heldBetween (some (v.least, v.most)) u - q) ≤ 0 by grind)
      by_cases bottom : q = v.least
      · have : heldBetween (some (v.least, v.most)) u - q = 0 := by grind
        rw [this, show 1 / tick * (0 : K) = 0 by grind] at rate
        grind
      · have := above (fun y hy => by cases hy; grind)
        grind
    · have neg := below (fun y hy => by cases hy; grind)
      by_cases bottom : q = v.least
      · have := mul_nonneg inv (show 0 ≤ heldBetween (some (v.least, v.most)) u - q by grind)
        have g := grows (show 0 ≤ 1 / tick * (heldBetween (some (v.least, v.most)) u - q) by grind)
        grind
      · have := above (fun y hy => by cases hy; grind)
        grind
  rw [idle] at rate
  have within := clamp_within hf (1 / tick * (heldBetween (some (v.least, v.most)) u - q))
  have whole : ∀ d : K, tick * clamp far (1 / tick * d) = clamp (far * tick) d := by
    intro d
    have e : d = tick * (1 / tick * d) := by grind
    generalize 1 / tick * d = y at e ⊢
    subst e
    have a := scale_lt (x := y) (y := -far) ht
    have b := scale_lt (x := far) (y := y) ht
    unfold clamp
    by_cases c : y < -far
    · have : tick * y < -(far * tick) := by grind
      simp only [c, this, ite_true]; grind
    · have c' : ¬ tick * y < -(far * tick) := by grind
      by_cases d : far < y
      · have : far * tick < tick * y := by grind
        simp only [c, c', d, this, ite_true, ite_false]; grind
      · have : ¬ far * tick < tick * y := by grind
        simp only [c, c', d, this, ite_false]
  refine ⟨lo.1, hi.1, by grind, by grind, ?_⟩
  have step : tick * μ.v x = clamp (far * tick) (heldBetween (some (v.least, v.most)) u - q) := by rw [← whole, rate]; grind
  rw [step]
  have ft := mul_nonneg hf (show 0 ≤ tick by grind)
  generalize far * tick = f at ft ⊢
  have l := lo.1
  have h := hi.1
  simp only [heldBetween, clamp]
  clear rate step whole within grows zero k k2 b s kept bal
  grind

/-! ## A servo -/

/-- A servo as its sheet has it. `pulse` are the widths of its two ends and `angle` where it stands at each, `period` the
least and the most time between two pulses that it follows. `torque` is what it gives at rest, `speed` how fast it turns
with nothing on it, `idle` and `stall` the amperes that it takes with nothing to do and at a standstill, and `least` the
volts that it needs. `stiffness` and `damping` are those of the drive on its joint. -/
structure Servo (K : Type) where
  pulse : K × K
  period : K × K
  angle : K × K
  torque : K
  speed : K
  idle : K
  stall : K
  least : K
  stiffness : K
  damping : K

/-- Where a width sends it. -/
noncomputable def Servo.aim (s : Servo K) (width : K) : K :=
  s.angle.1 + (heldBetween (some s.pulse) width - s.pulse.1) / (s.pulse.2 - s.pulse.1) * (s.angle.2 - s.angle.1)

/-- Whether there is a wave that it follows. A pin that is low or high all the time sends none. -/
def Servo.Hears (s : Servo K) (period width : K) : Prop :=
  s.period.1 ≤ period ∧ period ≤ s.period.2 ∧ 0 < width ∧ width < period

/-- The period and the width of what a channel sends. A level is no wave. -/
def Channel.period : Channel K → K
  | .Level _ => 0
  | .Wave period _ => period
def Channel.width : Channel K → Signal K Prim
  | .Level _ => .steady 0
  | .Wave _ width => width

open Classical in
/-- One while it hears a wave and nought otherwise. -/
noncomputable def Servo.heard (s : Servo K) (c : Channel K) : Signal K Prim :=
  .curve (fun width => if s.Hears c.period width then 1 else 0) c.width

/-- What the drive in it asks for at the width `w`: a drive on the joint with a target, and `most` as its greatest torque. -/
noncomputable def Servo.drive (s : Servo K) (most w : K) : Drive K :=
  { stiffness := s.stiffness, damping := s.damping, target := s.aim w, speed := 0, most := some most, yields := none }

/-- The amperes that go with a torque at the horn, beyond its idle current: in step with it, up to those of the greatest
torque of its drive. -/
noncomputable def Servo.step (s : Servo K) (most torque : K) : K := (s.stall - s.idle) / s.torque * size (clamp most torque)

/-- A servo on the measure `m` of its joint, between the points `supply` and `back`. `most` is the greatest torque that
its supply lets its drive give, `torque` at the most.

Its drive is one effort from outside, because its target follows a signal and what it gives comes from its supply. Beside
it stands a law that resists, which takes away the whole torque at the greatest speed. Its supply gives it the current
that goes with what the two together push with at the horn. -/
noncomputable def Servo.parts (id : Nat) (m : M K) (supply back : Nat) (c : Channel K) (most : K) (s : Servo K) : List (P K) :=
  [one id m (gives1 (.times (s.heard c) (.curve (clamp most)
     (.plus (.times (.steady s.stiffness) (.plus (.curve s.aim c.width) (.times (.steady (-1)) (.value m))))
       (.times (.steady s.damping) (.times (.steady (-1)) (.rate m))))))),
   one (id + 1) m (oneShape (One.resists (fun r => s.torque / s.speed * r))),
   one (id + 2) (across supply back) (gives1 (.times (.steady (-1)) (.plus (.steady s.idle)
     (.times (s.heard c) (.curve (s.step most) (.plus (.effort id 0) (.effort (id + 1) 0)))))))]

/-- What the reader holds of a servo's numbers. The last is the check that ELC-I16 asks for. -/
structure Servo.Fair (s : Servo K) : Prop where
  torque : 0 < s.torque
  speed : 0 < s.speed
  idle : 0 ≤ s.idle
  stall : s.idle ≤ s.stall
  least : 0 ≤ s.least
  pays : s.torque * s.speed ≤ s.stall * s.least

/-- The torque that reaches the horn. -/
def horn (id : Nat) (μ : Moment K Prim) : K := -(μ.eff id 0 + μ.eff (id + 1) 0)

/-- **A width between the two ends sends a servo as far between its two angles,** and any other width to the nearer end. -/
theorem servo_aims (s : Servo K) (order : s.pulse.1 < s.pulse.2) (share : K) (h0 : 0 ≤ share) (h1 : share ≤ 1) :
    s.aim (s.pulse.1 + share * (s.pulse.2 - s.pulse.1)) = s.angle.1 + share * (s.angle.2 - s.angle.1) ∧
    (∀ w, w ≤ s.pulse.1 → s.aim w = s.angle.1) ∧ (∀ w, s.pulse.2 ≤ w → s.aim w = s.angle.2) := by
  have wide : 0 < s.pulse.2 - s.pulse.1 := by grind
  have a := mul_nonneg h0 (show 0 ≤ s.pulse.2 - s.pulse.1 by grind)
  have b := mul_nonneg (show 0 ≤ 1 - share by grind) (show 0 ≤ s.pulse.2 - s.pulse.1 by grind)
  obtain ⟨pulse, _, angle, _⟩ := s
  obtain ⟨lo, hi⟩ := pulse
  simp only at *
  refine ⟨?_, fun w hw => ?_, fun w hw => ?_⟩
  · have := (heldBetween_within (show lo ≤ hi by grind) (lo + share * (hi - lo))).2.2 (by grind) (by grind)
    simp only [Servo.aim, this]
    grind
  · have : heldBetween (some (lo, hi)) w = lo := by simp only [heldBetween]; split <;> (try split) <;> grind
    simp only [Servo.aim, this]; grind
  · have : heldBetween (some (lo, hi)) w = hi := by simp only [heldBetween]; split <;> (try split) <;> grind
    simp only [Servo.aim, this]; grind

/-- What the three parts of a servo say, one by one. -/
theorem servo_parts_say (s : Servo K) (c : Channel K) (most : K) {n id supply back : Nat} {m : M K} {o : Outside K}
    {μ : Moment K Prim} (kept : ∀ p ∈ s.parts id m supply back c most, (p.now n μ o).Kept n μ) :
    let heard := (s.heard c).now n μ o
    let pull := (s.drive most (c.width.now n μ o)).force (m.val μ.see) (m.rate n μ.see μ.v)
    (heard = 1 ∨ heard = 0) ∧ horn id μ = heard * pull - s.torque / s.speed * m.rate n μ.see μ.v ∧
      μ.eff (id + 2) 0 = s.idle + heard * s.step most (-horn id μ) := by
  intro heard pull
  have k := one_kept (kept _ List.mem_cons_self)
  have k2 := (oneShape_admits _ _ _ _ _ _ _ _).1 (one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self)))
  have k3 := one_kept (kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self)))
  simp only [gives1, Shape.now, Law.admits, all_one] at k k3
  simp only [Signal.now] at k k3
  simp only [One.resists] at k2
  have which : heard = 1 ∨ heard = 0 := by
    simp only [heard, Servo.heard, Signal.now]; split <;> simp
  have same : pull = clamp most (s.stiffness * (s.aim (c.width.now n μ o) + -1 * m.val μ.see)
      + s.damping * (-1 * m.rate n μ.see μ.v)) := by
    simp only [pull, Drive.force, Servo.drive, heldIn]; congr 1; grind
  refine ⟨which, ?_, ?_⟩
  · unfold horn; rw [k, k2, same]; grind
  · rw [k3, show -horn id μ = μ.eff id 0 + μ.eff (id + 1) 0 by unfold horn; grind]; grind

/-- **The pull in a servo is that of a drive whose target is where the wave sends it.** Whatever efforts the parts of such
a drive answer with at the same place and speed, they add up to what the servo's first part pushes with. So a solver that
has a form for a drive may be given that. Without a wave it does not pull. -/
theorem servo_is_a_drive (s : Servo K) (c : Channel K) {most : K} (hm : 0 ≤ most) {n id supply back : Nat} {m : M K}
    {o : Outside K} {μ : Moment K Prim} (kept : ∀ p ∈ s.parts id m supply back c most, (p.now n μ o).Kept n μ) :
    let d := s.drive most (c.width.now n μ o)
    (s.Hears c.period (c.width.now n μ o) → ∀ ν : Moment K Prim, ν.see = μ.see → ν.v = μ.v →
      (∀ p ∈ d.acts id m, (p.shape.now n ν o).admits 1 (fun _ => m.val ν.see) (fun _ => m.rate n ν.see ν.v)
        (fun _ => m.gain n ν.see ν.acc) (ν.eff p.id)) →
      μ.eff id 0 = total (d.acts id m) (fun p => ν.eff p.id 0)) ∧
    (¬ s.Hears c.period (c.width.now n μ o) → μ.eff id 0 = 0) := by
  intro d
  have k := one_kept (kept _ List.mem_cons_self)
  simp only [gives1, Shape.now, Law.admits, all_one] at k
  simp only [Signal.now] at k
  constructor
  · intro hears ν see v ok
    rw [drive_means d id n m ν o (fun x hx => by cases hx; exact hm) ok, k, see, v]
    simp only [Servo.heard, Signal.now, hears, ite_true, d, Drive.force, Servo.drive, heldIn]
    rw [show s.stiffness * (s.aim (c.width.now n μ o) - m.val μ.see) + s.damping * (0 - m.rate n μ.see μ.v)
      = s.stiffness * (s.aim (c.width.now n μ o) + -1 * m.val μ.see) + s.damping * (-1 * m.rate n μ.see μ.v) by grind]
    grind
  · intro silent
    rw [k]; simp only [Servo.heard, Signal.now, silent, ite_false]; grind

/-- **The torque at the horn falls in a straight line from the greatest at rest to nothing at the greatest speed.** Either
way round the horn never gets more than the line, `most - torque * rate / speed`, and it is on the line while the drive
pulls with all that it may. So at the greatest speed and beyond, a servo does no work on what it turns, and with the whole
of its torque and the rate at that speed the horn gets exactly nothing. -/
theorem servo_line (s : Servo K) (fair : s.Fair) (c : Channel K) {most : K} (h0 : 0 ≤ most) (h1 : most ≤ s.torque)
    {n id supply back : Nat} {m : M K} {o : Outside K} {μ : Moment K Prim}
    (kept : ∀ p ∈ s.parts id m supply back c most, (p.now n μ o).Kept n μ) :
    let rate := m.rate n μ.see μ.v;
    -most ≤ horn id μ + s.torque * rate / s.speed ∧ horn id μ + s.torque * rate / s.speed ≤ most ∧
      (-μ.eff id 0 = most → horn id μ = most - s.torque * rate / s.speed) ∧
      (-μ.eff id 0 = s.torque → rate = s.speed → horn id μ = 0) ∧
      (s.speed ≤ size rate → horn id μ * rate ≤ 0) := by
  intro rate
  obtain ⟨which, says, _⟩ := servo_parts_say s c most kept
  have k2 := (oneShape_admits _ _ _ _ _ _ _ _).1 (one_kept (kept _ (List.mem_cons_of_mem _ List.mem_cons_self)))
  simp only [One.resists] at k2
  have within := clamp_within h0 (s.stiffness * (s.aim (c.width.now n μ o) - m.val μ.see)
      + s.damping * (0 - m.rate n μ.see μ.v))
  simp only [Drive.force, Servo.drive, heldIn] at says
  change horn id μ = _ * clamp most _ - s.torque / s.speed * rate at says
  change μ.eff (id + 1) 0 = s.torque / s.speed * rate at k2
  generalize clamp most (s.stiffness * (s.aim (c.width.now n μ o) - m.val μ.see) + s.damping * (0 - m.rate n μ.see μ.v)) = pull
    at says within
  have speed := fair.speed
  have pulls : ∃ d, -most ≤ d ∧ d ≤ most ∧ horn id μ = d - s.torque / s.speed * rate := by
    rcases which with e | e <;> rw [e] at says
    · exact ⟨pull, within.1, within.2, by grind⟩
    · exact ⟨0, by grind, h0, by grind⟩
  obtain ⟨d, lo, hi, e⟩ := pulls
  have line : s.torque * rate / s.speed = s.torque / s.speed * rate := by grind
  rw [line]
  have def' : horn id μ = -μ.eff id 0 - μ.eff (id + 1) 0 := by unfold horn; grind
  refine ⟨by grind, by grind, fun full => by grind, fun full top => ?_, fun fast => ?_⟩
  · have : s.torque / s.speed * s.speed = s.torque := by grind
    grind
  · have q := over_nonneg (show 0 ≤ s.torque by have := fair.torque; grind) speed
    have top : s.torque / s.speed * s.speed = s.torque := by grind
    generalize s.torque / s.speed = slope at *
    rw [e]
    unfold size at fast
    split at fast
    · have a := mul_nonneg q (show 0 ≤ rate - s.speed by grind)
      have := mul_nonneg (show 0 ≤ slope * rate - d by grind) (show 0 ≤ rate by grind)
      grind
    · have a := mul_nonneg q (show 0 ≤ -rate - s.speed by grind)
      have := mul_nonneg (show 0 ≤ d - slope * rate by grind) (show 0 ≤ -rate by grind)
      grind

theorem size_within {most x : K} (a : -most ≤ x) (b : x ≤ most) : size x ≤ most := by unfold size; split <;> grind

/-- **A servo never takes less than its idle current nor more than its stall current.** What it takes never passes what
goes with the greatest torque of its drive. While it does work, or stands still, its current is its idle current and what
is in step with the torque at the horn: at rest and at its whole torque that is the stall current. -/
theorem servo_takes (s : Servo K) (fair : s.Fair) (c : Channel K) {most : K} (h0 : 0 ≤ most) (h1 : most ≤ s.torque)
    {n id supply back : Nat} {m : M K} {o : Outside K} {μ : Moment K Prim}
    (kept : ∀ p ∈ s.parts id m supply back c most, (p.now n μ o).Kept n μ) :
    s.idle ≤ μ.eff (id + 2) 0 ∧ μ.eff (id + 2) 0 ≤ s.stall ∧
      μ.eff (id + 2) 0 ≤ s.idle + (s.stall - s.idle) * most / s.torque ∧
      (s.Hears c.period (c.width.now n μ o) → 0 ≤ horn id μ * m.rate n μ.see μ.v →
        μ.eff (id + 2) 0 = s.idle + (s.stall - s.idle) * size (horn id μ) / s.torque ∧ size (horn id μ) ≤ most) := by
  obtain ⟨which, says, takes⟩ := servo_parts_say s c most kept
  have line := servo_line s fair c h0 h1 kept
  obtain ⟨lineLow, lineHigh, _⟩ := line
  have q := over_nonneg (show 0 ≤ s.stall - s.idle by have := fair.stall; grind) fair.torque
  have q' := over_nonneg (show 0 ≤ s.torque by have := fair.torque; grind) fair.speed
  have t := fair.torque
  have bound := clamp_within h0 (-horn id μ)
  have big := size_within bound.1 bound.2
  have pos := size_nonneg (clamp most (-horn id μ))
  have whole : (s.stall - s.idle) / s.torque * s.torque = s.stall - s.idle := by grind
  have shape : ∀ x : K, (s.stall - s.idle) * x / s.torque = (s.stall - s.idle) / s.torque * x := fun x => by grind
  unfold Servo.step at takes
  rw [shape, shape]
  rw [show s.torque * m.rate n μ.see μ.v / s.speed = s.torque / s.speed * m.rate n μ.see μ.v by grind] at lineLow lineHigh
  generalize (s.stall - s.idle) / s.torque = ratio at *
  have a := mul_nonneg q pos
  have b := mul_nonneg q (show 0 ≤ most - size (clamp most (-horn id μ)) by grind)
  have d := mul_nonneg q (show 0 ≤ s.torque - most by grind)
  have e := mul_nonneg q h0
  refine ⟨?_, ?_, ?_, fun hears works => ?_⟩
  · rcases which with x | x <;> rw [x] at takes <;> grind
  · rcases which with x | x <;> rw [x] at takes <;> grind
  · rcases which with x | x <;> rw [x] at takes <;> grind
  · have one : (s.heard c).now n μ o = 1 := by simp only [Servo.heard, Signal.now, hears, ite_true]
    rw [one] at takes
    generalize m.rate n μ.see μ.v = r at *
    generalize horn id μ = T at *
    generalize s.torque / s.speed = slope at *
    have inside : -most ≤ T ∧ T ≤ most := by
      by_cases z : r = 0
      · rw [z] at lineLow lineHigh; grind
      · by_cases up : 0 ≤ r
        · have := mul_nonneg q' up
          have : 0 ≤ T := by
            apply Classical.byContradiction; intro no
            have := OrderedRing.mul_pos (show (0 : K) < -T by grind) (show (0 : K) < r by grind); grind
          grind
        · have := mul_nonneg q' (show 0 ≤ -r by grind)
          have : T ≤ 0 := by
            apply Classical.byContradiction; intro no
            have := OrderedRing.mul_pos (show (0 : K) < T by grind) (show (0 : K) < -r by grind); grind
          grind
    have same : clamp most (-T) = -T := by
      have x : ¬ -T < -most := by grind
      have y : ¬ most < -T := by grind
      simp only [clamp, x, y, ite_false]
    have even : size (-T) = size T := by unfold size; split <;> split <;> grind
    rw [same, even] at takes
    exact ⟨by grind, size_within inside.1 inside.2⟩

/-- **A servo never gives more work at the horn than it takes from its supply** (ELC-I16). It needs the reader's check,
that the stall current at the least volts is at least the whole torque at the greatest speed, and volts across it that are
not below the least that it needs. Where the volts are lower, that its drive may not pull at all is enough. -/
theorem servo_pays (s : Servo K) (fair : s.Fair) (c : Channel K) {most : K} (h0 : 0 ≤ most) (h1 : most ≤ s.torque)
    {n id supply back : Nat} {m : M K} {o : Outside K} {μ : Moment K Prim}
    (kept : ∀ p ∈ s.parts id m supply back c most, (p.now n μ o).Kept n μ)
    (volts : s.least ≤ (across supply back : M K).rate n μ.see μ.v ∨
      (most = 0 ∧ 0 ≤ (across supply back : M K).rate n μ.see μ.v)) :
    horn id μ * m.rate n μ.see μ.v ≤ (across supply back : M K).rate n μ.see μ.v * μ.eff (id + 2) 0 := by
  obtain ⟨low, _, _, inStep⟩ := servo_takes s fair c h0 h1 kept
  obtain ⟨lineLow, lineHigh, _⟩ := servo_line s fair c h0 h1 kept
  obtain ⟨which, says, _⟩ := servo_parts_say s c most kept
  obtain ⟨t, sp, i0, i1, l0, pays⟩ := fair
  have u0 : 0 ≤ (across supply back : M K).rate n μ.see μ.v := by rcases volts with v | v <;> grind
  generalize (across supply back : M K).rate n μ.see μ.v = u at *
  have paid := mul_nonneg u0 (show 0 ≤ μ.eff (id + 2) 0 by grind)
  by_cases works : 0 < horn id μ * m.rate n μ.see μ.v
  · have drag : 0 ≤ s.torque / s.speed * (m.rate n μ.see μ.v * m.rate n μ.see μ.v) :=
      mul_nonneg (over_nonneg (by grind) sp) (square_nonneg _)
    have hears : s.Hears c.period (c.width.now n μ o) := by
      apply Classical.byContradiction
      intro silent
      have nought : (s.heard c).now n μ o = 0 := by simp only [Servo.heard, Signal.now, silent, ite_false]
      rw [nought] at says
      rw [says] at works; grind
    obtain ⟨takes, small⟩ := inStep hears (by grind)
    rcases volts with v | ⟨z, _⟩
    · rw [takes]
      rw [show s.torque * m.rate n μ.see μ.v / s.speed = s.torque / s.speed * m.rate n μ.see μ.v by grind] at lineLow lineHigh
      generalize m.rate n μ.see μ.v = r at *
      generalize horn id μ = T at *
      have slope : s.torque / s.speed * s.speed = s.torque := by grind
      have slope0 := over_nonneg (show 0 ≤ s.torque by grind) sp
      have slopePos : 0 < s.torque / s.speed := by
        apply Classical.byContradiction; intro no
        have : s.torque / s.speed = 0 := by grind
        rw [this] at slope; grind
      -- Seen the way the horn turns, `T` and `r` are both above nought, the speed is below the greatest, and the current pays.
      have key : ∀ x y : K, 0 < x → 0 < y → x + s.torque / s.speed * y ≤ most →
          x * y ≤ u * (s.idle + (s.stall - s.idle) * x / s.torque) := by
        intro x y hx hy line
        have slow : y ≤ s.speed := by
          apply Classical.byContradiction; intro no
          have := OrderedRing.mul_pos slopePos (show (0 : K) < y - s.speed by grind); grind
        have share : 0 ≤ x / s.torque := over_nonneg (by grind) t
        have x' : x = s.torque * (x / s.torque) := by grind
        have most1 : x / s.torque ≤ 1 := by
          have := mul_nonneg slope0 (show 0 ≤ y by grind)
          apply Classical.byContradiction; intro no
          have := OrderedRing.mul_pos t (show (0 : K) < x / s.torque - 1 by grind); grind
        rw [show (s.stall - s.idle) * x / s.torque = (s.stall - s.idle) * (x / s.torque) by grind]
        generalize x / s.torque = f at *
        have a := mul_nonneg (show 0 ≤ x by grind) (show 0 ≤ s.speed - y by grind)
        have b := mul_nonneg share (show 0 ≤ s.stall * s.least - s.torque * s.speed by grind)
        have fc := mul_nonneg share (show 0 ≤ s.stall by grind)
        have d := mul_nonneg fc (show 0 ≤ u - s.least by grind)
        have e := mul_nonneg (mul_nonneg u0 i0) (show 0 ≤ 1 - f by grind)
        rw [x'] at a ⊢
        clear lineLow lineHigh drag says works takes paid inStep
        grind
      by_cases up : 0 < r
      · have pos : 0 < T := by
          apply Classical.byContradiction; intro no
          have := mul_nonneg (show 0 ≤ -T by grind) (show 0 ≤ r by grind); grind
        have : size T = T := by unfold size; split <;> grind
        rw [this]
        exact key T r pos up lineHigh
      · have neg : r < 0 := by
          apply Classical.byContradiction; intro no
          have : r = 0 := by grind
          rw [this] at works; grind
        have pos : 0 < -T := by
          apply Classical.byContradiction; intro no
          have := mul_nonneg (show 0 ≤ T by grind) (show 0 ≤ -r by grind); grind
        have : size T = -T := by unfold size; split <;> grind
        rw [this]
        have := key (-T) (-r) pos (by grind) (by grind)
        grind
    · have : size (horn id μ) = 0 := by have := size_nonneg (horn id μ); grind
      have : horn id μ = 0 := by unfold size at this; split at this <;> grind
      rw [this] at works; grind
  · grind

/-- **A servo in a circuit, seen from outside** (ELC-I16). `joint` is the coordinate of its shaft. What the rest takes
there is the torque at the horn, and what the rest gives at its supply, and gets back at its return, is its current. That
is never below its idle current nor above its stall current. While the volts across it are not below its least, the work
at the horn is never more than what it takes from its supply. And at its greatest speed or beyond, whatever it is told, it
does no work at all. -/
theorem servo_means (s : Servo K) (fair : s.Fair) (c : Channel K) {most : K} (h0 : 0 ≤ most) (h1 : most ≤ s.torque)
    {n id joint supply back : Nat} (hj : joint < n) (hs : supply < n) (hb : back < n) (js : joint ≠ supply) (jb : joint ≠ back)
    (sb : supply ≠ back) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (holds : Holds n (s.parts id (.prim (.own joint)) supply back c most ++ rest) o μ) :
    let torque := Takes n rest o μ joint
    let current := -Takes n rest o μ supply
    let volts := μ.v supply - μ.v back
    Takes n rest o μ back = current ∧ s.idle ≤ current ∧ current ≤ s.stall ∧
      (s.least ≤ volts ∨ (most = 0 ∧ 0 ≤ volts) → torque * μ.v joint ≤ volts * current) ∧
      (s.speed ≤ size (μ.v joint) → torque * μ.v joint ≤ 0) := by
  intro torque current volts
  obtain ⟨kept, bal⟩ := seen_from (fun p m => by
    simp only [Servo.parts, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl | rfl <;> rfl) holds
  have pj := bal joint hj
  have ps := bal supply hs
  have pb := bal back hb
  simp only [total, Servo.parts, one_push, across_row w, Measure.row, w joint] at pj ps pb
  have t : torque = horn id μ := by unfold horn; grind
  have i : current = μ.eff (id + 2) 0 := by grind
  have takes := servo_takes s fair c h0 h1 kept
  have line := servo_line s fair c h0 h1 kept
  have pays := servo_pays s fair c h0 h1 kept
  rw [across_rate w hs hb, own_rate w hj] at pays
  rw [t, i]
  refine ⟨by grind, takes.1, takes.2.1, pays, fun fast => ?_⟩
  have := line.2.2.2.2
  simp only [own_rate w hj] at this
  exact this fast

/-- **So a servo does not speed up what it turns beyond its greatest speed.** Where the rest only carries, with the
inertia `j`, the shaft at that speed or beyond is slowing down or keeps its speed. Something else can turn it faster. -/
theorem servo_alone_slows (s : Servo K) (fair : s.Fair) (c : Channel K) {most j : K} (h0 : 0 ≤ most) (h1 : most ≤ s.torque)
    (inertia : 0 < j) {n id joint supply back : Nat} (hj : joint < n) (hs : supply < n) (hb : back < n) (js : joint ≠ supply)
    (jb : joint ≠ back) (sb : supply ≠ back) {rest : List (P K)} {o : Outside K} {μ : Moment K Prim} (w : Owns μ)
    (holds : Holds n (s.parts id (.prim (.own joint)) supply back c most ++ rest) o μ)
    (carries : Takes n rest o μ joint = j * μ.acc joint) (fast : s.speed ≤ size (μ.v joint)) : μ.acc joint * μ.v joint ≤ 0 := by
  have no := (servo_means s fair c h0 h1 hj hs hb js jb sb w holds).2.2.2.2 fast
  rw [carries] at no
  apply Classical.byContradiction
  intro up
  have := OrderedRing.mul_pos inertia (show (0 : K) < μ.acc joint * μ.v joint by grind)
  grind

/-- **The greatest torque that a supply can carry keeps the servo its least volts.** Seen from the servo its supply is
`open_` volts behind `ohms`. If it leaves the least volts at the current that goes with `most`, it leaves them in every
motion, also when a load turns the horn back. -/
theorem servo_keeps_its_volts (s : Servo K) (fair : s.Fair) (c : Channel K) {most open_ ohms : K} (h0 : 0 ≤ most) (h1 : most ≤ s.torque)
    (ho : 0 ≤ ohms) {n id supply back : Nat} {m : M K} {o : Outside K} {μ : Moment K Prim}
    (kept : ∀ p ∈ s.parts id m supply back c most, (p.now n μ o).Kept n μ)
    (carries : s.least ≤ open_ - ohms * (s.idle + (s.stall - s.idle) * most / s.torque))
    (supplied : (across supply back : M K).rate n μ.see μ.v = open_ - ohms * μ.eff (id + 2) 0) :
    s.least ≤ (across supply back : M K).rate n μ.see μ.v := by
  have takes := (servo_takes s fair c h0 h1 kept).2.2.1
  rw [supplied]
  have := mul_nonneg ho (show 0 ≤ s.idle + (s.stall - s.idle) * most / s.torque - μ.eff (id + 2) 0 by grind)
  grind

/-- **Why the current stops at that of the drive's greatest torque.** A horn that a load turns back at the greatest speed,
against the whole pull, gets twice the stall torque. A current in step with that would be above the stall current. -/
theorem servo_turned_back (s : Servo K) (fair : s.Fair) (some_ : s.idle < s.stall) (c : Channel K) {n id supply back : Nat} {m : M K}
    {o : Outside K} {μ : Moment K Prim} (kept : ∀ p ∈ s.parts id m supply back c s.torque, (p.now n μ o).Kept n μ)
    (full : -μ.eff id 0 = s.torque) (turned : m.rate n μ.see μ.v = -s.speed) :
    horn id μ = 2 * s.torque ∧ s.stall < s.idle + (s.stall - s.idle) * size (horn id μ) / s.torque := by
  have t := fair.torque
  have v := fair.speed
  have line := (servo_line s fair c (most := s.torque) (by grind) (by grind) kept).2.2.1 full
  rw [turned] at line
  have e : horn id μ = 2 * s.torque := by grind
  have : size (2 * s.torque) = 2 * s.torque := by unfold size; split <;> grind
  have twice : (s.stall - s.idle) * (2 * s.torque) / s.torque = 2 * (s.stall - s.idle) := by grind
  exact ⟨e, by rw [e, this, twice]; grind⟩

/-! ## A bench, solved -/

/-- A servo with round numbers. -/
def benchServo : Servo Rat :=
  { pulse := (1 / 2000, 5 / 2000), period := (1 / 100, 3 / 100), angle := (0, 2), torque := 1, speed := 1, idle := 0, stall := 1,
    least := 4, stiffness := 2, damping := 0 }

/-- The points are the ground 0, the plus of the source 1, the point inside it 2 and the red pin 3. The shaft is 4. A
source of 5 V behind a quarter of an ohm feeds the servo by a wire of another quarter, a wave of 1.5 ms sends it to the
middle, and a load holds its horn at nought against its whole torque. -/
noncomputable def bench : List (P Rat) :=
  [ground 100] ++ (Source.mk (Course.mk (fun t => 5 * t) (fun _ => 5) (fun _ => 0)) (1 / 4)).parts 10 1 0 2 ++
    [(Wire.mk 1 1 4).part 20 1 3] ++ benchServo.parts 30 (.prim (.own 4)) 3 0 (.Wave (1 / 50) (.steady (3 / 2000))) 1 ++
    [one 40 (.prim (.own 4)) (gives1 (.steady (-1)))]

def benchNow : Moment Rat Prim :=
  at_ (fun _ => 0) (fun i => if i = 1 then 19 / 4 else if i = 2 then 5 else if i = 3 then 9 / 2 else 0) (fun _ => 0)
    (fun id j => if j = 0 then
      (if id = 10 then -1 else if id = 11 then -1 else if id = 20 then 1 else if id = 30 then -1 else if id = 32 then 1
        else if id = 40 then 1 else 0) else 0)

theorem bench_servo_is_fair : benchServo.Fair := by constructor <;> simp only [benchServo] <;> grind

theorem quarter_is : ¬ (1 / 4 : Rat) = 0 := by grind

/-- What is so of each of its eight parts is so of all of the bench. -/
theorem bench_each {q : P Rat → Prop} (h : ∀ p ∈ ([
    lock 100 (.prim (.own 0)),
    one 10 (across 2 0) (sets1 (.clock (fun t => 5 * t)) (.clock (fun _ => 5)) (.clock (fun _ => 0))),
    one 11 (across 1 2) (oneShape (One.resists (fun r => r / (1 / 4)))),
    (Wire.mk 1 1 4).part 20 1 3] ++ (benchServo.parts 30 (.prim (.own 4)) 3 0 (.Wave (1 / 50) (.steady (3 / 2000))) 1 ++
    [one 40 (.prim (.own 4)) (gives1 (.steady (-1)))]) : List (P Rat)), q p) : ∀ p ∈ bench, q p := by
  intro p m
  apply h
  simp only [bench, Source.parts, quarter_is, ite_false, ground] at m
  simpa using m

/-- **There is such a bench, and it holds:** a source, a wire and a servo at a standstill, which gives its whole torque
and takes its stall current of 1 A at the 4.5 V that the ohms on the way leave it. So nothing above is about an empty
class. -/
theorem bench_holds : Holds 5 bench ⟨0, fun _ => 0⟩ benchNow := by
  have quarter := quarter_is
  have there : ∀ p ∈ bench, p.here (0 : Rat) = true := by
    intro p m
    simp only [bench, Source.parts, quarter, ite_false, Servo.parts, List.mem_append, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with (((rfl | rfl | rfl) | rfl) | rfl | rfl | rfl) | rfl <;> rfl
  have all : present 5 bench ⟨0, fun _ => 0⟩ benchNow = bench.map (fun p => p.now 5 benchNow ⟨0, fun _ => 0⟩) := by
    unfold present; rw [List.filter_eq_self.2 there]
  have hears : benchServo.Hears (1 / 50) (3 / 2000) := by
    simp only [Servo.Hears, benchServo]; refine ⟨?_, ?_, ?_, ?_⟩ <;> grind
  have aims : benchServo.aim (3 / 2000) = 1 := by
    have a : ¬ (3 / 2000 : Rat) < 1 / 2000 := by grind
    have b : ¬ (5 / 2000 : Rat) < 3 / 2000 := by grind
    simp only [Servo.aim, benchServo, heldBetween, a, b, ite_false]; grind
  have pull : clamp 1 (2 : Rat) = 1 := by
    have a : ¬ (2 : Rat) < -1 := by grind
    have b : (1 : Rat) < 2 := by grind
    simp only [clamp, a, b, ite_false, ite_true]
  have stepped : benchServo.step 1 (-1) = 1 := by
    have a : ¬ (-1 : Rat) < -1 := by grind
    have b : ¬ (1 : Rat) < -1 := by grind
    have c : ¬ (0 : Rat) ≤ -1 := by grind
    simp only [Servo.step, benchServo, clamp, a, b, ite_false, size, c]; grind
  unfold Holds
  rw [all]
  refine ⟨⟨fun el m => ?_, fun i hi => ?_⟩, fun id j no => ?_⟩
  · obtain ⟨p, m, same⟩ := List.mem_map.1 m
    rw [← same]
    clear same
    revert p
    refine bench_each (fun p m => ?_)
    simp only [Servo.parts, List.mem_append, List.mem_cons, List.not_mem_nil, or_false] at m
    have w : Owns benchNow := at_owns _ _ _ _
    have admits : ∀ {id : Nat} {m : M Rat} {sh : Shape Rat Prim},
        (sh.now 5 benchNow ⟨0, fun _ => 0⟩).admits 1 (fun _ => m.val benchNow.see)
        (fun _ => m.rate 5 benchNow.see benchNow.v) (fun _ => m.gain 5 benchNow.see benchNow.acc) (benchNow.eff id) →
        ((one id m sh).now 5 benchNow ⟨0, fun _ => 0⟩).Kept 5 benchNow := fun ok => ⟨ok, True.intro⟩
    rcases m with (rfl | rfl | rfl | rfl) | (rfl | rfl | rfl) | rfl <;> refine admits ?_
    · simp only [Shape.now, Law.admits, all_one, own_rate w (show 0 < 5 by omega)]
      simp [Bounded, Measure.val, Measure.gain, Measure.row, Measure.drift, benchNow, at_, plain, sum]
      grind
    · simp only [sets1, Shape.now, Signal.now, Law.admits, all_one, across_rate w (show 2 < 5 by omega) (show 0 < 5 by omega)]
      simp [across, less, Measure.val, Measure.gain, Measure.row, Measure.drift, benchNow, at_, plain, sum]
      grind
    · rw [oneShape_admits, across_rate w (by omega) (by omega)]
      simp [One.resists, benchNow, at_]; grind
    · rw [oneShape_admits, across_rate w (by omega) (by omega)]
      simp [One.resists, Wire.ohms, benchNow, at_]; grind
    · simp only [gives1, Shape.now, Law.admits, all_one]
      simp only [Signal.now, Servo.heard, Channel.period, Channel.width, hears, aims, ite_true, own_rate w (show 4 < 5 by omega)]
      simp only [Measure.val, benchServo, benchNow, at_, plain]
      rw [show ∀ x : Rat, (2 : Rat) * (1 + -1 * 0) + 0 * x = 2 by intro x; grind, pull]
      simp <;> grind
    · rw [oneShape_admits, own_rate w (by omega)]
      simp [One.resists, benchNow, at_] <;> grind
    · simp only [gives1, Shape.now, Law.admits, all_one]
      simp only [Signal.now, Servo.heard, Channel.period, Channel.width, hears, ite_true]
      rw [show benchNow.eff 30 0 + benchNow.eff (30 + 1) 0 = -1 by simp [benchNow, at_] <;> grind, stepped]
      simp [benchNow, at_, benchServo] <;> grind
    · simp only [gives1, Shape.now, Signal.now, Law.admits, all_one]
      simp [benchNow, at_] <;> grind
  · have : i = 0 ∨ i = 1 ∨ i = 2 ∨ i = 3 ∨ i = 4 := by omega
    simp only [bench, Source.parts, quarter, ite_false, Servo.parts]
    rcases this with rfl | rfl | rfl | rfl | rfl <;>
      simp [push, total, Element.push, Part.now, one, ground, lock, lockAt, Wire.part, across, less,
        benchNow, at_, Element.e, Measure.row, plain, sum] <;> grind
  · by_cases z : j = 0
    · subst z
      have need : ∀ p ∈ bench, p.id ≠ id := by
        intro p m e
        have := no (p.now 5 benchNow ⟨0, fun _ => 0⟩) (List.mem_map.2 ⟨p, m, rfl⟩) e
        simp only [bench, Source.parts, quarter, ite_false, Servo.parts, List.mem_append, List.mem_cons, List.not_mem_nil, or_false] at m
        rcases m with (((rfl | rfl | rfl) | rfl) | rfl | rfl | rfl) | rfl <;> exact absurd this (by decide)
      simp only [bench, Source.parts, quarter, ite_false, Servo.parts, List.forall_mem_append, List.forall_mem_cons] at need
      simp only [one, Wire.part] at need
      simp only [benchNow, at_, ite_true]
      grind
    · simp only [benchNow, at_, z, ite_false]

#print axioms Phys.at_owns
#print axioms Phys.seen_from
#print axioms Phys.one_here
#print axioms Phys.one_kept
#print axioms Phys.one_push
#print axioms Phys.own_rate
#print axioms Phys.across_rate
#print axioms Phys.across_row
#print axioms Phys.heldBetween_within
#print axioms Phys.over_nonneg
#print axioms Phys.join_means
#print axioms Phys.join_takes_any
#print axioms Phys.strips_mean
#print axioms Phys.wire_means
#print axioms Phys.source_means
#print axioms Phys.flows_now
#print axioms Phys.draw_means
#print axioms Phys.regulator_means
#print axioms Phys.regulator_unfed
#print axioms Phys.diode_between
#print axioms Phys.stood_means
#print axioms Phys.num_grows
#print axioms Phys.sinceStart_is
#print axioms Phys.channel_means
#print axioms Phys.channel_says
#print axioms Phys.driven_means
#print axioms Phys.driven_sound
#print axioms Phys.reader_means
#print axioms Phys.reader_exists
#print axioms Phys.value_jumps
#print axioms Phys.value_means
#print axioms Phys.servo_aims
#print axioms Phys.servo_parts_say
#print axioms Phys.servo_is_a_drive
#print axioms Phys.servo_line
#print axioms Phys.size_within
#print axioms Phys.servo_takes
#print axioms Phys.servo_pays
#print axioms Phys.servo_means
#print axioms Phys.servo_alone_slows
#print axioms Phys.servo_keeps_its_volts
#print axioms Phys.servo_turned_back
#print axioms Phys.bench_servo_is_fair
#print axioms Phys.quarter_is
#print axioms Phys.bench_each
#print axioms Phys.bench_holds
end Phys
#print axioms Phys.sum_two
#print axioms Phys.counting_push
#print axioms Phys.counting_kept
