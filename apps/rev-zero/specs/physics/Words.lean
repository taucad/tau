import Meaning
/-!
# What each everyday word means, continued

Paths that pull, muscles, hands, soft things, contact, circuits, what turns, studies, flow and what is laid down later.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

/-! ## Paths that pull -/

theorem nothing_val (see : Prim → Seen K) : (nothing : M K).val see = 0 := by
  simp only [nothing, Measure.val]; grind

/-- **The measure of a path through strands is the lengths of its strands, each divided by its number, added up;
and the measure of a path wound on joints is the ways that those leave free, each times its number, added up.** What
the length of a strand is, is geometry's to say. -/
theorem route_means (see : Prim → Seen K) (free : Nat → M K) (strands : List (K × Nat)) (turns : List (Nat × K)) :
    ((Route.Through strands).measure free).val see = total strands (fun s => (see (.along s.2)).val / s.1) ∧
    ((Route.Winds turns).measure free).val see = total turns (fun t => t.2 * (free t.1).val see) := by
  constructor
  · induction strands with
    | nil => simp only [Route.measure, List.foldr, total]; exact nothing_val see
    | cons s rest ih =>
      simp only [Route.measure, List.foldr, total, Measure.val] at ih ⊢
      rw [ih]; grind
  · induction turns with
    | nil => simp only [Route.measure, List.foldr, total]; exact nothing_val see
    | cons t rest ih =>
      simp only [Route.measure, List.foldr, total, Measure.val] at ih ⊢
      rw [ih]

open Classical in
/-- How far a length is outside its band of rest. -/
noncomputable def excess (lo hi h : K) : K := if h ≤ lo then h - lo else if h ≤ hi then 0 else h - hi

/-- **A law with a band of rest pulls by how far the length is outside the band.** -/
theorem band_means {k lo hi c : K} (h r : K) :
    (One.band k lo hi c).answer h r = k * excess lo hi h + c * r := by
  simp only [One.band, glued, excess]
  by_cases a : h ≤ lo
  · simp only [a, ite_true]
  · by_cases b : h ≤ hi
    · simp only [a, b, ite_true, ite_false]; grind
    · simp only [a, b, ite_false]

/-- **A tendon is a law with a band of rest, limits where it has them, and what rubs,** each on the measure of its
route. One that yields has the same law on that measure less how much longer it stays, which is rubbed with its
stiffness times how far it is stretched before that. -/
theorem tendon_means (t : Tendon K) (id set : Nat) (free : Nat → M K) (slack : K) :
    (rubbing (id + 3) (t.route.measure free) t.friction : P K) ∈ t.parts id set free slack ∧
    (∀ lo hi, t.limits = some (lo, hi) →
      (one id (t.route.measure free) (.bounds (some lo) (some hi)) : P K) ∈ t.parts id set free slack) ∧
    (t.yields = none →
      (one (id + 1) (t.route.measure free) (oneShape (One.band t.stiffness (t.band slack).1 (t.band slack).2 t.damping)) : P K)
        ∈ t.parts id set free slack) ∧
    (∀ far, t.yields = some far →
      (one (id + 1) (less (t.route.measure free) (.prim (.own set)))
        (oneShape (One.band t.stiffness (t.band slack).1 (t.band slack).2 t.damping)) : P K) ∈ t.parts id set free slack ∧
      (one (id + 2) (.prim (.own set)) (.rubs (.steady (t.stiffness * far))) : P K) ∈ t.parts id set free slack) := by
  refine ⟨?_, fun lo hi e => ?_, fun e => ?_, fun far e => ?_⟩
  · simp only [Tendon.parts, List.mem_append, List.mem_cons, or_true, true_or]
  all_goals
    simp only [Tendon.parts, e, within, List.mem_append, List.mem_cons, List.not_mem_nil, or_false, or_true, true_or, and_self]

/-- **A path round a region holds by the angle it lies round.** Two runs with the efforts `t1` and `t2`, neither
below nothing, and between them a coordinate that is rubbed with at most the sum of the two efforts times `g`.
Geometry and the material give a number `E`, one or more, which for a round region is `e` to the power of the
friction times the angle, and `g` is `(E - 1) / (E + 1)`. Then neither effort is more than `E` times the other, and
while the path slips one is exactly `E` times the other. -/
theorem bollard_holds {k1 k2 E g : K} {q v acc : Nat → K} {eff : Nat → Nat → K} (hE : 1 ≤ E) (hg : g * (E + 1) = E - 1)
    (pull1 : 0 ≤ eff 0 0) (pull2 : 0 ≤ eff 1 0)
    (s : Solves 3 [Element.one 0 (less (.prim (.own 1)) (.prim (.own 0))) (One.linear k1 0 0).law,
                   Element.one 1 (.plus (.prim (.own 2)) (.prim (.own 0))) (One.linear k2 0 0).law,
                   Element.one 2 (.prim (.own 0)) (.rubs ((eff 0 0 + eff 1 0) * g))] (at_ q v acc eff)) :
    eff 1 0 ≤ E * eff 0 0 ∧ eff 0 0 ≤ E * eff 1 0 ∧ (v 0 ≠ 0 → eff 1 0 = E * eff 0 0 ∨ eff 0 0 = E * eff 1 0) := by
  obtain ⟨kept, cancel⟩ := s
  have c := kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self))
  have p0 := cancel 0 (by omega)
  simp [push, total, Element.push, Element.one, at_, Element.e, Measure.row, plain, less, sum] at p0
  have gpos : 0 ≤ g := by
    apply Classical.byContradiction
    intro no
    have := OrderedRing.mul_pos (show (0 : K) < -g by grind) (show (0 : K) < E + 1 by grind)
    grind
  have most0 : 0 ≤ (eff 0 0 + eff 1 0) * g := mul_nonneg (by grind) gpos
  simp only [Element.Kept, Element.off, at_, Element.one, Bool.false_eq_true, ite_false] at c
  have rub := (rubs_one most0 _ _ _ _).1 c.1
  have rr : (Measure.prim (Prim.own 0) : M K).rate 3 (plain q) v = v 0 := rate_own 3 q v (by omega)
  simp only [Element.e, Element.r] at rub
  rw [rr] at rub
  obtain ⟨lo, hi, work, _⟩ := rub
  have diff : eff 2 0 = eff 0 0 - eff 1 0 := by grind
  rw [diff] at lo hi work
  generalize eff 0 0 = t1 at *
  generalize eff 1 0 = t2 at *
  have hx : ((t1 + t2) * g) * (E + 1) = (t1 + t2) * (E - 1) := by
    rw [show ((t1 + t2) * g) * (E + 1) = (t1 + t2) * (g * (E + 1)) by grind, hg]
  have a1 : (t1 - t2) * (E + 1) ≤ (t1 + t2) * (E - 1) := by
    have := mul_nonneg (show 0 ≤ (t1 + t2) * g - (t1 - t2) by grind) (show 0 ≤ E + 1 by grind)
    grind
  have a2 : -((t1 + t2) * (E - 1)) ≤ (t1 - t2) * (E + 1) := by
    have := mul_nonneg (show 0 ≤ (t1 - t2) + (t1 + t2) * g by grind) (show 0 ≤ E + 1 by grind)
    grind
  refine ⟨by grind, by grind, fun moves => ?_⟩
  by_cases up : 0 ≤ v 0
  · have : size (v 0) = v 0 := by simp only [size, up, ite_true]
    rw [this] at work
    have : (t1 - t2 - (t1 + t2) * g) * v 0 = 0 := by grind
    have z := cancel_right this moves
    right
    have : (t1 - t2) * (E + 1) = (t1 + t2) * (E - 1) := by
      rw [← hx, show t1 - t2 = (t1 + t2) * g by grind]
    grind
  · have : size (v 0) = -v 0 := by simp only [size, up, ite_false]
    rw [this] at work
    have : (t1 - t2 + (t1 + t2) * g) * v 0 = 0 := by grind
    have z := cancel_right this moves
    left
    have : (t1 - t2) * (E + 1) = -((t1 + t2) * (E - 1)) := by
      rw [← hx, show t1 - t2 = -((t1 + t2) * g) by grind]; grind
    grind

