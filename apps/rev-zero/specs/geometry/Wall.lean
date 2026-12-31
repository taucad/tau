import Reach
/-! The wall round a hole: a rod without its core. It has no straight way through, so it is looked at from
several points on a ring in it, close enough together that every point of the wall sees one of them. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

inductive Axis | x | y | z deriving DecidableEq, Repr
def Axis.round : Axis → Bool × Bool × Bool | x => (false, true, true) | y => (true, false, true) | z => (true, true, false)
/-- The two sides across the axis. -/
def Axis.a (t : Axis) (v : V K) : K := match t with | x => v.y | y => v.z | z => v.x
def Axis.b (t : Axis) (v : V K) : K := match t with | x => v.z | y => v.x | z => v.y
def Axis.aP (t : Axis) (v : P) : Int := match t with | x => v.y | y => v.z | z => v.x
def Axis.bP (t : Axis) (v : P) : Int := match t with | x => v.z | y => v.x | z => v.y
theorem Axis.sq (t : Axis) (v : V K) : sq3 t.round v = t.a v * t.a v + t.b v * t.b v := by
  cases t <;> simp only [sq3, Axis.round, Axis.a, Axis.b, Bool.false_eq_true, ite_true, ite_false] <;> grind
theorem Axis.mix (t : Axis) (v w : V K) : mix3 t.round v w = t.a v * t.a w + t.b v * t.b w := by
  cases t <;> simp only [mix3, Axis.round, Axis.a, Axis.b, Bool.false_eq_true, ite_true, ite_false] <;> grind
theorem Axis.a_v (t : Axis) (v : P) : t.a (v.v : V K) = (t.aP v : K) := by cases t <;> rfl
theorem Axis.b_v (t : Axis) (v : P) : t.b (v.v : V K) = (t.bP v : K) := by cases t <;> rfl

/-! ## The ring -/
/-- From one point of the ring to the next: against the clock, and the straight line between them stays out of the hole. -/
def stepOk (h : Int) (g k : Int × Int) : Bool :=
  let c := g.1*k.2 - g.2*k.1
  let dx := k.1 - g.1; let dy := k.2 - g.2
  decide (0 < c) && decide (h*h*(dx*dx + dy*dy) < c*c)
def stepsOk (h : Int) : Int × Int → List (Int × Int) → Bool
  | _, [] => true
  | g, k :: l => stepOk h g k && stepsOk h k l
def lastOf : Int × Int → List (Int × Int) → Int × Int | g, [] => g | _, k :: l => lastOf k l
/-- Somewhere on the way from what is not below zero to what is not above it, one step does it. -/
theorem changes (f : Int × Int → K) (g : Int × Int) (l : List (Int × Int)) (h : Int) (ok : stepsOk h g l = true) (n : l ≠ [])
    (a : 0 ≤ f g) (b : f (lastOf g l) ≤ 0) : ∃ p q, p ∈ g :: l ∧ q ∈ g :: l ∧ stepOk h p q = true ∧ 0 ≤ f p ∧ f q ≤ 0 := by
  induction l generalizing g with
  | nil => exact absurd rfl n
  | cons k l ih =>
    simp only [stepsOk, Bool.and_eq_true] at ok
    by_cases c : f k ≤ 0
    · exact ⟨g, k, List.mem_cons_self, List.mem_cons_of_mem _ List.mem_cons_self, ok.1, a, c⟩
    · cases l with
      | nil => exact absurd b c
      | cons k' l =>
        obtain ⟨p, q, hp, hq, s⟩ := ih k ok.2 (by simp) (by grind) b
        exact ⟨p, q, List.mem_cons_of_mem _ hp, List.mem_cons_of_mem _ hq, s⟩
/-- Half a turn from the first side to its opposite, and half a turn back. -/
def ringOk (h : Int) (g : Int × Int) (l : List (Int × Int)) (k : Int × Int) (r : List (Int × Int)) : Bool :=
  g.2 == 0 && decide (0 < g.1) && k.2 == 0 && decide (k.1 < 0) && lastOf g l == k && lastOf k r == g && l != [] && r != []
  && stepsOk h g l && stepsOk h k r
theorem flat_le (x y a b : K) : (x * b - y * a) * (x * b - y * a) ≤ (x * x + y * y) * (a * a + b * b) := by
  have := square_nonneg (x * a + y * b); grind
