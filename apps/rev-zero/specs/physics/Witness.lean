import Words
/-!
# Worked models, and the edges of the class

Small models written out in full, so that every structure of this folder is seen to have something in it, and so
that the everyday meanings that take more than one part are shown to come out of the parts. Then the edges: what
stops being true when a condition is left out, and what the program does today.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

theorem rate0 (n : Nat) (q v : Nat → K) (hn : 0 < n) : (Measure.prim (Prim.own 0) : M K).rate n (plain q) v = v 0 :=
  rate_own n q v hn

/-- **Two parts in a row give way as one thing that yields.** A law that responds on the difference between a
measure and a coordinate inside, and a law that rubs on that coordinate: seen from outside, the effort is the
stiffness times the part of the measure that has not given way, it is never beyond the effort of yielding, and the
coordinate inside moves only at that effort and only the way the effort points. -/
theorem series_is_yield {k most u : K} (hm : 0 ≤ most) {q v acc : Nat → K} {eff : Nat → Nat → K}
    (s : Solves 2 [Element.one 0 (less (.prim (.own 0)) (.prim (.own 1))) (One.linear k 0 0).law,
                   Element.one 1 (.prim (.own 1)) (.rubs most),
                   Element.one 2 (.prim (.own 0)) (.gives (fun _ => u))] (at_ q v acc eff)) :
    u = k * (q 0 - q 1) ∧ -most ≤ u ∧ u ≤ most ∧ u * v 1 = most * size (v 1) := by
  obtain ⟨kept, cancel⟩ := s
  have a := kept _ (List.mem_cons_self)
  have b := kept _ (List.mem_cons_of_mem _ List.mem_cons_self)
  have c := kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self))
  have p0 := cancel 0 (by omega)
  have p1 := cancel 1 (by omega)
  simp only [Element.Kept, Element.off, at_, Element.one, Bool.false_eq_true, ite_false] at a b c
  have a' := (one_admits _ _ _ _ _).1 a.1
  have b' := (rubs_one hm _ _ _ _).1 b.1
  have c' := c.1 0 (by omega)
  simp [push, total, Element.push, Element.one, at_, Element.e, Measure.row, plain, less, sum] at p0 p1
  simp [One.linear, Element.h, Element.e, less, Measure.val, plain] at a'
  simp only [Element.e, Element.r] at b' c'
  rw [rate_own 2 q v (by omega)] at b'
  obtain ⟨b1, b2, b3, _⟩ := b'
  have e0 : eff 0 0 = u := by grind
  have e1 : eff 1 0 = u := by grind
  rw [e1] at b1 b2 b3
  exact ⟨by grind, b1, b2, b3⟩

/-- **What follows another trades effort for way.** One coordinate is tied to `ratio` times another. To hold an
effort `u0` given at the first, `-(ratio * u0)` must be given at the second; the first moves `ratio` times as fast as
the second; and the two efforts together do no work. This is a gear, a lever and a tackle. -/
theorem follow_trades {ratio u0 u1 : K} {q v acc : Nat → K} {eff : Nat → Nat → K}
    (s : Solves 2 [Element.one 0 (less (.prim (.own 0)) (.times ratio (.prim (.own 1)))) (.bounds (some 0) (some 0)),
                   Element.one 1 (.prim (.own 0)) (.gives (fun _ => u0)),
                   Element.one 2 (.prim (.own 1)) (.gives (fun _ => u1))] (at_ q v acc eff)) :
    u1 = -(ratio * u0) ∧ v 0 = ratio * v 1 ∧ u0 * v 0 + u1 * v 1 = 0 := by
  obtain ⟨kept, cancel⟩ := s
  have a := kept _ (List.mem_cons_self)
  have b := kept _ (List.mem_cons_of_mem _ List.mem_cons_self)
  have c := kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self))
  have p0 := cancel 0 (by omega)
  have p1 := cancel 1 (by omega)
  simp only [Element.Kept, Element.off, at_, Element.one, Bool.false_eq_true, ite_false] at a b c
  have a' := lock_means (a.1 0 (by omega))
  have b' := b.1 0 (by omega)
  have c' := c.1 0 (by omega)
  simp [push, total, Element.push, Element.one, at_, Element.e, Measure.row, plain, less, sum] at p0 p1
  simp [Element.r, Element.e, Measure.rate, Measure.row, plain, less, sum] at a' b' c'
  have trade : u1 = -(ratio * u0) := by grind
  have speed : v 0 = ratio * v 1 := by grind
  refine ⟨trade, speed, ?_⟩
  rw [trade, speed]
  grind

