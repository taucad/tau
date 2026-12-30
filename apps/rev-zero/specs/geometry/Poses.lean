import Gap
/-! Parts that move. A hinge, a slide and a way in are a path of whole-number poses, and between two of them a part goes
through every pose that lies between. Planes that hold at a few control values hold on the whole way, so nothing is tried
at single moments. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## Poses -/
/-- A turn by four numbers, as a quaternion makes it. They need not be whole, for between two poses they are not. -/
structure Quat (R : Type) where
  a : R
  b : R
  c : R
  d : R
deriving Repr, DecidableEq, Inhabited
/-- Half of what a product of two turns has on each side: the same turn twice gives its size and its nine numbers. -/
def Quat.size {R : Type} [Add R] [Mul R] (q r : Quat R) : R := q.a*r.a + q.b*r.b + q.c*r.c + q.d*r.d
/-- Twice the size times the direction `n`, turned back. For one turn taken twice, `n` times two sizes seen from the part. -/
def Quat.seen {R : Type} [Add R] [Sub R] [Mul R] (q r : Quat R) (x y z : R) : R × R × R :=
  let aa := q.a*r.a; let bb := q.b*r.b; let cc := q.c*r.c; let dd := q.d*r.d
  let ab := q.a*r.b + q.b*r.a; let ac := q.a*r.c + q.c*r.a; let ad := q.a*r.d + q.d*r.a
  let bc := q.b*r.c + q.c*r.b; let bd := q.b*r.d + q.d*r.b; let cd := q.c*r.d + q.d*r.c
  ((aa + bb - cc - dd)*x + (bc + ad)*y + (bd - ac)*z, (bc - ad)*x + (aa - bb + cc - dd)*y + (cd + ab)*z, (bd + ac)*x + (cd - ab)*y + (aa - bb - cc + dd)*z)
/-- **Where a pose puts a point**: turned about `c`, which then lies at `e`. -/
def pose (q : Quat K) (c e v : V K) : V K :=
  let x := v.x - c.x; let y := v.y - c.y; let z := v.z - c.z; let i := (q.size q)⁻¹
  ⟨i * ((q.a*q.a + q.b*q.b - q.c*q.c - q.d*q.d)*x + (1+1)*(q.b*q.c - q.a*q.d)*y + (1+1)*(q.b*q.d + q.a*q.c)*z) + e.x,
   i * ((1+1)*(q.b*q.c + q.a*q.d)*x + (q.a*q.a - q.b*q.b + q.c*q.c - q.d*q.d)*y + (1+1)*(q.c*q.d - q.a*q.b)*z) + e.y,
   i * ((1+1)*(q.b*q.d - q.a*q.c)*x + (1+1)*(q.c*q.d + q.a*q.b)*y + (q.a*q.a - q.b*q.b - q.c*q.c + q.d*q.d)*z) + e.z⟩
