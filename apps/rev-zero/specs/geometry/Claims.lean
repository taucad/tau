import Geo
/-! The kinds of claim, what each one means, and proof that an accepted check means it. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type} [Number K]

theorem num_le {a b : Int} (h : a ≤ b) : (a : K) ≤ (b : K) := cast_le h
theorem lesser_le (a b : K) : lesser a b ≤ 0 ↔ a ≤ 0 ∨ b ≤ 0 := by simp only [lesser]; split <;> grind
theorem greater_le (a b : K) : greater a b ≤ 0 ↔ a ≤ 0 ∧ b ≤ 0 := by simp only [greater]; split <;> grind
theorem one_pos : (0 : K) < ((1 : Int) : K) := by have := OrderedRing.zero_lt_one (R := K); rw [cast_one]; exact this

/-! ## Shapes are what they are called -/
def slab (i : Nat) (lo hi : E) : E := .max (.sub lo (.ax i)) (.sub (.ax i) hi)
def join (a b : E) : E := .min a b
def meet (a b : E) : E := .max a b
def outside (a : E) : E := .sub (.c 0) a
def cut (a b : E) : E := .max a (outside b)
def disc (u v : Nat) (cu cv r : E) : E := .sub (.hyp (.sub (.ax u) cu) (.sub (.ax v) cv)) r
/-- Rounded only at its corners. Inside, its value stays at `-r`. -/
def roundRect (u v : Nat) (u0 u1 v0 v1 r : E) : E :=
  let side (i lo hi) : E := .max (.max (.sub (.add lo r) (.ax i)) (.sub (.add (.ax i) r) hi)) (.c 0)
  .sub (.hyp (side u u0 u1) (side v v0 v1)) r
def ball (cx cy cz r : E) : E := .sub (.hyp (.hyp (.sub (.ax 0) cx) (.sub (.ax 1) cy)) (.sub (.ax 2) cz)) r

theorem slab_means (i lo hi) (p : Nat → K) : (slab i lo hi).solid p ↔ lo.eval p ≤ p i ∧ p i ≤ hi.eval p := by
  simp only [slab, E.solid, E.eval, greater_le]; grind
theorem join_means (a b : E) (p : Nat → K) : (join a b).solid p ↔ a.solid p ∨ b.solid p := by
  simp only [join, E.solid, E.eval, lesser_le]
theorem meet_means (a b : E) (p : Nat → K) : (meet a b).solid p ↔ a.solid p ∧ b.solid p := by
  simp only [meet, E.solid, E.eval, greater_le]
/-- A cut keeps the wall of the hole: what is removed is the inside of `b`, not its skin. -/
theorem cut_means (a b : E) (p : Nat → K) : (cut a b).solid p ↔ a.solid p ∧ ¬ b.eval p < 0 := by
  simp only [cut, outside, E.solid, E.eval, greater_le, cast_zero]; grind
theorem disc_means (u v cu cv r) (p : Nat → K) (hr : 0 ≤ r.eval p) : (disc u v cu cv r).solid p ↔
    (p u - cu.eval p) * (p u - cu.eval p) + (p v - cv.eval p) * (p v - cv.eval p) ≤ r.eval p * r.eval p := by
  simp only [disc, E.solid, E.eval]
  have s := hyp_sq (p u - cu.eval p) (p v - cv.eval p); have n := hyp_nonneg (p u - cu.eval p) (p v - cv.eval p)
  rw [← s]; constructor
  · intro h; exact sq_le n (by grind)
  · intro h; have := le_of_sq_le hr h; grind
theorem ball_means (cx cy cz r) (p : Nat → K) (hr : 0 ≤ r.eval p) : (ball cx cy cz r).solid p ↔
    (p 0 - cx.eval p) * (p 0 - cx.eval p) + (p 1 - cy.eval p) * (p 1 - cy.eval p)
      + (p 2 - cz.eval p) * (p 2 - cz.eval p) ≤ r.eval p * r.eval p := by
  simp only [ball, E.solid, E.eval]
  have s0 := hyp_sq (p 0 - cx.eval p) (p 1 - cy.eval p)
  generalize Number.sqrt ((p 0 - cx.eval p) * (p 0 - cx.eval p) + (p 1 - cy.eval p) * (p 1 - cy.eval p)) = h at *
  have s := hyp_sq h (p 2 - cz.eval p); have n := hyp_nonneg h (p 2 - cz.eval p)
  rw [← s0, ← s]; constructor
  · intro h; exact sq_le n (by grind)
  · intro h; have := le_of_sq_le hr h; grind

