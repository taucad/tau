import FacesAsked
/-! Answers the questions of a trace, one line for each. `core/examples/faces.rs` writes them and compares its own answers. -/
def main (args : List String) : IO Unit := do
  for line in (← IO.FS.readFile (args.headD "")).splitOn "\n" do
    if let some answer := Geo.aboutFace line then IO.println answer