def Quat.turnedBack (q : Quat K) : Quat K := ⟨q.a, -q.b, -q.c, -q.d⟩
/-- A pose moves space without bending it: it is undone by turning back, and every distance stays. -/
theorem pose_motion (q : Quat K) (c e : V K) (h : 0 < q.size q) : Motion (1 : K) (pose q c e) (pose q.turnedBack e c) := by
  have i : (q.size q) * (q.size q)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have s : q.turnedBack.size q.turnedBack = q.size q := by simp only [Quat.size, Quat.turnedBack]; grind
  have e' : q.size q = q.a*q.a + q.b*q.b + q.c*q.c + q.d*q.d := rfl
  constructor
  · intro v
    apply vext <;> simp only [pose, s] <;> generalize (q.size q)⁻¹ = m at * <;> rw [e'] at i <;> clear s e' h <;> simp only [Quat.turnedBack] <;> grind
  · intro v
    apply vext <;> simp only [pose, s] <;> generalize (q.size q)⁻¹ = m at * <;> rw [e'] at i <;> clear s e' h <;> simp only [Quat.turnedBack] <;> grind
  · intro v w
    simp only [dist, pose]; generalize (q.size q)⁻¹ = m at *; rw [e'] at i; clear s e' h; grind

/-! ## A leg of the way -/
/-- From one pose to the next: the turns `q` and `r`, and the places `e` and `f` where the middle of the turn lies. -/
structure Leg where
  q : Quat Int
  r : Quat Int
  e : P
  f : P
deriving Repr, DecidableEq, Inhabited
def Quat.k (q : Quat Int) : Quat K := ⟨q.a, q.b, q.c, q.d⟩
def mixQ (t : K) (q r : Quat K) : Quat K := ⟨(1-t)*q.a + t*r.a, (1-t)*q.b + t*r.b, (1-t)*q.c + t*r.c, (1-t)*q.d + t*r.d⟩
def mixV (t : K) (e f : V K) : V K := ⟨(1-t)*e.x + t*f.x, (1-t)*e.y + t*f.y, (1-t)*e.z + t*f.z⟩
/-- **Where the part is at the time `t`**, from 0 to 1. -/
def Leg.at (l : Leg) (c : P) (t : K) : V K → V K := pose (mixQ t l.q.k l.r.k) c.v (mixV t l.e.v l.f.v)
def Leg.back (l : Leg) (c : P) (t : K) : V K → V K := pose (mixQ t l.q.k l.r.k).turnedBack (mixV t l.e.v l.f.v) c.v
/-- Neither end is no turn at all, and they are at most half a turn apart. -/
def Leg.sane (l : Leg) : Bool := decide (0 < l.q.size l.q) && decide (0 < l.r.size l.r) && decide (0 ≤ l.q.size l.r)
theorem size_cast (q r : Quat Int) : (q.k : Quat K).size r.k = (q.size r : K) := by simp only [Quat.size, Quat.k, cast_add, cast_mul]
theorem mix_size (t : K) (q r : Quat K) : (mixQ t q r).size (mixQ t q r) = (1-t)*(1-t) * q.size q + (1+1)*(t*(1-t)) * q.size r + t*t * r.size r := by
  simp only [mixQ, Quat.size]; grind
/-- At no time is the turn near to none. -/
theorem size_half (l : Leg) (h : l.sane = true) (t : K) (h0 : 0 ≤ t) (h1 : t ≤ 1) :
    1 ≤ (1+1) * (mixQ t l.q.k l.r.k : Quat K).size (mixQ t l.q.k l.r.k) := by
  simp only [Leg.sane, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨a, b⟩, c⟩ := h
  have a := cast_le (K := K) (show 1 ≤ l.q.size l.q by omega); have b := cast_le (K := K) (show 1 ≤ l.r.size l.r by omega); have c := cast_le (K := K) c
  rw [cast_one] at a b; rw [cast_zero] at c
  rw [mix_size, size_cast, size_cast, size_cast]
  have p1 := OrderedRing.mul_nonneg (square_nonneg (1-t)) (show 0 ≤ (l.q.size l.q : K) - 1 by grind)
  have p2 := OrderedRing.mul_nonneg (square_nonneg t) (show 0 ≤ (l.r.size l.r : K) - 1 by grind)
  have p3 := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg h0 (show 0 ≤ 1 - t by grind)) c
  have p4 := square_nonneg (1 - t - t)
  grind
theorem leg_motion (l : Leg) (h : l.sane = true) (c : P) (t : K) (h0 : 0 ≤ t) (h1 : t ≤ 1) : Motion (1 : K) (l.at c t) (l.back c t) :=
  pose_motion _ _ _ (by have := size_half l h t h0 h1; have := one_pos (K := K); grind)

/-! ## Planes that hold on the whole way -/
/-- The moving part lies beyond `k` along `n`, at both ends and at the control value between them. -/
def Leg.beyond (l : Leg) (c n : P) (k : Int) (a : P) : Bool :=
  let v := a.sub c
  let far (q r : Quat Int) : Bool :=
    let s := q.seen r n.x n.y n.z; let x := s.1*v.x + s.2.1*v.y + s.2.2*v.z
    decide ((k - n.dot l.e) * q.size r ≤ x) && decide ((k - n.dot l.f) * q.size r ≤ x)
  far l.q l.q && far l.q l.r && far l.r l.r
def Mesh.beyond (m : Mesh) (l : Leg) (c n : P) (k : Int) (f : Face) : Bool :=
  l.beyond c n k (m.corner f.1) && l.beyond c n k (m.corner f.2.1) && l.beyond c n k (m.corner f.2.2)
/-- Along `n`, a posed point is as far as the point itself is along `n` turned back. -/
theorem pose_dot (q : Quat K) (c e v n : V K) (h : 0 < q.size q) :
    q.size q * dotV n (pose q c e v) = q.size q * dotV n e + ((q.seen q n.x n.y n.z).1*(v.x - c.x) + (q.seen q n.x n.y n.z).2.1*(v.y - c.y) + (q.seen q n.x n.y n.z).2.2*(v.z - c.z)) := by
  have i : (q.size q) * (q.size q)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  simp only [dotV, pose, Quat.seen]; generalize (q.size q)⁻¹ = m at *; generalize q.size q = s at *; clear h; grind
theorem mix_seen (t : K) (q r : Quat K) (x y z u v w : K) :
    let f := fun q r : Quat K => (q.seen r x y z).1*u + (q.seen r x y z).2.1*v + (q.seen r x y z).2.2*w
    f (mixQ t q r) (mixQ t q r) = (1-t)*(1-t) * f q q + (1+1)*(t*(1-t)) * f q r + t*t * f r r := by
  simp only [mixQ, Quat.seen]; grind
/-- What holds at each end and at the control value holds in between, where each counts for its share. -/
theorem weighed (k g s e f x1 x2 x3 s1 s2 s3 t : K) (h0 : 0 ≤ t) (h1 : t ≤ 1) (pos : 0 < s)
    (size : s = (1 - t) * (1 - t) * s1 + (1 + 1) * (t * (1 - t)) * s2 + t * t * s3)
    (dot : s * g = s * ((1 - t) * e + t * f) + ((1 - t) * (1 - t) * x1 + (1 + 1) * (t * (1 - t)) * x2 + t * t * x3))
    (b1 : (k - e) * s1 ≤ x1) (b2 : (k - f) * s1 ≤ x1) (b3 : (k - e) * s2 ≤ x2) (b4 : (k - f) * s2 ≤ x2) (b5 : (k - e) * s3 ≤ x3) (b6 : (k - f) * s3 ≤ x3) :
    k ≤ g := by
  have u : 0 ≤ 1 - t := by grind
  have both : ∀ s x : K, (k - e) * s ≤ x → (k - f) * s ≤ x → 0 ≤ x - (k - ((1-t)*e + t*f)) * s := by
    intro s x p q
    have := OrderedRing.mul_nonneg u (show 0 ≤ x - (k - e) * s by grind)
    have := OrderedRing.mul_nonneg h0 (show 0 ≤ x - (k - f) * s by grind)
    grind
  have w1 := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg u u) (both _ _ b1 b2)
  have w2 := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg h0 u) (both _ _ b3 b4)
  have w3 := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg h0 h0) (both _ _ b5 b6)
  refine Classical.byContradiction fun no => ?_
  have := OrderedRing.mul_pos pos (show 0 < k - g by grind)
  clear both b1 b2 b3 b4 b5 b6 no
  generalize (1-t)*e + t*f = m at *
  have : s*(k - g) = ((1 - t) * (1 - t) * s1 + (1 + 1) * (t * (1 - t)) * s2 + t * t * s3) * (k - m) - ((1 - t) * (1 - t) * x1 + (1 + 1) * (t * (1 - t)) * x2 + t * t * x3) := by
    rw [← size]; grind
  clear size dot; grind