/-- **A coordinate that only resists follows what it is given.** With a law that resists by the rate itself and an
effort `w` from outside, the coordinate changes at the rate `w`. This is how a model holds a number that has its own
course over time: how awake a muscle is, or the state of a controller. -/
theorem state_follows {w : K} {q v acc : Nat → K} {eff : Nat → Nat → K}
    (s : Solves 1 [Element.one 0 (.prim (.own 0)) (One.resists (fun r => r)).law,
                   Element.one 1 (.prim (.own 0)) (.gives (fun _ => w))] (at_ q v acc eff)) : v 0 = w := by
  obtain ⟨kept, cancel⟩ := s
  have a := kept _ (List.mem_cons_self)
  have b := kept _ (List.mem_cons_of_mem _ List.mem_cons_self)
  have p0 := cancel 0 (by omega)
  simp only [Element.Kept, Element.off, at_, Element.one, Bool.false_eq_true, ite_false] at a b
  have a' := (one_admits _ _ _ _ _).1 a.1
  have b' := b.1 0 (by omega)
  simp [push, total, Element.push, Element.one, at_, Element.e, Measure.row, plain, sum] at p0
  simp only [One.resists, Element.r, Element.e] at a' b'
  rw [rate_own 1 q v (by omega)] at a'
  grind

/-- **What rests on a bound is held by exactly its weight.** A thing that carries `m`, a bound below it and a weight
`w` on it, at the bound and at rest: it does not begin to move, and the bound pushes with `w`. -/
theorem rests_on_bound {m w : K} (hm : 0 < m) (hw : 0 < w) {q v acc : Nat → K} {eff : Nat → Nat → K} (down : q 0 = 0)
    (still : v 0 = 0)
    (s : Solves 1 [Element.one 0 (.prim (.own 0)) (.carries m), Element.one 1 (.prim (.own 0)) (.bounds (some 0) none),
                   Element.one 2 (.prim (.own 0)) (.gives (fun _ => -w))] (at_ q v acc eff)) :
    acc 0 = 0 ∧ eff 1 0 = -w := by
  obtain ⟨kept, cancel⟩ := s
  have a := kept _ (List.mem_cons_self)
  have b := kept _ (List.mem_cons_of_mem _ List.mem_cons_self)
  have c := kept _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self))
  have p0 := cancel 0 (by omega)
  simp only [Element.Kept, Element.off, at_, Element.one, Bool.false_eq_true, ite_false] at a b c
  have a' := a.1 0 (by omega)
  have b' := b.1 0 (by omega)
  have c' := c.1 0 (by omega)
  simp [push, total, Element.push, Element.one, at_, Element.e, Measure.row, plain, sum] at p0
  have gain : (Measure.prim (Prim.own 0) : M K).gain 1 (plain q) acc = acc 0 := by
    simp [Measure.gain, Measure.row, Measure.drift, plain, sum]
    grind
  simp only [Element.h, Element.r, Element.a, Element.e, Measure.val, plain] at a' b' c'
  rw [rate_own 1 q v (by omega)] at b'
  rw [gain] at a' b'
  obtain ⟨lo, _, push, _, _, rest⟩ := b'
  have at0 := (lo 0 rfl).2 down
  have up : 0 ≤ acc 0 := at0.2 still
  have neg : eff 1 0 ≤ 0 := push (fun y hy => nomatch hy)
  have work : eff 1 0 * acc 0 = 0 := rest still
  have zero : acc 0 = 0 := by
    apply Classical.byContradiction
    intro no
    have e1 := cancel_right work no
    have := OrderedRing.mul_pos hm (show (0 : K) < acc 0 by grind)
    grind
  exact ⟨zero, by rw [zero] at a'; grind⟩

/-! ## Models over the rational numbers, solved -/

def model1 : List (Element Rat Prim) :=
  [Element.one 0 (.prim (.own 0)) (.carries 2), Element.one 1 (.prim (.own 0)) (One.linear 3 0 1).law,
   Element.one 2 (.prim (.own 0)) (.gives (fun _ => 5))]

def now1 : Moment Rat Prim :=
  at_ (fun _ => 1) (fun _ => 1) (fun _ => 1 / 2) (fun id _ => if id = 0 then 1 else if id = 1 then 4 else -5)

