import Anchors
import Writings
import Nesting

/-!
Oracle for `Anchors`, `Writings` and `Nesting`: replays a trace and prints what the models decide, one line per
question. `anchor-rules.differential.test.ts`, `writings.differential.test.ts` and `nesting.differential.test.ts` write
the traces and compare the TypeScript with these goldens.

Every number is a whole one; `<d>` is what those after it are divided by. A place is three numbers, or `-` for none.

- `T <name>` starts a group and prints it.
- `A <value>:<structure> …` prints `A <place> …`: the answers that may be combined with the first.
- `V <d> <value> <v0> <v1> …` prints `V <place> …`, the answers a picture at the value is combined from, and
  `W <weight> …`, how much each counts, as fractions; `V -` alone for no picture.
- `R <d> <n> <numbers of n places before, then after>` prints `R <0|1>`: whether they are in another order.
- `L <d> <first> <n> <numbers of all places before, then after>` prints `L <0|1>`: whether the loop of `n` starts at
  another corner.
- `M <bound> <list>/<list>… <places>` prints `M <0|1>`: whether what meets stays together. A list is `0,3,4`.
- `O <d> <x> <y> <z> <x'> <y'> <z'> <reversed> <twin>` prints `O <sense> <0|1>`: whether the normals of two planes are
  the same or opposite, and whether two faces on them have one outside.
- `N <most> <tree>` prints `N <0|1>`: whether the tree is nested deeper than `most`. `(()(()))` is a list of two.
-/
open Anchors

/-- `still`, `orderLimit` and `reach` in the TypeScript. -/
def still : Rat := 1 / 1000000
def limit : Nat := 1024
def reach : Rat := 32

def bit (b : Bool) : String := if b then "1" else "0"

def fraction (q : Rat) : String := if q.den = 1 then toString q.num else s!"{q.num}/{q.den}"

def numbers (d : String) (l : List String) : Array Rat :=
  (l.map fun s => (s.toInt! : Rat) / (d.toNat! : Rat)).toArray

def placeAt (a : Array Rat) (first i : Nat) : Place :=
  let at_ := (first + i) * 3
  ⟨a.getD at_ 0, a.getD (at_ + 1) 0, a.getD (at_ + 2) 0⟩

def places : List String → List (Option Place)
  | "-" :: r => none :: places r
  | x :: y :: z :: r => some ⟨x.toInt!, y.toInt!, z.toInt!⟩ :: places r
  | _ => []

def spaced (l : List String) : String := " ".intercalate l

/-- Places worked out once: the middle of a list is the same for all of them. -/
def kept (n : Nat) (p : Nat → Place) : Nat → Place :=
  let a := (Array.range n).map p
  fun i => a.getD i ⟨0, 0, 0⟩

/-- A tree from its parentheses, by the lists that are open, the innermost first. -/
def treeOf (s : String) : List Tree :=
  let step (open_ : List (List Tree)) (c : Char) : List (List Tree) :=
    match c, open_ with
    | '(', _ => [] :: open_
    | ')', inner :: outer :: rest => (.node inner.reverse :: outer) :: rest
    | _, _ => open_
  ((s.foldl step [[]]).headD []).reverse

def runLine (line : String) : List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => []
  | ["T", name] => [s!"T {name}"]
  | "A" :: answers =>
    let as := (answers.map fun s =>
      match s.splitOn ":" with
      | [v, k] => (⟨(v.toInt! : Rat), k.toNat!⟩ : Answer)
      | _ => default).toArray
    [spaced ("A" :: (admitted as.size (as.getD · default)).map toString)]
  | "V" :: d :: v :: vs =>
    let value := (numbers d [v]).getD 0 0
    let at_ := numbers d vs
    match chosen reach at_.size (at_.getD · 0) value with
    | none => ["V -"]
    | some l => [spaced ("V" :: l.map toString), spaced ("W" :: (weights (l.map (at_.getD · 0)) value).map fraction)]
  | "R" :: d :: n :: r =>
    let a := numbers d r
    let n := n.toNat!
    let (p, q) := (placeAt a 0, placeAt a n)
    let (mp, mq) := (middle n p, middle n q)
    let about (m a : Place) : Place := ⟨a.x - m.x, a.y - m.y, a.z - m.z⟩
    -- `reordered` with each middle worked out once.
    [s!"R {bit (reorderedAbout still limit n (kept n fun i => about mp (p i)) (kept n fun i => about mq (q i)))}"]
  | "L" :: d :: first :: n :: r =>
    let a := numbers d r
    let first := first.toNat!
    [s!"L {bit (turned still limit n.toNat! (placeAt a first) (placeAt a (a.size / 6 + first)))}"]
  | "M" :: bound :: lists :: r =>
    let corners := (places r).toArray
    let meetings := (lists.splitOn "/").map fun l => (l.splitOn ",").map String.toNat!
    [s!"M {bit (together bound.toInt! (corners.getD · none) meetings)}"]
  | ["O", d, x, y, z, x', y', z', reversed, twin] =>
    match numbers d [x, y, z, x', y', z'] |>.toList with
    | [x, y, z, x', y', z'] =>
      let sense := senseOf (Normal.dot ⟨x, y, z⟩ ⟨x', y', z'⟩)
      [s!"O {sense} {bit (sameSide sense (reversed == "1") (twin == "1"))}"]
    | _ => [s!"ERROR {line}"]
  | ["N", most, tree] => [s!"N {bit (deeper most.toNat! (treeOf tree))}"]
  | _ => [s!"ERROR {line}"]

def main (args : List String) : IO Unit := do
  let stdout ← IO.getStdout
  for line in ← IO.FS.lines (args.headD "trace.txt") do
    for out in runLine line do
      stdout.putStrLn out