/-- **A path through a point is one length with one effort,** and a path round a region is two lengths and what has
passed between them. -/
theorem guide_means (id run1 run2 passed path region : Nat) (law1 law2 : One K) (grips : K → K) :
    (GuideKind.Point.parts id run1 run2 passed path region law1 law2 grips).length = 1 ∧
    (one (id + 2) (.prim (.own passed))
      (.rubs (.times (.plus (.effort id 0) (.effort (id + 1) 0)) (.curve grips (.value (.prim (.wraps path region)))))) : P K)
      ∈ GuideKind.Round.parts id run1 run2 passed path region law1 law2 grips := by
  simp only [GuideKind.parts, List.length_cons, List.length_nil, List.mem_cons, List.not_mem_nil, or_false, or_true,
    and_self]

/-! ## Pulls, muscles and hands -/

/-- **A plain pull gives its gain times what is asked, held in its range and in its most.** -/
theorem pull_means (p : Pull K) (id live awake n : Nat) (m : M K) (μ : Moment K Prim)
    (o : Outside K) (plainly : p.muscle = none) (h r a e : Nat → K) :
    ∀ part ∈ p.parts id live awake m, ((part.shape.now n μ o).admits 1 h r a e ↔
      e 0 = -(p.gain * heldBetween p.most (heldBetween p.range (o.live live)))) := by
  intro part mem
  simp only [Pull.parts, plainly, List.mem_cons, List.not_mem_nil, or_false] at mem
  subst mem
  simp only [one, gives1, Shape.now, Signal.now, Pull.asked, Law.admits, all_one]

/-- How long a muscle takes to follow what it is told: as long as it takes to wake, as long as it takes to sleep, or
between the two. -/
def Muscle.takes (c : Muscle K) (awake asked : K) : K :=
  c.sleeps awake + c.blends (asked - awake) * (c.wakes awake - c.sleeps awake)

/-- **A muscle is four laws.** It gives, from outside, its gain times what it makes: a curve of its length times a
curve of its speed times how awake it is, held in its most. It responds with the slope of the energy it keeps at rest. How awake
it is resists by the time that it takes, and is given what is asked beyond it. -/
theorem muscle_means (p : Pull K) (c : Muscle K) (id live awake n : Nat) (m : M K)
    (μ : Moment K Prim) (o : Outside K) (is : p.muscle = some c) (h r a : Nat → K) (e : Nat → Nat → K) :
    let now := (μ.see (.own awake)).val
    let asked := heldBetween p.range (o.live live)
    (∀ part ∈ p.parts id live awake m, (part.shape.now n μ o).admits 1 h r a (e part.id)) ↔
      e id 0 = -(p.gain * heldBetween p.most (c.byLength (m.val μ.see) * c.bySpeed (m.rate n μ.see μ.v) * now)) ∧
      e (id + 1) 0 = c.rest.at_ (h 0) ∧ e (id + 2) 0 = c.takes now asked * r 0 ∧ e (id + 3) 0 = -(asked - now) := by
  have still : ∀ x : K, x + 0 = x := fun x => by grind
  have minus : ∀ x y : K, x + -1 * y = x - y := fun x y => by grind
  simp only [Pull.parts, is, List.forall_mem_cons, List.not_mem_nil, false_imp_iff, implies_true, and_true, one,
    oneShape_admits]
  simp only [gives1, Shape.now, Signal.now, Pull.asked, Law.scaled, Law.admits, all_one, Measure.val, Muscle.takes, Pieces.one, minus, still]

/-- **How awake a muscle is follows what it is told,** in the time that it takes: that time times how fast it changes is
what is asked beyond it. -/
theorem muscle_follows {takes asked now rate : K} (balance : takes * rate + -(asked - now) = 0) :
    takes * rate = asked - now := by grind

/-- **What a muscle holds back with at rest is well formed when its curve rises,** which a program checks. -/
theorem muscle_rest_sound (c : Muscle K) (up : c.rest.Rises) : (c.rest.one (fun _ => 0)).Sound :=
  stored_sound up (fun r => by grind)

/-- **A hand never pulls with more than its most,** all directions together. What it holds may be a point of a rigid
part, of a soft one or of a path. Within its most it pulls by its stiffness times how far the point is from the finger
and its resistance times how fast that changes, in each direction. -/
theorem hand_means (id world point finger n : Nat) (stiffness damping most : K) (held : (Nat → K) → Nat → K)
    (near : ∀ z, Nearest 3 most z (held z)) (μ : Moment K Prim) (o : Outside K) (h r a e : Nat → K)
    (ok : ((hold id world point finger stiffness damping held).shape.now n μ o).admits 3 h r a e) :
    dot 3 e e ≤ most * most ∧
      (dot 3 e e < most * most → ∀ j, j < 3 → e j = stiffness * h j + damping * r j) := by
  simp only [hold, plainShape_now, Law.heldWithin, Law.admits] at ok
  obtain ⟨within, t, _, beyond, full⟩ := near (fun j => stiffness * h j + damping * r j)
  have same : dot 3 e e = dot 3 (held fun j => stiffness * h j + damping * r j) (held fun j => stiffness * h j + damping * r j) :=
    sum_same (fun j hj => by rw [ok j hj])
  refine ⟨by rw [same]; exact within, fun less j hj => ?_⟩
  have t0 : t = 0 := cancel_right full (by grind)
  have := beyond j hj
  rw [ok j hj]
  rw [t0] at this; grind

/-- Whether an element says for itself how fast its measures change: a lock, or a motion that is set from outside,
whatever that motion is. What has let go says nothing. -/
def Stops (μ : Moment K Prim) (el : Element K Prim) : Prop :=
  el.off μ = false ∧ ((∃ c, el.law = .bounds (some c) (some c)) ∨ (∃ g dg ddg, el.law = .sets g dg ddg))

/-- Whether a hand can move a measure now: there is a motion of the coordinates that changes it and changes none of the
measures that are held or set. -/
def CanMove (n : Nat) (model : List (Element K Prim)) (μ : Moment K Prim) (m : M K) : Prop :=
  ∃ w : Nat → K, (∀ el ∈ model, Stops μ el → ∀ j, j < el.k → (el.measure j).rate n μ.see w = 0) ∧ m.rate n μ.see w ≠ 0

