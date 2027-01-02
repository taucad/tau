/-!
Room — the guards that keep apart what the kernel makes (`packages/core/brep-lift/src/room.ts`, and the two that
`rules/booleans.ts` writes with `apart` and `keepOrder`), and what the shells of a build say of their walls
(`src/credit.ts`).

Each value mirrors a function of the code; a guard passes while its value is above its margin, which is above zero.
Proved: a blend touches both walls of its corner at the length `trim` (`blend_touches`), and while `wall` is above zero
the blends at its two ends stay apart and on it (`wall_room`); two hollows, or a blend and what comes near it, stay
apart by the room asked for (`hollows_apart`, `blend_apart`); past a corner the edges of two blends cross, and one blend
runs out, at the length `past` (`edges_cross`, `edge_runs_out`), and what keeps clear of that tip keeps clear of all
that the blend has there (`tip_holds`); a chamfer leans evenly (`bevel_even`), one about an axis does not reach it (`cap_open`) and a plane kept
clear of one holds none of its edges (`chamfer_clear`); a rim is moved by more than the shell's tolerance or by
nothing the kernel can see (`rim_sure`); the middle of an arc keeps ten times the distance at which the library's circle
opens the outline (`between_kept`); the ends of a face's trims, rounded to 32 bits, differ by less than the table allows
(`box_held`); a hollow has room just where its side goes the way of the side it is moved from (`hollow_room`); an arc that touched an
opened face meets it at one place within the kernel's reach (`once_met`), where else it is a tie (`crossings_tie`); a
torus and each that it is the offset of keep off their axis (`ring_clear`), where else they reach it (`ring_met`); what ends on a circle keeps off its quarter points by more than
the tolerance of a shell (`quarter_kept`); a line about an axis rises enough to make a cone (`rise_kept`); an offset
joins what its corners open and cuts what they close (`joint_gap`), its sides have a length all the way (`side_between`)
and hold together at their ends (`side_kept`, and `arc_kept` for an arc, whose ends are its chord apart),
its corners turn by more than the library loses (`turn_kept`), and the outline runs the way the library takes it to
(`way_kept`, `point_adds`); the solid
that a face is of is among those it may be of, and what the face says holds for each of them (`owner_among`,
`said_own`); and what is said of a wall depends on the faces of its own shell alone (`credit_own`). What was wrong before
is a `decide` theorem of each kind.

The namespace is that of the package's first module, which the runner's audit asks for.

Assumptions. The limits are measured on the kernel and not proved: 0.001 mm for a shell, 1e-10 of the squares for an
arc through a point, 1.3e-5 mm for a corner of an offset and how far its rounding parts two sides, 1e-4 of a box for the table's writer, a tenth of the rest of its circle for an arc, 1e-7 of its
length for a cone. OpenCascade is not modelled: that it draws what has room is
what the tests against the kernel say. Numbers here are exact, those of the code are doubles, and lengths come as
numbers, for their square roots are not modelled. `hollow_room` is of a wall between two square corners. That faces which
hang together through edges of two trims are of one solid is assumed, and that a solid has a surface by rule on each of
its faces: a build where one has none is not `exact`. The blend of a wall that is an arc is not modelled: no rule draws it.
That an offset whose sides all keep a length does not meet the outline it came from is argued in `offsetOf` and not
proved, and the argument leaves one case open; that neither crosses itself are guards of their own.
The TypeScript is checked against this model through the goldens `LiftOracle.lean` writes
(`src/room.differential.test.ts`).
-/
namespace VertexOwner

/-! ## Blends on one wall (fault 6) -/

/-- How far from a corner that turns by the sine `s` and the cosine `c` a blend of radius `r` starts. -/
def trim (r s c : Rat) : Rat := r * (if 0 ≤ s then s else -s) / (1 + c)
/-- What the blends leave of a wall. -/
def wall (length : Rat) (trims : List Rat) : Rat := length - trims.sum

/-- One wall comes along `(1, 0)` to the corner at the origin and the next leaves along `(c, s)`. The circle about
`(-t, r)` of radius `r` touches the first at `t` before the corner; it touches the second at `t` after it: its centre
is `r` from that line, and `t` along it. -/
theorem blend_touches {r s c : Rat} (unit : s * s + c * c = 1) (left : 0 ≤ s) (turns : 0 < 1 + c) :
    c * r - s * (-trim r s c) = r ∧ c * (-trim r s c) + s * r = trim r s c := by
  have t : trim r s c * (1 + c) = r * s := by unfold trim; rw [ite_eq_left left]; grind
  have ne : 1 + c ≠ 0 := by grind
  have cancel : ∀ x y : Rat, (1 + c) * x = (1 + c) * y → x = y := by
    intro x y h
    have : (1 + c)⁻¹ * ((1 + c) * x) = (1 + c)⁻¹ * ((1 + c) * y) := by rw [h]
    grind
  constructor
  · apply cancel; grind
  · grind

theorem trim_nonneg {r s c : Rat} (radius : 0 ≤ r) (turns : 0 < 1 + c) : 0 ≤ trim r s c := by
  unfold trim
  rw [Rat.div_def]
  exact Rat.mul_nonneg (Rat.mul_nonneg radius (by split <;> grind)) (Rat.le_of_lt (Rat.inv_pos.mpr turns))

