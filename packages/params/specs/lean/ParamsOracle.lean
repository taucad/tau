import Params
import Exponents

/-!
Oracle for `Params`: replays a trace and prints what the model decides, one line per question.
`facts.differential.test.ts` writes the traces and compares the TypeScript with these goldens.

A term is written operator first: `n <q>` plain number, `g <q> <dim>` number with a unit, `p <i>` parameter, `neg a`,
`abs a`, `add a b`, `sub a b`, `mul a b`, `div a b`, `min a b`, `max a b`. A rule: `le a b`, `lt a b`, `eq a b`, `not r`,
`and r s`, `or r s`. A dimension is six powers, `1,0,0,0,0,0`. A number is a whole number or `3/2`.

- `T <name>` starts a case and prints it.
- `PAR <i> <dim|-> <q>` gives parameter `i` a dimension and a value.
- `UNIT <term>` prints `U is <dim> loose|firm`, `U unknown`, `U ask` or `U clash`.
- `ALIKE <term> <term>` prints the same for two things that have to be alike.
- `LIMITS <i> <rule>` prints `L <true|false> <max|min>:<q> …`: whether the rule holds, and the ends for parameter `i`.
- `ROOM <i> <low> <high> <step> <rule>` prints `R <low> <high>`: where the slider of parameter `i` ends; `-` for none.
- `EQ <form>` takes in `form = 0` and prints `E taken` or `E clash`. A form is `<unknown>*<q>` … and a last `<q>`.
- `POWER <form>` prints `P <q>` or `P open`: the power of a form after the equations of this case.
- `ORDER <t>:<w>,<w> …` prints `O ok <t> …` or `O stuck <t> …`.
-/
open Params

structure St where
  dims : List (Nat × Dim) := []
  vals : List (Nat × Rat) := []
  equations : List Form := []

def number (s : String) : Rat :=
  match s.splitOn "/" with
  | [n, d] => (n.toInt! : Rat) / (d.toNat! : Rat)
  | _ => (s.toInt! : Rat)

def numberText (q : Rat) : String := if q.den = 1 then toString q.num else s!"{q.num}/{q.den}"

def dimOf (s : String) : Dim :=
  match (s.splitOn ",").map String.toInt! with
  | [l, m, t, a, f, h] => ⟨l, m, t, a, f, h⟩
  | _ => Dim.none

def dimText (d : Dim) : String := s!"{d.length},{d.mass},{d.time},{d.angle},{d.force},{d.heat}"

instance : Inhabited Term := ⟨.plain 0⟩
instance : Inhabited Rule := ⟨.eq default default⟩

partial def term : List String → Term × List String
  | "n" :: q :: r => (.plain (number q), r)
  | "g" :: q :: d :: r => (.given (number q) (dimOf d), r)
  | "p" :: i :: r => (.par i.toNat!, r)
  | "neg" :: r => let (a, r) := term r; (.neg a, r)
  | "abs" :: r => let (a, r) := term r; (.abs a, r)
  | op :: r =>
    let (a, r) := term r
    let (b, r) := term r
    match op with
    | "add" => (.add a b, r)
    | "sub" => (.sub a b, r)
    | "mul" => (.mul a b, r)
    | "div" => (.div a b, r)
    | "min" => (.min a b, r)
    | _ => (.max a b, r)
  | [] => (.plain 0, [])

partial def rule : List String → Rule × List String
  | "not" :: r => let (a, r) := rule r; (.not a, r)
  | "and" :: r => let (a, r) := rule r; let (b, r) := rule r; (.and a b, r)
  | "or" :: r => let (a, r) := rule r; let (b, r) := rule r; (.or a b, r)
  | op :: r =>
    let (a, r) := term r
    let (b, r) := term r
    match op with
    | "le" => (.le a b, r)
    | "lt" => (.lt a b, r)
    | _ => (.eq a b, r)
  | [] => (.eq (.plain 0) (.plain 0), [])

def unitText : Params.Unit → String
  | .is d loose => s!"U is {dimText d} {if loose then "loose" else "firm"}"
  | .unknown => "U unknown"
  | .ask => "U ask"
  | .clash => "U clash"

def form (l : List String) : Form :=
  l.foldl (fun f s => match s.splitOn "*" with
    | [i, q] => f.plus (number q) (unknown i.toNat!)
    | _ => f.plus 1 ⟨[], number s⟩) ⟨[], 0⟩

def words (l : List String) : String := " ".intercalate l

def runLine (st : St) (line : String) : St × List String :=
  let of : Nat → Option Dim := fun i => (st.dims.find? (·.1 == i)).map (·.2)
  let p : Nat → Rat := fun i => ((st.vals.find? (·.1 == i)).map (·.2)).getD 0
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (st, [])
  | ["T", name] => ({}, [s!"T {name}"])
  | ["PAR", i, d, q] =>
    let i := i.toNat!
    ({ st with dims := if d == "-" then st.dims else (i, dimOf d) :: st.dims, vals := (i, number q) :: st.vals }, [])
  | "UNIT" :: r => (st, [unitText ((term r).1.unit of)])
  | "ALIKE" :: r =>
    let (a, r) := term r
    (st, [unitText (alike (a.unit of) ((term r).1.unit of))])
  | "LIMITS" :: i :: r =>
    let u := (rule r).1
    let ends := (u.limits i.toNat! p).map fun l => s!"{if l.isMost then "max" else "min"}:{numberText l.at'}"
    (st, [words ("L" :: toString (u.holds p) :: ends)])
  | "ROOM" :: i :: low :: high :: step :: r =>
    let maybe := fun s : String => if s == "-" then none else some (number s)
    let room := (rule r).1.room i.toNat! p (maybe step) ⟨maybe low, maybe high⟩
    let text := fun q : Option Rat => (q.map numberText).getD "-"
    (st, [words ["R", text room.low, text room.high]])
  | "EQ" :: r =>
    let equations := st.equations ++ [form r]
    ({ st with equations }, [if (solve equations).2.getLastD false then "E clash" else "E taken"])
  | "POWER" :: r => (st, [match powerOf (solve st.equations).1 (form r) with
      | some q => s!"P {numberText q}"
      | none => "P open"])
  | "ORDER" :: r =>
    let all := r.map fun s => match s.splitOn ":" with
      | [t, w] => (t.toNat!, if w == "" then [] else (w.splitOn ",").map String.toNat!)
      | _ => (0, [])
    let waits : Nat → List Nat := fun t => ((all.find? (·.1 == t)).map (·.2)).getD []
    (st, [match order waits (all.map (·.1)) with
      | .ok l => words ("O" :: "ok" :: l.map toString)
      | .error l => words ("O" :: "stuck" :: l.map toString)])
  | _ => (st, [s!"ERROR {line}"])

def main (args : List String) : IO _root_.Unit := do
  let lines ← IO.FS.lines (args.headD "trace.txt")
  let stdout ← IO.getStdout
  let mut st : St := {}
  for line in lines do
    let (st', out) := runLine st line
    st := st'
    for o in out do
      stdout.putStrLn o
