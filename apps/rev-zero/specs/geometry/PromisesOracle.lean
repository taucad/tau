import Promises
import Wall
import Gap
import Walled
import FacesAsked
import Match
import Reads
import Ways
import Making
/-!
Answers the questions of a trace with the proved definitions, one line for each. `core/examples/promises.rs`, `triangles.rs` and
`doings.rs` write the traces and compare their own answers with these.

- `F <step> <arguments>`   the next formula: `ax i`, `c n d`, or a step of `F` with the numbers of earlier formulas
- `R <formula> <lo> <hi> ...`   its bounds over a box: as it stands, and with equal parts cancelled for a bound from above and from below
- `slope <formula> <lo> <hi> ...`   its bounds again, its slope from the middle of the box, and what is left
- `P <kind> <field> <six bounds> <region> <sliders> <first tree> <second tree>`   whether the promise passes
- `B <kind> <field> <six bounds> <region> <sliders> <point>`   whether it is broken there

- `M <corners> <faces>`   the next questions are about these triangles
- `C`   whether they are closed
- `V <least> <most>`   six times their volume, and whether it lies between the two
- `N <ray> <point>`   what the ray counts, `none` when it is not fair
- `I <zone> <point>`   whether the zone holds the point, and has it
- `S free|full <zone> <hole> <planes> <points and rays> <half>`   whether that shows the zone to be free, or full
- `exact free|full <zone> <hole> <planes> <points and rays> <half> <far>`   whether it shows so of the exact solid too, with how far each
  triangle may be from it
- `W <zone>`   whether all of it is within the zone
- `O <corners> <faces>`   the other part, for questions about the gap between the two
- `G <gap> <pairs> <walk> <walk>`   whether that shows the gap: what parts the triangles, and a walk over the skin of each
- `T <gap> <spot> <spot>`   whether two places show it to be too small
- `X <gap> <point> <ray>`   whether the point shows them to be in the same place
- `reads <zone> <hole> <planes> <point> <ray>`   what a claim about the zone reads: how often the point is wound round, and the triangles
  that no plane keeps out; `none` when the ray is not fair, the point not in the zone, or the triangles not closed
- `ring <zone> <hole> <points> <half>`   whether the points go round the hole
- `outside <zone>`   the triangles that are not within it

- `K`, `J`, `E`, `U`   about exact faces and edges, and the space near a triangle: see `FacesAsked.lean`
- `flats <directions>`   what is about across each of the triangles
- `across <direction> <corners> <direction> <box>`   between which two all lies that a triangle has of the box, seen across the first
- `form <field> <six bounds> <box>`   what the formula is in the box: `full`, `air`, `none`, or the direction and ends of its sheet
- `room <width> <field> <six bounds> <box>`   what is known of a room that is as much larger than the box: `free` with the side of the
  formula, `crossed`, or its sheet
- `follows <distance> <field> <six bounds> <box> <cells> <walk>`   whether that shows the mesh to follow the formula in the box
- `fails <fault> <distance> <field> <six bounds> <point> <ray> <planes>`   whether the point shows that it does not

- `H <gap> <axis> <middle> <last> <stops> <planes;...> <walk> <walk>`   whether that shows a hinge to be free up to the last stop
- `L <gap> <step> <last> <stops> <planes;...> <walk> <walk>`   the same for a slide
- `gone <gap> <place> <way on> <direction> <end> <width>`   whether a plane shows that the part is out for good
- `bump <gap> <turn> <middle> <place> <spot> <spot>`   whether two places show the parts to collide in a pose
- `thick <num,den> <least> <walls>`   whether that shows every wall to be thick enough
- `thin <num,den> <least> <spot> <spot>`   whether two places show a wall to be too thin
- `Q <up,bed,num,den> <steps>`   whether these steps show that a mesh prints without support
- `Z <up,bed,num,den> <spot> <direction> <level> <middle,radius> <planes>`   whether that shows a place to hang in the air