/-- Of a wall from 0 to `length`, one blend takes up to `a` and the other from `length - b` on. -/
theorem wall_room {length a b : Rat} (ha : 0 ≤ a) (hb : 0 ≤ b) (guard : 0 < wall length [a, b]) :
    a < length - b ∧ a < length ∧ 0 < length - b := by
  simp only [wall, List.sum_cons, List.sum_nil] at guard
  grind

theorem wall_room_one {length a : Rat} (guard : 0 < wall length [a]) : a < length := by
  simp only [wall, List.sum_cons, List.sum_nil] at guard
  grind

/-- A ring 9 mm wide with a blend of 4.6 mm at each rim: no room, though each blend alone has some. -/
theorem fault_six : wall 9 [trim (46/10) 1 0, trim (46/10) 1 0] < 0 ∧ 0 < wall 9 [trim (46/10) 1 0] := by decide +kernel

/-! ## Chamfers

The distance `d` of a chamfer is measured along each wall from its edge. Across the edge, with the edge at the origin and
the walls along the unit vectors `(a, b)` and `(u, v)`, it goes from `d (a, b)` to `d (u, v)`. -/

/-- It leans as far from one wall as from the other, by which the code tells whose chamfer a plane is: its normal
`(a + u, b + v)` is square to it and makes the same product with both. -/
theorem bevel_even {a b u v d : Rat} (one : a * a + b * b = 1) (two : u * u + v * v = 1) :
    (a + u) * (d * a - d * u) + (b + v) * (d * b - d * v) = 0 ∧
      (a + u) * a + (b + v) * b = (a + u) * u + (b + v) * v := by
  constructor <;> grind

/-! ## Past a corner

The edges that blends leave on the flat face are `d` from their walls. One wall comes along `(1, 0)` to the corner at the
origin and the next leaves along `(c, s)`; for a corner that turns the other way, all is seen in a mirror. -/

/-- How far past its corner a blend goes along its wall: to where it crosses the blend of the next wall, or, where that
has none, to where it runs out on that wall. -/
def past (d s c : Rat) (both : Bool) : Rat :=
  if both then trim d s c else d * ((if 0 ≤ c then c else 0) / (if 0 ≤ s then s else -s))

/-- On the side the corner turns away from, the point at `past` is `d` from both walls: the two edges cross there. The
square of its distance from the corner is `2 d² / (1 + c)`. -/
theorem edges_cross {d s c : Rat} (unit : s * s + c * c = 1) (left : 0 ≤ s) (turns : 0 < 1 + c) :
    s * past d s c true - c * (-d) = d ∧
      (past d s c true * past d s c true + d * d) * (1 + c) = 2 * (d * d) := by
  have t : past d s c true * (1 + c) = d * s := by simp only [past, trim, ite_true, ite_eq_left left]; grind
  have ne : 1 + c ≠ 0 := by grind
  have cancel : ∀ x y : Rat, (1 + c) * x = (1 + c) * y → x = y := by
    intro x y h
    have : (1 + c)⁻¹ * ((1 + c) * x) = (1 + c)⁻¹ * ((1 + c) * y) := by rw [h]
    grind
  constructor
  · apply cancel; grind
  · apply cancel; grind

/-- Up to a square corner that is no more than `d` along the wall, so the crossing is within `d √2` of the corner. -/
theorem past_square {d s c : Rat} (distance : 0 ≤ d) (unit : s * s + c * c = 1) (left : 0 ≤ s) (square : 0 ≤ c) :
    past d s c true ≤ d := by
  have small : s ≤ 1 := by
    apply Classical.byContradiction
    intro h
    have big : 1 < s := by grind
    have := Rat.mul_le_mul_of_nonneg_left (Rat.le_of_lt big) left
    have := Rat.mul_nonneg square square
    grind
  have pos : 0 < 1 + c := by grind
  have bound : d * s ≤ d * (1 + c) := Rat.mul_le_mul_of_nonneg_left (by grind) distance
  simp only [past, trim, ite_true, ite_eq_left left]
  rw [Rat.div_def]
  have := Rat.mul_le_mul_of_nonneg_right bound (Rat.le_of_lt (Rat.inv_pos.mpr pos))
  have ne : 1 + c ≠ 0 := by grind
  have : d * (1 + c) * (1 + c)⁻¹ = d := by rw [Rat.mul_assoc, Rat.mul_inv_cancel _ ne, Rat.mul_one]
  grind

/-- On the side the corner turns to, the point at `past` is on the next wall, `d` from the first. -/
theorem edge_runs_out {d s c : Rat} (left : 0 < s) (ahead : 0 ≤ c) : s * past d s c false - c * d = 0 := by
  have ne : s ≠ 0 := by grind
  simp only [past, Bool.false_eq_true, ite_false, ite_eq_left ahead, ite_eq_left (Rat.le_of_lt left)]
  grind

