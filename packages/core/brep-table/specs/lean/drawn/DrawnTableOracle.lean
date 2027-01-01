import DrawnTable

/-!
Oracle for `DrawnTable`: replays a trace and prints what the model decides. `drawn-check.differential.test.ts` writes
the traces and compares the TypeScript with these goldens. Numbers are `<numerator>/<denominator>`. Where the model
needs a root it gets one from below, to within 2^-40.

Commands:
- `T <name>` starts a case and prints `T <name>`.
- `F <u0> <u1> <v0> <v1>` starts a face with its box; `P <origin> <x> <y>`, nine numbers, places it on a plane.
- `W <origin>`, three numbers, is where the base has the face; without it the face is there as in the step.
- `R` turns the face's outside round; `J` says that edges join the faces of the case.
- `O <0|1>` starts a loop of it, 1 for one flagged as its outer loop; `L <p> <q>` adds a line, `A <centre> <radius> <p> <q> <minor|major|whole>` an arc.
- `FACES` prints for each face `F <outside> <crossing> <hole>`, 0 or 1 each.
- `BOTH` prints `S <base> <step>`, 0 or 1 each, for the first two faces: whether the base has a finding in the pair, and
  whether the step is refused whichever of the two it wrote, for the pair or because each face has a trim outside its box.
-/
open DrawnTable

structure Read where
  box : Box Rat
  frame : Frame Rat
  /-- Newest first, as are the trims of each; with each, whether it is flagged as the outer loop. -/
  loops : List (Bool × List (Curve Rat))
  /-- The origin of its frame in the base. -/
  was : Option (Vec Rat) := none
  reversed : Bool := false

structure St where
  /-- Newest first. -/
  faces : List Read := []
  joined : Bool := false

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => mkRat n.toInt! d.toNat!
  | _ => 0

partial def natRoot (n : Nat) : Nat :=
  let rec go (x : Nat) : Nat := let y := (x + n / x) / 2; if y < x then go y else x
  if n = 0 then 0 else go n

def root (x : Rat) : Rat :=
  if x ≤ 0 then 0 else mkRat (natRoot (x.num.toNat * 2 ^ 80 / x.den)) (2 ^ 40)

def slackOf (a b : Rat) : Rat := high (1 / 1000000) ((b - a) / 10000)

def area (loop : List (Curve Rat)) : Rat := let b := loopBox loop; (b.u1 - b.u0) * (b.v1 - b.v0)

/-- The loops with the largest first: the earliest of equals. -/
def largestFirst : List (List (Curve Rat)) → List (List (Curve Rat))
  | [] => []
  | loop :: rest =>
    match largestFirst rest with
    | [] => [loop]
    | best :: others => if area loop < area best then best :: loop :: others else loop :: best :: others

/-- The outer loop first: the one flagged so, or the largest where none is, or more than one. -/
def outerFirst (loops : List (Bool × List (Curve Rat))) : List (List (Curve Rat)) :=
  match loops.filter (·.1) with
  | [outer] => outer.2 :: (loops.filter (!·.1)).map (·.2)
  | _ => largestFirst (loops.map (·.2))

def faceOf (r : Read) : Face Rat :=
  let loops := outerFirst (r.loops.reverse.map fun (flag, loop) => (flag, loop.reverse))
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
  | face :: rest =>
    match face.loops with
    | (flag, loop) :: loops => { st with faces := { face with loops := (flag, c :: loop) :: loops } :: rest }
    | [] => st
  | [] => st

def runLine (st : St) (line : String) : St × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (st, [])
  | ["T", name] => ({}, [s!"T {name}"])
  | ["F", a, b, c, d] =>
    let box := ⟨number a, number b, number c, number d⟩
    ({ st with faces := { box, frame := ⟨⟨0, 0, 0⟩, ⟨1, 0, 0⟩, ⟨0, 1, 0⟩⟩, loops := [] } :: st.faces }, [])
  | ["J"] => ({ st with joined := true }, [])
  | ["R"] =>
    match st.faces with
    | face :: rest => ({ st with faces := { face with reversed := true } :: rest }, [])
    | [] => (st, [s!"E {line}"])
  | ["P", a, b, c, d, e, f, g, h, i] =>
    match st.faces with
    | face :: rest =>
      let frame := ⟨⟨number a, number b, number c⟩, ⟨number d, number e, number f⟩, ⟨number g, number h, number i⟩⟩
      ({ st with faces := { face with frame } :: rest }, [])
    | [] => (st, [s!"E {line}"])
  | ["W", a, b, c] =>
    match st.faces with
    | face :: rest => ({ st with faces := { face with was := some ⟨number a, number b, number c⟩ } :: rest }, [])
    | [] => (st, [s!"E {line}"])
  | ["O", flag] =>
    match st.faces with
    | face :: rest => ({ st with faces := { face with loops := (flag == "1", []) :: face.loops } :: rest }, [])
    | [] => (st, [s!"E {line}"])
  | ["L", a, b, c, d] => (add st (.line ⟨number a, number b⟩ ⟨number c, number d⟩), [])
  | ["A", a, b, r, c, d, e, f, span] =>
    (add st (.arc ⟨number a, number b⟩ (number r) ⟨number c, number d⟩ ⟨number e, number f⟩ (spanOf span)), [])
  | ["FACES"] =>
    (st, st.faces.reverse.map fun r =>
      let f := faceOf r
      s!"F {bit (outside f)} {bit (crossing limits root f)} {bit (misplaced limits f)}")
  | ["BOTH"] =>
    match st.faces.reverse with
    | a :: b :: _ =>
      let say (f g : Frame Rat) (known : Option Bool) : Bool × Bool :=
        let samples := samplesIn limits.e (sharedBox f g a.box b.box)
        let (one, two) := ((faceOf a).on limits f, (faceOf b).on limits g)
        let (n, m) := (f.out a.reversed, g.out b.reversed)
        let touches := rested limits.e one two n m st.joined samples
        (touches, covers limits.e one two n m st.joined (known.getD touches) samples)
      let based (r : Read) : Frame Rat := { r.frame with o := r.was.getD r.frame.o }
      let (touches, base) := say (based a) (based b) none
      let (_, step) := say a.frame b.frame (some touches)
      (st, [s!"S {bit base} {bit (step || (outside (faceOf a) && outside (faceOf b)))}"])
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
