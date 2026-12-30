import Features
import Volume
import Cases
/-! For units, rules, targets and each kind of setting: a true case that is accepted, and beside it a false
one with proof that it is false. Core Lean only. -/
namespace Geo
open Lean Grind Field.NormNum
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## Units. Setting 0 is a length, setting 1 an angle, setting 2 a density. -/
def dims : Nat → Dim | 0 => {l := 1} | 1 => {a := 1} | _ => {l := -3, m := 1}
theorem weight_is_mass : (F.mul (.par 2) (.mul (.par 0) (.mul (.par 0) (.par 0)))).typ dims = some {m := 1} := by decide
/-- Why it is refused: `mixed_depends_on_units`. -/
theorem length_and_angle : (F.add (.par 0) (.par 1)).typ dims = none := by decide
theorem area_is_no_length : (F.mul (.par 0) (.par 0)).typ dims ≠ some {l := 1} := by decide

/-! ## Rules and ranges. Setting 0 is a bolt, 2 to 8. Setting 1 is an ear. The bolt stays 4 under the ear. -/
def bolt : F := .par 0
def ear : F := .par 1
def num (q : Rat) : F := .lit q {}
def wide : Env := #[⟨2, 8, false⟩, ⟨6, 12, false⟩]
def slim : Env := #[⟨2, 8, false⟩, ⟨5, 12, false⟩]
def rule : List Rule := [(.add bolt (num 4), ear)]
theorem bolt_under_8 : (Rel.mk .le bolt (num 8)).check rule .leaf wide = true := by decide +kernel
theorem bolt_not_under_7 : ∃ p : Nat → K, wide.has p ∧ (∀ u ∈ rule, Rule.ok u p) ∧ ¬ (Rel.mk .le bolt (num 7)).true p :=
  refute_sound rule _ wide #[8, 12] (by decide +kernel)
/-- However the ear is set, a bolt is left. -/
theorem bolt_has_room : (Wit.leaf (num 2)).check rule 0 wide wide = true := by decide +kernel
theorem bolt_has_none : ¬ Roomy K rule 0 slim := stuck_sound rule 0 slim #[2, 5] .leaf (by decide +kernel)
/-- With the ear at 10 the bolt goes from 2 to 6. -/
theorem bolt_to_6 : narrowed rule 0 wide #[2, 10] 2 6 (mkRat 1 100) = true := by decide +kernel
theorem bolt_not_to_7 (step : Rat) : ¬ Narrowed K rule 0 wide #[2, 10] 2 7 step := fun h => by
  have := h.inside (ofRat 7) (rat_le (by decide +kernel)) (by grind) _ (List.mem_singleton.2 rfl)
  have e : (ofRat (7 + 4) : K) = ofRat 7 + ofRat 4 := ofRat_add 7 4
  have l := rat_lt (K := K) (show (10 : Rat) < 7 + 4 by decide +kernel)
  simp only [Rule.ok, F.eval, bolt, ear, num, put, pointOf] at this
  simp at this; grind

/-! ## Targets. Three times a setting, and its square. -/
def thrice : Target := ⟨.mul (num 3) (.par 0), 10, 0⟩
def answer : Answer := ⟨false, mkRat 333 100, mkRat 334 100, 3, .leaf, .leaf, .leaf, .leaf, .leaf, mkRat 1 10⟩
theorem ten_is_met : thrice.check answer #[⟨1, 5, false⟩] = true := by decide +kernel
theorem twenty_is_out_of_reach : (Target.mk (.mul (num 3) (.par 0)) 20 0).never false .leaf #[⟨1, 5, false⟩] = true := by decide +kernel
def square : Target := ⟨.mul (.par 0) (.par 0), 1, 0⟩
/-- Two settings give the square 1, so no answer may call itself the only one. -/
theorem two_answers (a : Answer) : ¬ square.Answered a #[⟨-2, 2, false⟩] K := fun h => by
  have go : ∀ q : Rat, -2 ≤ q → q ≤ 2 → Env.has #[⟨-2, 2, false⟩] (put (fun _ => (0 : K)) 0 (ofRat q)) := by
    intro q l u i
    match i with
    | 0 => exact ⟨⟨rat_le l, rat_le u⟩, by simp [Env.at]⟩
    | i + 1 =>
      have z := rat_zero (K := K)
      exact ⟨⟨by simp [Env.at, put, z], by simp [Env.at, put, z]⟩, by simp [Env.at]⟩
  have m : (ofRat (-1) : K) = - ofRat 1 := ofRat_neg 1
  have o := rat_one (K := K)
  have := h.one (fun _ => 0) (ofRat 1) (ofRat (-1)) (go 1 (by decide +kernel) (by decide +kernel)) (go (-1) (by decide +kernel) (by decide +kernel))
    (by simp only [square, F.eval, put_same]; grind) (by simp only [square, F.eval, put_same]; grind)
  have := OrderedRing.zero_lt_one (R := K); grind
