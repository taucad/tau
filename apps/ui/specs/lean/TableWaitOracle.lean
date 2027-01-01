import TableWait
import Estimate
import ReleaseCheck
import SampleWait

/-!
Oracle for `TableWait`, `Estimate`, `ReleaseCheck` and `SampleWait`: replays gestures and prints what the model decides, one line per event.
`table-wait.differential.test.ts`, `estimate-rules.differential.test.ts`, `release-check-rules.differential.test.ts` and
`sample-wait.differential.test.ts` write the traces and compare the TypeScript with these goldens.

Commands:
- `T <name>` starts a gesture and prints `T <name>`.
- `L` is a frame while the kernel works and prints `L <wait>`.
- `F <now> <0|1>` is a frame with a sample in hand (`1` = a table is owed) and prints `F <held 0|1> <wait>`.
- `E <newest> <shown> <refused 0|1> <first-order> <changed> …` is a drag whose panes show the tables `<shown>`, with the
  parameters in which each earlier answer differs from the newest. Prints `E <parameter>`, or `E -` for no estimate.
- `S <parameter> <value> <changed> <value>:<structure> …` is a sample, and the drag's answers, newest first. Prints
  `S <answers that go together> <0|1>` (`1` = it may be estimated).
- `B <value> <edges>` is a value to put in a bucket, `-` for one that is no number. Prints `B <bucket>`.
- `D <n|a|d> <0|1> <value> <least> <edges>` is what a comparison found: no claim, agrees or differs, whether the faces
  are others, the largest difference and the least line. Prints `D none`, `D faces` or `D <bucket>`.
- `A <now> …` are the times of events that draw on one allowance. Prints `A <0|1> …` (`1` = it is sent).
- `H <n|c|p> <0|1> <0|1> <0|1>` is what a sample may be held for (nothing, a check, a program), whether the kernel answers
  the drag, whether the sample is drawn now and whether the program would draw it. Prints `H <held 0|1> <plans>`.

A list is `1,2`, or `-` for none. A wait is `idle`, `over` or the time it began.
-/
open TableWait

/-- `tableWaitLimit` in the TypeScript. -/
def limit : Nat := 2000

def waitText : Wait → String
  | .idle => "idle"
  | .over => "over"
  | .since start => toString start

def listOf (s : String) : List Nat := if s = "-" then [] else (s.splitOn ",").map String.toNat!

def answerOf (s : String) : Answer :=
  match s.splitOn ":" with
  | [value, shape] => ⟨value.toInt!, shape.toNat!⟩
  | _ => default

/-- `allowanceWindow` and `allowanceLimit` in the TypeScript. -/
def allowanceWindow : Nat := 60000
def allowanceLimit : Nat := 20

def sends (a : Option Allowance) : List Nat → List Bool
  | [] => []
  | t :: ts =>
    let (next, isSent) := spend allowanceWindow allowanceLimit a t
    isSent :: sends (some next) ts

def outcomeOf (s : String) : Outcome := if s = "n" then .noClaim else if s = "a" then .agrees else .differs

def showDifference : Difference → String
  | .none => "none"
  | .faces => "faces"
  | .size bucket => toString bucket

def awaitedOf (s : String) : Awaited := if s = "n" then .nothing else if s = "c" then .check else .program

def runLine (w : Wait) (line : String) : Wait × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (w, [])
  | ["T", name] => (.idle, [s!"T {name}"])
  | ["L"] =>
    let next := (step limit w .load).1
    (next, [s!"L {waitText next}"])
  | ["F", now, owed] =>
    let (next, held) := step limit w (.frame now.toNat! (owed == "1"))
    (next, [s!"F {if held then 1 else 0} {waitText next}"])
  | "E" :: newest :: shown :: refused :: firstOrder :: changed =>
    let pointer := estimatedParameter
      ⟨newest.toNat!, listOf shown, refused == "1", changed.map listOf, (listOf firstOrder).contains⟩
    (w, [s!"E {(pointer.map toString).getD "-"}"])
  | "S" :: pointer :: value :: changed :: answers =>
    let answers := answers.map answerOf
    let allowed := isEstimable pointer.toNat! value.toInt! (listOf changed) answers
    (w, [s!"S {answersTogether answers} {if allowed then 1 else 0}"])
  | ["B", value, edges] =>
    (w, [s!"B {bucketOf (listOf edges) (if value = "-" then none else some value.toNat!)}"])
  | ["D", outcome, other, value, least, edges] =>
    let v := if value = "-" then none else some value.toNat!
    (w, [s!"D {showDifference (differenceOf (listOf edges) least.toNat! (outcomeOf outcome) (other = "1") v)}"])
  | "A" :: times =>
    (w, [String.intercalate " " ("A" :: (sends none (times.map String.toNat!)).map (fun b => if b then "1" else "0"))])
  | ["H", awaited, scrubbed, drawn, expected] =>
    let (isHeld, plans) := held (awaitedOf awaited) (scrubbed = "1") (drawn = "1") (expected = "1")
    (w, [s!"H {if isHeld then 1 else 0} {plans}"])
  | _ => (w, [s!"ERROR {line}"])

def main (args : List String) : IO Unit := do
  let lines ← IO.FS.lines (args.headD "trace.txt")
  let stdout ← IO.getStdout
  let mut w : Wait := .idle
  for line in lines do
    let (next, out) := runLine w line
    w := next
    for o in out do
      stdout.putStrLn o
