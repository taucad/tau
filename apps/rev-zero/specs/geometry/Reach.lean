import Air
/-! Claims about the triangles of any model: a box, a rod, a ball or the wall round a hole is free of material, or full
of it, or holds the whole model. Checked in whole ticks. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## A region -/
/-- Each axis is straight, from `lo` to `hi`, or round about `lo`. No round axis is a box, two a rod, three a ball. -/
structure Zone where
  round : Bool × Bool × Bool
  lo : P
  hi : P
  r : Int
deriving Repr, Inhabited
def Zone.off (z : Zone) (p : V K) : K :=
  let q := p.plus (-1) z.lo.v
  (if z.round.1 then q.x*q.x else 0) + (if z.round.2.1 then q.y*q.y else 0) + (if z.round.2.2 then q.z*q.z else 0)
/-- What lies in it, without its own skin: that may touch. -/
def Zone.inside (z : Zone) (p : V K) : Prop :=
  (z.round.1 = false → (z.lo.x : K) < p.x ∧ p.x < (z.hi.x : K)) ∧ (z.round.2.1 = false → (z.lo.y : K) < p.y ∧ p.y < (z.hi.y : K)) ∧
  (z.round.2.2 = false → (z.lo.z : K) < p.z ∧ p.z < (z.hi.z : K)) ∧ ((z.round.1 || z.round.2.1 || z.round.2.2) = true → z.off p < (z.r : K) * z.r)
/-- With its skin. -/
def Zone.within (z : Zone) (p : V K) : Prop :=
  (z.round.1 = false → (z.lo.x : K) ≤ p.x ∧ p.x ≤ (z.hi.x : K)) ∧ (z.round.2.1 = false → (z.lo.y : K) ≤ p.y ∧ p.y ≤ (z.hi.y : K)) ∧
  (z.round.2.2 = false → (z.lo.z : K) ≤ p.z ∧ p.z ≤ (z.hi.z : K)) ∧ ((z.round.1 || z.round.2.1 || z.round.2.2) = true → z.off p ≤ (z.r : K) * z.r)
/-- What is above zero stays so for a while. -/
theorem stays_up (c k : K) (h : 0 < c) : ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → 0 < c + e * k := by
  obtain ⟨m, hm, f⟩ := stays c k (by grind)
  refine ⟨m, hm, fun e a b => ?_⟩
  have := f e a b
  rcases sg_cases c with ⟨_, s⟩ | ⟨x, _⟩ | ⟨x, _⟩
  · rcases sg_cases (c + e * k) with ⟨y, _⟩ | ⟨_, t⟩ | ⟨_, t⟩
    · exact y
    · rw [s, t] at this; exact absurd this (by decide)
    · rw [s, t] at this; exact absurd this (by decide)
  · grind
  · grind
/-- The side of a plane. -/
def dotV (n p : V K) : K := n.x*p.x + n.y*p.y + n.z*p.z
theorem open_half (n : V K) (k : K) : Open (fun p => k < dotV n p) where
  joined p d a b s h1 h2 := by
    have e : dotV n (p.plus s d) = (1 - s) * dotV n p + s * dotV n (p.plus 1 d) := by simp only [dotV, V.plus]; grind
    have m1 := OrderedRing.mul_nonneg h1 (show 0 ≤ dotV n (p.plus 1 d) - k by grind)
    have m2 := OrderedRing.mul_nonneg (show 0 ≤ 1 - s by grind) (show 0 ≤ dotV n p - k by grind)
    by_cases c : s = 0
    · subst c; grind
    · have := OrderedRing.mul_pos (show 0 < s by grind) (show 0 < dotV n (p.plus 1 d) - k by grind)
      grind
  round p u a := by
    obtain ⟨m, hm, f⟩ := stays_up (dotV n p - k) (dotV n u) (by grind)
    refine ⟨m, hm, fun e h1 h2 => ?_⟩
    have := f e h1 h2
    rw [show dotV n (p.plus e u) = dotV n p + e * dotV n u by simp only [dotV, V.plus]; grind]; grind
/-- Squares of some of the three sides. -/
def sq3 (b : Bool × Bool × Bool) (v : V K) : K :=
  (if b.1 then v.x*v.x else 0) + (if b.2.1 then v.y*v.y else 0) + (if b.2.2 then v.z*v.z else 0)
def mix3 (b : Bool × Bool × Bool) (v w : V K) : K :=
  (if b.1 then v.x*w.x else 0) + (if b.2.1 then v.y*w.y else 0) + (if b.2.2 then v.z*w.z else 0)
theorem sq3_nonneg (b : Bool × Bool × Bool) (v : V K) : 0 ≤ sq3 b v := by
  have := square_nonneg v.x; have := square_nonneg v.y; have := square_nonneg v.z
  unfold sq3; split <;> split <;> split <;> grind
/-- Two directions agree no more than their lengths allow. -/
theorem mix3_le (b : Bool × Bool × Bool) (v w : V K) : mix3 b v w * mix3 b v w ≤ sq3 b v * sq3 b w := by
  have h1 := square_nonneg (v.x*w.y - v.y*w.x); have h2 := square_nonneg (v.y*w.z - v.z*w.y); have h3 := square_nonneg (v.z*w.x - v.x*w.z)
  obtain ⟨b1, b2, b3⟩ := b
  unfold sq3 mix3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false] <;> grind