theorem two_answers_refused (a : Answer) (K : Type) [Number K] : square.check a #[⟨-2, 2, false⟩] = false := by
  cases e : square.check a #[⟨-2, 2, false⟩] with
  | false => rfl
  | true => exact absurd (target_sound (K := K) _ a _ e) (two_answers a)

/-! ## What a setting does. Setting 3 goes from 1 to 20. -/
variable [Turns K]
def s3 : E := .ax 3
def upTo (x : E) : E := meet (meet (slab 0 (.c 0) x) (slab 1 (.c 0) (.c 5))) (slab 2 (.c 0) (.c 5))
def set3 : Env := #[⟨0, 0, false⟩, ⟨0, 0, false⟩, ⟨0, 0, false⟩, ⟨1, 20, false⟩]
def painted : Part := ⟨upTo (.c 10), [], [.par 3]⟩
theorem colour_only_looks : checkLooks painted 3 = true := by decide +kernel
theorem length_does_more : ¬ OnlyLooks K ⟨upTo s3, [], []⟩ 3 #[⟨0, 9, false⟩, ⟨0, 0, false⟩, ⟨0, 0, false⟩, ⟨1, 20, false⟩] :=
  not_looks _ _ 3 (by omega) _ #[9, 0, 0, 20] #[9, 0, 0, 1] (by decide +kernel) (by decide +kernel) (by decide +kernel)
theorem leftover_is_unused : checkUnused ⟨upTo (.c 10), [], []⟩ 3 = true := by decide +kernel
/-- The look reads it, so it is used. -/
theorem colour_is_used : checkUnused painted 3 = false := by decide +kernel
theorem slide_only_places : checkPlaces ⟨meet (slab 0 s3 (.add s3 (.c 7))) (slab 1 (.c 0) (.c 5)), [], []⟩ 3 (1, 0, 0) set3 = true := by decide +kernel
theorem hinge_only_places : checkPlaces ⟨upTo (.c 10), [.turn 2 (.par 3)], []⟩ 3 (0, 0, 0) set3 = true := by decide +kernel
theorem print_scale_only_resizes : checkResizes ⟨upTo (.c 10), [.turn 2 (.lit 30 {}), .grow (.par 3)], []⟩ 3 (0, 0, 0) set3 = true := by decide +kernel
theorem ball_only_resizes : checkPure ⟨ball (.c 0) (.c 0) (.c 0) s3, [], []⟩ 3 set3 = true := by decide +kernel