theorem beyond_at (l : Leg) (h : l.sane = true) (c n a : P) (k : Int) (b : l.beyond c n k a = true) (t : K) (h0 : 0 ≤ t) (h1 : t ≤ 1) :
    (k : K) ≤ dotV n.v (l.at c t a.v) := by
  have half := size_half l h t h0 h1
  have pos : 0 < (mixQ t l.q.k l.r.k : Quat K).size (mixQ t l.q.k l.r.k) := by have := one_pos (K := K); grind
  have dot := pose_dot (mixQ t l.q.k l.r.k) c.v (mixV t l.e.v l.f.v) a.v n.v pos
  have size := mix_size t (l.q.k : Quat K) l.r.k
  have seen := mix_seen t (l.q.k : Quat K) l.r.k (n.x : K) n.y n.z ((a.x : K) - c.x) ((a.y : K) - c.y) ((a.z : K) - c.z)
  simp only [Leg.beyond, Bool.and_eq_true, decide_eq_true_eq] at b
  obtain ⟨⟨⟨b1, b2⟩, b3, b4⟩, b5, b6⟩ := b
  have cast : ∀ q r : Quat Int, (((q.seen r n.x n.y n.z).1 * (a.sub c).x + (q.seen r n.x n.y n.z).2.1 * (a.sub c).y + (q.seen r n.x n.y n.z).2.2 * (a.sub c).z : Int) : K)
      = ((q.k : Quat K).seen r.k n.x n.y n.z).1*((a.x : K) - c.x) + ((q.k : Quat K).seen r.k n.x n.y n.z).2.1*((a.y : K) - c.y) + ((q.k : Quat K).seen r.k n.x n.y n.z).2.2*((a.z : K) - c.z) := by
    intro q r; simp only [Quat.seen, Quat.k, P.sub, cast_add, cast_sub, cast_mul]
  have b1 := cast_le (K := K) b1; have b2 := cast_le (K := K) b2; have b3 := cast_le (K := K) b3
  have b4 := cast_le (K := K) b4; have b5 := cast_le (K := K) b5; have b6 := cast_le (K := K) b6
  rw [cast, cast_mul, cast_sub, ← dot_v, ← size_cast] at b1 b2 b3 b4 b5 b6
  have mid : dotV n.v (mixV t l.e.v l.f.v : V K) = (1-t) * dotV n.v l.e.v + t * dotV n.v l.f.v := by simp only [dotV, mixV]; grind
  show (k : K) ≤ dotV n.v (pose _ _ _ _)
  simp only [P.v] at dot seen ⊢
  simp only [P.v] at mid b1 b2 b3 b4 b5 b6
  rw [seen, mid] at dot
  generalize dotV (_ : V K) (pose _ _ _ _) = g at *
  generalize (mixQ t l.q.k l.r.k : Quat K).size (mixQ t l.q.k l.r.k) = s at *
  generalize dotV _ (⟨l.e.x, l.e.y, l.e.z⟩ : V K) = e at *; generalize dotV _ (⟨l.f.x, l.f.y, l.f.z⟩ : V K) = f at *
  generalize ((l.q.k : Quat K).seen l.q.k _ _ _).1 * _ + _ + _ = x1 at *
  generalize ((l.q.k : Quat K).seen l.r.k _ _ _).1 * _ + _ + _ = x2 at *
  generalize ((l.r.k : Quat K).seen l.r.k _ _ _).1 * _ + _ + _ = x3 at *
  generalize (l.q.k : Quat K).size l.q.k = s1 at *; generalize (l.q.k : Quat K).size l.r.k = s2 at *; generalize (l.r.k : Quat K).size l.r.k = s3 at *
  exact weighed _ _ _ _ _ _ _ _ _ _ _ _ h0 h1 pos size dot b1 b2 b3 b4 b5 b6
/-- A posed triangle is the triangle of the posed corners, as seen along a direction. -/
theorem posed_beyond (q : Quat K) (c e n : V K) (a1 a2 a3 : P) (k : K) (p : V K)
    (h : onFace (a1.from ⟨0, 0, 0⟩) (a2.from ⟨0, 0, 0⟩) (a3.from ⟨0, 0, 0⟩) p)
    (k1 : k ≤ dotV n (pose q c e a1.v)) (k2 : k ≤ dotV n (pose q c e a2.v)) (k3 : k ≤ dotV n (pose q c e a3.v)) : k ≤ dotV n (pose q c e p) := by
  obtain ⟨s, t, u, h1, h2, h3, one, rfl⟩ := h
  have mix : ∀ x y z : V K, pose q c e ⟨s*x.x + t*y.x + u*z.x, s*x.y + t*y.y + u*z.y, s*x.z + t*y.z + u*z.z⟩ =
      ⟨s*(pose q c e x).x + t*(pose q c e y).x + u*(pose q c e z).x, s*(pose q c e x).y + t*(pose q c e y).y + u*(pose q c e z).y,
        s*(pose q c e x).z + t*(pose q c e y).z + u*(pose q c e z).z⟩ := by
    intro x y z; have : u = 1 - s - t := by grind
    subst this; apply vext <;> simp only [pose] <;> generalize (q.size q)⁻¹ = m <;> grind
  have zero : ∀ a : P, (a.from ⟨0, 0, 0⟩ : V K) = a.v := by intro a; apply vext <;> simp only [P.from, P.v] <;> grind
  rw [zero, zero, zero, mix]
  generalize pose q c e a1.v = x at *; generalize pose q c e a2.v = y at *; generalize pose q c e a3.v = z at *
  have m1 := OrderedRing.mul_nonneg h1 (show 0 ≤ dotV n x - k by grind); have m2 := OrderedRing.mul_nonneg h2 (show 0 ≤ dotV n y - k by grind)
  have m3 := OrderedRing.mul_nonneg h3 (show 0 ≤ dotV n z - k by grind)
  have : dotV n ⟨s*x.x + t*y.x + u*z.x, s*x.y + t*y.y + u*z.y, s*x.z + t*y.z + u*z.z⟩ = s * dotV n x + t * dotV n y + u * dotV n z := by simp only [dotV]; grind
  rw [this]; have : k = s*k + t*k + u*k := by rw [← Semiring.right_distrib, ← Semiring.right_distrib, one]; grind
  grind