A zone is which axes are round, as in `110`, its two corners and its radius. `-` for no hole. `half` is the place of the ring's far
point. A region is `box` and six formulas, `rod axis` and five, `tube axis` and six, or `ball` and four, joined with commas.
Pairs are `a` with a direction, an end and a width, or `f` or `s` (the first or the second list is cut) with a place and two
of the same. Walls are the same, or `t` for turned, or `o` for aside with a direction and an end. A stop is a cosine and a sine, or a
count of steps. A step of a print is a triangle and three shares, seven of them for each triangle. A walk is steps `s` with a triangle, a point and a ray, or `g` with a triangle. A spot is a triangle and three
shares. Cells are `c`, how much larger the box is whose triangles are kept, an axis and a place, and what is below and above it; or
`l` and how much larger the room is; or `n`, the same, and four places near the cell: `i` with a part and a point, or `s` with
a point and a ray, twice, and two points. A part is the number of a cell and `1` above its sheet, else `0`. A walk from part to
part is `l` with a part, a point and a ray, or `o` with two parts and a point. Sliders and points are numbers joined with commas, `-` for none. A tree is `.`, or an axis and two trees.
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

def pointsOf : List Int → List P
  | x :: y :: z :: r => ⟨x, y, z⟩ :: pointsOf r
  | _ => []
def facesOf : List Int → List (Nat × Nat × Nat)
  | a :: b :: c :: r => (a.toNat, b.toNat, c.toNat) :: facesOf r
  | _ => []
def raysOf : List P → List (P × P)
  | a :: b :: r => (a, b) :: raysOf r
  | _ => []
def yes (b : Bool) : String := if b then "yes" else "no"
def zone (s : String) : Zone :=
  match s.splitOn "," with
  | r :: w =>
    let n := (w.map fun w => w.toInt?.getD 0).toArray
    let b := r.toList.map (· == '1')
    ⟨(b.getD 0 false, b.getD 1 false, b.getD 2 false), ⟨n.getD 0 0, n.getD 1 0, n.getD 2 0⟩, ⟨n.getD 3 0, n.getD 4 0, n.getD 5 0⟩, n.getD 6 0⟩
  | [] => default
/-- The axis of a rod. -/
def axisOf (z : Zone) : Axis := if !z.round.1 then .x else if !z.round.2.1 then .y else .z
partial def pairsOf (w : List String) : Pairs × List String :=
  let n (s : String) : Int := s.toInt?.getD 0
  match w with
  | "a" :: x :: y :: z :: k :: m :: r => (.apart ⟨n x, n y, n z⟩ (n k) (n m), r)
  | c :: i :: r => let (a, r) := pairsOf r; let (b, r) := pairsOf r; (if c == "f" then .first (n i).toNat a b else .second (n i).toNat a b, r)
  | _ => (.apart ⟨0, 0, 0⟩ 0 0, [])
partial def wallsOf (w : List String) : Walls × List String :=
  let n (s : String) : Int := s.toInt?.getD 0
  match w with
  | "a" :: x :: y :: z :: k :: m :: r => (.apart ⟨n x, n y, n z⟩ (n k) (n m), r)
  | "o" :: x :: y :: z :: k :: r => (.aside ⟨n x, n y, n z⟩ (n k), r)
  | "t" :: r => (.turned, r)
  | c :: i :: r => let (a, r) := wallsOf r; let (b, r) := wallsOf r; (if c == "f" then .first (n i).toNat a b else .second (n i).toNat a b, r)
  | _ => (.turned, [])
def pointOf (s : String) : P := (pointsOf (ints s)).headD ⟨0, 0, 0⟩
def twos : List Int → List (Int × Int) | a :: b :: r => (a, b) :: twos r | _ => []
def planesOf (s : String) : List Pairs := if s == "-" then [] else (s.splitOn ";").map fun w => (pairsOf (w.splitOn ",")).1
def squareOf (s : String) : Square := match ints s with | [a, b] => ⟨a, b⟩ | _ => ⟨0, 0⟩
def printOf (s : String) : Print := match ints s with | [x, y, z, b, n, d] => ⟨⟨x, y, z⟩, b, n, d⟩ | _ => ⟨⟨0, 0, 0⟩, 0, 0, 0⟩
def stepsOf : List Int → List Step | g :: x :: y :: z :: r => ⟨g.toNat, x, y, z⟩ :: stepsOf r | _ => []
def sevens : List Step → List Steps | i :: ab :: bc :: ca :: a :: b :: c :: r => ⟨i, ab, bc, ca, a, b, c⟩ :: sevens r | _ => []
partial def walkOf (w : List String) : List Walk :=
  let n (s : String) : Int := s.toInt?.getD 0
  match w with
  | "s" :: f :: a :: b :: c :: x :: y :: z :: r => .start (n f).toNat ⟨n a, n b, n c⟩ ⟨n x, n y, n z⟩ :: walkOf r
  | "g" :: f :: r => .go (n f).toNat :: walkOf r
  | _ => []