theorem open_round (b : Bool × Bool × Bool) (c : V K) (r : K) : Open (fun p => sq3 b (p.plus (-1) c) < r) where
  joined p d a a' s h1 h2 := by
    have e : (1 - s) * sq3 b (p.plus (-1) c) + s * sq3 b ((p.plus 1 d).plus (-1) c) - sq3 b ((p.plus s d).plus (-1) c) = s * (1 - s) * sq3 b d := by
      obtain ⟨b1, b2, b3⟩ := b
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
    have m1 := OrderedRing.mul_nonneg h1 (show 0 ≤ r - sq3 b ((p.plus 1 d).plus (-1) c) by grind)
    have m2 := OrderedRing.mul_nonneg (show 0 ≤ 1 - s by grind) (show 0 ≤ r - sq3 b (p.plus (-1) c) by grind)
    have m3 := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg h1 (show 0 ≤ 1 - s by grind)) (sq3_nonneg b d)
    by_cases k : s = 0
    · subst k; grind
    · have := OrderedRing.mul_pos (show 0 < s by grind) (show 0 < r - sq3 b ((p.plus 1 d).plus (-1) c) by grind)
      grind
  round p u a := by
    obtain ⟨m, hm, f⟩ := stays_up (r - sq3 b (p.plus (-1) c)) (-(2 * mix3 b (p.plus (-1) c) u + sq3 b u)) (by grind)
    have one := OrderedRing.zero_lt_one (R := K)
    have go : ∀ e, 0 < e → e < m → e < 1 → sq3 b ((p.plus e u).plus (-1) c) < r := by
      intro e h1 h2 h3
      have := f e h1 h2
      have g : sq3 b ((p.plus e u).plus (-1) c) = sq3 b (p.plus (-1) c) + e * (2 * mix3 b (p.plus (-1) c) u) + e * e * sq3 b u := by
        obtain ⟨b1, b2, b3⟩ := b
        unfold sq3 mix3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
      have := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg (show 0 ≤ e by grind) (show 0 ≤ 1 - e by grind)) (sq3_nonneg b u)
      grind
    by_cases k : m ≤ 1
    · exact ⟨m, hm, fun e h1 h2 => go e h1 h2 (by grind)⟩
    · exact ⟨1, one, fun e h1 h2 => go e h1 (by grind) h2⟩
theorem Open.given {R : V K → Prop} (c : Prop) (r : Open R) : Open (fun p => c → R p) where
  joined p d a b s h1 h2 k := r.joined p d (a k) (b k) s h1 h2
  round p u a := by
    by_cases k : c
    · obtain ⟨m, hm, f⟩ := r.round p u (a k)
      exact ⟨m, hm, fun e h1 h2 _ => f e h1 h2⟩
    · exact ⟨1, OrderedRing.zero_lt_one, fun _ _ _ x => absurd x k⟩
theorem Open.same {R S : V K → Prop} (r : Open R) (h : ∀ p, S p ↔ R p) : Open S := by
  have : S = R := funext fun p => propext (h p)
  rw [this]; exact r
theorem Zone.off_eq (z : Zone) (p : V K) : z.off p = sq3 z.round (p.plus (-1) z.lo.v) := rfl
theorem Zone.open (z : Zone) : Open (z.inside : V K → Prop) := by
  have ax : ∀ n : V K, ∀ a b : K, Open (fun p : V K => a < dotV n p ∧ -b < dotV (V.plus ⟨0, 0, 0⟩ (-1) n) p) := fun n a b => (open_half n a).both (open_half _ (-b))
  refine (((ax ⟨1, 0, 0⟩ z.lo.x z.hi.x).given (z.round.1 = false)).both (((ax ⟨0, 1, 0⟩ z.lo.y z.hi.y).given (z.round.2.1 = false)).both
    (((ax ⟨0, 0, 1⟩ z.lo.z z.hi.z).given (z.round.2.2 = false)).both
      ((open_round z.round z.lo.v ((z.r : K) * z.r)).given ((z.round.1 || z.round.2.1 || z.round.2.2) = true))))).same fun p => ?_
  unfold Zone.inside
  rw [Zone.off_eq]
  have e : ∀ x y a b : K, x = a → y = -a → ∀ l : K, ((l < a ∧ a < b) ↔ (l < x ∧ -b < y)) := by intro x y a b h1 h2 l; subst h1; subst h2; grind
  rw [e (dotV ⟨1, 0, 0⟩ p) (dotV (V.plus ⟨0, 0, 0⟩ (-1) ⟨1, 0, 0⟩) p) p.x _ (by simp only [dotV]; grind) (by simp only [dotV, V.plus]; grind),
    e (dotV ⟨0, 1, 0⟩ p) (dotV (V.plus ⟨0, 0, 0⟩ (-1) ⟨0, 1, 0⟩) p) p.y _ (by simp only [dotV]; grind) (by simp only [dotV, V.plus]; grind),
    e (dotV ⟨0, 0, 1⟩ p) (dotV (V.plus ⟨0, 0, 0⟩ (-1) ⟨0, 0, 1⟩) p) p.z _ (by simp only [dotV]; grind) (by simp only [dotV, V.plus]; grind)]

/-! ## No triangle enters -/
/-- How far along `n` the region reaches at most, but for its round part. -/
def Zone.reach (z : Zone) (n : P) : Int :=
  (if z.round.1 then n.x*z.lo.x else max (n.x*z.lo.x) (n.x*z.hi.x)) + (if z.round.2.1 then n.y*z.lo.y else max (n.y*z.lo.y) (n.y*z.hi.y))
  + (if z.round.2.2 then n.z*z.lo.z else max (n.z*z.lo.z) (n.z*z.hi.z))
def P.dot (n p : P) : Int := n.x*p.x + n.y*p.y + n.z*p.z
def sq3P (b : Bool × Bool × Bool) (v : P) : Int :=
  (if b.1 then v.x*v.x else 0) + (if b.2.1 then v.y*v.y else 0) + (if b.2.2 then v.z*v.z else 0)