theorem no_room (t k r w l : K) (n : 0 < r) (a : k * k * l < t * t) (b : t * r * (t * r) ≤ w * k * (w * k)) (c : w * w ≤ r * r * l) : False := by
  have m3 := OrderedRing.mul_nonneg (square_nonneg k) (show 0 ≤ r * r * l - w * w by grind)
  have m4 := OrderedRing.mul_pos (OrderedRing.mul_pos n n) (show 0 < t * t - k * k * l by grind)
  grind
/-- Of two neighbours one is seen, over the edge of the hole. -/
theorem sees (h : Int) (hh : 0 ≤ h) (p q : Int × Int) (s : stepOk h p q = true) (x y r : K) (hr : 0 ≤ r) (rr : r * r = x*x + y*y) (n : 0 < r)
    (a : 0 ≤ (p.1 : K) * y - p.2 * x) (b : (q.1 : K) * y - q.2 * x ≤ 0) :
    (h : K) * r < x * p.1 + y * p.2 ∨ (h : K) * r < x * q.1 + y * q.2 := by
  simp only [stepOk, Bool.and_eq_true, decide_eq_true_eq] at s
  have s1 := cast_lt (K := K) s.1; have s2 := cast_lt (K := K) s.2
  have h' := cast_le (K := K) hh
  simp only [cast_mul, cast_sub, cast_add, cast_zero] at s1 s2 h'
  refine Classical.byContradiction fun c => ?_
  have c1 : x * (p.1 : K) + y * p.2 ≤ h * r := by grind
  have c2 : x * (q.1 : K) + y * q.2 ≤ h * r := by grind
  clear c s
  generalize (p.1 : K) = p1 at *; generalize (p.2 : K) = p2 at *; generalize (q.1 : K) = q1 at *; generalize (q.2 : K) = q2 at *
  generalize (h : K) = k at *
  -- The direction is `u p + v q`, each times the turn from `p` to `q`.
  generalize hu : -(q1 * y - q2 * x) = u at *; generalize hv : p1 * y - p2 * x = v at *
  generalize hc : p1 * q2 - p2 * q1 = t at *
  have ex : t * x = u * p1 + v * q1 := by grind
  have ey : t * y = u * p2 + v * q2 := by grind
  have m1 := OrderedRing.mul_nonneg (show 0 ≤ u by grind) (show 0 ≤ k * r - (x * p1 + y * p2) by grind)
  have m2 := OrderedRing.mul_nonneg a (show 0 ≤ k * r - (x * q1 + y * q2) by grind)
  -- so `t r² ≤ (u + v) k r`, and `t r ≤ (u + v) k`.
  have id : t * (r * r) = u * (x * p1 + y * p2) + v * (x * q1 + y * q2) := by
    rw [rr, show t * (x*x + y*y) = x * (t * x) + y * (t * y) by grind, ex, ey]; grind
  have big : t * r ≤ (u + v) * k := by
    refine Classical.byContradiction fun c => ?_
    have := OrderedRing.mul_pos n (show 0 < t * r - (u + v) * k by grind)
    clear ex ey hu hv hc s2
    grind
  have pos : 0 ≤ t * r := OrderedRing.mul_nonneg (by grind) hr
  have sq := sq_le pos big
  -- The line between the two is `u + v` from the middle, over its length.
  have e : u + v = x * (q2 - p2) - y * (q1 - p1) := by grind
  have low : (u + v) * (u + v) ≤ r * r * ((q1 - p1) * (q1 - p1) + (q2 - p2) * (q2 - p2)) := by rw [rr, e]; exact flat_le ..
  exact no_room _ _ _ _ _ n s2 sq low