/-- Two points with a wide enough slab between them. -/
theorem slab_gap (n : P) (k m d : Int) (h1 : 0 < m) (h2 : d*d * n.dot n ≤ m*m) (p q : V K) (a : dotV n.v p ≤ (k : K)) (b : ((k + m : Int) : K) ≤ dotV n.v q) :
    (d : K) * d ≤ dist p q := by
  have m0 := cast_lt (K := K) h1; have m2 := cast_le (K := K) h2
  rw [cast_zero] at m0; simp only [cast_mul] at m2; rw [← dot_v] at m2; rw [cast_add] at b
  have e : dotV n.v q = dotV n.v p + mix3 (true, true, true) n.v (q.plus (-1) p) := by simp only [dotV, mix3, V.plus, P.v, ite_true]; grind
  have cs := mix3_le (true, true, true) (n.v : V K) (q.plus (-1) p)
  rw [dist_comm, dist_sq]
  have s : dotV (n.v : V K) n.v = sq3 (true, true, true) n.v := by simp only [dotV, sq3, ite_true]
  rw [s] at m2
  have nn := sq3_nonneg (true, true, true) (n.v : V K)
  generalize mix3 (true, true, true) (n.v : V K) (q.plus (-1) p) = u at *
  generalize sq3 (true, true, true) (n.v : V K) = w at *; generalize sq3 (true, true, true) (q.plus (-1) p) = v at *
  have := sq_le (show (0 : K) ≤ m by grind) (show (m : K) ≤ u by grind)
  have := OrderedRing.mul_pos m0 m0
  refine Classical.byContradiction fun no => ?_
  by_cases z : w = 0
  · subst z; grind
  · have := OrderedRing.mul_pos (show 0 < w by grind) (show 0 < (d : K) * d - v by grind); grind
/-- The same planes as for parts at rest, held against every pose of the leg. -/
def Pairs.holdOn (A B : Mesh) (d : Int) (l : Leg) (c : P) : Pairs → List Face → List Face → Bool
  | apart n k m, r, s => decide (0 < m) && decide (d*d * n.dot n ≤ m*m) && r.all (A.upTo n k) && s.all (B.beyond l c n (k + m))
  | first i a b, r, s => a.holdOn A B d l c (r.take i) s && b.holdOn A B d l c (r.drop i) s
  | second i a b, r, s => a.holdOn A B d l c r (s.take i) && b.holdOn A B d l c r (s.drop i)
theorem pairs_on (A B : Mesh) (d : Int) (l : Leg) (h : l.sane = true) (c : P) (e : Pairs) : ∀ r s : List Face, e.holdOn A B d l c r s = true →
    ∀ f ∈ r, ∀ g ∈ s, ∀ (t : K), 0 ≤ t → t ≤ 1 → ∀ p q : V K, A.on f p → B.on g q → (d : K) * d ≤ dist p (l.at c t q) := by
  induction e with
  | apart n k m =>
    intro r s h' f hf g hg t h0 h1 p q hp hq
    simp only [Pairs.holdOn, Bool.and_eq_true, decide_eq_true_eq] at h'
    obtain ⟨⟨⟨g1, g2⟩, g3⟩, g4⟩ := h'
    have a := up_to A n k f (List.all_eq_true.1 g3 f hf) p hp
    have b := List.all_eq_true.1 g4 g hg
    simp only [Mesh.beyond, Bool.and_eq_true] at b
    exact slab_gap n k m d g1 g2 p _ a (posed_beyond _ _ _ _ _ _ _ _ q hq (beyond_at l h c n _ _ b.1.1 t h0 h1)
      (beyond_at l h c n _ _ b.1.2 t h0 h1) (beyond_at l h c n _ _ b.2 t h0 h1))
  | first i a b iha ihb =>
    intro r s h f hf
    simp only [Pairs.holdOn, Bool.and_eq_true] at h
    rw [← List.take_append_drop i r] at hf
    exact (List.mem_append.1 hf).elim (iha _ _ h.1 f) (ihb _ _ h.2 f)
  | second i a b iha ihb =>
    intro r s h f hf g hg
    simp only [Pairs.holdOn, Bool.and_eq_true] at h
    rw [← List.take_append_drop i s] at hg
    exact (List.mem_append.1 hg).elim (iha _ _ h.1 f hf g) (ihb _ _ h.2 f hf g)

/-! ## What changes only little in a little time -/
def During (t : K) : Prop := 0 ≤ t ∧ t ≤ 1
/-- It stays between whole numbers, and it changes no faster than one. -/
def Tame (f : K → K) : Prop := ∃ m : Int, 0 ≤ m ∧ (∀ t, During t → -(m : K) ≤ f t ∧ f t ≤ m) ∧
  ∀ s t, During s → During t → s ≤ t → -((m : K) * (t - s)) ≤ f t - f s ∧ f t - f s ≤ (m : K) * (t - s)
