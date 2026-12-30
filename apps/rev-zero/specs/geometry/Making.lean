import Gap
/-! What can be made: walls that are thick enough, and undersides that print without support. Both are about the triangles as
they are, with a normal of whole numbers for each, so nothing is rounded. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-- Straight out of a triangle, as long as twice its area. -/
def P.cross (a b : P) : P := ⟨a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x⟩
def Mesh.out (m : Mesh) (f : Face) : P := ((m.corner f.2.1).sub (m.corner f.1)).cross ((m.corner f.2.2).sub (m.corner f.1))

/-! ## A step that is steep enough -/
def lenV (v : V K) : K := dotV v v
theorem len_nonneg (v : V K) : 0 ≤ lenV v := by
  have := square_nonneg v.x; have := square_nonneg v.y; have := square_nonneg v.z; simp only [lenV, dotV]; grind
/-- `up` is away from the bed, which reaches to `bed` along it. A step may lean from straight down as far as the angle whose
cosine, squared, is `num / den`. -/
structure Print where
  up : P
  bed : Int
  num : Int
  den : Int
deriving Repr, Inhabited
def Print.Down (r : Print) (v : V K) : Prop := dotV r.up.v v < 0 ∧ (r.num : K) * (lenV v * lenV r.up.v) ≤ r.den * (dotV r.up.v v * dotV r.up.v v)
/-- Every step down leads to the side where `n` points. -/
def Print.faces (r : Print) (n : P) : Bool :=
  decide (0 < r.num) && decide (r.num ≤ r.den) && decide (r.up.dot n < 0) && decide ((r.den - r.num) * (n.dot n * r.up.dot r.up) < r.den * (r.up.dot n * r.up.dot n))
/-- A step down and a direction that faces down enough go the same way, whatever lies across. -/
theorem ahead_numbers (a b l c e N M D : K) (a0 : a < 0) (b0 : b < 0) (l0 : 0 < l) (c0 : 0 < c) (ce : c ≤ e) (h1 : (e - c) * (N * l) < e * (a * a)) (h2 : c * (M * l) ≤ e * (b * b))
    (cs : l * (l * D - a * b) * (l * (l * D - a * b)) ≤ l * (l * N - a * a) * (l * (l * M - b * b))) (xx : 0 ≤ l * (l * N - a * a)) (yy : 0 ≤ l * (l * M - b * b)) : 0 < D := by
  have cut : ∀ x : K, 0 ≤ l * x → 0 ≤ x := fun x h => Classical.byContradiction fun no => by
    have := OrderedRing.mul_pos l0 (show 0 < -x by grind); grind
  have xx := cut _ xx; have yy := cut _ yy
  have ll := OrderedRing.mul_pos l0 l0
  have cs : (l * D - a * b) * (l * D - a * b) ≤ (l * N - a * a) * (l * M - b * b) := by
    refine Classical.byContradiction fun no => ?_
    have := OrderedRing.mul_pos ll (show 0 < (l * D - a * b) * (l * D - a * b) - (l * N - a * a) * (l * M - b * b) by grind); grind
  have ab := OrderedRing.mul_pos (show 0 < -a by grind) (show 0 < -b by grind)
  have aa := OrderedRing.mul_pos (show 0 < -a by grind) (show 0 < -a by grind)
  have bb := OrderedRing.mul_pos (show 0 < -b by grind) (show 0 < -b by grind)
  refine Classical.byContradiction fun no => ?_
  have ld := OrderedRing.mul_nonneg (show 0 ≤ l by grind) (show 0 ≤ -D by grind)
  have s : (a * b) * (a * b) ≤ (l * D - a * b) * (l * D - a * b) := by
    have := sq_le (show 0 ≤ a * b by grind) (show a * b ≤ -(l * D - a * b) by grind); grind
  generalize hX : l * N - a * a = X at *; generalize hY : l * M - b * b = Y at *
  have p1 : c * Y ≤ (e - c) * (b * b) := by rw [← hY]; clear hX hY cs s xx yy ld cut; grind
  have p2 : (e - c) * X < c * (a * a) := by rw [← hX]; clear hX hY cs s xx yy ld cut p1; grind
  have q1 := OrderedRing.mul_nonneg xx (show 0 ≤ (e - c) * (b * b) - c * Y by grind)
  have q2 := OrderedRing.mul_pos (show 0 < b * b by grind) (show 0 < c * (a * a) - (e - c) * X by grind)
  have q3 := OrderedRing.mul_nonneg (show 0 ≤ c by grind) (show 0 ≤ X * Y - a * b * (a * b) by grind)
  clear hX hY p1 p2 h1 h2 cs s; grind