def E.move (d : Nat → E) : E → E
  | .ax i => .sub (.ax i) (d i) | .c q => .c q
  | .add a b => .add (a.move d) (b.move d) | .sub a b => .sub (a.move d) (b.move d)
  | .min a b => .min (a.move d) (b.move d) | .max a b => .max (a.move d) (b.move d)
  | .hyp a b => .hyp (a.move d) (b.move d)
/-- A moved shape holds a point when the shape itself holds the point moved back. -/
theorem move_means (d : Nat → E) (e : E) (p : Nat → K) :
    (e.move d).solid p ↔ e.solid (fun i => p i - (d i).eval p) := by
  have : (e.move d).eval p = e.eval (fun i => p i - (d i).eval p) := by
    induction e with
    | ax i => rfl
    | c _ => rfl
    | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
      simp only [E.move, E.eval, ha, hb]
  simp only [E.solid, this]

/-! ## What a slider does -/
/-- `rises up i e`: `e` never falls (`up`) or never rises (`!up`) when axis `i` grows. -/
def E.rises (up : Bool) (i : Nat) : E → Bool
  | .ax j => up || i != j | .c _ => true
  | .add a b | .min a b | .max a b => a.rises up i && b.rises up i
  | .sub a b => a.rises up i && b.rises (!up) i
  | .hyp a b => a.free [i] && b.free [i]
theorem rises_sound (i : Nat) (e : E) : ∀ up, e.rises up i = true → ∀ p q : Nat → K,
    (∀ j, j ≠ i → p j = q j) → p i ≤ q i → if up then e.eval p ≤ e.eval q else e.eval q ≤ e.eval p := by
  induction e with
  | ax j =>
    intro up h p q s l
    by_cases c : j = i
    · subst c; simp [E.rises] at h; subst h; simpa [E.eval] using l
    · have := s j c; cases up <;> simp only [E.eval, this] <;> grind
  | c _ => intro up _ p q _ _; cases up <;> simp only [E.eval] <;> grind
  | add a b ha hb | min a b ha hb | max a b ha hb =>
    intro up h p q s l; simp only [E.rises, Bool.and_eq_true] at h
    have h1 := ha up h.1 p q s l; have h2 := hb up h.2 p q s l
    clear ha hb
    cases up <;> simp only [E.eval, lesser, greater] at * <;> grind
  | sub a b ha hb =>
    intro up h p q s l; simp only [E.rises, Bool.and_eq_true] at h
    have h1 := ha up h.1 p q s l; have h2 := hb (!up) h.2 p q s l
    clear ha hb
    cases up <;> simp only [E.eval, Bool.not_true, Bool.not_false] at * <;> grind
  | hyp a b _ _ =>
    intro up h p q s l
    have : (E.hyp a b).eval p = (E.hyp a b).eval q :=
      free_eval [i] _ (by simpa only [E.free, E.rises] using h) p q fun j hj => s j (by simpa using hj)
    rw [this]; cases up <;> grind

/-- Turning slider `i` by `t` changes the value by at most `t`. So a claim proved with `m` to spare
still holds for every setting within `m` of the one it was proved at. -/
theorem spare_sound (e : E) (i : Nat) (g : e.gentle [i] = true) (p q : Nat → K) (t : K)
    (s : ∀ j, j ≠ i → p j = q j) (h : e.eval p ≤ -t) (h1 : p i - q i ≤ t) (h2 : q i - p i ≤ t) : e.eval q ≤ 0 := by
  have := gentle_sound e [i] g q p fun j hj _ => (s j (by simpa using hj)).symm
  simp only [dist2] at this
  have ht : 0 ≤ t := by grind
  have a : (q i - p i) * (q i - p i) ≤ t * t := by
    by_cases n : 0 ≤ q i - p i
    · exact sq_le n h2
    · have := sq_le (a := p i - q i) (by grind) h1; grind
  have := le_of_sq_le ht (show (e.eval q - e.eval p) * (e.eval q - e.eval p) ≤ t * t by grind)
  grind

