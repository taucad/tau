import DrawnTable

/-!
Oracle for `DrawnTable`: replays a trace and prints what the model decides. `drawn-check.differential.test.ts` writes
the traces and compares the TypeScript with these goldens. Numbers are `<numerator>/<denominator>`. Where the model
needs a root it gets one from below, to within 2^-40.

Commands:
- `T <name>` starts a case and prints `T <name>`.
- `F <u0> <u1> <v0> <v1>` starts a face with its box; `P <origin> <x> <y>`, nine numbers, places it on a plane.
- `O` starts a loop of it; `L <p> <q>` adds a line, `A <centre> <radius> <p> <q> <minor|major|whole>` an arc.
- `FACES` prints for each face `F <outside> <crossing> <hole>`, 0 or 1 each.
- `BOTH` prints `S <0|1>`: whether the first two faces lie over each other.
-/
open DrawnTable

structure Read where
  box : Box Rat
  frame : Frame Rat
  /-- Newest first, as are the trims of each. -/
  loops : List (List (Curve Rat))

structure St where
  /-- Newest first. -/
  faces : List Read := []

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => mkRat n.toInt! d.toNat!
  | _ => 0

partial def natRoot (n : Nat) : Nat :=
  let rec go (x : Nat) : Nat := let y := (x + n / x) / 2; if y < x then go y else x
  if n = 0 then 0 else go n

def root (x : Rat) : Rat :=
  if x ≤ 0 then 0 else mkRat (natRoot (x.num.toNat * 2 ^ 80 / x.den)) (2 ^ 40)

def limits : Limits Rat := ⟨1 / 10000, 1 / 1000000000, ⟨225 / 353, 272 / 353⟩⟩

def slackOf (a b : Rat) : Rat := high (1 / 1000000) ((b - a) / 10000)

def loopBox (loop : List (Curve Rat)) : Box Rat :=
  match loop.map boxOf with
  | [] => ⟨0, 0, 0, 0⟩
  | b :: rest => rest.foldl (fun m c => ⟨low m.u0 c.u0, high m.u1 c.u1, low m.v0 c.v0, high m.v1 c.v1⟩) b

def area (loop : List (Curve Rat)) : Rat := let b := loopBox loop; (b.u1 - b.u0) * (b.v1 - b.v0)

/-- The loops with the largest first: the earliest of equals. -/
def largestFirst : List (List (Curve Rat)) → List (List (Curve Rat))
  | [] => []
  | loop :: rest =>
    match largestFirst rest with
    | [] => [loop]
    | best :: others => if area loop < area best then best :: loop :: others else loop :: best :: others

def faceOf (r : Read) : Face Rat :=
  let loops := largestFirst (r.loops.reverse.map List.reverse)
  { box := r.box
    slack := ⟨slackOf r.box.u0 r.box.u1, slackOf r.box.v0 r.box.v1⟩
    outline := loops.headD []
    holes := loops.drop 1 }

def bit (b : Bool) : String := if b then "1" else "0"

def spanOf : String → Span
  | "minor" => .minor
  | "major" => .major
  | _ => .whole

def add (st : St) (c : Curve Rat) : St :=
  match st.faces with
  | { box, frame, loops := loop :: loops } :: rest => ⟨⟨box, frame, (c :: loop) :: loops⟩ :: rest⟩
  | _ => st

def runLine (st : St) (line : String) : St × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (st, [])
  | ["T", name] => ({}, [s!"T {name}"])
  | ["F", a, b, c, d] =>
    (⟨⟨⟨number a, number b, number c, number d⟩, ⟨⟨0, 0, 0⟩, ⟨1, 0, 0⟩, ⟨0, 1, 0⟩⟩, []⟩ :: st.faces⟩, [])
  | ["P", a, b, c, d, e, f, g, h, i] =>
    match st.faces with
    | face :: rest =>
      let frame := ⟨⟨number a, number b, number c⟩, ⟨number d, number e, number f⟩, ⟨number g, number h, number i⟩⟩
      (⟨{ face with frame } :: rest⟩, [])
    | [] => (st, [s!"E {line}"])
  | ["O"] =>
    match st.faces with
    | face :: rest => (⟨{ face with loops := [] :: face.loops } :: rest⟩, [])
    | [] => (st, [s!"E {line}"])
  | ["L", a, b, c, d] => (add st (.line ⟨number a, number b⟩ ⟨number c, number d⟩), [])
  | ["A", a, b, r, c, d, e, f, span] =>
    (add st (.arc ⟨number a, number b⟩ (number r) ⟨number c, number d⟩ ⟨number e, number f⟩ (spanOf span)), [])
  | ["FACES"] =>
    (st, st.faces.reverse.map fun r =>
      let f := faceOf r
      s!"F {bit (outside f)} {bit (crossing limits root f)} {bit (misplaced limits root f)}")
  | ["BOTH"] =>
    match st.faces.reverse with
    | a :: b :: _ =>
      let samples := samplesIn limits.e (sharedBox a.frame b.frame a.box b.box)
      (st, [s!"S {bit (overlap limits.e ((faceOf a).on limits root a.frame) ((faceOf b).on limits root b.frame) samples)}"])
    | _ => (st, [s!"E {line}"])
  | _ => (st, [s!"E {line}"])

def main (args : List String) : IO Unit := do
  let lines ← IO.FS.lines (args.headD "trace.txt")
  let stdout ← IO.getStdout
  let mut st : St := {}
  for line in lines do
    let (st', out) := runLine st line
    st := st'
    for o in out do
      stdout.putStrLn o
