import Rates
import Bound

/-!
Oracle for `Rates` and `Bound`: replays a trace and prints what the model decides. `rates.differential.test.ts` and
`bound.differential.test.ts` write the traces and compare the TypeScript with these goldens. Numbers are `<numerator>/<denominator>`, `-` is "none".

Commands:
- `T <name>` starts a case with an empty program and prints `T <name>`.
- `S <value> …` sets the slots.
- `I const <value>` | `I slot <index>` | `I <op> <a> <b> <c>` adds an instruction; the operands it does not read are 0.
- `RATES <slot>` prints `U <rate> …` and `D <rate> …`: the rate of every register as the slot goes up, and as it goes
  down, for a slot moving up by one.
- `L <value>` adds a leaf for `BOUND`, and `A <op> <a> <b> <c> <value> <f>` an instruction with the value that the code has,
  where `f` is the one number that its rule asks the library for, 0 where it asks for none.
- `G <reg>`, `W <reg> <angle> <branch>` and `P <a> <b> <c> <limit> <residual> <isolation> <root>` name a register `given`,
  `turn` and `solved`; `<root>` is that of the number of equations.
- `BOUND` prints `B <bound> …`: the bound of every register, to 60 binary digits.
- `REACH <a> <b>` prints `H <held> <failed>`: the search where `x` holds below `a` and from `b` on.
-/
open Rates

structure St where
  slots : List Rat := []
  program : List Instr := []
  lines : List (Line Rat × Rat) := []
  names : List (Nat × Name Rat) := []

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => mkRat n.toInt! d.toNat!
  | _ => 0

def text (r : Rat) : String := s!"{r.num}/{r.den}"

/-- A bound to 60 binary digits: `<m>p<k>` is `m * 2^k`. -/
def shortText : Option Rat → String
  | none => "-"
  | some r =>
    if r ≤ 0 then text r else
      let k : Int := (Nat.log2 r.num.natAbs : Int) - Nat.log2 r.den - 60
      let m := if 0 ≤ k then r.num.natAbs / (r.den * 2 ^ k.toNat) else r.num.natAbs * 2 ^ (-k).toNat / r.den
      s!"{m}p{k}"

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

def codeOf : String → Option Code
  | "add" => some .add | "sub" => some .sub | "mul" => some .mul | "div" => some .div | "neg" => some .neg
  | "sqrt" => some .sqrt | "sin" => some .sin | "cos" => some .cos | "abs" => some .abs | "atan2" => some .atan2
  | "min" => some .min | "max" => some .max | "sel" => some .sel | "floor" => some .floor | "pow" => some .pow
  | "tan" => some .tan | "asin" => some .asin | "acos" => some .acos | "atan" => some .atan | "mod" => some .mod
  | "exp" => some .exp | "log" => some .log
  | _ => none

/-- The library whose one answer a line gives; `floor` and `trunc` are themselves. -/
def libraryOf (f : Rat) : Functions Rat where
  sqrt _ := f
  floor x := (x.floor : Rat)
  trunc x := if 0 ≤ x then (x.floor : Rat) else -((-x).floor : Rat)
  sin _ := f
  cos _ := f
  tan _ := f
  asin _ := f
  acos _ := f
  atan _ := f
  exp _ := f
  log _ := f
  atan2 _ _ := f
  pow _ _ := f
  powers _ y := y.den == 1
  wholeTurn := 62832 / 10000
  quarterTurn := 15708 / 10000

/-- A bound to 80 binary digits, so that the fractions of a long program stay short. -/
def shortened (r : Rat) : Rat :=
  if r ≤ 0 then r else
    let k : Int := (Nat.log2 r.num.natAbs : Int) - Nat.log2 r.den - 80
    if 0 ≤ k then r else mkRat (r.num * 2 ^ (-k).toNat / r.den) (2 ^ (-k).toNat)

/-- The pass of `bound.ts` over the lines. The answer of the library goes with its line. -/
def passOf (st : St) : List (Option Rat) :=
  let u : Rat := mkRat 1 (2 ^ 53)
  let all := st.lines.toArray
  let line := fun i => (all.getD i (.leaf 0, 0)).1
  let named := fun i => st.names.any (·.1 == i)
  let bounds := (List.range all.size).foldl (init := Array.replicate all.size (none : Option Rat)) fun known i =>
    let e := fun j => known.getD j none
    let plain := (ruleOf (libraryOf (all.getD i (.leaf 0, 0)).2) u line e (line i)).map shortened
    match st.names.find? (·.1 == i) with
    | some (_, name) =>
      let b := (nameOf (libraryOf 0) u (3 / 10) line named e plain name i).map shortened
      match name with
      | .solved point .. => point.foldl (·.setIfInBounds · b) known
      | _ => known.setIfInBounds i b
    | none => known.setIfInBounds i plain
  bounds.toList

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
  | ["L", v] => ({ st with lines := st.lines ++ [(.leaf (number v), 0)] }, [])
  | ["A", op, a, b, c, v, f] =>
    match codeOf op with
    | some op => ({ st with lines := st.lines ++ [(.act op a.toNat! b.toNat! c.toNat! (number v), number f)] }, [])
    | none => (st, [s!"E {line}"])
  | ["G", r] => ({ st with names := st.names ++ [(r.toNat!, .given r.toNat!)] }, [])
  | ["W", r, a, b] => ({ st with names := st.names ++ [(r.toNat!, .turn r.toNat! a.toNat! b.toNat!)] }, [])
  | ["P", a, b, c, l, r, i, w] =>
    let point := [a.toNat!, b.toNat!, c.toNat!]
    ({ st with names := st.names ++ [(point.foldl Nat.max 0, .solved point l.toNat! r.toNat! i.toNat! (number w))] }, [])
  | ["BOUND"] => (st, ["B " ++ " ".intercalate ((passOf st).map shortText)])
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
