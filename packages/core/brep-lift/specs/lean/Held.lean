import Line

/-!
Held — what the lift chooses at the base and holds in every drag: the divisor of a vertex, and the way round of an outline
(`packages/core/brep-lift/src/room.ts`, `divisorRoom` and `areaOf`; `src/solve.ts`, `linear` and `lineQuadric`;
`src/vertices.ts`; `src/surfaces.ts`; the edges and the directions of `src/rules/finder.ts`; the seams and the identities
of `src/lift.ts`).

A vertex of three planes is a quotient by the determinant of their normals. At the base that is over `leastDivisor`, and a
drag may bring it to zero: two walls come to line up, and only rounding is left of it.

Proved, for normals no longer than 1 and a point that leaves `p`, `q` and `r` of its three planes: its error times the
determinant is at most `|p| + |q| + |r|` (`corner_error`), so while the guard passes it is at most that over the least
divisor (`corner_held`). The line of two planes has its foot by a quotient with the square of the sine between them, not the
sine (`planes_square`): errors `p` and `q` of its numerators move it by at most `(|p| + |q|)` over that (`foot_error`,
`foot_held`), which is why the guard is on the square. A corner that is carried along its line to a plane is off by what it
leaves of the plane over the slope (`slope_error`). The plane through the axes of two round walls that touch turns by what
rounding leaves of the way between them over that way (`axes_error`), so the axes are kept apart.

The area of an outline does not depend on where the origin is (`area_moved`), changes its sign when the outline is run
backwards (`area_back`), and of a triangle is the turn at a corner, which is the guard that triangles have
(`area_triangle`). While the guard passes, an outline that does not cross itself has its inside on the same hand as at the
base (`way_kept`), so each wall its outside.

The frame of a surface takes its `x` across the axis. What is left of a direction across an axis that turns is no less
than what the axis keeps of its own direction at the base, which has a guard (`across_kept`).

A finder that chose a face by its direction chooses it while the two stay parallel. What is zero there must see a small turn.
One less the cosine does not (`fault_small_turn`): of unit vectors it is between half the square of the sine and that square
(`flat_half`, `flat_less`), and the sine is what the kernel asks for. So the sine is what stays zero, and the smaller of the
two what stays over a limit, which then the sine does too. An identity is looked for near the base, where a square is next to
nothing (`fault_near`), and so far from it as well: what is under a limit there is at most that many times the limit as the
square of a drag is that of the far point (`square_far`). What is not quite zero there is asked for again in every drag.

A direction that the kernel chose at the base turns with its solid. It is the same sum of the images of the axes in every drag
(`turned_sum`), so what is drawn is compared with that sum. A frame that keeps the direction of the base instead is off by as
much as the solid has turned (`fault_frozen`).

The area of an outline whose sides do not meet changes with its place (`area_moved_by`, `fault_open`). The sides of a hollow at
an opened face do not, so the guard is not for a hollow.