/-- All that a blend has past its corner is in the triangle of the corner, the point `d` beside it and the tip: a
direction `(p, q)` that has those three on one side of `m` has all of it there. So a guard that looks at them is
enough. -/
theorem tip_holds {d t p q m x z : Rat} (distance : 0 < d) (corner : 0 ≤ m) (beside : q * d ≤ m)
    (tip : p * t + q * d ≤ m) (ahead : 0 ≤ x) (low : 0 ≤ z) (high : z ≤ d) (within : x * d ≤ t * z) :
    p * x + q * z ≤ m := by
  have scaled : d * (p * x + q * z) ≤ d * m := by
    have bound : z * m ≤ d * m := Rat.mul_le_mul_of_nonneg_right high corner
    rcases Classical.em (0 ≤ p) with up | down
    · have := Rat.mul_le_mul_of_nonneg_left within up
      have := Rat.mul_le_mul_of_nonneg_left tip low
      grind
    · have := Rat.mul_le_mul_of_nonneg_left beside low
      have : 0 ≤ d * (-p * x) := Rat.mul_nonneg (Rat.le_of_lt distance) (Rat.mul_nonneg (by grind) ahead)
      grind
  exact Rat.le_of_mul_le_mul_left scaled distance

/-- At a square corner the crossing is at `(1, 1)` for `d` = 1, and at one of sine 3/5 a blend runs out at `(4/3, 1)`:
both farther from the corner than `d`, so a disc of that radius holds neither. Past a square corner there is no bound:
at the cosine -4/5 two edges cross 3 mm on. -/
theorem corner_fault : past 1 1 0 true = 1 ∧ past 1 (3/5) (4/5) false = 4/3 ∧ past 1 (3/5) (-4/5) true = 3 := by
  decide +kernel

/-- What is left of a flat face inside a chamfer about an axis, by the radius of its rim. -/
def cap (radius : Rat) : Rat := radius - 1/100

/-- While both rims have a radius, so has every circle of the chamfer between them: it does not reach the axis. -/
theorem cap_open {inner outer t : Rat} (guard : 0 < cap inner) (wall : 0 < outer) (low : 0 ≤ t) (high : t ≤ 1) :
    0 < inner + t * (outer - inner) := by
  unfold cap at guard
  have a : 0 ≤ t * outer := Rat.mul_nonneg low (Rat.le_of_lt wall)
  have b : 0 ≤ (1 - t) * inner := Rat.mul_nonneg (by grind) (by grind)
  rcases Classical.em (t = 1) with rfl | ne
  · grind
  · have : 0 < (1 - t) * inner := Rat.mul_pos (by grind) (by grind)
    grind

/-- A chamfer of 3 mm round a pin of radius 2 mm, and one of 1 mm. -/
theorem cap_fault : cap (2 - 3) < 0 ∧ 0 < cap (2 - 1) := by decide +kernel

/-! ## Two hollows, and a blend beside what is cut (faults 2 and 5) -/

def least : List Rat → Rat
  | [] => 0
  | [a] => a
  | a :: l => if a ≤ least l then a else least l
def most : List Rat → Rat
  | [] => 0
  | [a] => a
  | a :: l => if most l ≤ a then a else most l

theorem least_le {l : List Rat} {a : Rat} (h : a ∈ l) : least l ≤ a := by
  induction l with
  | nil => simp at h
  | cons b l ih =>
    match l, h, ih with
    | [], h, _ => simp at h; subst h; simp [least]
    | c :: l, h, ih =>
      unfold least
      rcases List.mem_cons.mp h with rfl | h
      · split <;> grind
      · have := ih h; split <;> grind

theorem le_most {l : List Rat} {a : Rat} (h : a ∈ l) : a ≤ most l := by
  induction l with
  | nil => simp at h
  | cons b l ih =>
    match l, h, ih with
    | [], h, _ => simp at h; subst h; simp [most]
    | c :: l, h, ih =>
      unfold most
      rcases List.mem_cons.mp h with rfl | h
      · split <;> grind
      · have := ih h; split <;> grind

/-- How far the points of one side start past those of the other along a direction, less the room asked for. -/
def gap (under over : List Rat) (room : Rat) : Rat := least over - (most under + room)

/-- A point between two of a list. -/
def Between (l : List Rat) (x : Rat) : Prop := ∃ a ∈ l, ∃ b ∈ l, a ≤ x ∧ x ≤ b

theorem hollows_apart {under over : List Rat} {room x y : Rat} (guard : 0 < gap under over room) (hx : Between under x)
    (hy : Between over y) : room < y - x := by
  obtain ⟨_, _, b, mb, _, hb⟩ := hx
  obtain ⟨a, ma, _, _, ha, _⟩ := hy
  have := le_most mb
  have := least_le ma
  unfold gap at guard
  grind

/-- The points of an edge, each with the radius of its blend to both sides. -/
def swell (edge : List Rat) (radius : Rat) : List Rat := edge.flatMap fun e => [e - radius, e + radius]

/-- What is up to a radius from an edge keeps the room from what is beside it. -/
theorem blend_apart {edge over : List Rat} {radius room x y : Rat} (guard : 0 < gap (swell edge radius) over room)
    (hx : ∃ e, Between edge e ∧ e - radius ≤ x ∧ x ≤ e + radius) (hy : Between over y) : room < y - x := by
  obtain ⟨e, ⟨a, ma, b, mb, ha, hb⟩, h0, h1⟩ := hx
  refine hollows_apart guard ⟨a - radius, ?_, b + radius, ?_, by grind, by grind⟩ hy
  · exact List.mem_flatMap.mpr ⟨a, ma, by simp⟩
  · exact List.mem_flatMap.mpr ⟨b, mb, by simp⟩

