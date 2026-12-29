import Check

/-!
Counts problems with the proved definition, `Part.count`, and prints every sum. The Rust code counts the same problems
(`core/analysis/examples/checked.rs`), and the two outputs have to be equal.

A problem is
- `A <values of a node> <nodes> <materials>`
- `C <eight nodes> <how full> <material> <share…>` for each cube, the share corner by corner
- `S <load> <held> <pull> <value> <film>` for each value, node by node
- `E`

The output of a problem is `none`, or `W <work>`, `F <energy of films> <their cost>`, `R <rest>` and for each material
`M <number> <energies> <costs>`: table by table, each product of two of its numbers once.

A material is
- `T <values of a node> <its numbers, row by row>`
- `P <number> <power>…`: what pays for its tables, in the order of `M`, each number divided by two to the power
- `E`

The output is `K <the tables>` in steps of `2 ^ -20`, and `P enough` or `P too little`.
-/
namespace Analysis

def whole (q : Rat) : String := if q.den = 1 then toString q.num else s!"{q.num}/{q.den}"

structure Reading where
  axes : Nat := 0
  materials : Nat := 0
  cells : Array Cell := #[]
  spots : Array Spot := #[]
  entries : Array Rat := #[]

/-- Every place in the tables, in the order of the sums. -/
def places (T : Kind) : List (Nat × Nat × Nat) := (List.range T.tables).flatMap fun k => (List.range (T.size k)).flatMap fun i =>
  ((List.range (T.size k)).filter (i ≤ ·)).map fun j => (k, i, j)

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
      let all (of : Nat → Table) : List String := (places part.kind).map fun (k, i, j) => whole (of k i j)
      " ".intercalate (all (c.energy m) ++ all (c.cost m))
    [s!"W {whole c.work}", s!"F {whole c.filmEnergy} {whole c.filmCost}", s!"R {whole c.rest}"]
      ++ (List.range r.materials).map fun m => s!"M {m} {row m}"

/-- `Firm`, worked out. -/
def firm : Nat → Array (Array Rat) → Bool
  | 0, _ => true
  | n + 1, A =>
    let at_ (i j : Nat) : Rat := (A.getD i #[]).getD j 0
    decide (0 < at_ n n) && firm n ((Array.range n).map fun i => (Array.range n).map fun j => Table.less at_ n i j)

def nearest (q : Rat) : Int := (q + 1 / 2).floor

def weigh (axes : Nat) (entries pays : Array Rat) : List String :=
  let T := if axes = 3 then solid else flux
  let C : Table := fun i j => entries.getD (i * (if axes = 3 then 6 else 3) + j) 0
  let K := if axes = 3 then Elastic.tables C else Cube.tables C
  let all := (places T).zip pays.toList
  let J (k : Nat) : Table := fun i j => ((all.find? fun p => p.1 = (k, min i j, max i j)).map (·.2)).getD 0
  let enough := (List.range T.tables).all fun k =>
    let n := T.size k
    firm (n + n) ((Array.range (n + n)).map fun i => (Array.range (n + n)).map fun j => tied n (K k) (J k) i j)
  [s!"K {" ".intercalate ((places T).map fun (k, i, j) => toString (nearest (K k i j * 2 ^ 20)))}", s!"P {if enough then "enough" else "too little"}"]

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
  | some "T", size =>
    unless size = 37 ∨ size = 10 do throw (IO.userError s!"not a material: {line}")
    return { axes := n[0]!.toNat, entries := (n.extract 1 size).map Rat.ofInt }
  | some "P", size =>
    let pays := (Array.range (size / 2)).map fun i => (n[2 * i]! : Rat) / 2 ^ n[2 * i + 1]!.toNat
    for out in weigh r.axes r.entries pays do IO.println out
    return r
  | some "S", 5 => return { r with spots := r.spots.push ⟨(n[0]! : Int), n[1]! == 1, n[2]!.toNat, (n[3]! : Int), (n[4]! : Int)⟩ }
  | some "E", 0 =>
    if r.entries.isEmpty then for out in r.answer do IO.println out
    return {}
  | _, _ => throw (IO.userError s!"not a line: {line}")

end Analysis

def main (args : List String) : IO Unit := do
  let mut r : Analysis.Reading := {}
  for line in (← IO.FS.lines (args.headD "")) do r ← r.take line
