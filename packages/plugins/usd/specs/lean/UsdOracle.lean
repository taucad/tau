import Usd
import UsdJoints

/-!
Oracle for `Usd` and `UsdJoints`: replays a trace and prints what the models decide. `rules.differential.test.ts`
writes the trace and compares the TypeScript with the golden. Numbers are `<numerator>/<denominator>`, `-` is "none".

Commands:
- `T <name>` starts a case with no joints and prints `T <name>`.
- `J <own> <leader> <ratio> <below>` adds a joint.
- `POSITIONS` prints `P <round> <position> …`; `round` is 1 when some joints go round in a circle.
- `BELOW <joint>` prints `B <joint>,…`, or `B round`.
- `ARC <arc> <depth> <order> <arc> <depth> <order>` prints `A <`, `A =` or `A >`.
- `LIST <weaker> <explicit> <delete> <add> <prepend> <append> <reorder>` prints `L <items>`. An item is `<key>:<mark>`:
  the mark tells which of two with the same key was kept. `.` is an empty list.
-/

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => mkRat n.toInt! d.toNat!
  | _ => 0

def text (r : Rat) : String := s!"{r.num}/{r.den}"

def optionOf (s : String) : Option Nat := if s = "-" then none else some s.toNat!

def itemsOf (s : String) : List (String × String) :=
  if s = "." then [] else (s.splitOn ",").map fun item =>
    match item.splitOn ":" with
    | [key, mark] => (key, mark)
    | _ => (item, "")

def itemsText (items : List (String × String)) : String :=
  if items.isEmpty then "." else ",".intercalate (items.map fun (key, mark) => s!"{key}:{mark}")

def runLine (joints : Array Usd.Joint) (line : String) : Array Usd.Joint × List String :=
  let joint (i : Nat) := joints.getD i { own := 0 }
  match line.splitOn " " with
  | ["T", name] => (#[], [s!"T {name}"])
  | ["J", own, leader, ratio, below] =>
    (joints.push ⟨number own, (optionOf leader).map (·, number ratio), optionOf below⟩, [])
  | ["POSITIONS"] =>
    let (found, round) := Usd.positions joint joints.size
    (joints, [" ".intercalate ("P" :: (if round then "1" else "0") :: found.map text)])
  | ["BELOW", start] =>
    (joints, [match Usd.chainOf joint joints.size (optionOf start) with
      | none => "B round"
      | some chain => s!"B {",".intercalate (chain.map toString)}"])
  | ["ARC", a, b, c, d, e, f] =>
    let way := Usd.compare ⟨a.toNat!, b.toNat!, c.toNat!⟩ ⟨d.toNat!, e.toNat!, f.toNat!⟩
    (joints, [if way < 0 then "A <" else if way = 0 then "A =" else "A >"])
  | ["LIST", weaker, explicit, delete, add, prepend, append, reorder] =>
    let op : Usd.Op (String × String) :=
      { explicit := if explicit = "-" then none else some (itemsOf explicit), delete := itemsOf delete,
        add := itemsOf add, prepend := itemsOf prepend, append := itemsOf append, reorder := itemsOf reorder }
    (joints, [s!"L {itemsText (Usd.apply (·.1) (itemsOf weaker) op)}"])
  | _ => (joints, [s!"E {line}"])

def main (args : List String) : IO Unit := do
  let mut joints : Array Usd.Joint := #[]
  for line in ← IO.FS.lines (args.headD "trace.txt") do
    let (next, out) := runLine joints line
    joints := next
    for o in out do
      IO.println o