theorem set3_has (n : Int) (h1 : 1 ≤ n) (h2 : n ≤ 20) : set3.has (tickPoint (K := K) #[0, 0, 0, n]) := by
  have q1 : (1 : Rat) ≤ (n : Rat) := by have := Rat.intCast_le_intCast.2 h1; simpa using this
  have q2 : (n : Rat) ≤ 20 := by have := Rat.intCast_le_intCast.2 h2; simpa using this
  apply holdsPoint_ticks
  simp [Env.holdsPoint, set3, Env.at, List.range, List.range.loop, q1, q2]
omit [Turns K] in
theorem only3 (n m : Int) : OnlyIn 3 (tickPoint (K := K) #[0, 0, 0, n]) (tickPoint #[0, 0, 0, m]) := by
  intro j hj; match j with | 0 | 1 | 2 => rfl | 3 => exact absurd rfl hj | j + 4 => rfl
/-- The same block with one end moving: its far corners are farther apart at 20 than any two points at 1. -/
theorem stretch_does_more : ¬ OnlyPlaces K ⟨upTo s3, [], []⟩ 3 set3 := by
  have o := OrderedRing.zero_lt_one (R := K)
  have c : ∀ n : Nat, ((n : Int) : K) = (n : K) := fun n => Ring.intCast_natCast n
  have means : ∀ (n : Int) (v : V K), (Part.mk (upTo s3) [] []).solid (tickPoint #[0, 0, 0, n]) v ↔
      (0 ≤ v.x ∧ v.x ≤ (n : K)) ∧ (0 ≤ v.y ∧ v.y ≤ ((5 : Int) : K)) ∧ (0 ≤ v.z ∧ v.z ≤ ((5 : Int) : K)) := by
    intro n v
    simp only [Part.solid, backAll, upTo, s3, meet_means, slab_means, E.eval, glue, cast_zero]
    have : tickPoint (K := K) #[0, 0, 0, n] (0 + 3) = (n : K) := rfl
    rw [this]; grind
  have t20 := cast_le (K := K) (show (0:Int) ≤ 20 by omega); have t5 := cast_le (K := K) (show (0:Int) ≤ 5 by omega)
  rw [cast_zero] at t20 t5
  refine not_places _ 3 set3 (tickPoint #[0, 0, 0, 20]) (tickPoint #[0, 0, 0, 1]) (set3_has 20 (by omega) (by omega)) (set3_has 1 (by omega) (by omega))
    (only3 20 1) ⟨0, 0, 0⟩ ⟨((20 : Int) : K), 0, 0⟩ ((means _ _).2 (by grind)) ((means _ _).2 (by grind)) fun x y hx hy => ?_
  have hx := (means _ _).1 hx; have hy := (means _ _).1 hy
  have sq : ∀ {a b m : K}, 0 ≤ a → a ≤ m → 0 ≤ b → b ≤ m → (a - b)*(a - b) ≤ m*m := by
    intro a b m h1 h2 h3 h4
    by_cases q : 0 ≤ a - b
    · exact sq_le q (by grind)
    · have := sq_le (a := b - a) (b := m) (by grind) (by grind); grind
  have dx := sq hx.1.1 hx.1.2 hy.1.1 hy.1.2; have dy := sq hx.2.1.1 hx.2.1.2 hy.2.1.1 hy.2.1.2; have dz := sq hx.2.2.1 hx.2.2.2 hy.2.2.1 hy.2.2.2
  have k := cast_le (K := K) (show (1*1 + 5*5 + 5*5 + 1 : Int) ≤ 20*20 by omega)
  simp only [cast_add, cast_mul, cast_one] at k dx
  simp only [dist]; grind

/-- From 8 to 10 along x: gone when the setting is under 8. -/
def stub : E := meet (slab 0 (.c 8) s3) (slab 1 (.c 0) (.c 5))
omit [Turns K] in
theorem stub_there : stub.solid (glue ⟨((8 : Int) : K), 0, 0⟩ (tickPoint #[0, 0, 0, 20])) := by
  have a := cast_le (K := K) (show (8:Int) ≤ 20 by omega); have b := cast_le (K := K) (show (0:Int) ≤ 5 by omega)
  rw [cast_zero] at b
  simp only [stub, s3, meet_means, slab_means, E.eval, glue, cast_zero]
  have : tickPoint (K := K) #[0, 0, 0, 20] (0 + 3) = ((20 : Int) : K) := rfl
  rw [this]; grind
omit [Turns K] in
theorem stub_gone (v : V K) : ¬ stub.solid (glue v (tickPoint #[0, 0, 0, 1])) := by
  have a := cast_le (K := K) (show (1 + 1:Int) ≤ 8 by omega); have := OrderedRing.zero_lt_one (R := K)
  simp only [stub, s3, meet_means, slab_means, E.eval, glue]
  have e : tickPoint (K := K) #[0, 0, 0, 1] (0 + 3) = ((1 : Int) : K) := rfl
  rw [e]; rw [cast_add, cast_one] at a; rw [cast_one]; grind
theorem stub_is_not_resized : ¬ OnlyResizes K ⟨stub, [], []⟩ 3 set3 :=
  gone_not_resized _ 3 set3 _ _ (set3_has 20 (by omega) (by omega)) (set3_has 1 (by omega) (by omega)) (only3 20 1) _ stub_there stub_gone

/-! A slot from 5 to `5 + s` in a bar from 0 to 30: the four faces keep their order. The stub does not keep its two. -/
def slotted : E := cut (slab 0 (.c 0) (.c 30)) (slab 0 (.c 5) (.add (.c 5) s3))
def box3 : Box := #[⟨0, 0⟩, ⟨0, 0⟩, ⟨0, 0⟩, ⟨1, 20⟩]
theorem slot_stays : checkFeatures slotted [⟨0, []⟩, ⟨5, []⟩, ⟨5, [(1, .ax 3)]⟩, ⟨30, []⟩] [] [] box3 = true := by decide +kernel
theorem stub_comes_and_goes : ¬ SameFeatures K stub box3 := fun h => by
  have has : ∀ n : Int, 1 ≤ n → n ≤ 20 → ∀ i, 3 ≤ i → (box3.at i).has (tickPoint (K := K) #[0, 0, 0, n] i) := by
    intro n h1 h2 i hi
    match i with
    | 3 => exact ⟨cast_le h1, cast_le h2⟩
    | i + 4 => have z : tickPoint (K := K) #[0, 0, 0, n] (i + 4) = ((0 : Int) : K) := rfl
               rw [z]; exact ⟨cast_le (Int.le_refl _), cast_le (Int.le_refl _)⟩
  obtain ⟨gx, _, gy, _, gz, _, _, _, _, q⟩ := h _ _ (has 20 (by omega) (by omega)) (has 1 (by omega) (by omega))
  exact stub_gone _ ((q _).1 stub_there)

/-! ## A formula beside the shape. A cube of 10 has a volume of 1000. -/
def cube : E := block (0, 10) (0, 10) (0, 10)
def ten : Box := #[⟨0, 10⟩, ⟨0, 10⟩, ⟨0, 10⟩]
def nothing : Env := #[⟨0, 0, false⟩, ⟨0, 0, false⟩, ⟨0, 0, false⟩]
theorem formula_agrees : agrees (.mul (num 10) (.mul (num 10) (num 10))) cube ten nothing .leaf 0 = true := by decide +kernel
omit [Turns K] in
/-- A formula that forgets half of it is refused, whatever the evidence, if there is any way to measure at all. -/
theorem half_is_refused (M : (V K → Prop) → K) (m : Measure M) (t : Tree) : agrees (num 500) cube ten nothing t 1 = false := by
  cases e : agrees (num 500) cube ten nothing t 1 with
  | false => rfl
  | true =>
    have p0 : nothing.has (fun _ => (0 : K)) := by
      intro i; have z := rat_zero (K := K)
      match i with
      | 0 | 1 | 2 | i + 3 => exact ⟨⟨by simp [nothing, Env.at, z], by simp [nothing, Env.at, z]⟩, by simp [nothing, Env.at]⟩
    have k := (agrees_sound M m _ cube ten nothing t 1 e _ p0).2
    have all : (fun v : V K => (∀ i, i < 3 → (ten.at i).has (v.at i)) ∧ cube.solid (glue v fun _ => (0 : K))) = fun v => ∀ i, i < 3 → (ten.at i).has (v.at i) := by
      funext v; apply propext; refine ⟨fun h => h.1, fun h => ⟨h, ?_⟩⟩
      have a := h 0 (by omega); have b := h 1 (by omega); have c := h 2 (by omega)
      simp only [cube, block, meet_means, slab_means, E.eval]
      exact ⟨⟨a, b⟩, c⟩
    rw [all, m.cell ten ⟨by decide, fun i => by match i with | 0 | 1 | 2 | i + 3 => simp [ten, Box.at]⟩] at k
    have c : (ten.cells : Int) = 1000 := by decide +kernel
    have l := rat_lt (K := K) (show (500 + 1 : Rat) < ((1000 : Int) : Rat) by decide +kernel)
    rw [c] at k; rw [rat_int, ofRat_add] at l
    simp only [F.eval, num] at k; grind
/-- The part of a cube beyond `s`: half of it is left with `s` between 4 and 7. -/
theorem half_is_between : shapeAnswer (meet cube (slab 0 s3 (.c 10))) 3 (ten ++ #[⟨0, 0⟩]) 4 7 500
    (.cut 0 (.cut 0 .leaf (.cut 0 .leaf (.cut 0 .leaf .leaf))) .leaf) (.cut 0 .leaf (.cut 0 (.cut 0 .leaf .leaf) .leaf)) = true := by decide +kernel
theorem half_is_not_over_7 : shapeAnswer (meet cube (slab 0 s3 (.c 10))) 3 (ten ++ #[⟨0, 0⟩]) 7 9 500
    (.cut 0 (.cut 0 .leaf (.cut 0 .leaf (.cut 0 .leaf .leaf))) .leaf) (.cut 0 .leaf (.cut 0 (.cut 0 .leaf .leaf) .leaf)) = false := by decide +kernel
end Geo

#print axioms Geo.weight_is_mass
#print axioms Geo.length_and_angle
#print axioms Geo.area_is_no_length
#print axioms Geo.bolt_under_8
#print axioms Geo.bolt_not_under_7
#print axioms Geo.bolt_has_room
#print axioms Geo.bolt_has_none
#print axioms Geo.bolt_to_6
#print axioms Geo.bolt_not_to_7
#print axioms Geo.ten_is_met
#print axioms Geo.twenty_is_out_of_reach
#print axioms Geo.two_answers
#print axioms Geo.two_answers_refused
#print axioms Geo.colour_only_looks
#print axioms Geo.length_does_more
#print axioms Geo.leftover_is_unused
#print axioms Geo.colour_is_used
#print axioms Geo.slide_only_places
#print axioms Geo.hinge_only_places
#print axioms Geo.print_scale_only_resizes
#print axioms Geo.ball_only_resizes
#print axioms Geo.set3_has
#print axioms Geo.only3
#print axioms Geo.stretch_does_more
#print axioms Geo.stub_there
#print axioms Geo.stub_gone
#print axioms Geo.stub_is_not_resized
#print axioms Geo.slot_stays
#print axioms Geo.stub_comes_and_goes
#print axioms Geo.formula_agrees
#print axioms Geo.half_is_refused
#print axioms Geo.half_is_between
#print axioms Geo.half_is_not_over_7
