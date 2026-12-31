/-!
How a surface passes through one cube of a grid: `src/field/cube-rings.ts`. There are 256 cubes, so everything here is
said of every one of them and checked by the kernel.

Corners are numbered 1 for x, 2 for y, 4 for z. Edges are numbered along x, then y, then z. A cube is a number whose bit
`c` says that corner `c` is in the solid.
-/
namespace CubeRings

def bit (value place : Nat) : Nat := value / 2 ^ place % 2

/-- The lower corner of an edge; its axis is `edge / 4`. -/
def cornerOf (edge : Nat) : Nat :=
  let low := edge % 2
  let high := edge / 2 % 2
  match edge / 4 with
  | 0 => low * 2 + high * 4
  | 1 => low + high * 4
  | _ => low + high * 2

def edgeBetween (one other : Nat) : Nat :=
  let axis := ([0, 1, 2].find? fun place => bit one place != bit other place).getD 0
  let rest := ([0, 1, 2].filter (· != axis)).map (bit one)
  axis * 4 + rest.getD 0 0 + rest.getD 1 0 * 2

/-- The corners of a face, against the clock when looked at from outside the cube. -/
def faceCorners (axis side : Nat) : List Nat :=
  let u := 2 ^ ((axis + 1) % 3)
  let v := 2 ^ ((axis + 2) % 3)
  let base := side * 2 ^ axis
  if side = 1 then [base, base + u, base + u + v, base + v] else [base, base + v, base + u + v, base + u]

/-- The lines on one face, each from the edge where the solid is entered to the next one where it is left. -/
def faceLines (inside axis side : Nat) : List (Nat × Nat) :=
  let cornerAt (place : Nat) := (faceCorners axis side).getD (place % 4) 0
  let solid (place : Nat) := bit inside (cornerAt place) == 1
  (List.range 4).filterMap fun start =>
    if solid start || !solid (start + 1) then none
    else
      let last := ([1, 2, 3].find? fun step => !solid (start + step + 1)).getD 3
      some (edgeBetween (cornerAt start) (cornerAt (start + 1)),
        edgeBetween (cornerAt (start + last)) (cornerAt (start + last + 1)))

def lines (inside : Nat) : List (Nat × Nat) :=
  [0, 1, 2].flatMap fun axis => [0, 1].flatMap fun side => faceLines inside axis side

def shareFace (one other : Nat) : Bool :=
  [0, 1, 2].any fun axis =>
    axis != one / 4 && axis != other / 4 && bit (cornerOf one) axis == bit (cornerOf other) axis

/-- Follow the lines from an edge, and take away each one that is followed. -/
def walk : Nat → List (Nat × Nat) → Nat → List Nat × List (Nat × Nat)
  | 0, left, _ => ([], left)
  | fuel + 1, left, at_ =>
    match left.lookup at_ with
    | none => ([], left)
    | some after =>
      let (edges, rest) := walk fuel (left.filter (·.1 != at_)) after
      (at_ :: edges, rest)

def turns (ring : List Nat) : List (List Nat) :=
  (List.range ring.length).map fun turn => ring.drop turn ++ ring.take turn

/-- Whether no line of the fan from the first edge lies on a face of the cube. -/
def clear : List Nat → Bool
  | first :: rest => !(rest.drop 1).dropLast.any (shareFace first)
  | [] => true

structure Ring where
  edges : List Nat
  centred : Bool
deriving DecidableEq, Repr

def close (edges : List Nat) : Ring :=
  match (turns edges).find? clear with
  | some ring => ⟨ring, false⟩
  | none => ⟨edges, true⟩

def rings (inside : Nat) : List Ring :=
  ((List.range 12).foldl (fun (found, left) start =>
    match walk 12 left start with
    | ([], left) => (found, left)
    | (edges, left) => (found ++ [close edges], left)) ([], lines inside)).1

/-! ## What it says is so -/

/-- The edges with one end in the solid and one outside: where there is surface. -/
def crossed (inside : Nat) : List Nat :=
  (List.range 12).filter fun edge => bit inside (cornerOf edge) != bit inside (cornerOf edge + 2 ^ (edge / 4))

/-- **Every edge that the surface crosses is in exactly one ring, once, and no other edge is in any.** -/
theorem rings_cover : ∀ inside < 256, ((rings inside).flatMap Ring.edges).isPerm (crossed inside) = true := by
  decide +kernel

/-- **Every ring closes, and is long enough to have an area**: each edge is joined to the next by a line on a face of the
cube, and the last to the first. -/
theorem rings_close : ∀ inside < 256, ∀ ring ∈ rings inside,
    3 ≤ ring.edges.length ∧
      ∀ pair ∈ ring.edges.zip (ring.edges.drop 1 ++ ring.edges.take 1), pair ∈ lines inside := by
  decide +kernel

/-- **Every line on a face is a side of a ring**, so what a neighbour has to match is all there. -/
theorem lines_used : ∀ inside < 256, ∀ line ∈ lines inside, ∃ ring ∈ rings inside,
    line ∈ ring.edges.zip (ring.edges.drop 1 ++ ring.edges.take 1) := by
  decide +kernel

/-- **A ring that is not centred can be cut into triangles from its first edge** and none of the cuts lies on a face. -/
theorem fan_clear : ∀ inside < 256, ∀ ring ∈ rings inside, ring.centred = false → clear ring.edges = true := by
  decide +kernel

/-- The corners of a cube that lie on its lower face across an axis. -/
def lower (inside axis : Nat) : Nat :=
  ((faceCorners axis 0).map fun corner => bit inside corner * 2 ^ corner).sum

/-- What the next cube along an axis has on its lower face: the corners of the upper face of this one. -/
def shared (inside axis : Nat) : Nat :=
  ((faceCorners axis 0).map fun corner => bit inside (corner + 2 ^ axis) * 2 ^ corner).sum

/-- The number that an edge of the upper face has in the next cube. -/
def across (axis edge : Nat) : Nat :=
  edgeBetween (cornerOf edge - 2 ^ axis) (cornerOf edge - 2 ^ axis + 2 ^ (edge / 4))

theorem lower_enough : ∀ axis < 3, ∀ inside < 256, faceLines inside axis 0 = faceLines (lower inside axis) axis 0 := by
  decide +kernel

theorem shared_lines : ∀ axis < 3, ∀ inside < 256,
    (faceLines (shared inside axis) axis 0).isPerm
      ((faceLines inside axis 1).map fun line => (across axis line.2, across axis line.1)) = true := by
  decide +kernel

/-- **No hole can open between two cubes.** Whatever two cubes share a face, each draws on it the lines of the other, the
opposite way. -/
theorem neighbours_match (axis : Nat) (ha : axis < 3) (one : Nat) (h₁ : one < 256) (other : Nat) (h₂ : other < 256)
    (meet : lower other axis = shared one axis) :
    (faceLines other axis 0).isPerm
      ((faceLines one axis 1).map fun line => (across axis line.2, across axis line.1)) = true := by
  rw [lower_enough axis ha other h₂, meet]
  exact shared_lines axis ha one h₁

end CubeRings

#print axioms CubeRings.rings_cover
#print axioms CubeRings.rings_close
#print axioms CubeRings.lines_used
#print axioms CubeRings.fan_clear
#print axioms CubeRings.lower_enough
#print axioms CubeRings.shared_lines
#print axioms CubeRings.neighbours_match
