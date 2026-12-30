import Around
/-!
Answers a question about triangles and their exact faces with the proved definitions. A question that asks more than fits in the
128 bits of the program is answered `no`, as the program does.

- `K <face> <within> <corners> <look> <rest>`   whether that shows the triangle to be within that many ticks of the face
- `J <face> <within> <corners> <place>`   whether that place on the triangle is shown to be further away
- `E <within> <ends> <pins>`   whether the edge between those control points is shown to be within that many ticks of the side
- `U <within> <most> <corners> <sizes>`   whether no more than so many cubic ticks are shown to lie that near a triangle

A face is `plane`, `cylinder`, `cone`, `ball` or `torus` and its numbers, in the order of `Exact`. A look is a direction, its length
from above, and for each corner how far out it is at least and then for each at most. The rest is `k`, `l`, a turn and its length
from above. A place is three shares and `k`, `l`, `lo`, `hi` and `gap`. A pin is
a control point and its place on the side, in 65536ths. Sizes
are twice the area from below and from above, and three sides. All are joined with commas.
-/
namespace Geo

def exactOf (kind : String) (n : List Int) : Option Exact :=
  match kind, n with
  | "plane", [a, b, c, x, y, z] => some (.plane ⟨a, b, c⟩ ⟨x, y, z⟩)
  | "cylinder", [a, b, c, x, y, z, r] => some (.cylinder ⟨a, b, c⟩ ⟨x, y, z⟩ r)
  | "cone", [a, b, c, x, y, z, r, t, w] => some (.cone ⟨a, b, c⟩ ⟨x, y, z⟩ r t w)
  | "ball", [a, b, c, r] => some (.ball ⟨a, b, c⟩ r)
  | "torus", [a, b, c, x, y, z, r, t] => some (.torus ⟨a, b, c⟩ ⟨x, y, z⟩ r t)
  | _, _ => none

def pinsOf : List Int → Option (List Pin)
  | [] => some []
  | x :: y :: z :: k :: l => (pinsOf l).map ((⟨x, y, z⟩, k) :: ·)
  | _ => none

/-- `none` when the line is no question about faces. -/
def aboutFace (line : String) : Option String :=
  let numbers (s : String) : List Int := (s.splitOn ",").map fun w => w.toInt?.getD 0
  let face (s : String) : Option Exact := match s.splitOn "," with
    | kind :: rest => exactOf kind (numbers (",".intercalate rest))
    | [] => none
  let yes (b : Bool) : Option String := some (if b then "yes" else "no")
  match line.splitOn " " with
  | ["K", f, e, corners, look, rest] =>
    match face f, e.toInt?, numbers corners, numbers look, numbers rest with
    | some f, some e, [a, b, c, d, g, h, i, j, k], [x, y, z, w, l1, l2, l3, h1, h2, h3], [m, l, t, u, v] =>
      let s : Shown := ⟨⟨⟨x, y, z⟩, w, (l1, l2, l3), (h1, h2, h3)⟩, m, l, (t, u), v⟩
      yes (f.fits e s ⟨a, b, c⟩ ⟨d, g, h⟩ ⟨i, j, k⟩ && f.near e s ⟨a, b, c⟩ ⟨d, g, h⟩ ⟨i, j, k⟩)
    | _, _, _, _, _ => some "unread"
  | ["J", f, e, corners, place] =>
    match face f, e.toInt?, numbers corners, numbers place with
    | some f, some e, [a, b, c, d, g, h, i, j, k], [s1, s2, s3, m, l, lo, hi, gap] =>
      let s : Stray := ⟨s1, s2, s3, m, l, lo, hi, gap⟩
      yes (f.fitsFar e s ⟨a, b, c⟩ ⟨d, g, h⟩ ⟨i, j, k⟩ && f.far e s ⟨a, b, c⟩ ⟨d, g, h⟩ ⟨i, j, k⟩)
    | _, _, _, _ => some "unread"
  | ["E", e, ends, pins] =>
    match e.toInt?, numbers ends, pinsOf (numbers pins) with
    | some e, [a, b, c, d, g, h], some pins => yes (sideFits (2^16) e ⟨a, b, c⟩ ⟨d, g, h⟩ pins && sideNear (2^16) e ⟨a, b, c⟩ ⟨d, g, h⟩ pins)
    | _, _, _ => some "unread"
  | ["U", e, most, corners, sizes] =>
    match e.toInt?, most.toInt?, numbers corners, numbers sizes with
    | some e, some most, [a, b, c, d, g, h, i, j, k], [low, high, x, y, z] =>
      let s : Around := ⟨low, high, (x, y, z)⟩
      yes (roundFits e most s ⟨a, b, c⟩ ⟨d, g, h⟩ ⟨i, j, k⟩ && roundMost e most s ⟨a, b, c⟩ ⟨d, g, h⟩ ⟨i, j, k⟩)
    | _, _, _, _ => some "unread"
  | _ => none
end Geo
