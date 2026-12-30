import Geo
/-! Space without the sliders, distances in it, and what it means that one solid stands for another,
as a mesh does for the shape it was made from. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast

structure V (K : Type) where
  x : K
  y : K
  z : K
theorem vext {K : Type} {a b : V K} (h1 : a.x = b.x) (h2 : a.y = b.y) (h3 : a.z = b.z) : a = b := by
  cases a; cases b; simp_all
/-- A point of space together with the settings. -/
def glue {K : Type} (v : V K) (s : Nat → K) : Nat → K | 0 => v.x | 1 => v.y | 2 => v.z | i + 3 => s (i + 3)
theorem glue_far {K : Type} (v : V K) (s : Nat → K) (i : Nat) (h : 3 ≤ i) : glue v s i = s i := by
  match i, h with | i + 3, _ => rfl

variable {K : Type} [Number K]
/-- The set of points a formula stands for, with its sliders at `s`. -/
def E.space (e : E) (s : Nat → K) (v : V K) : Prop := e.solid (glue v s)

/-! ## Distance, always as its square -/
def dist (a b : V K) : K := (a.x - b.x)*(a.x - b.x) + ((a.y - b.y)*(a.y - b.y) + (a.z - b.z)*(a.z - b.z))
theorem dist_nonneg (a b : V K) : 0 ≤ dist a b := by
  have := square_nonneg (a.x - b.x); have := square_nonneg (a.y - b.y); have := square_nonneg (a.z - b.z)
  simp only [dist]; grind
theorem dist_comm (a b : V K) : dist a b = dist b a := by simp only [dist]; grind
theorem dist_self (a : V K) : dist a a = 0 := by simp only [dist]; grind
theorem dist_glue (v w : V K) (s : Nat → K) : dist2 (glue v s) (glue w s) [0, 1, 2] = dist v w := by
  simp only [dist2, glue, dist]; grind
/-- Two steps of `r` and `e` lead no farther than `r + e`: the triangle inequality in space. -/
theorem dist_step {a b c : V K} {r e : K} (hr : 0 ≤ r) (he : 0 ≤ e) (h1 : dist a b ≤ r*r) (h2 : dist b c ≤ e*e) :
    dist a c ≤ (r + e)*(r + e) := by
  have n1 := dist_nonneg a b; have n2 := dist_nonneg b c
  simp only [dist] at *
  have ex : a.x - c.x = (a.x - b.x) + (b.x - c.x) := by grind
  have ey : a.y - c.y = (a.y - b.y) + (b.y - c.y) := by grind
  have ez : a.z - c.z = (a.z - b.z) + (b.z - c.z) := by grind
  rw [ex, ey, ez]
  generalize a.x - b.x = x at *; generalize a.y - b.y = y at *; generalize a.z - b.z = z at *
  generalize b.x - c.x = u at *; generalize b.y - c.y = v at *; generalize b.z - c.z = w at *
  clear ex ey ez
  have key : x*u + (y*v + z*w) ≤ r*e := by
    apply le_of_sq_le (OrderedRing.mul_nonneg hr he)
    have s1 := square_nonneg (x*v - y*u); have s2 := square_nonneg (y*w - z*v); have s3 := square_nonneg (z*u - x*w)
    have m1 := OrderedRing.mul_le_mul_of_nonneg_right h1 n2
    have m2 := OrderedRing.mul_le_mul_of_nonneg_left h2 (OrderedRing.mul_nonneg hr hr)
    grind
  grind
/-- Points no farther than `r` from `c`. -/
def Ball (c : V K) (r : K) (v : V K) : Prop := dist v c ≤ r*r
/-- Two sets keep `d` apart. -/
def Apart (d : K) (S T : V K → Prop) : Prop := ∀ v w, S v → T w → d*d ≤ dist v w