/-- The plane `p` of a clause keeps clear of a chamfer of `d` at the height `h`: none of the edges that it has, all of
them within `d` of that height, is in the plane. -/
theorem chamfer_clear {h d p x : Rat} (guard : 0 < gap (swell [h] d) [p] 0) (on : h - d ≤ x ∧ x ≤ h + d) : x ≠ p := by
  have h1 := blend_apart (x := x) (y := p) guard ⟨h, ⟨h, by simp, h, by simp, by grind, by grind⟩, on⟩
    ⟨p, by simp, p, by simp, by grind, by grind⟩
  grind

/-- A cut 3 mm from an edge clears the edge and not its blend of 4 mm. -/
theorem fault_five : 0 < gap [0] [3, 8] 0 ∧ gap (swell [0] 4) [3, 8] 0 < 0 := by decide +kernel

/-! ## A rim that leans (fault 8) -/

def larger (a b : Rat) : Rat := if b ≤ a then a else b
def rim (shift : Rat) : Rat := larger (shift - 1/1000) (2/10000 - shift * 1000000)

theorem larger_pos {a b : Rat} (h : 0 < larger a b) : 0 < a ∨ 0 < b := by
  unfold larger at h; split at h
  · exact Or.inl h
  · exact Or.inr h

/-- Squaring the wall moves the rim by more than the tolerance of a shell, or by under 1e-9 mm. -/
theorem rim_sure {shift : Rat} (guard : 0 < rim shift) : 1/1000 < shift ∨ shift < 1/1000000000 := by
  rcases larger_pos guard with h | h
  · left; grind
  · right; grind

/-- The rims of every outline, those of the hollows of earlier shells too: a guard on each holds each. -/
theorem rims_sure {shifts : List Rat} (guards : ∀ s ∈ shifts, 0 < rim s) :
    ∀ s ∈ shifts, 1/1000 < s ∨ s < 1/1000000000 := fun s h => rim_sure (guards s h)

theorem fault_eight : rim (6/10000) < 0 := by decide +kernel

/-! ## A point between the ends of an arc (fault 7) -/

def between (distance squares : Rat) : Rat := distance - (squares / 1000000000 + 1/1000000)

/-- The library's circle opens the outline at 1e-10 of the squares, measured. -/
theorem between_kept {distance squares : Rat} (h : 0 ≤ squares) (guard : 0 < between distance squares) :
    1/1000000 < distance ∧ squares / 10000000000 * 10 < distance := by
  unfold between at guard
  constructor <;> grind

theorem fault_seven : between (4/1000000) 87200 < 0 := by decide +kernel

/-! ## A face that 32 bits can hold (fault 4) -/

def box (size farthest : Rat) : Rat := larger size (1/100) - farthest * (12/10000)
/-- How far a number of the table may be off: half a step of 24 bits. -/
def rounding (farthest : Rat) : Rat := farthest / 16777216

/-- Two ends, each off by its rounding, differ by less than the table's 1e-4 of the box and 1e-6 mm. -/
theorem box_held {size farthest : Rat} (hs : 0 ≤ size) (guard : 0 < box size farthest) :
    2 * rounding farthest < size / 10000 + 1/1000000 := by
  unfold box larger rounding at *
  split at guard <;> grind

/-- A face 0.1 mm wide at 466 mm: half a step at each end is over 1e-4 of it. -/
theorem fault_four : box (1/10) 466 < 0 ∧ 1/10 / 10000 < 2 * rounding 466 := by decide +kernel

/-! ## What a shell says of its walls (faults 1 and 8) -/

/-- A face that is there: whether it says who made it, and the shell and the wall of each side it may be. -/
structure Side where
  shell : Nat
  wall : Nat
  deriving DecidableEq
structure Face where
  says : Bool
  sides : List Side

/-- The walls a shell has a side of. -/
def credit (shell : Nat) (faces : List Face) : List Nat :=
  faces.flatMap fun f => if f.says then (f.sides.filter (·.shell = shell)).map (·.wall) else []

/-- The faces with every side of the other shells left out. -/
def alone (shell : Nat) (faces : List Face) : List Face :=
  faces.map fun f => { f with sides := f.sides.filter (·.shell = shell) }

theorem credit_own (shell : Nat) (faces : List Face) : credit shell faces = credit shell (alone shell faces) := by
  induction faces with
  | nil => rfl
  | cons f l ih =>
    simp only [credit, alone, List.map_cons, List.flatMap_cons] at *
    rw [ih]
    simp [List.filter_filter]

/-- A wall with a credit has a face of that very shell. -/
theorem credit_true {shell wall : Nat} {faces : List Face} (h : wall ∈ credit shell faces) :
    ∃ f ∈ faces, f.says = true ∧ (⟨shell, wall⟩ : Side) ∈ f.sides := by
  obtain ⟨f, mf, h⟩ := List.mem_flatMap.mp h
  split at h
  · rename_i says
    obtain ⟨side, ms, rfl⟩ := List.mem_map.mp h
    obtain ⟨m, own⟩ := List.mem_filter.mp ms
    refine ⟨f, mf, says, ?_⟩
    have : side.shell = shell := by simpa using own
    rw [← this]; exact m
  · simp at h