/-- **What cannot be moved goes as it goes.** If no motion that the locks and the set motions allow changes a measure,
then no hand changes how fast it goes: at any two moments with the same geometry, the same things let go and the same
motions set, at both of which their models are solved, the measure has the same rate. The models may differ in all else,
so in what pulls. Where nothing is set, that rate is nought (`cannot_move_is_still`). -/
theorem cannot_move_is_same {n : Nat} {model other : List (Element K Prim)} {μ ν : Moment K Prim} {m : M K}
    (see : ν.see = μ.see) (gone : ν.gone = μ.gone) (s : Solves n model μ) (t : Solves n other ν)
    (both : ∀ el ∈ model, Stops μ el → el ∈ other) (stuck : ¬ CanMove n model μ m) :
    m.rate n μ.see μ.v = m.rate n ν.see ν.v := by
  have part : ∀ m : M K, m.rate n μ.see (fun i => μ.v i + (-1) * ν.v i) = m.rate n μ.see μ.v + (-1) * m.rate n μ.see ν.v := by
    intro m
    simp only [Measure.rate]
    rw [← sum_times, ← sum_add]
    exact sum_same (fun i _ => by grind)
  apply Classical.byContradiction
  intro differ
  refine stuck ⟨fun i => μ.v i + (-1) * ν.v i, fun el mem stops j hj => ?_, ?_⟩
  · have one := s.1 el mem
    have two := t.1 el (both el mem stops)
    have off : el.off ν = el.off μ := by unfold Element.off; rw [gone]
    simp only [Element.Kept, off, stops.1, Bool.false_eq_true, ite_false] at one two
    rw [part]
    have a : (el.measure j).rate n μ.see μ.v = el.r n μ j := rfl
    have b : (el.measure j).rate n μ.see ν.v = el.r n ν j := by simp only [Element.r, see]
    rw [a, b]
    rcases stops.2 with ⟨c, e⟩ | ⟨g, dg, ddg, e⟩
    · rw [e] at one two
      rw [(lock_means (one.1 j hj)).2.1, (lock_means (two.1 j hj)).2.1]; grind
    · rw [e] at one two
      rw [(one.1 j hj).2.1, (two.1 j hj).2.1]; grind
  · rw [part]; rw [see] at differ; grind

/-- **What cannot be moved, where nothing is set to move, does not move.** -/
theorem cannot_move_is_still {n : Nat} {model : List (Element K Prim)} {μ : Moment K Prim} {m : M K}
    (s : Solves n model μ) (unset : ∀ el ∈ model, ∀ g dg ddg, el.law = .sets g dg ddg → ∀ j, dg j = 0)
    (stuck : ¬ CanMove n model μ m) : m.rate n μ.see μ.v = 0 := by
  apply Classical.byContradiction
  intro moves
  refine stuck ⟨μ.v, fun el mem stops j hj => ?_, moves⟩
  have kept := s.1 el mem
  simp only [Element.Kept, stops.1, Bool.false_eq_true, ite_false] at kept
  rcases stops.2 with ⟨c, e⟩ | ⟨g, dg, ddg, e⟩
  · rw [e] at kept
    exact (lock_means (kept.1 j hj)).2.1
  · rw [e] at kept
    exact (kept.1 j hj).2.1.trans (unset el mem g dg ddg e j)

/-- What stands still because of how it is joined: the frame that never moves, and each that is joined to one of these
in all six ways by what says for itself how it moves, or that is `fixed` in it. -/
inductive Joined (model : List (Element K Prim)) (μ : Moment K Prim) (fixed : Nat → Nat → Prop) (still : Nat) : Nat → Prop
  | still : Joined model μ fixed still still
  | on {own other a b : Nat} (one : Joined model μ fixed still other) (which : (own = a ∧ other = b) ∨ (own = b ∧ other = a))
      (all : ∀ way, way < 6 → ∃ el ∈ model, Stops μ el ∧ ∃ j, j < el.k ∧ el.measure j = .prim (.apart a b way)) :
      Joined model μ fixed still own
  | within {own other a b : Nat} (one : Joined model μ fixed still other)
      (which : (own = a ∧ other = b) ∨ (own = b ∧ other = a)) (is : fixed a b) : Joined model μ fixed still own

/-- **What is joined to what stands still cannot be moved.** `rests` is what geometry says of a frame at a motion of the
coordinates. Two frames of which none of the six ways changes rest together, and so do two that are fixed in each other.
Then no hand can move a measure that does not change where a joined frame rests, such as the place of any of its points. -/
theorem joined_is_still {n : Nat} {model : List (Element K Prim)} {μ : Moment K Prim} {fixed : Nat → Nat → Prop}
    {still frame : Nat} {m : M K} (rests : Nat → (Nat → K) → Prop) (ground : ∀ w, rests still w)
    (together : ∀ a b w, (∀ way, way < 6 → (Measure.prim (Prim.apart a b way) : M K).rate n μ.see w = 0) →
      (rests a w ↔ rests b w))
    (ride : ∀ a b w, fixed a b → (rests a w ↔ rests b w)) (joined : Joined model μ fixed still frame)
    (its : ∀ w, rests frame w → m.rate n μ.see w = 0) : ¬ CanMove n model μ m := by
  rintro ⟨w, allowed, moves⟩
  refine moves (its w ?_)
  clear its moves
  induction joined with
  | still => exact ground w
  | @on own other a b one which all ih =>
    have same := together a b w (fun way h => by
      obtain ⟨el, mem, stops, j, hj, e⟩ := all way h
      rw [← e]; exact allowed el mem stops j hj)
    rcases which with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩
    · exact same.2 ih
    · exact same.1 ih
  | @within own other a b one which is ih =>
    rcases which with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩
    · exact (ride _ _ w is).2 ih
    · exact (ride _ _ w is).1 ih

/-- Whether a component of a bound is at an end. -/
def AtEnd (lo hi : Option K) (h : K) : Prop := lo = some h ∨ hi = some h

/-- **At an end a thing goes no further.** At its upper end the rate is not above nothing, at its lower end not
below. -/
theorem at_end_stops {lo hi : Option K} {h r a e : K} (ok : Bounded lo hi h r a e) :
    (hi = some h → r ≤ 0) ∧ (lo = some h → 0 ≤ r) :=
  ⟨fun e => ((ok.2.1 h e).2 rfl).1, fun e => ((ok.1 h e).2 rfl).1⟩

/-! ## Soft things and contact -/

/-- **A linear law is the stiffness times how far the measure is from its rest, and the resistance times its rate.** -/
theorem linear_means (k rest c : K) (n : Nat) (μ : Moment K Prim) (o : Outside K) (h r a e : Nat → K) :
    ((oneShape (One.linear k rest c)).now n μ o).admits 1 h r a e ↔ e 0 = k * (h 0 - rest) + c * r 0 := by
  rw [oneShape_admits]; rfl

theorem mixed_val (see : Prim → Seen K) (way : Nat → M K) (share : Nat → K) (n : Nat) :
    (mixed way share n).val see = sum n (fun w => share w * (way w).val see) := by
  induction n with
  | zero => exact nothing_val see
  | succ n ih => simp only [mixed, Measure.val, sum, ih]

