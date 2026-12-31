/-!
A small language for the generated Rust, what it means, and how it is printed.

`GitPrograms.lean` holds one expression for each result of each rule, and proves that its meaning is the
rule in `GitRules.lean`. `Code.rust` prints it. That the printed text means in Rust what `mean` says is not
proved: it is tried, with every rule and the same inputs on both sides (below). Numbers stay below 2^64; `add`
stops there in Rust and not here.
-/
namespace GitRules

/-- The value of each input, by its place in the list of inputs. Enumerations are numbers: the place of the case. -/
structure Inputs where
  bool : Nat → Bool
  nat : Nat → Nat

inductive Ty where
  | bool | nat | enum
  deriving DecidableEq, Repr

@[reducible] def Ty.Val : Ty → Type
  | .bool => Bool
  | .nat => Nat
  | .enum => Nat

inductive Code : Ty → Type where
  | boolIn (place : Nat) : Code .bool
  | natIn (place : Nat) : Code .nat
  | enumIn (place : Nat) : Code .enum
  | bool (value : Bool) : Code .bool
  | nat (value : Nat) : Code .nat
  /-- A case: its place, and how Rust writes it. -/
  | case (place : Nat) (name : String) : Code .enum
  | same (a b : Code .enum) : Code .bool
  | equal (a b : Code .nat) : Code .bool
  | less (a b : Code .nat) : Code .bool
  | atMost (a b : Code .nat) : Code .bool
  | and (a b : Code .bool) : Code .bool
  | or (a b : Code .bool) : Code .bool
  | not (a : Code .bool) : Code .bool
  | add (a b : Code .nat) : Code .nat
  | sub (a b : Code .nat) : Code .nat
  | choose {t : Ty} (condition : Code .bool) (a b : Code t) : Code t

def Code.mean (i : Inputs) : {t : Ty} → Code t → t.Val
  | _, .boolIn p => i.bool p
  | _, .natIn p => i.nat p
  | _, .enumIn p => i.nat p
  | _, .bool v => v
  | _, .nat v => v
  | _, .case p _ => p
  | _, .same a b => Nat.beq (a.mean i) (b.mean i)
  | _, .equal a b => BEq.beq (α := Nat) (a.mean i) (b.mean i)
  | _, .less a b => decide (LT.lt (α := Nat) (a.mean i) (b.mean i))
  | _, .atMost a b => decide (LE.le (α := Nat) (a.mean i) (b.mean i))
  | _, .and a b => a.mean i && b.mean i
  | _, .or a b => a.mean i || b.mean i
  | _, .not a => !a.mean i
  | _, .add a b => HAdd.hAdd (α := Nat) (β := Nat) (γ := Nat) (a.mean i) (b.mean i)
  | _, .sub a b => HSub.hSub (α := Nat) (β := Nat) (γ := Nat) (a.mean i) (b.mean i)
  | _, .choose c a b => if (c.mean i : Bool) = true then a.mean i else b.mean i

/-- Every operation is in brackets, so Rust's precedence never matters. -/
def Code.rust (names : List String) : {t : Ty} → Code t → String
  | _, .boolIn p | _, .natIn p | _, .enumIn p => names.getD p "compile_error!(\"no such input\")"
  | _, .bool v => if v then "true" else "false"
  | _, .nat v => toString v
  | _, .case _ name => name
  | _, .same a b | _, .equal a b => s!"({a.rust names} == {b.rust names})"
  | _, .less a b => s!"({a.rust names} < {b.rust names})"
  | _, .atMost a b => s!"({a.rust names} <= {b.rust names})"
  | _, .and a b => s!"({a.rust names} && {b.rust names})"
  | _, .or a b => s!"({a.rust names} || {b.rust names})"
  | _, .not a => s!"(!{a.rust names})"
  | _, .add a b => s!"{a.rust names}.saturating_add({b.rust names})"
  | _, .sub a b => s!"{a.rust names}.saturating_sub({b.rust names})"
  | _, .choose c a b => "if " ++ c.rust names ++ " { " ++ a.rust names ++ " } else { " ++ b.rust names ++ " }"