def spotOf (s : String) : Spot := match ints s with | [f, s, t, u] => ⟨f.toNat, s, t, u⟩ | _ => ⟨0, 0, 0, 0⟩
def meshOf (line : String) : Mesh :=
  let w := line.splitOn " "
  ⟨(pointsOf (ints (w.getD 1 "-"))).toArray, facesOf (ints (w.getD 2 "-"))⟩
def told (l : List Trio) : String :=
  if l.isEmpty then "-" else ",".intercalate <| l.flatMap fun t => [t.1, t.2.1, t.2.2].flatMap fun p => [p.x, p.y, p.z].map toString
def int (s : String) : Int := s.toInt?.getD 0
/-- `none` when the line is no question about triangles. -/
def about (m o : Mesh) (line : String) : Option String :=
  match line.splitOn " " with
  | ["G", d, c, over, under] =>
    some (yes (gapAt m o (d.toInt?.getD 0) (pairsOf (c.splitOn ",")).1 (walkOf (over.splitOn ",")) (walkOf (under.splitOn ","))))
  | ["T", d, p, q] => some (yes (tightAt m o (d.toInt?.getD 0) (spotOf p) (spotOf q)))
  | ["X", d, w, e] =>
    match pointsOf (ints w), pointsOf (ints e) with
    | w :: _, e :: _ => some (yes (sharedAt m o (d.toInt?.getD 0) w e))
    | _, _ => some "no"
  | ["H", d, u, c, last, stops, planes, over, under] =>
    let last := (twos (ints last)).headD (1, 0)
    some (yes (hingeAt m o (int d) (pointOf u) (pointOf c) last (twos (ints stops)) (planesOf planes) (walkOf (over.splitOn ",")) (walkOf (under.splitOn ","))))
  | ["L", d, w, last, stops, planes, over, under] =>
    some (yes (slideAt m o (int d) (pointOf w) (int last) (ints stops) (planesOf planes) (walkOf (over.splitOn ",")) (walkOf (under.splitOn ","))))
  | ["gone", d, at', on, n, k, w] => some (yes (goneAt m o (int d) (pointOf at') (pointOf on) (pointOf n) (int k) (int w)))
  | ["bump", d, q, c, e, p, r] =>
    let q : Quat Int := match ints q with | [a, b, c, d] => ⟨a, b, c, d⟩ | _ => ⟨0, 0, 0, 0⟩
    some (yes (bumpAt m o (int d) q (pointOf c) (pointOf e) (spotOf p) (spotOf r)))
  | ["thick", c, w, e] => some (yes (m.thickAt (squareOf c) (int w) (wallsOf (e.splitOn ",")).1))
  | ["thin", c, w, p, q] => some (yes (m.thinAt (squareOf c) (int w) (spotOf p) (spotOf q)))
  | ["Q", r, s] => some (yes ((printOf r).printsAt m (sevens (stepsOf (ints s)))))
  | ["Z", r, p, n, k, z, planes] =>
    let z : Zone := match ints z with | [x, y, z, r] => ⟨(true, true, true), ⟨x, y, z⟩, ⟨x, y, z⟩, r⟩ | _ => default
    some (yes ((printOf r).hangsAt m (spotOf p) (pointOf n) (int k) z (pointsOf (ints planes))))
  | ["C"] => some (yes m.closed)
  | ["V", l, h] => some (toString (m.volume6 ⟨0, 0, 0⟩) ++ " " ++ yes (m.weighs (l.toInt?.getD 0) (h.toInt?.getD 0)))
  | ["N", d, p] =>
    match pointsOf (ints d), pointsOf (ints p) with
    | d :: _, p :: _ => some (if m.fairAt d p then toString (m.windsAt d p) else "none")
    | _, _ => some "none"
  | ["I", z, p] =>
    match pointsOf (ints p) with
    | p :: _ => some (yes ((zone z).holds p) ++ " " ++ yes ((zone z).has p))
    | _ => some "no no"
  | ["W", z] => some (yes (m.withinAt (zone z)))
  | ["S", k, z, h, planes, rays, half] =>
    let z := zone z
    let planes := pointsOf (ints planes)
    let rays := raysOf (pointsOf (ints rays))
    let full := k == "full"
    some <| yes <| match h.toInt?, rays with
      | none, r => m.closed && !r.isEmpty && r.all fun (w, d) => if full then m.fullAt z planes w d else m.freeAt z planes w d
      | some h, g :: r =>
        -- The far point ends the first half turn and begins the second.
        let n := half.toNat?.getD 0
        match r.drop (n - 1) with
        | k :: back => n != 0 && m.wallAt z (axisOf z) h planes g (r.take n) k back full
        | [] => false
      | _, _ => false
  | ["exact", k, z, h, planes, rays, half, far] =>
    let z := zone z
    let planes := pointsOf (ints planes)
    let far := ints far
    let rays := raysOf (pointsOf (ints rays))
    let full := k == "full"
    some <| yes <| match h.toInt?, rays with
      | none, r => !r.isEmpty && r.all fun (w, d) => m.fillsAt z far planes w d full
      | some h, g :: r =>
        let n := half.toNat?.getD 0
        match r.drop (n - 1) with
        | k :: back => n != 0 && m.wallFillsAt z (axisOf z) h far planes g (r.take n) k back full
        | [] => false
      | _, _ => false
  | ["reads", z, h, planes, w, d] =>
    match pointsOf (ints w), pointsOf (ints d) with
    | w :: _, d :: _ => some <| match m.reads (zone z) h.toInt? (pointsOf (ints planes)) w d with
      | some r => toString r.winds ++ " " ++ told r.faces
      | none => "none"
    | _, _ => some "none"
  | ["ring", z, h, points, half] =>
    let z := zone z
    let n := half.toNat?.getD 0
    some <| yes <| match pointsOf (ints points) with
      | g :: r => match r.drop (n - 1) with
        | k :: back => n != 0 && z.ring (axisOf z) (h.toInt?.getD (-1)) g (r.take n) k back
        | [] => false
      | [] => false
  | ["outside", z] => some (told (m.outside (zone z)))
  | _ => none

