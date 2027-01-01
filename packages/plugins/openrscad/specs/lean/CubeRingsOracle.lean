import CubeRings

/-!
Oracle for `CubeRings`: prints what the model decides for each line of a trace. `cube-rings.differential.test.ts` writes
the trace and compares the TypeScript with the golden.

`C <inside>` prints `C <inside>` and then, for each ring, ` F` or ` C` (a fan is clear, or it needs a centre) and its
edges with commas.
-/
open CubeRings

def ringText (ring : Ring) : String :=
  (if ring.centred then " C " else " F ") ++ ",".intercalate (ring.edges.map toString)

def runLine (line : String) : String :=
  match line.splitOn " " with
  | ["C", inside] => s!"C {inside}{String.join ((rings inside.toNat!).map ringText)}"
  | _ => s!"E {line}"

def main (args : List String) : IO Unit := do
  for line in ← IO.FS.lines (args.headD "trace.txt") do
    IO.println (runLine line)
