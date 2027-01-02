import VertexOwner
import Room
import Root
import Line
import Held

/-!
Oracle for `VertexOwner`, `Room`, `Root`, `Line` and `Held`: replays a trace and prints what the models decide.
`owner.differential.test.ts`, `room.differential.test.ts`, `root.differential.test.ts`, `line.differential.test.ts` and
`held.differential.test.ts` write the traces and compare the TypeScript with these goldens. Numbers are
`<numerator>/<denominator>`; a list is separated by commas, and `-` is an empty one.

Commands:
- `V <one|several|line> <points> <planes>`, each point `<own><holds>` and each plane `<own><diameter>` in bits, prints
  `P <what places the vertex> <its points or planes> <the marked ones>`.
- `TRIM <radius> <sine> <cosine>`, `WALL <length> <trims>`, `RIM <shift>`, `BETWEEN <distance> <squares>`,
  `ONCE <past> <rest>`, `RING <major> <minors>`, `QUARTER <past> <quarter> <radius>`,
  `RISE <rise> <length>`, `LEAN <across> <rise> <length>`, `BOX <size> <farthest>`, `GAP <points> <points> <room>` and `BLEND <points> <radius> <points> <room>` print
  `R <the value of the guard>`.
- `AHEAD <side> <hollow>`, each `<x>,<y>`, prints `R <the product>`.
- `OWN <faces> <solids>`, each a list of lists separated by `;`, prints `O <solids> <what each face says>`: the solids
  by their places, and the faces' surfaces, separated by `;`. Two surfaces are the same where their last digits are.
- `LEFT <residuals>` and `APART <gradients> <radius>`, the gradients `<x>,<y>,<z>` separated by `;`, print
  `R <the value of the guard>`, that of `APART` times its own size.
- `CROSS <a> <b> <c> <root> <side>` prints both crossings of a line and a quadric, each as `R <where on the line>`.
- `PLANES <normals>` of three planes, `PAIR <normals>` of two and `SLOPE <normal and line>`, each vector `<x>,<y>,<z>` and
  the two or three separated by `;`, print `R <the value of the guard>`.
- `WAY <sides> <sides>` prints `R <the value of the guard>` for an outline at the base and now. A side is `<ax>,<ay>,<bx>,<by>`
  and of an arc also `,<cx>,<cy>,<r>,<turn>,<sweep>`; they are separated by `;`.
- `ALONG <directions>` of two prints `R <the square of the sine between them>`.
- `SPIN <images> <images> <directions>` prints `R <the square of a length>`: how far the second direction is from where the
  first has turned to, which the images of the three axes at the base and now tell.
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

def outlineOf (s : String) : List VertexOwner.OutlineSide :=
  (s.splitOn ";").map fun side =>
    match numbers side with
    | [ax, ay, bx, by'] => ⟨(ax, ay), (bx, by'), none⟩
    | [ax, ay, bx, by', cx, cy, r, turn, sweep] => ⟨(ax, ay), (bx, by'), some ((cx, cy), r, turn, sweep)⟩
    | _ => ⟨(0, 0), (0, 0), none⟩

def value (r : Rat) : List String := [s!"R {text r}"]

def runLine (faces : List VertexOwner.Face) (line : String) : List VertexOwner.Face × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (faces, [])
  | ["T", name] => ([], [s!"T {name}"])
  | ["V", known, points, planes] =>
    let points := (items points).map fun s => (⟨(bits s).1, (bits s).2⟩ : VertexOwner.Point)
    let planes := (items planes).map fun s => (⟨(bits s).1, (bits s).2⟩ : VertexOwner.Plane)
    (faces, [s!"P {placedText (VertexOwner.placeVertex (facesOf known) points planes)}"])
  | ["TRIM", r, s, c] => (faces, value (VertexOwner.trim (number r) (number s) (number c)))
  | ["WALL", length, trims] => (faces, value (VertexOwner.wall (number length) (numbers trims)))
  | ["RIM", shift] => (faces, value (VertexOwner.rim (number shift)))
  | ["BETWEEN", distance, squares] => (faces, value (VertexOwner.between (number distance) (number squares)))
  | ["ONCE", past, rest] => (faces, value (VertexOwner.once (number past) (number rest)))
  | ["RING", major, minors] => (faces, value (VertexOwner.ring (number major) (numbers minors)))
  | ["QUARTER", past, quarter, radius] =>
    (faces, value (VertexOwner.quarterRoom (number past) (number quarter) (number radius)))
  | ["RISE", rise, length] => (faces, value (VertexOwner.riseRoom (number rise) (number length)))
  | ["LEAN", across, rise, length] => (faces, value (VertexOwner.leanRoom (number across) (number rise) (number length)))
  | ["BOX", size, farthest] => (faces, value (VertexOwner.box (number size) (number farthest)))
  | ["GAP", under, over, room] => (faces, value (VertexOwner.gap (numbers under) (numbers over) (number room)))
  | ["BLEND", edge, radius, over, room] =>
    (faces, value (VertexOwner.gap (VertexOwner.swell (numbers edge) (number radius)) (numbers over) (number room)))
  | ["AHEAD", side, hollow] => (faces, value (VertexOwner.ahead (pairOf side) (pairOf hollow)))
  | ["OWN", piece, solids] => (faces, [ownText (lists piece) (lists solids)])
  | ["LEFT", values] => (faces, value (VertexOwner.residual (numbers values)))
  | ["APART", rows, r] => (faces, value (VertexOwner.isolation ((rows.splitOn ";").map rowOf) (number r)))
  | ["CROSS", a, b, c, root, side] =>
    let found := VertexOwner.crossings (number a) (number b) (number c) (number root) (number side)
    (faces, value found.1 ++ value found.2)
  | ["PLANES", rows] =>
    match (rows.splitOn ";").map rowOf with
    | [a, b, c] => (faces, value (VertexOwner.divisorRoom (VertexOwner.triple a b c)))
    | _ => (faces, [s!"E {line}"])
  | ["PAIR", rows] =>
    match (rows.splitOn ";").map rowOf with
    | [a, b] => (faces, value (VertexOwner.divisorRoom (VertexOwner.planesDivisor a b)))
    | _ => (faces, [s!"E {line}"])
  | ["SLOPE", rows] =>
    match (rows.splitOn ";").map rowOf with
    | [n, d] => (faces, value (VertexOwner.divisorRoom (VertexOwner.dot n d)))
    | _ => (faces, [s!"E {line}"])
  | ["WAY", base, now] => (faces, value (VertexOwner.wayRoom (outlineOf base) (outlineOf now)))
  | ["ALONG", rows] =>
    match (rows.splitOn ";").map rowOf with
    | [n, d] => (faces, value (VertexOwner.sineSquare n d))
    | _ => (faces, [s!"E {line}"])
  | ["SPIN", base, now, directions] =>
    match (base.splitOn ";").map rowOf, (now.splitOn ";").map rowOf, (directions.splitOn ";").map rowOf with
    | [a, b, c], [i, j, k], [x, drawn] => (faces, value (VertexOwner.turnedFrom ⟨(a, b, c), (i, j, k)⟩ x drawn))
    | _, _, _ => (faces, [s!"E {line}"])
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
