/-!
Writings — the ways to write one surface, and when two faces on it have one outside
(`packages/core/brep-table/src/writings.ts`), in fractions.

A kernel that joins two faces of one surface keeps either writing: a plane from one side or from the other, and a
surface about an axis with that axis either way. Proved: a point of a cylinder, a cone, a sphere or a torus is the point
of the other writing at the parameters that `roundMap` gives (`round_point`, and `cone_slid` for a cone that counts from
elsewhere on its axis), with the same normal (`round_normal`); parameters that map with the determinant `d` turn
`dU × dV` by its sign (`across_map`); so the faces have one outside just where `sameOutside` holds (`outside_same`,
`outside_other`). What was wrong before, and a face that is another, are `decide` theorems.

The other writing's frame is the standard one. The own one has its origin at `along` on the axis, its `x` at the angle
whose cosine and sine are `ct` and `st`, and its `z` along `sense`, which is 1 or -1; `y` is `z × x`. Angles are pairs of
a cosine and a sine, and that the cosine and sine of `sense * u + turn` are those of `wayRound` is the addition theorem,
which is not proved. The TypeScript works in doubles and within tolerances: it is checked against this model through the
goldens `AnchorsOracle.lean` writes (`src/writings.differential.test.ts`).

The namespace is that of the package's first module, which the runner's audit asks for.
-/
namespace Anchors

/-! ## Maps between parameters -/

structure Map where
  xu : Rat
  yu : Rat
  du : Rat
  xv : Rat
  yv : Rat
  dv : Rat

def Map.apply (m : Map) (u v : Rat) : Rat × Rat := (m.xu * u + m.yu * v + m.du, m.xv * u + m.yv * v + m.dv)
def Map.det (m : Map) : Rat := m.xu * m.yv - m.xv * m.yu
def roundMap (sense turn along scale : Rat) : Map := ⟨sense, 0, turn, 0, sense * scale, along⟩
def senseOf (m : Map) : Int := if m.xu * m.yv < m.xv * m.yu then -1 else 1
def sameOutside (m : Map) (reversed twin : Bool) : Bool := (reversed != twin) == decide (senseOf m < 0)

/-! ## The same point and the same normal -/

/-- The cosine and the sine of `sense * u + turn`. -/
def wayRound (sense cu su ct st : Rat) : Rat × Rat := (cu * ct - sense * su * st, cu * st + sense * su * ct)

/-- Where the own frame has the point `far` from its axis at the angle `u` and `high` above its origin. -/
def owned (sense along cu su ct st far high : Rat) : Rat × Rat × Rat :=
  -- `x` is `(ct, st, 0)`, `y` is `sense * (-st, ct, 0)` and `z` is `(0, 0, sense)`.
  (far * cu * ct + far * su * (sense * -st), far * cu * st + far * su * (sense * ct), high * sense + along)

theorem round_point (sense along cu su ct st far high : Rat) :
    owned sense along cu su ct st far high =
      (far * (wayRound sense cu su ct st).1, far * (wayRound sense cu su ct st).2, sense * high + along) := by
  unfold owned wayRound
  refine Prod.ext ?_ (Prod.ext ?_ ?_) <;> grind

/-- A normal `out` from the axis and `up` along it is one in the other writing with `sense * up`: that of a sphere or a
torus at `-v`, and of a cone whose half angle has the other sign. -/
theorem round_normal (sense cu su ct st out up : Rat) :
    owned sense 0 cu su ct st out up =
      (out * (wayRound sense cu su ct st).1, out * (wayRound sense cu su ct st).2, sense * up) := by
  have := round_point sense 0 cu su ct st out up
  rw [this]
  refine Prod.ext rfl (Prod.ext rfl ?_)
  grind

