import Mathlib.Analysis.Real.Sqrt
import Mathlib.Analysis.SpecialFunctions.Trigonometric.Basic
import Mathlib.Topology.Order.IntermediateValue
import Kinds
/-! The numbers of the base are any that behave. Here: the real numbers do, their cosine and sine turn, and a
formula of theirs misses no value on its way from one to another. So no theorem of the base is about nothing. -/
namespace Geo
noncomputable instance : Number ℝ where
  toField := inferInstance
  linear := inferInstance
  lawful := inferInstance
  ordered := inferInstance
  sqrt := Real.sqrt
  sqrt_nonneg := Real.sqrt_nonneg
  sqrt_sq := fun _ h => Real.mul_self_sqrt h
noncomputable instance : Turns ℝ where
  cos := Real.cos
  sin := Real.sin
  one := fun a => by have := Real.cos_sq_add_sin_sq a; rw [pow_two, pow_two] at this; exact this

theorem eval_cont (f : F) (i : Nat) (p : Nat → ℝ) : Continuous fun x => f.eval (put p i x) := by
  induction f with
  | par j => by_cases c : j = i <;> simp only [F.eval, put, c, ite_true, ite_false] <;> fun_prop
  | lit q d => exact continuous_const
  | add a b ha hb => exact ha.add hb
  | sub a b ha hb => exact ha.sub hb
  | mul a b ha hb => exact ha.mul hb
/-- Between two reals a formula misses no value, so an accepted target has an answer. -/
theorem real_no_gaps : NoGaps ℝ := by
  intro f i p x y v l h1 h2
  obtain ⟨z, ⟨z1, z2⟩, e⟩ := intermediate_value_Icc l (eval_cont f i p).continuousOn ⟨h1, h2⟩
  exact ⟨z, z1, z2, e⟩
theorem target_real (t : Target) (a : Answer) (b : Env) (h : t.check a b = true) (p : Nat → ℝ) (hp : b.has p) :
    ∃ x, b.has (put p t.free x) ∧ t.f.eval (put p t.free x) = Lean.Grind.Field.NormNum.ofRat t.goal :=
  (target_sound t a b h).some real_no_gaps p hp
end Geo

#print axioms Geo.eval_cont
#print axioms Geo.real_no_gaps
#print axioms Geo.target_real
