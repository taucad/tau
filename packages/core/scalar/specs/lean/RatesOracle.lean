import Rates

/-!
Oracle for `Rates`: replays a trace and prints what the model decides. `rates.differential.test.ts` writes the traces
and compares the TypeScript with these goldens. Numbers are `<numerator>/<denominator>`, `-` is "none".

Commands:
- `T <name>` starts a case with an empty program and prints `T <name>`.
- `S <value> …` sets the slots.
- `I const <value>` | `I slot <index>` | `I <op> <a> <b> <c>` adds an instruction; the operands it does not read are 0.
- `RATES <slot>` prints `U <rate> …` and `D <rate> …`: the rate of every register as the slot goes up, and as it goes
  down, for a slot moving up by one.
- `REACH <a> <b>` prints `H <held> <failed>`: the search where `x` holds below `a` and from `b` on.
-/
open Rates

structure St where
  slots : List Rat := []
  program : List Instr := []

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => mkRat n.toInt! d.toNat!
  | _ => 0

def text (r : Rat) : String := s!"{r.num}/{r.den}"

def optionText : Option Rat → String
  | none => "-"
  | some r => text r

def opOf : String → Option Op
  | "add" => some .add
  | "sub" => some .sub
  | "mul" => some .mul
  | "div" => some .div
  | "neg" => some .neg
  | "abs" => some .abs
  | "min" => some .min
  | "max" => some .max
  | "sel" => some .sel
  | "floor" => some .floor
  | "mod" => some .mod
  | _ => none

def ratesLine (st : St) (slot : Nat) (way : Rat) : String :=
  " ".intercalate ((sweep (st.slots.getD · 0) slot way st.program).map fun o => optionText (o.rate.map (way * ·)))

def runLine (st : St) (line : String) : St × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (st, [])
  | ["T", name] => ({}, [s!"T {name}"])
  | "S" :: values => ({ st with slots := values.map number }, [])
  | ["I", "const", v] => ({ st with program := st.program ++ [.const (number v)] }, [])
  | ["I", "slot", i] => ({ st with program := st.program ++ [.slot i.toNat!] }, [])
  | ["I", op, a, b, c] =>
    match opOf op with
    | some op => ({ st with program := st.program ++ [.op op a.toNat! b.toNat! c.toNat!] }, [])
    | none => (st, [s!"E {line}"])
  | ["RATES", i] => (st, [s!"U {ratesLine st i.toNat! 1}", s!"D {ratesLine st i.toNat! (-1)}"])
  | ["REACH", a, b] =>
    let (held, failed) := search fun x => decide (x < number a) || decide (number b ≤ x)
    (st, [s!"H {text held} {optionText failed}"])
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