/-! ## Claims -/
inductive Claim
  | solid (a : E) | empty (a : E) | inside (a b : E)
  | clear (a b : E) (d : Nat)
  | grows (a : E) (i : Nat) | shrinks (a : E) (i : Nat) | ignores (a : E) (i : Nat)
deriving Repr

/-- The same point of space may be paired with another only at the same slider settings. -/
def SameSliders (p q : Nat → K) : Prop := ∀ i, i ∉ [0, 1, 2] → p i = q i

/-- What the claim says, about sets of points. This, and the shapes, are what a person has to read. -/
def Claim.means (K) [Number K] (w : Box) : Claim → Prop
  | .solid a => ∀ p : Nat → K, w.has p → a.solid p
  | .empty a => ∀ p : Nat → K, w.has p → ¬ a.solid p
  | .inside a b => ∀ p : Nat → K, w.has p → a.solid p → b.solid p
  | .clear a b d => ∀ p q : Nat → K, w.has p → w.has q → SameSliders p q → a.solid p → b.solid q →
      ((d : Int) : K) * (d : Int) ≤ dist2 p q [0, 1, 2]
  | .grows a i => ∀ p q : Nat → K, (∀ j, j ≠ i → p j = q j) → p i ≤ q i → a.solid p → a.solid q
  | .shrinks a i => ∀ p q : Nat → K, (∀ j, j ≠ i → p j = q j) → p i ≤ q i → a.solid q → a.solid p
  | .ignores a i => ∀ p q : Nat → K, (∀ j, j ≠ i → p j = q j) → (a.solid p ↔ a.solid q)

/-- The one formula that has to be at most zero everywhere. Subtracting `a` changes nothing
inside `a`, and lets equal parts cancel. -/
def Claim.goal : Claim → Option E
  | .solid a => some a
  | .empty a => some (.sub (.c 1) a)
  | .inside a b => some (.min (.sub (.c 1) a) (.sub b a))
  | .clear a b d => some (.min (.sub (.c 1) a) (.sub (.c d) (.add a b)))
  | _ => none
def Claim.check (w : Box) (t : Tree) (c : Claim) : Bool :=
  match c, c.goal with
  | .clear a b _, some g => b.gentle [0, 1, 2] && Geo.check g.norm t w
  | .grows a i, _ => a.rises false i
  | .shrinks a i, _ => a.rises true i
  | .ignores a i, _ => a.free [i]
  | _, some g => Geo.check g.norm t w
  | _, none => false

theorem clear_core {a b : E} {d : Nat} (g : b.gentle [0,1,2] = true) {p q : Nat → K} (s : SameSliders p q)
    (h : a.eval p ≤ 0) (hq : b.eval q ≤ 0) (hd : ((d : Int) : K) - (a.eval p + b.eval p) ≤ 0) :
    ((d : Int) : K) * (d : Int) ≤ dist2 p q [0,1,2] := by
  have l := gentle_sound b _ g p q fun i hi _ => s i hi
  have z := cast_le (K := K) (show (0:Int) ≤ d by omega); rw [cast_zero] at z
  have := sq_le z (show ((d : Int) : K) ≤ b.eval p - b.eval q by grind)
  grind
