import VertexOwner
import Room
import Root

/-!
Oracle for `VertexOwner`, `Room` and `Root`: replays a trace and prints what the models decide.
`owner.differential.test.ts`, `room.differential.test.ts` and `root.differential.test.ts` write the traces and compare
the TypeScript with these goldens. Numbers are
`<numerator>/<denominator>`; a list is separated by commas, and `-` is an empty one.

Commands:
- `V <one|several|line> <points> <planes>`, each point `<own><holds>` and each plane
  `<own><diameter><replaced>` in bits, prints
  `P <what places the vertex> <its points or planes> <the marked ones>`.
- `TRIM <radius> <sine> <cosine>`, `PAST <radius> <sine> <cosine> <1 where both walls have a blend, else 0>`,
  `WALL <length> <trims>`, `RIM <shift>`, `CAP <radius>`, `BETWEEN <distance> <squares>`,
  `ONCE <past> <rest>`, `RING <major> <minors>`, `QUARTER <past> <quarter> <radius>`,
  `RISE <rise> <length>`, `SIDE <drawn> <moved> <distance>`, `ARC <chord> <radius> <moved> <distance>`, `TURN <sine> <distance>`, `WAY <area> <chords> <radii>`, `BOX <size> <farthest>`, `GAP <points> <points> <room>` and `BLEND <points> <radius> <points> <room>` print
  `R <the value of the guard>`.
- `AHEAD <side> <hollow>`, each `<x>,<y>`, prints `R <the product>`.
- `OWN <faces> <solids>`, each a list of lists separated by `;`, prints `O <solids> <what each face says>`: the solids
  by their places, and the faces' surfaces, separated by `;`. Two surfaces are the same where their last digits are.
- `LEFT <residuals>` and `APART <gradients> <radius>`, the gradients `<x>,<y>,<z>` separated by `;`, print
  `R <the value of the guard>`, that of `APART` times its own size.
- `F <says> <shell>.<wall>,…` adds a face, and `CREDIT <shell>` prints `C <walls>` of the faces so far; `T <name>`
  starts a case with no faces and prints `T <name>`.
-/

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => mkRat n.toInt! d.toNat!
  | _ => 0

def text (r : Rat) : String := s!"{r.num}/{r.den}"

def items (s : String) : List String := if s = "-" then [] else s.splitOn ","
def numbers (s : String) : List Rat := (items s).map number
def listText (l : List Nat) : String := if l.isEmpty then "-" else ",".intercalate (l.map toString)
def bits (s : String) : Bool × Bool := (s.startsWith "1", s.endsWith "1")

def placedText : VertexOwner.Placement → String
  | .faces => "faces - -"
  | .nothing => "nothing - -"
  | .point i marks => s!"point {i} {listText marks}"
  | .diameter planes => s!"diameter {listText planes} -"
  | .wall planes => s!"wall {listText planes} -"
  | .marked planes marks => s!"marked {listText planes} {listText marks}"

def facesOf : String → VertexOwner.Faces
  | "one" => .one
  | "several" => .several
  | _ => .line

def sideOf (s : String) : VertexOwner.Side :=
  match s.splitOn "." with
  | [shell, wall] => ⟨shell.toNat!, wall.toNat!⟩
  | _ => ⟨0, 0⟩

def lists (s : String) : List (List Nat) := (s.splitOn ";").map fun l => (items l).map String.toNat!
def pairOf (s : String) : Rat × Rat :=
  match numbers s with
  | [x, y] => (x, y)
  | _ => (0, 0)
def ownText (faces solids : List (List Nat)) : String :=
  let owners := VertexOwner.owners faces solids
  let places := (List.range solids.length).filter fun i => owners.contains (solids.getD i [])
  let says := faces.map fun face => listText (VertexOwner.said (fun a b => a % 10 == b % 10) face owners)
  s!"O {listText places} {";".intercalate says}"