theorem faces_sound (r : Print) (n : P) (h : r.faces n = true) (v : V K) (d : r.Down v) : 0 < dotV n.v v := by
  simp only [Print.faces, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
  have h1 := cast_lt (K := K) h1; have h2 := cast_le (K := K) h2; have h3 := cast_lt (K := K) h3; have h4 := cast_lt (K := K) h4
  simp only [cast_mul, cast_sub, cast_zero] at h1 h3 h4; rw [← dot_v] at h3; rw [← dot_v, ← dot_v, ← dot_v] at h4
  obtain ⟨d1, d2⟩ := d
  simp only [lenV] at d2
  -- What of the two lies across `up`.
  let a := dotV (r.up.v : V K) n.v; let b := dotV (r.up.v : V K) v; let l := dotV (r.up.v : V K) r.up.v
  let x : V K := ⟨l*(n.v : V K).x - a*(r.up.v : V K).x, l*(n.v : V K).y - a*(r.up.v : V K).y, l*(n.v : V K).z - a*(r.up.v : V K).z⟩
  let y : V K := ⟨l*v.x - b*(r.up.v : V K).x, l*v.y - b*(r.up.v : V K).y, l*v.z - b*(r.up.v : V K).z⟩
  have ex : lenV x = l * (l * dotV n.v n.v - a * a) := by simp only [lenV, dotV, x, a, l]; grind
  have ey : lenV y = l * (l * dotV v v - b * b) := by simp only [lenV, dotV, y, b, l]; grind
  have exy : dotV x y = l * (l * dotV n.v v - a * b) := by simp only [dotV, x, y, a, b, l]; grind
  have cs : dotV x y * dotV x y ≤ lenV x * lenV y := by
    have := mix3_le (true, true, true) x y
    simp only [mix3, sq3, ite_true] at this; simp only [lenV, dotV]; grind
  have l0 : 0 ≤ l := len_nonneg r.up.v
  have xx := len_nonneg x; have yy := len_nonneg y
  rw [ex] at cs xx; rw [ey] at cs yy; rw [exy] at cs
  change a < 0 at h3; change b < 0 at d1
  change _ * (_ * l) < _ * (a * a) at h4; change _ * (_ * l) ≤ _ * (b * b) at d2
  generalize dotV (n.v : V K) n.v = N at *; generalize dotV v v = M at *; generalize dotV (n.v : V K) v = D at *
  have l1 : 0 < l := by
    by_cases z : l = 0
    · exfalso
      have : a * a ≤ l * lenV n.v := by
        have := mix3_le (true, true, true) (r.up.v : V K) n.v; simp only [mix3, sq3, ite_true] at this
        simp only [a, l, lenV, dotV]; grind
      rw [z] at this
      have := OrderedRing.mul_pos (show 0 < -a by grind) (show 0 < -a by grind); grind
    · grind
  clear ex ey exy; clear_value a b l; clear x y
  exact ahead_numbers a b l r.num r.den N M D h3 d1 l1 h1 h2 h4 d2 cs xx yy

/-! ## Walls -/
/-- How near to square a line has to meet a face to go through a wall: the cosine of the angle, squared, is `num / den`. -/
structure Square where
  num : Int
  den : Int
deriving Repr, Inhabited
def Square.sane (c : Square) : Bool := decide (0 < c.den) && decide (c.den < c.num + c.num) && decide (c.num ≤ c.den)
/-- The line `u` leaves a face with the normal `n` on the side where it points, near to square. -/
def Leaves (c : Square) (n u : V K) : Prop := 0 < dotV n u ∧ (c.num : K) * (lenV n * lenV u) ≤ c.den * (dotV n u * dotV n u)
def V.back (v : V K) : V K := ⟨-v.x, -v.y, -v.z⟩
/-- **A wall that is too thin**: a straight line shorter than `w` that goes in through one face and out through another, near to
square to both. Where two faces meet at a sharp angle, the edge between them is such a wall. -/
def Thin (m : Mesh) (c : Square) (w : K) (p q : V K) : Prop :=
  ∃ f ∈ m.faces, ∃ g ∈ m.faces, m.on f p ∧ m.on g q ∧ Leaves c (m.out f).v (p.plus (-1) q) ∧ Leaves c (m.out g).v (q.plus (-1) p) ∧ dist p q < w * w
/-- The two faces are turned too far from each other for one line to go through both, near to square. -/
def Square.skew (c : Square) (n k : P) : Bool :=
  let x := - n.dot k; let r := c.num + c.num - c.den
  decide (x ≤ 0) || decide ((x * c.den) * (x * c.den) < (r * n.dot n) * (r * k.dot k))
/-- All of `g` is in front of `f`, or all of `f` is in front of `g`. -/
def Mesh.ahead (m : Mesh) (f g : Face) : Bool :=
  let n := m.out f
  [m.corner g.1, m.corner g.2.1, m.corner g.2.2].all fun b => decide (n.dot (m.corner f.1) ≤ n.dot b)
/-- Whatever leaves the face `o` near to square goes on along `n`. -/
def Square.sees (c : Square) (n o : P) : Bool := (⟨⟨-o.x, -o.y, -o.z⟩, 0, c.num, c.den⟩ : Print).faces n
/-- Why no line that goes through two triangles is too short: a slab parts them, they are turned too far from each other, or a plane
parts them that every line through the one, or through the other, would have to cross the wrong way. -/
inductive Walls
  | apart (n : P) (k m : Int)
  | turned
  | aside (n : P) (k : Int)
  | first (i : Nat) (a b : Walls)
  | second (i : Nat) (a b : Walls)
deriving Repr, Inhabited
def Walls.hold (m : Mesh) (c : Square) (w : Int) : Walls → List Face → List Face → Bool
  | apart n k t, r, s => decide (0 < t) && decide (w*w * n.dot n ≤ t*t) && r.all (m.upTo n k) && s.all (m.from n (k + t))
  | turned, r, s => r.all fun f => s.all fun g => c.skew (m.out f) (m.out g) || m.ahead f g || m.ahead g f
  | aside n k, r, s => r.all (m.upTo n k) && s.all (m.from n k)
    && (r.all (fun f => c.sees n (m.out f)) || s.all fun g => c.sees ⟨-n.x, -n.y, -n.z⟩ (m.out g))
  | first i a b, r, s => a.hold m c w (r.take i) s && b.hold m c w (r.drop i) s
  | second i a b, r, s => a.hold m c w r (s.take i) && b.hold m c w r (s.drop i)
def Mesh.thickAt (m : Mesh) (c : Square) (w : Int) (e : Walls) : Bool := c.sane && e.hold m c w m.faces m.faces
theorem dot_back (n u : V K) : dotV n u.back = - dotV n u := by simp only [dotV, V.back]; grind
/-- The same in numbers: `a` and `b` are the shares along a line of length `l`, `N`, `M` and `D` the products. -/
theorem near_numbers (a b l c e N M D : K) (a0 : 0 < a) (b0 : 0 < b) (l0 : 0 < l) (e0 : 0 < e) (r0 : e < c + c) (n0 : 0 ≤ N) (m0 : 0 ≤ M)
    (h1 : c * (N * l) ≤ e * (a * a)) (h2 : c * (M * l) ≤ e * (b * b)) (cs : l * (l * D - a * b) * (l * (l * D - a * b)) ≤ l * (l * N - a * a) * (l * (l * M - b * b)))
    (xx : 0 ≤ l * (l * N - a * a)) (yy : 0 ≤ l * (l * M - b * b)) : 0 < D ∧ ((c + c - e) * N) * ((c + c - e) * M) ≤ (D * e) * (D * e) := by
  have cut : ∀ x : K, 0 ≤ l * x → 0 ≤ x := fun x h => Classical.byContradiction fun no => by
    have := OrderedRing.mul_pos l0 (show 0 < -x by grind); grind
  have xx := cut _ xx; have yy := cut _ yy
  have aa := OrderedRing.mul_pos a0 a0; have bb := OrderedRing.mul_pos b0 b0
  have ll := OrderedRing.mul_pos l0 l0
  have cs : (l * D - a * b) * (l * D - a * b) ≤ (l * N - a * a) * (l * M - b * b) := by
    refine Classical.byContradiction fun no => ?_
    have := OrderedRing.mul_pos ll (show 0 < (l * D - a * b) * (l * D - a * b) - (l * N - a * a) * (l * M - b * b) by grind); grind
  have ce : c ≤ e := by
    refine Classical.byContradiction fun no => ?_
    have := OrderedRing.mul_nonneg (show 0 ≤ c by grind) xx
    have := OrderedRing.mul_pos (show 0 < c - e by grind) aa; grind
  have p0 : 0 ≤ l * N := by grind
  have q0 : 0 ≤ l * M := by grind
  have n1 := Number.sqrt_nonneg (l * N); have n2 := Number.sqrt_sq (l * N) p0
  have m1 := Number.sqrt_nonneg (l * M); have m2 := Number.sqrt_sq (l * M) q0
  generalize Number.sqrt (l * N) = n at *; generalize Number.sqrt (l * M) = m at *
  have npos : 0 < n := by
    refine Classical.byContradiction fun no => ?_
    have : n = 0 := by grind
    subst this; grind
  have mpos : 0 < m := by
    refine Classical.byContradiction fun no => ?_
    have : m = 0 := by grind
    subst this; grind
  have z0 := OrderedRing.mul_pos npos mpos
  have ab := OrderedRing.mul_pos a0 b0
  -- Along the line they share enough,
  have g1 : c * (n * m) ≤ e * (a * b) := by
    refine le_of_sq_le (OrderedRing.mul_nonneg (by grind) (by grind)) ?_
    have w1 := OrderedRing.mul_nonneg (show 0 ≤ e * (a * a) - c * (n * n) by rw [n2]; grind) (show 0 ≤ e * (b * b) by have := OrderedRing.mul_pos e0 bb; grind)
    have w2 := OrderedRing.mul_nonneg (show 0 ≤ e * (b * b) - c * (m * m) by rw [m2]; grind) (show 0 ≤ c * (n * n) by have := OrderedRing.mul_nonneg (show 0 ≤ c by grind) (square_nonneg n); grind)
    clear cs h1 h2 n2 m2 xx yy; grind
  -- and across it they cannot pull apart by more than what is left.
  have g2 : -((e - c) * (n * m)) ≤ e * (l * D - a * b) := by
    have : -(e * (l * D - a * b)) ≤ (e - c) * (n * m) := by
      refine le_of_sq_le (OrderedRing.mul_nonneg (by grind) (by grind)) ?_
      have w1 : 0 ≤ (e - c) * (n * n) - e * (n * n - a * a) := by rw [n2]; grind
      have w2 : 0 ≤ (e - c) * (m * m) - e * (m * m - b * b) := by rw [m2]; grind
      rw [← n2, ← m2] at cs; rw [← n2] at xx; rw [← m2] at yy
      have e1 := OrderedRing.mul_nonneg (show 0 ≤ e by grind) xx; have e2 := OrderedRing.mul_nonneg (show 0 ≤ e by grind) yy
      have v1 := OrderedRing.mul_nonneg w1 (show 0 ≤ (e - c) * (m * m) by grind)
      have v2 := OrderedRing.mul_nonneg w2 e1
      have v3 := OrderedRing.mul_nonneg (square_nonneg e) (show 0 ≤ (n * n - a * a) * (m * m - b * b) - (l * D - a * b) * (l * D - a * b) by grind)
      clear cs h1 h2 n2 m2 g1 w1 w2 e1 e2; grind
    grind
  have g3 : (c + c - e) * (n * m) ≤ e * (l * D) := by clear cs h1 h2 n2 m2 xx yy; grind
  have r1 := OrderedRing.mul_pos (show 0 < c + c - e by grind) z0
  constructor
  · refine Classical.byContradiction fun no => ?_
    have := OrderedRing.mul_nonneg (show 0 ≤ e * l by have := OrderedRing.mul_pos e0 l0; grind) (show 0 ≤ -D by grind); grind
  · have s := sq_le (by grind) g3
    refine Classical.byContradiction fun no => ?_
    have := OrderedRing.mul_pos ll (show 0 < ((c + c - e) * N) * ((c + c - e) * M) - (D * e) * (D * e) by grind)
    have e1 : (c + c - e) * (n * m) * ((c + c - e) * (n * m)) = (l * l) * (((c + c - e) * N) * ((c + c - e) * M)) := by
      have : (c + c - e) * (n * m) * ((c + c - e) * (n * m)) = (c + c - e) * (c + c - e) * ((n * n) * (m * m)) := by grind
      rw [this, n2, m2]; grind
    rw [e1] at s; clear e1 cs g1 g2 g3 h1 h2 n2 m2 xx yy; grind
/-- Two directions near to a third are near to each other. -/
theorem near_both (n k u : V K) (c e : K) (e0 : 0 < e) (r0 : e < c + c) (hn : 0 < dotV n u) (hk : 0 < dotV k u)
    (h1 : c * (lenV n * lenV u) ≤ e * (dotV n u * dotV n u)) (h2 : c * (lenV k * lenV u) ≤ e * (dotV k u * dotV k u)) :
    0 < dotV n k ∧ ((c + c - e) * lenV n) * ((c + c - e) * lenV k) ≤ (dotV n k * e) * (dotV n k * e) := by
  -- Along `u` both have a share, and what is left of them, across it, is small.
  let a := dotV n u; let b := dotV k u; let l := lenV u
  let x : V K := ⟨l*n.x - a*u.x, l*n.y - a*u.y, l*n.z - a*u.z⟩
  let y : V K := ⟨l*k.x - b*u.x, l*k.y - b*u.y, l*k.z - b*u.z⟩
  have ex : lenV x = l * (l * lenV n - a * a) := by simp only [lenV, dotV, x, a, l]; grind
  have ey : lenV y = l * (l * lenV k - b * b) := by simp only [lenV, dotV, y, b, l]; grind
  have exy : dotV x y = l * (l * dotV n k - a * b) := by simp only [lenV, dotV, x, y, a, b, l]; grind
  have cs : dotV x y * dotV x y ≤ lenV x * lenV y := by
    have := mix3_le (true, true, true) x y
    simp only [mix3, sq3, ite_true] at this; simp only [lenV, dotV]; grind
  have l0 : 0 ≤ l := len_nonneg u
  have l1 : l ≠ 0 := by
    intro z
    have : dotV n u * dotV n u ≤ lenV n * lenV u := by
      have := mix3_le (true, true, true) n u; simp only [mix3, sq3, ite_true] at this; simp only [lenV, dotV]; grind
    rw [show lenV u = 0 from z] at this
    have := OrderedRing.mul_pos hn hn; grind
  have lp : 0 < l := by grind
  have xx := len_nonneg x; have yy := len_nonneg y
  rw [ex] at cs xx; rw [ey] at cs yy; rw [exy] at cs
  have a0 : 0 < a := hn; have b0 : 0 < b := hk
  change c * (lenV n * l) ≤ e * (a * a) at h1; change c * (lenV k * l) ≤ e * (b * b) at h2
  have n0 := len_nonneg n; have k0 := len_nonneg k
  generalize lenV n = N at *; generalize lenV k = M at *; generalize dotV n k = D at *
  clear ex ey exy; clear_value a b l; clear x y hn hk
  exact near_numbers a b l c e N M D a0 b0 lp e0 r0 n0 k0 h1 h2 cs xx yy
theorem sees_sound (c : Square) (n o : P) (h : c.sees n o = true) (u : V K) (l : Leaves c o.v u) : 0 < dotV n.v u := by
  have e : ((⟨-o.x, -o.y, -o.z⟩ : P).v : V K) = o.v.back := by simp only [P.v, V.back, cast_neg]
  refine faces_sound _ n h u ⟨?_, ?_⟩
  · rw [e]; have := l.1; simp only [dotV, V.back] at *; grind
  · have := l.2; rw [e]
    have e1 : lenV (o.v.back : V K) = lenV o.v := by simp only [lenV, dotV, V.back]; grind
    have e2 : dotV (o.v.back : V K) u * dotV o.v.back u = dotV o.v u * dotV o.v u := by simp only [dotV, V.back]; grind
    rw [e1, e2]; grind
theorem thick_pairs (m : Mesh) (c : Square) (w : Int) (hc : c.sane = true) (e : Walls) : ∀ r s : List Face, e.hold m c w r s = true →
    ∀ f ∈ r, ∀ g ∈ s, ∀ p q : V K, m.on f p → m.on g q → Leaves c (m.out f).v (p.plus (-1) q) → Leaves c (m.out g).v (q.plus (-1) p) → (w : K) * w ≤ dist p q := by
  simp only [Square.sane, Bool.and_eq_true, decide_eq_true_eq] at hc
  obtain ⟨⟨c1, c2⟩, c3⟩ := hc
  have c1 := cast_lt (K := K) c1; have c2 := cast_lt (K := K) c2; rw [cast_zero] at c1; rw [cast_add] at c2
  induction e with
  | apart n k t =>
    intro r s h f hf g hg p q hp hq _ _
    have := pairs_sound (K := K) m m w (.apart n k t) r s h f hf g hg p q hp hq; exact this
  | turned =>
    intro r s h f hf g hg p q hp hq a b
    have h := List.all_eq_true.1 (List.all_eq_true.1 h f hf) g hg
    simp only [Bool.or_eq_true] at h
    -- A line that goes in through a face does not come from what is in front of it.
    have front : ∀ (f g : Face) (p q : V K), m.ahead f g = true → m.on f p → m.on g q → ¬ 0 < dotV (m.out f).v (p.plus (-1) q) := by
      intro f g p q h hp hq pos
      simp only [Mesh.ahead, List.all_cons, List.all_nil, Bool.and_true, Bool.and_eq_true, decide_eq_true_eq] at h
      have low := face_beyond (K := K) (m.out f).v (((m.out f).dot (m.corner f.1) : Int) : K) _ _ _ q hq
        (by rw [dot_v]; exact cast_le h.1) (by rw [dot_v]; exact cast_le h.2.1) (by rw [dot_v]; exact cast_le h.2.2)
      have e1 : (m.out f).dot (m.corner f.2.1) = (m.out f).dot (m.corner f.1) := by simp only [Mesh.out, P.cross, P.sub, P.dot]; grind
      have e2 : (m.out f).dot (m.corner f.2.2) = (m.out f).dot (m.corner f.1) := by simp only [Mesh.out, P.cross, P.sub, P.dot]; grind
      have high := up_to m (m.out f) ((m.out f).dot (m.corner f.1)) f (by simp only [Mesh.upTo, e1, e2, Int.le_refl, decide_true, Bool.and_self]) p hp
      have : dotV (m.out f).v (p.plus (-1) q) = dotV (m.out f).v p - dotV (m.out f).v q := by simp only [dotV, V.plus]; grind
      grind
    rcases h with (h | h) | h
    · exfalso
      have flip : (p.plus (-1) q : V K) = (q.plus (-1) p).back := by apply vext <;> simp only [V.plus, V.back] <;> grind
      -- Seen along the line, the one normal and the other one turned round are near to each other.
      have a' : 0 < dotV (m.out f).v.back (q.plus (-1) p) := by
        have := a.1; rw [flip, dot_back] at this
        have e : dotV (m.out f).v.back (q.plus (-1) p) = - dotV (m.out f).v (q.plus (-1) p) := by simp only [dotV, V.back]; grind
        rw [e]; exact this
      have a2 := a.2
      have e1 : lenV (p.plus (-1) q) = lenV (q.plus (-1) p) := by simp only [lenV, dotV, V.plus]; grind
      have e2 : lenV (m.out f).v.back = lenV ((m.out f).v : V K) := by simp only [lenV, dotV, V.back]; grind
      have e3 : dotV (m.out f).v (p.plus (-1) q) = dotV (m.out f).v.back (q.plus (-1) p) := by simp only [dotV, V.back, V.plus]; grind
      rw [e1, e3, ← e2] at a2
      obtain ⟨n1, n2⟩ := near_both _ _ _ _ _ c1 c2 a' b.1 a2 b.2
      have e4 : dotV (m.out f).v.back (m.out g).v = ((-(m.out f).dot (m.out g) : Int) : K) := by rw [cast_neg, ← dot_v]; simp only [dotV, V.back]; grind
      rw [e2, e4, lenV, lenV, dot_v, dot_v] at n2; rw [e4] at n1
      simp only [Square.skew, Bool.or_eq_true, decide_eq_true_eq] at h
      rcases h with h | h
      · have := cast_le (K := K) h; rw [cast_zero] at this; grind
      · have := cast_lt (K := K) h; simp only [cast_mul, cast_add, cast_sub] at this; grind
    · exact absurd a.1 (front f g p q h hp hq)
    · exact absurd b.1 (front g f q p h hq hp)
  | aside n k =>
    intro r s h f hf g hg p q hp hq a b
    simp only [Walls.hold, Bool.and_eq_true, Bool.or_eq_true] at h
    have h1 := up_to (K := K) m n k f (List.all_eq_true.1 h.1.1 f hf) p hp
    have h2 := from_on (K := K) m n k g (List.all_eq_true.1 h.1.2 g hg) q hq
    exfalso
    rcases h.2 with h | h
    · have := sees_sound c n _ (List.all_eq_true.1 h f hf) _ a; simp only [dotV, V.plus] at *; grind
    · have := sees_sound c _ _ (List.all_eq_true.1 h g hg) _ b; simp only [dotV, V.plus, P.v, cast_neg] at *; grind
  | first i a b iha ihb =>
    intro r s h f hf
    simp only [Walls.hold, Bool.and_eq_true] at h
    rw [← List.take_append_drop i r] at hf
    exact (List.mem_append.1 hf).elim (iha _ _ h.1 f) (ihb _ _ h.2 f)
  | second i a b iha ihb =>
    intro r s h f hf g hg
    simp only [Walls.hold, Bool.and_eq_true] at h
    rw [← List.take_append_drop i s] at hg
    exact (List.mem_append.1 hg).elim (iha _ _ h.1 f hf g) (ihb _ _ h.2 f hf g)
/-- **What passes has no wall thinner than `w`.** -/
theorem thick_sound (m : Mesh) (c : Square) (w : Int) (e : Walls) (h : m.thickAt c w e = true) (p q : V K) : ¬ Thin m c (w : K) p q := by
  simp only [Mesh.thickAt, Bool.and_eq_true] at h
  intro ⟨f, hf, g, hg, hp, hq, a, b, near⟩
  have := thick_pairs m c w h.1 e _ _ h.2 f hf g hg p q hp hq a b; grind
/-- Two places, one on each side of a wall that is too thin. -/
def Mesh.thinAt (m : Mesh) (c : Square) (w : Int) (p q : Spot) : Bool :=
  let u := (q.times m).sub (p.times m)
  let f := m.out (m.faces.getD p.f (0, 0, 0)); let g := m.out (m.faces.getD q.f (0, 0, 0))
  let near (n : P) (x : Int) : Bool := decide (0 < x) && decide ((c.num * n.dot n) * u.dot u ≤ (x * c.den) * x)
  p.sane m && q.sane m && p.all == q.all && near f (-(f.dot u)) && near g (g.dot u) && decide (u.dot u < w*w * (p.all*p.all))
theorem spot_on (q : Spot) (m : Mesh) (h : q.sane m = true) : m.faces.getD q.f (0, 0, 0) ∈ m.faces ∧ m.on (m.faces.getD q.f (0, 0, 0)) (q.at m : V K) := by
  simp only [Spot.sane, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩ := h
  have k2 := cast_le (K := K) h2; have k3 := cast_le (K := K) h3; have k4 := cast_le (K := K) h4; have k5 := cast_lt (K := K) h5
  rw [cast_zero] at k2 k3 k4 k5
  have inv : 0 < (q.all : K)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 k5
  have one : (q.all : K) * (q.all : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have sum : (q.all : K) = q.s + q.t + q.u := by simp only [Spot.all, cast_add]
  refine ⟨by simp only [List.getD, List.getElem?_eq_getElem h1, Option.getD_some]; exact List.getElem_mem h1,
    (q.s : K) * (q.all : K)⁻¹, (q.t : K) * (q.all : K)⁻¹, (q.u : K) * (q.all : K)⁻¹, OrderedRing.mul_nonneg k2 (by grind), OrderedRing.mul_nonneg k3 (by grind),
    OrderedRing.mul_nonneg k4 (by grind), by grind, ?_⟩
  simp only [Spot.at, Spot.times, P.from, cast_add, cast_mul]; congr 1 <;> grind
/-- **What is refused is too thin there.** -/
theorem thin_refused (m : Mesh) (c : Square) (w : Int) (p q : Spot) (h : m.thinAt c w p q = true) : Thin m c (w : K) (p.at m) (q.at m) := by
  simp only [Mesh.thinAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4, h5⟩, h6, h7⟩, h8⟩ := h
  obtain ⟨mf, of⟩ := spot_on (K := K) p m h1; obtain ⟨mg, og⟩ := spot_on (K := K) q m h2
  have w0 : 0 < (p.all : K) := by simp only [Spot.sane, Bool.and_eq_true, decide_eq_true_eq] at h1; have := cast_lt (K := K) h1.2; rwa [cast_zero] at this
  have inv : 0 < (p.all : K)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 w0
  have one : (p.all : K) * (p.all : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  generalize hu : (q.times m).sub (p.times m) = u at *
  -- The line is that of the whole numbers, over their size.
  have line : ((q.at m).plus (-1) (p.at m) : V K) = ⟨(p.all : K)⁻¹ * u.x, (p.all : K)⁻¹ * u.y, (p.all : K)⁻¹ * u.z⟩ := by
    subst hu; apply vext <;> simp only [V.plus, Spot.at, P.sub, cast_sub, ← h3] <;> grind
  have back : ((p.at m).plus (-1) (q.at m) : V K) = ⟨-((p.all : K)⁻¹ * u.x), -((p.all : K)⁻¹ * u.y), -((p.all : K)⁻¹ * u.z)⟩ := by
    have : ((p.at m).plus (-1) (q.at m) : V K) = ((q.at m).plus (-1) (p.at m)).back := by apply vext <;> simp only [V.plus, V.back] <;> grind
    rw [this, line]; rfl
  have side : ∀ (n : P) (x : Int) (v : V K), dotV n.v v = (p.all : K)⁻¹ * x → lenV v = (p.all : K)⁻¹ * (p.all : K)⁻¹ * (u.dot u : K) → 0 < x →
      (c.num * n.dot n) * u.dot u ≤ (x * c.den) * x → Leaves c n.v v := by
    intro n x v e1 e2 a b
    have a := cast_lt (K := K) a; have b := cast_le (K := K) b; rw [cast_zero] at a; simp only [cast_mul] at b
    refine ⟨by rw [e1]; exact OrderedRing.mul_pos inv a, ?_⟩
    rw [e1, e2, lenV, dot_v]
    have := OrderedRing.mul_nonneg (show 0 ≤ (p.all : K)⁻¹ * (p.all : K)⁻¹ by have := OrderedRing.mul_pos inv inv; grind) (show 0 ≤ (x : K) * c.den * x - (c.num : K) * (n.dot n : K) * (u.dot u : K) by grind)
    grind
  refine ⟨_, mf, _, mg, of, og, side _ _ _ ?_ ?_ h4 h5, side _ _ _ ?_ ?_ h6 h7, ?_⟩
  · rw [back]; simp only [dotV, P.v, P.dot, cast_neg, cast_add, cast_mul]; grind
  · rw [back]; simp only [lenV, dotV, P.dot, cast_add, cast_mul]; grind
  · rw [line]; simp only [dotV, P.v, P.dot, cast_add, cast_mul]; grind
  · rw [line]; simp only [lenV, dotV, P.dot, cast_add, cast_mul]; grind
  · rw [dist_comm, dist_sq]
    have e : sq3 (true, true, true) ((q.at m).plus (-1) (p.at m) : V K) = (p.all : K)⁻¹ * (p.all : K)⁻¹ * (u.dot u : K) := by
      rw [line]; simp only [sq3, ite_true, P.dot, cast_add, cast_mul]; grind
    rw [e]
    have k := cast_lt (K := K) h8; simp only [cast_mul] at k
    have := OrderedRing.mul_pos (OrderedRing.mul_pos inv inv) (show 0 < (w : K) * w * (p.all * p.all) - (u.dot u : K) by grind)
    have g : (p.all : K)⁻¹ * (p.all : K)⁻¹ * ((w : K) * w * (p.all * p.all)) = w * w := by
      have : (p.all : K)⁻¹ * (p.all : K)⁻¹ * ((w : K) * w * (p.all * p.all)) = w * w * (p.all * (p.all : K)⁻¹) * (p.all * (p.all : K)⁻¹) := by grind
      rw [this, one]; grind
    grind

/-! ## Printing without support -/
/-- On a triangle that looks down. -/
def Print.Under (r : Print) (m : Mesh) (p : V K) : Prop := ∃ f ∈ m.faces, m.on f p ∧ r.up.dot (m.out f) < 0
/-- **A place that is held**: from it a step leads down along the skin, steep enough for the layer below to carry it. -/
def Print.Held (r : Print) (m : Mesh) (p : V K) : Prop := ∃ v : V K, r.Down v ∧ ∃ t : K, 0 < t ∧ ∀ s, 0 < s → s < t → m.skin (p.plus s v)
/-- A step on the triangle `g`: how much more of each corner. -/
structure Step where
  g : Nat
  x : Int
  y : Int
  z : Int
deriving Repr, Inhabited
def Mesh.stepOf (m : Mesh) (g : Face) (s : Step) : P :=
  let a := m.corner g.1; let b := m.corner g.2.1; let c := m.corner g.2.2
  ⟨s.x*a.x + s.y*b.x + s.z*c.x, s.x*a.y + s.y*b.y + s.z*c.y, s.x*a.z + s.y*b.z + s.z*c.z⟩
def Print.down (r : Print) (v : P) : Bool := decide (r.up.dot v < 0) && decide (r.num * (v.dot v * r.up.dot r.up) ≤ r.den * (r.up.dot v * r.up.dot v))
def distinct (f : Face) : Bool := f.1 != f.2.1 && f.2.1 != f.2.2 && f.2.2 != f.1
/-- From every point within the side, or at the corner, that `l` names, the step stays on its triangle. -/
def Print.steps (r : Print) (m : Mesh) (l : List Nat) (s : Step) : Bool :=
  match m.faces[s.g]? with
  | none => false
  | some g => distinct g && l.all (fun i => i == g.1 || i == g.2.1 || i == g.2.2) && s.x + s.y + s.z == 0
    && (l.contains g.1 || decide (0 ≤ s.x)) && (l.contains g.2.1 || decide (0 ≤ s.y)) && (l.contains g.2.2 || decide (0 ≤ s.z)) && r.down (m.stepOf g s)
def Print.low (r : Print) (m : Mesh) (i : Nat) : Bool := decide (r.up.dot (m.corner i) ≤ r.bed)
/-- The steps of one triangle: from within it, from its sides and from its corners. What lies on the bed needs none. -/
structure Steps where
  inner : Step
  ab : Step
  bc : Step
  ca : Step
  a : Step
  b : Step
  c : Step
deriving Repr, Inhabited
def Print.holds (r : Print) (m : Mesh) (f : Face) (s : Steps) : Bool :=
  let ok (l : List Nat) (s : Step) : Bool := l.all (r.low m) || r.steps m l s
  decide (0 ≤ r.up.dot (m.out f)) || (distinct f && ok [f.1, f.2.1, f.2.2] s.inner && ok [f.1, f.2.1] s.ab && ok [f.2.1, f.2.2] s.bc && ok [f.2.2, f.1] s.ca
    && ok [f.1] s.a && ok [f.2.1] s.b && ok [f.2.2] s.c)
def Print.printsAt (r : Print) (m : Mesh) (l : List Steps) : Bool :=
  decide (m.faces.length ≤ l.length) && (m.faces.zip l).all fun f => r.holds m f.1 f.2
def sumK (w : Nat → K) : List Nat → K | [] => 0 | i :: l => w i + sumK w l
/-- Names without repeats, all among three, add up as the three do. -/
theorem sum_three (l : List Nat) (w x : Nat → K) (a b c : Nat) (d1 : a ≠ b) (d2 : b ≠ c) (d3 : c ≠ a) (nd : l.Nodup) (h : ∀ i ∈ l, i = a ∨ i = b ∨ i = c) :
    sumK (fun i => w i * x i) l = (if a ∈ l then w a else 0) * x a + (if b ∈ l then w b else 0) * x b + (if c ∈ l then w c else 0) * x c := by
  induction l with
  | nil => simp only [sumK, List.not_mem_nil, ite_false]; grind
  | cons i l ih =>
    have nd := List.nodup_cons.1 nd
    have ih := ih nd.2 fun j hj => h j (List.mem_cons_of_mem _ hj)
    simp only [sumK, ih]
    rcases h i List.mem_cons_self with rfl | rfl | rfl
    · simp only [List.mem_cons, true_or, ite_true, nd.1, ite_false, Ne.symm d1, d3, false_or]; grind
    · simp only [List.mem_cons, true_or, ite_true, nd.1, ite_false, d1, Ne.symm d2, false_or]; grind
    · simp only [List.mem_cons, true_or, ite_true, nd.1, ite_false, d2, Ne.symm d3, false_or]; grind
def P.times' (p : P) (n : Int) : P := ⟨n * p.x, n * p.y, n * p.z⟩
theorem step_on (m : Mesh) (g : Face) (s : Step) (x y z : K) (x0 : 0 ≤ x) (y0 : 0 ≤ y) (z0 : 0 ≤ z) (one : x + y + z = 1) (sum : s.x + s.y + s.z = 0)
    (hx : 0 < x ∨ 0 ≤ s.x) (hy : 0 < y ∨ 0 ≤ s.y) (hz : 0 < z ∨ 0 ≤ s.z) :
    let a := m.corner g.1; let b := m.corner g.2.1; let c := m.corner g.2.2
    ∃ t : K, 0 < t ∧ ∀ e, 0 < e → e < t → m.on g (V.plus ⟨x*a.x + y*b.x + z*c.x, x*a.y + y*b.y + z*c.y, x*a.z + y*b.z + z*c.z⟩ e (m.stepOf g s).v) := by
  intro a b c
  have one' : ∀ (x : K) (n : Int), 0 ≤ x → (0 < x ∨ 0 ≤ n) → ∃ t : K, 0 < t ∧ ∀ e, 0 < e → e < t → 0 ≤ x + e * n := by
    intro x n x0 h
    rcases h with h | h
    · obtain ⟨t, ht, k⟩ := stays_up x (n : K) h
      exact ⟨t, ht, fun e h1 h2 => by have := k e h1 h2; grind⟩
    · refine ⟨1, OrderedRing.zero_lt_one, fun e h1 _ => ?_⟩
      have h := cast_le (K := K) h; rw [cast_zero] at h
      have := OrderedRing.mul_nonneg (show 0 ≤ e by grind) h; grind
  obtain ⟨t, ht, k⟩ := two_whiles (one' x s.x x0 hx) (two_whiles (one' y s.y y0 hy) (one' z s.z z0 hz))
  refine ⟨t, ht, fun e h1 h2 => ?_⟩
  obtain ⟨k1, k2, k3⟩ := k e h1 h2
  have sum := congrArg (fun n : Int => (n : K)) sum; simp only [cast_add, cast_zero] at sum
  refine ⟨_, _, _, k1, k2, k3, by grind, ?_⟩
  simp only [Mesh.stepOf, V.plus, P.v, P.from, cast_add, cast_mul]; congr 1 <;> grind
theorem down_sound (r : Print) (v : P) (h : r.down v = true) : r.Down (v.v : V K) := by
  simp only [Print.down, Bool.and_eq_true, decide_eq_true_eq] at h
  have a := cast_lt (K := K) h.1; have b := cast_le (K := K) h.2
  rw [cast_zero, ← dot_v] at a; simp only [cast_mul] at b; rw [← dot_v, ← dot_v, ← dot_v] at b
  exact ⟨a, by simp only [lenV]; exact b⟩
/-- A step that passes holds every point that is a true mix of the corners named. -/
theorem steps_sound (r : Print) (m : Mesh) (l : List Nat) (s : Step) (h : r.steps m l s = true) (w : Nat → K) (w0 : ∀ i ∈ l, 0 < w i) (nd : l.Nodup)
    (all : sumK w l = 1) : r.Held m ⟨sumK (fun i => w i * (m.corner i).x) l, sumK (fun i => w i * (m.corner i).y) l, sumK (fun i => w i * (m.corner i).z) l⟩ := by
  unfold Print.steps at h
  split at h
  · simp at h
  · rename_i g hg
    have mem := List.mem_of_getElem? hg
    simp only [Bool.and_eq_true, beq_iff_eq, Bool.or_eq_true, List.all_eq_true, decide_eq_true_eq, List.contains_iff_mem, distinct, bne_iff_ne, ne_eq] at h
    obtain ⟨⟨⟨⟨⟨⟨⟨⟨d1, d2⟩, d3⟩, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩, h7⟩ := h
    let v : Nat → K := fun i => if i ∈ l then w i else 0
    have v0 : ∀ i, 0 ≤ v i := fun i => by by_cases k : i ∈ l <;> simp only [v, k, ite_true, ite_false]; have := w0 i k; grind; grind
    have vp : ∀ (i : Nat) (n : Int), (i ∈ l ∨ 0 ≤ n) → (0 < v i ∨ 0 ≤ n) := fun i n k => k.imp_left fun k => by simp only [v, k, ite_true]; exact w0 i k
    -- What is added up over the names is added up over the corners of the triangle.
    have sums : ∀ x : Nat → K, sumK (fun i => w i * x i) l = v g.1 * x g.1 + v g.2.1 * x g.2.1 + v g.2.2 * x g.2.2 := fun x =>
      sum_three l w x g.1 g.2.1 g.2.2 d1 d2 d3 nd fun i hi => (h2 i hi).elim (fun k => k.elim .inl fun k => .inr (.inl k)) fun k => .inr (.inr k)
    have tot := sums fun _ => 1
    have e1 : sumK (fun i => w i * (1 : K)) l = sumK w l := by congr 1; funext i; grind
    rw [e1, all] at tot
    obtain ⟨t, ht, k⟩ := step_on m g s (v g.1) (v g.2.1) (v g.2.2) (v0 _) (v0 _) (v0 _) (by grind) h3 (vp _ _ h4) (vp _ _ h5) (vp _ _ h6)
    refine ⟨_, down_sound r _ h7, t, ht, fun e a b => ⟨g, mem, ?_⟩⟩
    rw [sums, sums, sums]; exact k e a b
/-- **What passes prints without support**: every place on an underside above the bed has the layer below it to stand on. -/
theorem prints_sound (r : Print) (m : Mesh) (l : List Steps) (h : r.printsAt m l = true) (p : V K) (u : r.Under m p) (above : (r.bed : K) < dotV r.up.v p) :
    r.Held m p := by
  obtain ⟨f, hf, ⟨x, y, z, x0, y0, z0, one, e⟩, face⟩ := u
  simp only [Print.printsAt, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨s, hs⟩ := zipped _ _ h.1 f hf
  have h := List.all_eq_true.1 h.2 _ hs
  simp only [Print.holds, Bool.or_eq_true, decide_eq_true_eq, Bool.and_eq_true] at h
  have h := h.resolve_left (by omega)
  obtain ⟨⟨⟨⟨⟨⟨⟨d, i1⟩, i2⟩, i3⟩, i4⟩, i5⟩, i6⟩, i7⟩ := h
  simp only [distinct, Bool.and_eq_true, bne_iff_ne, ne_eq] at d
  obtain ⟨⟨d1, d2⟩, d3⟩ := d
  let w : Nat → K := fun i => if i = f.1 then x else if i = f.2.1 then y else z
  have w1 : w f.1 = x := by simp only [w, ite_true]
  have w2 : w f.2.1 = y := by simp only [w, ite_true, if_neg (Ne.symm d1)]
  have w3 : w f.2.2 = z := by simp only [w, if_neg d3, if_neg (Ne.symm d2)]
  have at' : p = ⟨x * (m.corner f.1).x + y * (m.corner f.2.1).x + z * (m.corner f.2.2).x, x * (m.corner f.1).y + y * (m.corner f.2.1).y + z * (m.corner f.2.2).y,
      x * (m.corner f.1).z + y * (m.corner f.2.1).z + z * (m.corner f.2.2).z⟩ := by rw [e]; simp only [P.from]; congr 1 <;> grind
  -- Some corner that has a share lies above the bed, or the point would not.
  have go : ∀ (l : List Nat) (s : Step), (l.all (r.low m) = true ∨ r.steps m l s = true) → (∀ i ∈ l, 0 < w i) → l.Nodup → sumK w l = 1 →
      p = ⟨sumK (fun i => w i * (m.corner i).x) l, sumK (fun i => w i * (m.corner i).y) l, sumK (fun i => w i * (m.corner i).z) l⟩ → r.Held m p := by
    intro l s h w0 nd all e
    rcases h with h | h
    · exfalso
      have low : ∀ l : List Nat, (∀ i ∈ l, 0 < w i) → l.all (r.low m) = true →
          dotV r.up.v ⟨sumK (fun i => w i * (m.corner i).x) l, sumK (fun i => w i * (m.corner i).y) l, sumK (fun i => w i * (m.corner i).z) l⟩ ≤ (r.bed : K) * sumK w l := by
        intro l; induction l with
        | nil => intro _ _; simp only [sumK, dotV]; grind
        | cons i l ih =>
          intro w0 h
          simp only [List.all_cons, Bool.and_eq_true, Print.low, decide_eq_true_eq] at h
          have := ih (fun j hj => w0 j (List.mem_cons_of_mem _ hj)) (by simpa only [Print.low] using h.2)
          have k := cast_le (K := K) h.1; rw [← dot_v] at k
          have := OrderedRing.mul_nonneg (show 0 ≤ w i by have := w0 i List.mem_cons_self; grind) (show 0 ≤ (r.bed : K) - dotV r.up.v (m.corner i).v by grind)
          simp only [sumK, dotV, P.v] at *; grind
      have := low l w0 h; rw [← e, all] at this; grind
    · rw [e]; exact steps_sound r m l s h w w0 nd all
  have z' : ∀ q : K, 0 ≤ q → q = 0 ∨ 0 < q := fun q h => by by_cases k : q = 0; exact .inl k; exact .inr (by grind)
  have n1 : [f.1].Nodup ∧ [f.2.1].Nodup ∧ [f.2.2].Nodup ∧ [f.1, f.2.1].Nodup ∧ [f.2.1, f.2.2].Nodup ∧ [f.2.2, f.1].Nodup ∧ [f.1, f.2.1, f.2.2].Nodup := by
    simp only [List.nodup_cons, List.mem_cons, List.not_mem_nil, or_false, not_false_eq_true, List.nodup_nil, and_true]
    exact ⟨trivial, trivial, trivial, d1, d2, d3, fun k => k.elim d1 fun k => d3 k.symm, d2⟩
  obtain ⟨n1, n2, n3, n4, n5, n6, n7⟩ := n1
  rcases z' x x0 with hx | hx <;> rcases z' y y0 with hy | hy <;> rcases z' z z0 with hz | hz
  · exfalso; have := OrderedRing.zero_lt_one (R := K); grind
  · refine go [f.2.2] _ i7 ?_ n3 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq, sumK, w3, at']
    · exact hz
    · grind
    · congr 1 <;> grind
  · refine go [f.2.1] _ i6 ?_ n2 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq, sumK, w2, at']
    · exact hy
    · grind
    · congr 1 <;> grind
  · refine go [f.2.1, f.2.2] _ i3 ?_ n5 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq_or_imp, forall_eq, sumK, w2, w3, at']
    · exact ⟨hy, hz⟩
    · grind
    · congr 1 <;> grind
  · refine go [f.1] _ i5 ?_ n1 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq, sumK, w1, at']
    · exact hx
    · grind
    · congr 1 <;> grind
  · refine go [f.2.2, f.1] _ i4 ?_ n6 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq_or_imp, forall_eq, sumK, w1, w3, at']
    · exact ⟨hz, hx⟩
    · grind
    · congr 1 <;> grind
  · refine go [f.1, f.2.1] _ i2 ?_ n4 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq_or_imp, forall_eq, sumK, w1, w2, at']
    · exact ⟨hx, hy⟩
    · grind
    · congr 1 <;> grind
  · refine go [f.1, f.2.1, f.2.2] _ i1 ?_ n7 ?_ ?_ <;> simp only [List.mem_cons, List.not_mem_nil, or_false, forall_eq_or_imp, forall_eq, sumK, w1, w2, w3, at']
    · exact ⟨hx, hy, hz⟩
    · grind
    · congr 1 <;> grind

/-! ## A place that hangs in the air -/
/-- Around the place, in a ball `z` about it, every triangle keeps to the side of `n` where nothing is below. -/
def Print.hangsAt (r : Print) (m : Mesh) (p : Spot) (n : P) (k : Int) (z : Zone) (planes : List P) : Bool :=
  let f := m.faces.getD p.f (0, 0, 0)
  let q := p.times m; let v := q.sub (z.lo.times' p.all)
  p.sane m && decide (r.up.dot (m.out f) < 0) && decide (r.bed * p.all < r.up.dot q) && r.faces n
  && (p.s == 0 || n.dot (m.corner f.1) == k) && (p.t == 0 || n.dot (m.corner f.2.1) == k) && (p.u == 0 || n.dot (m.corner f.2.2) == k)
  && z.round == (true, true, true) && decide (v.dot v < (z.r * p.all) * (z.r * p.all)) && decide (m.faces.length ≤ planes.length)
  && (m.faces.zip planes).all fun g => m.upTo n k g.1 || z.parted g.2 (m.corner g.1.1) (m.corner g.1.2.1) (m.corner g.1.2.2)
theorem hangs_refused (r : Print) (m : Mesh) (p : Spot) (n : P) (k : Int) (z : Zone) (planes : List P) (h : r.hangsAt m p n k z planes = true) :
    r.Under m (p.at m : V K) ∧ (r.bed : K) < dotV r.up.v (p.at m) ∧ ¬ r.Held m (p.at m : V K) := by
  simp only [Print.hangsAt, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩, h7⟩, h8⟩, h9⟩, h10⟩, h11⟩ := h
  obtain ⟨mf, on⟩ := spot_on (K := K) p m h1
  have w0 : 0 < (p.all : K) := by simp only [Spot.sane, Bool.and_eq_true, decide_eq_true_eq] at h1; have := cast_lt (K := K) h1.2; rwa [cast_zero] at this
  have inv : 0 < (p.all : K)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 w0
  have one : (p.all : K) * (p.all : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have along : ∀ u : P, dotV u.v (p.at m : V K) = (p.all : K)⁻¹ * (u.dot (p.times m) : K) := by
    intro u; simp only [dotV, P.v, Spot.at, P.dot, cast_add, cast_mul, Field.div_eq_mul_inv]; grind
  refine ⟨⟨_, mf, on, h2⟩, ?_, ?_⟩
  · rw [along]
    have k := cast_lt (K := K) h3; rw [cast_mul] at k
    have := OrderedRing.mul_pos inv (show 0 < (r.up.dot (p.times m) : K) - r.bed * p.all by grind)
    clear along h11 h3
    generalize (r.up.dot (p.times m) : K) = x at *; generalize (r.bed : K) = b at *; generalize (p.all : K) = l at *; generalize l⁻¹ = i at *
    have e : i * (x - b * l) = i * x - b * (l * i) := by grind
    rw [e, one] at this; grind
  · intro ⟨v, hv, t, ht, held⟩
    have go := faces_sound r n h4 v hv
    have level : dotV n.v (p.at m : V K) = (k : K) := by
      rw [along]
      have e : n.dot (p.times m) = k * p.all := by
        have q1 : p.s * n.dot (m.corner (m.faces.getD p.f (0, 0, 0)).1) = p.s * k := by rcases h5 with h | h <;> rw [h]; simp
        have q2 : p.t * n.dot (m.corner (m.faces.getD p.f (0, 0, 0)).2.1) = p.t * k := by rcases h6 with h | h <;> rw [h]; simp
        have q3 : p.u * n.dot (m.corner (m.faces.getD p.f (0, 0, 0)).2.2) = p.u * k := by rcases h7 with h | h <;> rw [h]; simp
        simp only [Spot.times, P.dot, Spot.all] at *; grind
      rw [e, cast_mul]; grind
    have inside : z.inside (p.at m : V K) := by
      have : z.off (p.at m : V K) < (z.r : K) * z.r := by
        rw [Zone.off_eq, h8]
        have k := cast_lt (K := K) h9
        simp only [cast_mul] at k
        have e : sq3 (true, true, true) ((p.at m).plus (-1) z.lo.v : V K) = (p.all : K)⁻¹ * (p.all : K)⁻¹ * (((p.times m).sub (z.lo.times' p.all)).dot ((p.times m).sub (z.lo.times' p.all)) : K) := by
          simp only [sq3, ite_true, V.plus, Spot.at, P.v, P.dot, P.sub, P.times', cast_add, cast_mul, cast_sub, Field.div_eq_mul_inv]
          generalize ((p.times m).x : K) = a1; generalize ((p.times m).y : K) = a2; generalize ((p.times m).z : K) = a3
          have pull : ∀ a b : K, a * (p.all : K)⁻¹ + -1 * b = (p.all : K)⁻¹ * (a - p.all * b) := by intro a b; grind
          rw [pull, pull, pull]; grind
        rw [e]
        have := OrderedRing.mul_pos (OrderedRing.mul_pos inv inv) (show 0 < (z.r : K) * p.all * (z.r * p.all) - (((p.times m).sub (z.lo.times' p.all)).dot ((p.times m).sub (z.lo.times' p.all)) : K) by grind)
        have g : (p.all : K)⁻¹ * (p.all : K)⁻¹ * ((z.r : K) * p.all * (z.r * p.all)) = z.r * z.r := by
          have : (p.all : K)⁻¹ * (p.all : K)⁻¹ * ((z.r : K) * p.all * (z.r * p.all)) = z.r * z.r * (p.all * (p.all : K)⁻¹) * (p.all * (p.all : K)⁻¹) := by grind
          rw [this, one]; grind
        grind
      simp only [Zone.inside, h8]; simp; exact this
    obtain ⟨s, hs, near⟩ := z.open.round _ v inside
    obtain ⟨c, hc, both⟩ := two_whiles ⟨t, ht, held⟩ ⟨s, hs, near⟩
    have ic := half_way c hc
    obtain ⟨⟨g, hg, k1⟩, k2⟩ := both _ ic.1 ic.2
    obtain ⟨b, hb⟩ := zipped _ _ h10 g hg
    have := List.all_eq_true.1 h11 _ hb
    simp only [Bool.or_eq_true] at this
    rcases this with j | j
    · have low := up_to m n k g j _ k1
      have e : dotV n.v ((p.at m).plus (c * (2 : K)⁻¹) v) = dotV n.v (p.at m) + c * (2 : K)⁻¹ * dotV n.v v := by simp only [dotV, V.plus]; grind
      have := OrderedRing.mul_pos ic.1 go
      rw [e, level] at low; grind
    · exact parted_sound z b _ _ _ j _ k2 k1

/-! ## It fits in 128 bits, or in two halves of them -/
theorem dot_fits (a b : P) (m n : Int) (ha : a.under m) (hb : b.under n) : -(3*(m*n)) ≤ a.dot b ∧ a.dot b ≤ 3*(m*n) := by
  obtain ⟨a1, a2, a3, a4, a5, a6⟩ := ha; obtain ⟨b1, b2, b3, b4, b5, b6⟩ := hb
  have p1 := fits_mul a1 a2 b1 b2; have p2 := fits_mul a3 a4 b3 b4; have p3 := fits_mul a5 a6 b5 b6
  simp only [P.dot]; omega
/-- Sides up to 2³² give a direction out of a triangle that is far below what a sum may be. The check goes on only up to 2⁵⁶. -/
theorem out_fits (u v : P) (hu : u.under (2^32)) (hv : v.under (2^32)) : (u.cross v).under (2^65) := by
  obtain ⟨a1, a2, a3, a4, a5, a6⟩ := hu; obtain ⟨b1, b2, b3, b4, b5, b6⟩ := hv
  have p1 := fits_mul a3 a4 b5 b6; have p2 := fits_mul a5 a6 b3 b4; have p3 := fits_mul a5 a6 b1 b2; have p4 := fits_mul a1 a2 b5 b6
  have p5 := fits_mul a1 a2 b3 b4; have p6 := fits_mul a3 a4 b1 b2
  simp only [P.under, P.cross]; omega
/-- Two directions out of triangles, a place and a line between two places: each product, with a number up to 1000 beside it. -/
theorem made_fits (n k u : P) (c : Int) (hn : n.under (2^56)) (hk : k.under (2^56)) (hu : u.under (2^53)) (c0 : 0 ≤ c) (c1 : c ≤ 1000) :
    (-(2^124) ≤ c * n.dot k ∧ c * n.dot k ≤ 2^124) ∧ (-(2^121) ≤ c * n.dot u ∧ c * n.dot u ≤ 2^121) ∧ c * u.dot u ≤ 2^118 := by
  have p1 := dot_fits n k _ _ hn hk; have p2 := dot_fits n u _ _ hn hu; have p3 := dot_fits u u _ _ hu hu
  have q1 := fits_mul (a := c) (m := 1000) (by omega) c1 p1.1 p1.2; have q2 := fits_mul (a := c) (m := 1000) (by omega) c1 p2.1 p2.2
  have q3 := fits_mul (a := c) (m := 1000) (by omega) c1 p3.1 p3.2; omega
/-- A step of shares up to 2¹⁶, weighed as `Print.down` does with `up` within 4 and numbers up to 1000. -/
theorem step_fits (r : Print) (v : P) (hv : v.under (2^49)) (hu : r.up.under 4) (n0 : 0 ≤ r.num) (n1 : r.num ≤ 1000) (d0 : 0 ≤ r.den) (d1 : r.den ≤ 1000) :
    -(2^116) ≤ r.num * (v.dot v * r.up.dot r.up) ∧ r.num * (v.dot v * r.up.dot r.up) ≤ 2^116 ∧ -(2^116) ≤ r.den * (r.up.dot v * r.up.dot v) ∧ r.den * (r.up.dot v * r.up.dot v) ≤ 2^116 := by
  have p1 := dot_fits v v _ _ hv hv; have p2 := dot_fits r.up r.up _ _ hu hu; have p3 := dot_fits r.up v _ _ hu hv
  have q1 := fits_mul p1.1 p1.2 p2.1 p2.2; have q2 := fits_mul p3.1 p3.2 p3.1 p3.2
  have q3 := fits_mul (a := r.num) (m := 1000) (by omega) n1 q1.1 q1.2; have q4 := fits_mul (a := r.den) (m := 1000) (by omega) d1 q2.1 q2.2; omega
/-- **A product in two halves is the product**: with numbers of two halves each, what `wide` adds up is all of it, and no sum on the way is too long. -/
theorem wide_sound (a1 a0 b1 b0 : Nat) (h1 : a1 < 2^64) (h2 : a0 < 2^64) (h3 : b1 < 2^64) (h4 : b0 < 2^64) :
    let x := a0*b0; let y := a1*b0; let z := a0*b1
    let m := x / 2^64 + y % 2^64 + z % 2^64
    let hi := a1*b1 + y / 2^64 + z / 2^64 + m / 2^64; let lo := (m % 2^64) * 2^64 + x % 2^64
    hi * 2^128 + lo = (a1 * 2^64 + a0) * (b1 * 2^64 + b0) ∧ lo < 2^128 ∧ hi < 2^128 ∧ m < 2^66 := by
  intro x y z m hi lo
  have e : (a1 * 2^64 + a0) * (b1 * 2^64 + b0) = (a1*b1) * 2^128 + y * 2^64 + z * 2^64 + x := by simp only [x, y, z]; grind
  have w : a1*b1 ≤ (2^64 - 1) * (2^64 - 1) := Nat.mul_le_mul (by omega) (by omega)
  have w1 : x ≤ (2^64 - 1) * (2^64 - 1) := Nat.mul_le_mul (by omega) (by omega)
  have w2 : y ≤ (2^64 - 1) * (2^64 - 1) := Nat.mul_le_mul (by omega) (by omega)
  have w3 : z ≤ (2^64 - 1) * (2^64 - 1) := Nat.mul_le_mul (by omega) (by omega)
  rw [e]; simp only [hi, lo, m]
  generalize a1*b1 = t at *; clear e; clear_value x y z; clear hi lo m
  omega
/-- So comparing the halves, the upper ones first, compares the products. -/
theorem wide_less (a b c d : Nat) (h1 : b < 2^128) (h2 : d < 2^128) : a * 2^128 + b < c * 2^128 + d ↔ a < c ∨ a = c ∧ b < d := by omega
end Geo
#print axioms Geo.len_nonneg
#print axioms Geo.ahead_numbers
#print axioms Geo.faces_sound
#print axioms Geo.dot_back
#print axioms Geo.near_numbers
#print axioms Geo.near_both
#print axioms Geo.sees_sound
#print axioms Geo.thick_pairs
#print axioms Geo.thick_sound
#print axioms Geo.spot_on
#print axioms Geo.thin_refused
#print axioms Geo.sum_three
#print axioms Geo.step_on
#print axioms Geo.down_sound
#print axioms Geo.steps_sound
#print axioms Geo.prints_sound
#print axioms Geo.hangs_refused
#print axioms Geo.dot_fits
#print axioms Geo.out_fits
#print axioms Geo.made_fits
#print axioms Geo.step_fits
#print axioms Geo.wide_sound
#print axioms Geo.wide_less