/-- **If the checker says yes, the claim is true.** For every kernel, search or graphics chip that made the evidence. -/
theorem claim_sound (w : Box) (t : Tree) (c : Claim) (h : c.check w t = true) : c.means K w := by
  cases c with
  | solid a => exact fun p hp => check_sound a t w h p hp
  | empty a =>
    intro p hp s
    have := check_sound _ t w h p hp
    simp only [E.eval, E.solid] at *; have := one_pos (K := K); grind
  | inside a b =>
    intro p hp s
    have := check_sound _ t w h p hp
    simp only [E.eval, E.solid, lesser_le] at *; have := one_pos (K := K); grind
  | clear a b d =>
    intro p q hp hq s ha hb
    simp only [Claim.check, Claim.goal, Bool.and_eq_true] at h
    have k := check_sound (K := K) _ t w h.2 p hp
    simp only [E.eval, E.solid, lesser_le] at *; have := one_pos (K := K)
    exact clear_core h.1 s ha hb (by grind)
  | grows a i =>
    intro p q s l hp
    have := rises_sound i a false h p q s l; simp only [E.solid] at *; simp at this; grind
  | shrinks a i =>
    intro p q s l hp
    have := rises_sound i a true h p q s l; simp only [E.solid] at *; simp at this; grind
  | ignores a i =>
    intro p q s
    have := free_eval [i] a h p q fun j hj => s j (by simpa using hj)
    simp only [E.solid, this]

/-! ## Volume, for any way of measuring sets that deserves the name -/
def Box.side (b : Box) (i : Nat) : Int := (b.at i).hi - (b.at i).lo
def Box.cells (b : Box) : Int := b.side 0 * b.side 1 * b.side 2
def Box.ok (b : Box) : Prop := 3 ≤ b.size ∧ ∀ i, (b.at i).lo ≤ (b.at i).hi

/-- Bigger sets measure more, a cut splits the measure, and a box measures the product of its sides. -/
structure Content (w : Box) (μ : ((Nat → K) → Prop) → K) : Prop where
  mono : ∀ S T : (Nat → K) → Prop, (∀ p, S p → T p) → (∀ p, T p → w.has p) → μ S ≤ μ T
  split : ∀ (S : (Nat → K) → Prop) (i : Nat) (m : Int), i < 3 → (∀ p, S p → w.has p) →
    μ S = μ (fun p => S p ∧ p i ≤ (m : K)) + μ (fun p => S p ∧ ¬ p i ≤ (m : K))
  cell : ∀ b : Box, b.ok → (∀ p : Nat → K, b.has p → w.has p) → μ b.has = (b.cells : K)

def volume (n : N) : Tree → Box → Option (Int × Int)
  | .leaf, b =>
    let r := n.range b
    some (if r.hi ≤ 0 then (b.cells, b.cells) else if 0 < r.lo then (0, 0) else (0, b.cells))
  | .cut i l r, b =>
    if i < 3 then do
      let x ← volume n l (b.left i); let y ← volume n r (b.right i)
      return (x.1 + y.1, x.2 + y.2)
    else none

theorem left_ok {b : Box} (h : b.ok) (i) : (b.left i).ok := by
  refine ⟨by simp [Box.left]; exact h.1, fun j => ?_⟩
  unfold Box.left; rw [at_set]; have := h.2 j; have := h.2 i; split <;> simp_all; omega
theorem right_ok {b : Box} (h : b.ok) (i) : (b.right i).ok := by
  refine ⟨by simp [Box.right]; exact h.1, fun j => ?_⟩
  unfold Box.right; rw [at_set]; have := h.2 j; have := h.2 i; split <;> simp_all; omega
theorem left_sub {b : Box} (h : b.ok) (i) (p : Nat → K) (q : (b.left i).has p) : b.has p := by
  intro j; have := q j; unfold Box.left at this; rw [at_set] at this; split at this
  · rename_i c; obtain ⟨rfl, _⟩ := c
    have o := h.2 i
    exact ⟨this.1, by have := this.2; have := cast_le (K := K) (show ((b.at i).lo + (b.at i).hi) / 2 ≤ (b.at i).hi by omega); simp only at *; grind⟩
  · exact this
theorem right_sub {b : Box} (h : b.ok) (i) (p : Nat → K) (q : (b.right i).has p) : b.has p := by
  intro j; have := q j; unfold Box.right at this; rw [at_set] at this; split at this
  · rename_i c; obtain ⟨rfl, _⟩ := c
    have o := h.2 i
    exact ⟨by have := this.1; have := cast_le (K := K) (show (b.at i).lo ≤ ((b.at i).lo + (b.at i).hi) / 2 by omega); simp only at *; grind, this.2⟩
  · exact this
