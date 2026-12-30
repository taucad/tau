import Mathlib.LinearAlgebra.Matrix.Trace
import Mathlib.LinearAlgebra.Matrix.NonsingularInverse
import Mathlib.Basic.Real.Basic
import Mathlib.Tactic.FieldSimp
import Mathlib.Tactic.Ring
import Mathlib.Tactic.Linarith
/-! When clay gives way: the strain that `yields_at` in the core hands to the solver, and why the solver measures it in the
shape that the clay has flowed to (`core/physics/mujoco/yield.patch`). -/
namespace Geo
open Matrix

/-- What of three strains along the axes changes the shape, squared: two thirds of the squares about their mean. -/
noncomputable def shapeStrainSq (a b c : ℝ) : ℝ :=
  2 / 3 * ((a - (a + b + c) / 3) ^ 2 + (b - (a + b + c) / 3) ^ 2 + (c - (a + b + c) / 3) ^ 2)

/-- A bar pulled with the stress `s` gets longer by `s / E` and thinner by `ν` times that. What changes its shape is
`2 (1 + ν) / 3` of `s / E`, which is `yields_at`. -/
theorem bar_changes_shape (s E ν : ℝ) :
    shapeStrainSq (s / E) (-ν * (s / E)) (-ν * (s / E)) = (s / E * (2 * (1 + ν) / 3)) ^ 2 := by
  unfold shapeStrainSq; ring

variable {n : Type*} [Fintype n] [DecidableEq n]

/-- The square of the strain `d` as the shape with the metric `g` measures it. -/
noncomputable def strainSq (g d : Matrix n n ℝ) : ℝ := ((g⁻¹ * d) * (g⁻¹ * d)).trace

/-- How much it changes the volume, measured the same way. -/
noncomputable def strainOf (g d : Matrix n n ℝ) : ℝ := (g⁻¹ * d).trace

theorem carried (f g d : Matrix n n ℝ) (hf : IsUnit f.det) :
    (fᵀ * g * f)⁻¹ * (fᵀ * d * f) = f⁻¹ * (g⁻¹ * d) * f := by
  have ht : IsUnit fᵀ.det := by rwa [det_transpose]
  rw [Matrix.mul_inv_rev, Matrix.mul_inv_rev]
  calc f⁻¹ * (g⁻¹ * fᵀ⁻¹) * (fᵀ * d * f) = f⁻¹ * (g⁻¹ * ((fᵀ⁻¹ * fᵀ) * d)) * f := by simp only [Matrix.mul_assoc]
    _ = f⁻¹ * (g⁻¹ * d) * f := by rw [nonsing_inv_mul _ ht, Matrix.one_mul]

/-- However far clay has flowed (`f`), the same stretch of it counts as the same strain, when it is measured in the shape
that it has flowed to. So it gives way at the same stress. -/
theorem flowed_strain (f g d : Matrix n n ℝ) (hf : IsUnit f.det) :
    strainSq (fᵀ * g * f) (fᵀ * d * f) = strainSq g d := by
  unfold strainSq
  rw [carried f g d hf]
  calc (f⁻¹ * (g⁻¹ * d) * f * (f⁻¹ * (g⁻¹ * d) * f)).trace
      = (f⁻¹ * ((g⁻¹ * d) * ((f * f⁻¹) * ((g⁻¹ * d) * f)))).trace := by simp only [Matrix.mul_assoc]
    _ = ((g⁻¹ * d) * (g⁻¹ * d)).trace := by
      rw [mul_nonsing_inv _ hf, Matrix.one_mul, trace_mul_comm]
      simp only [Matrix.mul_assoc, mul_nonsing_inv _ hf, Matrix.mul_one]

theorem flowed_volume (f g d : Matrix n n ℝ) (hf : IsUnit f.det) :
    strainOf (fᵀ * g * f) (fᵀ * d * f) = strainOf g d := by
  unfold strainOf
  rw [carried f g d hf, trace_mul_comm, ← Matrix.mul_assoc, mul_nonsing_inv _ hf, Matrix.one_mul]

/-- Measured in the first shape instead, as MuJoCo does by itself, a bar that has flowed to `h` times its height has a
strain `h ^ 2` times as large for the same stretch. -/
theorem first_shape_is_wrong (h d : ℝ) :
    strainSq (1 : Matrix (Fin 1) (Fin 1) ℝ) (!![h]ᵀ * !![d] * !![h]) = (h ^ 2) ^ 2 * strainSq 1 !![d] := by
  simp [strainSq, Matrix.trace, Matrix.mul_apply]; ring
end Geo

#print axioms Geo.bar_changes_shape
#print axioms Geo.carried
#print axioms Geo.flowed_strain
#print axioms Geo.flowed_volume
#print axioms Geo.first_shape_is_wrong
