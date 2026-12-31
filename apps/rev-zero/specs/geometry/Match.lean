import Cells
/-!
Does the mesh of a model stand for its formula? Space is cut into cells, and round each one looks at a room. Where no triangle
enters the room, the formula has one sign in it and the mesh one side, and they have to be the same. Where both surfaces lie
between two planes that are close together, what is below has to be material in both and what is above air in both: then from any
point between them material and air of both are near. In what is left, four places close by are enough. Which side of the mesh an
open part of a room is on goes from room to room over a point they share, so few rays are needed. Core Lean only.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type}

/-! ## How space is cut -/
/-- A place whose side of the mesh can be told: in an open part of room `i`, or by a ray along `d`. -/
inductive Known
  | inside (i : Nat) (above : Bool) (p : P)
  | seen (p d : P)
deriving Repr, Inhabited
/-- Material and air of the mesh, and material and air of the formula. -/
structure Places where
  full : Known
  air : Known
  filled : P
  empty : P
deriving Repr, Inhabited
/-- `keep`: how much larger the box is whose triangles are kept. `wide`: how much larger a room is than its cell. -/
inductive Cells
  | leaf (keep wide : Int) (near : Option Places)
  | cut (keep : Int) (a : Axis) (k : Int) (l r : Cells)
deriving Repr, Inhabited
/-- `free`: no triangle enters the room, and the formula has one sign in it, if that is certain. `sheet`: between the two planes lie
all triangles and the surface of the formula. -/
inductive State
  | free (side : Option Bool)
  | sheet (n : P) (low high : Int)
  | crossed
deriving Repr, Inhabited
structure Leaf where
  cell : Cell
  wide : Int
  state : State
  near : Option Places
deriving Repr, Inhabited
def Leaf.room (l : Leaf) : Cell := l.cell.wider l.wide
/-- What is chosen for a triangle: planes that may part it from a cell, and what is about across it. -/
structure Guide where
  planes : Face → List P
  flat : Face → P
/-- The triangles that no plane is known to part from a cell. -/
def Mesh.left (m : Mesh) (g : Guide) (c : Cell) (l : List Face) : List Face :=
  l.filter fun f => !(g.planes f).any fun n => c.grown.parted n (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2)