/-! ## When one solid stands for another -/
/-- **`Represents M S e`**: whatever is material in one has material of the other within `e`, and whatever is
air in one has air of the other within `e`. So no wall, pin, hole or gap of the one is lost in the other. -/
structure Represents (M S : V K → Prop) (e : K) : Prop where
  room : 0 ≤ e
  filled : ∀ v, M v → ∃ w, S w ∧ dist v w ≤ e*e
  kept : ∀ v, S v → ∃ w, M w ∧ dist v w ≤ e*e
  empty : ∀ v, ¬ M v → ∃ w, ¬ S w ∧ dist v w ≤ e*e
  open_ : ∀ v, ¬ S v → ∃ w, ¬ M w ∧ dist v w ≤ e*e

theorem Represents.refl (S : V K → Prop) {e : K} (h : 0 ≤ e) : Represents S S e := by
  have := OrderedRing.mul_nonneg h h
  constructor <;> first | exact h | exact fun v a => ⟨v, a, by rw [dist_self]; exact this⟩
theorem Represents.symm {M S : V K → Prop} {e : K} (h : Represents M S e) : Represents S M e :=
  ⟨h.room, h.kept, h.filled, h.open_, h.empty⟩
theorem Represents.wider {M S : V K → Prop} {e f : K} (h : Represents M S e) (l : e ≤ f) : Represents M S f := by
  have := sq_le h.room l
  have go : ∀ {P : V K → Prop} {v : V K}, (∃ w, P w ∧ dist v w ≤ e*e) → ∃ w, P w ∧ dist v w ≤ f*f :=
    fun ⟨w, a, b⟩ => ⟨w, a, by grind⟩
  exact ⟨by have := h.room; grind, fun v a => go (h.filled v a), fun v a => go (h.kept v a),
    fun v a => go (h.empty v a), fun v a => go (h.open_ v a)⟩
/-- Two steps add up: from shape to surface, and from surface to triangles. -/
theorem Represents.trans {A B C : V K → Prop} {e f : K} (h : Represents A B e) (g : Represents B C f) : Represents A C (e + f) := by
  have r := h.room; have r' := g.room
  constructor
  · grind
  · intro v a; obtain ⟨w, b, d⟩ := h.filled v a; obtain ⟨u, c, d'⟩ := g.filled w b; exact ⟨u, c, dist_step r r' d d'⟩
  · intro v a; obtain ⟨w, b, d⟩ := g.kept v a; obtain ⟨u, c, d'⟩ := h.kept w b
    exact ⟨u, c, by rw [show e + f = f + e by grind]; exact dist_step r' r d d'⟩
  · intro v a; obtain ⟨w, b, d⟩ := h.empty v a; obtain ⟨u, c, d'⟩ := g.empty w b; exact ⟨u, c, dist_step r r' d d'⟩
  · intro v a; obtain ⟨w, b, d⟩ := g.open_ v a; obtain ⟨u, c, d'⟩ := h.open_ w b
    exact ⟨u, c, by rw [show e + f = f + e by grind]; exact dist_step r' r d d'⟩

/-- `S` with a layer of `e` added, and `S` with a layer of `e` taken off. -/
def Grown (S : V K → Prop) (e : K) (v : V K) : Prop := ∃ w, S w ∧ dist v w ≤ e*e
def Shrunk (S : V K → Prop) (e : K) (v : V K) : Prop := ∀ w, dist v w ≤ e*e → S w
theorem Represents.within {M S : V K → Prop} {e : K} (h : Represents M S e) :
    (∀ v, M v → Grown S e v) ∧ (∀ v, Shrunk S e v → M v) :=
  ⟨h.filled, fun v s => Classical.byContradiction fun n => by obtain ⟨w, a, d⟩ := h.empty v n; exact a (s w d)⟩