/-- A cone of half angle `sine`/`cosine` and radius `r` at its origin. Counted from `along` farther back its radius there
is less by `along` times the slope, and its `v` goes the way of the axis. -/
theorem cone_slid {sense r v sine cosine along : Rat} (unit : sense * sense = 1) (rises : cosine ≠ 0) :
    let slope := sense * sine / cosine
    let other := sense * v + along / cosine
    (r - along * slope) + other * (sense * sine) = r + v * sine ∧ other * cosine = sense * (v * cosine) + along := by
  have back : along / cosine * cosine = along := Rat.div_mul_cancel rises
  have once : sense * sine / cosine = (sense * sine) * cosine⁻¹ := Rat.div_def _ _
  have per : along / cosine = along * cosine⁻¹ := Rat.div_def _ _
  constructor <;> grind

/-! ## One outside -/

def cross (a b : Rat × Rat × Rat) : Rat × Rat × Rat :=
  (a.2.1 * b.2.2 - a.2.2 * b.2.1, a.2.2 * b.1 - a.1 * b.2.2, a.1 * b.2.1 - a.2.1 * b.1)
def mixed (s t : Rat) (a b : Rat × Rat × Rat) : Rat × Rat × Rat :=
  (s * a.1 + t * b.1, s * a.2.1 + t * b.2.1, s * a.2.2 + t * b.2.2)
def scaled (s : Rat) (a : Rat × Rat × Rat) : Rat × Rat × Rat := (s * a.1, s * a.2.1, s * a.2.2)

/-- With `a` and `b` the other writing's `dU` and `dV`, the own ones are mixed from them by the map. -/
theorem across_map (m : Map) (a b : Rat × Rat × Rat) :
    cross (mixed m.xu m.xv a b) (mixed m.yu m.yv a b) = scaled m.det (cross a b) := by
  unfold cross mixed scaled Map.det
  refine Prod.ext ?_ (Prod.ext ?_ ?_) <;> grind

/-- Which way a face has its outside, along `dU × dV`. -/
def side (reversed : Bool) : Rat := if reversed then -1 else 1

/-- The own outside is `side reversed * det` times the other `dU × dV`, and the twin's is `side twin` times it. -/
theorem outside_same {m : Map} {reversed twin : Bool} (regular : m.det ≠ 0) (h : sameOutside m reversed twin = true) :
    0 < side reversed * m.det * side twin := by
  unfold sameOutside senseOf Map.det at *
  cases reversed <;> cases twin <;> simp [side] at * <;> grind

theorem outside_other {m : Map} {reversed twin : Bool} (regular : m.det ≠ 0) (h : sameOutside m reversed twin = false) :
    side reversed * m.det * side twin < 0 := by
  unfold sameOutside senseOf Map.det at *
  cases reversed <;> cases twin <;> simp [side] at * <;> grind

/-- About an axis the flags are the same whichever way it points. -/
theorem round_keeps {sense turn along scale : Rat} (unit : sense = 1 ∨ sense = -1) (size : 0 < scale)
    (reversed twin : Bool) : sameOutside (roundMap sense turn along scale) reversed twin = (reversed == twin) := by
  have sign : ¬(sense * (sense * scale) < 0) := by rcases unit with rfl | rfl <;> grind
  have : senseOf (roundMap sense turn along scale) = 1 := by
    unfold senseOf roundMap; simp only []; split <;> grind
  unfold sameOutside
  rw [this]
  cases reversed <;> cases twin <;> decide

/-- A plane from behind: half a turn about its `x`. It is the same face reversed, and another one with the same flag. -/
theorem from_behind :
    let behind : Map := ⟨1, 0, 0, 0, -1, 0⟩
    sameOutside behind false true = true ∧ sameOutside behind true false = true ∧
      sameOutside behind false false = false ∧ sameOutside behind true true = false := by decide +kernel

end Anchors

#print axioms Anchors.round_point
#print axioms Anchors.round_normal
#print axioms Anchors.cone_slid
#print axioms Anchors.across_map
#print axioms Anchors.outside_same
#print axioms Anchors.outside_other
#print axioms Anchors.round_keeps
#print axioms Anchors.from_behind
