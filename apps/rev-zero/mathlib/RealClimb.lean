import Mathlib.Analysis.InnerProductSpace.PiL2
/-! When the slope of a function does not vanish on the skin of a shape: said so that it holds at a sharp edge as well. -/
namespace Geo
open Metric
variable {Q V : Type*} [PseudoMetricSpace Q] [NormedAddCommGroup V] [NormedSpace ℝ V]

/-- Within `r` of `x0` and of the setting `t0`, `F` rises along `u` by at least `c` for each step, and changes by at most `L` for each. -/
structure Climb (F : Q → V → ℝ) (t0 : Q) (x0 u : V) (c L r : ℝ) : Prop where
  unit : ‖u‖ = 1
  steep : 0 < c
  wide : 0 ≤ L
  room : 0 < r
  steady : ∀ t t' x y, dist t t0 < r → dist t' t0 < r → x ∈ ball x0 r → y ∈ ball x0 r → |F t x - F t' y| ≤ L * (dist t t' + ‖x - y‖)
  rises : ∀ t x s, dist t t0 < r → x ∈ ball x0 r → 0 ≤ s → x + s • u ∈ ball x0 r → F t x + c * s ≤ F t (x + s • u)
/-- **The slope does not vanish here**: there is a direction in which `F` rises. A sharp edge has one too. -/
def Climbs (F : Q → V → ℝ) (t0 : Q) (x0 : V) : Prop := ∃ u c L r, Climb F t0 x0 u c L r
end Geo
