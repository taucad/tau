import Carry
/-! One true claim of each kind that the checker accepts, and beside it a false one that differs by little,
with proof that it is false. By `false_refused` no evidence gets a false one through. Core Lean only. -/
namespace Geo
open Lean Grind
variable {K : Type} [Number K]
/-! A plate of 20 by 20 by 5 mm with a hole in the middle. Slider 3 is the radius of the hole, 2 to 4 mm. -/
def block (x y z : Int × Int) : E := meet (meet (slab 0 (.c x.1) (.c x.2)) (slab 1 (.c y.1) (.c y.2))) (slab 2 (.c z.1) (.c z.2))
def rod (r : E) : E := meet (disc 0 1 (.c 0) (.c 0) r) (slab 2 (.c 0) (.c 50000))
def radius : E := .ax 3
def hole : E := disc 0 1 (.c 0) (.c 0) radius
def sheet : E := block (-100000, 100000) (-100000, 100000) (0, 50000)
def plate : E := cut sheet hole
def near (x : Int × Int) : Box := #[⟨x.1, x.2⟩, ⟨-10000, 10000⟩, ⟨0, 50000⟩, ⟨20000, 40000⟩]
def everywhere : Box := #[⟨-1000000, 1000000⟩, ⟨-1000000, 1000000⟩, ⟨-1000000, 1000000⟩, ⟨20000, 40000⟩]

theorem wall_is_there : (Claim.solid plate).check (near (50000, 90000)) .leaf = true := by decide +kernel
theorem wall_not_there : ¬ (Claim.solid plate).means K (near (39000, 90000)) :=
  refuted_claim _ _ #[39000, 0, 0, 40000] (by decide +kernel)
theorem hole_is_open : (Claim.empty plate).check (near (-10000, 10000)) .leaf = true := by decide +kernel
theorem hole_not_open : ¬ (Claim.empty plate).means K (near (-10000, 21000)) :=
  refuted_claim _ _ #[21000, 0, 0, 20000] (by decide +kernel)
theorem pin_goes_in : (Claim.inside (rod (.c 19900)) hole).check everywhere .leaf = true := by decide +kernel
theorem pin_too_thick : ¬ (Claim.inside (rod (.c 20100)) hole).means K everywhere :=
  refuted_claim _ _ #[20050, 0, 0, 20000] (by decide +kernel)
/-- A pin half a millimetre smaller than the hole all round, at every size of the hole. -/
theorem pin_has_play : (Claim.clear plate (rod (.sub radius (.c 5000))) 5000).check everywhere .leaf = true := by decide +kernel
theorem pin_has_less : ¬ (Claim.clear plate (rod (.sub radius (.c 5000))) 5010).means K everywhere :=
  refuted_clear _ _ _ _ #[20000, 0, 0, 20000] #[14995, 0, 0, 20000] (by decide +kernel)
theorem radius_takes_away : (Claim.shrinks plate 3).check #[] .leaf = true := by decide +kernel
theorem radius_adds_nothing : ¬ (Claim.grows plate 3).means K #[] :=
  refuted_grows _ _ _ #[30000, 0, 0, 20000] #[30000, 0, 0, 40000] (by decide +kernel) (by decide +kernel)
theorem radius_adds_to_hole : (Claim.grows hole 3).check #[] .leaf = true := by decide +kernel
theorem radius_does_not_shrink_hole : ¬ (Claim.shrinks hole 3).means K #[] :=
  refuted_shrinks _ _ _ #[30000, 0, 0, 40000] #[30000, 0, 0, 20000] (by decide +kernel) (by decide +kernel)
theorem outline_ignores_radius : (Claim.ignores sheet 3).check #[] .leaf = true := by decide +kernel
theorem plate_heeds_radius : ¬ (Claim.ignores plate 3).means K #[] :=
  refuted_ignores _ _ _ #[30000, 0, 0, 20000] #[30000, 0, 0, 40000] (by decide +kernel)

/-! Slider 4 is a pin's radius, 1 to 4 mm, and the model's rule says that it stays 0.1 mm under the hole's. -/
def two : Box := #[⟨-1000000, 1000000⟩, ⟨-1000000, 1000000⟩, ⟨-1000000, 1000000⟩, ⟨20000, 40000⟩, ⟨10000, 40000⟩]
def fits : E := .sub (.add (.ax 4) (.c 1000)) radius
theorem ruled_pin_goes_in : (Claim.inside (rod (.ax 4)) hole).checkUnder [fits] two .leaf = true := by decide +kernel
theorem unruled_pin_does_not : ¬ (Claim.inside (rod (.ax 4)) hole).means K two :=
  refuted_claim _ _ #[30000, 0, 0, 20000, 40000] (by decide +kernel)

/-- A block that measures 64. Better evidence brings its two bounds together, and none can put them past 64. -/
theorem volume_at_a_look : volume (block (0, 4) (0, 4) (0, 4)).norm .leaf #[⟨0, 8⟩, ⟨0, 4⟩, ⟨0, 4⟩] = some (0, 128) := by decide +kernel
theorem volume_nearer : volume (block (0, 4) (0, 4) (0, 4)).norm (.cut 0 .leaf (.cut 0 (.cut 0 .leaf .leaf) .leaf))
    #[⟨0, 8⟩, ⟨0, 4⟩, ⟨0, 4⟩] = some (64, 80) := by decide +kernel
end Geo

#print axioms Geo.wall_is_there
#print axioms Geo.wall_not_there
#print axioms Geo.hole_is_open
#print axioms Geo.hole_not_open
#print axioms Geo.pin_goes_in
#print axioms Geo.pin_too_thick
#print axioms Geo.pin_has_play
#print axioms Geo.pin_has_less
#print axioms Geo.radius_takes_away
#print axioms Geo.radius_adds_nothing
#print axioms Geo.radius_adds_to_hole
#print axioms Geo.radius_does_not_shrink_hole
#print axioms Geo.outline_ignores_radius
#print axioms Geo.plate_heeds_radius
#print axioms Geo.ruled_pin_goes_in
#print axioms Geo.unruled_pin_does_not
#print axioms Geo.volume_at_a_look
#print axioms Geo.volume_nearer
