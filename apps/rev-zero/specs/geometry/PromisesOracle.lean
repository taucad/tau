import Promises
/-!
Answers the questions of a trace with the proved definitions, one line for each. `core/examples/promises.rs` writes the traces
and compares its own answers with these.

- `F <step> <arguments>`   the next formula: `ax i`, `c n d`, or a step of `F` with the numbers of earlier formulas
- `R <formula> <lo> <hi> ...`   its bounds over a box: as it stands, and with equal parts cancelled for a bound from above and from below
- `P <kind> <field> <six bounds> <region> <sliders> <first tree> <second tree>`   whether the promise passes
- `B <kind> <field> <six bounds> <region> <sliders> <point>`   whether it is broken there

A region is `box` and six formulas, `rod axis` and five, `tube axis` and six, or `ball` and four, joined with commas.
Sliders and points are numbers joined with commas, `-` for none. A tree is `.`, or an axis and two trees.
-/
open Geo

def ints (s : String) : List Int := if s == "-" then [] else (s.splitOn ",").map fun w => w.toInt?.getD 0
partial def boxOf : List Int → List I
  | lo :: hi :: r => ⟨lo, hi⟩ :: boxOf r
  | _ => []
def show? : Option I → String
  | none => "none"
  | some i => s!"{i.lo} {i.hi}"
partial def tree : List Char → Tree × List Char
  | '.' :: r => (.leaf, r)
  | c :: r => let (a, r) := tree r; let (b, r) := tree r; (.cut (c.toNat - '0'.toNat) a b, r)
  | [] => (.leaf, [])
def kind (s : String) : Kind := if s == "free" then .free else if s == "solid" then .solid else .within

def step (g : Array F) (w : List String) : F :=
  let n (i : Nat) : Nat := (w.getD i "0").toNat?.getD 0
  let a := g.getD (n 1) default; let b := g.getD (n 2) default; let c := g.getD (n 3) default
  match w.headD "" with
  | "ax" => .ax (n 1) | "c" => .c ((w.getD 1 "0").toInt?.getD 0) (n 2)
  | "add" => .add a b | "sub" => .sub a b | "mul" => .mul a b | "div" => .div a b | "min" => .min a b | "max" => .max a b
  | "sqrt" => .sqrt a | "sin" => .sin a | "angle" => .angle a b | "exp" => .exp a | "ln" => .ln a | "floor" => .floor a
  | "le" => .le a b | "pick" => .pick a b c
  | "abs" => a.abs | "up" => a.up | "round" => a.round | "rest" => a.rest b | "under" => a.under b | "same" => a.same b
  | "differ" => a.differ b | "both" => a.both b | "oneof" => a.oneOf b | "sign" => a.sign | "either" => F.either a b c
  | "cos" => a.cos | "tan" => a.tan | "asin" => a.asin | "acos" => a.acos | "atan" => a.atan | "log" => a.log
  | "power" => a.power (n 2) | "anypower" => a.anyPower b | "less" => a.less b | "more" => a.more b
  | _ => default

def region (g : Array F) (s : String) : Region :=
  let w := s.splitOn ","
  let f (i : Nat) : F := g.getD (w.getD i "0").toNat! default
  let d := (w.getD 1 "0").toNat!
  match w.headD "" with
  | "box" => .box (f 1) (f 2) (f 3) (f 4) (f 5) (f 6)
  | "rod" => .rod d (f 2) (f 3) (f 4) (f 5) (f 6)
  | "tube" => .tube d (f 2) (f 3) (f 4) (f 5) (f 6) (f 7)
  | _ => .ball (f 1) (f 2) (f 3) (f 4)

def answer (g : Array F) (line : String) : Array F × Option String :=
  match line.splitOn " " with
  | "F" :: w => (g.push (step g w), none)
  | "R" :: f :: box =>
    let e := g.getD f.toNat! default
    let b := (boxOf (box.map fun w => w.toInt?.getD 0)).toArray
    (g, some s!"{show? (e.range b)} | {show? ((e.norm true).range b)} | {show? ((e.norm false).range b)}")
  | q :: k :: field :: bounds :: r :: sliders :: rest =>
    let b := ((bounds.splitOn ",").map fun w => g.getD w.toNat! default).toArray
    let e (i : Nat) : F := b.getD i default
    let m : Model := ⟨g.getD field.toNat! default, e 0, e 1, e 2, e 3, e 4, e 5⟩
    let s := (boxOf (ints sliders)).toArray
    let yes := match q, rest with
      | "P", [t, u] => (kind k).check m (region g r) s (tree t.toList).1 (tree u.toList).1
      | "B", [p] => (kind k).broken m (region g r) s (ints p).toArray
      | _, _ => false
    (g, some (if yes then "yes" else "no"))
  | _ => (g, none)

def main (args : List String) : IO Unit := do
  let text ← IO.FS.readFile (args.headD "")
  let mut g : Array F := #[]
  for line in text.splitOn "\n" do
    if line == "" then
      g := #[]
    else
      let (h, a) := answer g line
      g := h
      if let some a := a then IO.println a