def pointAt : List Int → P × List Int
  | x :: y :: z :: r => (⟨x, y, z⟩, r)
  | r => (⟨0, 0, 0⟩, r)
/-- Whole numbers, and letters as the numbers they have. -/
def codes (s : String) : List Int := if s == "-" then [] else (s.splitOn ",").map fun w => w.toInt?.getD (Int.ofNat (w.toList.headD ' ').toNat)
def knownOf : List Int → Known × List Int
  | 105 :: i :: b :: r => let (p, r) := pointAt r; (.inside i.toNat (b == 1) p, r)
  | _ :: r => let (p, r) := pointAt r; let (d, r) := pointAt r; (.seen p d, r)
  | [] => (.seen ⟨0, 0, 0⟩ ⟨0, 0, 0⟩, [])
partial def cellsOf : List Int → Cells × List Int
  | 99 :: keep :: a :: k :: r =>
    let (p, r) := cellsOf r; let (q, r) := cellsOf r
    (.cut keep (if a == 0 then .x else if a == 1 then .y else .z) k p q, r)
  | 110 :: wide :: r =>
    let (a, r) := knownOf r; let (b, r) := knownOf r; let (p, r) := pointAt r; let (q, r) := pointAt r
    (.leaf wide wide (some ⟨a, b, p, q⟩), r)
  | _ :: wide :: r => (.leaf wide wide none, r)
  | r => (.leaf 0 0 none, r)
partial def passesOf : List Int → List Pass
  | 108 :: i :: b :: r => let (w, r) := pointAt r; let (e, r) := pointAt r; .look (i.toNat, b == 1) w e :: passesOf r
  | _ :: i :: b :: j :: c :: r => let (w, r) := pointAt r; .over (i.toNat, b == 1) (j.toNat, c == 1) w :: passesOf r
  | _ => []
def crossP (a b : P) : P := ⟨a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x⟩
/-- Every plane that can part a box from a triangle. -/
def guideOf (m : Mesh) (flats : List P) : Guide where
  planes f :=
    let a := m.corner f.1; let b := m.corner f.2.1; let c := m.corner f.2.2
    let axes : List P := [⟨1, 0, 0⟩, ⟨0, 1, 0⟩, ⟨0, 0, 1⟩]
    let all := axes ++ [crossP (b.sub a) (c.sub a)] ++ [b.sub a, c.sub b, a.sub c].flatMap fun e => axes.map (crossP e)
    all.flatMap fun n => [n, ⟨-n.x, -n.y, -n.z⟩]
  flat f := ((m.faces.zip flats).lookup f).getD ⟨0, 0, 0⟩