/-- **There is a model and a moment at which it is solved.** It carries 2, responds with the stiffness 3 and the
resistance 1, and is given 5. -/
theorem a_model_is_solved : Solves 1 model1 now1 := by
  refine ⟨fun el m => ?_, fun i hi => ?_⟩
  · simp only [model1, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl | rfl <;>
      simp [Element.Kept, Element.off, now1, at_, Element.one, Element.h, Element.r, Element.a, Element.e, Element.Bears, Law.admits,
        One.law, One.linear, Measure.val, Measure.rate, Measure.gain, Measure.row, Measure.drift, plain, sum] <;> grind
  · have : i = 0 := by omega
    subst this
    simp [push, total, Element.push, model1, now1, at_, Element.one, Element.e, Measure.row, plain, sum]
    grind

theorem its_laws_are_sound : ∀ el ∈ model1, el.law.Sound el.k := by
  intro el m
  simp only [model1, List.mem_cons, List.not_mem_nil, or_false] at m
  rcases m with rfl | rfl | rfl
  · simp only [Element.one, Law.Sound]; grind
  · exact one_sound (linear_sound (by grind) (by grind))
  · exact True.intro

/-- A thing that carries 1 in two directions, and a law that passes between the two. -/
def model2 : List (Element Rat Prim) :=
  [{ id := 0, k := 2, measure := fun j => .prim (.own j), law := .carries 1 },
   { id := 1, k := 2, measure := fun j => .prim (.own j), law := .passes (fun j i => if j = 0 ∧ i = 1 then 1 else if j = 1 ∧ i = 0 then -1 else 0) }]

def now2 : Moment Rat Prim :=
  at_ (fun _ => 0) (fun i => if i = 0 then 1 else 0) (fun i => if i = 1 then 1 else 0)
    (fun id j => if id = 0 then (if j = 1 then 1 else 0) else (if j = 1 then -1 else 0))

/-- **A law that passes turns a motion and keeps its energy.** The model is solved at a moment at which it moves one
way and speeds up the other way, and the energy it keeps does not change. Written as two efforts from outside, the
same motion would count as power brought in and taken out, which it is not. -/
theorem passing_turns_and_keeps : Solves 2 model2 now2 ∧ total model2 (fun el => el.keeps 2 now2) = 0 ∧
    (∀ el ∈ model2, el.law.Sound el.k) := by
  refine ⟨⟨fun el m => ?_, fun i hi => ?_⟩, ?_, fun el m => ?_⟩
  · simp only [model2, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl
    · refine ⟨fun j hj => ?_, True.intro⟩
      have hj2 : j < 2 := hj
      have : j = 0 ∨ j = 1 := by omega
      rcases this with rfl | rfl <;>
        simp [now2, at_, Element.a, Element.e, Measure.gain, Measure.row, Measure.drift, plain, sum] <;> grind
    · refine ⟨fun j hj => ?_, True.intro⟩
      have hj2 : j < 2 := hj
      have : j = 0 ∨ j = 1 := by omega
      rcases this with rfl | rfl <;>
        simp [now2, at_, Element.r, Element.e, Measure.rate, Measure.row, plain, sum] <;> grind
  · have : i = 0 ∨ i = 1 := by omega
    rcases this with rfl | rfl <;>
      simp [push, total, Element.push, model2, now2, at_, Element.e, Measure.row, plain, sum] <;> grind
  · simp [total, model2, Element.keeps, Element.off, now2, at_, Law.keeps, dot, Element.r, Element.a, Measure.rate, Measure.gain,
      Measure.row, Measure.drift, plain, sum]
    grind
  · simp only [model2, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl
    · simp only [Law.Sound]; grind
    · intro i j hi hj
      have hi2 : i < 2 := hi
      have hj2 : j < 2 := hj
      have hi' : i = 0 ∨ i = 1 := by omega
      have hj' : j = 0 ∨ j = 1 := by omega
      rcases hi' with rfl | rfl <;> rcases hj' with rfl | rfl <;> simp

/-- **A thing slides two ways at once and is rubbed along its motion.** At the rates 3 and 4 a law that rubs with at
most 5 is answered by the efforts 3 and 4, and by no efforts that work less against the motion. -/
theorem slides_in_a_plane :
    (Law.rubs (5 : Rat)).admits 2 (fun _ => 0) (fun j => if j = 0 then 3 else 4) (fun _ => 0) (fun j => if j = 0 then 3 else 4) := by
  simp [Law.admits, dot, sum]
  refine ⟨by grind, by grind, by grind, fun z => ?_⟩
  have := z 0 (by omega)
  simp at this

/-! ## The edges -/

/-- **With something from outside, energy can grow.** The first model has only well formed laws, and its energy
grows at this moment. So "no energy from nothing" needs its condition that nothing comes from outside. -/
theorem outside_can_raise : 0 < total model1 (fun el => el.keeps 1 now1) := by
  simp [total, model1, Element.keeps, Element.off, now1, at_, Element.one, Law.keeps, One.law, One.linear, dot, Element.h, Element.r,
    Element.a, Measure.val, Measure.rate, Measure.gain, Measure.row, Measure.drift, plain, sum]
  grind

/-- **A law that radiates is not well formed below nothing.** The effort at rest is the fourth power of the value
less one, and the energy is what that adds up to. Between the values `-1` and `0` the energy is not above its own
slope. So a law that radiates is well formed only where its value is a temperature counted from the coldest there
is. -/
theorem radiating_is_unsound_below_nothing :
    ¬ (One.mk (fun x : Rat => x * x * x * x * x / 5 - x) (fun x => x * x * x * x - 1)
        (fun x _ => x * x * x * x - 1)).Sound := by
  intro s
  have := s.1 (-1) 0
  simp only at this
  grind

/-- **A law that gives back more than it took is not well formed.** A resistance below nothing helps the motion. -/
theorem helping_is_unsound : ¬ (One.resists (fun r : Rat => -r)).Sound := by
  intro s
  have := s.2 0 1
  simp only [One.resists] at this
  grind

/-- **A table that does not change its sign when turned over makes power.** So a law that passes needs its
condition. -/
theorem passing_needs_its_sign :
    ∃ e r : Nat → Rat, (Law.passes (fun _ _ => (1 : Rat))).admits 1 (fun _ => 0) r (fun _ => 0) e ∧ 0 < dot 1 e r := by
  refine ⟨fun _ => 1, fun _ => 1, fun j hj => ?_, ?_⟩ <;> simp [sum, dot] <;> grind

/-! ## What the writer for one solver takes of a drive

MuJoCo has two forms for a drive: the joint's own spring, which can stay bent, and a motor, which has a greatest force
and a speed. The writer once put every drive that yields into the first form, where the other two numbers were lost
without a word. Now it takes a drive whole or refuses it. This is `Drive::form` of `core/src/world/drive.rs`; the program
itself is checked for every number by Kani in `core/proofs/src/drive_proofs.rs`. -/

/-- The six numbers of a drive as the writer sees them. -/
structure Said where
  stiffness : Rat
  damping : Rat
  target : Rat
  speed : Rat
  most : Option Rat
  yields : Option Rat
deriving DecidableEq

/-- The two forms, each with the numbers that it can carry. -/
inductive InForm
  | spring (stiffness damping target : Rat) (yields : Option Rat)
  | motor (stiffness damping target speed : Rat) (most : Option Rat)

/-- The drive that a form is. -/
def InForm.is : InForm → Said
  | .spring k d x y => ⟨k, d, x, 0, none, y⟩
  | .motor k d x s m => ⟨k, d, x, s, m, none⟩

/-- What the writer does: `none` is a refusal. -/
def written (d : Said) : Option InForm :=
  if d.yields.isSome && (d.most.isSome || d.speed != 0) then none
  else if d.most.isSome || d.speed != 0 then some (.motor d.stiffness d.damping d.target d.speed d.most)
  else some (.spring d.stiffness d.damping d.target d.yields)

/-- **What is written is the whole drive.** -/
theorem written_drops_nothing (d : Said) (w : InForm) (is : written d = some w) : w.is = d := by
  obtain ⟨k, c, x, s, m, y⟩ := d
  cases m <;> cases y <;> by_cases h : s = 0 <;> simp_all [written] <;> subst is <;> simp [InForm.is]

/-- **Only what neither form can carry is refused.** -/
theorem refused_has_no_form (d : Said) (is : written d = none) (w : InForm) : w.is ≠ d := by
  rintro rfl
  cases w with
  | spring k c x y => simp [InForm.is, written] at is
  | motor k c x s m => cases m <;> by_cases h : s = 0 <;> simp [InForm.is, written, h] at is

/-- **And there is such a drive:** one that stays bent and has a greatest force. -/
theorem some_are_refused : written ⟨1, 0, 0, 0, some 2, some 1⟩ = none := by decide

#print axioms Phys.rate0
#print axioms Phys.series_is_yield
#print axioms Phys.follow_trades
#print axioms Phys.state_follows
#print axioms Phys.rests_on_bound
#print axioms Phys.a_model_is_solved
#print axioms Phys.its_laws_are_sound
#print axioms Phys.passing_turns_and_keeps
#print axioms Phys.slides_in_a_plane
#print axioms Phys.outside_can_raise
#print axioms Phys.radiating_is_unsound_below_nothing
#print axioms Phys.helping_is_unsound
#print axioms Phys.passing_needs_its_sign
#print axioms Phys.written_drops_nothing
#print axioms Phys.refused_has_no_form
#print axioms Phys.some_are_refused
end Phys