/-- The corner `a` is not on the region's side of a plane across `n`. -/
def Zone.beyond (z : Zone) (n a : P) : Bool :=
  let m := n.dot a - z.reach n
  decide (0 ≤ m) && decide (z.r*z.r * sq3P z.round n ≤ m*m)
/-- A plane parts the region from the triangle. -/
def Zone.parted (z : Zone) (n a b c : P) : Bool := n != ⟨0, 0, 0⟩ && z.beyond n a && z.beyond n b && z.beyond n c
theorem dot_v (n p : P) : dotV (n.v : V K) p.v = (n.dot p : K) := by simp only [dotV, P.dot, P.v, cast_add, cast_mul]
theorem sq3_v (b : Bool × Bool × Bool) (n : P) : sq3 b (n.v : V K) = (sq3P b n : K) := by
  obtain ⟨b1, b2, b3⟩ := b
  unfold sq3 sq3P; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, P.v, cast_add, cast_mul, cast_zero]
theorem cast_lt {a b : Int} (h : a < b) : (a : K) < (b : K) := by
  have := cast_le (K := K) (show a + 1 ≤ b by omega); rw [cast_add, cast_one] at this
  have := OrderedRing.zero_lt_one (R := K); grind
/-- One straight axis: no point between the ends goes further along `n` than one of the ends. -/
theorem straight (n l h : Int) (x : K) (a : (l : K) < x) (b : x < (h : K)) :
    (n : K) * x ≤ ((max (n*l) (n*h) : Int) : K) ∧ (n ≠ 0 → (n : K) * x < ((max (n*l) (n*h) : Int) : K)) := by
  have m1 := cast_le (K := K) (show n*l ≤ max (n*l) (n*h) by omega)
  have m2 := cast_le (K := K) (show n*h ≤ max (n*l) (n*h) by omega)
  rw [cast_mul] at m1 m2
  rcases Int.lt_trichotomy n 0 with c | c | c
  · have c' := cast_lt (K := K) c; rw [cast_zero] at c'
    have := OrderedRing.mul_pos (show 0 < -(n : K) by grind) (show 0 < x - l by grind)
    exact ⟨by grind, fun _ => by grind⟩
  · subst c; rw [cast_zero] at m1 ⊢; exact ⟨by grind, fun k => absurd rfl k⟩
  · have c' := cast_lt (K := K) c; rw [cast_zero] at c'
    have := OrderedRing.mul_pos c' (show 0 < (h : K) - x by grind)
    exact ⟨by grind, fun _ => by grind⟩