Assumptions. That an outline does not cross itself is what the guards of `rules/booleans.ts` hold. Of such an outline the
signed area is the area inside, taken once and with the sign of the way round (Green's theorem), which is assumed here
(`Drawn`). That one of four sides or more which never touches itself keeps its way round is argued in
`rules/booleans.ts` and not proved here. That the turns of a solid are linear is assumed (`turned_sum`). The sweep of an arc is a number that is given. Numbers here are exact; those of the code are doubles.
-/

namespace VertexOwner

def cross (a b : Row) : Row := ⟨a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x⟩

/-- The determinant of three normals. -/
def triple (a b c : Row) : Rat := dot a (cross b c)

def leastDivisor : Rat := 1 / 1000000

/-- The guard's value: at the margin where the divisor is the least one. -/
def divisorRoom (divisor : Rat) : Rat := size divisor * (margin / leastDivisor)

/-! ## Sizes -/

theorem size_square (a : Rat) : size a * size a = a * a := by
  unfold size; split <;> grind

theorem size_le {a b : Rat} (nonneg : 0 ≤ b) (h : a * a ≤ b * b) : size a ≤ b := by
  have := size_nonneg a
  have := size_square a
  by_cases le : size a ≤ b
  · exact le
  · have more : b < size a := by grind
    have := Rat.mul_le_mul_of_nonneg_left (Rat.le_of_lt more) nonneg
    have := Rat.mul_lt_mul_of_pos_right more (show 0 < size a by grind)
    grind

/-- Two vectors no longer than 1 have a product of at most 1. -/
theorem dot_le {u v : Row} (hu : dot u u ≤ 1) (hv : dot v v ≤ 1) : dot u v ≤ 1 ∧ -1 ≤ dot u v := by
  have a := dot_nonneg ⟨u.x - v.x, u.y - v.y, u.z - v.z⟩
  have b := dot_nonneg ⟨u.x + v.x, u.y + v.y, u.z + v.z⟩
  simp only [dot] at *
  constructor <;> grind

theorem cross_le {u v : Row} (hu : dot u u ≤ 1) (hv : dot v v ≤ 1) : dot (cross u v) (cross u v) ≤ 1 := by
  have same : dot (cross u v) (cross u v) = dot u u * dot v v - dot u v * dot u v := by
    simp only [dot, cross]; grind
  have := square_nonneg (dot u v)
  have := Rat.mul_le_mul_of_nonneg_left hv (dot_nonneg u)
  grind

/-- A product with a factor of at most 1 either way. -/
theorem part_le {p q t : Rat} (ht : t ≤ 1 ∧ -1 ≤ t) : p * q * t ≤ size p * size q := by
  have hp := size_nonneg p
  have hq := size_nonneg q
  have all := Rat.mul_nonneg hp hq
  have one : p * q = size p * size q ∨ p * q = -(size p * size q) := by
    unfold size; split <;> split <;> grind
  have up := Rat.mul_le_mul_of_nonneg_left ht.1 all
  have down := Rat.mul_le_mul_of_nonneg_left ht.2 all
  rcases one with h | h <;> rw [h] <;> grind

/-- Three vectors no longer than 1, added up `p`, `q` and `r` times. -/
theorem sum_le {u v w : Row} {p q r : Rat} (hu : dot u u ≤ 1) (hv : dot v v ≤ 1) (hw : dot w w ≤ 1) :
    dot ⟨p * u.x + q * v.x + r * w.x, p * u.y + q * v.y + r * w.y, p * u.z + q * v.z + r * w.z⟩
        ⟨p * u.x + q * v.x + r * w.x, p * u.y + q * v.y + r * w.y, p * u.z + q * v.z + r * w.z⟩ ≤
      (size p + size q + size r) * (size p + size q + size r) := by
  have open' : dot ⟨p * u.x + q * v.x + r * w.x, p * u.y + q * v.y + r * w.y, p * u.z + q * v.z + r * w.z⟩
        ⟨p * u.x + q * v.x + r * w.x, p * u.y + q * v.y + r * w.y, p * u.z + q * v.z + r * w.z⟩ =
      p * p * dot u u + q * q * dot v v + r * r * dot w w + 2 * (p * q * dot u v) + 2 * (p * r * dot u w)
        + 2 * (q * r * dot v w) := by
    simp only [dot]; grind
  rw [open']
  have a := Rat.mul_le_mul_of_nonneg_left hu (square_nonneg p)
  have b := Rat.mul_le_mul_of_nonneg_left hv (square_nonneg q)
  have c := Rat.mul_le_mul_of_nonneg_left hw (square_nonneg r)
  have d := part_le (p := p) (q := q) (dot_le hu hv)
  have e := part_le (p := p) (q := r) (dot_le hu hw)
  have f := part_le (p := q) (q := r) (dot_le hv hw)
  have := size_square p
  have := size_square q
  have := size_square r
  grind

/-! ## The divisors of a vertex -/

/-- The error `e` of a corner of three planes, by what it leaves of each. -/
theorem corner_error {a b c e : Row} (ha : dot a a ≤ 1) (hb : dot b b ≤ 1) (hc : dot c c ≤ 1) :
    triple a b c * triple a b c * dot e e ≤
      (size (dot a e) + size (dot b e) + size (dot c e)) * (size (dot a e) + size (dot b e) + size (dot c e)) := by
  have sum := sum_le (p := dot a e) (q := dot b e) (r := dot c e) (cross_le hb hc) (cross_le hc ha) (cross_le ha hb)
  have x : dot a e * (cross b c).x + dot b e * (cross c a).x + dot c e * (cross a b).x = triple a b c * e.x := by
    simp only [triple, dot, cross]; grind
  have y : dot a e * (cross b c).y + dot b e * (cross c a).y + dot c e * (cross a b).y = triple a b c * e.y := by
    simp only [triple, dot, cross]; grind
  have z : dot a e * (cross b c).z + dot b e * (cross c a).z + dot c e * (cross a b).z = triple a b c * e.z := by
    simp only [triple, dot, cross]; grind
  rw [x, y, z] at sum
  have same : dot ⟨triple a b c * e.x, triple a b c * e.y, triple a b c * e.z⟩
      ⟨triple a b c * e.x, triple a b c * e.y, triple a b c * e.z⟩ = triple a b c * triple a b c * dot e e := by
    generalize triple a b c = t
    simp only [dot]; grind
  rw [same] at sum
  exact sum

theorem divisor_kept {divisor : Rat} (guard : margin < divisorRoom divisor) : leastDivisor < size divisor := by
  simp only [divisorRoom, margin, leastDivisor] at *
  grind

/-- A square times the square of a divisor that the guard holds. -/
theorem held_by {divisor square most : Rat} (guard : margin < divisorRoom divisor) (nonneg : 0 ≤ square)
    (bound : divisor * divisor * square ≤ most) : leastDivisor * leastDivisor * square ≤ most := by
  have over := divisor_kept guard
  have positive : (0 : Rat) ≤ leastDivisor := by decide +kernel
  have one := Rat.mul_le_mul_of_nonneg_left (Rat.le_of_lt over) positive
  have two := Rat.mul_le_mul_of_nonneg_right (Rat.le_of_lt over) (size_nonneg divisor)
  have whole : leastDivisor * leastDivisor ≤ divisor * divisor := by
    rw [← size_square divisor]; grind
  have := Rat.mul_le_mul_of_nonneg_right whole nonneg
  grind

/-- While the guard passes, a corner is off by at most what it leaves of its planes over the least divisor. -/
theorem corner_held {a b c e : Row} (ha : dot a a ≤ 1) (hb : dot b b ≤ 1) (hc : dot c c ≤ 1)
    (guard : margin < divisorRoom (triple a b c)) :
    leastDivisor * leastDivisor * dot e e ≤
      (size (dot a e) + size (dot b e) + size (dot c e)) * (size (dot a e) + size (dot b e) + size (dot c e)) :=
  held_by guard (dot_nonneg e) (corner_error ha hb hc)

/-- What the line of two planes is divided by: for unit normals the square of the sine between them. -/
def planesDivisor (a b : Row) : Rat := dot a a * dot b b - dot a b * dot a b

theorem planes_square (a b : Row) : planesDivisor a b = dot (cross a b) (cross a b) := by
  simp only [planesDivisor, dot, cross]; grind

/-- The foot is `α a + β b`. Errors `p` and `q` of the numerators of `α` and `β` move it by `p / d` of `a` and `q / d` of `b`. -/
theorem foot_error {a b : Row} {d p q s t : Rat} (ha : dot a a ≤ 1) (hb : dot b b ≤ 1) (hs : d * s = p) (ht : d * t = q) :
    d * d * dot ⟨s * a.x + t * b.x, s * a.y + t * b.y, s * a.z + t * b.z⟩
        ⟨s * a.x + t * b.x, s * a.y + t * b.y, s * a.z + t * b.z⟩ ≤
      (size p + size q) * (size p + size q) := by
  have sum := sum_le (p := p) (q := q) (r := 0) ha hb hb
  have none : size 0 = 0 := by decide +kernel
  rw [none] at sum
  subst hs ht
  simp only [dot] at *
  grind

theorem foot_held {a b : Row} {p q s t : Rat} (ha : dot a a ≤ 1) (hb : dot b b ≤ 1) (hs : planesDivisor a b * s = p)
    (ht : planesDivisor a b * t = q) (guard : margin < divisorRoom (planesDivisor a b)) :
    leastDivisor * leastDivisor * dot ⟨s * a.x + t * b.x, s * a.y + t * b.y, s * a.z + t * b.z⟩
        ⟨s * a.x + t * b.x, s * a.y + t * b.y, s * a.z + t * b.z⟩ ≤
      (size p + size q) * (size p + size q) :=
  held_by guard (dot_nonneg _) (foot_error ha hb hs ht)

/-- The size of a product is that of its parts. -/
theorem size_mul (a b : Rat) : size (a * b) = size a * size b := by
  have up {p : Rat} (h : 0 ≤ p) : size p = p := by unfold size; grind
  have down {p : Rat} (h : 0 ≤ -p) : size p = -p := by unfold size; grind
  by_cases ha : 0 ≤ a <;> by_cases hb : 0 ≤ b
  · rw [up ha, up hb, up (Rat.mul_nonneg ha hb)]
  · have hb : 0 ≤ -b := by grind
    have h := Rat.mul_nonneg ha hb
    rw [up ha, down hb, down (by grind)]; grind
  · have ha : 0 ≤ -a := by grind
    have h := Rat.mul_nonneg ha hb
    rw [down ha, up hb, down (by grind)]; grind
  · have ha : 0 ≤ -a := by grind
    have hb : 0 ≤ -b := by grind
    have h := Rat.mul_nonneg ha hb
    rw [down ha, down hb, up (by grind)]; grind

/-- A corner that is `off` along its line `d` of where that meets a plane leaves `off` times the slope of it. -/
theorem slope_error {n d : Row} {off : Rat} :
    size (dot n d) * size off = size (dot n ⟨off * d.x, off * d.y, off * d.z⟩) := by
  rw [← size_mul]
  congr 1
  simp only [dot]
  grind

/-- The plane where two round walls touch goes through both axes: its normal is across `v`, from the one to the other. An
error `e` of `v` turns it. The sine of that turn times `|v + e|` is at most `|e|`, so it is small while the axes are apart. -/
theorem axes_error (v e : Row) :
    dot (cross v ⟨v.x + e.x, v.y + e.y, v.z + e.z⟩) (cross v ⟨v.x + e.x, v.y + e.y, v.z + e.z⟩) ≤ dot v v * dot e e := by
  have same : dot (cross v ⟨v.x + e.x, v.y + e.y, v.z + e.z⟩) (cross v ⟨v.x + e.x, v.y + e.y, v.z + e.z⟩) =
      dot v v * dot e e - dot v e * dot v e := by
    simp only [dot, cross]; grind
  have := square_nonneg (dot v e)
  grind

/-- Two walls that line up but for 2⁻⁵⁴, which is rounding. A point 16 mm off leaves each of the three planes by no more than
2⁻⁵⁰ mm: no residual says that it is wrong. The guard does not pass. -/
theorem fault_straight :
    let bit : Rat := 1 / 18014398509481984
    let a : Row := ⟨0, 1, 0⟩; let b : Row := ⟨bit, 1, 0⟩; let c : Row := ⟨0, 0, 1⟩; let e : Row := ⟨16, 0, 0⟩
    dot a e = 0 ∧ dot b e = 16 * bit ∧ dot c e = 0 ∧ divisorRoom (triple a b c) < margin := by
  decide +kernel

/-- Two planes at a sine of 1/100000, over the limit that they are chosen by. Their line is divided by its square: a last
digit of 100 mm, 2⁻⁴⁶, moves it by over 0.0001 mm. The guard on the square does not pass; one on the sine would. -/
theorem fault_square :
    let sine : Rat := 1 / 100000; let digit : Rat := 1 / 70368744177664
    1 / 10000 < digit / (sine * sine) ∧ divisorRoom (sine * sine) < margin ∧ margin < divisorRoom sine := by
  decide +kernel

/-! ## The way round of an outline -/

/-- A side from `a` to `b`, and of an arc its centre, its radius, its way round and how far it turns. -/
structure OutlineSide where
  a : Rat × Rat
  b : Rat × Rat
  arc : Option ((Rat × Rat) × Rat × Rat × Rat)

def flat (p q : Rat × Rat) : Rat := p.1 * q.2 - p.2 * q.1

/-- Twice the area between a side and the origin. -/
def sideArea (s : OutlineSide) : Rat :=
  match s.arc with
  | none => flat s.a s.b
  | some (c, r, turn, sweep) => flat c (s.b.1 - s.a.1, s.b.2 - s.a.2) + r * r * sweep * turn

/-- Twice the signed area of an outline. -/
def area : List OutlineSide → Rat
  | [] => 0
  | s :: sides => sideArea s + area sides

def moved (t : Rat × Rat) (p : Rat × Rat) : Rat × Rat := (p.1 + t.1, p.2 + t.2)
def sideMoved (t : Rat × Rat) (s : OutlineSide) : OutlineSide :=
  ⟨moved t s.a, moved t s.b, s.arc.map fun (c, rest) => (moved t c, rest)⟩
/-- The same side from its other end. -/
def sideBack (s : OutlineSide) : OutlineSide :=
  ⟨s.b, s.a, s.arc.map fun (c, r, turn, sweep) => (c, r, -turn, sweep)⟩

/-- How far the sides go together: nowhere, for an outline that is closed. -/
def gone : List OutlineSide → Rat × Rat
  | [] => (0, 0)
  | s :: sides => (s.b.1 - s.a.1 + (gone sides).1, s.b.2 - s.a.2 + (gone sides).2)

theorem area_moved_by (t : Rat × Rat) (sides : List OutlineSide) :
    area (sides.map (sideMoved t)) = area sides + flat t (gone sides) := by
  induction sides with
  | nil => simp only [List.map_nil, area, gone, flat]; grind
  | cons s sides ih =>
    simp only [List.map_cons, area, ih, gone]
    rcases s with ⟨a, b, _ | ⟨c, r, turn, sweep⟩⟩ <;> simp only [sideArea, sideMoved, Option.map, moved, flat] <;> grind

/-- The area of a closed outline does not depend on where the origin is. -/
theorem area_moved (t : Rat × Rat) {sides : List OutlineSide} (closed : gone sides = (0, 0)) :
    area (sides.map (sideMoved t)) = area sides := by
  rw [area_moved_by, closed]
  simp only [flat]
  grind

/-- Run backwards, an outline has the area with the other sign. -/
theorem area_back (sides : List OutlineSide) : area (sides.map sideBack) = -area sides := by
  induction sides with
  | nil => simp only [List.map_nil, area]; grind
  | cons s sides ih =>
    simp only [List.map_cons, area, ih]
    rcases s with ⟨a, b, _ | ⟨c, r, turn, sweep⟩⟩ <;> simp only [sideArea, sideBack, Option.map, flat] <;> grind

/-- Of a triangle it is the turn at a corner: one guard for both. -/
theorem area_triangle (p q r : Rat × Rat) :
    area [⟨p, q, none⟩, ⟨q, r, none⟩, ⟨r, p, none⟩] = flat (q.1 - p.1, q.2 - p.2) (r.1 - q.1, r.2 - q.2) := by
  simp only [area, sideArea, flat]
  grind

/-- An outline that does not cross itself: it goes round its inside once, `way` 1 with that on the left and -1 on the right. -/
structure Drawn (sides : List OutlineSide) (way : Rat) : Prop where
  once : way = 1 ∨ way = -1
  inside : 0 < way * area sides

/-- The guard's value: the area now, with the sign of the base taken out. -/
def wayRoom (base now : List OutlineSide) : Rat := area now * (if 0 ≤ area base then 1 else -1)

/-- While the guard passes, the inside is on the hand where it was at the base. -/
theorem way_kept {base now : List OutlineSide} {was is : Rat} (before : Drawn base was) (after : Drawn now is)
    (guard : 0 < wayRoom base now) : is = was := by
  obtain ⟨one, two⟩ := before
  obtain ⟨three, four⟩ := after
  unfold wayRoom at guard
  rcases one with rfl | rfl <;> rcases three with rfl | rfl <;> split at guard <;> grind

/-- The area of two chords and a corner past the one between them, which is where the third side comes to be: above the chord
at the base, below it now. No side meets another but at a corner, before or after. -/
theorem fault_over :
    let over (h : Rat) : List OutlineSide := [⟨(0, 0), (20, 0), none⟩, ⟨(20, 0), (10, h), none⟩, ⟨(10, h), (0, 0), none⟩]
    wayRoom (over 15) (over (-2)) < 0 ∧ 0 < wayRoom (over 15) (over 2) := by
  decide +kernel

/-- An outline that is open by 10 along Y. Moved by 30 along X, and the same in every other way, its area changes its sign. -/
theorem fault_open :
    let sides : List OutlineSide := [⟨(0, 0), (20, 0), none⟩, ⟨(20, 0), (10, 10), none⟩]
    wayRoom sides (sides.map (sideMoved (-30, 0))) < 0 := by
  decide +kernel

/-! ## Directions -/

/-- The square of the sine between two directions of any length. -/
def sineSquare (n d : Row) : Rat := dot (cross n d) (cross n d) / (dot n n * dot d d)

theorem sine_of {n d : Row} (hn : dot n n = 1) (hd : dot d d = 1) : sineSquare n d = 1 - dot n d * dot n d := by
  have same : dot (cross n d) (cross n d) = dot n n * dot d d - dot n d * dot n d := by
    simp only [dot, cross]; grind
  unfold sineSquare
  rw [same, hn, hd]
  grind

/-- One less the cosine, either way along. -/
def flatOff (n d : Row) : Rat := 1 - size (dot n d)

theorem cosine_le {n d : Row} (hn : dot n n = 1) (hd : dot d d = 1) : size (dot n d) ≤ 1 := by
  have := dot_le (show dot n n ≤ 1 by grind) (show dot d d ≤ 1 by grind)
  unfold size; split <;> grind

theorem flat_less {n d : Row} (hn : dot n n = 1) (hd : dot d d = 1) : flatOff n d ≤ sineSquare n d := by
  rw [sine_of hn hd, ← size_square (dot n d)]
  have := Rat.mul_le_mul_of_nonneg_left (cosine_le hn hd) (size_nonneg (dot n d))
  unfold flatOff
  grind

theorem flat_half {n d : Row} (hn : dot n n = 1) (hd : dot d d = 1) : sineSquare n d ≤ 2 * flatOff n d := by
  rw [sine_of hn hd, ← size_square (dot n d)]
  have := square_nonneg (1 - size (dot n d))
  unfold flatOff
  grind

/-- A turn of 2/100000 radians. The kernel, which asks for a sine of at most 1/1000000, has lost the face; one less the cosine
is under 1/1000000000. -/
theorem fault_small_turn :
    let t : Rat := 1 / 100000; let n : Row := ⟨0, 0, 1⟩
    let d : Row := ⟨2 * t / (1 + t * t), 0, (1 - t * t) / (1 + t * t)⟩
    dot d d = 1 ∧ flatOff n d < 1 / 1000000000 ∧ 1 / 1000000 * (1 / 1000000) < sineSquare n d := by
  decide +kernel

/-- The square of a parameter in millionths: nothing at the points near the base, over the limit at the one that is far. -/
theorem fault_near :
    let square (a : Rat) : Rat := 1 / 1000000 * (a * a)
    square (137 / 10000) < 1 / 1000000000 ∧ 1 / 100000000 < square (7137 / 1000) ∧ 1 / 1000 < square 100 := by
  decide +kernel

/-- What a square that is under the limit at the far point comes to in a drag. -/
theorem square_far {factor far drag limit : Rat} (under : factor * (far * far) ≤ limit) :
    factor * (drag * drag) * (far * far) ≤ limit * (drag * drag) := by
  have := Rat.mul_le_mul_of_nonneg_right under (square_nonneg drag)
  grind

/-- `x`, `y` and `z` times the three rows. -/
def sum (by' i j k : Row) : Row :=
  ⟨by'.x * i.x + by'.y * j.x + by'.z * k.x, by'.x * i.y + by'.y * j.y + by'.z * k.y, by'.x * i.z + by'.y * j.z + by'.z * k.z⟩

/-- The images of the three axes at the base and now, and how far what is drawn is from where a direction has turned. -/
structure Turned where
  base : Row × Row × Row
  now : Row × Row × Row

def spun (t : Turned) (direction : Row) : Row :=
  sum ⟨dot t.base.1 direction, dot t.base.2.1 direction, dot t.base.2.2 direction⟩ t.now.1 t.now.2.1 t.now.2.2

/-- The square of how far what is drawn is from that. -/
def turnedFrom (t : Turned) (direction drawn : Row) : Rat :=
  let s := spun t direction
  dot ⟨s.x - drawn.x, s.y - drawn.y, s.z - drawn.z⟩ ⟨s.x - drawn.x, s.y - drawn.y, s.z - drawn.z⟩

/-- A direction `by'` of the solid before it was turned is found again from where it lies at the base, and now. -/
theorem turned_sum {i j k : Row} (now : Row × Row × Row) (by' : Row) (hi : dot i i = 1) (hj : dot j j = 1) (hk : dot k k = 1)
    (hij : dot i j = 0) (hik : dot i k = 0) (hjk : dot j k = 0) :
    spun ⟨(i, j, k), now⟩ (sum by' i j k) = sum by' now.1 now.2.1 now.2.2 := by
  have a : dot i (sum by' i j k) = by'.x := by
    have : dot i (sum by' i j k) = by'.x * dot i i + by'.y * dot i j + by'.z * dot i k := by simp only [dot, sum]; grind
    rw [this, hi, hij, hik]; grind
  have b : dot j (sum by' i j k) = by'.y := by
    have : dot j (sum by' i j k) = by'.x * dot i j + by'.y * dot j j + by'.z * dot j k := by simp only [dot, sum]; grind
    rw [this, hj, hij, hjk]; grind
  have c : dot k (sum by' i j k) = by'.z := by
    have : dot k (sum by' i j k) = by'.x * dot i k + by'.y * dot j k + by'.z * dot k k := by simp only [dot, sum]; grind
    rw [this, hk, hik, hjk]; grind
  simp only [spun, a, b, c]

/-- A cylinder about Z turned by a quarter about its own axis, with the `x` of the base: across the axis as it is, that `x`
stays, and the seam of the solid has gone a quarter round. Turned about the `x` itself it is right. -/
theorem fault_frozen :
    let x : Row := ⟨1, 0, 0⟩; let y : Row := ⟨0, 1, 0⟩; let z : Row := ⟨0, 0, 1⟩; let down : Row := ⟨0, 0, -1⟩
    turnedFrom ⟨(x, y, z), (y, ⟨-1, 0, 0⟩, z)⟩ x x = 2 ∧ turnedFrom ⟨(x, y, z), (x, z, ⟨0, -1, 0⟩)⟩ x x = 0 ∧
      turnedFrom ⟨(x, y, z), (x, down, y)⟩ x x = 0 := by
  decide +kernel

/-! ## The frame of a surface -/

/-- What is left of `x` across an axis `z` is no less than what the axis keeps of its direction `n` at the base. -/
theorem across_kept {x n z : Row} (hx : dot x x = 1) (hn : dot n n = 1) (square : dot x n = 0) (hz : dot z z = 1) :
    dot z n * dot z n ≤ 1 - dot x z * dot x z := by
  have rest := dot_nonneg ⟨z.x - dot x z * x.x - dot z n * n.x, z.y - dot x z * x.y - dot z n * n.y,
    z.z - dot x z * x.z - dot z n * n.z⟩
  have same : dot ⟨z.x - dot x z * x.x - dot z n * n.x, z.y - dot x z * x.y - dot z n * n.y,
      z.z - dot x z * x.z - dot z n * n.z⟩ ⟨z.x - dot x z * x.x - dot z n * n.x, z.y - dot x z * x.y - dot z n * n.y,
      z.z - dot x z * x.z - dot z n * n.z⟩ = dot z z - 2 * (dot x z * dot x z) - 2 * (dot z n * dot z n)
        + dot x z * dot x z * dot x x + dot z n * dot z n * dot n n + 2 * (dot x z * dot z n * dot x n) := by
    generalize hp : dot x z = p
    generalize hq : dot z n = q
    simp only [dot] at *
    grind
  rw [same, hx, hn, square, hz] at rest
  grind

end VertexOwner

#print axioms VertexOwner.size_square
#print axioms VertexOwner.size_le
#print axioms VertexOwner.dot_le
#print axioms VertexOwner.cross_le
#print axioms VertexOwner.part_le
#print axioms VertexOwner.sum_le
#print axioms VertexOwner.corner_error
#print axioms VertexOwner.divisor_kept
#print axioms VertexOwner.held_by
#print axioms VertexOwner.corner_held
#print axioms VertexOwner.planes_square
#print axioms VertexOwner.foot_error
#print axioms VertexOwner.foot_held
#print axioms VertexOwner.size_mul
#print axioms VertexOwner.slope_error
#print axioms VertexOwner.axes_error
#print axioms VertexOwner.fault_straight
#print axioms VertexOwner.fault_square
#print axioms VertexOwner.area_moved_by
#print axioms VertexOwner.area_moved
#print axioms VertexOwner.area_back
#print axioms VertexOwner.area_triangle
#print axioms VertexOwner.way_kept
#print axioms VertexOwner.fault_over
#print axioms VertexOwner.fault_open
#print axioms VertexOwner.sine_of
#print axioms VertexOwner.cosine_le
#print axioms VertexOwner.flat_less
#print axioms VertexOwner.flat_half
#print axioms VertexOwner.fault_small_turn
#print axioms VertexOwner.fault_near
#print axioms VertexOwner.square_far
#print axioms VertexOwner.turned_sum
#print axioms VertexOwner.fault_frozen
#print axioms VertexOwner.across_kept
