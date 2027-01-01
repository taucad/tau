/-!
VertexOwner — what may place a vertex that its faces leave free along a line (`packages/core/brep-lift/src/owner.ts`).

`placeVertex` mirrors the function of that name. A wall is `replaced` where a fillet or a chamfer at the vertex was made
from it: the vertex is an end of the edge that the blend took away, and the wall is no face there any more. A place is a number along the free line, as a function of the
parameters (`Slots`). Proved: a parameter that moves none of a vertex's own shapes does not move the vertex, or is
marked (`owner`); while no marked parameter moves, the points of its outlines that met at the base stay one
(`points_stay_one`) a plane that places it without being its own stays where it was (`planes_stay`); and the walls of its own that place it
stay one where a blend replaced more than one of them (`walls_stay_one`). The rule before
this one took the first plane that went through the vertex, and breaks the first of these (`fault_three`, a border that
followed the construction line of a hole).

Assumptions. That the kernel puts the vertex where its own shape says is measured, not proved: OpenCascade is not
modelled. Numbers here are exact, those of the code are doubles; the code takes a value for zero for every parameter
value when it is under 1e-9 of its scale at two generic points, and a shape for one that goes through the vertex within
1e-7 mm. Which solid made a face is read from the match of surfaces and is not modelled. The TypeScript is checked
against `placeVertex` through the goldens `LiftOracle.lean` writes (`src/owner.differential.test.ts`).
-/
namespace VertexOwner

/-- The values of the parameters. -/
abbrev Slots := Nat → Rat
/-- Where something meets the free line of a vertex. -/
abbrev Place := Slots → Rat

def set (v : Slots) (s : Nat) (x : Rat) : Slots := fun t => if t = s then x else v t
/-- Some change of the parameter alone changes the place. -/
def Moves (s : Nat) (f : Place) : Prop := ∃ v x, f (set v s x) ≠ f v

inductive Faces where
  | one
  | several
  | line
  deriving DecidableEq

structure Point where
  own : Bool
  holds : Bool

structure Plane where
  own : Bool
  diameter : Bool
  replaced : Bool

inductive Placement where
  | faces
  | nothing
  | point (at_ : Nat) (marks : List Nat)
  | diameter (planes : List Nat)
  | wall (planes : List Nat)
  | marked (planes marks : List Nat)
  deriving DecidableEq

def indicesFrom {α : Type} (p : α → Bool) : Nat → List α → List Nat
  | _, [] => []
  | n, a :: l => if p a then n :: indicesFrom p (n + 1) l else indicesFrom p (n + 1) l

def indicesOf {α : Type} (p : α → Bool) (l : List α) : List Nat := indicesFrom p 0 l

def placeVertex (faces : Faces) (points : List Point) (planes : List Plane) : Placement :=
  if faces = .one then .faces
  else match indicesOf (fun p => p.own && p.holds) points with
    | i :: marks => .point i marks
    | [] =>
      if faces = .several then .faces
      else match indicesOf (fun p => p.own && p.diameter) planes with
        | i :: more => .diameter (i :: more)
        | [] => match indicesOf (fun p => p.own && p.replaced) planes with
          | i :: more => .wall (i :: more)
          | [] => match indicesOf (fun _ => true) planes with
            | [] => .nothing
            | all => .marked all all

/-- Where the faces, each point and each plane meet the free line. -/
structure Geometry where
  faces : Place
  point : Nat → Place
  plane : Nat → Place

/-- A place that a placement may give: of several planes the code takes those that solve best. -/
def Gives (g : Geometry) : Placement → Place → Prop
  | .faces, x => x = g.faces
  | .nothing, _ => False
  | .point i _, x => x = g.point i
  | .diameter planes, x => ∃ i ∈ planes, x = g.plane i
  | .wall planes, x => ∃ i ∈ planes, x = g.plane i
  | .marked planes _, x => ∃ i ∈ planes, x = g.plane i

/-- The parameters a placement takes from every drag: those that part two points or two walls, or move a plane. -/
def Marked (g : Geometry) (s : Nat) : Placement → Prop
  | .point i marks => ∃ j ∈ marks, Moves s fun v => g.point j v - g.point i v
  | .wall planes => ∃ i ∈ planes, ∃ j ∈ planes, Moves s fun v => g.plane j v - g.plane i v
  | .marked _ marks => ∃ j ∈ marks, Moves s (g.plane j)
  | _ => False

/-- A parameter moves no shape of the vertex's own. -/
def Still (g : Geometry) (points : List Point) (planes : List Plane) (s : Nat) : Prop :=
  ¬ Moves s g.faces ∧ (∀ i p, points[i]? = some p → p.own = true → ¬ Moves s (g.point i)) ∧
    ∀ i p, planes[i]? = some p → p.own = true → ¬ Moves s (g.plane i)