def Small (x : K) : Prop := ∃ m : Int, 0 ≤ m ∧ -(m : K) ≤ x ∧ x ≤ m
theorem small_int (n : Int) : Small (n : K) := ⟨n.natAbs, by omega, by rw [← cast_neg]; exact cast_le (by omega), cast_le (by omega)⟩
theorem Small.tame {x : K} (h : Small x) : Tame (fun _ => x) := by
  obtain ⟨m, m0, a, b⟩ := h
  refine ⟨m, m0, fun _ _ => ⟨a, b⟩, fun s t _ _ l => ?_⟩
  have m0 := cast_le (K := K) m0; rw [cast_zero] at m0
  have := OrderedRing.mul_nonneg m0 (show 0 ≤ t - s by grind); grind
theorem tame_time : Tame (fun t : K => t) := by
  refine ⟨1, by omega, fun t h => ?_, fun s t _ _ l => ?_⟩ <;> rw [cast_one]
  · have := h.1; have := h.2; grind
  · grind
theorem Tame.add {f g : K → K} (hf : Tame f) (hg : Tame g) : Tame (fun t => f t + g t) := by
  obtain ⟨m, m0, a, b⟩ := hf; obtain ⟨n, n0, c, d⟩ := hg
  refine ⟨m + n, by omega, fun t h => ?_, fun s t hs ht l => ?_⟩ <;> rw [cast_add]
  · have := a t h; have := c t h; grind
  · have := b s t hs ht l; have := d s t hs ht l; grind
theorem Tame.neg {f : K → K} (hf : Tame f) : Tame (fun t => -f t) := by
  obtain ⟨m, m0, a, b⟩ := hf
  exact ⟨m, m0, fun t h => by have := a t h; grind, fun s t hs ht l => by have := b s t hs ht l; grind⟩
theorem Tame.sub {f g : K → K} (hf : Tame f) (hg : Tame g) : Tame (fun t => f t - g t) := by
  have := hf.add hg.neg
  have e : (fun t => f t - g t) = fun t => f t + -g t := by funext t; grind
  rw [e]; exact this
theorem mul_between {x y m n : K} (h1 : -m ≤ x) (h2 : x ≤ m) (h3 : -n ≤ y) (h4 : y ≤ n) : -(m*n) ≤ x*y ∧ x*y ≤ m*n := by
  have p1 := OrderedRing.mul_nonneg (show 0 ≤ m - x by grind) (show 0 ≤ n - y by grind)
  have p2 := OrderedRing.mul_nonneg (show 0 ≤ m + x by grind) (show 0 ≤ n + y by grind)
  have p3 := OrderedRing.mul_nonneg (show 0 ≤ m - x by grind) (show 0 ≤ n + y by grind)
  have p4 := OrderedRing.mul_nonneg (show 0 ≤ m + x by grind) (show 0 ≤ n - y by grind)
  constructor <;> grind
theorem Tame.mul {f g : K → K} (hf : Tame f) (hg : Tame g) : Tame (fun t => f t * g t) := by
  obtain ⟨m, m0, a, b⟩ := hf; obtain ⟨n, n0, c, d⟩ := hg
  have mn := Int.mul_nonneg m0 n0
  have mn' := cast_le (K := K) mn; rw [cast_zero, cast_mul] at mn'
  refine ⟨m*n + m*n, by omega, fun t h => ?_, fun s t hs ht l => ?_⟩ <;> rw [cast_add, cast_mul]
  · have := mul_between (a t h).1 (a t h).2 (c t h).1 (c t h).2; grind
  · have p := mul_between (a t ht).1 (a t ht).2 (d s t hs ht l).1 (d s t hs ht l).2
    have q := mul_between (c s hs).1 (c s hs).2 (b s t hs ht l).1 (b s t hs ht l).2
    constructor <;> grind
theorem two_ones : ((2 : Int) : K) = 1 + 1 := by rw [show (2:Int) = 1 + 1 from rfl, cast_add, cast_one]
/-- One divided by what is never below a half. -/
theorem Tame.inv {f : K → K} (hf : Tame f) (low : ∀ t, During t → 1 ≤ (1+1) * f t) : Tame (fun t => (f t)⁻¹) := by
  obtain ⟨m, m0, a, b⟩ := hf
  have o := OrderedRing.zero_lt_one (R := K)
  have m0' := cast_le (K := K) m0; rw [cast_zero] at m0'
  have i : ∀ t, During t → f t * (f t)⁻¹ = 1 ∧ 0 ≤ (f t)⁻¹ ∧ (f t)⁻¹ ≤ 1 + 1 := by
    intro t h
    have l := low t h
    have one : f t * (f t)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
    have p : 0 < (f t)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 (by grind)
    have := OrderedRing.mul_nonneg (show 0 ≤ (f t)⁻¹ by grind) (show 0 ≤ (1+1) * f t - 1 by grind)
    exact ⟨one, by grind, by grind⟩
  have c4 : ((m + m + m + m + 2 : Int) : K) = m + m + m + m + (1 + 1) := by rw [cast_add, cast_add, cast_add, cast_add, two_ones]
  refine ⟨m + m + m + m + 2, by omega, fun t h => ?_, fun s t hs ht l => ?_⟩ <;> rw [c4]
  · have := i t h; grind
  · obtain ⟨o1, p1, q1⟩ := i s hs; obtain ⟨o2, p2, q2⟩ := i t ht
    have e : (f t)⁻¹ - (f s)⁻¹ = ((f t)⁻¹ * (f s)⁻¹) * -(f t - f s) := by grind
    have two : 0 ≤ (f t)⁻¹ * (f s)⁻¹ ∧ (f t)⁻¹ * (f s)⁻¹ ≤ (1+1)*(1+1) :=
      ⟨OrderedRing.mul_nonneg p2 p1, (mul_between (by grind) q2 (by grind) q1).2⟩
    have d := b s t hs ht l
    have h0 : 0 ≤ t - s := by grind
    have mh := OrderedRing.mul_nonneg m0' h0
    rw [e]
    generalize (f t)⁻¹ * (f s)⁻¹ = u at *; generalize f t - f s = v at *; generalize t - s = h at *
    have := mul_between (show -((1+1)*(1+1)) ≤ u by grind) two.2 (show -((m : K) * h) ≤ -v by grind) (by grind)
    constructor <;> grind