def rowOf (s : String) : VertexOwner.Row :=
  match numbers s with
  | [x, y, z] => ⟨x, y, z⟩
  | _ => ⟨0, 0, 0⟩

def value (r : Rat) : List String := [s!"R {text r}"]

def runLine (faces : List VertexOwner.Face) (line : String) : List VertexOwner.Face × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (faces, [])
  | ["T", name] => ([], [s!"T {name}"])
  | ["V", known, points, planes] =>
    let points := (items points).map fun s => (⟨(bits s).1, (bits s).2⟩ : VertexOwner.Point)
    let planes := (items planes).map fun s => (⟨(bits s).1, (s.toList.getD 1 '0') = '1', (bits s).2⟩ : VertexOwner.Plane)
    (faces, [s!"P {placedText (VertexOwner.placeVertex (facesOf known) points planes)}"])
  | ["TRIM", r, s, c] => (faces, value (VertexOwner.trim (number r) (number s) (number c)))
  | ["PAST", r, s, c, both] => (faces, value (VertexOwner.past (number r) (number s) (number c) (number both != 0)))
  | ["WALL", length, trims] => (faces, value (VertexOwner.wall (number length) (numbers trims)))
  | ["RIM", shift] => (faces, value (VertexOwner.rim (number shift)))
  | ["CAP", radius] => (faces, value (VertexOwner.cap (number radius)))
  | ["BETWEEN", distance, squares] => (faces, value (VertexOwner.between (number distance) (number squares)))
  | ["ONCE", past, rest] => (faces, value (VertexOwner.once (number past) (number rest)))
  | ["RING", major, minors] => (faces, value (VertexOwner.ring (number major) (numbers minors)))
  | ["QUARTER", past, quarter, radius] =>
    (faces, value (VertexOwner.quarterRoom (number past) (number quarter) (number radius)))
  | ["RISE", rise, length] => (faces, value (VertexOwner.riseRoom (number rise) (number length)))
  | ["SIDE", drawn, moved, distance] =>
    (faces, value (VertexOwner.sideRoom (number drawn) (number moved) (number distance)))
  | ["ARC", chord, radius, moved, distance] =>
    (faces, value (VertexOwner.arcRoom (number chord) (number radius) (number moved) (number distance)))
  | ["TURN", sine, distance] => (faces, value (VertexOwner.turnRoom (number sine) (number distance)))
  | ["WAY", area, chords, radii] =>
    (faces, value (VertexOwner.wayRoom (number area) ((numbers chords).zip (numbers radii))))
  | ["BOX", size, farthest] => (faces, value (VertexOwner.box (number size) (number farthest)))
  | ["GAP", under, over, room] => (faces, value (VertexOwner.gap (numbers under) (numbers over) (number room)))
  | ["BLEND", edge, radius, over, room] =>
    (faces, value (VertexOwner.gap (VertexOwner.swell (numbers edge) (number radius)) (numbers over) (number room)))
  | ["AHEAD", side, hollow] => (faces, value (VertexOwner.ahead (pairOf side) (pairOf hollow)))
  | ["OWN", piece, solids] => (faces, [ownText (lists piece) (lists solids)])
  | ["LEFT", values] => (faces, value (VertexOwner.residual (numbers values)))
  | ["APART", rows, r] => (faces, value (VertexOwner.isolation ((rows.splitOn ";").map rowOf) (number r)))
  | ["F", says, sides] => (faces ++ [⟨says = "1", (items sides).map sideOf⟩], [])
  | ["CREDIT", shell] => (faces, [s!"C {listText (VertexOwner.credit shell.toNat! faces)}"])
  | _ => (faces, [s!"E {line}"])

def main (args : List String) : IO Unit := do
  let lines ← IO.FS.lines (args.headD "trace.txt")
  let stdout ← IO.getStdout
  let mut faces : List VertexOwner.Face := []
  for line in lines do
    let (next, out) := runLine faces line
    faces := next
    for o in out do
      stdout.putStrLn o