theorem mem_indicesFrom {α : Type} {p : α → Bool} {l : List α} {n i : Nat} (h : i ∈ indicesFrom p n l) :
    ∃ a, n ≤ i ∧ l[i - n]? = some a ∧ p a = true := by
  induction l generalizing n with
  | nil => simp [indicesFrom] at h
  | cons a l ih =>
    have tail : i ∈ indicesFrom p (n + 1) l → ∃ b, n ≤ i ∧ (a :: l)[i - n]? = some b ∧ p b = true := by
      intro h
      obtain ⟨b, le, at_, pb⟩ := ih h
      refine ⟨b, by omega, ?_, pb⟩
      have : i - n = (i - (n + 1)) + 1 := by omega
      rw [this]; simpa using at_
    unfold indicesFrom at h
    split at h
    · rename_i pa
      rcases List.mem_cons.mp h with rfl | h
      · exact ⟨a, Nat.le_refl _, by simp, pa⟩
      · exact tail h
    · exact tail h

theorem mem_indicesOf {α : Type} {p : α → Bool} {l : List α} {i : Nat} (h : i ∈ indicesOf p l) :
    ∃ a, l[i]? = some a ∧ p a = true := by
  obtain ⟨a, _, at_, pa⟩ := mem_indicesFrom h
  exact ⟨a, by simpa using at_, pa⟩

/-- A parameter that moves none of a vertex's own shapes does not move the vertex, or is marked. -/
theorem owner (g : Geometry) (faces : Faces) (points : List Point) (planes : List Plane) (s : Nat) (x : Place)
    (still : Still g points planes s) (gives : Gives g (placeVertex faces points planes) x) :
    ¬ Moves s x ∨ Marked g s (placeVertex faces points planes) := by
  obtain ⟨sf, sp, sq⟩ := still
  unfold placeVertex at *
  split at gives
  · rename_i h; simp only [h, ite_true] at *; left; rw [gives]; exact sf
  · rename_i h; simp only [h, ite_false] at *
    split at gives
    · rename_i i marks e
      left
      have m : i ∈ indicesOf (fun p => p.own && p.holds) points := by rw [e]; simp
      obtain ⟨p, at_, own⟩ := mem_indicesOf m
      simp only [Bool.and_eq_true] at own
      rw [gives]; exact sp i p at_ own.1
    · split at gives
      · left; rw [gives]; exact sf
      · split at gives
        · rename_i i more e
          left
          obtain ⟨j, mem, rfl⟩ := gives
          rw [← e] at mem
          obtain ⟨p, at_, own⟩ := mem_indicesOf mem
          simp only [Bool.and_eq_true] at own
          exact sq j p at_ own.1
        · split at gives
          · rename_i i more e
            left
            obtain ⟨j, mem, rfl⟩ := gives
            rw [← e] at mem
            obtain ⟨p, at_, own⟩ := mem_indicesOf mem
            simp only [Bool.and_eq_true] at own
            exact sq j p at_ own.1
          · split at gives
            · exact gives.elim
            · obtain ⟨j, mem, rfl⟩ := gives
              by_cases m : Moves s (g.plane j)
              · right; simp only [*, ite_false]; exact ⟨j, mem, m⟩
              · exact Or.inl m

/-- Values that a drag comes to from others by parameters that a placement has not marked. -/
inductive Drag (g : Geometry) (p : Placement) (base : Slots) : Slots → Prop where
  | start : Drag g p base base
  | step {v : Slots} (s : Nat) (x : Rat) : Drag g p base v → ¬ Marked g s p → Drag g p base (set v s x)

/-- Two points of a vertex's outlines that are one at the base stay one. -/
theorem points_stay_one {g : Geometry} {i : Nat} {marks : List Nat} {base v : Slots}
    (drag : Drag g (.point i marks) base v) {j : Nat} (mem : j ∈ marks) (met : g.point j base = g.point i base) :
    g.point j v = g.point i v := by
  induction drag with
  | start => exact met
  | step s x _ free ih =>
    rename_i v _
    have : ¬ Moves s fun v => g.point j v - g.point i v := fun m => free ⟨j, mem, m⟩
    have same : g.point j (set v s x) - g.point i (set v s x) = g.point j v - g.point i v :=
      Classical.byContradiction fun ne => this ⟨v, x, ne⟩
    grind

/-- A plane that is not the vertex's own stays where it was: the vertex does not move. -/
theorem planes_stay {g : Geometry} {planes marks : List Nat} {base v : Slots}
    (drag : Drag g (.marked planes marks) base v) {j : Nat} (mem : j ∈ marks) : g.plane j v = g.plane j base := by
  induction drag with
  | start => rfl
  | step s x _ free ih =>
    rename_i v _
    have : ¬ Moves s (g.plane j) := fun m => free ⟨j, mem, m⟩
    rw [← ih]
    exact Classical.byContradiction fun ne => this ⟨v, x, ne⟩

