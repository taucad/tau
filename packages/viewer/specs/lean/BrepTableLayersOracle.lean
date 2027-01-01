import BrepTableLayers
/-!
Answers `corpus/layers.trace`, a question a line: `L <shown> <isNew> <isPosed> <event>`, with shown -1 for nothing, 0 for
the pose and n for the words of a set of steps, flags 0 or 1, and the event `pose`, `rest`, `refused`, `ended`,
`replaced` or `step:<n>`. The answer is `L <shown> <isNew> <isPosed> <clear> <draw>`, -1 for no layer.
-/
open BrepTableLayers

def layerOf (s : String) : Layer := if s == "-1" then none else some s.toNat!
def layerText : Layer → String
  | none => "-1"
  | some n => toString n
def bit (b : Bool) : String := if b then "1" else "0"

def eventOf (s : String) : Option Event :=
  match s.splitOn ":" with
  | ["pose"] => some .pose
  | ["rest"] => some .rest
  | ["refused"] => some .refused
  | ["ended"] => some .ended
  | ["replaced"] => some .replaced
  | ["step", n] => some (.step (n.toNat! - 1))
  | _ => none

def runLine (line : String) : List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => []
  | ["T", name] => [s!"T {name}"]
  | ["L", shown, isNew, isPosed, event] =>
    match eventOf event with
    | none => [s!"ERROR {line}"]
    | some e =>
      let c := next ⟨layerOf shown, isNew == "1", isPosed == "1"⟩ e
      [s!"L {layerText c.layers.shown} {bit c.layers.isNew} {bit c.layers.isPosed} {layerText c.clear} {layerText c.draw}"]
  | _ => [s!"ERROR {line}"]

def main (args : List String) : IO Unit := do
  let stdout ← IO.getStdout
  for line in ← IO.FS.lines (args.headD "trace.txt") do
    for out in runLine line do
      stdout.putStrLn out