/-- One set for all shells: the first shell's side of wall 7 hid that the second made none. -/
theorem fault_one :
    let faces := [⟨true, [⟨1, 7⟩]⟩, ⟨true, [⟨2, 8⟩]⟩]
    7 ∈ credit 1 faces ++ credit 2 faces ∧ 7 ∉ credit 2 faces := by decide +kernel

/-! ## Whose face it is (fault 9)

The surfaces by rule of a solid, and those that a face lies on, are lists of numbers. A piece is the faces that hang
together through edges of two trims each: they are of one solid. -/

/-- The solids with a surface on every face of a piece. -/
def owners (piece : List (List Nat)) (solids : List (List Nat)) : List (List Nat) :=
  solids.filter fun solid => piece.all fun face => face.any fun surface => solid.contains surface

/-- The surfaces on a face that each of its possible solids has, or has the same one of. -/
def said (same : Nat → Nat → Bool) (face : List Nat) (solids : List (List Nat)) : List Nat :=
  face.filter fun surface =>
    !solids.isEmpty && solids.all fun solid => face.any fun other => solid.contains other && same other surface

/-- The solid that a piece is of is always among them: its own surfaces are on its faces. -/
theorem owner_among {solid : List Nat} {piece solids : List (List Nat)} (known : solid ∈ solids)
    (own : ∀ face ∈ piece, ∃ surface ∈ face, surface ∈ solid) : solid ∈ owners piece solids := by
  simp only [owners, List.mem_filter, List.all_eq_true, List.any_eq_true, List.contains_iff_mem]
  exact ⟨known, own⟩

/-- So what a face says is true of its solid, whichever of them that is: it has that side, or the same one. -/
theorem said_own {same : Nat → Nat → Bool} {face solid : List Nat} {solids : List (List Nat)} {surface : Nat}
    (among : solid ∈ solids) (h : surface ∈ said same face solids) :
    ∃ other ∈ face, other ∈ solid ∧ same other surface = true := by
  simp only [said, List.mem_filter, Bool.and_eq_true, List.all_eq_true, List.any_eq_true, List.contains_iff_mem] at h
  exact h.2.2 solid among

/-- A box whose shell has no room, with the side 7 its hollow would have, and a tray with its own side 17 there. As one
solid the group says that the side 7 is there; the tray alone does not. -/
theorem fault_nine :
    let box := [1, 7]; let tray := [17, 8]; let piece := [[7, 17], [8]]
    let same := fun a b : Nat => a == b
    7 ∈ said same [7, 17] (owners piece [box ++ tray]) ∧ said same [7, 17] (owners piece [box, tray]) = [17] := by
  decide +kernel

/-! ## A hollow with no room (fault 9) -/

/-- How far a side of a hollow goes the way of the side it is moved from, times the length of that one. -/
def ahead (side hollow : Rat × Rat) : Rat := side.1 * hollow.1 + side.2 * hollow.2

/-- Between two walls of `t` on a side of `w` there is room just where the side of the hollow goes ahead. -/
theorem hollow_room {w t : Rat} (width : 0 < w) :
    0 < ahead (w, 0) (w - t - t, 0) ↔ ∃ x, t < x ∧ x < w - t := by
  have product : ahead (w, 0) (w - t - t, 0) = w * (w - t - t) := by unfold ahead; grind
  rw [product, Rat.mul_pos_iff_of_pos_left width]
  constructor
  · intro room
    exact ⟨w / 2, by grind, by grind⟩
  · rintro ⟨x, low, high⟩
    grind

/-- Walls of 12 mm on 20 mm: the side of the hollow is 4 mm long, and runs backwards. -/
theorem fault_nine_side : ahead (20, 0) (20 - 12 - 12, 0) < 0 ∧ (20 - 12 - 12 : Rat) * (20 - 12 - 12) = 4 * 4 := by
  decide +kernel

/-! ## An arc that touches an opened face (fault of the sealed run, 2027-01-01) -/

def smaller (a b : Rat) : Rat := if a ≤ b then a else b
/-- Angles go on from the end of the arc where it touched the face: `past` is that of the crossing that is no corner. -/
def once (past rest : Rat) : Rat := smaller (past - rest / 10) (rest * (9/10) - past)

theorem smaller_pos {a b : Rat} (h : 0 < smaller a b) : 0 < a ∧ 0 < b := by
  unfold smaller at h; split at h <;> constructor <;> grind

/-- The moved arc meets the face as far to either side of the old edge `q`: the nearer one is a tie. -/
theorem crossings_tie (q s : Rat) : (q + s - q) * (q + s - q) = (q - s - q) * (q - s - q) := by grind

