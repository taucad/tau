import Faces
/-! For each kind of face a triangle, how far it is off, and beside that a bound that is a little too small and false.
Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type} [Number K]

/-! ## A plane, seen from the side by a corner that stands two ticks above it -/
def tabletop : Exact := .plane ⟨0, 0, 0⟩ ⟨0, 3, 4⟩
theorem plane_near : Near tabletop ((2 : Int) : K) ⟨0, 0, 0⟩ ⟨50, 0, 0⟩ ⟨0, 2, 1⟩ :=
  near_sound _ _ ⟨⟨⟨0, 0, 0⟩, 0, (0, 0, 0), (0, 0, 0)⟩, 5, 0, (0, 0), 1⟩ _ _ _ (by decide +kernel)
theorem plane_not_as_near : ¬ Near tabletop ((1 : Int) : K) ⟨0, 0, 0⟩ ⟨50, 0, 0⟩ ⟨0, 2, 1⟩ :=
  far_sound _ _ ⟨0, 0, 8, 5, 0, 0, 0, 0⟩ _ _ _ (by decide +kernel)

/-! ## A cylinder a million ticks in radius. The corners are on it, and the side between two of them cuts through it -/
def shaft : Exact := .cylinder ⟨0, 0, 0⟩ ⟨0, 0, 1⟩ 1000000
theorem cylinder_near : Near shaft ((10051 : Int) : K) ⟨1000000, 0, 0⟩ ⟨960000, 280000, 0⟩ ⟨1000000, 0, 500000⟩ :=
  near_sound _ _ ⟨⟨⟨151850025, -1062950174, 0⟩, 1073741824, (989949, 989949, 989949), (1000000, 1000000, 1000000)⟩, 1, 0, (0, 0), 1⟩ _ _ _ (by decide +kernel)
theorem cylinder_not_as_near : ¬ Near shaft ((10050 : Int) : K) ⟨1000000, 0, 0⟩ ⟨960000, 280000, 0⟩ ⟨1000000, 0, 500000⟩ :=
  far_sound _ _ ⟨0, 4, 4, 1, 0, 7919595, 7919596, 0⟩ _ _ _ (by decide +kernel)

/-! ## A cone that gets three wider for every four up -/
def funnel : Exact := .cone ⟨0, 0, 0⟩ ⟨0, 0, 1⟩ 1000000 3 4
theorem cone_near : Near funnel ((8041 : Int) : K) ⟨1000000, 0, 0⟩ ⟨960000, 280000, 0⟩ ⟨1286934, 183848, 400000⟩ :=
  near_sound _ _ ⟨⟨⟨151850025, -1062950174, 0⟩, 1073741824, (989949, 989949, 1299999), (1000000, 1000000, 1300000)⟩, 1, 5, (0, 0), 1⟩ _ _ _ (by decide +kernel)
theorem cone_not_as_near : ¬ Near funnel ((8040 : Int) : K) ⟨1000000, 0, 0⟩ ⟨960000, 280000, 0⟩ ⟨1286934, 183848, 400000⟩ :=
  far_sound _ _ ⟨4, 4, 0, 1, 5, 7919595, 7919596, 0⟩ _ _ _ (by decide +kernel)

/-! ## A ball -/
def globe : Exact := .ball ⟨0, 0, 0⟩ 1000000
theorem ball_near : Near globe ((19804 : Int) : K) ⟨1000000, 0, 0⟩ ⟨960000, 280000, 0⟩ ⟨960000, 0, 280000⟩ :=
  near_sound _ _ ⟨⟨⟨1052477503, 150353929, 150353929⟩, 1073741823, (980196, 980196, 980196), (1000000, 1000000, 1000000)⟩, 0, 0, (0, 0), 1⟩ _ _ _ (by decide +kernel)
theorem ball_not_as_near : ¬ Near globe ((19795 : Int) : K) ⟨1000000, 0, 0⟩ ⟨960000, 280000, 0⟩ ⟨960000, 0, 280000⟩ :=
  far_sound _ _ ⟨0, 4, 4, 0, 0, 7841632, 7841633, 0⟩ _ _ _ (by decide +kernel)

/-! ## The outside of a tube, and beside the hole in the middle of it -/
def tyre : Exact := .torus ⟨0, 0, 0⟩ ⟨0, 0, 1⟩ 1000000 200000
theorem torus_near : Near tyre ((21527 : Int) : K) ⟨1200000, 0, 0⟩ ⟨1152000, 336000, 0⟩ ⟨1160000, 0, 120000⟩ :=
  near_sound _ _ ⟨⟨⟨151850025, -1062950174, 0⟩, 1073741824, (1187939, 1187939, 1148341), (1200000, 1200000, 1160000)⟩, 1, 0, (1019661054, 336471154), 1073741824⟩ _ _ _ (by decide +kernel)
theorem torus_not_as_near : ¬ Near tyre ((21471 : Int) : K) ⟨1200000, 0, 0⟩ ⟨1152000, 336000, 0⟩ ⟨1160000, 0, 120000⟩ :=
  far_sound _ _ ⟨0, 4, 4, 1, 0, 9345150, 9345151, 1345150⟩ _ _ _ (by decide +kernel)
theorem hole_near : Near tyre ((10264 : Int) : K) ⟨800000, 0, 0⟩ ⟨768000, 224000, 0⟩ ⟨840000, 0, 120000⟩ :=
  near_sound _ _ ⟨⟨⟨151850025, -1062950174, 0⟩, 1073741824, (791959, 791959, 831557), (800000, 800000, 840000)⟩, 1, 0, (-1018640934, 339546978), 1073741824⟩ _ _ _ (by decide +kernel)
theorem hole_not_as_near : ¬ Near tyre ((10263 : Int) : K) ⟨800000, 0, 0⟩ ⟨768000, 224000, 0⟩ ⟨840000, 0, 120000⟩ :=
  far_sound _ _ ⟨4, 0, 4, 1, 0, 6560000, 6560000, 1440000⟩ _ _ _ (by decide +kernel)
end Geo

#print axioms Geo.plane_near
#print axioms Geo.plane_not_as_near
#print axioms Geo.cylinder_near
#print axioms Geo.cylinder_not_as_near
#print axioms Geo.cone_near
#print axioms Geo.cone_not_as_near
#print axioms Geo.ball_near
#print axioms Geo.ball_not_as_near
#print axioms Geo.torus_near
#print axioms Geo.torus_not_as_near
#print axioms Geo.hole_near
#print axioms Geo.hole_not_as_near