/-- **A cell of a soft thing has a linear law on each of its mixes,** and no other part. -/
theorem soft_means (f : SoftForm K) (id field cell : Nat) (mixes : List (Mix K)) (p : P K) :
    p ∈ f.cell id field cell mixes ↔ ∃ i mix, mixes[i]? = some mix ∧
      p = one (id + i) (mixed (fun w => .prim (.slope field cell w)) mix.share f.ways)
        (oneShape (One.linear mix.stiffness 0 mix.damping)) := by
  simp only [SoftForm.cell, List.mem_map, List.mem_range]
  constructor
  · intro ⟨i, hi, e⟩
    refine ⟨i, mixes[i], List.getElem?_eq_getElem hi, ?_⟩
    rw [List.getElem?_eq_getElem hi] at e
    exact e.symm
  · intro ⟨i, mix, there, e⟩
    have hi : i < mixes.length := by
      apply Classical.byContradiction
      intro no
      rw [List.getElem?_eq_none (by omega)] at there
      exact nomatch there
    exact ⟨i, hi, by rw [there]; exact e.symm⟩

/-- The stress of a solid that is alike in all directions, as a textbook has it: `x` are its three stretches and its
three shears. A stretch one way is answered in the other two as well. -/
def alikeStress (swell shear : K) (x : Nat → K) (w : Nat) : K :=
  if w < 3 then swell * (x 0 + x 1 + x 2) + 2 * shear * x w else shear * x w

/-- **The mixes of a solid that is alike in all directions together answer with the textbook's stress.** `x` are the
stretches and shears. What each mix answers acts on each way by the share of that way in the mix. -/
theorem alike_means (swell shear damping : K) (x : Nat → K) (w : Nat) (hw : w < 6) :
    total (alike swell shear damping) (fun mix => mix.share w * (mix.stiffness * sum 6 (fun v => mix.share v * x v)))
      = alikeStress swell shear x w := by
  rcases six w hw with rfl | rfl | rfl | rfl | rfl | rfl <;>
    simp [alike, total, sum, List.range, List.range.loop, alikeStress] <;> grind

/-- **What stays dented is rubbed together, each way by its weight, and keeps its volume where that is asked.** So the
effort by which it yields does not depend on the direction, and pressing evenly from all sides never dents it. -/
theorem dents_mean (id : Nat) (inside : Nat → Nat) (weigh : Nat → K) (gives : List Nat) (most : K) (n : Nat)
    (μ : Moment K Prim) (o : Outside K) :
    (∃ p ∈ dents id inside weigh gives true most, p.k = gives.length ∧ p.shape = .rubs (.steady most) ∧
      ∀ j, p.measure j = .times (weigh (gives.getD j 0)) (.prim (.own (inside (gives.getD j 0))))) ∧
    ((∀ p ∈ dents id inside weigh gives true most, (p.now n μ o).Kept n μ) →
      (μ.see (.own (inside 0))).val + (μ.see (.own (inside 1))).val + (μ.see (.own (inside 2))).val = 0) := by
  refine ⟨⟨_, List.mem_cons_self, rfl, rfl, fun _ => rfl⟩, fun kept => ?_⟩
  have k := no_group_holds rfl (kept _ (List.mem_cons_of_mem _ List.mem_cons_self))
  simp only [Part.now, lock, lockAt, one, Shape.now, Law.admits] at k
  have := (lock_means (k 0 (by omega))).1
  simp only [Element.h, Measure.val] at this
  grind

/-- **Even pressure does not dent.** The effort `e` of what rubs inside, together with a pressure `p` that the kept
volume bears, answers the stress `s` of the three stretches. Whatever is added to all three stresses alike goes to the
pressure, and `e` is left as it was. -/
theorem pressure_spares {s e : Nat → K} {p more : K} (split : ∀ j, j < 3 → s j = e j + p) :
    ∀ j, j < 3 → s j + more = e j + (p + more) := fun j hj => by rw [split j hj]; grind

/-- **At each point where two things touch they do not pass through each other, push and never pull, and push only while
they touch.** -/
theorem contact_means (id a b point n : Nat) (grip spin roll back : K) (μ : Moment K Prim) (o : Outside K)
    (h r acc e : Nat → K) :
    ∃ p ∈ touchingAt id a b point grip spin roll back, p.measure 0 = .prim (.gap a b point) ∧ p.back = some back ∧
      ((p.shape.now n μ o).admits 1 h r acc e → 0 ≤ h 0 ∧ e 0 ≤ 0 ∧ (0 < h 0 → e 0 = 0) ∧ e 0 * r 0 = 0) := by
  refine ⟨_, List.mem_cons_self, rfl, rfl, fun ok => ?_⟩
  simp only [one, Shape.now, Law.admits, all_one] at ok
  obtain ⟨lo, _, push, pull, work, _⟩ := ok
  have up := push (fun y hy => nomatch hy)
  refine ⟨(lo 0 rfl).1, up, fun off => ?_, work⟩
  have := pull (fun x hx => by cases hx; exact off)
  grind

/-- **At each such point the slip along the surface, the turning on the spot and the rolling are each rubbed with at most
their own share of what holds the two apart there,** and rolling has two directions as slipping has. -/
theorem slip_means (id a b point n : Nat) (grip spin roll back : K) (μ : Moment K Prim) (o : Outside K) :
    (∃ p ∈ touchingAt id a b point grip spin roll back, p.k = 2 ∧ (∀ j, p.measure j = .prim (.slip a b point (0 + j))) ∧
      p.shape.now n μ o = .rubs (-grip * μ.eff id 0)) ∧
    (∃ p ∈ touchingAt id a b point grip spin roll back, p.k = 1 ∧ (∀ j, p.measure j = .prim (.slip a b point (2 + j))) ∧
      p.shape.now n μ o = .rubs (-spin * μ.eff id 0)) ∧
    (∃ p ∈ touchingAt id a b point grip spin roll back, p.k = 2 ∧ (∀ j, p.measure j = .prim (.slip a b point (3 + j))) ∧
      p.shape.now n μ o = .rubs (-roll * μ.eff id 0)) :=
  ⟨⟨_, List.mem_cons_of_mem _ List.mem_cons_self, rfl, fun _ => rfl, rfl⟩,
   ⟨_, List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self), rfl, fun _ => rfl, rfl⟩,
   ⟨_, List.mem_cons_of_mem _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self)), rfl, fun _ => rfl, rfl⟩⟩

/-- **Two things touch at each of their points by itself.** -/
theorem touching_means (id a b points : Nat) (grip spin roll back : K) (p : P K) :
    p ∈ touching id a b points grip spin roll back ↔
      ∃ point, point < points ∧ p ∈ touchingAt (id + 4 * point) a b point grip spin roll back := by
  simp only [touching, List.mem_flatMap, List.mem_range]

