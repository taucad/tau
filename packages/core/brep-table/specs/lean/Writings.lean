/-!
Writings — the two ways to write a plane, and when two faces on it have one outside
(`packages/core/brep-table/src/writings.ts`), in fractions.

A kernel that joins two faces of one plane keeps either writing: its normal one way or the other. The outside of a face is
that normal, the other way where its `reversed` flag is set. Proved: with the normal and the flag both turned the outside
is as it was (`both_turned`), with one of them turned it is the opposite (`normal_turned`, `flag_turned`), and
`sameSide` holds just where two writings have one outside (`same_side`, for a normal that is not zero). That `senseOf` of
the product of two normals tells the one from the opposite is `sense_same` and `sense_opposite`.

What the trims of such a face are in the other writing is no part of this: `match-faces.ts` takes them from the two
frames, and its tests turn them over. The TypeScript works in doubles: it is checked against this model through the
goldens `AnchorsOracle.lean` writes (`src/writings.differential.test.ts`).

The namespace is that of the package's first module, which the runner's audit asks for.
-/
namespace Anchors

structure Normal where
  x : Rat
  y : Rat
  z : Rat
deriving DecidableEq

def Normal.turned (n : Normal) : Normal := ⟨-n.x, -n.y, -n.z⟩
def Normal.dot (n m : Normal) : Rat := n.x * m.x + n.y * m.y + n.z * m.z

/-- Which way the outside of a face is. -/
def outside (n : Normal) (reversed : Bool) : Normal := if reversed then n.turned else n

def senseOf (cosine : Rat) : Int := if cosine < 0 then -1 else 1
def sameSide (sense : Int) (reversed twin : Bool) : Bool := (reversed != twin) == decide (sense < 0)

theorem turned_twice (n : Normal) : n.turned.turned = n := by
  simp [Normal.turned, Rat.neg_neg]

/-- A plane from behind and reversed is the same face. -/
theorem both_turned (n : Normal) (reversed : Bool) : outside n.turned (!reversed) = outside n reversed := by
  cases reversed <;> simp [outside, turned_twice]

/-- From behind with the same flag it is the other side. -/
theorem normal_turned (n : Normal) (reversed : Bool) : outside n.turned reversed = (outside n reversed).turned := by
  cases reversed <;> simp [outside]

/-- So is the same plane with the other flag. -/
theorem flag_turned (n : Normal) (reversed : Bool) : outside n (!reversed) = (outside n reversed).turned := by
  cases reversed <;> simp [outside, turned_twice]

/-- A normal is not its own opposite. -/
theorem turned_other {n : Normal} (h : n.dot n ≠ 0) : n.turned ≠ n := by
  intro same
  have hx := congrArg Normal.x same
  have hy := congrArg Normal.y same
  have hz := congrArg Normal.z same
  simp only [Normal.turned] at hx hy hz
  apply h
  have x0 : n.x = 0 := by grind
  have y0 : n.y = 0 := by grind
  have z0 : n.z = 0 := by grind
  show n.x * n.x + n.y * n.y + n.z * n.z = 0
  grind

/-- The rule holds just where the two writings have one outside: `sense` is -1 for the opposite normal. -/
theorem same_side {n : Normal} (h : n.dot n ≠ 0) (isTurned reversed twin : Bool) :
    sameSide (if isTurned then -1 else 1) reversed twin = true ↔
      outside (if isTurned then n.turned else n) twin = outside n reversed := by
  have other := turned_other h
  have back : n ≠ n.turned := fun e => other e.symm
  cases isTurned <;> cases reversed <;> cases twin <;> simp [sameSide, outside, turned_twice, other, back]

theorem sense_same {n : Normal} (h : 0 < n.dot n) : senseOf (n.dot n) = 1 := by
  unfold senseOf; split <;> grind

theorem sense_opposite {n : Normal} (h : 0 < n.dot n) : senseOf (n.dot n.turned) = -1 := by
  have : n.dot n.turned = -(n.dot n) := by simp only [Normal.dot, Normal.turned]; grind
  unfold senseOf; rw [this]; split <;> grind

end Anchors

#print axioms Anchors.turned_twice
#print axioms Anchors.both_turned
#print axioms Anchors.normal_turned
#print axioms Anchors.flag_turned
#print axioms Anchors.turned_other
#print axioms Anchors.same_side
#print axioms Anchors.sense_same
#print axioms Anchors.sense_opposite
