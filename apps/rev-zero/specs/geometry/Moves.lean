import Geo
/-! How fast a surface moves with a setting, from two builds beside a value. Core Lean only.

`g t` is how far a corner of the surface went when the setting changed by `t`. `core/replicad/src/moves.rs` builds the
model at `h` and at `2 h` and takes `(4 g(h) - g(2h)) / (2h)` for the rate. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-- What moves evenly and bends with the square has exactly the rate that two builds say. -/
theorem two_builds (a b h : K) : 4 * (a*h + b*(h*h)) - (a*(2*h) + b*((2*h)*(2*h))) = a*(2*h) := by grind

/-- For anything else the two builds are off by no more than what is left over a square: twelve times what it is at
`h`. For a rest that grows with the cube, half the step makes the rate four times as good. -/
theorem two_builds_near {a b h r : K} {g : K → K} (h1 : g h - (a*h + b*(h*h)) ≤ r) (h2 : -r ≤ g h - (a*h + b*(h*h)))
    (f1 : g (2*h) - (a*(2*h) + b*((2*h)*(2*h))) ≤ 8*r) (f2 : -(8*r) ≤ g (2*h) - (a*(2*h) + b*((2*h)*(2*h)))) :
    (4 * g h - g (2*h)) - a*(2*h) ≤ 12*r ∧ -(12*r) ≤ (4 * g h - g (2*h)) - a*(2*h) := by
  generalize g h = x at *; generalize g (2*h) = y at *
  constructor <;> grind

/-- What jumps by `j` right beside the value does not go twice as far in the second build: it misses by the jump, but for
the bend. So a jump that passes is no longer than what the check lets through and the bend together. -/
theorem jump_shows {a b h j r : K} (hr : 2 * (j + a*h + b*(h*h)) - (j + a*(2*h) + b*((2*h)*(2*h))) ≤ r) :
    j ≤ r + 2*(b*(h*h)) := by grind

/-- A check that lets `r` through has a true case and a false one: what moves evenly misses by nothing, and a bare jump
longer than `r` is refused. -/
theorem even_passes (a h : K) : 2 * (a*h) - a*(2*h) = 0 := by grind
theorem jump_refused {j r : K} (hj : r < j) : ¬ 2*j - j ≤ r := by grind
end Geo

#print axioms Geo.two_builds
#print axioms Geo.two_builds_near
#print axioms Geo.jump_shows
#print axioms Geo.even_passes
#print axioms Geo.jump_refused