/-- **A number of a point that is not there does nothing.** Its gap is above nought, so it pushes with nought and rubs
with at most nought. That is why a model can have a part for every point that there may be. -/
theorem no_point_is_nothing (id a b point n : Nat) (grip spin roll back : K) (μ : Moment K Prim) (o : Outside K)
    (away : 0 < (μ.see (.gap a b point)).val)
    (kept : ∀ p ∈ touchingAt id a b point grip spin roll back, (p.now n μ o).Kept n μ) :
    ∀ p ∈ touchingAt id a b point grip spin roll back, ∀ j, j < p.k → μ.eff p.id j = 0 := by
  have first := no_group_holds rfl (kept _ List.mem_cons_self)
  simp only [Part.now, one, Shape.now, Law.admits] at first
  have b0 := first 0 (by omega)
  have up := b0.2.2.1 (fun y hy => nomatch hy)
  have down := b0.2.2.2.1 (fun x hx => by cases hx; exact away)
  simp only [Element.e] at up down
  have zero : μ.eff id 0 = 0 := by grind
  have rubbed_zero : ∀ k way i much, (rubbed i k a b point way id much : P K) ∈ touchingAt id a b point grip spin roll back →
      ∀ j, j < k → μ.eff i j = 0 := by
    intro k way i much m j hj
    have ok := no_group_holds rfl (kept _ m)
    simp only [Part.now, rubbed, Shape.now, Signal.now, Law.admits, zero] at ok
    have small := ok.1
    have sq : sum k (fun j => μ.eff i j * μ.eff i j) = 0 := by
      have := dot_self_nonneg k (μ.eff i)
      simp only [Element.e] at small
      unfold dot at small this
      grind
    have := sum_each_zero (fun j _ => square_nonneg (μ.eff i j)) sq j hj
    apply Classical.byContradiction
    intro no
    exact no (cancel_right this no)
  intro p m j hj
  have m' := m
  simp only [touchingAt, List.mem_cons, List.not_mem_nil, or_false] at m'
  rcases m' with rfl | rfl | rfl | rfl
  · have : j = 0 := by simp only [one] at hj; omega
    subst this; exact zero
  · exact rubbed_zero _ _ _ _ m j hj
  · exact rubbed_zero _ _ _ _ m j hj
  · exact rubbed_zero _ _ _ _ m j hj

/-! ## Circuits and what turns -/

/-- What each element of a circuit says, in the terms of a textbook: `t` is the time, `flux` what the voltage across
has added up to, `v` the voltage across, `dv` how fast it changes, and `i` the current that runs through it from its first
end to its second. The words of the program for a source of current are "Amperes that run through it from the first end
to the second", and its account of what each element takes counts the current of every element this way. -/
noncomputable def Is.says (course : Wave K → Course K) (bent : K → K → K → K) : Is K → (t flux v dv i : K) → Prop
  | .Resistor ohms, _, _, v, _, i => i = v / ohms
  | .Capacitor farads _, _, _, _, dv, i => i = farads * dv
  | .Coil henries _, _, flux, _, _, i => i = flux / henries
  | .Volts wave, t, flux, v, dv, _ => flux = (course wave).sum t ∧ v = (course wave).value t ∧ dv = (course wave).slope t
  | .Amps wave, t, _, _, _, i => i = (course wave).value t
  | .Diode leak softness, _, _, v, _, i => i = bent leak softness v
  | .Switch closes closed, t, _, v, _, i => i = lets closes closed t * v

