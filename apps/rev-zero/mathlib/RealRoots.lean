import Mathlib.Analysis.Real.Sqrt
import Geo
/-! The real numbers are numbers in the sense of the base. A file of its own, because the formulas of `Quantity` and those of
`Curves` have the same name, so that no file can import both. -/
namespace Geo
noncomputable instance : Number ℝ where
  toField := inferInstance
  linear := inferInstance
  lawful := inferInstance
  ordered := inferInstance
  sqrt := Real.sqrt
  sqrt_nonneg := Real.sqrt_nonneg
  sqrt_sq := fun _ h => Real.mul_self_sqrt h
end Geo