theorem ring_sees (h : Int) (hh : 0 ≤ h) (g k : Int × Int) (l l' : List (Int × Int)) (ok : ringOk h g l k l' = true) (x y r : K) (hr : 0 ≤ r)
    (rr : r * r = x*x + y*y) (n : 0 < r) : ∃ p ∈ (g :: l) ++ (k :: l'), (h : K) * r < x * p.1 + y * p.2 := by
  simp only [ringOk, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq, bne_iff_ne] at ok
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨g2, g1⟩, k2⟩, k1⟩, el⟩, er⟩, nl⟩, nr⟩, sl⟩, sr⟩ := ok
  have g1' := cast_lt (K := K) g1; have k1' := cast_lt (K := K) k1
  rw [cast_zero] at g1' k1'
  have fg : (g.1 : K) * y - g.2 * x = g.1 * y := by rw [g2, cast_zero]; grind
  have fk : (k.1 : K) * y - k.2 * x = k.1 * y := by rw [k2, cast_zero]; grind
  have done : ∀ p q, p ∈ (g :: l) ++ (k :: l') → q ∈ (g :: l) ++ (k :: l') → stepOk h p q = true → 0 ≤ (p.1 : K) * y - p.2 * x → (q.1 : K) * y - q.2 * x ≤ 0 →
      ∃ p ∈ (g :: l) ++ (k :: l'), (h : K) * r < x * p.1 + y * p.2 := by
    intro p q hp hq s a b
    rcases sees h hh p q s x y r hr rr n a b with c | c
    · exact ⟨p, hp, c⟩
    · exact ⟨q, hq, c⟩
  by_cases c : 0 ≤ y
  · obtain ⟨p, q, hp, hq, s, a, b⟩ := changes (fun p => (p.1 : K) * y - p.2 * x) g l h sl nl
      (by show 0 ≤ (g.1 : K) * y - g.2 * x; rw [fg]; exact OrderedRing.mul_nonneg (by grind) c)
      (by rw [el]; show (k.1 : K) * y - k.2 * x ≤ 0; rw [fk]; have := OrderedRing.mul_nonneg (show 0 ≤ -(k.1 : K) by grind) c; grind)
    exact done p q (List.mem_append_left _ hp) (List.mem_append_left _ hq) s a b
  · obtain ⟨p, q, hp, hq, s, a, b⟩ := changes (fun p => (p.1 : K) * y - p.2 * x) k l' h sr nr
      (by show 0 ≤ (k.1 : K) * y - k.2 * x; rw [fk]; have := OrderedRing.mul_nonneg (show 0 ≤ -(k.1 : K) by grind) (show 0 ≤ -y by grind); grind)
      (by rw [er]; show (g.1 : K) * y - g.2 * x ≤ 0; rw [fg]; have := OrderedRing.mul_nonneg (show 0 ≤ (g.1 : K) by grind) (show 0 ≤ -y by grind); grind)
    exact done p q (List.mem_append_right _ hp) (List.mem_append_right _ hq) s a b

/-! ## The wall -/
/-- Out of the way of the wall: parted from the rod, or all in the hole. -/
def Zone.missed (z : Zone) (h : Int) (n a b c : P) : Bool :=
  z.parted n a b c || (decide (sq3P z.round (a.sub z.lo) ≤ h*h) && decide (sq3P z.round (b.sub z.lo) ≤ h*h) && decide (sq3P z.round (c.sub z.lo) ≤ h*h))
def Zone.across (z : Zone) (t : Axis) (w : P) : Int × Int := (t.aP (w.sub z.lo), t.bP (w.sub z.lo))
/-- The points of the ring, each with a ray, in two half turns. -/
def Mesh.wallAt (m : Mesh) (z : Zone) (t : Axis) (h : Int) (planes : List P) (g : P × P) (l : List (P × P)) (k : P × P) (r : List (P × P)) (isFull : Bool) : Bool :=
  m.closed && z.round == t.round && decide (0 ≤ h) && decide (m.faces.length ≤ planes.length)
  && ((m.faces.zip planes).all fun f => z.missed h f.2 (m.corner f.1.1) (m.corner f.1.2.1) (m.corner f.1.2.2))
  && ringOk h (z.across t g.1) (l.map fun s => z.across t s.1) (z.across t k.1) (r.map fun s => z.across t s.1)
  && ((g :: l) ++ (k :: r)).all fun s => z.holds s.1 && m.fairAt s.2 s.1 && decide (0 < m.windsAt s.2 s.1) == isFull
/-- Every point of the wall sees one point of the ring, with no triangle between them. -/
theorem wall_way (m : Mesh) (z : Zone) (t : Axis) (h : Int) (planes : List P) (g k : P × P) (l r : List (P × P)) (isFull : Bool)
    (ok : m.wallAt z t h planes g l k r isFull = true) (p : V K) (hp : z.inside p) (far : (h : K) * h < z.off p) :
    m.closed = true ∧ ∃ R : V K → Prop, Open R ∧ R p ∧ (∀ q, R q → ¬ m.skin q) ∧
      ∃ w d : P, R w.v ∧ m.fairAt d w = true ∧ decide (0 < m.windsAt d w) = isFull := by
  simp only [Mesh.wallAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at ok
  obtain ⟨⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩, h7⟩ := ok
  rw [Zone.off_eq] at far
  have h3' := cast_le (K := K) h3; rw [cast_zero] at h3'
  have hs := h2 ▸ Axis.sq t (p.plus (-1) z.lo.v)
  have q1 := Number.sqrt_nonneg (sq3 z.round (p.plus (-1) z.lo.v))
  have q2 := Number.sqrt_sq (sq3 z.round (p.plus (-1) z.lo.v)) (sq3_nonneg _ _)
  generalize Number.sqrt (sq3 z.round (p.plus (-1) z.lo.v)) = s at *
  have up : (h : K) < s := by
    refine Classical.byContradiction fun c => ?_
    have := sq_le q1 (show s ≤ (h : K) by grind); grind
  obtain ⟨c, hc, see⟩ := ring_sees h h3 _ _ _ _ h6 (t.a (p.plus (-1) z.lo.v)) (t.b (p.plus (-1) z.lo.v)) s q1 (by rw [q2]; exact hs) (by grind)
  -- What lies beyond the edge of the hole, seen from the middle through `p`.
  let n := onlyRound z.round (p.plus (-1) z.lo.v)
  let R : V K → Prop := fun q => z.inside q ∧ dotV n (z.lo.v : V K) + h * s < dotV n q
  have o : Open R := z.open.both (open_half n _)
  have at_ : ∀ q : V K, dotV n q = dotV n (z.lo.v : V K) + mix3 z.round (p.plus (-1) z.lo.v) (q.plus (-1) z.lo.v) := fun q => only_dot _ _ _ _
  have hpR : R p := ⟨hp, by
    show _ < dotV n p
    rw [at_ p, mix3_self, ← q2]
    have := OrderedRing.mul_pos (show 0 < s by grind) (show 0 < s - (h : K) by grind); grind⟩
  have clean : ∀ q, R q → ¬ m.skin q := by
    intro q hq ⟨w, hw, on⟩
    obtain ⟨b, hb⟩ := zipped _ _ h4 w hw
    have := List.all_eq_true.1 h5 (w, b) hb
    simp only [Zone.missed, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at this
    rcases this with x | ⟨⟨x1, x2⟩, x3⟩
    · exact parted_sound z b (m.corner w.1) (m.corner w.2.1) (m.corner w.2.2) x q hq.1 on
    · have neg : ∀ q : V K, dotV ((⟨0, 0, 0⟩ : V K).plus (-1) n) q = - dotV n q := by intro q; simp only [dotV, V.plus]; grind
      have low : ∀ a : P, sq3P z.round (a.sub z.lo) ≤ h*h → dotV n (a.v : V K) ≤ dotV n (z.lo.v : V K) + h * s := by
        intro a ha
        have ha := cast_le (K := K) ha
        rw [← sq3_v, ← sub_v, cast_mul] at ha
        have cs := mix3_le z.round (p.plus (-1) z.lo.v) ((a.v : V K).plus (-1) z.lo.v)
        rw [at_ a.v]
        rw [← q2] at cs
        generalize mix3 z.round (p.plus (-1) z.lo.v) ((a.v : V K).plus (-1) z.lo.v) = u at *
        generalize sq3 z.round ((a.v : V K).plus (-1) z.lo.v) = w at *
        have m1 := OrderedRing.mul_nonneg (square_nonneg s) (show 0 ≤ (h : K) * h - w by grind)
        have : u ≤ h * s := le_of_sq_le (OrderedRing.mul_nonneg h3' q1) (by grind)
        grind
      have hq2 := hq.2
      refine face_side ((⟨0, 0, 0⟩ : V K).plus (-1) n) _ _ _ q ?_ ?_ ?_ on
      · rw [neg, neg]; have := low _ x1; grind
      · rw [neg, neg]; have := low _ x2; grind
      · rw [neg, neg]; have := low _ x3; grind
  have back : ∃ c' ∈ (g :: l) ++ (k :: r), c = z.across t c'.1 := by
    rw [show z.across t g.1 :: l.map (fun s => z.across t s.1) ++ z.across t k.1 :: r.map (fun s => z.across t s.1)
      = ((g :: l) ++ (k :: r)).map fun s => z.across t s.1 by simp] at hc
    obtain ⟨c', a, b⟩ := List.mem_map.1 hc; exact ⟨c', a, b.symm⟩
  obtain ⟨⟨w, d⟩, hw, ew⟩ := back
  have ok := List.all_eq_true.1 h7 (w, d) hw
  simp only [Bool.and_eq_true, beq_iff_eq] at ok
  have hwR : R w.v := ⟨holds_sound z w ok.1.1, by
    rw [at_ w.v, h2, Axis.mix, sub_v, Axis.a_v, Axis.b_v]; subst ew; simp only [Zone.across] at see; grind⟩
  exact ⟨h1, R, o, hpR, clean, w, d, hwR, ok.1.2, ok.2⟩
/-- **What passes as a full wall is nothing but material**: within the rod, and out of the hole. -/
theorem wall_full (m : Mesh) (z : Zone) (t : Axis) (h : Int) (planes : List P) (g k : P × P) (l r : List (P × P))
    (ok : m.wallAt z t h planes g l k r true = true) (p : V K) (hp : z.inside p) (far : (h : K) * h < z.off p) : m.solid p := by
  obtain ⟨c, R, o, hR, clean, w, d, hw, f, n⟩ := wall_way m z t h planes g k l r true ok p hp far
  exact full m c R o clean w.v d.v hw (fair_at m d w f) (by rw [winds_at]; exact of_decide_eq_true n) p hR
/-- **What passes as a clear ring holds no material.** -/
theorem wall_free (m : Mesh) (z : Zone) (t : Axis) (h : Int) (planes : List P) (g k : P × P) (l r : List (P × P))
    (ok : m.wallAt z t h planes g l k r false = true) (p : V K) (hp : z.inside p) (far : (h : K) * h < z.off p) : ¬ m.solid p := by
  obtain ⟨c, R, o, hR, clean, w, d, hw, f, n⟩ := wall_way m z t h planes g k l r false ok p hp far
  exact air m c R o clean w.v d.v hw (fair_at m d w f) (by rw [winds_at]; have := _root_.of_decide_eq_false n; omega) p hR

/-! ## The numbers of the check fit in 128 bits -/
theorem fits_mul {a b m n : Int} (h1 : -m ≤ a) (h2 : a ≤ m) (h3 : -n ≤ b) (h4 : b ≤ n) : -(m*n) ≤ a*b ∧ a*b ≤ m*n := by
  have p1 := Int.mul_nonneg (show 0 ≤ m - a by omega) (show 0 ≤ n - b by omega)
  have p2 := Int.mul_nonneg (show 0 ≤ m + a by omega) (show 0 ≤ n + b by omega)
  have p3 := Int.mul_nonneg (show 0 ≤ m - a by omega) (show 0 ≤ n + b by omega)
  have p4 := Int.mul_nonneg (show 0 ≤ m + a by omega) (show 0 ≤ n - b by omega)
  constructor <;> grind
def P.under (a : P) (n : Int) : Prop := -n ≤ a.x ∧ a.x ≤ n ∧ -n ≤ a.y ∧ a.y ≤ n ∧ -n ≤ a.z ∧ a.z ≤ n
/-- Three sides of at most 2³² ticks span at most 6 · 2⁹⁶. -/
theorem det_fits (a b c : P) (ha : a.under (2^32)) (hb : b.under (2^32)) (hc : c.under (2^32)) : -(2^99) ≤ det a b c ∧ det a b c ≤ 2^99 := by
  obtain ⟨a1, a2, a3, a4, a5, a6⟩ := ha; obtain ⟨b1, b2, b3, b4, b5, b6⟩ := hb; obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hc
  have q1 := fits_mul b3 b4 c5 c6; have q2 := fits_mul b5 b6 c3 c4; have q3 := fits_mul b1 b2 c5 c6
  have q4 := fits_mul b5 b6 c1 c2; have q5 := fits_mul b1 b2 c3 c4; have q6 := fits_mul b3 b4 c1 c2
  have s1 := fits_mul a1 a2 (n := 2^65) (b := b.y*c.z - b.z*c.y) (by omega) (by omega)
  have s2 := fits_mul a3 a4 (n := 2^65) (b := b.x*c.z - b.z*c.x) (by omega) (by omega)
  have s3 := fits_mul a5 a6 (n := 2^65) (b := b.x*c.y - b.y*c.x) (by omega) (by omega)
  unfold det; omega
/-- What is squared to see on which side of a plane a corner is, and what it is compared with. -/
theorem beyond_fits (z : Zone) (n a : P) (hn : n.under (2^26)) (ha : a.under (2^31)) (hl : z.lo.under (2^31)) (hh : z.hi.under (2^31))
    (r0 : -(2^30) ≤ z.r) (r1 : z.r ≤ 2^30) :
    (n.dot a - z.reach n) * (n.dot a - z.reach n) ≤ 2^120 ∧ z.r*z.r * sq3P z.round n ≤ 2^114 := by
  obtain ⟨n1, n2, n3, n4, n5, n6⟩ := hn; obtain ⟨a1, a2, a3, a4, a5, a6⟩ := ha
  obtain ⟨l1, l2, l3, l4, l5, l6⟩ := hl; obtain ⟨h1, h2, h3, h4, h5, h6⟩ := hh
  have d1 := fits_mul n1 n2 a1 a2; have d2 := fits_mul n3 n4 a3 a4; have d3 := fits_mul n5 n6 a5 a6
  have e1 := fits_mul n1 n2 l1 l2; have e2 := fits_mul n3 n4 l3 l4; have e3 := fits_mul n5 n6 l5 l6
  have f1 := fits_mul n1 n2 h1 h2; have f2 := fits_mul n3 n4 h3 h4; have f3 := fits_mul n5 n6 h5 h6
  have g1 := fits_mul n1 n2 n1 n2; have g2 := fits_mul n3 n4 n3 n4; have g3 := fits_mul n5 n6 n5 n6
  have rr := fits_mul r0 r1 r0 r1
  constructor
  · have low : -(2^60) ≤ n.dot a - z.reach n ∧ n.dot a - z.reach n ≤ 2^60 := by
      unfold P.dot Zone.reach; constructor <;> (repeat' split) <;> omega
    have := (fits_mul low.1 low.2 low.1 low.2).2; omega
  · have low : -(2^54) ≤ sq3P z.round n ∧ sq3P z.round n ≤ 2^54 := by
      unfold sq3P; constructor <;> (repeat' split) <;> omega
    have := (fits_mul rr.1 rr.2 low.1 low.2).2; omega
/-- The same on a ring, whose points are no further out than the rod. -/
theorem ring_fits (h a b c d : Int) (h0 : -(2^30) ≤ h) (h1 : h ≤ 2^30) (a0 : -(2^30) ≤ a) (a1 : a ≤ 2^30) (b0 : -(2^30) ≤ b) (b1 : b ≤ 2^30)
    (c0 : -(2^30) ≤ c) (c1 : c ≤ 2^30) (d0 : -(2^30) ≤ d) (d1 : d ≤ 2^30) :
    (a*d - b*c) * (a*d - b*c) ≤ 2^122 ∧ h*h*((c-a)*(c-a) + (d-b)*(d-b)) ≤ 2^123 := by
  have p := fits_mul a0 a1 d0 d1; have q := fits_mul b0 b1 c0 c1
  have u := fits_mul (a := a*d - b*c) (b := a*d - b*c) (m := 2^61) (n := 2^61) (by omega) (by omega) (by omega) (by omega)
  have hh := fits_mul h0 h1 h0 h1
  have x := fits_mul (a := c-a) (b := c-a) (m := 2^31) (n := 2^31) (by omega) (by omega) (by omega) (by omega)
  have y := fits_mul (a := d-b) (b := d-b) (m := 2^31) (n := 2^31) (by omega) (by omega) (by omega) (by omega)
  have v := fits_mul (a := h*h) (b := (c-a)*(c-a) + (d-b)*(d-b)) (m := 2^60) (n := 2^63) (by omega) (by omega) (by omega) (by omega)
  constructor <;> omega
end Geo
#print axioms Geo.Axis.sq
#print axioms Geo.Axis.mix
#print axioms Geo.Axis.a_v
#print axioms Geo.Axis.b_v
#print axioms Geo.changes
#print axioms Geo.flat_le
#print axioms Geo.no_room
#print axioms Geo.sees
#print axioms Geo.ring_sees
#print axioms Geo.wall_way
#print axioms Geo.wall_full
#print axioms Geo.wall_free
#print axioms Geo.fits_mul
#print axioms Geo.det_fits
#print axioms Geo.beyond_fits
#print axioms Geo.ring_fits