/-- **Each element of a circuit is its textbook law.** -/
theorem circuit_means (is : Is K) (id a b n : Nat) (course : Wave K → Course K) (bent : K → K → K → K)
    (μ : Moment K Prim) (o : Outside K) (h r acc e : Nat → K) :
    ∀ p ∈ is.parts id a b course bent,
      ((p.shape.now n μ o).admits 1 h r acc e ↔ is.says course bent o.time (h 0) (r 0) (acc 0) (e 0)) := by
  intro p mem
  cases is with
  | Resistor ohms =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, oneShape_admits, One.resists, Is.says]
  | Capacitor farads start =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, Shape.now, Law.admits, all_one, Is.says]
  | Coil henries start =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, oneShape_admits, One.linear, Is.says]
    constructor <;> intro x <;> rw [x] <;> grind
  | Volts wave =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, sets1, Shape.now, Signal.now, Law.admits, all_one, Is.says]
  | Amps wave =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, gives1, Shape.now, Signal.now, Law.admits, all_one, Is.says]
    constructor <;> intro x <;> rw [x] <;> grind
  | Diode leak softness =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, oneShape_admits, One.resists, Is.says]
  | Switch closes closed =>
    simp only [Is.parts, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    simp only [one, Shape.now, Signal.now, Law.scaled, Law.admits, all_one, Is.says]

/-- **A coil on a shaft works both ways.** One law keeps energy in what the voltage has added up to less `turns`
times the angle. With a current `j` sent through it and a torque `torque` on the shaft: the current through the coil
is `j`, the shaft is held by the torque `turns * j`, and the voltage across is `henries` times how fast the current
changes and `turns` times how fast the shaft turns. The first is a motor, the last a generator, and neither was
said twice. -/
theorem motor_both_ways {henries turns j torque : K} (hl : henries ≠ 0) {q v acc : Nat → K} {eff : Nat → Nat → K}
    (s : Solves 2 [(turning 0 0 1 henries turns : P K).now 2 (at_ q v acc eff) ⟨0, fun _ => 0⟩,
                   Element.one 1 (.prim (.own 0)) (.gives (fun _ => j)),
                   Element.one 2 (.prim (.own 1)) (.gives (fun _ => torque))] (at_ q v acc eff)) :
    eff 0 0 = j ∧ torque = -(turns * j) ∧ henries * eff 0 0 = q 0 - turns * q 1 ∧
      (less (.prim (.own 0)) (.times turns (.prim (.own 1))) : M K).rate 2 (plain q) v = v 0 - turns * v 1 := by
  obtain ⟨kept, cancel⟩ := s
  have a := kept _ List.mem_cons_self
  have b := kept _ (List.mem_cons_of_mem _ List.mem_cons_self)
  have c := kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self))
  have p0 := cancel 0 (by omega)
  have p1 := cancel 1 (by omega)
  simp only [Element.Kept, Element.off, at_, Part.now, turning, one, Bool.false_eq_true, ite_false] at a
  have a' := (oneShape_admits _ _ _ _ _ _ _ _).1 a.1
  simp [Element.Kept, Element.off, at_, Element.one, Element.e, Element.Bears, Law.admits] at b c
  simp [push, total, Element.push, Element.one, Part.now, turning, one, at_, Element.e, Measure.row, plain, less, sum] at p0 p1
  simp [One.linear, Element.h, Element.r, Element.e, less, Measure.val, plain] at a'
  have r := rate_plus 2 (plain q) v (.prim (.own 0)) (.times (-1) (.times turns (.prim (.own 1))))
  rw [rate_times, rate_times, rate_own 2 q v (by omega), rate_own 2 q v (by omega)] at r
  refine ⟨by grind, by grind, ?_, by simp only [less]; rw [r]; grind⟩
  rw [a']; grind

/-! ## Studies -/

/-- What each way to hold a place says, directly: of the value `h` there, its rates `r` and `a`, and the effort `e`. -/
def StudyHold.says (value toward high : K) (fourth : K → K) : StudyHold → (h r a e : K) → Prop
  | .Fixed, h, r, a, _ => h = 0 ∧ r = 0 ∧ a = 0
  | .Slides, h, r, a, _ => h = 0 ∧ r = 0 ∧ a = 0
  | .Temperature, h, r, a, _ => h = value ∧ r = 0 ∧ a = 0
  | .Film, h, _, _, e => e = value * (h - toward)
  | .Voltage, h, r, a, _ => h = value ∧ r = 0 ∧ a = 0
  | .Open, _, _, _, e => e = 0
  | .Value, h, r, a, _ => h = value ∧ r = 0 ∧ a = 0
  | .Radiates, h, _, _, e => e = value * (fourth h - fourth toward)
  | .Floats, h, _, _, e => (h ≤ toward - high / 2 → e = -value) ∧ (toward + high / 2 ≤ h → e = 0) ∧
      (toward - high / 2 ≤ h → h ≤ toward + high / 2 → e = -(value * ((toward + high / 2 - h) / high)))
  | .Sticks, h, r, a, _ => h = 0 ∧ r = 0 ∧ a = 0
  | .Starts, _, _, _, _ => True
  | .Weighs, _, _, a, e => e = value * a
  | .Fades, _, r, _, e => e = value * high * r

/-- **What floats is lifted by the weight of the water in its place:** all of it below the water, none above, and the
share that is below in between. -/
theorem afloat_answer {lift high level h r e : K} (hh : 0 < high) (hl : 0 < lift) :
    e = clamp (lift / 2) (lift / high * (h - level) + 0 * r) - lift / 2 ↔
      (h ≤ level - high / 2 → e = -lift) ∧ (level + high / 2 ≤ h → e = 0) ∧
        (level - high / 2 ≤ h → h ≤ level + high / 2 → e = -(lift * ((level + high / 2 - h) / high))) := by
  have k : 0 < lift / high := by
    apply Classical.byContradiction
    intro no
    have := mul_nonneg (show 0 ≤ high by grind) (show 0 ≤ -(lift / high) by grind)
    have : high * (lift / high) = lift := by grind
    grind
  have whole : lift / high * high = lift := by grind
  have low : h < level - high / 2 → lift / high * (h - level) + 0 * r < -(lift / 2) := fun x => by
    have := OrderedRing.mul_pos k (show 0 < level - high / 2 - h by grind); grind
  have up : level + high / 2 < h → lift / 2 < lift / high * (h - level) + 0 * r := fun x => by
    have := OrderedRing.mul_pos k (show 0 < h - (level + high / 2) by grind); grind
  have mid : level - high / 2 ≤ h → h ≤ level + high / 2 → ¬ lift / high * (h - level) + 0 * r < -(lift / 2) ∧
      ¬ lift / 2 < lift / high * (h - level) + 0 * r := fun x y => by
    have a := mul_nonneg (show 0 ≤ lift / high by grind) (show 0 ≤ h - (level - high / 2) by grind)
    have b := mul_nonneg (show 0 ≤ lift / high by grind) (show 0 ≤ level + high / 2 - h by grind)
    constructor <;> grind
  unfold clamp
  by_cases x : h < level - high / 2
  · simp only [low x, ite_true]
    constructor
    · intro e; refine ⟨fun _ => by grind, fun y => by grind, fun y => by grind⟩
    · intro e; have := e.1 (by grind); grind
  · by_cases y : level + high / 2 < h
    · have := up y
      have n : ¬ lift / high * (h - level) + 0 * r < -(lift / 2) := by grind
      simp only [n, this, ite_true, ite_false]
      constructor
      · intro e; refine ⟨fun _ => by grind, fun _ => by grind, fun _ _ => by grind⟩
      · intro e; have := e.2.1 (by grind); grind
    · have m := mid (by grind) (by grind)
      simp only [m.1, m.2, ite_false]
      constructor
      · intro e
        refine ⟨fun z => ?_, fun z => ?_, fun _ _ => by grind⟩
        · have : h = level - high / 2 := Std.le_antisymm z (Std.not_lt.1 x)
          subst this; grind
        · have : h = level + high / 2 := Std.le_antisymm (Std.not_lt.1 y) z
          subst this; grind
      · intro e; have := e.2.2 (by grind) (by grind); grind

/-- **Each way to hold a place is what it says.** One of them is no law: where things start belongs to the question. -/
theorem hold_means (hold : StudyHold) (value toward high per : K) (fourth kept : K → K) (n : Nat) (μ : Moment K Prim)
    (o : Outside K) (h r a e : Nat → K) (water : hold = .Floats → 0 < high ∧ 0 < value) :
    match hold.meets value toward high per fourth kept with
    | .shape sh _ => ((sh.now n μ o).admits 1 h r a e ↔ hold.says value toward high fourth (h 0) (r 0) (a 0) (e 0))
    | .until height sh _ => hold = .Sticks ∧ height = value ∧
        ((sh.now n μ o).admits 1 h r a e ↔ hold.says value toward high fourth (h 0) (r 0) (a 0) (e 0))
    | .worst _ _ => False
    | .begins => hold = .Starts := by
  cases hold with
  | Film =>
    simp only [StudyHold.meets, StudyHold.says, oneShape_admits, One.linear]
    constructor <;> intro x <;> rw [x] <;> grind
  | Radiates => simp only [StudyHold.meets, StudyHold.says, oneShape_admits]
  | Floats =>
    obtain ⟨hh, hv⟩ := water rfl
    simp only [StudyHold.meets, StudyHold.says, oneShape_admits, One.afloat, One.upTo]
    rw [afloat_answer hh hv]
  | Sticks => simp only [StudyHold.meets, StudyHold.says, sets1, Shape.now, Signal.now, Law.admits, all_one, true_and]
  | Starts => simp only [StudyHold.meets]
  | Weighs => simp only [StudyHold.meets, StudyHold.says, Shape.now, Law.admits, all_one]
  | Fades =>
    simp only [StudyHold.meets, StudyHold.says, oneShape_admits, One.linear]
    constructor <;> intro x <;> rw [x] <;> grind
  | Open =>
    simp only [StudyHold.meets, StudyHold.says, gives1, Shape.now, Signal.now, Law.admits, all_one]
    constructor <;> intro x <;> grind
  | Fixed => simp only [StudyHold.meets, StudyHold.says, sets1, Shape.now, Signal.now, Law.admits, all_one]
  | Slides => simp only [StudyHold.meets, StudyHold.says, sets1, Shape.now, Signal.now, Law.admits, all_one]
  | Temperature => simp only [StudyHold.meets, StudyHold.says, sets1, Shape.now, Signal.now, Law.admits, all_one]
  | Voltage => simp only [StudyHold.meets, StudyHold.says, sets1, Shape.now, Signal.now, Law.admits, all_one]
  | Value => simp only [StudyHold.meets, StudyHold.says, sets1, Shape.now, Signal.now, Law.admits, all_one]

/-- **A place that radiates makes no energy,** when the energy it is given has the slope that it answers with. The
fourth power itself has this only from nothing upward (`radiating_is_unsound_below_nothing`), so the curve that is
handed over continues it below nothing so that it keeps rising. -/
theorem radiates_sound {value toward : K} {fourth kept : K → K} (hv : 0 ≤ value)
    (bowed : ∀ x y, kept x + (fourth x - fourth toward) * (y - x) ≤ kept y) :
    (One.mk (fun x => value * kept x) (fun x => value * (fourth x - fourth toward))
      (fun x _ => value * (fourth x - fourth toward))).Sound := by
  refine ⟨fun x y => ?_, fun h r => by grind⟩
  have := mul_nonneg hv (show 0 ≤ kept y - (kept x + (fourth x - fourth toward) * (y - x)) by grind [bowed x y])
  simp only
  grind

/-- **A tone fades as its share says.** Let `m` be the mass of a tone, `k` its stiffness and `critical` the damping whose square is
`4 * k * m`. With a smaller share of it no speed of dying away is an answer, so the tone swings. With all of it one is, and
the tone comes back without a swing. -/
theorem fades_swings {m k critical share : K} (hm : 0 < m) (hk : 0 < k) (is : critical * critical = 4 * k * m) :
    (0 ≤ share → share < 1 → ∀ z, m * (z * z) + share * critical * z + k ≠ 0) ∧
      m * (-(critical / (2 * m)) * -(critical / (2 * m))) + 1 * critical * -(critical / (2 * m)) + k = 0 := by
  have km := OrderedRing.mul_pos hk hm
  constructor
  · intro low less z no
    have whole := square_nonneg (2 * m * z + share * critical)
    have same : (2 * m * z + share * critical) * (2 * m * z + share * critical) = (share * share - 1) * (4 * (k * m)) := by
      have : 4 * m * (m * (z * z) + share * critical * z + k) = 0 := by rw [no]; grind
      grind
    have small := OrderedRing.mul_pos (show 0 < 1 - share by grind) (show 0 < 1 + share by grind)
    have := OrderedRing.mul_pos small (show 0 < 4 * (k * m) by grind)
    grind
  · have half : 2 * m * (critical / (2 * m)) = critical := by grind
    generalize critical / (2 * m) = z at half
    have : 4 * m * (m * (z * z) - critical * z + k) = 0 := by grind
    grind

/-- **How fast something lands** that falls from rest for the time `t` through `height`, where `g` is how much it speeds up. -/
theorem fall_speed {g t height speed : K} (far : height = g * (t * t) / 2) (fast : speed = g * t) :
    speed * speed = 2 * g * height := by grind

/-- What each cause says, directly. `t` is the time, `far` how far the place is from the axis of a spin, and `ground` how what
holds a part goes, which `shaken_course`, `knock_course` and `stopped_course` in `mathlib/RealLaws.lean` prove for the sines. -/
def StudyCause.says (amount times share far t : K) (ground : Ground K → Course K) (wave : Wave K → Course K) :
    StudyCause → (h r a e : K) → Prop
  | .Spin, _, _, _, e => e = -(amount * far)
  | .Stream, h, r, a, _ => h = amount * t ∧ r = amount ∧ a = 0
  | .Shake, h, r, a, _ | .Sweep, h, r, a, _ =>
      let c := ground (.ToAndFro amount times); h = c.sum t ∧ r = c.value t ∧ a = c.slope t
  | .Knock, h, r, a, _ => let c := ground (.Knocked amount times); h = c.sum t ∧ r = c.value t ∧ a = c.slope t
  | .Fall, h, r, a, _ => let c := ground (.Stopped amount times); h = c.sum t ∧ r = c.value t ∧ a = c.slope t
  | .Pulses, h, r, a, _ =>
      let c := wave (pulses amount times share); h = c.sum t ∧ r = c.value t ∧ a = c.slope t
  | .Alternates, h, r, a, _ => let c := wave (alternates amount times); h = c.sum t ∧ r = c.value t ∧ a = c.slope t
  | .Push, _, _, _, e | .Pressure, _, _, _, e | .Twist, _, _, _, e | .Gravity, _, _, _, e | .Warmth, _, _, _, e
  | .Amperes, _, _, _, e | .Magnet, _, _, _, e | .Source, _, _, _, e => e = -amount

/-- **Each cause is what it says:** an effort from outside, or for a stream and for what shakes a part a motion from
outside. A sweep is the shake at every number of times a second. -/
theorem cause_means (cause : StudyCause) (amount times share : K) (far : M K) (ground : Ground K → Course K)
    (wave : Wave K → Course K) (n : Nat) (μ : Moment K Prim) (o : Outside K) (h r a e : Nat → K) :
    match cause.meets amount times share far ground wave with
    | .until _ _ _ => False
    | .shape sh _ =>
        ((sh.now n μ o).admits 1 h r a e ↔
          cause.says amount times share (far.val μ.see) o.time ground wave (h 0) (r 0) (a 0) (e 0))
    | .worst sh _ => cause = .Sweep ∧ ∀ hertz,
        (((sh hertz).now n μ o).admits 1 h r a e ↔
          cause.says amount hertz share (far.val μ.see) o.time ground wave (h 0) (r 0) (a 0) (e 0))
    | .begins => False := by
  cases cause <;>
    simp [StudyCause.meets, StudyCause.says, follows, sets1, gives1, Shape.now, Signal.now, Law.admits]

/-- **What feeds a pin.** With the ground at nought, a pin that is kept at a voltage, switched or swung has that voltage, and the
effort of the source is free. A source of current takes away from the pin's balance just what it sends in, so that the board
draws as much there. -/
theorem pin_means {pin n : Nat} (id : Nat) (at0 : 0 < pin) (hp : pin < n) (wave : Wave K → Course K) (bent : K → K → K → K)
    (o : Outside K) {q v acc : Nat → K} {eff : Nat → Nat → K} (none : q 0 = 0 ∧ v 0 = 0 ∧ acc 0 = 0) (w : Wave K) :
    (∀ p ∈ (Is.Volts w).parts id ((Is.Volts w).fed pin).1 ((Is.Volts w).fed pin).2 wave bent,
      ((p.now n (at_ q v acc eff) o).Kept n (at_ q v acc eff) ↔
        q pin = (wave w).sum o.time ∧ v pin = (wave w).value o.time ∧ acc pin = (wave w).slope o.time)) ∧
    ∀ p ∈ (Is.Amps w).parts id ((Is.Amps w).fed pin).1 ((Is.Amps w).fed pin).2 wave bent,
      (p.now n (at_ q v acc eff) o).Kept n (at_ q v acc eff) →
        (p.now n (at_ q v acc eff) o).push (at_ q v acc eff) pin = -(wave w).value o.time := by
  obtain ⟨q0, v0, a0⟩ := none
  have pick : ∀ x : Nat → K, x 0 = 0 → sum n (fun i => ((if i = pin then 1 else 0) + -1 * (if i = 0 then 1 else 0)) * x i) = x pin := by
    intro x x0
    rw [← sum_pick hp x]
    refine sum_same fun i _ => ?_
    by_cases z : i = 0
    · subst z; rw [x0]; grind
    · simp only [z, ite_false]; grind
  constructor
  · intro p mem
    simp only [Is.parts, Is.fed, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    have rate := pick v v0
    have gain := pick acc a0
    simp [Element.Kept, Element.off, at_, Part.now, one, sets1, Shape.now, Signal.now, Law.admits, Element.Bears,
      Element.h, Element.r, Element.a, across, less, Measure.val, Measure.rate, Measure.gain, Measure.row, Measure.drift, plain, q0]
    grind
  · intro p mem kept
    simp only [Is.parts, Is.fed, List.mem_cons, List.not_mem_nil, or_false] at mem
    subst mem
    have far : ¬ pin = 0 := by omega
    simp [Element.Kept, Element.off, at_, Part.now, one, gives1, Shape.now, Signal.now, Law.admits, Element.Bears,
      Element.e] at kept
    simp [Element.push, Part.now, one, at_, Element.e, across, less, Measure.row, plain, sum, far, kept]
    grind

/-- **What a study does to a pin** is one of these two, and a voltage is the one that `StudyCause.meets` has. -/
theorem pinned_means (amount times share : K) (far : M K) (ground : Ground K → Course K) (wave : Wave K → Course K) :
    (∀ (hold : StudyHold) (is : Is K), hold.pinned amount = some is ↔ hold = .Voltage ∧ is = .Volts (.Steady amount)) ∧
    ∀ (cause : StudyCause) (is : Is K), cause.pinned amount times share = some is →
      (cause = .Amperes ∧ is = .Amps (.Steady amount)) ∨
      ((cause = .Pulses ∨ cause = .Alternates) ∧ ∃ w, is = .Volts w ∧
        cause.meets amount times share far ground wave = .shape (follows (wave w)) 1) := by
  constructor
  · intro hold is; cases hold <;> simp [StudyHold.pinned, eq_comm]
  · intro cause is said
    cases cause <;> simp only [StudyCause.pinned, reduceCtorEq, Option.some.injEq] at said <;> subst said
    · exact .inl ⟨rfl, rfl⟩
    · exact .inr ⟨.inl rfl, _, rfl, rfl⟩
    · exact .inr ⟨.inr rfl, _, rfl, rfl⟩

/-- **The three lists of a problem on a grid are a value that is set, an effort that is given and a linear law.** -/
theorem grid_means (id field node way n : Nat) (value pull toward : K) (μ : Moment K Prim) (o : Outside K)
    (h r a e : Nat → K) :
    (((gridHeld id field node way value).shape.now n μ o).admits 1 h r a e ↔ h 0 = value ∧ r 0 = 0 ∧ a 0 = 0) ∧
    (((gridLoad id field node way value).shape.now n μ o).admits 1 h r a e ↔ e 0 = -value) ∧
    (((gridFilm id field node way pull toward).shape.now n μ o).admits 1 h r a e ↔ e 0 = pull * (h 0 - toward)) := by
  refine ⟨?_, ?_, ?_⟩
  · simp only [gridHeld, one, sets1, Shape.now, Signal.now, Law.admits, all_one]
  · simp only [gridLoad, one, gives1, Shape.now, Signal.now, Law.admits, all_one]
  · simp only [gridFilm, one, oneShape_admits, One.linear]; constructor <;> intro x <;> rw [x] <;> grind

/-! ## Flow, and what is laid down later -/

/-- **What a flow carries along makes and loses no energy.** The part of a flow that passes, with a table of
signals that changes its sign when turned over at this moment, takes up no power in all. -/
theorem flow_means (id field cell k : Nat) (node : Nat → Nat × Nat) (density thick : K)
    (along : Nat → Nat → Signal K Prim) (n : Nat) (μ : Moment K Prim) (o : Outside K)
    (skew : ∀ i j, i < k → j < k → (along i j).now n μ o = -(along j i).now n μ o) (h r a e : Nat → K)
    (ok : ((Shape.passes along : Shape K Prim).now n μ o).admits k h r a e) :
    dot k e r = 0 ∧
    (lock (id + 2) (.plus (.prim (.slope field cell 0)) (.plus (.prim (.slope field cell 1)) (.prim (.slope field cell 2)))) : P K)
      ∈ flowing id field cell k node density thick along :=
  ⟨passes_is_neutral (w := fun j i => (along j i).now n μ o) skew ok, by
    simp only [flowing, List.mem_cons, List.not_mem_nil, or_false, true_or, or_true]⟩

/-- **What is laid down at a time is not there before, and is there from then on.** Before its time a model with the
cell means exactly what it means without it. From its time on every part of the cell has begun. -/
theorem laid_means (time : K) (cell others : List (P K)) (n : Nat) (o : Outside K) (μ : Moment K Prim)
    (stays : ∀ p ∈ cell, p.ends = none) :
    (o.time < time → (Holds n (laid time cell ++ others) o μ ↔ Holds n others o μ)) ∧
    (time ≤ o.time → ∀ p ∈ laid time cell, p.here o.time = true) := by
  refine ⟨fun before => ?_, fun after p m => ?_⟩
  · clear stays
    induction cell with
    | nil => exact Iff.rfl
    | cons c cs ih =>
      have : laid time (c :: cs) ++ others = { c with begins := some time } :: (laid time cs ++ others) := rfl
      rw [this, not_begun_is_absent (b := time) rfl before]
      exact ih
  · simp only [laid, List.mem_map] at m
    obtain ⟨q, qm, rfl⟩ := m
    simp only [Part.here, stays q qm, after, decide_true, Bool.and_true]

/-- **What holds until a time is there before it, and is gone from then on.** -/
theorem holdsUntil_means (time : K) (bed others : List (P K)) (n : Nat) (o : Outside K) (μ : Moment K Prim)
    (first : ∀ p ∈ bed, p.begins = none) :
    (time ≤ o.time → (Holds n (holdsUntil time bed ++ others) o μ ↔ Holds n others o μ)) ∧
    (o.time < time → ∀ p ∈ holdsUntil time bed, p.here o.time = true) := by
  refine ⟨fun after => ?_, fun before p m => ?_⟩
  · clear first
    induction bed with
    | nil => exact Iff.rfl
    | cons c cs ih =>
      have : holdsUntil time (c :: cs) ++ others = { c with ends := some time } :: (holdsUntil time cs ++ others) := rfl
      rw [this, ended_is_absent (e := time) rfl after]
      exact ih
  · simp only [holdsUntil, List.mem_map] at m
    obtain ⟨q, qm, rfl⟩ := m
    simp only [Part.here, first q qm, before, decide_true, Bool.and_true]

#print axioms Phys.nothing_val
#print axioms Phys.route_means
#print axioms Phys.band_means
#print axioms Phys.tendon_means
#print axioms Phys.bollard_holds
#print axioms Phys.guide_means
#print axioms Phys.pull_means
#print axioms Phys.muscle_means
#print axioms Phys.muscle_follows
#print axioms Phys.muscle_rest_sound
#print axioms Phys.hand_means
#print axioms Phys.cannot_move_is_same
#print axioms Phys.cannot_move_is_still
#print axioms Phys.joined_is_still
#print axioms Phys.at_end_stops
#print axioms Phys.linear_means
#print axioms Phys.mixed_val
#print axioms Phys.soft_means
#print axioms Phys.alike_means
#print axioms Phys.dents_mean
#print axioms Phys.pressure_spares
#print axioms Phys.contact_means
#print axioms Phys.slip_means
#print axioms Phys.touching_means
#print axioms Phys.no_point_is_nothing
#print axioms Phys.circuit_means
#print axioms Phys.motor_both_ways
#print axioms Phys.afloat_answer
#print axioms Phys.hold_means
#print axioms Phys.radiates_sound
#print axioms Phys.fades_swings
#print axioms Phys.fall_speed
#print axioms Phys.cause_means
#print axioms Phys.pin_means
#print axioms Phys.pinned_means
#print axioms Phys.grid_means
#print axioms Phys.flow_means
#print axioms Phys.laid_means
#print axioms Phys.holdsUntil_means
end Phys
