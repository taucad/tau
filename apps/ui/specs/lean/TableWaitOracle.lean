import TableWait

/-!
Oracle for `TableWait`: replays gestures and prints what the model decides, one line per event.
`table-wait.differential.test.ts` writes the traces and compares the TypeScript with these goldens.

Commands:
- `T <name>` starts a gesture and prints `T <name>`.
- `L` is a frame while the kernel works and prints `L <wait>`.
- `F <now> <0|1>` is a frame with a sample in hand (`1` = a table is owed) and prints `F <held 0|1> <wait>`.

A wait is `idle`, `over` or the time it began.
-/
open TableWait

/-- `tableWaitLimit` in the TypeScript. -/
def limit : Nat := 2000

def waitText : Wait → String
  | .idle => "idle"
  | .over => "over"
  | .since start => toString start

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