/-- One result: the field it fills, or nothing when the rule has a single result. -/
structure Result where
  field : String
  type : Ty
  code : Code type

/-- What an input can be, for trying every rule. An enumeration lists its cases as Rust writes them. -/
inductive Kind where
  | bool | nat
  | enum (cases : List String)

/-- Everything of one rule that is printed. `made` says how the results become the answer. -/
structure Rule where
  signature : String
  inputs : List String
  results : List Result
  made : String
  kinds : List Kind
  /-- The rule called with inputs `i0`, `i1` and so on, and each result taken from its `answer` as a number. -/
  call : String
  answers : List String

def Rule.rust (r : Rule) : String :=
  let lets := r.results.map fun x => s!"    let {x.field} = {x.code.rust r.inputs};\n"
  s!"#[must_use]\npub fn {r.signature} \{\n{String.join lets}    {r.made}\n}\n"

/-!
## Trying the printed Rust

`rust` above is not proved to say what `mean` says, so every rule is run on both sides with the same inputs:
every case and every Bool, and the numbers in `numbers`. Only the answers are compared, as one number per rule.
-/

def numbers : List Nat := [0, 1, 2, 5]

def Kind.count : Kind → Nat
  | .bool => 2
  | .nat => numbers.length
  | .enum cases => cases.length

def Rule.count (r : Rule) : Nat := r.kinds.foldl (fun n k => n * k.count) 1

/-- The inputs of try `n`, first input fastest. An array, because it is read often. -/
def Rule.tried (r : Rule) (n : Nat) : Inputs :=
  let digits := (r.kinds.foldl (fun (rest, values) k =>
    let digit := rest % k.count
    (rest / k.count, values.push (match k with | .nat => numbers.getD digit 0 | _ => digit))) (n, (#[] : Array Nat))).2
  ⟨fun p => digits.getD p 0 == 1, fun p => digits.getD p 0⟩

def Result.number (x : Result) (i : Inputs) : Nat :=
  match x with
  | ⟨_, .bool, code⟩ => if (code.mean i : Bool) then 1 else 0
  | ⟨_, .nat, code⟩ => code.mean i
  | ⟨_, .enum, code⟩ => code.mean i

/-- The remainder keeps it below 2^64 in Rust. -/
def mix (sum value : Nat) : Nat := (sum * 1000003 + value + 1) % 2147483647

def Rule.sum (r : Rule) : Nat := Id.run do
  let mut sum := 0
  for n in [0:r.count] do
    let inputs := r.tried n
    for x in r.results do
      sum := mix sum (x.number inputs)
  return sum

def Rule.name (r : Rule) : String := (r.signature.splitOn "(").headD ""

def Rule.answer (r : Rule) : String := s!"{r.name} {r.count} {r.sum}\n"

/-- The same in Rust. -/
def Rule.trial (r : Rule) : String :=
  let input (k : Kind) (p : Nat) : String :=
    let choices := match k with
      | .bool => "[false, true]"
      | .nat => s!"{numbers}"
      | .enum cases => s!"{cases}"
    s!"        let i{p} = {choices}[rest % {k.count}];\n        rest /= {k.count};\n"
  let mixes := r.answers.map fun a => s!"        sum = mix(sum, {a});\n"
  s!"    let mut sum = 0;\n    for n in 0..{r.count}_usize \{\n        let mut rest = n;\n"
    ++ String.join (r.kinds.zipIdx.map fun (k, p) => input k p)
    ++ s!"        assert_eq!(rest, 0);\n        let answer = {r.call};\n" ++ String.join mixes
    ++ s!"    }\n    answers.push_str(&format!(\"{r.name} {r.count} \{sum}\\n\"));\n"

end GitRules