/-- The arc runs back over `sweep` from its end, and the kernel lengthens it by a tenth of `rest` at both ends. While the
guard holds, the other crossing is not on it, however many turns are counted: the kernel meets the corner alone. -/
theorem once_met {past rest sweep : Rat} (hr : 0 ≤ rest) (hs : 0 ≤ sweep) (guard : 0 < once past rest) (k : Int) :
    ¬(-sweep - rest / 10 ≤ past + k * (rest + sweep) ∧ past + k * (rest + sweep) ≤ rest / 10) := by
  obtain ⟨low, high⟩ := smaller_pos guard
  have turn : 0 ≤ rest + sweep := by grind
  rintro ⟨above, below⟩
  rcases Int.lt_or_le k 0 with h | h
  · have whole : (k : Rat) + 1 ≤ 0 := by exact_mod_cast (show k + 1 ≤ 0 by omega)
    have back : 0 ≤ (-((k : Rat) + 1)) * (rest + sweep) := Rat.mul_nonneg (by grind) turn
    grind
  · have whole : (0 : Rat) ≤ k := by exact_mod_cast h
    have on := Rat.mul_nonneg whole turn
    grind

/-- In a hollow under the arc the other crossing is on the arc, and the guard never holds. -/
theorem once_under {past rest : Rat} (hr : 0 ≤ rest) (under : past ≤ 0) : ¬0 < once past rest := by
  intro guard
  have := smaller_pos guard
  grind

/-- A quarter of 5 mm with a wall of 0.265 mm: 0.3183 radians on, of the 0.4712 that the kernel adds. With a wall of
0.7154 mm, which it draws right, 0.5053. -/
theorem fault_tied : once (3183/10000) (47124/10000) < 0 ∧ 0 < once (5053/10000) (47124/10000) := by decide +kernel

/-! ## A torus that is cut is a ring (fault of the sealed run's second kind, 2027-01-01) -/

def widest : List Rat → Rat := List.foldl larger 0
/-- `major` is how far the tube's middle is from the axis, and `minors` are the radii of the tube and of those it is the
offset of. -/
def ring (major : Rat) (minors : List Rat) : Rat := major - widest minors

theorem fold_least (l : List Rat) : ∀ a, a ≤ l.foldl larger a ∧ ∀ m ∈ l, m ≤ l.foldl larger a := by
  induction l with
  | nil => intro a; exact ⟨Rat.le_refl, by simp⟩
  | cons x l ih =>
    intro a
    obtain ⟨first, others⟩ := ih (larger a x)
    have both : a ≤ larger a x ∧ x ≤ larger a x := by unfold larger; split <;> constructor <;> grind
    refine ⟨Rat.le_trans both.1 first, fun m hm => ?_⟩
    rcases List.mem_cons.mp hm with rfl | h
    · exact Rat.le_trans both.2 first
    · exact others m h

/-- While the guard holds each of the tubes is less wide than it is far from the axis: what the kernel asks. -/
theorem ring_held {major : Rat} {minors : List Rat} (guard : 0 < ring major minors) : ∀ m ∈ minors, m < major := by
  intro m hm
  have := (fold_least minors 0).2 m hm
  unfold ring widest at guard
  grind

/-- And no point of any of them is on the axis: `c` is the cosine of where on the tube the point is. -/
theorem ring_clear {major : Rat} {minors : List Rat} (guard : 0 < ring major minors) {m c : Rat} (hm : m ∈ minors)
    (positive : 0 ≤ m) (least : -1 ≤ c) : 0 < major + m * c := by
  have narrow := ring_held guard m hm
  have := Rat.mul_nonneg positive (show 0 ≤ c + 1 by grind)
  grind

/-- A tube as wide as it is far from the axis, or wider, reaches it. -/
theorem ring_met {major m : Rat} (positive : 0 < major) (wide : major ≤ m) :
    ∃ c : Rat, -1 ≤ c ∧ c ≤ 0 ∧ major + m * c = 0 := by
  have hm : 0 < m := by grind
  have back : major / m * m = major := Rat.div_mul_cancel (by grind)
  have low : 0 ≤ major / m := by
    by_cases h : 0 ≤ major / m
    · exact h
    · have := Rat.mul_nonneg (show 0 ≤ m by grind) (show 0 ≤ -(major / m) by grind)
      grind
  have high : major / m ≤ 1 := by
    by_cases h : major / m ≤ 1
    · exact h
    · have := Rat.mul_pos hm (show 0 < major / m - 1 by grind)
      grind
  exact ⟨-(major / m), by grind, by grind, by grind⟩

/-- A disc of 34.955709 mm with a fillet of 10.78779 mm and a wall of 16.440841 mm: the fillet is a ring, and its offset
is none. -/
theorem fault_cut : 0 < ring (24167919/1000000) [10787790/1000000]
    ∧ ring (24167919/1000000) [27228631/1000000, 10787790/1000000] < 0 := by decide +kernel

/-! ## A cut beside the seam of a hollow (review of 2027-01-01) -/

/-- `past` is how far an end is past a quarter point, of `quarter` to the next: angles on a circle of `radius`. -/
def quarterRoom (past quarter radius : Rat) : Rat := smaller past (quarter - past) - 1/1000 / radius

/-- The end is over 0.001 mm of the circle from both. -/
theorem quarter_kept {past quarter radius : Rat} (positive : 0 < radius) (guard : 0 < quarterRoom past quarter radius) :
    1/1000 < radius * past ∧ 1/1000 < radius * (quarter - past) := by
  have both : 0 < smaller (past - 1/1000 / radius) (quarter - past - 1/1000 / radius) := by
    unfold quarterRoom at guard; unfold smaller at *; split at guard <;> split <;> grind
  obtain ⟨low, high⟩ := smaller_pos both
  have back : 1/1000 / radius * radius = 1/1000 := Rat.div_mul_cancel (by grind)
  have := Rat.mul_pos positive low
  have := Rat.mul_pos positive high
  constructor <;> grind