/-- Two walls of a vertex's own that are one at the base stay one. -/
theorem walls_stay_one {g : Geometry} {planes : List Nat} {base v : Slots} (drag : Drag g (.wall planes) base v)
    {i j : Nat} (mi : i ∈ planes) (mj : j ∈ planes) (met : g.plane j base = g.plane i base) :
    g.plane j v = g.plane i v := by
  induction drag with
  | start => exact met
  | step s x _ free ih =>
    rename_i v _
    have : ¬ Moves s fun v => g.plane j v - g.plane i v := fun m => free ⟨i, mi, j, mj, m⟩
    have same : g.plane j (set v s x) - g.plane i (set v s x) = g.plane j v - g.plane i v :=
      Classical.byContradiction fun ne => this ⟨v, x, ne⟩
    grind

/-- Every wall that places a vertex is of its own solid and was replaced by a blend there. -/
theorem wall_own {faces : Faces} {points : List Point} {planes : List Plane} {walls : List Nat}
    (h : placeVertex faces points planes = .wall walls) :
    ∀ i ∈ walls, ∃ p, planes[i]? = some p ∧ p.own = true ∧ p.replaced = true := by
  unfold placeVertex at h
  repeat' split at h
  all_goals try (cases h; done)
  rename_i e
  injection h with h
  intro i mem
  rw [← h, ← e] at mem
  obtain ⟨p, at_, both⟩ := mem_indicesOf mem
  simp only [Bool.and_eq_true] at both
  exact ⟨p, at_, both.1, both.2⟩

/-- Every plane that places a vertex by a mark has one. -/
theorem marks_all {faces : Faces} {points : List Point} {planes : List Plane} {used marks : List Nat}
    (h : placeVertex faces points planes = .marked used marks) : used = marks := by
  unfold placeVertex at h
  repeat' split at h
  all_goals first | (cases h; done) | (injection h with a b; rw [← a, ← b])

/-! The border of two walls in one plane at 10, where the outline has a point, and the construction line of a hole of
the same drawing at the height of parameter 0, which is 10 at the base. -/

def holeAt : Geometry := { faces := fun _ => 0, point := fun _ _ => 10, plane := fun _ v => v 0 }
/-- The rule before: the first plane, with no mark. -/
def before (planes : List Plane) : Placement := if planes.isEmpty then .nothing else .diameter [0]

def placeAt (g : Geometry) (v : Slots) : Placement → Option Rat
  | .faces => some (g.faces v)
  | .nothing => none
  | .point i _ => some (g.point i v)
  | .diameter planes => planes.head?.map (g.plane · v)
  | .wall planes => planes.head?.map (g.plane · v)
  | .marked planes _ => planes.head?.map (g.plane · v)

/-- At 13 the kernel keeps the border at 10. The rule before drew it at 13; this one draws it at 10. -/
theorem fault_three :
    placeAt holeAt (fun _ => 13) (before [⟨true, false, false⟩]) = some 13 ∧
      placeAt holeAt (fun _ => 13) (placeVertex .line [⟨true, true⟩] [⟨true, false, false⟩]) = some 10 := by
  decide

/-- The line of another part with no point to hold the vertex: the parameter is marked. -/
theorem fault_three_marked : placeVertex .line [⟨false, true⟩] [⟨false, true, false⟩] = .marked [0] [0] := by decide

/-- A wall of its own that goes through the vertex by chance, as that of a step elsewhere, is marked; the one that a
blend there replaced places it. -/
theorem wall_by_chance :
    placeVertex .line [] [⟨true, false, false⟩] = .marked [0] [0] ∧
      placeVertex .line [] [⟨true, false, false⟩, ⟨true, false, true⟩] = .wall [1] := by decide

theorem before_breaks_owner :
    ¬ ∀ (g : Geometry) (points : List Point) (planes : List Plane) (s : Nat) (x : Place),
      Still g points planes s → Gives g (before planes) x → ¬ Moves s x ∨ Marked g s (before planes) := by
  intro h
  have still : Still holeAt [⟨true, true⟩] [⟨false, false, false⟩] 0 := by
    refine ⟨?_, ?_, ?_⟩
    · rintro ⟨v, x, ne⟩; exact ne rfl
    · rintro i p _ _ ⟨v, x, ne⟩; exact ne rfl
    · intro i p at_ own
      match i with
      | 0 => simp at at_; subst at_; simp at own
      | i + 1 => simp at at_
  rcases h holeAt _ _ 0 (fun v => v 0) still ⟨0, by simp, rfl⟩ with a | a
  · exact a ⟨fun _ => 10, 13, by simp [set]⟩
  · exact a

end VertexOwner

#print axioms VertexOwner.mem_indicesFrom
#print axioms VertexOwner.mem_indicesOf
#print axioms VertexOwner.owner
#print axioms VertexOwner.points_stay_one
#print axioms VertexOwner.planes_stay
#print axioms VertexOwner.walls_stay_one
#print axioms VertexOwner.wall_own
#print axioms VertexOwner.marks_all
#print axioms VertexOwner.fault_three
#print axioms VertexOwner.fault_three_marked
#print axioms VertexOwner.wall_by_chance
#print axioms VertexOwner.before_breaks_owner