/-- That is all there is to it: each lies between the other grown and the other shrunk. -/
theorem represents_iff (M S : V K → Prop) (e : K) : Represents M S e ↔ 0 ≤ e ∧
    ((∀ v, M v → Grown S e v) ∧ ∀ v, Shrunk S e v → M v) ∧ ((∀ v, S v → Grown M e v) ∧ ∀ v, Shrunk M e v → S v) := by
  constructor
  · exact fun h => ⟨h.room, h.within, h.symm.within⟩
  · intro ⟨r, ⟨a, b⟩, c, d⟩
    have go : ∀ {A B : V K → Prop}, (∀ v, Shrunk B e v → A v) → ∀ v, ¬ A v → ∃ w, ¬ B w ∧ dist v w ≤ e*e := by
      intro A B h v n; apply Classical.byContradiction; intro no
      exact n (h v fun w l => Classical.byContradiction fun q => no ⟨w, q, l⟩)
    exact ⟨r, a, c, go b, go d⟩

/-! ## What carries over from one to the other -/
/-- If a ball `e` larger than a tool is material in the one, the tool's ball is material in the other. -/
theorem Represents.ball {M S : V K → Prop} {e r : K} (h : Represents M S e) (c : V K) (hr : 0 ≤ r)
    (b : ∀ v, Ball c (r + e) v → M v) : ∀ v, Ball c r v → S v := by
  intro v hv; apply Classical.byContradiction; intro n
  obtain ⟨w, a, d⟩ := h.open_ v n
  rw [dist_comm] at d
  exact a (b w (by have := dist_step h.room hr d hv; simp only [Ball]; rw [show r + e = e + r by grind]; exact this))
/-- The same for room: what a slightly larger tool can enter in the one, the tool can enter in the other. -/
theorem Represents.room_for {M S : V K → Prop} {e r : K} (h : Represents M S e) (c : V K) (hr : 0 ≤ r)
    (b : ∀ v, Ball c (r + e) v → ¬ M v) : ∀ v, Ball c r v → ¬ S v := by
  intro v hv s
  obtain ⟨w, a, d⟩ := h.kept v s
  rw [dist_comm] at d
  exact b w (by have := dist_step h.room hr d hv; simp only [Ball]; rw [show r + e = e + r by grind]; exact this) a
theorem root_lt {x d : K} (hx : 0 ≤ x) (hd : 0 ≤ d) (h : x < d*d) : Number.sqrt x < d := by
  have s := Number.sqrt_sq x hx; have n := Number.sqrt_nonneg x
  by_cases q : d ≤ Number.sqrt x
  · have := sq_le hd q; grind
  · grind
/-- A distance kept between two solids is kept between what stands for them, less what each may be off. -/
theorem Represents.apart {M N S T : V K → Prop} {e f d : K} (h : Represents M S e) (g : Represents N T f) (hd : 0 ≤ d)
    (k : Apart (d + e + f) S T) : Apart d M N := by
  intro v w hv hw
  apply Classical.byContradiction; intro no
  obtain ⟨s, hs, d1⟩ := h.filled v hv; obtain ⟨t, ht, d2⟩ := g.filled w hw
  have r1 := h.room; have r2 := g.room; have n := dist_nonneg v w
  have l := root_lt n hd (show dist v w < d*d by grind)
  have q := Number.sqrt_nonneg (dist v w); have q2 := Number.sqrt_sq _ n
  generalize Number.sqrt (dist v w) = x at *
  rw [dist_comm] at d1
  have far := dist_step (show 0 ≤ e + x by grind) r2 (dist_step r1 q d1 (show dist v w ≤ x*x by grind)) d2
  have := k s t hs ht
  have := le_of_sq_le (a := d + e + f) (b := e + x + f) (by grind) (by grind)
  grind