/-- What a plane parts from a corner lies wholly on the other side. -/
theorem beyond_sound (z : Zone) (n a : P) (hn : n ≠ ⟨0, 0, 0⟩) (h : z.beyond n a = true) (p : V K) (hp : z.inside p) :
    dotV n.v p < dotV n.v (a.v : V K) := by
  simp only [Zone.beyond, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨h1, h2⟩ := h
  have k1 := cast_le (K := K) h1; have k2 := cast_le (K := K) h2
  rw [cast_zero] at k1; simp only [cast_mul] at k2; rw [cast_sub] at k1 k2; rw [← sq3_v] at k2; rw [← dot_v] at k1 k2
  obtain ⟨sx, sy, sz, sr⟩ := hp
  -- `n · p` is the straight part and the round part.
  have parts : ∃ s : K, dotV n.v p = s + mix3 z.round n.v (p.plus (-1) z.lo.v) ∧ s ≤ (z.reach n : K) ∧
      ((z.round.1 = false ∧ n.x ≠ 0) ∨ (z.round.2.1 = false ∧ n.y ≠ 0) ∨ (z.round.2.2 = false ∧ n.z ≠ 0) → s < (z.reach n : K)) := by
    have piece : ∀ (b : Bool) (m l h : Int) (x : K), (b = false → (l : K) < x ∧ x < (h : K)) → ∃ s : K,
        (m : K) * x = s + (if b then (m : K) * (x + -1 * l) else 0) ∧ s ≤ ((if b then m*l else max (m*l) (m*h) : Int) : K) ∧
        (b = false ∧ m ≠ 0 → s < ((if b then m*l else max (m*l) (m*h) : Int) : K)) := by
      intro b m l h x k
      cases b
      · obtain ⟨k1, k2⟩ := k rfl
        have := straight m l h x k1 k2
        exact ⟨(m : K) * x, by simp only [Bool.false_eq_true, ite_false]; grind, this.1, fun c => this.2 c.2⟩
      · refine ⟨(m : K) * l, by simp only [ite_true]; grind, by simp only [ite_true, cast_mul]; grind, fun c => absurd c.1 (by decide)⟩
    obtain ⟨a1, b1, c1, d1⟩ := piece z.round.1 n.x z.lo.x z.hi.x p.x sx
    obtain ⟨a2, b2, c2, d2⟩ := piece z.round.2.1 n.y z.lo.y z.hi.y p.y sy
    obtain ⟨a3, b3, c3, d3⟩ := piece z.round.2.2 n.z z.lo.z z.hi.z p.z sz
    refine ⟨a1 + a2 + a3, ?_, ?_, ?_⟩
    · simp only [dotV, mix3, P.v, V.plus]; rw [b1, b2, b3]; grind
    · simp only [Zone.reach, cast_add]; grind
    · simp only [Zone.reach, cast_add]; intro k
      rcases k with k | k | k
      · have := d1 k; grind
      · have := d2 k; grind
      · have := d3 k; grind
  obtain ⟨s, e, le, lt⟩ := parts
  have cs := mix3_le z.round (n.v : V K) (p.plus (-1) z.lo.v)
  by_cases some : (z.round.1 = true ∧ n.x ≠ 0) ∨ (z.round.2.1 = true ∧ n.y ≠ 0) ∨ (z.round.2.2 = true ∧ n.z ≠ 0)
  · have any : (z.round.1 || z.round.2.1 || z.round.2.2) = true := by
      rcases some with k | k | k <;> rw [k.1] <;> simp
    have q := sr any
    rw [Zone.off_eq] at q
    have pos : 0 < sq3 z.round (n.v : V K) := by
      have sq : ∀ i : Int, i ≠ 0 → 0 < (i : K) * i := by
        intro i hi
        have : 0 < i * i := by rcases Int.lt_or_lt_of_ne hi with c | c; exact Int.mul_pos_of_neg_of_neg c c; exact Int.mul_pos c c
        have := cast_lt (K := K) this; rwa [cast_zero, cast_mul] at this
      have h1 := square_nonneg (n.x : K); have h2 := square_nonneg (n.y : K); have h3 := square_nonneg (n.z : K)
      unfold sq3
      rcases some with k | k | k
      · have := sq _ k.2; rw [k.1]; simp only [P.v, ite_true]; split <;> split <;> grind
      · have := sq _ k.2; rw [k.1]; simp only [P.v, ite_true]; split <;> split <;> grind
      · have := sq _ k.2; rw [k.1]; simp only [P.v, ite_true]; split <;> split <;> grind
    have := OrderedRing.mul_pos pos (show 0 < (z.r : K) * z.r - sq3 z.round (p.plus (-1) z.lo.v) by grind)
    generalize mix3 z.round (n.v : V K) (p.plus (-1) z.lo.v) = u at *
    generalize sq3 z.round (n.v : V K) = w at *; generalize sq3 z.round (p.plus (-1) z.lo.v) = w' at *
    have low : u < dotV n.v (a.v : V K) - (z.reach n : K) := by
      refine Classical.byContradiction fun c => ?_
      have := sq_le k1 (show dotV n.v (a.v : V K) - (z.reach n : K) ≤ u by grind)
      grind
    grind
  · have zero : mix3 z.round (n.v : V K) (p.plus (-1) z.lo.v) = 0 := by
      have o : ∀ (b : Bool) (i : Int) (x : K), ¬ (b = true ∧ i ≠ 0) → (if b then (i : K) * x else 0) = 0 := by
        intro b i x c; cases b
        · rfl
        · have : i = 0 := Classical.byContradiction fun k => c ⟨rfl, k⟩
          subst this; simp only [ite_true, cast_zero]; grind
      unfold mix3; simp only [P.v]
      rw [o _ _ _ fun k => some (.inl k), o _ _ _ fun k => some (.inr (.inl k)), o _ _ _ fun k => some (.inr (.inr k))]; grind
    have st : s < (z.reach n : K) := lt <| by
      have : n.x ≠ 0 ∨ n.y ≠ 0 ∨ n.z ≠ 0 := by
        refine Classical.byContradiction fun c => hn ?_
        obtain ⟨x, y, w⟩ := n; simp only [P.mk.injEq]; simp only at c; omega
      have f : ∀ b : Bool, b = false ∨ b = true := by decide
      rcases this with k | k | k
      · exact .inl ⟨(f _).resolve_right fun c => some (.inl ⟨c, k⟩), k⟩
      · exact .inr (.inl ⟨(f _).resolve_right fun c => some (.inr (.inl ⟨c, k⟩)), k⟩)
      · exact .inr (.inr ⟨(f _).resolve_right fun c => some (.inr (.inr ⟨c, k⟩)), k⟩)
    grind
/-- What is so for the corners of a triangle is so for all of it. -/
theorem face_beyond (n : V K) (k : K) (a b c : P) (p : V K) (f : onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p)
    (ha : k ≤ dotV n a.v) (hb : k ≤ dotV n b.v) (hc : k ≤ dotV n c.v) : k ≤ dotV n p := by
  obtain ⟨s, t, u, h1, h2, h3, h4, e⟩ := f
  have m1 := OrderedRing.mul_nonneg h1 (show 0 ≤ dotV n a.v - k by grind)
  have m2 := OrderedRing.mul_nonneg h2 (show 0 ≤ dotV n b.v - k by grind)
  have m3 := OrderedRing.mul_nonneg h3 (show 0 ≤ dotV n c.v - k by grind)
  have : dotV n p - k = s * (dotV n a.v - k) + t * (dotV n b.v - k) + u * (dotV n c.v - k) := by
    subst e; simp only [dotV, P.from, P.v]
    have : u = 1 - s - t := by grind
    subst this; grind
  grind
/-- A point that all corners are beyond is on no triangle of them. -/
theorem face_side (n : V K) (a b c : P) (p : V K) (k1 : dotV n p < dotV n a.v) (k2 : dotV n p < dotV n b.v) (k3 : dotV n p < dotV n c.v) :
    ¬ onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p := by
  intro f
  by_cases c1 : dotV n (a.v : V K) ≤ dotV n (b.v : V K)
  · by_cases c2 : dotV n (a.v : V K) ≤ dotV n (c.v : V K)
    · have := face_beyond n (dotV n (a.v : V K)) a b c p f (by grind) c1 c2; grind
    · have := face_beyond n (dotV n (c.v : V K)) a b c p f (by grind) (by grind) (by grind); grind
  · by_cases c2 : dotV n (b.v : V K) ≤ dotV n (c.v : V K)
    · have := face_beyond n (dotV n (b.v : V K)) a b c p f (by grind) (by grind) (by grind); grind
    · have := face_beyond n (dotV n (c.v : V K)) a b c p f (by grind) (by grind) (by grind); grind
theorem parted_sound (z : Zone) (n a b c : P) (h : z.parted n a b c = true) (p : V K) (hp : z.inside p) :
    ¬ onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p := by
  simp only [Zone.parted, Bool.and_eq_true, bne_iff_ne] at h
  obtain ⟨⟨⟨h0, h1⟩, h2⟩, h3⟩ := h
  exact face_side n.v a b c p (beyond_sound z n a h0 h1 p hp) (beyond_sound z n b h0 h2 p hp) (beyond_sound z n c h0 h3 p hp)

/-! ## Free or full -/
/-- For each triangle a plane that parts it from the region. -/
def Mesh.clear (m : Mesh) (z : Zone) (planes : List P) : Bool :=
  decide (m.faces.length ≤ planes.length) && (m.faces.zip planes).all fun f => z.parted f.2 (m.corner f.1.1) (m.corner f.1.2.1) (m.corner f.1.2.2)
theorem zipped {A B : Type} (l : List A) (r : List B) (h : l.length ≤ r.length) (a : A) (ha : a ∈ l) : ∃ b, (a, b) ∈ l.zip r := by
  induction l generalizing r with
  | nil => exact absurd ha List.not_mem_nil
  | cons x l ih =>
    cases r with
    | nil => simp at h
    | cons y r =>
      rcases List.mem_cons.1 ha with rfl | ha
      · exact ⟨y, List.mem_cons_self⟩
      · obtain ⟨b, hb⟩ := ih r (by simpa using h) ha
        exact ⟨b, List.mem_cons_of_mem _ hb⟩
theorem clear_sound (m : Mesh) (z : Zone) (planes : List P) (h : m.clear z planes = true) (p : V K) (hp : z.inside p) : ¬ m.skin p := by
  simp only [Mesh.clear, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true] at h
  intro ⟨f, hf, on⟩
  obtain ⟨n, hn⟩ := zipped _ _ h.1 f hf
  exact parted_sound z n (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (h.2 (f, n) hn) p hp on
def sideAt (r : Bool) (l x h : Int) : Bool := r || (decide (l < x) && decide (x < h))
def Zone.holds (z : Zone) (p : P) : Bool :=
  sideAt z.round.1 z.lo.x p.x z.hi.x && sideAt z.round.2.1 z.lo.y p.y z.hi.y && sideAt z.round.2.2 z.lo.z p.z z.hi.z
  && (!(z.round.1 || z.round.2.1 || z.round.2.2) || decide (sq3P z.round (p.sub z.lo) < z.r*z.r))
theorem sub_v (a b : P) : (a.v : V K).plus (-1) b.v = (a.sub b).v := by
  simp only [V.plus, P.v, P.sub, cast_sub]; congr 1 <;> grind
theorem holds_sound (z : Zone) (p : P) (h : z.holds p = true) : z.inside (p.v : V K) := by
  simp only [Zone.holds, sideAt, Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
  refine ⟨fun k => ?_, fun k => ?_, fun k => ?_, fun k => ?_⟩
  · rw [k] at h1; have := h1.resolve_left (by decide); exact ⟨cast_lt this.1, cast_lt this.2⟩
  · rw [k] at h2; have := h2.resolve_left (by decide); exact ⟨cast_lt this.1, cast_lt this.2⟩
  · rw [k] at h3; have := h3.resolve_left (by decide); exact ⟨cast_lt this.1, cast_lt this.2⟩
  · rw [k] at h4; have := cast_lt (K := K) (h4.resolve_left (by decide))
    rw [Zone.off_eq, sub_v, sq3_v]; rwa [cast_mul] at this
/-- One point of the region with a ray, and planes that keep every triangle out: nothing in the region is material. -/
def Mesh.freeAt (m : Mesh) (z : Zone) (planes : List P) (w d : P) : Bool :=
  m.closed && m.clear z planes && z.holds w && m.fairAt d w && decide (m.windsAt d w ≤ 0)
def Mesh.fullAt (m : Mesh) (z : Zone) (planes : List P) (w d : P) : Bool :=
  m.closed && m.clear z planes && z.holds w && m.fairAt d w && decide (0 < m.windsAt d w)
/-- **What passes as free holds no material.** -/
theorem free_sound (m : Mesh) (z : Zone) (planes : List P) (w d : P) (h : m.freeAt z planes w d = true) (p : V K) (hp : z.inside p) :
    ¬ m.solid p := by
  simp only [Mesh.freeAt, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩ := h
  exact air m h1 z.inside z.open (clear_sound m z planes h2) w.v d.v (holds_sound z w h3) (fair_at m d w h4) (by rw [winds_at]; exact h5) p hp
/-- **What passes as full is nothing but material.** -/
theorem full_sound (m : Mesh) (z : Zone) (planes : List P) (w d : P) (h : m.fullAt z planes w d = true) (p : V K) (hp : z.inside p) : m.solid p := by
  simp only [Mesh.fullAt, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩ := h
  exact full m h1 z.inside z.open (clear_sound m z planes h2) w.v d.v (holds_sound z w h3) (fair_at m d w h4) (by rw [winds_at]; exact h5) p hp
/-- **What is refused as free holds material.** -/
theorem not_free (m : Mesh) (z : Zone) (w d : P) (h : (z.holds w && m.fairAt d w && decide (0 < m.windsAt d w)) = true) :
    z.inside (w.v : V K) ∧ m.solid (w.v : V K) := by
  simp only [Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨holds_sound z w h.1.1, solid_at m d w h.1.2 h.2⟩
/-- **What is refused as full holds air**: a small region of it, all round a point, is free. -/
theorem not_full (m : Mesh) (z small : Zone) (planes : List P) (w d : P) (h : (z.holds w && m.freeAt small planes w d) = true) :
    z.inside (w.v : V K) ∧ ¬ m.solid (w.v : V K) := by
  simp only [Bool.and_eq_true] at h
  refine ⟨holds_sound z w h.1, free_sound m small planes w d h.2 _ (holds_sound small w ?_)⟩
  have := h.2; simp only [Mesh.freeAt, Bool.and_eq_true] at this; exact this.1.1.2

/-! ## The whole model within a region -/
def sideIn (r : Bool) (l x h : Int) : Bool := r || (decide (l ≤ x) && decide (x ≤ h))
def Zone.has (z : Zone) (p : P) : Bool :=
  sideIn z.round.1 z.lo.x p.x z.hi.x && sideIn z.round.2.1 z.lo.y p.y z.hi.y && sideIn z.round.2.2 z.lo.z p.z z.hi.z
  && (!(z.round.1 || z.round.2.1 || z.round.2.2) || decide (sq3P z.round (p.sub z.lo) ≤ z.r*z.r))
theorem has_sound (z : Zone) (p : P) (h : z.has p = true) : z.within (p.v : V K) := by
  simp only [Zone.has, sideIn, Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
  refine ⟨fun k => ?_, fun k => ?_, fun k => ?_, fun k => ?_⟩
  · rw [k] at h1; have := h1.resolve_left (by decide); exact ⟨cast_le this.1, cast_le this.2⟩
  · rw [k] at h2; have := h2.resolve_left (by decide); exact ⟨cast_le this.1, cast_le this.2⟩
  · rw [k] at h3; have := h3.resolve_left (by decide); exact ⟨cast_le this.1, cast_le this.2⟩
  · rw [k] at h4; have := cast_le (K := K) (h4.resolve_left (by decide))
    rw [Zone.off_eq, sub_v, sq3_v]; rwa [cast_mul] at this
/-- The round part of a direction alone. -/
def onlyRound (b : Bool × Bool × Bool) (v : V K) : V K := ⟨if b.1 then v.x else 0, if b.2.1 then v.y else 0, if b.2.2 then v.z else 0⟩
theorem only_dot (b : Bool × Bool × Bool) (v p c : V K) : dotV (onlyRound b v) p = dotV (onlyRound b v) c + mix3 b v (p.plus (-1) c) := by
  obtain ⟨b1, b2, b3⟩ := b
  unfold dotV onlyRound mix3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
theorem mix3_self (b : Bool × Bool × Bool) (v : V K) : mix3 b v v = sq3 b v := rfl
/-- From a point outside there is a direction in which the whole region lies behind it. -/
theorem outside_way (z : Zone) (x : V K) (h : ¬ z.within x) : ∃ n : V K, ∀ q, z.within q → dotV n q < dotV n x := by
  have ax : ∀ n : V K, ∀ l h : K, (∀ q, z.within q → l ≤ dotV n q ∧ dotV n q ≤ h) → ¬ (l ≤ dotV n x ∧ dotV n x ≤ h) →
      ∃ n : V K, ∀ q, z.within q → dotV n q < dotV n x := by
    intro n l h all c
    by_cases k : l ≤ dotV n x
    · exact ⟨n, fun q hq => by have := all q hq; grind⟩
    · refine ⟨(⟨0, 0, 0⟩ : V K).plus (-1) n, fun q hq => ?_⟩
      have := all q hq
      have e : ∀ q : V K, dotV ((⟨0, 0, 0⟩ : V K).plus (-1) n) q = - dotV n q := by intro q; simp only [dotV, V.plus]; grind
      rw [e, e]; grind
  have ex : ∀ q : V K, dotV ⟨1, 0, 0⟩ q = q.x := by intro q; simp only [dotV]; grind
  have ey : ∀ q : V K, dotV ⟨0, 1, 0⟩ q = q.y := by intro q; simp only [dotV]; grind
  have ez : ∀ q : V K, dotV ⟨0, 0, 1⟩ q = q.z := by intro q; simp only [dotV]; grind
  refine Classical.byContradiction fun none => h ⟨fun k => ?_, fun k => ?_, fun k => ?_, fun k => ?_⟩
  · refine Classical.byContradiction fun c => none (ax ⟨1, 0, 0⟩ z.lo.x z.hi.x (fun q hq => ?_) ?_)
    · rw [ex]; exact hq.1 k
    · rw [ex]; exact c
  · refine Classical.byContradiction fun c => none (ax ⟨0, 1, 0⟩ z.lo.y z.hi.y (fun q hq => ?_) ?_)
    · rw [ey]; exact hq.2.1 k
    · rw [ey]; exact c
  · refine Classical.byContradiction fun c => none (ax ⟨0, 0, 1⟩ z.lo.z z.hi.z (fun q hq => ?_) ?_)
    · rw [ez]; exact hq.2.2.1 k
    · rw [ez]; exact c
  · refine Classical.byContradiction fun c => none ⟨onlyRound z.round (x.plus (-1) z.lo.v), fun q hq => ?_⟩
    have q1 := hq.2.2.2 k
    rw [Zone.off_eq] at c q1
    rw [only_dot _ _ q z.lo.v, only_dot _ _ x z.lo.v, mix3_self]
    have cs := mix3_le z.round (x.plus (-1) z.lo.v) (q.plus (-1) z.lo.v)
    have w0 := sq3_nonneg z.round (q.plus (-1) z.lo.v)
    generalize mix3 z.round (x.plus (-1) z.lo.v) (q.plus (-1) z.lo.v) = u at *
    generalize sq3 z.round (x.plus (-1) z.lo.v) = w at *; generalize sq3 z.round (q.plus (-1) z.lo.v) = w' at *
    have big : w' < w := by grind
    have := OrderedRing.mul_pos (show 0 < w by grind) (show 0 < w - w' by grind)
    have : u < w := by
      refine Classical.byContradiction fun c => ?_
      have := sq_le (show 0 ≤ w by grind) (show w ≤ u by grind)
      grind
    grind
/-- A ray that meets a triangle goes to the side on which its corners are. -/
theorem ahead (n d a b c : V K) (h : crosses d a b c ≠ 0) (ha : dotV n a < 0) (hb : dotV n b < 0) (hc : dotV n c < 0) : dotV n d < 0 := by
  have e : detV a b c * dotV n d = detV d b c * dotV n a + detV d c a * dotV n b + detV d a b * dotV n c := by simp only [detV, dotV]; grind
  unfold crosses at h
  generalize detV d a b = x at *; generalize detV d b c = y at *; generalize detV d c a = z at *; generalize detV a b c = w at *
  by_cases k : 0 < x ∧ 0 < y ∧ 0 < z ∧ 0 < w
  · have m1 := mul_neg_pos ha k.2.1; have m2 := mul_neg_pos hb k.2.2.1; have m3 := mul_neg_pos hc k.1
    refine Classical.byContradiction fun g => ?_
    have := OrderedRing.mul_nonneg (show 0 ≤ w by grind) (show 0 ≤ dotV n d by grind)
    grind
  · rw [ite_eq_right k] at h
    by_cases k' : x < 0 ∧ y < 0 ∧ z < 0 ∧ w < 0
    · have m1 := OrderedRing.mul_pos (show 0 < - dotV n a by grind) (show 0 < -y by grind)
      have m2 := OrderedRing.mul_pos (show 0 < - dotV n b by grind) (show 0 < -z by grind)
      have m3 := OrderedRing.mul_pos (show 0 < - dotV n c by grind) (show 0 < -x by grind)
      refine Classical.byContradiction fun g => ?_
      have := OrderedRing.mul_nonneg (show 0 ≤ -w by grind) (show 0 ≤ dotV n d by grind)
      grind
    · rw [ite_eq_right k'] at h; exact absurd rfl h
theorem some_crosses (m : Mesh) (d p : V K) (h : 0 < m.winds d p) :
    ∃ f ∈ m.faces, crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p) ≠ 0 := by
  refine Classical.byContradiction fun c => ?_
  have : ∀ l : List (Nat × Nat × Nat), (∀ f ∈ l, f ∈ m.faces) →
      sumOf (fun f => crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) l = 0 := by
    intro l; induction l with
    | nil => intro _; rfl
    | cons f l ih =>
      intro s
      have z : crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p) = 0 :=
        Classical.byContradiction fun k => c ⟨f, s f List.mem_cons_self, k⟩
      simp only [sumOf]; rw [z, ih fun x k => s x (List.mem_cons_of_mem _ k)]; rfl
  have := this m.faces fun _ k => k
  unfold Mesh.winds at h; omega
def Mesh.withinAt (m : Mesh) (z : Zone) : Bool :=
  m.closed && m.faces.all fun f => z.has (m.corner f.1) && z.has (m.corner f.2.1) && z.has (m.corner f.2.2)
/-- Before some plane is a region without dents, and so it is before several. -/
theorem open_before (n : V K) (l : List P) : Open (fun q => ∀ a ∈ l, dotV n (a.v : V K) < dotV n q) := by
  induction l with
  | nil => exact ⟨fun _ _ _ _ _ _ _ a h => absurd h List.not_mem_nil, fun _ _ _ => ⟨1, OrderedRing.zero_lt_one, fun _ _ _ a h => absurd h List.not_mem_nil⟩⟩
  | cons a l ih =>
    refine ((open_half n (dotV n (a.v : V K))).both ih).same fun q => ⟨fun h => ⟨h a List.mem_cons_self, fun b hb => h b (List.mem_cons_of_mem _ hb)⟩, fun h b hb => ?_⟩
    rcases List.mem_cons.1 hb with rfl | hb
    · exact h.1
    · exact h.2 b hb
/-- **When the corners are within a region, all of the solid is.** -/
theorem within_sound (m : Mesh) (z : Zone) (h : m.withinAt z = true) (p : V K) (hp : m.solid p) : z.within p := by
  simp only [Mesh.withinAt, Bool.and_eq_true, List.all_eq_true] at h
  refine Classical.byContradiction fun c => ?_
  obtain ⟨n, hn⟩ := outside_way z p c
  let l := m.faces.flatMap fun f => [m.corner f.1, m.corner f.2.1, m.corner f.2.2]
  have used : ∀ f ∈ m.faces, m.corner f.1 ∈ l ∧ m.corner f.2.1 ∈ l ∧ m.corner f.2.2 ∈ l := fun f hf =>
    ⟨List.mem_flatMap.2 ⟨f, hf, by simp⟩, List.mem_flatMap.2 ⟨f, hf, by simp⟩, List.mem_flatMap.2 ⟨f, hf, by simp⟩⟩
  obtain ⟨q, hq, s⟩ := hp _ (open_before n l) fun a ha => by
    obtain ⟨f, hf, e⟩ := List.mem_flatMap.1 ha
    obtain ⟨⟨h1, h2⟩, h3⟩ := h.2 f hf
    simp only [List.mem_cons, List.not_mem_nil, or_false] at e
    rcases e with rfl | rfl | rfl
    · exact hn _ (has_sound z _ h1)
    · exact hn _ (has_sound z _ h2)
    · exact hn _ (has_sound z _ h3)
  have rel : ∀ a : P, a ∈ l → dotV n (a.from q) < 0 := by
    intro a ha
    have := hq a ha
    rw [show dotV n (a.from q) = dotV n a.v - dotV n q by simp only [dotV, P.from, P.v]; grind]; grind
  rcases s with ⟨f, hf, on⟩ | ⟨d, fd, w⟩
  · obtain ⟨h1, h2, h3⟩ := used f hf
    have e : ∀ q : V K, dotV ((⟨0, 0, 0⟩ : V K).plus (-1) n) q = - dotV n q := by intro q; simp only [dotV, V.plus]; grind
    refine face_side ((⟨0, 0, 0⟩ : V K).plus (-1) n) _ _ _ q ?_ ?_ ?_ on
    · rw [e, e]; have := hq _ h1; grind
    · rw [e, e]; have := hq _ h2; grind
    · rw [e, e]; have := hq _ h3; grind
  · have fe : m.fair ((⟨0, 0, 0⟩ : V K).plus (-1) d) q := by
      intro f hf
      obtain ⟨a1, a2, a3, a4⟩ := fd f hf
      have e : ∀ a b : V K, detV ((⟨0, 0, 0⟩ : V K).plus (-1) d) a b = - detV d a b := by intro a b; simp only [detV, V.plus]; grind
      unfold fairFace; rw [e, e, e]
      refine ⟨by grind, by grind, by grind, fun z => ?_⟩
      have := a4 z; exact ⟨fun k => this.2 (by grind), fun k => this.1 (by grind)⟩
    have w' := w; rw [winds_any m h.1 d _ q fd fe] at w'
    obtain ⟨f, hf, k⟩ := some_crosses m _ q w; obtain ⟨g, hg, l⟩ := some_crosses m _ q w'
    obtain ⟨h1, h2, h3⟩ := used f hf; obtain ⟨g1, g2, g3⟩ := used g hg
    have k1 := ahead n _ _ _ _ k (rel _ h1) (rel _ h2) (rel _ h3)
    have k2 := ahead n _ _ _ _ l (rel _ g1) (rel _ g2) (rel _ g3)
    rw [show dotV n ((⟨0, 0, 0⟩ : V K).plus (-1) d) = - dotV n d by simp only [dotV, V.plus]; grind] at k2
    grind
/-- **What is refused as within has a corner outside.** -/
theorem not_within (m : Mesh) (z : Zone) (f : Nat × Nat × Nat) (hf : f ∈ m.faces) (h : z.has (m.corner f.1) = false) :
    ¬ z.within ((m.corner f.1).v : V K) ∧ m.solid ((m.corner f.1).v : V K) := by
  constructor
  · intro ⟨a, b, c, d⟩
    have back : ∀ x y : Int, (x : K) ≤ y → x ≤ y := fun x y k => Classical.byContradiction fun n => by have := cast_lt (K := K) (show y < x by omega); grind
    have side : ∀ (r : Bool) (l x h : Int), (r = false → (l : K) ≤ x ∧ (x : K) ≤ h) → sideIn r l x h = true := by
      intro r l x h k; cases r
      · have := k rfl; simp only [sideIn, Bool.false_or, Bool.and_eq_true, decide_eq_true_eq]; exact ⟨back _ _ this.1, back _ _ this.2⟩
      · rfl
    have e : z.has (m.corner f.1) = true := by
      simp only [Zone.has, Bool.and_eq_true, Bool.or_eq_true]
      refine ⟨⟨⟨side _ _ _ _ a, side _ _ _ _ b⟩, side _ _ _ _ c⟩, ?_⟩
      cases k : (z.round.1 || z.round.2.1 || z.round.2.2)
      · exact .inl rfl
      · have := d k; rw [Zone.off_eq, sub_v, sq3_v, ← cast_mul] at this
        exact .inr (decide_eq_true (back _ _ this))
    rw [h] at e; exact absurd e (by decide)
  · refine counted_solid m _ (.inl ⟨f, hf, 1, 0, 0, by have := OrderedRing.zero_lt_one (R := K); grind, by grind, by grind, by grind, ?_⟩)
    simp only [P.v, P.from]; congr 1 <;> grind
end Geo
#print axioms Geo.stays_up
#print axioms Geo.open_half
#print axioms Geo.sq3_nonneg
#print axioms Geo.mix3_le
#print axioms Geo.open_round
#print axioms Geo.Open.given
#print axioms Geo.Open.same
#print axioms Geo.Zone.off_eq
#print axioms Geo.Zone.open
#print axioms Geo.dot_v
#print axioms Geo.sq3_v
#print axioms Geo.cast_lt
#print axioms Geo.straight
#print axioms Geo.beyond_sound
#print axioms Geo.face_beyond
#print axioms Geo.face_side
#print axioms Geo.parted_sound
#print axioms Geo.zipped
#print axioms Geo.clear_sound
#print axioms Geo.sub_v
#print axioms Geo.holds_sound
#print axioms Geo.free_sound
#print axioms Geo.full_sound
#print axioms Geo.not_free
#print axioms Geo.not_full
#print axioms Geo.has_sound
#print axioms Geo.only_dot
#print axioms Geo.mix3_self
#print axioms Geo.outside_way
#print axioms Geo.ahead
#print axioms Geo.some_crosses
#print axioms Geo.open_before
#print axioms Geo.within_sound
#print axioms Geo.not_within
