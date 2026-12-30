import Mesh
import Assembly
import Cases
/-! For turned shapes and meshes: a true case that is accepted, and beside it a false one. Core Lean only. -/
namespace Geo
open Lean Grind
variable {K : Type} [Number K]

/-! ## A bar turned by 3, 4 and 5, beside a wall. Its corner reaches 68 along x, and the wall is at 80. -/
def lean345 : Turn := ⟨2, 0, 0, 1⟩
def straight : Turn := ⟨1, 0, 0, 0⟩
def bar : E := meet (slab 0 (.c (-100)) (.c 100)) (slab 1 (.c (-10)) (.c 10))
def wall : E := .sub (.c 80) (.ax 0)
def room : Box := #[⟨-256, 256⟩, ⟨-256, 256⟩, ⟨0, 10⟩]
theorem bar_is_clear : clearTurned room (.cut 0 (.cut 1 .leaf .leaf) (.cut 1 .leaf (.cut 0 (.cut 1 (.cut 0 (.cut 1 .leaf (.cut 0 .leaf (.cut 1 (.cut 0 .leaf (.cut 1 .leaf .leaf)) .leaf))) (.cut 1 .leaf (.cut 0 (.cut 1 (.cut 0 (.cut 1 (.cut 0 (.cut 1 .leaf .leaf) (.cut 1 .leaf .leaf)) .leaf) (.cut 1 .leaf .leaf)) .leaf) .leaf))) .leaf) (.cut 1 .leaf .leaf)))) bar wall lean345 straight 8 = true := by decide +kernel
theorem bar_is_not_as_clear : ¬ (Claim.clear (bar.turned lean345) (wall.turned straight) 14).means K room :=
  refuted_clear _ _ _ _ #[67, 74, 5] #[80, 74, 5] (by decide +kernel)
/-- Not turned, the same bar runs into the wall. -/
theorem straight_bar_hits : ¬ (Claim.clear bar wall 1).means K room :=
  refuted_clear _ _ _ _ #[90, 0, 5] #[90, 0, 5] (by decide +kernel)
/-- The wall leans and the bar does not. -/
theorem leaning_wall_is_clear : clearTurned room (.cut 0 .leaf (.cut 1 .leaf (.cut 0 (.cut 1 (.cut 0 .leaf (.cut 1 (.cut 0 .leaf (.cut 1 .leaf .leaf)) .leaf)) .leaf) .leaf))) bar wall straight lean345 1 = true := by decide +kernel

/-! ## A corner cut from a cube, as a mesh of four triangles -/
def tetra : Mesh := ⟨#[⟨0, 0, 0⟩, ⟨12, 0, 0⟩, ⟨0, 12, 0⟩, ⟨0, 0, 12⟩], [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]⟩
def openTetra : Mesh := ⟨tetra.corners, tetra.faces.take 3⟩
def flippedTetra : Mesh := ⟨tetra.corners, [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 3, 2)]⟩
theorem tetra_closed : tetra.closed = true := by decide +kernel
theorem open_refused : openTetra.closed = false := by decide +kernel
theorem flipped_refused : flippedTetra.closed = false := by decide +kernel
theorem missing_corner_refused : (Mesh.mk (tetra.corners.take 3) tetra.faces).closed = false := by decide +kernel
/-- Closed, though inside out. Its volume tells. -/
theorem inside_out : tetra.inverted.closed = true ∧ tetra.volume6 ⟨0, 0, 0⟩ = 12 * 12 * 12 ∧ tetra.inverted.volume6 ⟨0, 0, 0⟩ < 0 := by decide +kernel
/-- Without a triangle the sum is another one from another place, so it is no volume. -/
theorem open_has_no_volume : openTetra.volume6 ⟨0, 0, 0⟩ ≠ openTetra.volume6 ⟨5, 5, 5⟩ := by decide +kernel
theorem middle_is_material : tetra.solid (P.v ⟨2, 3, 4⟩ : V K) := solid_at tetra ⟨5, 7, 1⟩ _ (by decide +kernel) (by decide +kernel)
/-- Beyond the slanted side, and along three rays, nothing. That every other ray says the same is not proved here. -/
theorem beyond_is_air : ([⟨5, 7, 1⟩, ⟨-5, -7, -11⟩, ⟨-9, 1, -2⟩] : List P).all (fun d => tetra.fairAt d ⟨5, 6, 7⟩ && tetra.windsAt d ⟨5, 6, 7⟩ == 0) = true := by decide +kernel
theorem inside_out_holds_nothing : tetra.inverted.windsAt ⟨5, 7, 1⟩ ⟨2, 3, 4⟩ = -1 := by decide +kernel
end Geo

#print axioms Geo.bar_is_clear
#print axioms Geo.bar_is_not_as_clear
#print axioms Geo.straight_bar_hits
#print axioms Geo.leaning_wall_is_clear
#print axioms Geo.tetra_closed
#print axioms Geo.open_refused
#print axioms Geo.flipped_refused
#print axioms Geo.missing_corner_refused
#print axioms Geo.inside_out
#print axioms Geo.open_has_no_volume
#print axioms Geo.middle_is_material
#print axioms Geo.beyond_is_air
#print axioms Geo.inside_out_holds_nothing