/-- Whether a mesh follows a formula. `none` when the line asks something else. -/
def following (g : Array F) (m : Mesh) (flats : List P) (line : String) : Option String :=
  let model (field bounds : String) : Model :=
    let e (i : Nat) : F := g.getD ((ints bounds).getD i 0).toNat default
    ⟨g.getD field.toNat! default, e 0, e 1, e 2, e 3, e 4, e 5⟩
  match line.splitOn " " with
  | ["across", n, face, flat, over] =>
    match pointsOf (ints n), pointsOf (ints face), pointsOf (ints flat), pointsOf (ints over) with
    | [n], [a, b, c], [flat], [lo, hi] => let r := across n a b c flat ⟨lo, hi⟩; some s!"{r.lo} {r.hi}"
    | _, _, _, _ => some "none"
  | ["form", field, bounds, over] =>
    match pointsOf (ints over) with
    | [lo, hi] => some <| match (model field bounds).form ((Cell.mk lo hi).box #[]) with
      | .one b => if b then "full" else "air"
      | .sheet n low high => s!"{n.x},{n.y},{n.z} {low} {high}"
      | .unknown => "none"
    | _ => some "none"
  | ["room", wide, field, bounds, over] =>
    match pointsOf (ints over) with
    | [lo, hi] =>
      let w := wide.toInt?.getD 0; let room := (Cell.mk lo hi).wider w; let g := guideOf m flats
      some <| match m.state (model field bounds) #[] g (m.left g room m.faces) room w with
        | .free (some b) => s!"free some({b})"
        | .free none => "free none"
        | .sheet n low high => s!"{n.x},{n.y},{n.z} {low} {high}"
        | .crossed => "crossed"
    | _ => some "none"
  | ["follows", e, field, bounds, over, cells, walk] =>
    match pointsOf (ints over) with
    | [lo, hi] =>
      let c : Cell := ⟨lo, hi⟩; let e := e.toInt?.getD 0; let t := (cellsOf (codes cells)).1; let w := passesOf (codes walk)
      some <| yes <| if lo == everywhere.lo && hi == everywhere.hi then m.matches (model field bounds) #[] e (guideOf m flats) t w
        else m.matchesIn (model field bounds) #[] e c (guideOf m flats) t w
    | _ => some "no"
  | ["fails", k, e, field, bounds, p, d, planes] =>
    match pointsOf (ints p), pointsOf (ints d) with
    | p :: _, d :: _ =>
      let f : Fault := if k == "extra" then .extra else if k == "lacking" then .lacking else if k == "closed" then .closed else .hollow
      some (yes (f.at m (model field bounds) #[] (e.toInt?.getD 0) p d (pointsOf (ints planes))))
    | _, _ => some "no"
  | _ => none

def answer (g : Array F) (line : String) : Array F × Option String :=
  match line.splitOn " " with
  | "F" :: w => (g.push (step g w), none)
  | "R" :: f :: box =>
    let e := g.getD f.toNat! default
    let b := (boxOf (box.map fun w => w.toInt?.getD 0)).toArray
    (g, some s!"{show? (e.range b)} | {show? ((e.norm true).range b)} | {show? ((e.norm false).range b)}")
  | "slope" :: f :: box =>
    let b := (boxOf (box.map fun w => w.toInt?.getD 0)).toArray
    (g, some <| match (g.getD f.toNat! default).slope b (Middle.new b) with
      | none => "none"
      | some r => s!"{r.range.lo} {r.range.hi} | {r.n.x} {r.n.y} {r.n.z} | {r.rest.lo} {r.rest.hi}")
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
  let mut m : Mesh := default
  let mut o : Mesh := default
  let mut flats : List P := []
  for line in text.splitOn "\n" do
    if line == "" then
      g := #[]
    else if line.startsWith "M " then
      m := meshOf line
    else if line.startsWith "flats " then
      flats := pointsOf (ints (line.drop 6).toString)
    else if line.startsWith "O " then
      o := meshOf line
    else if let some a := aboutFace line then
      IO.println a
    else if let some a := about m o line then
      IO.println a
    else if let some a := following g m flats line then
      IO.println a
    else
      let (h, a) := answer g line
      g := h
      if let some a := a then IO.println a