/-! ## What is inside stays inside -/
/-- In steps that are short enough, what each step keeps is kept to the end. -/
theorem by_steps (S : K → Prop) (n : Int) (hn : 0 < n) (step : ∀ s t : K, During s → During t → s ≤ t → (t - s) * n ≤ 1 → S s → S t) (h : S 0) :
    ∀ t, During t → S t := by
  have o := OrderedRing.zero_lt_one (R := K)
  have n0 := cast_lt (K := K) hn; rw [cast_zero] at n0
  have one : (n : K) * (n : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have pos : 0 < (n : K)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 n0
  have all : ∀ k : Nat, ∀ t, During t → t * n ≤ ((k : Int) : K) + 1 → S t := by
    intro k
    induction k with
    | zero => intro t h' l; exact step 0 t ⟨by grind, by grind⟩ h' h'.1 (by rw [show ((0 : Nat) : Int) = 0 from rfl, cast_zero] at l; grind) h
    | succ k ih =>
      intro t h' l
      by_cases c : t * n ≤ ((k : Int) : K) + 1
      · exact ih t h' c
      · have k0 := cast_le (K := K) (show (0:Int) ≤ k by omega); rw [cast_zero] at k0
        rw [show ((k + 1 : Nat) : Int) = (k : Int) + 1 by omega, cast_add, cast_one] at l
        have big : (n : K)⁻¹ ≤ t := by
          refine Classical.byContradiction fun no => ?_
          have := OrderedRing.mul_pos n0 (show 0 < (n : K)⁻¹ - t by grind); grind
        have e : (t - (n : K)⁻¹) * n = t * n - 1 := by grind
        have d : During (t - (n : K)⁻¹) := ⟨by grind, by have := h'.2; grind⟩
        exact step (t - (n : K)⁻¹) t d h' (by grind) (by grind) (ih _ d (by rw [e]; grind))
  intro t h'
  refine all n.toNat t h' ?_
  rw [Int.toNat_of_nonneg (by omega)]
  have := OrderedRing.mul_nonneg (show 0 ≤ (n : K) by grind) (show 0 ≤ 1 - t by have := h'.2; grind); grind
/-- In a ball that no triangle enters, all is material or all is air. -/
theorem ball_same (m : Mesh) (h : m.closed = true) (c : V K) (d : K) (free : ∀ p, dist p c < d*d → ¬ m.skin p) {x y : V K}
    (hx : dist x c < d*d) (hy : dist y c < d*d) (s : m.solid x) : m.solid y := by
  have o := open_round (true, true, true) c (d*d)
  have f : ∀ p, sq3 (true, true, true) (p.plus (-1) c) < d*d → ¬ m.skin p := fun p k => free p (by rw [dist_sq]; exact k)
  obtain ⟨n, hn, s⟩ := solid_seen m h _ o f (by rw [← dist_sq]; exact hx) s
  obtain ⟨q, e, hq, fq, w⟩ := s _ o (by rw [← dist_sq]; exact hx)
  exact full m h _ o f q e hq fq (by omega) y (by rw [← dist_sq]; exact hy)
structure TamePath (x : K → V K) : Prop where
  a : Tame fun t => (x t).x
  b : Tame fun t => (x t).y
  c : Tame fun t => (x t).z
/-- **Whoever keeps off the skin stays on its side of it**, however long the way. -/
theorem kept_side (m : Mesh) (h : m.closed = true) (x : K → V K) (tame : TamePath x) (d : Int) (hd : 0 < d)
    (far : ∀ t, During t → ∀ p, m.skin p → (d : K) * d ≤ dist p (x t)) : ∀ t, During t → (m.solid (x 0) ↔ m.solid (x t)) := by
  obtain ⟨⟨a, a0, _, a1⟩, ⟨b, b0, _, b1⟩, ⟨c, c0, _, c1⟩⟩ := tame
  have o := OrderedRing.zero_lt_one (R := K)
  have d1 := cast_le (K := K) (show 1 ≤ d by omega); rw [cast_one] at d1
  have dd := sq_le (show (0 : K) ≤ 1 by grind) d1
  have a0' := cast_le (K := K) a0; have b0' := cast_le (K := K) b0; have c0' := cast_le (K := K) c0
  rw [cast_zero] at a0' b0' c0'
  have near : ∀ s t, During s → During t → s ≤ t → (t - s) * ((a + b + c + 1 : Int) : K) ≤ 1 → dist (x t) (x s) < (d : K) * d := by
    intro s t hs ht l k
    rw [cast_add, cast_add, cast_add, cast_one] at k
    have h0 : 0 ≤ t - s := by grind
    have p1 := OrderedRing.mul_nonneg a0' h0; have p2 := OrderedRing.mul_nonneg b0' h0; have p3 := OrderedRing.mul_nonneg c0' h0
    have q1 := a1 s t hs ht l; have q2 := b1 s t hs ht l; have q3 := c1 s t hs ht l
    by_cases z : s = t
    · subst z; rw [dist_self]; grind
    · have sum : (a : K) * (t - s) + (b : K) * (t - s) + (c : K) * (t - s) < 1 := by
        have : 0 < t - s := by grind
        clear q1 q2 q3 p1 p2 p3; grind
      simp only [dist]
      generalize (a : K) * (t - s) = u at *; generalize (b : K) * (t - s) = v at *; generalize (c : K) * (t - s) = w at *
      have r1 := (mul_between q1.1 q1.2 q1.1 q1.2).2; have r2 := (mul_between q2.1 q2.2 q2.1 q2.2).2; have r3 := (mul_between q3.1 q3.2 q3.1 q3.2).2
      have m1 := OrderedRing.mul_nonneg p1 p2; have m2 := OrderedRing.mul_nonneg p1 p3; have m3 := OrderedRing.mul_nonneg p2 p3
      have s0 : 0 ≤ u + v + w := by grind
      have m4 := OrderedRing.mul_nonneg s0 (show 0 ≤ 1 - (u + v + w) by grind)
      clear q1 q2 q3 k; grind
  have both : ∀ s t, During s → During t → dist (x t) (x s) < (d : K) * d → m.solid (x s) → m.solid (x t) := fun s t hs _ k =>
    ball_same m h (x s) d (fun p l k => by have := far s hs p k; grind) (by rw [dist_self]; grind) k
  exact by_steps (fun t => m.solid (x 0) ↔ m.solid (x t)) (a + b + c + 1) (by omega)
    (fun s t hs ht l k i => i.trans ⟨both s t hs ht (near s t hs ht l k), both t s ht hs (by rw [dist_comm]; exact near s t hs ht l k)⟩) Iff.rfl

structure TameTurn (q : K → Quat K) : Prop where
  a : Tame fun t => (q t).a
  b : Tame fun t => (q t).b
  c : Tame fun t => (q t).c
  d : Tame fun t => (q t).d
theorem TameTurn.back {q : K → Quat K} (h : TameTurn q) : TameTurn fun t => (q t).turnedBack := ⟨h.a, h.b.neg, h.c.neg, h.d.neg⟩
theorem pose_tame {q : K → Quat K} {c e : K → V K} (hq : TameTurn q) (low : ∀ t, During t → 1 ≤ (1+1) * (q t).size (q t)) (hc : TamePath c) (he : TamePath e)
    {v : V K} (hv : Small v.x ∧ Small v.y ∧ Small v.z) : TamePath fun t => pose (q t) (c t) (e t) v := by
  have aa := hq.a.mul hq.a; have bb := hq.b.mul hq.b; have cc := hq.c.mul hq.c; have dd := hq.d.mul hq.d
  have i := ((((aa.add bb).add cc).add dd)).inv (fun t h => low t h)
  have two : Tame fun _ : K => (1 : K) + 1 := by have := (small_int (K := K) 2).tame; rwa [two_ones] at this
  have x := hv.1.tame.sub hc.a; have y := hv.2.1.tame.sub hc.b; have z := hv.2.2.tame.sub hc.c
  have ab := hq.a.mul hq.b; have ac := hq.a.mul hq.c; have ad := hq.a.mul hq.d
  have bc := hq.b.mul hq.c; have bd := hq.b.mul hq.d; have cd := hq.c.mul hq.d
  exact ⟨(i.mul (((((aa.add bb).sub cc).sub dd).mul x).add ((two.mul (bc.sub ad)).mul y) |>.add ((two.mul (bd.add ac)).mul z))).add he.a,
    (i.mul ((((two.mul (bc.add ad)).mul x).add ((((aa.sub bb).add cc).sub dd).mul y)).add ((two.mul (cd.sub ab)).mul z))).add he.b,
    (i.mul ((((two.mul (bd.sub ac)).mul x).add ((two.mul (cd.add ab)).mul y)).add ((((aa.sub bb).sub cc).add dd).mul z))).add he.c⟩
theorem mix_tame (x y : Int) : Tame fun t : K => (1 - t) * (x : K) + t * y := by
  have one : Tame fun _ : K => (1 : K) := by have := (small_int (K := K) 1).tame; rwa [cast_one] at this
  exact ((one.sub tame_time).mul (small_int x).tame).add (tame_time.mul (small_int y).tame)
theorem leg_tame (l : Leg) (h : l.sane = true) (c : P) {v : V K} (hv : Small v.x ∧ Small v.y ∧ Small v.z) :
    TamePath (fun t => l.at c t v) ∧ TamePath (fun t => l.back c t v) := by
  have q : TameTurn fun t : K => mixQ t l.q.k l.r.k := ⟨mix_tame _ _, mix_tame _ _, mix_tame _ _, mix_tame _ _⟩
  have e : TamePath fun t : K => mixV t l.e.v l.f.v := ⟨mix_tame _ _, mix_tame _ _, mix_tame _ _⟩
  have m : TamePath fun _ : K => (c.v : V K) := ⟨(small_int _).tame, (small_int _).tame, (small_int _).tame⟩
  have low := fun t (d : During (K := K) t) => size_half l h t d.1 d.2
  exact ⟨pose_tame q low m e hv, pose_tame q.back (fun t d => by have := low t d; simp only [Quat.size, Quat.turnedBack] at *; grind) e m hv⟩

/-! ## No point of the solid is without bounds -/
theorem corners_under (l : List P) : ∃ m : Int, 0 ≤ m ∧ ∀ a ∈ l, (-m ≤ a.x ∧ a.x ≤ m) ∧ (-m ≤ a.y ∧ a.y ≤ m) ∧ (-m ≤ a.z ∧ a.z ≤ m) := by
  induction l with
  | nil => exact ⟨0, by omega, fun a h => absurd h List.not_mem_nil⟩
  | cons b l ih =>
    obtain ⟨m, m0, h⟩ := ih
    refine ⟨m + b.x.natAbs + b.y.natAbs + b.z.natAbs, by omega, fun a ha => ?_⟩
    rcases List.mem_cons.1 ha with rfl | ha
    · omega
    · have := h a ha; omega
theorem solid_small (m : Mesh) (h : m.closed = true) (v : V K) (s : m.solid v) : Small v.x ∧ Small v.y ∧ Small v.z := by
  obtain ⟨n, n0, k⟩ := corners_under (m.faces.flatMap fun f => [m.corner f.1, m.corner f.2.1, m.corner f.2.2])
  let z : Zone := ⟨(false, false, false), ⟨-n, -n, -n⟩, ⟨n, n, n⟩, 0⟩
  have w : m.withinAt z = true := by
    simp only [Mesh.withinAt, h, Bool.true_and, List.all_eq_true]
    intro f hf
    have at' : ∀ i, (i = f.1 ∨ i = f.2.1 ∨ i = f.2.2) → z.has (m.corner i) = true := by
      intro i hi
      have := k (m.corner i) (List.mem_flatMap.2 ⟨f, hf, by rcases hi with rfl | rfl | rfl <;> simp⟩)
      simp [Zone.has, z, sideIn]; omega
    rw [at' _ (.inl rfl), at' _ (.inr (.inl rfl)), at' _ (.inr (.inr rfl))]; rfl
  obtain ⟨a, b, c, _⟩ := within_sound m z w v s
  have a := a rfl; have b := b rfl; have c := c rfl
  simp only [z, cast_neg] at a b c
  exact ⟨⟨n, n0, a⟩, ⟨n, n0, b⟩, ⟨n, n0, c⟩⟩
theorem skin_solid (m : Mesh) (p : V K) (h : m.skin p) : m.solid p := counted_solid m p (.inl h)

/-! ## Parts that never meet -/
/-- **Skins that keep their distance on the whole leg, and parts that keep it at its start, keep it at every time of it.** -/
theorem leg_apart (A B : Mesh) (hA : A.closed = true) (hB : B.closed = true) (d : Int) (hd : 0 < d) (l : Leg) (c : P) (h : l.sane = true)
    (far : ∀ t : K, During t → ∀ p q : V K, A.skin p → B.skin q → (d : K) * d ≤ dist p (l.at c t q))
    (first : ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (l.at c 0 w)) :
    ∀ t : K, During t → ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (l.at c t w) := by
  have dd := cast_lt (K := K) (Int.mul_pos hd hd); rw [cast_zero, cast_mul] at dd
  have mo : ∀ t : K, During t → Motion (1 : K) (l.at c t) (l.back c t) := fun t k => leg_motion l h c t k.1 k.2
  have over : ∀ t : K, During t → ∀ v w : V K, dist v (l.at c t w) = dist w (l.back c t v) := by
    intro t k v w
    have := (mo t k).dist (l.back c t v) w
    rw [(mo t k).redo] at this; rw [this, dist_comm]; grind
  have zero : During (0 : K) := ⟨by grind, by have := OrderedRing.zero_lt_one (R := K); grind⟩
  -- The skin of the one is never in the other.
  have ba : ∀ t : K, During t → ∀ q : V K, B.skin q → ¬ A.solid (l.at c t q) := by
    intro t k q hq s
    have := (kept_side A hA (fun t => l.at c t q) (leg_tame l h c (solid_small B hB q (skin_solid B q hq))).1 d hd (fun t k p hp => far t k p q hp hq) t k).2 s
    have := first _ q this (skin_solid B q hq); rw [dist_self] at this; grind
  intro t k v w sv sw
  refine Classical.byContradiction fun no => ?_
  -- What is in the one, or near a point of the other, is never on the skin of the other as that goes by.
  have off : ∀ s : K, During s → ∀ q, B.skin q → (d : K) * d ≤ dist q (l.back c s v) := by
    intro s ks q hq
    refine Classical.byContradiction fun no => ba s ks q hq ?_
    refine ball_same A hA (l.at c s q) d (fun p l' hp => ?_) (x := v) (by rw [over s ks]; grind) (by rw [dist_self]; exact dd) sv
    have := far s ks p q hp hq; grind
  have now : B.solid (l.back c t v) := ball_same B hB (l.back c t v) d (fun p l' hp => by have := off t k p hp; grind) (by rw [← over t k]; grind) (by rw [dist_self]; exact dd) sw
  have then' := (kept_side B hB (fun t => l.back c t v) (leg_tame l h c (solid_small A hA v sv)).2 d hd off t k).2 now
  have := first v _ sv then'
  rw [(mo 0 zero).redo, dist_self] at this; grind
end Geo
#print axioms Geo.pose_motion
#print axioms Geo.size_cast
#print axioms Geo.mix_size
#print axioms Geo.size_half
#print axioms Geo.leg_motion
#print axioms Geo.pose_dot
#print axioms Geo.mix_seen
#print axioms Geo.weighed
#print axioms Geo.beyond_at
#print axioms Geo.posed_beyond
#print axioms Geo.slab_gap
#print axioms Geo.pairs_on
#print axioms Geo.small_int
#print axioms Geo.Small.tame
#print axioms Geo.tame_time
#print axioms Geo.Tame.add
#print axioms Geo.Tame.neg
#print axioms Geo.Tame.sub
#print axioms Geo.mul_between
#print axioms Geo.Tame.mul
#print axioms Geo.two_ones
#print axioms Geo.Tame.inv
#print axioms Geo.by_steps
#print axioms Geo.ball_same
#print axioms Geo.kept_side
#print axioms Geo.TameTurn.back
#print axioms Geo.pose_tame
#print axioms Geo.mix_tame
#print axioms Geo.leg_tame
#print axioms Geo.corners_under
#print axioms Geo.solid_small
#print axioms Geo.skin_solid
#print axioms Geo.leg_apart