/-! ## Laws that look right and are not -/
theorem two_ne : (1 : K) + 1 ≠ 0 := by have := OrderedRing.zero_lt_one (R := K); grind
/-- Meshes that stand for two parts need not stand for the two joined: a gap between the parts can close. -/
theorem join_not_enough : ∃ M N S T : V K → Prop, Represents M S 1 ∧ Represents N T 1 ∧
    ∀ e, ¬ Represents (fun v => M v ∨ N v) (fun v => S v ∨ T v) e := by
  have o := OrderedRing.zero_lt_one (R := K)
  have near : ∀ (v : V K) (t : K), t*t = 1 → dist v ⟨v.x + t, v.y, v.z⟩ ≤ 1*1 := by intro v t h; simp only [dist]; grind
  have here : ∀ v : V K, dist v v ≤ 1*1 := by intro v; rw [dist_self]; grind
  refine ⟨fun v => v.x ≤ 1, fun v => 0 ≤ v.x, fun v => v.x ≤ 0, fun v => 1 ≤ v.x, ?_, ?_, ?_⟩
  · refine ⟨by grind, fun v h => ⟨⟨v.x + -1, v.y, v.z⟩, by simp only; grind, near v _ (by grind)⟩,
      fun v h => ⟨v, by grind, here v⟩, fun v h => ⟨v, by grind, here v⟩,
      fun v h => ⟨⟨v.x + 1, v.y, v.z⟩, by simp only; grind, near v _ (by grind)⟩⟩
  · refine ⟨by grind, fun v h => ⟨⟨v.x + 1, v.y, v.z⟩, by simp only; grind, near v _ (by grind)⟩,
      fun v h => ⟨v, by grind, here v⟩, fun v h => ⟨v, by grind, here v⟩,
      fun v h => ⟨⟨v.x + -1, v.y, v.z⟩, by simp only; grind, near v _ (by grind)⟩⟩
  · intro e h
    have half : (1 + 1 : K) * (1 + 1)⁻¹ = 1 := Field.mul_inv_cancel two_ne
    have hp : 0 < (1 + 1 : K)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
    obtain ⟨w, a, _⟩ := h.open_ ⟨(1 + 1)⁻¹, 0, 0⟩ (by simp only; grind)
    exact a (by simp only; grind)

/-- A point of the surface: material and air as near as one likes. -/
def Skin (S : V K → Prop) (v : V K) : Prop := ∀ r, 0 < r → (∃ w, S w ∧ dist v w < r*r) ∧ ∃ w, ¬ S w ∧ dist v w < r*r
/-- The first wording of `Represents`: surfaces within `e` of one another, and the same side beyond that. -/
structure SkinsNear (M S : V K → Prop) (e : K) : Prop where
  there : ∀ v, Skin M v → ∃ w, Skin S w ∧ dist v w ≤ e*e
  back : ∀ v, Skin S v → ∃ w, Skin M w ∧ dist v w ≤ e*e
  beyond : ∀ v, (∀ w, Skin S w → e*e < dist v w) → (M v ↔ S v)
theorem x_near {v w : V K} {r : K} (hr : 0 < r) (h : dist v w < r*r) : v.x - w.x < r ∧ w.x - v.x < r := by
  have := square_nonneg (v.y - w.y); have := square_nonneg (v.z - w.z)
  simp only [dist] at h
  constructor
  · by_cases q : v.x - w.x < r
    · exact q
    · have := sq_le (a := r) (b := v.x - w.x) (by grind) (by grind); grind
  · by_cases q : w.x - v.x < r
    · exact q
    · have := sq_le (a := r) (b := w.x - v.x) (by grind) (by grind); grind
/-- Where a set decided by `x` alone changes, it has a skin. -/
theorem skin_at {S : V K → Prop} (v : V K) (s : K) (hs : s*s = 1)
    (h : ∀ t, 0 < t → t < 1 → ((S v ∧ ¬ S ⟨v.x + s*t, v.y, v.z⟩) ∨ (¬ S v ∧ S ⟨v.x + s*t, v.y, v.z⟩))) : Skin S v := by
  have o := OrderedRing.zero_lt_one (R := K)
  have half : (1 + 1 : K) * (1 + 1)⁻¹ = 1 := Field.mul_inv_cancel two_ne
  have hp : 0 < (1 + 1 : K)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
  intro r hr
  have ⟨t, t0, t1, tr⟩ : ∃ t : K, 0 < t ∧ t < 1 ∧ t < r := by
    by_cases q : 1 ≤ r
    · exact ⟨(1 + 1)⁻¹, hp, by grind, by grind⟩
    · have := OrderedRing.mul_pos hp hr; exact ⟨(1 + 1)⁻¹ * r, this, by grind, by grind⟩
  have near : dist v ⟨v.x + s*t, v.y, v.z⟩ < r*r := by
    have e : dist v ⟨v.x + s*t, v.y, v.z⟩ = t*t := by simp only [dist]; grind
    have := OrderedRing.mul_pos (show 0 < r - t by grind) (show 0 < r + t by grind); rw [e]; grind
  have here : dist v v < r*r := by rw [dist_self]; exact OrderedRing.mul_pos hr hr
  rcases h t t0 t1 with ⟨a, b⟩ | ⟨a, b⟩
  · exact ⟨⟨_, a, here⟩, ⟨_, b, near⟩⟩
  · exact ⟨⟨_, b, near⟩, ⟨_, a, here⟩⟩
