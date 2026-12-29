/-!
# Flow loses nothing

One cell of the flow solver (D3Q19). What it relaxes towards has the mass and the momentum of what came in, for every density
and every speed, so a collision makes and loses neither.
-/
namespace Analysis

def Flow.c : List (Int × Int × Int) := [(0,0,0),(1,0,0),(-1,0,0),(0,1,0),(0,-1,0),(0,0,1),(0,0,-1),(1,1,0),(-1,-1,0),(1,-1,0),(-1,1,0),
  (1,0,1),(-1,0,-1),(1,0,-1),(-1,0,1),(0,1,1),(0,-1,-1),(0,1,-1),(0,-1,1)]
def Flow.w (q : Int × Int × Int) : Rat := match q.1.natAbs + q.2.1.natAbs + q.2.2.natAbs with | 0 => 1/3 | 1 => 1/18 | _ => 1/36
def Flow.eq (r x y z : Rat) (q : Int × Int × Int) : Rat :=
  let s := q.1 * x + q.2.1 * y + q.2.2 * z; w q * r * (1 + 3 * s + 9/2 * s^2 - 3/2 * (x^2 + y^2 + z^2))
def Flow.total (f : Int × Int × Int → Rat) : Rat := c.foldr (fun q s => f q + s) 0

theorem Flow.mass (r x y z : Rat) : total (eq r x y z) = r := by simp [total, c, eq, w]; grind
theorem Flow.momentum_x (r x y z : Rat) : total (fun q => q.1 * eq r x y z q) = r * x := by simp [total, c, eq, w]; grind
theorem Flow.momentum_y (r x y z : Rat) : total (fun q => q.2.1 * eq r x y z q) = r * y := by simp [total, c, eq, w]; grind
theorem Flow.momentum_z (r x y z : Rat) : total (fun q => q.2.2 * eq r x y z q) = r * z := by simp [total, c, eq, w]; grind

end Analysis

#print axioms Analysis.Flow.mass
#print axioms Analysis.Flow.momentum_x
#print axioms Analysis.Flow.momentum_y
#print axioms Analysis.Flow.momentum_z