/-- Half a thousandth past the seam of a circle of 0.4 mm: 0.00125 radians, which the table could hold. -/
theorem fault_seam : quarterRoom (125/100000) (15707/10000) (4/10) < 0 ∧ (1/10000 : Rat) < 125/100000 := by
  decide +kernel

/-! ## A cone that is as good as flat (review of 2027-01-01) -/

def riseRoom (rise length : Rat) : Rat := rise - length * (2/10000000)

/-- It rises by more than the 1e-7 of its length that the kernel asks. -/
theorem rise_kept {rise length : Rat} (positive : 0 ≤ length) (guard : 0 < riseRoom rise length) :
    length * (1/10000000) < rise := by
  unfold riseRoom at guard
  grind

/-- 0.0001 mm on 1,460 mm. -/
theorem fault_flat : riseRoom (1/10000) 1460 < 0 := by decide +kernel

/-! ## An offset outline

Each side of an outline is moved to its left by `t`, or to its right where that is under zero. One side comes along
`(1, 0)` to the corner at the origin and the next leaves along `(c, s)`; the first then ends at `(0, t)` and the next
starts at `(-s t, c t)`. Where the two lines cross after a corner that closes is the centre of a blend of that radius,
`blend_touches`. -/

/-- The next side starts ahead of the end of the first where the turn and the move are to different hands, and an arc
about the corner joins them; where they are to the same, the sides have passed each other, and end at their crossing. -/
theorem joint_gap (s t : Rat) : (0 < (-s * t) - 0 ↔ s * t < 0) ∧ ((-s * t) - 0 < 0 ↔ 0 < s * t) := by
  constructor <;> constructor <;> intro h <;> grind

/-- A moved side is as long as the side, and by the same again for each step longer or shorter. While it keeps 0.01 mm
at the end, it has a length on all the way there; so has the radius of an arc. -/
theorem side_between {first last t : Rat} (drawn : 0 < first) (guard : 0 < last - 1/100) (low : 0 ≤ t) (high : t ≤ 1) :
    0 < last + t * (first - last) := cap_open (by unfold cap; exact guard) drawn low high

/-- A side as it is `drawn` and as it is `moved`, by its length, or by its radius where it is a whole circle. -/
def sideRoom (drawn moved distance : Rat) : Rat := smaller (moved - 1/100) (drawn - distance / 1000)

/-- The ends of two sides come apart by 2.5 steps of a double, 2.5 / 2^52 of the coordinate, for each time that the
distance goes into how far the two ends of the side are apart, `drawn`. Up to 100 m from the origin that is less than the gap of 1e-7 mm that opens an outline. -/
theorem side_kept {drawn moved distance size : Rat} (near : size ≤ 100000)
    (away : 0 ≤ distance) (guard : 0 < sideRoom drawn moved distance) :
    1/100 < moved ∧ 5/2 / 4503599627370496 * (size * distance) < 1/10000000 * drawn := by
  obtain ⟨low, long⟩ := smaller_pos guard
  have := Rat.mul_le_mul_of_nonneg_right near away
  constructor <;> grind

/-- An arc of 0.0001 mm that is offset by 90 mm: the radius of the offset is fine. -/
theorem fault_side : sideRoom (1/10000) (90 + 1/10000) 90 < 0 := by decide +kernel

/-- An arc that is no whole circle: its ends are its chord apart, and its radius may be far longer. -/
def arcRoom (chord radius moved distance : Rat) : Rat := sideRoom (smaller chord radius) moved distance

/-- What `side_kept` says of a length holds for the chord of an arc, and for its radius. -/
theorem arc_kept {chord radius moved distance size : Rat} (near : size ≤ 100000)
    (away : 0 ≤ distance) (guard : 0 < arcRoom chord radius moved distance) :
    1/100 < moved ∧ 5/2 / 4503599627370496 * (size * distance) < 1/10000000 * chord ∧
      5/2 / 4503599627370496 * (size * distance) < 1/10000000 * radius := by
  obtain ⟨long, held⟩ := side_kept near away guard
  have shorter : smaller chord radius ≤ chord ∧ smaller chord radius ≤ radius := by
    unfold smaller; split <;> constructor <;> grind
  refine ⟨long, ?_, ?_⟩ <;> grind

/-- An arc of a radius of 0.51 mm with a chord of 0.0013 mm, offset by 500 mm: by its radius alone it has room, and the
library parts its ends, 7 m from the origin, by more than the gap that opens the outline. -/
theorem fault_arc : 0 < sideRoom (51/100) (50051/100) 500 ∧ arcRoom (13/10000) (51/100) (50051/100) 500 < 0 ∧
    1/10000000 * (13/10000) < 5/2 / 4503599627370496 * ((7000 : Rat) * 500) := by decide +kernel

/-- A corner that turns by `sine`, offset by `distance`. -/
def turnRoom (sine distance : Rat) : Rat := smaller (sine - 2/1000) (sine * distance - 1/10000)