/-- **Surfaces near one another are not enough.** A solid slab and a slab with a hollow in it can have surfaces
within `1` and agree beyond, while a ball of radius `1 + 1` is material in the one and its middle is air in the other. -/
theorem skins_not_enough : ∃ M S : V K → Prop, SkinsNear M S 1 ∧ (∀ v, Ball ⟨0, 0, 0⟩ (1 + 1) v → M v) ∧
    ¬ ∀ v, Ball ⟨0, 0, 0⟩ 1 v → S v := by
  have o := OrderedRing.zero_lt_one (R := K)
  let two : K := 1 + 1
  let M : V K → Prop := fun v => -two ≤ v.x ∧ v.x ≤ two
  let S : V K → Prop := fun v => (-two ≤ v.x ∧ v.x ≤ -1) ∨ (1 ≤ v.x ∧ v.x ≤ two)
  have mU : ∀ v : V K, v.x = two → Skin M v := fun v h => skin_at v 1 (by grind) fun t a b => by left; simp only [M, two] at *; grind
  have mL : ∀ v : V K, v.x = -two → Skin M v := fun v h => skin_at v (-1) (by grind) fun t a b => by left; simp only [M, two] at *; grind
  have sU : ∀ v : V K, v.x = two → Skin S v := fun v h => skin_at v 1 (by grind) fun t a b => by left; simp only [S, two] at *; grind
  have sL : ∀ v : V K, v.x = -two → Skin S v := fun v h => skin_at v (-1) (by grind) fun t a b => by left; simp only [S, two] at *; grind
  have s1 : ∀ v : V K, v.x = 1 → Skin S v := fun v h => skin_at v (-1) (by grind) fun t a b => by left; simp only [S, two] at *; grind
  have s2 : ∀ v : V K, v.x = -1 → Skin S v := fun v h => skin_at v 1 (by grind) fun t a b => by left; simp only [S, two] at *; grind
  have onM : ∀ v, Skin M v → v.x = two ∨ v.x = -two := by
    intro v h
    apply Classical.byContradiction; intro no
    have : v.x < -two ∨ (-two < v.x ∧ v.x < two) ∨ two < v.x := by grind
    rcases this with q | ⟨q, q'⟩ | q
    · obtain ⟨⟨w, a, d⟩, _⟩ := h (-two - v.x) (by grind); have := x_near (by grind) d; simp only [M] at a; grind
    · by_cases c : v.x ≤ 0
      · obtain ⟨_, w, a, d⟩ := h (v.x + two) (by grind); have := x_near (by grind) d; simp only [M] at a; grind
      · obtain ⟨_, w, a, d⟩ := h (two - v.x) (by grind); have := x_near (by grind) d; simp only [M] at a; grind
    · obtain ⟨⟨w, a, d⟩, _⟩ := h (v.x - two) (by grind); have := x_near (by grind) d; simp only [M] at a; grind
  have onS : ∀ v, Skin S v → -two ≤ v.x ∧ v.x ≤ two := by
    intro v h
    constructor
    · apply Classical.byContradiction; intro no
      obtain ⟨⟨w, a, d⟩, _⟩ := h (-two - v.x) (by grind); have := x_near (by grind) d; simp only [S] at a; grind
    · apply Classical.byContradiction; intro no
      obtain ⟨⟨w, a, d⟩, _⟩ := h (v.x - two) (by grind); have := x_near (by grind) d; simp only [S] at a; grind
  have offS : ∀ v, Skin S v → v.x ≤ -1 ∨ 1 ≤ v.x := by
    intro v h; apply Classical.byContradiction; intro no
    by_cases c : v.x ≤ 0
    · obtain ⟨⟨w, a, d⟩, _⟩ := h (v.x + 1) (by grind); have := x_near (by grind) d; simp only [S] at a; grind
    · obtain ⟨⟨w, a, d⟩, _⟩ := h (1 - v.x) (by grind); have := x_near (by grind) d; simp only [S] at a; grind
  have nearX : ∀ (v : V K) (x : K), x - v.x ≤ 1 → v.x - x ≤ 1 → dist v ⟨x, v.y, v.z⟩ ≤ 1*1 := by
    intro v x a b
    have : dist v ⟨x, v.y, v.z⟩ = (v.x - x)*(v.x - x) := by simp only [dist]; grind
    rw [this]; by_cases c : 0 ≤ v.x - x
    · exact sq_le c b
    · have := sq_le (a := x - v.x) (b := 1) (by grind) a; grind
  refine ⟨M, S, ⟨fun v h => ⟨v, ?_, by rw [dist_self]; grind⟩, fun v h => ?_, fun v h => ?_⟩, fun v h => ?_, fun h => ?_⟩
  · rcases onM v h with q | q
    · exact sU v q
    · exact sL v q
  · have b := onS v h
    rcases offS v h with q | q
    · exact ⟨⟨-two, v.y, v.z⟩, mL _ rfl, nearX v _ (by grind) (by grind)⟩
    · exact ⟨⟨two, v.y, v.z⟩, mU _ rfl, nearX v _ (by grind) (by grind)⟩
  · have far : ∀ x : K, Skin S ⟨x, v.y, v.z⟩ → ¬ (x - v.x ≤ 1 ∧ v.x - x ≤ 1) := by
      intro x k ⟨a, b⟩; have := h _ k; have := nearX v x a b; grind
    have f1 := far 1 (s1 _ rfl); have f2 := far (-1) (s2 _ rfl)
    simp only [M, S]; grind
  · have := x_near (v := v) (w := ⟨0, 0, 0⟩) (r := two + 1) (by grind) (by simp only [Ball] at h; grind)
    simp only [Ball, dist] at h
    have a := square_nonneg v.y; have b := square_nonneg v.z
    have u := le_of_sq_le (a := v.x) (b := two) (by grind) (by grind)
    have l := le_of_sq_le (a := -v.x) (b := two) (by grind) (by grind)
    exact ⟨by grind, u⟩
  · have := h ⟨0, 0, 0⟩ (by simp only [Ball, dist]; grind)
    simp only [S] at this; grind
/-- A motion of space that multiplies every distance by `k`; undone by `U`. With `k = 1`, a rigid motion. -/
structure Motion (k : K) (T U : V K → V K) : Prop where
  undo : ∀ v, U (T v) = v
  redo : ∀ v, T (U v) = v
  dist : ∀ v w, Geo.dist (T v) (T w) = k * k * Geo.dist v w
end Geo

#print axioms Geo.vext
#print axioms Geo.glue_far
#print axioms Geo.dist_nonneg
#print axioms Geo.dist_comm
#print axioms Geo.dist_self
#print axioms Geo.dist_glue
#print axioms Geo.dist_step
#print axioms Geo.Represents.refl
#print axioms Geo.Represents.symm
#print axioms Geo.Represents.wider
#print axioms Geo.Represents.trans
#print axioms Geo.Represents.within
#print axioms Geo.represents_iff
#print axioms Geo.Represents.ball
#print axioms Geo.Represents.room_for
#print axioms Geo.root_lt
#print axioms Geo.Represents.apart
#print axioms Geo.two_ne
#print axioms Geo.join_not_enough
#print axioms Geo.x_near
#print axioms Geo.skin_at
#print axioms Geo.skins_not_enough
