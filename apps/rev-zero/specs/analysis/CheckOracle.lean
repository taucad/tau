import Check

/-!
Counts problems with the proved definition, `Part.count`, and prints every sum. The Rust code counts the same problems
(`core/analysis/examples/checked.rs`), and the two outputs have to be equal.

A problem is
- `A <values of a node> <nodes> <materials>`
- `C <eight nodes> <how full> <material> <share…>` for each cube, the share corner by corner
- `S <load> <held> <pull> <value> <film>` for each value, node by node
- `E`

The output is `none`, or `W <work>`, `F <energy of films> <their cost>`, `R <rest>` and for each material
`M <number> <four energies> <four costs>`.
-/
namespace Analysis

def whole (q : Rat) : String := if q.den = 1 then toString q.num else s!"{q.num}/{q.den}"

structure Reading where
  axes : Nat := 0
  materials : Nat := 0
  cells : Array Cell := #[]
  spots : Array Spot := #[]

def Reading.answer (r : Reading) : List String :=
  let spots := r.spots
  let part : Part := {
    kind := if r.axes = 3 then solid else flux
    cells := r.cells.toList
    spots := fun i => spots.getD i ⟨0, false, 0, 0, 0⟩
    many := spots.size }
  match part.count with
  | none => ["none"]
  | some c =>
    let row (m : Nat) : String :=
      " ".intercalate (((List.finRange 4).map fun j => whole (c.energy m j)) ++ (List.finRange 4).map fun j => whole (c.cost m j))
    [s!"W {whole c.work}", s!"F {whole c.filmEnergy} {whole c.filmCost}", s!"R {whole c.rest}"]
      ++ (List.range r.materials).map fun m => s!"M {m} {row m}"

def Reading.take (r : Reading) (line : String) : IO Reading := do
  let words := line.splitOn " "
  let some numbers := (words.drop 1).mapM String.toInt? | throw (IO.userError s!"not numbers: {line}")
  let n := numbers.toArray
  match words.head?, n.size with
  | some "A", 3 => return { axes := n[0]!.toNat, materials := n[2]!.toNat }
  | some "C", size =>
    unless size = 10 + 8 * r.axes do throw (IO.userError s!"not a cube: {line}")
    let axes := r.axes
    return { r with cells := r.cells.push {
      corner := fun c => n[c.val]!.toNat, full := n[8]!.toNat, material := n[9]!.toNat
      share := fun c a => (n.getD (10 + c.val * axes + a) 0 : Int) } }
  | some "S", 5 => return { r with spots := r.spots.push ⟨(n[0]! : Int), n[1]! == 1, n[2]!.toNat, (n[3]! : Int), (n[4]! : Int)⟩ }
  | some "E", 0 => for out in r.answer do IO.println out
                   return {}
  | _, _ => throw (IO.userError s!"not a line: {line}")

end Analysis

def main (args : List String) : IO Unit := do
  let mut r : Analysis.Reading := {}
  for line in (← IO.FS.lines (args.headD "")) do r ← r.take line