/-- It turns by more than five times what the library loses, 1.3e-5 mm by the distance. -/
theorem turn_kept {sine distance : Rat} (guard : 0 < turnRoom sine distance) :
    2/1000 < sine ∧ 13/1000000 * 5 < sine * distance := by
  obtain ⟨low, high⟩ := smaller_pos guard
  constructor <;> grind

/-- A corner of 1.7 degrees, offset by 0.003 mm: 0.00009 mm. -/
theorem fault_turn : turnRoom (3/100) (3/1000) < 0 ∧ 0 < (3/100 : Rat) - 2/1000 := by decide +kernel

/-- Twice the area of the corners of an outline, and the chord and the radius of each of its arcs. -/
def wayRoom (area : Rat) : List (Rat × Rat) → Rat
  | [] => area
  | (chord, radius) :: arcs => wayRoom (area - chord * radius * 2) arcs

/-- A point `(p, q)` from the start of a chord `(u, v)` adds no more to twice the area than the product of the lengths
of both; on the circle of the arc the second is a diameter at most. -/
theorem point_adds (u v p q : Rat) :
    (u * q - v * p) * (u * q - v * p) ≤ (u * u + v * v) * (p * p + q * q) := by
  have : 0 ≤ (u * p + v * q) * (u * p + v * q) := by
    rcases Classical.em (0 ≤ u * p + v * q) with h | h
    · exact Rat.mul_nonneg h h
    · have := Rat.mul_nonneg (show 0 ≤ -(u * p + v * q) by grind) (show 0 ≤ -(u * p + v * q) by grind)
      grind
  grind

/-- Whatever point of its circle the library takes for each arc, the sum has the sign of the area. -/
theorem way_kept {area : Rat} {arcs : List (Rat × Rat)} (adds : Rat × Rat → Rat)
    (bound : ∀ a ∈ arcs, -(a.1 * a.2 * 2) ≤ adds a) (guard : 0 < wayRoom area arcs) :
    0 < area + (arcs.map adds).sum := by
  induction arcs generalizing area with
  | nil => simp only [wayRoom, List.map_nil, List.sum_nil] at *; grind
  | cons a l ih =>
    have rest := ih (area := area - a.1 * a.2 * 2) (fun b m => bound b (List.mem_cons_of_mem a m)) guard
    have := bound a (List.mem_cons_self)
    simp only [List.map_cons, List.sum_cons]
    grind

/-- A box of 30 by 50 with a flat arc of radius 100 for one end: its corners alone do not tell which way it runs. -/
theorem fault_way : wayRoom 3000 [(30, 100)] < 0 ∧ 0 < wayRoom 3000 [(30, 40)] := by decide +kernel

end VertexOwner

#print axioms VertexOwner.blend_touches
#print axioms VertexOwner.trim_nonneg
#print axioms VertexOwner.wall_room
#print axioms VertexOwner.wall_room_one
#print axioms VertexOwner.fault_six
#print axioms VertexOwner.bevel_even
#print axioms VertexOwner.edges_cross
#print axioms VertexOwner.past_square
#print axioms VertexOwner.edge_runs_out
#print axioms VertexOwner.tip_holds
#print axioms VertexOwner.corner_fault
#print axioms VertexOwner.cap_open
#print axioms VertexOwner.cap_fault
#print axioms VertexOwner.least_le
#print axioms VertexOwner.le_most
#print axioms VertexOwner.hollows_apart
#print axioms VertexOwner.blend_apart
#print axioms VertexOwner.chamfer_clear
#print axioms VertexOwner.fault_five
#print axioms VertexOwner.larger_pos
#print axioms VertexOwner.rim_sure
#print axioms VertexOwner.rims_sure
#print axioms VertexOwner.fault_eight
#print axioms VertexOwner.between_kept
#print axioms VertexOwner.fault_seven
#print axioms VertexOwner.box_held
#print axioms VertexOwner.fault_four
#print axioms VertexOwner.credit_own
#print axioms VertexOwner.credit_true
#print axioms VertexOwner.fault_one
#print axioms VertexOwner.owner_among
#print axioms VertexOwner.said_own
#print axioms VertexOwner.fault_nine
#print axioms VertexOwner.hollow_room
#print axioms VertexOwner.fault_nine_side
#print axioms VertexOwner.smaller_pos
#print axioms VertexOwner.crossings_tie
#print axioms VertexOwner.once_met
#print axioms VertexOwner.once_under
#print axioms VertexOwner.fault_tied
#print axioms VertexOwner.fold_least
#print axioms VertexOwner.ring_held
#print axioms VertexOwner.ring_clear
#print axioms VertexOwner.ring_met
#print axioms VertexOwner.fault_cut
#print axioms VertexOwner.quarter_kept
#print axioms VertexOwner.fault_seam
#print axioms VertexOwner.rise_kept
#print axioms VertexOwner.fault_flat
#print axioms VertexOwner.joint_gap
#print axioms VertexOwner.side_between
#print axioms VertexOwner.side_kept
#print axioms VertexOwner.fault_side
#print axioms VertexOwner.arc_kept
#print axioms VertexOwner.fault_arc
#print axioms VertexOwner.turn_kept
#print axioms VertexOwner.fault_turn
#print axioms VertexOwner.point_adds
#print axioms VertexOwner.way_kept
#print axioms VertexOwner.fault_way