theorem cells_split {b : Box} (h : b.ok) {i} (hi : i < 3) : b.cells = (b.left i).cells + (b.right i).cells := by
  have s := h.1
  have e : ∀ j, j < 3 → (b.left i).side j = (if i = j then ((b.at i).lo + (b.at i).hi) / 2 - (b.at i).lo else b.side j) ∧
      (b.right i).side j = (if i = j then (b.at i).hi - ((b.at i).lo + (b.at i).hi) / 2 else b.side j) := by
    intro j hj
    have z : j < b.size := by omega
    unfold Box.side Box.left Box.right; rw [at_set, at_set]
    by_cases c : i = j <;> simp [c, z]
  simp only [Box.cells, e 0 (by omega), e 1 (by omega), e 2 (by omega)]
  have : i = 0 ∨ i = 1 ∨ i = 2 := by omega
  rcases this with rfl | rfl | rfl <;> simp [Box.side] <;> grind
theorem cells_nonneg {b : Box} (h : b.ok) : 0 ≤ b.cells := by
  have := h.2 0; have := h.2 1; have := h.2 2
  exact Int.mul_nonneg (Int.mul_nonneg (by unfold Box.side; omega) (by unfold Box.side; omega)) (by unfold Box.side; omega)

theorem volume_core {w : Box} {μ : ((Nat → K) → Prop) → K} (c : Content w μ) (e : E) (t : Tree) :
    ∀ b lo hi, volume e.norm t b = some (lo, hi) → b.ok → (∀ p : Nat → K, b.has p → w.has p) →
    ∀ H : (Nat → K) → Prop, (∀ p, H p → b.has p) → μ H = (b.cells : K) →
      (lo : K) ≤ μ (fun p => H p ∧ e.solid p) ∧ μ (fun p => H p ∧ e.solid p) ≤ (hi : K) := by
  induction t with
  | leaf =>
    intro b lo hi h ok bw H hb hm
    have up : μ (fun p => H p ∧ e.solid p) ≤ μ H := c.mono _ _ (fun p h => h.1) fun p h => bw p (hb p h)
    have none0 : μ (fun _ => False) = (0 : K) := by
      have := c.split (fun _ => False) 0 0 (by omega) (fun _ h => h.elim)
      simp only [false_and] at this; grind
    have dn : (0 : K) ≤ μ (fun p => H p ∧ e.solid p) := by
      rw [← none0]; exact c.mono _ _ (fun p h => h.elim) fun p h => bw p (hb p h.1)
    simp only [volume, Option.some.injEq] at h
    split at h
    · rename_i r
      have all : (fun p => H p ∧ e.solid p) = H := by
        funext p; apply propext; constructor
        · exact fun h => h.1
        · intro hp
          have := (N.range_sound e.norm b p (hb p hp)).2; rw [norm_eval] at this
          have z := cast_le (K := K) r; rw [cast_zero] at z
          exact ⟨hp, by simp only [E.solid]; grind⟩
      cases h; rw [all, hm]; grind
    · split at h
      · rename_i r
        have no : (fun p => H p ∧ e.solid p) = fun _ => False := by
          funext p; apply propext; constructor
          · intro ⟨hp, s⟩
            have := (N.range_sound e.norm b p (hb p hp)).1; rw [norm_eval] at this
            have z := cast_le (K := K) (show (1:Int) ≤ (e.norm.range b).lo by omega)
            have := one_pos (K := K); simp only [E.solid] at s; grind
          · exact fun h => h.elim
        cases h; rw [no, none0, cast_zero]; grind
      · cases h; rw [cast_zero]; grind
  | cut i l r hl hr =>
    intro b lo hi h ok bw H hb hm
    simp only [volume] at h
    split at h
    · rename_i i3
      cases x : volume e.norm l (b.left i) with
      | none => simp [x] at h
      | some x' => cases y : volume e.norm r (b.right i) with
        | none => simp [x, y] at h
        | some y' =>
          simp [x, y] at h; obtain ⟨rfl, rfl⟩ := h
          let m : Int := ((b.at i).lo + (b.at i).hi) / 2
          have hw : ∀ p, H p → w.has p := fun p h => bw p (hb p h)
          have s := c.split H i m i3 hw
          have inl : ∀ p, (H p ∧ p i ≤ (m : K)) → (b.left i).has p := by
            intro p ⟨h, q⟩ j; unfold Box.left; rw [at_set]; split
            · rename_i c; obtain ⟨rfl, _⟩ := c; exact ⟨(hb p h i).1, q⟩
            · exact hb p h j
          have inr : ∀ p, (H p ∧ ¬ p i ≤ (m : K)) → (b.right i).has p := by
            intro p ⟨h, q⟩ j; unfold Box.right; rw [at_set]; split
            · rename_i c; obtain ⟨rfl, _⟩ := c
              exact ⟨by rcases Std.IsLinearPreorder.le_total (p i) (m : K) with z | z; exact absurd z q; exact z, (hb p h i).2⟩
            · exact hb p h j
          have lw : ∀ p : Nat → K, (b.left i).has p → w.has p := fun p h => bw p (left_sub ok i p h)
          have rw' : ∀ p : Nat → K, (b.right i).has p → w.has p := fun p h => bw p (right_sub ok i p h)
          have cl := c.cell _ (left_ok ok i) lw; have cr := c.cell _ (right_ok ok i) rw'
          have ml := c.mono _ _ inl lw; have mr := c.mono _ _ inr rw'
          have cs := congrArg (fun z : Int => (z : K)) (cells_split ok i3)
          simp only [cast_add] at cs
          have L := hl _ _ _ x (left_ok ok i) lw _ inl (by grind)
          have R := hr _ _ _ y (right_ok ok i) rw' _ inr (by grind)
          have s2 := c.split (fun p => H p ∧ e.solid p) i m i3 fun p h => hw p h.1
          have e1 : (fun p => (H p ∧ e.solid p) ∧ p i ≤ (m : K)) = fun p => (H p ∧ p i ≤ (m : K)) ∧ e.solid p := by
            funext p; apply propext; grind
          have e2 : (fun p => (H p ∧ e.solid p) ∧ ¬ p i ≤ (m : K)) = fun p => (H p ∧ ¬ p i ≤ (m : K)) ∧ e.solid p := by
            funext p; apply propext; grind
          rw [e1, e2] at s2
          rw [cast_add, cast_add]; grind
    · cases h