def Mesh.across (m : Mesh) (g : Guide) (n : P) (room : Cell) (f : Face) : I :=
  Geo.across n (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (g.flat f) (room.wider 1)
def Mesh.state (mesh : Mesh) (m : Model) (sliders : Box) (g : Guide) (near : List Face) (room : Cell) (wide : Int) : State :=
  let form := m.form (room.box sliders)
  if near.isEmpty then .free form.side else
  match form with
  | .sheet n low high =>
    let l := near.foldl (fun l f => min l ((mesh.across g n room f).lo * 16384)) low
    let h := near.foldl (fun h f => max h ((mesh.across g n room f).hi * 16384)) high
    if everywhere.has room.lo && everywhere.has room.hi && decide (h - l < ((n.dot n).toNat.sqrt : Int) * wide * 16384) then .sheet n l h else .crossed
  | _ => .crossed
def Cells.leaves (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) : Cells → Cell → Cell → List Face → List Leaf
  | .leaf keep wide near, c, kept, l =>
    let most := (c.wider keep).within kept; let l := mesh.left g most l; let room := c.wider wide
    let fits := decide (0 ≤ wide) && decide (wide ≤ e) && most.has room.lo && most.has room.hi
    [⟨c, wide, if fits then mesh.state m sliders g (mesh.left g room l) room wide else .crossed, near⟩]
  | .cut keep a k p q, c, kept, l =>
    let most := (c.wider keep).within kept; let l := mesh.left g most l
    p.leaves mesh m sliders e g (c.below a k) most l ++ q.leaves mesh m sliders e g (c.above a k) most l

/-! ## On which side of the mesh an open part is -/
/-- Whether a place is in the open part of the room below the sheet, or above it. Without a sheet it is all one. -/
def Leaf.has (l : Leaf) (above : Bool) (p : P) : Bool := l.room.grown.holds p && match l.state with
  | .free _ => !above
  | .sheet n low high => if above then decide (high < n.dot p * 16384) else decide (n.dot p * 16384 < low)
  | .crossed => false
def inPart (ls : List Leaf) (i : Nat × Bool) (w : P) : Bool := match ls[i.1]? with | some l => l.has i.2 w | none => false
/-- `look`: from `w` in part `i` a ray along `e` is counted. `over`: part `j` shares `w` with part `i`, which is known. -/
inductive Pass
  | look (i : Nat × Bool) (w e : P)
  | over (i j : Nat × Bool) (w : P)
deriving Repr, Inhabited
abbrev Counted := List ((Nat × Bool) × Int)
def told (m : Mesh) (ls : List Leaf) : List Pass → Counted → Option Counted
  | [], k => some k
  | .look i w e :: r, k => if inPart ls i w && m.fairAt e w then told m ls r ((i, m.windsAt e w) :: k) else none
  | .over i j w :: r, k => match k.lookup i with
    | some n => if inPart ls i w && inPart ls j w then told m ls r ((j, n) :: k) else none
    | none => none

/-! ## The check -/
def isFull (known : Counted) (i : Nat × Bool) : Bool := match known.lookup i with | some n => decide (0 < n) | none => false
def isAir (known : Counted) (i : Nat × Bool) : Bool := match known.lookup i with | some n => decide (n ≤ 0) | none => false
def Known.at' : Known → P | .inside _ _ p => p | .seen p _ => p
def Known.isFull (m : Mesh) (ls : List Leaf) (known : Counted) : Known → Bool
  | .inside i b p => inPart ls (i, b) p && Geo.isFull known (i, b)
  | .seen p d => m.fairAt d p && decide (0 < m.windsAt d p)
def Known.isAir (m : Mesh) (ls : List Leaf) (known : Counted) : Known → Bool
  | .inside i b p => inPart ls (i, b) p && Geo.isAir known (i, b)
  | .seen p d => m.fairAt d p && decide (m.windsAt d p ≤ 0)
def Cell.dot (p : P) : Cell := ⟨p, p⟩
def Leaf.passes (l : Leaf) (i : Nat) (mesh : Mesh) (ls : List Leaf) (known : Counted) (m : Model) (sliders : Box) (e : Int) : Bool :=
  match l.near with
  | none => match l.state with
    | .free (some true) => isFull known (i, false)
    | .free (some false) => isAir known (i, false)
    | .sheet n low high =>
      -- What the cell has none of needs no place either.
      let above := decide (high < (l.cell.ends n).lo * 16384); let below := decide ((l.cell.ends n).hi * 16384 < low)
      (above || isFull known (i, false)) && (below || isAir known (i, true))
    | _ => false
  | some q =>
    q.full.isFull mesh ls known && q.air.isAir mesh ls known && everywhere.has q.filled &&
    (m.form ((Cell.dot q.filled).box sliders)).side == some true && (m.form ((Cell.dot q.empty).box sliders)).side == some false &&
    decide (l.cell.far q.full.at' ≤ e*e) && decide (l.cell.far q.air.at' ≤ e*e) && decide (l.cell.far q.filled ≤ e*e) && decide (l.cell.far q.empty ≤ e*e)
/-- In all of the box `c`. -/
def Mesh.matchesIn (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (c : Cell) (g : Guide) (t : Cells) (walk : List Pass) : Bool :=
  let ls := t.leaves mesh m sliders e g c (c.wider e) mesh.faces
  match told mesh ls walk [] with
  | none => false
  | some known => decide (0 ≤ e) && mesh.closed && everywhere.has c.lo && everywhere.has c.hi &&
    (List.range ls.length).all fun i => match ls[i]? with | some l => l.passes i mesh ls known m sliders e | none => false
def Mesh.matches (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) (t : Cells) (walk : List Pass) : Bool :=
  mesh.withinAt ⟨(false, false, false), everywhere.lo, everywhere.hi, 0⟩ && mesh.matchesIn m sliders e everywhere g t walk

/-! ## Why it is right -/
section
variable [Number K]
/-- Only the listed triangles may enter the cell. -/
def Mesh.only (m : Mesh) (K : Type) [Number K] (c : Cell) (l : List Face) : Prop := ∀ f ∈ m.faces, f ∉ l → ∀ v : V K, c.grown.inside v → ¬ m.on f v
theorem left_only (m : Mesh) (g : Guide) (c : Cell) (l : List Face) (h : m.only K c l) : m.only K c (m.left g c l) := by
  intro f hf n v hv on
  by_cases i : f ∈ l
  · simp only [Mesh.left, List.mem_filter, i, true_and, Bool.not_eq_true', Bool.not_eq_false, List.any_eq_true] at n
    obtain ⟨p, _, k⟩ := n
    exact parted_sound c.grown p _ _ _ k v hv on
  · exact h f hf i v hv on
theorem only_under (m : Mesh) {c d : Cell} {l : List Face} (u : c.under d) (h : m.only K d l) : m.only K c l :=
  fun f hf n v hv => h f hf n v (grown_under u v hv)
/-- What a leaf says of its room, it says of all triangles that may enter it. -/
def Leaf.right (l : Leaf) (K : Type) [Number K] (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) : Prop :=
  l.state = .crossed ∨ (0 ≤ l.wide ∧ l.wide ≤ e ∧ ∃ near, l.state = mesh.state m sliders g near l.room l.wide ∧ mesh.only K l.room near)
theorem leaves_right (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) (t : Cells) : ∀ c kept l, mesh.only K kept l →
    ∀ q ∈ t.leaves mesh m sliders e g c kept l, q.right K mesh m sliders e g := by
  induction t with
  | leaf keep wide near =>
    intro c kept l h q hq
    simp only [Cells.leaves, List.mem_singleton] at hq; subst hq
    have h := left_only mesh g _ _ (only_under mesh (within_right (c.wider keep) kept) h)
    unfold Leaf.right; simp only
    split
    · rename_i f; simp only [Bool.and_eq_true, decide_eq_true_eq] at f
      exact .inr ⟨f.1.1.1, f.1.1.2, _, rfl, left_only mesh g _ _ (only_under mesh (has_under f.1.2 f.2) h)⟩
    · exact .inl rfl
  | cut keep a k p q ihp ihq =>
    intro c kept l h r hr
    simp only [Cells.leaves, List.mem_append] at hr
    have s := left_only mesh g _ _ (only_under mesh (within_right (c.wider keep) kept) h)
    rcases hr with hr | hr
    · exact ihp _ _ _ s r hr
    · exact ihq _ _ _ s r hr
theorem leaves_cover (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) (t : Cells) (v : V K) : ∀ c kept l, c.holds v →
    ∃ q ∈ t.leaves mesh m sliders e g c kept l, q.cell.holds v := by
  induction t with
  | leaf keep wide near => intro c kept l h; exact ⟨_, List.mem_singleton.2 rfl, h⟩
  | cut keep a k p q ihp ihq =>
    intro c kept l h
    simp only [Cells.leaves, List.mem_append]
    by_cases s : v.along a ≤ (k : K)
    · obtain ⟨r, hr, k⟩ := ihp _ ((c.wider keep).within kept) (mesh.left g ((c.wider keep).within kept) l) (below_holds c a k v h s); exact ⟨r, .inl hr, k⟩
    · obtain ⟨r, hr, k⟩ := ihq _ ((c.wider keep).within kept) (mesh.left g ((c.wider keep).within kept) l) (above_holds c a k v h (by grind)); exact ⟨r, .inr hr, k⟩
theorem least_of {A : Type} (l : List A) (f : A → Int) : ∀ s, l.foldl (fun x a => min x (f a)) s ≤ s ∧ ∀ a ∈ l, l.foldl (fun x a => min x (f a)) s ≤ f a := by
  induction l with
  | nil => exact fun s => ⟨Int.le_refl _, fun a h => absurd h List.not_mem_nil⟩
  | cons b l ih =>
    intro s; have h := ih (min s (f b)); simp only [List.foldl_cons]
    refine ⟨by have := h.1; omega, fun a ha => ?_⟩
    rcases List.mem_cons.1 ha with rfl | ha
    · have := h.1; omega
    · exact h.2 a ha
theorem most_of {A : Type} (l : List A) (f : A → Int) : ∀ s, s ≤ l.foldl (fun x a => max x (f a)) s ∧ ∀ a ∈ l, f a ≤ l.foldl (fun x a => max x (f a)) s := by
  induction l with
  | nil => exact fun s => ⟨Int.le_refl _, fun a h => absurd h List.not_mem_nil⟩
  | cons b l ih =>
    intro s; have h := ih (max s (f b)); simp only [List.foldl_cons]
    refine ⟨by have := h.1; omega, fun a ha => ?_⟩
    rcases List.mem_cons.1 ha with rfl | ha
    · have := h.1; omega
    · exact h.2 a ha
/-- When a room has a sheet, this is how it came about. -/
theorem state_sheet {mesh : Mesh} {m : Model} {sliders : Box} {g : Guide} {near : List Face} {room : Cell} {wide : Int} {n : P} {low high : Int}
    (h : mesh.state m sliders g near room wide = .sheet n low high) : ∃ lo hi, m.form (room.box sliders) = .sheet n lo hi ∧
      (low ≤ lo ∧ ∀ f ∈ near, low ≤ (mesh.across g n room f).lo * 16384) ∧ (hi ≤ high ∧ ∀ f ∈ near, (mesh.across g n room f).hi * 16384 ≤ high) ∧
      (everywhere.has room.lo = true ∧ everywhere.has room.hi = true) ∧ high - low < ((n.dot n).toNat.sqrt : Int) * wide * 16384 := by
  unfold Mesh.state at h; simp only at h; split at h
  · cases h
  · split at h
    · rename_i n' lo hi hf
      split at h
      · rename_i c; simp only [Bool.and_eq_true, decide_eq_true_eq] at c
        cases h
        exact ⟨lo, hi, hf, least_of near _ lo, most_of near _ hi, c.1, c.2⟩
      · cases h
    · cases h
theorem state_free {mesh : Mesh} {m : Model} {sliders : Box} {g : Guide} {near : List Face} {room : Cell} {wide : Int} {b : Option Bool}
    (h : mesh.state m sliders g near room wide = .free b) : near = [] ∧ (m.form (room.box sliders)).side = b := by
  unfold Mesh.state at h; simp only at h; split at h
  · rename_i c; simp only [State.free.injEq] at h; exact ⟨List.isEmpty_iff.1 c, h⟩
  · split at h
    · split at h <;> cases h
    · cases h
/-- An open part of a room. -/
def Leaf.part (l : Leaf) (above : Bool) (v : V K) : Prop := l.room.grown.inside v ∧ match l.state with
  | .free _ => above = false
  | .sheet n low high => if above then (high : K) < past n v else past n v < (low : K)
  | .crossed => False
theorem past_at (n p : P) : past n (p.v : V K) = ((n.dot p * 16384 : Int) : K) := by rw [past, dot_v, cast_mul]
theorem has_part (l : Leaf) (b : Bool) (p : P) (h : l.has b p = true) : l.part b (p.v : V K) := by
  simp only [Leaf.has, Bool.and_eq_true] at h
  refine ⟨holds_sound _ _ h.1, ?_⟩
  have h := h.2
  split at h
  · simpa using h
  · simp only [past_at]; split at h <;> rename_i c <;> simp only [c] <;> exact cast_lt (of_decide_eq_true h)
  · cases h
theorem open_past (n : P) (k : K) : Open (fun v => k < past n v) ∧ Open (fun v => past n v < k) := by
  have e : ∀ v : V K, past n v = dotV ⟨(n.x : K) * ((16384 : Int) : K), (n.y : K) * ((16384 : Int) : K), (n.z : K) * ((16384 : Int) : K)⟩ v := fun v => by
    simp only [past, dotV, P.v]; grind
  exact ⟨(open_half _ k).same fun v => by rw [e], (open_half (V.plus ⟨0, 0, 0⟩ (-1) ⟨(n.x : K) * ((16384 : Int) : K), (n.y : K) * ((16384 : Int) : K), (n.z : K) * ((16384 : Int) : K)⟩) (-k)).same fun v => by
    rw [e, neg_dot]; constructor <;> intro h <;> grind⟩
theorem part_open (l : Leaf) (b : Bool) : Open (l.part b : V K → Prop) := by
  unfold Leaf.part
  split
  · cases b
    · exact l.room.grown.open.same fun v => by simp
    · exact ⟨fun _ _ h => absurd h.2 (by simp), fun _ _ h => absurd h.2 (by simp)⟩
  · rename_i n low high _
    cases b
    · exact ((l.room.grown.open).both (open_past n (low : K)).2).same fun v => by simp
    · exact ((l.room.grown.open).both (open_past n (high : K)).1).same fun v => by simp
  · exact ⟨fun _ _ h => h.2.elim, fun _ _ h => h.2.elim⟩
/-- No triangle enters an open part. -/
theorem part_free {l : Leaf} {mesh : Mesh} {m : Model} {sliders : Box} {e : Int} {g : Guide} (r : l.right K mesh m sliders e g) (b : Bool) (v : V K) (h : l.part b v) :
    ¬ mesh.skin v := by
  intro ⟨f, hf, on⟩
  obtain ⟨hv, k⟩ := h
  rcases r with r | ⟨_, _, near, r, only⟩
  · rw [r] at k; exact k
  have hn : f ∈ near := Classical.byContradiction fun n => only f hf n v hv on
  split at k
  · rename_i q; rw [q] at r; rw [(state_free r.symm).1] at hn; cases hn
  · rename_i n low high q; rw [q] at r
    obtain ⟨_, _, _, lo, hi, _, _⟩ := state_sheet r.symm
    have a := across_holds n _ _ _ (g.flat f) (l.room.wider 1) v (grown_wider _ v hv) on
    have t := cast_pos (K := K) (show 0 < (16384 : Int) by decide)
    have a1 := times_le (show 0 ≤ ((16384 : Int) : K) by grind) a.1; have a2 := times_le (show 0 ≤ ((16384 : Int) : K) by grind) a.2
    have lo := cast_le (K := K) (lo.2 f hn); have hi := cast_le (K := K) (hi.2 f hn)
    rw [cast_mul] at lo hi
    simp only [Mesh.across] at lo hi
    unfold past at k
    split at k <;> grind
  · exact k
theorem in_part {ls : List Leaf} {i : Nat × Bool} {w : P} (h : inPart ls i w = true) : ∃ l, ls[i.1]? = some l ∧ l.part i.2 (w.v : V K) := by
  unfold inPart at h; split at h
  · rename_i l e; exact ⟨l, e, has_part l _ _ h⟩
  · cases h
/-- All of part `i` sees `n`. -/
def sideOf (m : Mesh) (K : Type) [Number K] (ls : List Leaf) (i : Nat × Bool) (n : Int) : Prop := ∃ l, ls[i.1]? = some l ∧ ∀ v : V K, l.part i.2 v → m.seen n v
theorem told_sound (m : Mesh) (hm : m.closed = true) (ls : List Leaf) (free : ∀ l ∈ ls, ∀ b, ∀ v : V K, l.part b v → ¬ m.skin v)
    (w : List Pass) : ∀ k k', told m ls w k = some k' → (∀ i n, k.lookup i = some n → sideOf m K ls i n) → ∀ i n, k'.lookup i = some n → sideOf m K ls i n := by
  have more : ∀ (k : Counted) j n, sideOf m K ls j n → (∀ i n, k.lookup i = some n → sideOf m K ls i n) → ∀ i n', ((j, n) :: k).lookup i = some n' → sideOf m K ls i n' := by
    intro k j n s h i n' e
    simp only [List.lookup] at e; split at e
    · rename_i q; have := beq_iff_eq.1 q; subst this; cases e; exact s
    · exact h i n' e
  induction w with
  | nil => intro k k' h g; simp only [told, Option.some.injEq] at h; subst h; exact g
  | cons a w ih =>
    intro k k' h g
    cases a with
    | look i w e =>
      simp only [told] at h; split at h
      · rename_i c; simp only [Bool.and_eq_true] at c
        obtain ⟨l, hl, hw⟩ := in_part (K := K) c.1
        refine ih _ _ h (more k i _ ⟨l, hl, fun v hv => ?_⟩ g)
        rw [← winds_at (K := K)]
        exact seen_all m hm _ (part_open l i.2) (free l (List.mem_of_getElem? hl) _) _ _ hw (fair_at m e w c.2) v hv
      · cases h
    | over i j w =>
      simp only [told] at h; split at h
      · rename_i n hn; split at h
        · rename_i c; simp only [Bool.and_eq_true] at c
          obtain ⟨l, hl, hw⟩ := in_part (K := K) c.1; obtain ⟨l', hl', hw'⟩ := in_part (K := K) c.2
          obtain ⟨l2, h2, s⟩ := g i n hn
          rw [hl] at h2; cases h2
          exact ih _ _ h (more k j n ⟨l', hl', fun v hv => seen_spreads m hm _ (part_open l' j.2) (free l' (List.mem_of_getElem? hl') _)
            hw' hv (s _ hw)⟩ g)
        · cases h
      · cases h
/-- What is seen tells whether a point is material. -/
theorem seen_side (m : Mesh) (hm : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p) {n : Int} {v : V K} (hv : R v)
    (s : m.seen n v) : (0 < n → m.solid v) ∧ (n ≤ 0 → ¬ m.solid v) := by
  obtain ⟨q, e, hq, f, c⟩ := s R o hv
  exact ⟨fun h => full m hm R o free q e hq f (by omega) v hv, fun h => air m hm R o free q e hq f (by omega) v hv⟩
/-- What is known of a part is so for all of it. -/
theorem side_holds (m : Mesh) (hm : m.closed = true) (ls : List Leaf) (free : ∀ l ∈ ls, ∀ b, ∀ v : V K, l.part b v → ¬ m.skin v) {known : Counted}
    (know : ∀ i n, known.lookup i = some n → sideOf m K ls i n) {i : Nat × Bool} {l : Leaf} (hl : ls[i.1]? = some l) {v : V K} (hv : l.part i.2 v) :
    (isFull known i = true → m.solid v) ∧ (isAir known i = true → ¬ m.solid v) := by
  have go : ∀ n, known.lookup i = some n → (0 < n → m.solid v) ∧ (n ≤ 0 → ¬ m.solid v) := by
    intro n h; obtain ⟨l', h', s⟩ := know i n h
    rw [hl] at h'; cases h'
    exact seen_side m hm _ (part_open l i.2) (free l (List.mem_of_getElem? hl) _) hv (s v hv)
  unfold isFull isAir
  cases h : known.lookup i with
  | none => exact ⟨fun h => absurd h (by simp), fun h => absurd h (by simp)⟩
  | some n => exact ⟨fun k => (go n h).1 (of_decide_eq_true k), fun k => (go n h).2 (of_decide_eq_true k)⟩
theorem known_holds (m : Mesh) (hm : m.closed = true) (ls : List Leaf) (free : ∀ l ∈ ls, ∀ b, ∀ v : V K, l.part b v → ¬ m.skin v) {known : Counted}
    (know : ∀ i n, known.lookup i = some n → sideOf m K ls i n) (q : Known) :
    (q.isFull m ls known = true → m.solid (q.at'.v : V K)) ∧ (q.isAir m ls known = true → ¬ m.solid (q.at'.v : V K)) := by
  cases q with
  | inside i b p =>
    simp only [Known.isFull, Known.isAir, Known.at', Bool.and_eq_true]
    constructor <;> intro ⟨h1, h2⟩ <;> obtain ⟨l, hl, hp⟩ := in_part (K := K) h1
    · exact (side_holds m hm ls free know hl hp).1 h2
    · exact (side_holds m hm ls free know hl hp).2 h2
  | seen p d =>
    simp only [Known.isFull, Known.isAir, Known.at', Bool.and_eq_true, decide_eq_true_eq]
    exact ⟨fun h => solid_at m d p h.1 h.2, fun h => fair_air m hm d.v p.v (fair_at m d p h.1) (by rw [winds_at]; exact h.2)⟩
/-- **Close by, across the sheet**: from any point there is a way of at most `w`, straight down or up, that leaves the sheet. -/
theorem leaves_sheet (n : P) (gap w : Int) (hw : 0 ≤ w) (h : gap < ((n.dot n).toNat.sqrt : Int) * w * 16384) (g0 : 0 ≤ gap) :
    ∃ t : K, 0 ≤ t ∧ (gap : K) < t * ((n.dot n : Int) : K) * ((16384 : Int) : K) ∧ t * t * ((n.dot n : Int) : K) ≤ (w : K) * w := by
  have r0 : (0 : Int) ≤ (n.dot n).toNat.sqrt := Int.natCast_nonneg _
  have rr := Nat.sqrt_le (n.dot n).toNat
  have nn : 0 ≤ n.dot n := by
    have sq : ∀ x : Int, 0 ≤ x * x := fun x => by rw [← Int.natAbs_mul_self]; exact Int.natCast_nonneg _
    have a := sq n.x; have b := sq n.y; have c := sq n.z
    unfold P.dot; omega
  have rr : ((n.dot n).toNat.sqrt : Int) * ((n.dot n).toNat.sqrt : Int) ≤ n.dot n := by
    have e : ((n.dot n).toNat : Int) = n.dot n := Int.toNat_of_nonneg nn
    rw [← e]; exact_mod_cast rr
  generalize ((n.dot n).toNat.sqrt : Int) = r at *
  generalize n.dot n = N at *
  have N0 : 0 < N := by
    rcases Int.lt_or_le 0 N with q | q
    · exact q
    · have : r * r ≤ 0 := by omega
      have r1 : r = 0 := by
        rcases Int.lt_or_le 0 r with q | q
        · have := Int.mul_pos q q; omega
        · omega
      subst r1; simp at h; omega
  have cN := cast_pos (K := K) N0
  have hN := Field.mul_inv_cancel (show (N : K) ≠ 0 by grind)
  have iN : (0 : K) < (N : K)⁻¹ := Field.IsOrdered.inv_pos_iff.2 cN
  have cw := cast_le (K := K) hw; rw [cast_zero] at cw
  have cr := cast_le (K := K) r0; rw [cast_zero] at cr
  have crr := cast_le (K := K) rr; rw [cast_mul] at crr
  have ch := cast_lt (K := K) h; rw [cast_mul, cast_mul] at ch
  generalize ((16384 : Int) : K) = parts at *
  generalize (N : K)⁻¹ = i at *
  refine ⟨(r : K) * w * i, times_nonneg (times_nonneg cr cw) (by grind), ?_, ?_⟩
  · have : (r : K) * w * i * N * parts = r * w * parts := by grind
    rw [this]; exact ch
  · have e : (r : K) * w * i * (r * w * i) * N = (r * r) * (w * w * i) := by grind
    have a := times_le (times_nonneg (times_nonneg cw cw) (show 0 ≤ i by grind)) crr
    have q : (N : K) * (w * w * i) = w * w := by grind
    rw [e]; rw [q] at a; exact a
/-- One step across `n`. -/
theorem step_past (n : P) (v : V K) (t : K) : past n (v.plus t n.v) = past n v + t * ((n.dot n : Int) : K) * ((16384 : Int) : K) := by
  simp only [past, dotV, V.plus, P.v, P.dot, cast_add, cast_mul]; grind
theorem step_dist (n : P) (v : V K) (t : K) : dist v (v.plus t n.v) = t * t * ((n.dot n : Int) : K) := by
  simp only [dist, V.plus, P.v, P.dot, cast_add, cast_mul]; grind
theorem step_room (c : Cell) (w : Int) (hw : 0 ≤ w) (v u : V K) (h : c.holds v) (d : dist v u ≤ (w : K) * w) : (c.wider w).holds u := by
  have e0 := cast_le (K := K) hw; rw [cast_zero] at e0
  simp only [dist] at d
  have nx := square_nonneg (v.x - u.x); have ny := square_nonneg (v.y - u.y); have nz := square_nonneg (v.z - u.z)
  have side : ∀ a : K, a * a ≤ (w : K) * w → a ≤ w ∧ -(w : K) ≤ a := fun a k => by
    have h1 := le_of_sq_le (a := a) e0 k; have h2 := le_of_sq_le (a := -a) e0 (by grind); exact ⟨h1, by grind⟩
  have x := side _ (show (v.x - u.x) * (v.x - u.x) ≤ (w : K) * w by grind)
  have y := side _ (show (v.y - u.y) * (v.y - u.y) ≤ (w : K) * w by grind)
  have z := side _ (show (v.z - u.z) * (v.z - u.z) ≤ (w : K) * w by grind)
  exact wider_holds c w v u h fun a => by cases a <;> simp only [V.along] <;> constructor <;> grind
end

/-! ## In a part of space -/
/-- What `Represents` says, for the points of `C` only. -/
structure RepresentsIn [Number K] (C M S : V K → Prop) (e : K) : Prop where
  room : 0 ≤ e
  filled : ∀ v, C v → M v → ∃ w, S w ∧ dist v w ≤ e*e
  kept : ∀ v, C v → S v → ∃ w, M w ∧ dist v w ≤ e*e
  empty : ∀ v, C v → ¬ M v → ∃ w, ¬ S w ∧ dist v w ≤ e*e
  open_ : ∀ v, C v → ¬ S v → ∃ w, ¬ M w ∧ dist v w ≤ e*e
section
variable [Curves K]
theorem self_holds (p : P) : (Cell.dot p).holds (p.v : V K) := fun a => by cases a <;> simp only [Cell.dot, P.along, V.along, P.v] <;> grind
/-- What the sign of the formula says of a box. -/
theorem side_form (m : Model) (c : Cell) (sliders : Box) (v : V K) (s : Nat → K) (hv : c.holds v) (hs : sliders.holds s) {b : Bool}
    (h : (m.form (c.box sliders)).side = some b) : (b = true → m.full (seenAt v s)) ∧ (b = false → ¬ m.full (seenAt v s)) := by
  have f := form_holds m c sliders v s hv hs
  cases k : m.form (c.box sliders) with
  | one q => rw [k] at h f; simp only [Form.side, Option.some.injEq] at h; subst h; cases q <;> simp_all
  | sheet n l h' => rw [k] at h; cases h
  | unknown => rw [k] at h; cases h
/-- Of a point of a cell that passes: it is the same in both, or material and air of both are within `e`. -/
theorem leaf_sound (mesh : Mesh) (hm : mesh.closed = true) (m : Model) (sliders : Box) (e : Int) (g : Guide) (ls : List Leaf)
    (right : ∀ l ∈ ls, l.right K mesh m sliders e g) (known : Counted) (know : ∀ i n, known.lookup i = some n → sideOf mesh K ls i n)
    (s : Nat → K) (hs : sliders.holds s) (i : Nat) (l : Leaf) (hl : ls[i]? = some l) (p : l.passes i mesh ls known m sliders e = true) (v : V K) (hv : l.cell.holds v)
    (ev : everywhere.holds v) : (mesh.solid v ↔ m.shape s v) ∨ ((∃ w, mesh.solid w ∧ dist v w ≤ (e : K) * e) ∧ (∃ w, ¬ mesh.solid w ∧ dist v w ≤ (e : K) * e) ∧
      (∃ w, m.shape s w ∧ dist v w ≤ (e : K) * e) ∧ ∃ w, ¬ m.shape s w ∧ dist v w ≤ (e : K) * e) := by
  have free : ∀ l ∈ ls, ∀ b, ∀ v : V K, l.part b v → ¬ mesh.skin v := fun l h b v => part_free (right l h) b v
  have rt := right l (List.mem_of_getElem? hl)
  unfold Leaf.passes at p; split at p
  · -- The room as a whole
    have below := fun (u : V K) (h : l.part false u) => side_holds mesh hm ls free know (i := (i, false)) hl h
    have above := fun (u : V K) (h : l.part true u) => side_holds mesh hm ls free know (i := (i, true)) hl h
    rcases rt with r | ⟨w0, we, near, r, only⟩
    · rw [r] at p; cases p
    have hr : l.room.holds v := under_holds' (wider_under l.cell w0) hv
    have gr := cell_grown l.room v hr
    have one : ∀ b, l.state = .free (some b) → (m.form (l.room.box sliders)).side = some b := fun b h => (state_free (r.symm.trans h)).2
    split at p
    · rename_i h
      have full := (side_form m _ sliders v s hr hs (one _ h)).1 rfl
      have mat := (below v ⟨gr, by rw [h]⟩).1 p
      exact .inl ⟨fun _ => ⟨ev, full⟩, fun _ => mat⟩
    · rename_i h
      have air := (side_form m _ sliders v s hr hs (one _ h)).2 rfl
      have mat := (below v ⟨gr, by rw [h]⟩).2 p
      exact .inl ⟨fun k => absurd k mat, fun k => absurd k.2 air⟩
    · rename_i n low high h
      -- What the sheet says of the formula, anywhere in the room.
      have facts : everywhere.has l.room.lo = true ∧ everywhere.has l.room.hi = true ∧ high - low < ((n.dot n).toNat.sqrt : Int) * l.wide * 16384 ∧
          ∀ u : V K, l.room.holds u → (past n u < (low : K) → m.full (seenAt u s)) ∧ ((high : K) < past n u → ¬ m.full (seenAt u s)) := by
        obtain ⟨lo, hi, hf, a, b, c, d⟩ := state_sheet (r.symm.trans h)
        refine ⟨c.1, c.2, d, fun u hu => ?_⟩
        have f := form_holds m l.room sliders u s hu hs
        rw [hf] at f; simp only at f
        have a := cast_le (K := K) a.1; have b := cast_le (K := K) b.1
        exact ⟨fun k => f.1 (by grind), fun k => f.2 (by grind)⟩
      obtain ⟨e1, e2, thin, form⟩ := facts
      have inn : ∀ u : V K, l.room.holds u → everywhere.holds u := fun u => under_holds' (has_under e1 e2)
      have low' : ∀ u : V K, l.room.holds u → past n u < (low : K) → l.part false u := fun u hu k => ⟨cell_grown _ u hu, by rw [h]; simpa using k⟩
      have high' : ∀ u : V K, l.room.holds u → (high : K) < past n u → l.part true u := fun u hu k => ⟨cell_grown _ u hu, by rw [h]; simpa using k⟩
      simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at p
      have ends := ends_holds l.cell n v hv
      have t := cast_pos (K := K) (show 0 < (16384 : Int) by decide)
      have ev1 : high < (l.cell.ends n).lo * 16384 → (high : K) < past n v := fun k => by
        have k := cast_lt (K := K) k; rw [cast_mul] at k; have := times_le (show 0 ≤ ((16384 : Int) : K) by grind) ends.1; unfold past; grind
      have ev2 : (l.cell.ends n).hi * 16384 < low → past n v < (low : K) := fun k => by
        have k := cast_lt (K := K) k; rw [cast_mul] at k; have := times_le (show 0 ≤ ((16384 : Int) : K) by grind) ends.2; unfold past; grind
      by_cases c1 : past n v < (low : K)
      · refine .inl ?_
        have full := (form v hr).1 c1
        rcases p.1 with q | q
        · exact absurd full ((form v hr).2 (ev1 q))
        · have mat := (below v (low' v hr c1)).1 q
          exact ⟨fun _ => ⟨ev, full⟩, fun _ => mat⟩
      · by_cases c2 : (high : K) < past n v
        · refine .inl ?_
          have air := (form v hr).2 c2
          rcases p.2 with q | q
          · exact absurd (ev2 q) c1
          · have mat := (above v (high' v hr c2)).2 q
            exact ⟨fun k => absurd k mat, fun k => absurd k.2 air⟩
        · refine .inr ?_
          have q1 := p.1.resolve_left fun q => c2 (ev1 q)
          have q2 := p.2.resolve_left fun q => c1 (ev2 q)
          have g0 : 0 ≤ high - low := by
            rcases Int.lt_or_le high low with q | q
            · have := cast_lt (K := K) q; exfalso; grind
            · omega
          obtain ⟨t, t0, t1, t2⟩ := leaves_sheet (K := K) n (high - low) l.wide w0 thin g0
          rw [cast_sub] at t1
          have w1 := cast_le (K := K) we; have w2 := cast_le (K := K) w0; rw [cast_zero] at w2
          have w3 := sq_le w2 w1
          have dn : dist v (v.plus (-t) n.v) ≤ (l.wide : K) * l.wide := by rw [step_dist]; grind
          have up : dist v (v.plus t n.v) ≤ (l.wide : K) * l.wide := by rw [step_dist]; exact t2
          have rd := step_room l.cell l.wide w0 v _ hv dn; have ru := step_room l.cell l.wide w0 v _ hv up
          have pd : past n (v.plus (-t) n.v) < (low : K) := by rw [step_past]; grind
          have pu : (high : K) < past n (v.plus t n.v) := by rw [step_past]; grind
          exact ⟨⟨_, (below _ (low' _ rd pd)).1 q1, by grind⟩, ⟨_, (above _ (high' _ ru pu)).2 q2, by grind⟩,
            ⟨_, ⟨inn _ rd, (form _ rd).1 pd⟩, by grind⟩, ⟨_, fun k => (form _ ru).2 pu k.2, by grind⟩⟩
    · cases p
  · rename_i q _
    simp only [Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at p
    obtain ⟨⟨⟨⟨⟨⟨⟨⟨a1, a2⟩, a3⟩, a4⟩, a5⟩, d1⟩, d2⟩, d3⟩, d4⟩ := p
    have near : ∀ q : P, l.cell.far q ≤ e*e → dist v q.v ≤ (e : K) * e := fun q d => by
      have := far_holds l.cell q v hv; have := cast_le (K := K) d; rw [cast_mul] at this; grind
    exact .inr ⟨⟨_, (known_holds mesh hm ls free know q.full).1 a1, near _ d1⟩, ⟨_, (known_holds mesh hm ls free know q.air).2 a2, near _ d2⟩,
      ⟨_, ⟨cell_has _ _ a3, (side_form m _ sliders _ s (self_holds q.filled) hs a4).1 rfl⟩, near _ d3⟩,
      ⟨_, fun k => (side_form m _ sliders _ s (self_holds q.empty) hs a5).2 rfl k.2, near _ d4⟩⟩
/-- **What passes for a box stands for the formula in it**: whatever is material there in the one has material of the other within
`e`, and whatever is air in the one has air of the other within `e`. -/
theorem match_in (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (c : Cell) (g : Guide) (t : Cells) (walk : List Pass)
    (h : mesh.matchesIn m sliders e c g t walk = true) (s : Nat → K) (hs : sliders.holds s) :
    RepresentsIn (c.holds : V K → Prop) mesh.solid (m.shape s) (e : K) := by
  unfold Mesh.matchesIn at h; simp only at h; split at h
  · cases h
  rename_i known hk
  simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, List.mem_range] at h
  obtain ⟨⟨⟨⟨he, hm⟩, c1⟩, c2⟩, all⟩ := h
  have right := leaves_right (K := K) mesh m sliders e g t c (c.wider e) mesh.faces fun f hf n => absurd hf n
  have know := told_sound mesh hm _ (fun l h b v => part_free (right l h) b v) walk [] known hk fun i n e => by cases e
  have e0 := cast_le (K := K) he; rw [cast_zero] at e0
  have here : ∀ v : V K, dist v v ≤ (e : K) * e := fun v => by rw [dist_self]; exact times_nonneg e0 e0
  have each : ∀ v : V K, c.holds v → (mesh.solid v ↔ m.shape s v) ∨ ((∃ w, mesh.solid w ∧ dist v w ≤ (e : K) * e) ∧ (∃ w, ¬ mesh.solid w ∧ dist v w ≤ (e : K) * e) ∧
      (∃ w, m.shape s w ∧ dist v w ≤ (e : K) * e) ∧ ∃ w, ¬ m.shape s w ∧ dist v w ≤ (e : K) * e) := by
    intro v cv
    obtain ⟨l, hl, hv⟩ := leaves_cover mesh m sliders e g t v c (c.wider e) mesh.faces cv
    obtain ⟨i, hi, el⟩ := List.getElem_of_mem hl
    have p := all i hi
    have gi := List.getElem?_eq_getElem hi
    rw [el] at gi; rw [gi] at p
    exact leaf_sound mesh hm m sliders e g _ right known know s hs i l gi p v hv (under_holds' (has_under c1 c2) cv)
  refine ⟨e0, fun v cv k => ?_, fun v cv k => ?_, fun v cv k => ?_, fun v cv k => ?_⟩ <;> rcases each v cv with q | ⟨q1, q2, q3, q4⟩
  · exact ⟨v, q.1 k, here v⟩
  · exact q3
  · exact ⟨v, q.2 k, here v⟩
  · exact q1
  · exact ⟨v, fun c => k (q.2 c), here v⟩
  · exact q4
  · exact ⟨v, fun c => k (q.1 c), here v⟩
  · exact q2
/-- **What passes stands for the formula**, everywhere. -/
theorem match_sound (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) (t : Cells) (walk : List Pass)
    (h : mesh.matches m sliders e g t walk = true) (s : Nat → K) (hs : sliders.holds s) : Represents (mesh.solid : V K → Prop) (m.shape s) (e : K) := by
  simp only [Mesh.matches, Bool.and_eq_true] at h
  have r := match_in mesh m sliders e everywhere g t walk h.2 s hs
  have here : ∀ v : V K, dist v v ≤ (e : K) * e := fun v => by rw [dist_self]; exact times_nonneg r.room r.room
  have only : ∀ v : V K, mesh.solid v → everywhere.holds v := fun v k => by
    obtain ⟨x, y, z, _⟩ := within_sound mesh _ h.1 v k
    intro a; cases a
    · exact x rfl
    · exact y rfl
    · exact z rfl
  refine ⟨r.room, fun v k => r.filled v (only v k) k, fun v k => r.kept v k.1 k, fun v k => ?_, fun v k => ?_⟩ <;> by_cases c : everywhere.holds v
  · exact r.empty v c k
  · exact ⟨v, fun k => c k.1, here v⟩
  · exact r.open_ v c k
  · exact ⟨v, fun k => c (only v k), here v⟩
end
/-! ## A mesh that does not stand for the formula -/
/-- `extra`: material of the mesh with no material of the formula near. `lacking`: the other way round. `closed`: air of the formula
with nothing but material of the mesh near, as in a hole that is gone. `hollow`: the other way round. -/
inductive Fault | extra | lacking | closed | hollow
deriving Repr, DecidableEq
/-- As far as `e` each way from a place. -/
def P.round (p : P) (e : Int) : Cell := ⟨⟨p.x - e, p.y - e, p.z - e⟩, ⟨p.x + e, p.y + e, p.z + e⟩⟩
def Fault.at (f : Fault) (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (p d : P) (planes : List P) : Bool :=
  let near := p.round e; let here := Cell.dot p
  decide (0 ≤ e) && match f with
  | .extra => mesh.fairAt d p && decide (0 < mesh.windsAt d p) && (m.form (near.box sliders)).side == some false
  | .lacking => everywhere.has p && (m.form (here.box sliders)).side == some true && mesh.freeAt near.grown planes p d
  | .closed => (m.form (here.box sliders)).side == some false && mesh.fullAt near.grown planes p d
  | .hollow => mesh.freeAt here.grown planes p d && everywhere.has near.lo && everywhere.has near.hi && (m.form (near.box sliders)).side == some true
section
variable [Number K]
theorem round_holds (p : P) (e : Int) (he : 0 ≤ e) (w : V K) (h : dist p.v w ≤ (e : K) * e) : (p.round e).holds w := by
  have e0 := cast_le (K := K) he; rw [cast_zero] at e0
  simp only [dist, P.v] at h
  have nx := square_nonneg ((p.x : K) - w.x); have ny := square_nonneg ((p.y : K) - w.y); have nz := square_nonneg ((p.z : K) - w.z)
  have side : ∀ a : K, a * a ≤ (e : K) * e → a ≤ e ∧ -(e : K) ≤ a := fun a k => by
    have h1 := le_of_sq_le (a := a) e0 k; have h2 := le_of_sq_le (a := -a) e0 (by grind); exact ⟨h1, by grind⟩
  have x := side _ (show ((p.x : K) - w.x) * (p.x - w.x) ≤ (e : K) * e by grind)
  have y := side _ (show ((p.y : K) - w.y) * (p.y - w.y) ≤ (e : K) * e by grind)
  have z := side _ (show ((p.z : K) - w.z) * (p.z - w.z) ≤ (e : K) * e by grind)
  intro a; cases a <;> simp only [P.round, P.along, V.along, cast_add, cast_sub] <;> constructor <;> grind
end
section
variable [Curves K]
/-- **What is refused does not stand for the formula**, not even in a box that has the place: the other one has nothing of the kind
within `e` of it. -/
theorem match_refused (f : Fault) (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (p d : P) (planes : List P)
    (h : f.at mesh m sliders e p d planes = true) (s : Nat → K) (hs : sliders.holds s) (C : V K → Prop) (hc : C p.v) :
    ¬ RepresentsIn C (mesh.solid : V K → Prop) (m.shape s) (e : K) := by
  unfold Fault.at at h; simp only [Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨he, h⟩ := h
  have around := fun w k => round_holds (K := K) p e he w k
  have self := self_holds (K := K) p
  intro r
  cases f <;> simp only [Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at h
  · obtain ⟨w, a, k⟩ := r.filled p.v hc (solid_at mesh d p h.1.1 h.1.2)
    exact (side_form m _ sliders w s (around w k) hs h.2).2 rfl a.2
  · obtain ⟨w, a, k⟩ := r.kept p.v hc ⟨cell_has _ _ h.1.1, (side_form m _ sliders _ s self hs h.1.2).1 rfl⟩
    exact free_sound mesh _ planes p d h.2 w (cell_grown _ _ (around w k)) a
  · obtain ⟨w, a, k⟩ := r.open_ p.v hc fun k => (side_form m _ sliders _ s self hs h.1).2 rfl k.2
    exact a (full_sound mesh _ planes p d h.2 w (cell_grown _ _ (around w k)))
  · obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
    obtain ⟨w, a, k⟩ := r.empty p.v hc (free_sound mesh _ planes p d h1 _ (cell_grown _ _ self))
    have c := around w k; have l := cell_has (K := K) _ _ h2; have u := cell_has (K := K) _ _ h3
    have inn : everywhere.holds w := fun b => by
      have := c b; have := l b; have := u b
      cases b <;> simp only [P.along, V.along, P.v] at * <;> constructor <;> grind
    exact a ⟨inn, (side_form m _ sliders w s c hs h4).1 rfl⟩
/-- What holds everywhere holds in every part. -/
theorem represents_in (C M S : V K → Prop) (e : K) (h : Represents M S e) : RepresentsIn C M S e :=
  ⟨h.room, fun v _ => h.filled v, fun v _ => h.kept v, fun v _ => h.empty v, fun v _ => h.open_ v⟩
end
end Geo
#print axioms Geo.left_only
#print axioms Geo.only_under
#print axioms Geo.leaves_right
#print axioms Geo.leaves_cover
#print axioms Geo.least_of
#print axioms Geo.most_of
#print axioms Geo.state_sheet
#print axioms Geo.state_free
#print axioms Geo.past_at
#print axioms Geo.has_part
#print axioms Geo.open_past
#print axioms Geo.part_open
#print axioms Geo.part_free
#print axioms Geo.in_part
#print axioms Geo.told_sound
#print axioms Geo.seen_side
#print axioms Geo.side_holds
#print axioms Geo.known_holds
#print axioms Geo.leaves_sheet
#print axioms Geo.step_past
#print axioms Geo.step_dist
#print axioms Geo.step_room
#print axioms Geo.self_holds
#print axioms Geo.side_form
#print axioms Geo.leaf_sound
#print axioms Geo.match_in
#print axioms Geo.match_sound
#print axioms Geo.round_holds
#print axioms Geo.match_refused
#print axioms Geo.represents_in