/-- The two numbers the checker returns enclose the volume. -/
theorem volume_sound {w : Box} {μ : ((Nat → K) → Prop) → K} (c : Content w μ) (e : E) (t : Tree) (lo hi : Int)
    (ok : w.ok) (h : volume e.norm t w = some (lo, hi)) :
    (lo : K) ≤ μ (fun p => w.has p ∧ e.solid p) ∧ μ (fun p => w.has p ∧ e.solid p) ≤ (hi : K) :=
  volume_core c e t w lo hi h ok (fun _ h => h) w.has (fun _ h => h) (c.cell w ok fun _ h => h)
end Geo

#print axioms Geo.num_le
#print axioms Geo.lesser_le
#print axioms Geo.greater_le
#print axioms Geo.one_pos
#print axioms Geo.slab_means
#print axioms Geo.join_means
#print axioms Geo.meet_means
#print axioms Geo.cut_means
#print axioms Geo.disc_means
#print axioms Geo.ball_means
#print axioms Geo.move_means
#print axioms Geo.rises_sound
#print axioms Geo.spare_sound
#print axioms Geo.clear_core
#print axioms Geo.claim_sound
#print axioms Geo.left_ok
#print axioms Geo.right_ok
#print axioms Geo.left_sub
#print axioms Geo.right_sub
#print axioms Geo.cells_split
#print axioms Geo.cells_nonneg
#print axioms Geo.volume_core
#print axioms Geo.volume_sound
