import Mesh
/-! How far a flat triangle can be from the exact face it was made for: a plane, a cylinder, a cone, a ball or a
torus. The faces are where they are and turned as they are, in whole numbers, and no root is taken. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## The faces -/
def P.mul (n a : P) : Int := n.x*a.x + n.y*a.y + n.z*a.z
def P.cross (a b : P) : P := ⟨a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x⟩
def V.mul (n a : V K) : K := n.x*a.x + n.y*a.y + n.z*a.z
def V.cross (a b : V K) : V K := ⟨a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x⟩
/-- The way from `c` to `p`. -/
def V.off (p : V K) (c : P) : V K := ⟨p.x - c.x, p.y - c.y, p.z - c.z⟩
/-- An exact face, as far as it goes. `c` is a point of the plane or of the axis, or the middle; for a torus it is always the
middle. `n` is the way across the plane or along the axis, of any length. **Sizes beside an `n` are given times the length of
`n`**, so that it need not have length one. -/
inductive Exact
  | plane (c n : P)
  | cylinder (c n : P) (r : Int)
  /-- `r` is the radius at `c`, and for every `w` along the axis it grows by `t`. -/
  | cone (c n : P) (r t w : Int)
  | ball (c : P) (r : Int)
  | torus (c n : P) (ring tube : Int)
deriving DecidableEq, Repr
/-- How far along the axis, times the length of `n`. -/
def farAlong (c n : P) (q : V K) : K := (n.v : V K).mul (q.off c)
/-- How far from the axis, times the length of `n`, and that by itself. -/
def away2 (c n : P) (q : V K) : K := ((q.off c).cross n.v).mul ((q.off c).cross n.v)
/-- **Which points are on the face.** A cone goes on beyond its tip, and a tube that is wider than its ring goes on through
the axis, as OpenCascade has them. -/
def Exact.on : Exact → V K → Prop
  | plane c n, q => farAlong c n q = 0
  | cylinder c n r, q => away2 c n q = r * r
  | cone c n r t w, q => (w * w) * away2 c n q = (w * r + t * farAlong c n q) * (w * r + t * farAlong c n q)
  | ball c r, q => (q.off c).mul (q.off c) = r * r
  | torus c n ring tube, q => ∃ a : K, a * a = away2 c n q ∧ (a - ring) * (a - ring) + farAlong c n q * farAlong c n q = tube * tube
/-- Every point of the triangle has a point of the face within `e`. -/
def Near (f : Exact) (e : K) (a b c : P) : Prop :=
  ∀ p : V K, onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p → ∃ q, f.on q ∧ dist p q ≤ e * e

/-! ## Lengths -/
noncomputable def V.long (a : V K) : K := Number.sqrt (a.mul a)
theorem mul_self (a : V K) : 0 ≤ a.mul a := by
  have := square_nonneg a.x; have := square_nonneg a.y; have := square_nonneg a.z
  simp only [V.mul]; grind
theorem long_nonneg (a : V K) : 0 ≤ a.long := Number.sqrt_nonneg _
theorem long_sq (a : V K) : a.long * a.long = a.mul a := Number.sqrt_sq _ (mul_self a)
theorem mul_le (a b : V K) (x y : K) (hx : 0 ≤ x) (hy : 0 ≤ y) (ha : a.mul a ≤ x * x) (hb : b.mul b ≤ y * y) : a.mul b ≤ x * y := by
  apply le_of_sq_le (OrderedRing.mul_nonneg hx hy)
  have s1 := square_nonneg (a.x*b.y - a.y*b.x); have s2 := square_nonneg (a.y*b.z - a.z*b.y); have s3 := square_nonneg (a.z*b.x - a.x*b.z)
  have e : a.mul b * a.mul b = a.mul a * b.mul b - ((a.x*b.y - a.y*b.x)*(a.x*b.y - a.y*b.x) + (a.y*b.z - a.z*b.y)*(a.y*b.z - a.z*b.y) + (a.z*b.x - a.x*b.z)*(a.z*b.x - a.x*b.z)) := by
    simp only [V.mul]; grind
  have m1 := OrderedRing.mul_le_mul_of_nonneg_right ha (mul_self b)
  have m2 := OrderedRing.mul_le_mul_of_nonneg_left hb (show 0 ≤ x * x from square_nonneg x)
  rw [e, show x * y * (x * y) = x * x * (y * y) by grind]; grind
/-- A blend of three. -/
def blend (s t u : K) (a b c : V K) : V K := ⟨s*a.x + t*b.x + u*c.x, s*a.y + t*b.y + u*c.y, s*a.z + t*b.z + u*c.z⟩
theorem mul_mix (s t u : K) (n a b c : V K) : n.mul (blend s t u a b c) = s * n.mul a + t * n.mul b + u * n.mul c := by
  simp only [V.mul, blend]; grind
/-- Shares of three numbers keep an order that each of the three has. -/
theorem shares_le {s t u a b c a' b' c' : K} (hs : 0 ≤ s) (ht : 0 ≤ t) (hu : 0 ≤ u) (h1 : a ≤ a') (h2 : b ≤ b') (h3 : c ≤ c') :
    s*a + t*b + u*c ≤ s*a' + t*b' + u*c' := by
  have := OrderedRing.mul_le_mul_of_nonneg_left h1 hs; have := OrderedRing.mul_le_mul_of_nonneg_left h2 ht
  have := OrderedRing.mul_le_mul_of_nonneg_left h3 hu; grind
/-- No point of a triangle is further out than its corners' shares. -/
theorem long_mix (s t u : K) (a b c : V K) (x y z : K) (hs : 0 ≤ s) (ht : 0 ≤ t) (hu : 0 ≤ u) (hx : 0 ≤ x) (hy : 0 ≤ y) (hz : 0 ≤ z)
    (ha : a.mul a ≤ x*x) (hb : b.mul b ≤ y*y) (hc : c.mul c ≤ z*z) : (blend s t u a b c).long ≤ s*x + t*y + u*z := by
  have h0 := long_nonneg (blend s t u a b c); have h1 := long_sq (blend s t u a b c)
  have le := fun v w hw hv => mul_le (blend s t u a b c) v (blend s t u a b c).long w h0 hw (by rw [h1]; grind) hv
  have m := mul_mix s t u (blend s t u a b c) a b c
  have k := shares_le hs ht hu (le a x hx ha) (le b y hy hb) (le c z hz hc)
  generalize (blend s t u a b c).long = l at *
  by_cases z0 : l ≤ s*x + t*y + u*z
  · exact z0
  · have p := OrderedRing.mul_nonneg hs hx; have q := OrderedRing.mul_nonneg ht hy; have r := OrderedRing.mul_nonneg hu hz
    have := OrderedRing.mul_pos (show 0 < l by grind) (show 0 < l - (s*x + t*y + u*z) by grind)
    grind
/-- Nor nearer in than what they have in one direction. -/
theorem mix_long (s t u : K) (a b c g : V K) (w x y z : K) (hs : 0 ≤ s) (ht : 0 ≤ t) (hu : 0 ≤ u) (hw : 0 < w) (hg : g.mul g ≤ w*w)
    (ha : x*w ≤ g.mul a) (hb : y*w ≤ g.mul b) (hc : z*w ≤ g.mul c) : s*x + t*y + u*z ≤ (blend s t u a b c).long := by
  have h0 := long_nonneg (blend s t u a b c); have h1 := long_sq (blend s t u a b c)
  have k := shares_le hs ht hu ha hb hc
  have le := mul_le g (blend s t u a b c) w _ (by grind) h0 hg (by rw [h1]; grind)
  rw [mul_mix] at le
  generalize (blend s t u a b c).long = l at *
  by_cases z0 : s*x + t*y + u*z ≤ l
  · exact z0
  · have := OrderedRing.mul_pos hw (show 0 < s*x + t*y + u*z - l by grind); grind

/-! ## From the space to a half plane beside the axis, and back -/
theorem inv_pos {a : K} (h : 0 < a) : 0 < a⁻¹ ∧ a⁻¹ * a = 1 := ⟨Field.IsOrdered.inv_pos_iff.2 h, Field.inv_mul_cancel (by grind)⟩
theorem zero_of_sq {a : K} (h : a * a = 0) : a = 0 := by grind
/-- Some direction stands across the axis, as long as the axis, and the point lies out in it. -/
theorem stand_out (n d : V K) (hn : 0 < n.mul n) : ∃ g : V K, g.mul n = 0 ∧ g.mul g = n.mul n ∧
    (∀ i : K, i * n.mul n = 1 → d = ⟨i*(n.mul d * n.x + (d.cross n).long * g.x), i*(n.mul d * n.y + (d.cross n).long * g.y), i*(n.mul d * n.z + (d.cross n).long * g.z)⟩) := by
  have a0 := long_nonneg (d.cross n); have a2 := long_sq (d.cross n)
  generalize (d.cross n).long = a at *
  let w : V K := ⟨n.mul n * d.x - n.mul d * n.x, n.mul n * d.y - n.mul d * n.y, n.mul n * d.z - n.mul d * n.z⟩
  have w0 : w.mul n = 0 := by simp only [w, V.mul]; grind
  have w2 : w.mul w = n.mul n * (a * a) := by rw [a2]; simp only [w, V.mul, V.cross]; grind
  by_cases c : a = 0
  · -- On the axis any direction will do.
    subst c
    have z : w.x = 0 ∧ w.y = 0 ∧ w.z = 0 := by
      have := square_nonneg w.x; have := square_nonneg w.y; have := square_nonneg w.z
      have e : w.x*w.x + w.y*w.y + w.z*w.z = 0 := by rw [show w.x*w.x + w.y*w.y + w.z*w.z = w.mul w from rfl, w2]; grind
      exact ⟨zero_of_sq (by grind), zero_of_sq (by grind), zero_of_sq (by grind)⟩
    have here : ∀ (g : V K) (i : K), i * n.mul n = 1 → d = ⟨i*(n.mul d * n.x + 0 * g.x), i*(n.mul d * n.y + 0 * g.y), i*(n.mul d * n.z + 0 * g.z)⟩ := by
      intro g i hi; obtain ⟨z1, z2, z3⟩ := z; simp only [w] at z1 z2 z3
      generalize n.mul d = h at *; generalize n.mul n = m at *
      cases d; simp only at *; congr 1 <;> grind
    have scaled : ∀ g : V K, g.mul n = 0 → 0 < g.mul g → ∃ g : V K, g.mul n = 0 ∧ g.mul g = n.mul n := by
      intro g h0 h2
      obtain ⟨j0, j1⟩ := inv_pos h2
      have r := Number.sqrt_sq (n.mul n * (g.mul g)⁻¹) (OrderedRing.mul_nonneg (by grind) (by grind))
      generalize Number.sqrt (n.mul n * (g.mul g)⁻¹) = k at r
      refine ⟨⟨k*g.x, k*g.y, k*g.z⟩, ?_, ?_⟩
      · rw [show V.mul ⟨k*g.x, k*g.y, k*g.z⟩ n = k * g.mul n by simp only [V.mul]; grind, h0]; grind
      · rw [show V.mul ⟨k*g.x, k*g.y, k*g.z⟩ ⟨k*g.x, k*g.y, k*g.z⟩ = k * k * g.mul g by simp only [V.mul]; grind, r]; grind
    have some : ∃ g : V K, g.mul n = 0 ∧ 0 < g.mul g := by
      have sx := square_nonneg n.x; have sy := square_nonneg n.y; have sz := square_nonneg n.z
      by_cases x : n.x = 0
      · refine ⟨⟨1, 0, 0⟩, by simp only [V.mul]; grind, ?_⟩
        have := OrderedRing.zero_lt_one (R := K); simp only [V.mul]; grind
      · have p : 0 < n.x * n.x := by
          by_cases l : 0 < n.x
          · exact OrderedRing.mul_pos l l
          · have := OrderedRing.mul_pos (show 0 < -n.x by grind) (show 0 < -n.x by grind); grind
        exact ⟨⟨-n.y, n.x, 0⟩, by simp only [V.mul]; grind, by simp only [V.mul]; grind⟩
    obtain ⟨g, g0, g2⟩ := some
    obtain ⟨g, g0, g2⟩ := scaled g g0 g2
    exact ⟨g, g0, g2, here g⟩
  · obtain ⟨j0, j1⟩ := inv_pos (show 0 < a by grind)
    refine ⟨⟨a⁻¹*w.x, a⁻¹*w.y, a⁻¹*w.z⟩, ?_, ?_, ?_⟩
    · rw [show V.mul ⟨a⁻¹*w.x, a⁻¹*w.y, a⁻¹*w.z⟩ n = a⁻¹ * w.mul n by simp only [V.mul]; grind, w0]; grind
    · rw [show V.mul ⟨a⁻¹*w.x, a⁻¹*w.y, a⁻¹*w.z⟩ ⟨a⁻¹*w.x, a⁻¹*w.y, a⁻¹*w.z⟩ = a⁻¹ * a⁻¹ * w.mul w by simp only [V.mul]; grind, w2]; grind
    · intro i hi
      simp only [w]
      generalize n.mul d = h at *; generalize n.mul n = m at *; generalize a⁻¹ = b at *
      cases d; simp only at *; congr 1 <;> grind
/-- **A point can be brought to any place beside the axis, by the way it is in the half plane.** -/
theorem brought (c n : P) (p : V K) (hn : 0 < (n.v : V K).mul n.v) (r h : K) : ∃ q : V K, away2 c n q = r * r ∧ farAlong c n q = h ∧
    (n.v : V K).mul n.v * dist p q = (((p.off c).cross n.v).long - r) * (((p.off c).cross n.v).long - r) + (farAlong c n p - h) * (farAlong c n p - h) := by
  obtain ⟨g, g0, g2, out⟩ := stand_out (n.v : V K) (p.off c) hn
  obtain ⟨_, i1⟩ := inv_pos hn
  have out := out _ i1
  unfold farAlong away2 at *
  generalize ((p.off c).cross n.v).long = a at *; generalize (n.v : V K).mul (p.off c) = k at *
  generalize ((n.v : V K).mul n.v)⁻¹ = i at *
  have px := congrArg V.x out; have py := congrArg V.y out; have pz := congrArg V.z out
  simp only [V.off] at px py pz
  have m2 : (n.v : V K).x * (n.v : V K).x + (n.v : V K).y * (n.v : V K).y + (n.v : V K).z * (n.v : V K).z = (n.v : V K).mul n.v := rfl
  have g0' : g.x * (n.v : V K).x + g.y * (n.v : V K).y + g.z * (n.v : V K).z = 0 := g0
  have g2' : g.x * g.x + g.y * g.y + g.z * g.z = (n.v : V K).mul n.v := g2
  clear out g0 g2
  generalize (n.v : V K).mul n.v = m at *
  generalize (n.v : V K) = n at *
  refine ⟨⟨c.x + i*(h*n.x + r*g.x), c.y + i*(h*n.y + r*g.y), c.z + i*(h*n.z + r*g.z)⟩, ?_, ?_, ?_⟩
  all_goals try simp only [V.mul, V.cross, V.off]
  all_goals generalize n.x = nx at *; generalize n.y = ny at *; generalize n.z = nz at *
  all_goals generalize g.x = gx at *; generalize g.y = gy at *; generalize g.z = gz at *
  · have e1 : c.x + i*(h*nx + r*gx) - c.x = i*(h*nx + r*gx) := by grind
    have e2 : c.y + i*(h*ny + r*gy) - c.y = i*(h*ny + r*gy) := by grind
    have e3 : c.z + i*(h*nz + r*gz) - c.z = i*(h*nz + r*gz) := by grind
    rw [e1, e2, e3]
    have : (i*(h*ny + r*gy)*nz - i*(h*nz + r*gz)*ny)*(i*(h*ny + r*gy)*nz - i*(h*nz + r*gz)*ny) + (i*(h*nz + r*gz)*nx - i*(h*nx + r*gx)*nz)*(i*(h*nz + r*gz)*nx - i*(h*nx + r*gx)*nz)
        + (i*(h*nx + r*gx)*ny - i*(h*ny + r*gy)*nx)*(i*(h*nx + r*gx)*ny - i*(h*ny + r*gy)*nx)
        = i*i*(r*r)*((gx*gx+gy*gy+gz*gz)*(nx*nx+ny*ny+nz*nz) - (gx*nx+gy*ny+gz*nz)*(gx*nx+gy*ny+gz*nz)) := by grind
    rw [this, g2', g0', m2, show i*i*(r*r)*(m*m - 0*0) = (i*m)*(i*m)*(r*r) by grind, i1]; grind
  · rw [show nx*(c.x + i*(h*nx + r*gx) - c.x) + ny*(c.y + i*(h*ny + r*gy) - c.y) + nz*(c.z + i*(h*nz + r*gz) - c.z)
        = i*(h*(nx*nx+ny*ny+nz*nz) + r*(gx*nx+gy*ny+gz*nz)) by grind, m2, g0', show i*(h*m + r*0) = (i*m)*h by grind, i1]; grind
  · have ex : p.x - (c.x + i*(h*nx + r*gx)) = i*((k-h)*nx + (a-r)*gx) := by grind
    have ey : p.y - (c.y + i*(h*ny + r*gy)) = i*((k-h)*ny + (a-r)*gy) := by grind
    have ez : p.z - (c.z + i*(h*nz + r*gz)) = i*((k-h)*nz + (a-r)*gz) := by grind
    simp only [dist]; rw [ex, ey, ez]
    rw [show i*((k-h)*nx + (a-r)*gx)*(i*((k-h)*nx + (a-r)*gx)) + (i*((k-h)*ny + (a-r)*gy)*(i*((k-h)*ny + (a-r)*gy)) + i*((k-h)*nz + (a-r)*gz)*(i*((k-h)*nz + (a-r)*gz)))
        = i*i*((k-h)*(k-h)*(nx*nx+ny*ny+nz*nz) + (a-r)*(a-r)*(gx*gx+gy*gy+gz*gz) + (k-h)*(a-r)*((gx*nx+gy*ny+gz*nz) + (gx*nx+gy*ny+gz*nz))) by grind, m2, g0', g2']
    generalize (k-h)*(k-h) = x; generalize (a-r)*(a-r) = y
    rw [show m*(i*i*(x*m + y*m + (k-h)*(a-r)*(0 + 0))) = (i*m)*(i*m)*(y + x) by grind, i1]; grind

/-! ## What is read off the three corners -/
/-- For each corner of a triangle, how far out it is: at least `lo` and at most `hi`. `g`, no longer than `w`, is a direction in
which all three lie. -/
structure Look where
  g : P
  w : Int
  lo : Int × Int × Int
  hi : Int × Int × Int
deriving Repr
def out (g : P) (w lo hi : Int) (d : P) : Bool := decide (lo * w ≤ g.mul d) && decide (d.mul d ≤ hi * hi) && decide (0 ≤ hi)
def Look.holds (l : Look) (a b c : P) : Bool :=
  decide (0 < l.w) && decide (l.g.mul l.g ≤ l.w * l.w) && out l.g l.w l.lo.1 l.hi.1 a && out l.g l.w l.lo.2.1 l.hi.2.1 b && out l.g l.w l.lo.2.2 l.hi.2.2 c
theorem mul_v (a b : P) : (a.v : V K).mul b.v = (a.mul b : K) := by simp only [V.mul, P.mul, P.v, cast_add, cast_mul]
theorem cross_v (a b : P) : (a.v : V K).cross b.v = (a.cross b).v := by simp only [V.cross, P.cross, P.v, cast_sub, cast_mul]
/-- **Every point of the triangle is out as far as its shares of the corners say.** -/
theorem look_sound (l : Look) (a b c : P) (h : l.holds a b c = true) (s t u : K) (hs : 0 ≤ s) (ht : 0 ≤ t) (hu : 0 ≤ u) :
    s*l.lo.1 + t*l.lo.2.1 + u*l.lo.2.2 ≤ (blend s t u a.v b.v c.v).long ∧ (blend s t u a.v b.v c.v).long ≤ s*l.hi.1 + t*l.hi.2.1 + u*l.hi.2.2 := by
  simp only [Look.holds, out, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨hw, hg⟩, ⟨a1, a2⟩, a3⟩, ⟨b1, b2⟩, b3⟩, ⟨c1, c2⟩, c3⟩ := h
  have le : ∀ {x y : Int}, x ≤ y → (x : K) ≤ y := cast_le
  constructor
  · refine mix_long s t u a.v b.v c.v (l.g.v : V K) l.w _ _ _ hs ht hu ((cast_sign (K := K) l.w).1.2 hw) ?_ ?_ ?_ ?_ <;> rw [mul_v, ← cast_mul] <;> exact le ‹_›
  · have z : ∀ {x : Int}, 0 ≤ x → (0 : K) ≤ x := fun h => by have := le h; rwa [cast_zero] at this
    refine long_mix s t u a.v b.v c.v _ _ _ hs ht hu (z a3) (z b3) (z c3) ?_ ?_ ?_ <;> rw [mul_v, ← cast_mul] <;> exact le ‹_›
theorem face_mix (c a1 a2 a3 : P) (p : V K) (s t u : K) (e : s + t + u = 1)
    (hp : p = ⟨s*(a1.from ⟨0, 0, 0⟩ : V K).x + t*(a2.from ⟨0, 0, 0⟩ : V K).x + u*(a3.from ⟨0, 0, 0⟩ : V K).x, s*(a1.from ⟨0, 0, 0⟩ : V K).y + t*(a2.from ⟨0, 0, 0⟩ : V K).y + u*(a3.from ⟨0, 0, 0⟩ : V K).y,
      s*(a1.from ⟨0, 0, 0⟩ : V K).z + t*(a2.from ⟨0, 0, 0⟩ : V K).z + u*(a3.from ⟨0, 0, 0⟩ : V K).z⟩) :
    p.off c = blend s t u (a1.sub c).v (a2.sub c).v (a3.sub c).v := by
  subst hp; simp only [V.off, blend, P.from, P.v, P.sub, cast_sub]
  have e' : u = 1 - s - t := by grind
  subst e'; congr 1 <;> grind
theorem cross_mix (s t u : K) (a b c n : V K) : (blend s t u a b c).cross n = blend s t u (a.cross n) (b.cross n) (c.cross n) := by
  simp only [V.cross, blend]; congr 1 <;> grind

/-! ## The five kinds, in the half plane -/
/-- Within `x` of `y`, by a square. -/
theorem sq_of_abs {d x : K} (h1 : -x ≤ d) (h2 : d ≤ x) : d * d ≤ x * x := by
  by_cases c : 0 ≤ d
  · exact sq_le c h2
  · have := sq_le (show 0 ≤ -d by grind) (show -d ≤ x by grind); grind
/-- A point `a` out and `h` along has a place on the cone within `x`, where `x` is times the length of `(t, w)`. -/
theorem cone_foot (r t w a h x : K) (ha : 0 ≤ a) (hw : 0 ≤ w) (l : 0 < t*t + w*w) (h1 : w*a ≤ w*r + t*h + x) (h2 : w*r + t*h - x ≤ w*a) :
    ∃ a' h' : K, 0 ≤ a' ∧ w*w*(a'*a') = (w*r + t*h')*(w*r + t*h') ∧ (t*t + w*w)*((a - a')*(a - a') + (h - h')*(h - h')) ≤ x*x := by
  obtain ⟨j0, j1⟩ := inv_pos l
  -- On this side of the tip, and on the other.
  have go : ∀ r t : K, 0 < t*t + w*w → (t*t + w*w)⁻¹ * (t*t + w*w) = 1 → 0 < (t*t + w*w)⁻¹ → 0 ≤ w*r + t*h → w*a ≤ w*r + t*h + x → w*r + t*h - x ≤ w*a →
      ∃ a' h' : K, 0 ≤ a' ∧ w*w*(a'*a') = (w*r + t*h')*(w*r + t*h') ∧ (t*t + w*w)*((a - a')*(a - a') + (h - h')*(h - h')) ≤ x*x := by
    intro r t l j1 j0 g h1 h2
    generalize (t*t + w*w)⁻¹ = j at *
    have f := sq_of_abs (d := w*a - (w*r + t*h)) (x := x) (by grind) (by grind)
    refine ⟨j*(a*(t*t) + (w*r + t*h)*w), h + j*(w*a - (w*r + t*h))*t, ?_, ?_, ?_⟩
    · have := OrderedRing.mul_nonneg ha (square_nonneg t); have := OrderedRing.mul_nonneg g hw
      exact OrderedRing.mul_nonneg (by grind) (by grind)
    · have : w*(j*(a*(t*t) + (w*r + t*h)*w)) = w*r + t*(h + j*(w*a - (w*r + t*h))*t) := by grind
      rw [← this]; grind
    · generalize hf : w*a - (w*r + t*h) = f' at *
      have e1 : a - j*(a*(t*t) + (w*r + t*h)*w) = j*f'*w := by grind
      have e2 : h - (h + j*f'*t) = -(j*f'*t) := by grind
      rw [e1, e2, show (t*t + w*w)*(j*f'*w*(j*f'*w) + -(j*f'*t)*-(j*f'*t)) = (j*(t*t+w*w))*(j*(t*t+w*w))*(f'*f') by grind, j1]; grind
  by_cases g : 0 ≤ w*r + t*h
  · exact go r t l j1 j0 g h1 h2
  · have wa := OrderedRing.mul_nonneg hw ha
    have e : -t * -t = t*t := by grind
    obtain ⟨a', h', p1, p2, p3⟩ := go (-r) (-t) (by rw [e]; exact l) (by rw [e]; exact j1) (by rw [e]; exact j0) (by grind) (by grind) (by grind)
    exact ⟨a', h', p1, by rw [p2]; grind, by rw [e] at p3; exact p3⟩
/-- A point has a place on a circle round `m` within the difference of its distance from the middle and the radius. -/
theorem ring_foot (m r c h x : K) (b : K) (b0 : 0 ≤ b) (b2 : b*b = c*c + h*h) (h1 : b ≤ r + x) (h2 : r - x ≤ b) :
    ∃ a' h' : K, (a' - m)*(a' - m) + h'*h' = r*r ∧ (m + c - a')*(m + c - a') + (h - h')*(h - h') ≤ x*x := by
  have f := sq_of_abs (d := b - r) (x := x) (by grind) (by grind)
  by_cases z : b = 0
  · subst z
    have := square_nonneg c; have := square_nonneg h
    have c0 : c = 0 := zero_of_sq (by grind); have h0 : h = 0 := zero_of_sq (by grind)
    subst c0; subst h0
    exact ⟨m + r, 0, by grind, by grind⟩
  · obtain ⟨j0, j1⟩ := inv_pos (show 0 < b by grind)
    generalize b⁻¹ = j at *
    refine ⟨m + j*r*c, j*r*h, ?_, ?_⟩
    · rw [show (m + j*r*c - m)*(m + j*r*c - m) + j*r*h*(j*r*h) = j*j*(r*r)*(c*c + h*h) by grind, ← b2, show j*j*(r*r)*(b*b) = (j*b)*(j*b)*(r*r) by grind, j1]; grind
    · have e1 : m + c - (m + j*r*c) = j*(b - r)*c := by grind
      have e2 : h - j*r*h = j*(b - r)*h := by grind
      rw [e1, e2, show j*(b-r)*c*(j*(b-r)*c) + j*(b-r)*h*(j*(b-r)*h) = j*j*((b-r)*(b-r))*(c*c+h*h) by grind, ← b2,
        show j*j*((b-r)*(b-r))*(b*b) = (j*b)*(j*b)*((b-r)*(b-r)) by grind, j1]; grind
theorem ball_foot (c : P) (p : V K) (r x : K) (h1 : (p.off c).long ≤ r + x) (h2 : r - x ≤ (p.off c).long) :
    ∃ q : V K, (q.off c).mul (q.off c) = r*r ∧ dist p q ≤ x*x := by
  have f := sq_of_abs (d := (p.off c).long - r) (x := x) (by grind) (by grind)
  have b2 := long_sq (p.off c)
  have b0 := long_nonneg (p.off c)
  generalize (p.off c).long = b at *
  simp only [V.off, V.mul] at b2
  by_cases z : b = 0
  · subst z
    have := square_nonneg (p.x - c.x); have := square_nonneg (p.y - c.y); have := square_nonneg (p.z - c.z)
    have x0 := zero_of_sq (show (p.x - c.x)*(p.x - c.x) = 0 by grind)
    have y0 := zero_of_sq (show (p.y - c.y)*(p.y - c.y) = 0 by grind)
    have z0 := zero_of_sq (show (p.z - c.z)*(p.z - c.z) = 0 by grind)
    refine ⟨⟨c.x + r, c.y, c.z⟩, by simp only [V.off, V.mul]; grind, ?_⟩
    simp only [dist]; rw [show p.x - (c.x + r) = -r by grind, y0, z0]; grind
  · obtain ⟨j0, j1⟩ := inv_pos (show 0 < b by grind)
    generalize b⁻¹ = j at *
    refine ⟨⟨c.x + j*r*(p.x - c.x), c.y + j*r*(p.y - c.y), c.z + j*r*(p.z - c.z)⟩, ?_, ?_⟩
    all_goals generalize hx : p.x - c.x = dx at *
    all_goals generalize hy : p.y - c.y = dy at *
    all_goals generalize hz : p.z - c.z = dz at *
    · simp only [V.off, V.mul]
      rw [show c.x + j*r*dx - c.x = j*r*dx by grind, show c.y + j*r*dy - c.y = j*r*dy by grind, show c.z + j*r*dz - c.z = j*r*dz by grind,
        show j*r*dx*(j*r*dx) + j*r*dy*(j*r*dy) + j*r*dz*(j*r*dz) = j*j*(r*r)*(dx*dx + dy*dy + dz*dz) by grind, ← b2,
        show j*j*(r*r)*(b*b) = (j*b)*(j*b)*(r*r) by grind, j1]; grind
    · simp only [dist]
      rw [show p.x - (c.x + j*r*dx) = j*(b-r)*dx by grind, show p.y - (c.y + j*r*dy) = j*(b-r)*dy by grind, show p.z - (c.z + j*r*dz) = j*(b-r)*dz by grind,
        show j*(b-r)*dx*(j*(b-r)*dx) + (j*(b-r)*dy*(j*(b-r)*dy) + j*(b-r)*dz*(j*(b-r)*dz)) = j*j*((b-r)*(b-r))*(dx*dx+dy*dy+dz*dz) by grind, ← b2,
        show j*j*((b-r)*(b-r))*(b*b) = (j*b)*(j*b)*((b-r)*(b-r)) by grind, j1]; grind

/-! ## The check -/
/-- What shows that a triangle is near its face. `k` is no more than the length of `n`, and `l` no more than that of a cone's `(t, w)`.
For a torus, `turn` is a direction in the half plane beside the axis in which the triangle lies from the middle of the tube, no
longer than `wide`. -/
structure Shown where
  look : Look
  k : Int
  l : Int
  turn : Int × Int
  wide : Int
deriving Repr
/-- A corner of a triangle, in the half plane of a torus: no further from the middle of the tube than `most`, and at least `least`
in the direction. -/
def tubeAt (ring least most g h w lo hi d : Int) : Bool :=
  decide ((lo - ring)*(lo - ring) + d*d ≤ most*most) && decide ((hi - ring)*(hi - ring) + d*d ≤ most*most)
  && decide (least*w ≤ g*((if 0 ≤ g then lo else hi) - ring) + h*d)
/-- **Is every point of the triangle within `e` of the face?** -/
def Exact.near (f : Exact) (e : Int) (s : Shown) (a b c : P) : Bool :=
  let far (o n : P) (p : P) : Int := n.mul (p.sub o)
  let out (o n : P) (p : P) : P := (p.sub o).cross n
  let axis (n : P) : Bool := decide (0 < n.mul n) && decide (0 ≤ s.k) && decide (s.k*s.k ≤ n.mul n)
  decide (0 ≤ e) && match f with
  | .plane o n => axis n && [a, b, c].all fun p => decide (-(e*s.k) ≤ far o n p) && decide (far o n p ≤ e*s.k)
  | .cylinder o n r => axis n && s.look.holds (out o n a) (out o n b) (out o n c)
    && [s.look.lo.1, s.look.lo.2.1, s.look.lo.2.2].all (fun lo => decide (r - e*s.k ≤ lo))
    && [s.look.hi.1, s.look.hi.2.1, s.look.hi.2.2].all fun hi => decide (hi ≤ r + e*s.k)
  | .cone o n r t w => axis n && s.look.holds (out o n a) (out o n b) (out o n c)
    && decide (0 ≤ w) && decide (0 < t*t + w*w) && decide (0 ≤ s.l) && decide (s.l*s.l ≤ t*t + w*w)
    && [(a, s.look.lo.1, s.look.hi.1), (b, s.look.lo.2.1, s.look.hi.2.1), (c, s.look.lo.2.2, s.look.hi.2.2)].all fun (p, lo, hi) =>
      decide (w*r + t*far o n p - e*s.k*s.l ≤ w*lo) && decide (w*hi ≤ w*r + t*far o n p + e*s.k*s.l)
  | .ball o r => s.look.holds (a.sub o) (b.sub o) (c.sub o)
    && [s.look.lo.1, s.look.lo.2.1, s.look.lo.2.2].all (fun lo => decide (r - e ≤ lo))
    && [s.look.hi.1, s.look.hi.2.1, s.look.hi.2.2].all fun hi => decide (hi ≤ r + e)
  | .torus o n ring tube => axis n && s.look.holds (out o n a) (out o n b) (out o n c)
    && decide (0 ≤ tube) && decide (0 < s.wide) && decide (s.turn.1*s.turn.1 + s.turn.2*s.turn.2 ≤ s.wide*s.wide)
    && [(a, s.look.lo.1, s.look.hi.1), (b, s.look.lo.2.1, s.look.hi.2.1), (c, s.look.lo.2.2, s.look.hi.2.2)].all fun (p, lo, hi) =>
      tubeAt ring (tube - e*s.k) (tube + e*s.k) s.turn.1 s.turn.2 s.wide lo hi (far o n p)

theorem shares_one {s t u : K} (e : s + t + u = 1) (x : K) : s*x + t*x + u*x = x := by
  rw [show s*x + t*x + u*x = (s + t + u)*x by grind, e]; grind
/-- Where the way in the half plane is short, the way in space is. -/
theorem short (m k e x d : K) (hm : 0 < m) (hk : k*k ≤ m) (he : 0 ≤ e) (h : m*d = x) (hx : x ≤ e*k*(e*k)) : d ≤ e*e := by
  have := OrderedRing.mul_le_mul_of_nonneg_left hk (OrderedRing.mul_nonneg he he)
  by_cases c : d ≤ e*e
  · exact c
  · have := OrderedRing.mul_pos hm (show 0 < d - e*e by grind); grind
theorem tube_most (ring most A h : K) (s t u : K) (lo hi d : V K) (hs : 0 ≤ s) (ht : 0 ≤ t) (hu : 0 ≤ u) (e : s + t + u = 1) (m0 : 0 ≤ most)
    (h1 : s*lo.x + t*lo.y + u*lo.z ≤ A) (h2 : A ≤ s*hi.x + t*hi.y + u*hi.z) (hd : h = s*d.x + t*d.y + u*d.z)
    (l1 : (lo.x - ring)*(lo.x - ring) + d.x*d.x ≤ most*most) (l2 : (lo.y - ring)*(lo.y - ring) + d.y*d.y ≤ most*most) (l3 : (lo.z - ring)*(lo.z - ring) + d.z*d.z ≤ most*most)
    (m1 : (hi.x - ring)*(hi.x - ring) + d.x*d.x ≤ most*most) (m2 : (hi.y - ring)*(hi.y - ring) + d.y*d.y ≤ most*most) (m3 : (hi.z - ring)*(hi.z - ring) + d.z*d.z ≤ most*most) :
    (A - ring)*(A - ring) + h*h ≤ most*most := by
  have go : ∀ v : V K, (v.x - ring)*(v.x - ring) + d.x*d.x ≤ most*most → (v.y - ring)*(v.y - ring) + d.y*d.y ≤ most*most → (v.z - ring)*(v.z - ring) + d.z*d.z ≤ most*most →
      (s*v.x + t*v.y + u*v.z - ring)*(s*v.x + t*v.y + u*v.z - ring) + h*h ≤ most*most := by
    intro v a b c
    have m := long_mix s t u ⟨v.x - ring, d.x, 0⟩ ⟨v.y - ring, d.y, 0⟩ ⟨v.z - ring, d.z, 0⟩ most most most hs ht hu m0 m0 m0
      (by simp only [V.mul]; grind) (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
    rw [shares_one e] at m
    have q := sq_le (long_nonneg _) m
    rw [long_sq] at q
    have k := shares_one e ring
    simp only [blend, V.mul] at q
    rw [show s*(v.x - ring) + t*(v.y - ring) + u*(v.z - ring) = s*v.x + t*v.y + u*v.z - ring by grind, ← hd] at q; grind
  have g1 := go lo l1 l2 l3; have g2 := go hi m1 m2 m3
  generalize s*lo.x + t*lo.y + u*lo.z = x at *; generalize s*hi.x + t*hi.y + u*hi.z = y at *
  by_cases c : 0 ≤ A - ring
  · have := sq_le c (show A - ring ≤ y - ring by grind); grind
  · have := sq_le (show 0 ≤ -(A - ring) by grind) (show -(A - ring) ≤ -(x - ring) by grind); grind
theorem tube_least (ring least A h b g i w : K) (s t u : K) (v d : V K) (hs : 0 ≤ s) (ht : 0 ≤ t) (hu : 0 ≤ u) (e : s + t + u = 1) (hw : 0 < w)
    (hg : g*g + i*i ≤ w*w) (b0 : 0 ≤ b) (b2 : b*b = (A - ring)*(A - ring) + h*h) (hd : h = s*d.x + t*d.y + u*d.z)
    (far : g*(s*v.x + t*v.y + u*v.z) ≤ g*A)
    (l1 : least*w ≤ g*(v.x - ring) + i*d.x) (l2 : least*w ≤ g*(v.y - ring) + i*d.y) (l3 : least*w ≤ g*(v.z - ring) + i*d.z) : least ≤ b := by
  have k := shares_le hs ht hu l1 l2 l3
  rw [shares_one e] at k
  have r := shares_one e (g*ring)
  have m := mul_le ⟨g, i, 0⟩ ⟨A - ring, h, 0⟩ w b (by grind) b0 (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
  simp only [V.mul] at m
  have q : s*(g*(v.x - ring) + i*d.x) + t*(g*(v.y - ring) + i*d.y) + u*(g*(v.z - ring) + i*d.z)
      = g*(s*v.x + t*v.y + u*v.z) - (s*(g*ring) + t*(g*ring) + u*(g*ring)) + i*(s*d.x + t*d.y + u*d.z) := by grind
  rw [q, r, ← hd] at k
  have : least*w ≤ w*b := by grind
  by_cases c : least ≤ b
  · exact c
  · have := OrderedRing.mul_pos hw (show 0 < least - b by grind); grind

theorem cast_all {a b : Int} (h : a ≤ b) : (a : K) ≤ b := cast_le h
/-- **What passes the check is near the face, at every point of the triangle.** -/
theorem near_sound (f : Exact) (e : Int) (w : Shown) (a b c : P) (h : f.near e w a b c = true) : Near f (e : K) a b c := by
  intro p ⟨s, t, u, hs, ht, hu, one, hp⟩
  simp only [Exact.near, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨he, h⟩ := h
  have he : (0 : K) ≤ e := by have := cast_all (K := K) he; rwa [cast_zero] at this
  have at' := fun o => face_mix o a b c p s t u one hp
  have lift : ∀ {x y : Int}, x ≤ y → (x : K) ≤ y := cast_all
  -- What every face with an axis has.
  have axis : ∀ o n : P, 0 < n.mul n → 0 ≤ w.k → w.k*w.k ≤ n.mul n → 0 < (n.v : V K).mul n.v ∧ (0 : K) ≤ w.k ∧ (w.k : K)*w.k ≤ (n.v : V K).mul n.v ∧
      farAlong o n p = s*(n.mul (a.sub o) : Int) + t*(n.mul (b.sub o) : Int) + u*(n.mul (c.sub o) : Int) ∧
      ((p.off o).cross n.v).long = (blend s t u ((a.sub o).cross n).v ((b.sub o).cross n).v ((c.sub o).cross n).v).long := by
    intro o n h1 h2 h3
    refine ⟨by rw [mul_v]; exact (cast_sign _).1.2 h1, by have := lift h2; rwa [cast_zero] at this, by rw [mul_v, ← cast_mul]; exact lift h3, ?_, ?_⟩
    · unfold farAlong; rw [at' o, mul_mix]; simp only [mul_v]
    · rw [at' o, cross_mix]; simp only [cross_v]
  match f with
  | .plane o n =>
    simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_cons, List.all_nil, Bool.and_true] at h
    obtain ⟨⟨⟨h1, h2⟩, h3⟩, ⟨a1, a2⟩, ⟨b1, b2⟩, c1, c2⟩ := h
    obtain ⟨m0, k0, km, hh, _⟩ := axis o n h1 h2 h3
    obtain ⟨q, q1, q2, q3⟩ := brought o n p m0 ((p.off o).cross n.v).long 0
    refine ⟨q, q2, short _ _ _ _ _ m0 km he q3 ?_⟩
    have x := shares_le hs ht hu (lift a1) (lift b1) (lift c1); have y := shares_le hs ht hu (lift a2) (lift b2) (lift c2)
    rw [shares_one one, ← hh, cast_neg, cast_mul] at x; rw [shares_one one, ← hh, cast_mul] at y
    have := sq_of_abs x y; grind
  | .cylinder o n r =>
    simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_cons, List.all_nil, Bool.and_true] at h
    obtain ⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, l⟩, a1, b1, c1⟩, a2, b2, c2⟩ := h
    obtain ⟨m0, k0, km, _, hl⟩ := axis o n h1 h2 h3
    obtain ⟨l1, l2⟩ := look_sound (K := K) _ _ _ _ l s t u hs ht hu
    obtain ⟨q, q1, q2, q3⟩ := brought o n p m0 r (farAlong o n p)
    refine ⟨q, q1, short _ _ _ _ _ m0 km he q3 ?_⟩
    have x := shares_le hs ht hu (lift a1) (lift b1) (lift c1); have y := shares_le hs ht hu (lift a2) (lift b2) (lift c2)
    rw [shares_one one, cast_sub, cast_mul] at x; rw [shares_one one, cast_add, cast_mul] at y
    rw [hl]
    have := sq_of_abs (d := (blend s t u ((a.sub o).cross n).v ((b.sub o).cross n).v ((c.sub o).cross n).v).long - (r : K)) (x := (e : K)*w.k) (by grind) (by grind)
    grind
  | .cone o n r t' w' =>
    simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_cons, List.all_nil, Bool.and_true] at h
    obtain ⟨⟨⟨⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, l⟩, w0⟩, l0⟩, l1⟩, l2⟩, ⟨a1, a2⟩, ⟨b1, b2⟩, c1, c2⟩ := h
    obtain ⟨m0, k0, km, hh, hl⟩ := axis o n h1 h2 h3
    obtain ⟨g1, g2⟩ := look_sound (K := K) _ _ _ _ l s t u hs ht hu
    have w0 : (0 : K) ≤ w' := by have := lift w0; rwa [cast_zero] at this
    have l0 : (0 : K) < t'*t' + w'*w' := by have := (cast_sign (K := K) _).1.2 l0; rwa [cast_add, cast_mul, cast_mul] at this
    have l1 : (0 : K) ≤ w.l := by have := lift l1; rwa [cast_zero] at this
    have l2 : (w.l : K)*w.l ≤ t'*t' + w'*w' := by have := lift l2; rwa [cast_add, cast_mul, cast_mul, cast_mul] at this
    have x := shares_le hs ht hu (lift a1) (lift b1) (lift c1); have y := shares_le hs ht hu (lift a2) (lift b2) (lift c2)
    simp only [cast_add, cast_sub, cast_mul] at x y
    have o1 := shares_one one ((w' : K)*r); have o2 := shares_one one ((e : K)*w.k*w.l)
    have g1 := OrderedRing.mul_le_mul_of_nonneg_left g1 w0; have g2 := OrderedRing.mul_le_mul_of_nonneg_left g2 w0
    rw [← hl] at g1 g2
    obtain ⟨a', h', p1, p2, p3⟩ := cone_foot (r : K) t' w' ((p.off o).cross n.v).long (farAlong o n p) ((e : K)*w.k*w.l) (long_nonneg _) w0 l0 (by rw [hh]; grind) (by rw [hh]; grind)
    obtain ⟨q, q1, q2, q3⟩ := brought o n p m0 a' h'
    refine ⟨q, by simp only [Exact.on]; rw [q1, q2]; exact p2, short _ _ _ _ _ m0 km he q3 ?_⟩
    exact short _ _ _ _ _ l0 l2 (OrderedRing.mul_nonneg he k0) rfl p3
  | .ball o r =>
    simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_cons, List.all_nil, Bool.and_true] at h
    obtain ⟨⟨l, a1, b1, c1⟩, a2, b2, c2⟩ := h
    obtain ⟨l1, l2⟩ := look_sound (K := K) _ _ _ _ l s t u hs ht hu
    have x := shares_le hs ht hu (lift a1) (lift b1) (lift c1); have y := shares_le hs ht hu (lift a2) (lift b2) (lift c2)
    rw [shares_one one, cast_sub] at x; rw [shares_one one, cast_add] at y
    rw [← at' o] at l1 l2
    exact ball_foot o p r e (by grind) (by grind)
  | .torus o n ring tube =>
    simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_cons, List.all_nil, Bool.and_true, tubeAt] at h
    obtain ⟨⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, l⟩, t0⟩, wd⟩, g0⟩ := h.1
    obtain ⟨⟨⟨a1, a2⟩, a3⟩, ⟨⟨b1, b2⟩, b3⟩, ⟨c1, c2⟩, c3⟩ := h.2
    obtain ⟨m0, k0, km, hh, hl⟩ := axis o n h1 h2 h3
    obtain ⟨l1, l2⟩ := look_sound (K := K) _ _ _ _ l s t u hs ht hu
    rw [← hl] at l1 l2
    have t0 : (0 : K) ≤ tube := by have := lift t0; rwa [cast_zero] at this
    have ek := OrderedRing.mul_nonneg he k0
    have b2' := long_sq (⟨((p.off o).cross n.v).long - ring, farAlong o n p, 0⟩ : V K)
    have b0 := long_nonneg (⟨((p.off o).cross n.v).long - ring, farAlong o n p, 0⟩ : V K)
    generalize (⟨((p.off o).cross n.v).long - ring, farAlong o n p, 0⟩ : V K).long = z at b2' b0
    have b2' : z*z = (((p.off o).cross n.v).long - ring)*(((p.off o).cross n.v).long - ring) + farAlong o n p * farAlong o n p := by rw [b2']; simp only [V.mul]; grind
    have up := tube_most (ring : K) (tube + e*w.k) _ _ s t u ⟨w.look.lo.1, w.look.lo.2.1, w.look.lo.2.2⟩ ⟨w.look.hi.1, w.look.hi.2.1, w.look.hi.2.2⟩
      ⟨(n.mul (a.sub o) : Int), (n.mul (b.sub o) : Int), (n.mul (c.sub o) : Int)⟩ hs ht hu one (by grind) l1 l2 hh
      (by have := lift a1; simpa only [cast_add, cast_sub, cast_mul] using this) (by have := lift b1; simpa only [cast_add, cast_sub, cast_mul] using this)
      (by have := lift c1; simpa only [cast_add, cast_sub, cast_mul] using this) (by have := lift a2; simpa only [cast_add, cast_sub, cast_mul] using this)
      (by have := lift b2; simpa only [cast_add, cast_sub, cast_mul] using this) (by have := lift c2; simpa only [cast_add, cast_sub, cast_mul] using this)
    rw [← b2'] at up
    have up := le_of_sq_le (by grind) up
    have down : (tube : K) - e*w.k ≤ z := by
      have wd := (cast_sign (K := K) _).1.2 wd
      have g0 : (w.turn.1 : K)*w.turn.1 + w.turn.2*w.turn.2 ≤ w.wide*w.wide := by have := lift g0; simpa only [cast_add, cast_mul] using this
      by_cases s1 : 0 ≤ w.turn.1
      · simp only [s1, ite_true] at a3 b3 c3
        have s1 : (0 : K) ≤ w.turn.1 := by have := lift s1; rwa [cast_zero] at this
        exact tube_least (ring : K) _ _ _ z w.turn.1 w.turn.2 w.wide s t u ⟨w.look.lo.1, w.look.lo.2.1, w.look.lo.2.2⟩ ⟨(n.mul (a.sub o) : Int), (n.mul (b.sub o) : Int), (n.mul (c.sub o) : Int)⟩
          hs ht hu one wd g0 b0 b2' hh (OrderedRing.mul_le_mul_of_nonneg_left l1 s1)
          (by have := lift a3; simpa only [cast_add, cast_sub, cast_mul] using this) (by have := lift b3; simpa only [cast_add, cast_sub, cast_mul] using this)
          (by have := lift c3; simpa only [cast_add, cast_sub, cast_mul] using this)
      · simp only [s1, ite_false] at a3 b3 c3
        have s1 : (0 : K) ≤ -w.turn.1 := by have := lift (show 0 ≤ -w.turn.1 by omega); rwa [cast_zero, cast_neg] at this
        have := OrderedRing.mul_le_mul_of_nonneg_left l2 s1
        exact tube_least (ring : K) _ _ _ z w.turn.1 w.turn.2 w.wide s t u ⟨w.look.hi.1, w.look.hi.2.1, w.look.hi.2.2⟩ ⟨(n.mul (a.sub o) : Int), (n.mul (b.sub o) : Int), (n.mul (c.sub o) : Int)⟩
          hs ht hu one wd g0 b0 b2' hh (by grind)
          (by have := lift a3; simpa only [cast_add, cast_sub, cast_mul] using this) (by have := lift b3; simpa only [cast_add, cast_sub, cast_mul] using this)
          (by have := lift c3; simpa only [cast_add, cast_sub, cast_mul] using this)
    obtain ⟨a', h', p2, p3⟩ := ring_foot (ring : K) tube (((p.off o).cross n.v).long - ring) (farAlong o n p) (e*w.k) z b0 b2' up (by grind)
    obtain ⟨q, q1, q2, q3⟩ := brought o n p m0 a' h'
    refine ⟨q, ⟨a', q1.symm, by rw [q2]; exact p2⟩, short _ _ _ _ _ m0 km he q3 ?_⟩
    rw [show (ring : K) + (((p.off o).cross n.v).long - ring) - a' = ((p.off o).cross n.v).long - a' by grind] at p3
    exact p3

/-! ## A bound that is too small -/
/-- A place on the triangle, as whole shares of its corners, and what shows it to be too far: `k` and `l` are no less than the
lengths they stand for, and the place is between `lo` and `hi` out, all of it times the sum of the shares. For a torus, `gap` is how
far the place is at least from the ring's cylinder. -/
structure Stray where
  i : Int
  j : Int
  m : Int
  k : Int
  l : Int
  lo : Int
  hi : Int
  gap : Int
deriving Repr
def P.shares (i j m : Int) (a b c : P) : P := ⟨i*a.x + j*b.x + m*c.x, i*a.y + j*b.y + m*c.y, i*a.z + j*b.z + m*c.z⟩
/-- Is that place further than `e` from the face? -/
def Exact.far (f : Exact) (e : Int) (s : Stray) (a b c : P) : Bool :=
  let sum := s.i + s.j + s.m
  let place (o : P) : P := P.shares s.i s.j s.m (a.sub o) (b.sub o) (c.sub o)
  let axis (n : P) : Bool := decide (0 < n.mul n) && decide (0 ≤ s.k) && decide (n.mul n ≤ s.k*s.k)
  let long (d : P) : Bool := decide (0 ≤ s.lo) && decide (0 ≤ s.hi) && decide (s.lo*s.lo ≤ d.mul d) && decide (d.mul d ≤ s.hi*s.hi)
  decide (0 ≤ e) && decide (0 ≤ s.i) && decide (0 ≤ s.j) && decide (0 ≤ s.m) && decide (0 < sum) && match f with
  | .plane o n => axis n && (decide (sum*(e*s.k) < n.mul (place o)) || decide (sum*(e*s.k) < -n.mul (place o)))
  | .cylinder o n r => axis n && long ((place o).cross n) && decide (0 ≤ r)
    && (decide (s.hi < sum*(r - e*s.k)) || decide (sum*(r + e*s.k) < s.lo))
  | .cone o n r t w => axis n && long ((place o).cross n) && decide (0 ≤ w) && decide (0 ≤ s.l) && decide (t*t + w*w ≤ s.l*s.l)
    && (decide (w*s.hi + sum*(e*s.k*s.l) < sum*(w*r) + t*n.mul (place o)) || decide (w*s.hi + sum*(e*s.k*s.l) < -(sum*(w*r) + t*n.mul (place o)))
      || (decide (sum*(w*r) + t*n.mul (place o) + sum*(e*s.k*s.l) < w*s.lo) && decide (-(sum*(w*r) + t*n.mul (place o)) + sum*(e*s.k*s.l) < w*s.lo)))
  | .ball o r => long (place o) && decide (0 ≤ r) && (decide (s.hi < sum*(r - e)) || decide (sum*(r + e) < s.lo))
  | .torus o n ring tube => axis n && long ((place o).cross n) && decide (0 ≤ ring) && decide (0 ≤ tube)
    && ((decide (tube ≤ ring) && decide (0 ≤ tube - e*s.k)
        && decide ((s.lo - sum*ring)*(s.lo - sum*ring) + n.mul (place o)*n.mul (place o) < sum*(tube - e*s.k)*(sum*(tube - e*s.k)))
        && decide ((s.hi - sum*ring)*(s.hi - sum*ring) + n.mul (place o)*n.mul (place o) < sum*(tube - e*s.k)*(sum*(tube - e*s.k))))
      || (decide (0 ≤ s.gap) && (decide (s.gap ≤ s.lo - sum*ring) || decide (s.gap ≤ sum*ring - s.hi) || decide (s.gap = 0))
        && decide (sum*(tube + e*s.k)*(sum*(tube + e*s.k)) < s.gap*s.gap + n.mul (place o)*n.mul (place o))))
/-- In the half plane beside the axis two points are no further apart than in space. -/
theorem half_plane (c n : P) (p q : V K) (a : K) (ha : 0 ≤ a) (h : a*a = away2 c n q) :
    (((p.off c).cross n.v).long - a)*(((p.off c).cross n.v).long - a) + (farAlong c n p - farAlong c n q)*(farAlong c n p - farAlong c n q) ≤ (n.v : V K).mul n.v * dist p q := by
  have b0 := long_nonneg ((p.off c).cross (n.v : V K)); have b2 := long_sq ((p.off c).cross (n.v : V K))
  have m := mul_le ((p.off c).cross (n.v : V K)) ((q.off c).cross n.v) _ a b0 ha (by rw [b2]; grind) (by rw [h]; unfold away2; grind)
  generalize ((p.off c).cross (n.v : V K)).long = b at *
  have e : ((p.off c).cross (n.v : V K)).mul ((p.off c).cross n.v) + away2 c n q - (((p.off c).cross (n.v : V K)).mul ((q.off c).cross n.v) + ((p.off c).cross (n.v : V K)).mul ((q.off c).cross n.v))
      + (farAlong c n p - farAlong c n q)*(farAlong c n p - farAlong c n q) = (n.v : V K).mul n.v * dist p q := by
    simp only [away2, farAlong, V.mul, V.cross, V.off, dist]; grind
  rw [← e, ← b2, ← h]; grind
theorem abs_of_sq {d x : K} (hx : 0 ≤ x) (h : d*d ≤ x*x) : -x ≤ d ∧ d ≤ x :=
  ⟨by have := le_of_sq_le (a := -d) hx (by grind); grind, le_of_sq_le hx h⟩
/-- The first number of a pair is no more than the way. -/
theorem first_from {d h x y : K} (hx : 0 ≤ x) (l : d*d + h*h ≤ y) (m : y ≤ x*x) : -x ≤ d ∧ d ≤ x :=
  abs_of_sq hx (by have := square_nonneg h; grind)
theorem long_times (k : K) (hk : 0 ≤ k) (a : V K) : (⟨k*a.x, k*a.y, k*a.z⟩ : V K).long = k * a.long := by
  have h0 := long_nonneg (⟨k*a.x, k*a.y, k*a.z⟩ : V K); have h1 := long_sq (⟨k*a.x, k*a.y, k*a.z⟩ : V K)
  have a0 := long_nonneg a; have a1 := long_sq a
  have e : (⟨k*a.x, k*a.y, k*a.z⟩ : V K).mul ⟨k*a.x, k*a.y, k*a.z⟩ = k*a.long*(k*a.long) := by
    rw [show k*a.long*(k*a.long) = k*k*(a.long*a.long) by grind, a1]; simp only [V.mul]; grind
  have r := OrderedRing.mul_nonneg hk a0
  have x := le_of_sq_le r (show (⟨k*a.x, k*a.y, k*a.z⟩ : V K).long * (⟨k*a.x, k*a.y, k*a.z⟩ : V K).long ≤ k*a.long*(k*a.long) by rw [h1, e]; grind)
  have y := le_of_sq_le h0 (show k*a.long*(k*a.long) ≤ (⟨k*a.x, k*a.y, k*a.z⟩ : V K).long * (⟨k*a.x, k*a.y, k*a.z⟩ : V K).long by rw [h1, e]; grind)
  grind
/-- In a half plane: how far two places are from a third differs by no more than the way between them. -/
theorem from_middle (c h c' h' x b r : K) (hx : 0 ≤ x) (b0 : 0 ≤ b) (r0 : 0 ≤ r) (hb : b*b = c*c + h*h) (hr : r*r = c'*c' + h'*h')
    (l : (c - c')*(c - c') + (h - h')*(h - h') ≤ x*x) : -x ≤ b - r ∧ b - r ≤ x := by
  have m := mul_le ⟨c, h, 0⟩ ⟨c', h', 0⟩ b r b0 r0 (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
  simp only [V.mul] at m
  exact abs_of_sq hx (by grind)

theorem long_near (a b : V K) (r : K) (hr : 0 ≤ r) (h : b.mul b = r*r) : (a.long - r)*(a.long - r) ≤ (a.x - b.x)*(a.x - b.x) + ((a.y - b.y)*(a.y - b.y) + (a.z - b.z)*(a.z - b.z)) := by
  have m := mul_le a b _ r (long_nonneg a) hr (by rw [long_sq]; grind) (by rw [h]; grind)
  have e := long_sq a
  generalize a.long = l at *
  simp only [V.mul] at m e h; grind
/-- Far inside the tube of a torus, or far outside. -/
theorem inside_tube (S A H ring least lo hi b : K) (hS : 0 ≤ S) (b0 : 0 ≤ b) (b2 : b*b = (A - ring)*(A - ring) + H*H) (g1 : lo ≤ S*A) (g2 : S*A ≤ hi)
    (h1 : 0 ≤ least) (h2 : (lo - S*ring)*(lo - S*ring) + S*H*(S*H) < S*least*(S*least)) (h3 : (hi - S*ring)*(hi - S*ring) + S*H*(S*H) < S*least*(S*least)) : b < least := by
  have big : S*b*(S*b) = (S*A - S*ring)*(S*A - S*ring) + S*H*(S*H) := by rw [show S*b*(S*b) = S*S*(b*b) by grind, b2]; grind
  by_cases k : b < least
  · exact k
  have x := sq_le (OrderedRing.mul_nonneg hS h1) (OrderedRing.mul_le_mul_of_nonneg_left (show least ≤ b by grind) hS)
  rw [big] at x
  by_cases c : 0 ≤ S*A - S*ring
  · have := sq_le c (show S*A - S*ring ≤ hi - S*ring by grind); grind
  · have := sq_le (show 0 ≤ -(S*A - S*ring) by grind) (show -(S*A - S*ring) ≤ -(lo - S*ring) by grind); grind
theorem outside_tube (S A H ring most gap b : K) (hS : 0 ≤ S) (b0 : 0 ≤ b) (b2 : b*b = (A - ring)*(A - ring) + H*H) (h1 : 0 ≤ gap)
    (h2 : gap ≤ S*A - S*ring ∨ gap ≤ -(S*A - S*ring) ∨ gap = 0) (h3 : S*most*(S*most) < gap*gap + S*H*(S*H)) : most < b := by
  have big : S*b*(S*b) = (S*A - S*ring)*(S*A - S*ring) + S*H*(S*H) := by rw [show S*b*(S*b) = S*S*(b*b) by grind, b2]; grind
  by_cases k : most < b
  · exact k
  have x := sq_le (OrderedRing.mul_nonneg hS b0) (OrderedRing.mul_le_mul_of_nonneg_left (show b ≤ most by grind) hS)
  rw [big] at x
  generalize S*A - S*ring = d at *
  have : gap*gap ≤ d*d := by
    rcases h2 with h2 | h2 | h2
    · exact sq_le h1 h2
    · have := sq_le h1 h2; grind
    · subst h2; have := square_nonneg d; grind
  grind
/-- A point of a torus is as far from the middle of its tube as the tube is wide, or nearer if it lies beyond the axis, which
only a tube that is wider than its ring reaches. -/
theorem on_tube (ring tube a d h c : K) (r0 : 0 ≤ ring) (t0 : 0 ≤ tube) (d0 : 0 ≤ d) (c0 : 0 ≤ c) (hd : d*d = a*a) (hc : c*c = (d - ring)*(d - ring) + h*h)
    (on : (a - ring)*(a - ring) + h*h = tube*tube) : c ≤ tube ∧ (tube ≤ ring → tube ≤ c) := by
  have rd := OrderedRing.mul_nonneg r0 d0
  have h2 := square_nonneg h
  have same : a = d ∨ a = -d := by
    have : (a - d)*(a + d) = 0 := by grind
    by_cases k : a - d = 0
    · exact .inl (by grind)
    · exact .inr (by grind)
  constructor
  · apply le_of_sq_le t0
    rcases same with s | s <;> subst s <;> grind
  · intro h0
    have a0 := (abs_of_sq (d := a - ring) t0 (by grind)).1
    apply le_of_sq_le c0
    rcases same with s | s
    · subst s; grind
    · have : d = 0 := by grind
      subst this; subst s; grind
/-- **What is found too far is too far**: no point of the face is within `e` of that place on the triangle. -/
theorem far_sound (f : Exact) (e : Int) (w : Stray) (a b c : P) (h : f.far e w a b c = true) : ¬ Near f (e : K) a b c := by
  simp only [Exact.far, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨he, i0⟩, j0⟩, m0⟩, s0⟩, h⟩ := h
  have lift : ∀ {x y : Int}, x ≤ y → (x : K) ≤ y := cast_all
  have less : ∀ {x y : Int}, x < y → (x : K) < y := by
    intro x y h; have := lift (show x + 1 ≤ y by omega); have := OrderedRing.zero_lt_one (R := K); rw [cast_add, cast_one] at *; grind
  have pos : ∀ {x : Int}, 0 ≤ x → (0 : K) ≤ x := fun h => by have := lift h; rwa [cast_zero] at this
  have he := pos he; have i0 := pos i0; have j0 := pos j0; have m0 := pos m0
  have s0 : (0 : K) < ((w.i + w.j + w.m : Int) : K) := (cast_sign _).1.2 s0
  obtain ⟨v0, v1⟩ := inv_pos s0
  have sum : ((w.i + w.j + w.m : Int) : K) = w.i + w.j + w.m := by simp only [cast_add]
  generalize hS : ((w.i + w.j + w.m : Int) : K) = S at *
  generalize S⁻¹ = v at *
  intro near
  have one : v*w.i + v*w.j + v*w.m = 1 := by rw [← v1, sum]; grind
  obtain ⟨q, on, close⟩ := near _ ⟨v*w.i, v*w.j, v*w.m, OrderedRing.mul_nonneg (by grind) i0, OrderedRing.mul_nonneg (by grind) j0,
    OrderedRing.mul_nonneg (by grind) m0, one, rfl⟩
  have at' := fun o => face_mix o a b c _ _ _ _ one (rfl : (_ : V K) = _)
  generalize (⟨_, _, _⟩ : V K) = p at at' close
  have place : ∀ o : P, ((P.shares w.i w.j w.m (a.sub o) (b.sub o) (c.sub o)).v : V K) = ⟨S*(p.off o).x, S*(p.off o).y, S*(p.off o).z⟩ := by
    intro o; rw [at' o]; simp only [blend, P.shares, P.v, cast_add, cast_mul]; congr 1 <;> grind
  have axis : ∀ o n : P, 0 < n.mul n → 0 ≤ w.k → n.mul n ≤ w.k*w.k → (0 : K) ≤ w.k ∧
      ((n.mul (P.shares w.i w.j w.m (a.sub o) (b.sub o) (c.sub o)) : Int) : K) = S * farAlong o n p ∧
      ∀ a' : K, 0 ≤ a' → a'*a' = away2 o n q → (((p.off o).cross n.v).long - a')*(((p.off o).cross n.v).long - a') + (farAlong o n p - farAlong o n q)*(farAlong o n p - farAlong o n q) ≤ e*w.k*(e*w.k) := by
    intro o n n0 k0 kk
    refine ⟨pos k0, by rw [← mul_v, place o]; simp only [farAlong, V.mul]; grind, fun a' h0 h2 => ?_⟩
    have z := half_plane o n p q a' h0 h2
    have kk : (n.v : V K).mul n.v ≤ w.k*w.k := by rw [mul_v, ← cast_mul]; exact lift kk
    have x := OrderedRing.mul_le_mul_of_nonneg_right kk (dist_nonneg p q)
    have y := OrderedRing.mul_le_mul_of_nonneg_left close (square_nonneg (w.k : K))
    grind
  -- How far out the place is.
  have between : ∀ (d : P) (d' : V K), (d.v : V K) = ⟨S*d'.x, S*d'.y, S*d'.z⟩ → 0 ≤ w.lo → 0 ≤ w.hi → w.lo*w.lo ≤ d.mul d → d.mul d ≤ w.hi*w.hi → (w.lo : K) ≤ S*d'.long ∧ S*d'.long ≤ w.hi := by
    intro d d' hd l0 h0 l h
    rw [← long_times S (by grind) d', ← hd]
    have z := long_sq (d.v : V K); rw [mul_v] at z
    exact ⟨le_of_sq_le (long_nonneg _) (by rw [z, ← cast_mul]; exact lift l), le_of_sq_le (pos h0) (by rw [z, ← cast_mul]; exact lift h)⟩
  have crossed : ∀ o n : P, (((P.shares w.i w.j w.m (a.sub o) (b.sub o) (c.sub o)).cross n).v : V K) =
      ⟨S*((p.off o).cross n.v).x, S*((p.off o).cross n.v).y, S*((p.off o).cross n.v).z⟩ := by
    intro o n; rw [← cross_v, place o]; simp only [V.cross]; congr 1 <;> grind
  -- Times the sum of the shares, all is in whole numbers.
  have times : ∀ {x y : K}, S*x < S*y → x < y := by
    intro x y h; by_cases c : x < y
    · exact c
    · have := OrderedRing.mul_le_mul_of_nonneg_left (show y ≤ x by grind) (show 0 ≤ S by grind); grind
  have ball := fun o => between _ _ (place o)
  clear one at' place v0 v1 sum i0 j0 m0 near
  match f with
  | .plane o n =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
    obtain ⟨⟨⟨n0, k0⟩, kk⟩, h⟩ := h
    obtain ⟨k0, hh, near⟩ := axis o n n0 k0 kk
    simp only [Exact.on] at on
    have r := near _ (long_nonneg _) (long_sq _)
    rw [on] at r
    have := square_nonneg (((p.off o).cross (n.v : V K)).long - ((q.off o).cross n.v).long)
    have z := abs_of_sq (d := farAlong o n p) (OrderedRing.mul_nonneg he k0) (by grind)
    rcases h with h | h <;> have h := less h <;> simp only [cast_mul, cast_neg, hS, hh] at h
    · have := times h; grind
    · have := times (show S*(e*w.k) < S*(-farAlong o n p) by grind); grind
  | .cylinder o n r =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
    obtain ⟨⟨⟨⟨⟨n0, k0⟩, kk⟩, ⟨⟨l1, l2⟩, l3⟩, l4⟩, r0⟩, h⟩ := h
    obtain ⟨k0, _, near⟩ := axis o n n0 k0 kk
    obtain ⟨g1, g2⟩ := between _ _ (crossed o n) l1 l2 l3 l4
    simp only [Exact.on] at on
    have z := first_from (OrderedRing.mul_nonneg he k0) (near r (pos r0) on.symm) (Std.le_refl _)
    rcases h with h | h <;> have h := less h <;> simp only [cast_mul, cast_sub, cast_add, hS] at h
    · have := times (show S*((p.off o).cross n.v).long < S*(r - e*w.k) by grind); grind
    · have := times (show S*(r + e*w.k) < S*((p.off o).cross n.v).long by grind); grind
  | .ball o r =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
    obtain ⟨⟨⟨⟨⟨l1, l2⟩, l3⟩, l4⟩, r0⟩, h⟩ := h
    obtain ⟨g1, g2⟩ := ball o l1 l2 l3 l4
    simp only [Exact.on] at on
    have n := long_near (p.off o) (q.off o) r (pos r0) on
    have z := abs_of_sq he (Std.le_trans n (show _ ≤ (e : K)*e by
      simp only [V.off]; simp only [dist] at close
      rw [show p.x - o.x - (q.x - o.x) = p.x - q.x by grind, show p.y - o.y - (q.y - o.y) = p.y - q.y by grind, show p.z - o.z - (q.z - o.z) = p.z - q.z by grind]; exact close))
    rcases h with h | h <;> have h := less h <;> simp only [cast_mul, cast_sub, cast_add, hS] at h
    · have := times (show S*(p.off o).long < S*(r - e) by grind); grind
    · have := times (show S*(r + e) < S*(p.off o).long by grind); grind
  | .cone o n r t w' =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
    obtain ⟨⟨⟨⟨⟨⟨⟨n0, k0⟩, kk⟩, ⟨⟨l1, l2⟩, l3⟩, l4⟩, w0⟩, ln⟩, ll⟩, h⟩ := h
    obtain ⟨k0, hh, near⟩ := axis o n n0 k0 kk
    obtain ⟨g1, g2⟩ := between _ _ (crossed o n) l1 l2 l3 l4
    have w0 := pos w0; have ln := pos ln
    have ll : (t : K)*t + w'*w' ≤ w.l*w.l := by have := lift ll; simpa only [cast_add, cast_mul] using this
    simp only [Exact.on] at on
    have a0 := long_nonneg ((q.off o).cross (n.v : V K)); have a2 := long_sq ((q.off o).cross (n.v : V K))
    have r1 := near _ a0 a2
    change _ = away2 o n q at a2
    rw [← a2] at on
    generalize ((q.off o).cross (n.v : V K)).long = a' at *
    generalize ((p.off o).cross (n.v : V K)).long = A at *
    generalize farAlong o n q = h' at *; generalize farAlong o n p = H at *
    have ek := OrderedRing.mul_nonneg he k0
    have wa := OrderedRing.mul_nonneg w0 a0
    have side := fun x y => mul_le (⟨x, y, 0⟩ : V K) ⟨A - a', H - h', 0⟩ w.l (e*w.k) ln ek
    have s1 := side w' t (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
    have s2 := side w' (-t) (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
    have s3 := side (-w') t (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
    have s4 := side (-w') (-t) (by simp only [V.mul]; grind) (by simp only [V.mul]; grind)
    simp only [V.mul] at s1 s2 s3 s4
    have q1 : (w'*r + t*h' : K) ≤ w'*a' := le_of_sq_le wa (by grind)
    have q2 : -(w'*r + t*h' : K) ≤ w'*a' := le_of_sq_le wa (by grind)
    have q3 : (w'*a' : K) = w'*r + t*h' ∨ (w'*a' : K) = -(w'*r + t*h') := by
      by_cases c : (0 : K) ≤ w'*r + t*h'
      · exact .inl (by have := le_of_sq_le c (a := w'*a') (by grind); grind)
      · exact .inr (by have := le_of_sq_le (show (0 : K) ≤ -(w'*r + t*h') by grind) (a := w'*a') (by grind); grind)
    have g1 := OrderedRing.mul_le_mul_of_nonneg_left g1 w0; have g2 := OrderedRing.mul_le_mul_of_nonneg_left g2 w0
    rcases h with (h | h) | ⟨h, h5⟩
    · have h := less h; simp only [cast_mul, cast_add, hS, hh] at h
      have := times (show S*(w'*A + e*w.k*w.l) < S*(w'*r + t*H) by grind); grind
    · have h := less h; simp only [cast_mul, cast_add, cast_neg, hS, hh] at h
      have := times (show S*(w'*A + e*w.k*w.l) < S*(-(w'*r + t*H)) by grind); grind
    · have h := less h; have h5 := less h5; simp only [cast_mul, cast_add, cast_neg, hS, hh] at h h5
      have u1 := times (show S*(w'*r + t*H + e*w.k*w.l) < S*(w'*A) by grind)
      have u2 := times (show S*(-(w'*r + t*H) + e*w.k*w.l) < S*(w'*A) by grind)
      rcases q3 with q3 | q3 <;> grind
  | .torus o n ring tube =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
    obtain ⟨⟨⟨⟨⟨⟨n0, k0⟩, kk⟩, ⟨⟨l1, l2⟩, l3⟩, l4⟩, r0⟩, t0⟩, h⟩ := h
    have r0 := pos r0
    obtain ⟨k0, hh, near⟩ := axis o n n0 k0 kk
    obtain ⟨g1, g2⟩ := between _ _ (crossed o n) l1 l2 l3 l4
    obtain ⟨a', a2, on⟩ := on
    have ek := OrderedRing.mul_nonneg he k0
    have t0 := pos t0
    -- The point of the face, as far out as it is, and how far that is from the middle of the tube.
    have o0 := long_nonneg ((q.off o).cross (n.v : V K)); have o2 := long_sq ((q.off o).cross (n.v : V K))
    have r1 := near _ o0 o2
    change _ = away2 o n q at o2
    rw [← a2] at o2
    generalize ((q.off o).cross (n.v : V K)).long = d at *
    generalize ((p.off o).cross (n.v : V K)).long = A at *
    generalize farAlong o n q = h' at *; generalize farAlong o n p = H at *
    have b0 := long_nonneg (⟨A - ring, H, 0⟩ : V K); have b2 := long_sq (⟨A - ring, H, 0⟩ : V K)
    have c0 := long_nonneg (⟨d - ring, h', 0⟩ : V K); have c2 := long_sq (⟨d - ring, h', 0⟩ : V K)
    generalize (⟨A - ring, H, 0⟩ : V K).long = b at *; generalize (⟨d - ring, h', 0⟩ : V K).long = c at *
    simp only [V.mul] at b2 c2
    have z := from_middle (A - ring) H (d - ring) h' (e*w.k) b c ek b0 c0 (by grind) (by grind) (by grind)
    obtain ⟨t1, t2⟩ := on_tube (ring : K) tube a' d h' c r0 t0 o0 c0 o2 (by rw [c2]; grind) on
    clear on o2 a2 r1 o0 near
    have S0 : 0 ≤ S := by grind
    rcases h with ⟨⟨⟨h0, h1⟩, h2⟩, h3⟩ | ⟨⟨h1, h2⟩, h3⟩
    · -- The tube does not reach the axis, so the point is on its own side of it.
      have h0 := lift h0; have h1 := pos h1; have h2 := less h2; have h3 := less h3
      simp only [cast_mul, cast_add, cast_sub, hS, hh] at h1 h2 h3
      have ct := t2 h0
      have := inside_tube S A H ring (tube - e*w.k) w.lo w.hi b S0 b0 (by rw [b2]; grind) g1 g2 h1 h2 h3; grind
    · have h1 := pos h1; have h3 := less h3
      simp only [cast_mul, cast_add, hS, hh] at h1 h3
      have h2 : (w.gap : K) ≤ S*A - S*ring ∨ (w.gap : K) ≤ -(S*A - S*ring) ∨ (w.gap : K) = 0 := by
        rcases h2 with (h2 | h2) | h2
        · have h2 := lift h2; simp only [cast_mul, cast_sub, hS] at h2; exact .inl (by grind)
        · have h2 := lift h2; simp only [cast_mul, cast_sub, hS] at h2; exact .inr (.inl (by grind))
        · exact .inr (.inr (by rw [h2, cast_zero]))
      have := outside_tube S A H ring (tube + e*w.k) w.gap b S0 b0 (by rw [b2]; grind) h1 h2 h3; grind

/-! ## In numbers of 128 bits -/
def P.within (a : P) (m : Int) : Bool := decide (-m ≤ a.x) && decide (a.x ≤ m) && decide (-m ≤ a.y) && decide (a.y ≤ m) && decide (-m ≤ a.z) && decide (a.z ≤ m)
def small (m : Int) (l : List Int) : Bool := l.all fun x => decide (-m ≤ x) && decide (x ≤ m)
def Exact.place : Exact → P | plane c _ => c | cylinder c _ _ => c | cone c _ _ _ _ => c | ball c _ => c | torus c _ _ _ => c
def Exact.way : Exact → P | plane _ n => n | cylinder _ n _ => n | cone _ n _ _ _ => n | ball _ _ => ⟨0, 0, 0⟩ | torus _ n _ _ => n
def Exact.sizes : Exact → List Int | plane _ _ => [] | cylinder _ _ r => [r] | cone _ _ r _ _ => [r] | ball _ r => [r] | torus _ _ ring tube => [ring, tube]
def Exact.slope : Exact → List Int | cone _ _ _ t w => [t, w] | _ => []
/-- What the program asks before it computes anything: places within 2^30 ticks of the face's own, directions up to 2^30, and
sizes up to 2^62. -/
def Exact.fits (f : Exact) (e : Int) (s : Shown) (a b c : P) : Bool :=
  (a.sub f.place).within (2^30) && (b.sub f.place).within (2^30) && (c.sub f.place).within (2^30) && f.way.within (2^30) && small (2^30) f.slope && small (2^62) f.sizes
  && decide (e ≤ 2^30) && small (2^31) [s.k, s.l, s.wide, s.look.w] && s.look.g.within (2^30) && small (2^30) [s.turn.1, s.turn.2]
  && small (2^62) [s.look.lo.1, s.look.lo.2.1, s.look.lo.2.2, s.look.hi.1, s.look.hi.2.1, s.look.hi.2.2]
def Exact.fitsFar (f : Exact) (e : Int) (s : Stray) (a b c : P) : Bool :=
  (a.sub f.place).within (2^30 / 24) && (b.sub f.place).within (2^30 / 24) && (c.sub f.place).within (2^30 / 24) && f.way.within (2^30) && small (2^30) f.slope && small (2^59) f.sizes
  && decide (e ≤ 2^30) && small (2^31) [s.k, s.l] && small (2^62) [s.lo, s.hi, s.gap] && decide (s.i + s.j + s.m ≤ 8) && decide (e * s.k ≤ 2^59)
theorem times_within {a b m n : Int} (h1 : -m ≤ a) (h2 : a ≤ m) (h3 : -n ≤ b) (h4 : b ≤ n) : -(m*n) ≤ a*b ∧ a*b ≤ m*n := by
  have p := Int.mul_nonneg (show 0 ≤ m - a by omega) (show 0 ≤ n + b by omega)
  have q := Int.mul_nonneg (show 0 ≤ m + a by omega) (show 0 ≤ n - b by omega)
  have r := Int.mul_nonneg (show 0 ≤ m - a by omega) (show 0 ≤ n - b by omega)
  have s := Int.mul_nonneg (show 0 ≤ m + a by omega) (show 0 ≤ n + b by omega)
  constructor <;> grind
theorem P.within_iff (a : P) (m : Int) : a.within m = true ↔ (-m ≤ a.x ∧ a.x ≤ m) ∧ (-m ≤ a.y ∧ a.y ≤ m) ∧ -m ≤ a.z ∧ a.z ≤ m := by
  simp only [P.within, Bool.and_eq_true, decide_eq_true_eq]; constructor <;> intro h <;> simp only [h, and_self]
/-- How far along, how far out, and the squares and sums of these, all fit. -/
theorem way_fits (n a : P) (hn : n.within (2^30) = true) (ha : a.within (2^30) = true) :
    -(3*2^60) ≤ n.mul a ∧ n.mul a ≤ 3*2^60 ∧ (a.cross n).within (2^61) = true := by
  rw [P.within_iff] at *
  obtain ⟨⟨n1, n2⟩, ⟨n3, n4⟩, n5, n6⟩ := hn; obtain ⟨⟨a1, a2⟩, ⟨a3, a4⟩, a5, a6⟩ := ha
  have xx := times_within n1 n2 a1 a2; have yy := times_within n3 n4 a3 a4; have zz := times_within n5 n6 a5 a6
  have yz := times_within a3 a4 n5 n6; have zy := times_within a5 a6 n3 n4; have zx := times_within a5 a6 n1 n2
  have xz := times_within a1 a2 n5 n6; have xy := times_within a1 a2 n3 n4; have yx := times_within a3 a4 n1 n2
  simp only [P.mul, P.cross]; omega
theorem self_times (a : Int) : 0 ≤ a*a := by
  by_cases h : 0 ≤ a
  · exact Int.mul_nonneg h h
  · have := Int.mul_nonneg (show 0 ≤ -a by omega) (show 0 ≤ -a by omega); grind
theorem square_fits (d : P) (m : Int) (h : d.within m = true) : 0 ≤ d.mul d ∧ d.mul d ≤ 3*(m*m) := by
  rw [P.within_iff] at h
  obtain ⟨⟨h1, h2⟩, ⟨h3, h4⟩, h5, h6⟩ := h
  have x := times_within h1 h2 h1 h2; have y := times_within h3 h4 h3 h4; have z := times_within h5 h6 h5 h6
  have x0 := self_times d.x
  have y0 := self_times d.y
  have z0 := self_times d.z
  simp only [P.mul]; omega
/-- **No sum on the way to an answer is longer than 128 bits allow**: the largest of each kind, from what is asked first. `d` stands
for a place that is seen across the axis, `h` for one along it, `x` for `e` times `k`. -/
theorem near_fits (g d : P) (w lo hi h ring tube x r t v u : Int) (hg : g.within (2^30) = true) (hd : d.within (2^61) = true)
    (hw : -2^31 ≤ w ∧ w ≤ 2^31) (hlo : -2^62 ≤ lo ∧ lo ≤ 2^62) (hhi : -2^62 ≤ hi ∧ hi ≤ 2^62) (hh : -(3*2^60) ≤ h ∧ h ≤ 3*2^60)
    (hR : -2^62 ≤ ring ∧ ring ≤ 2^62) (hT : -2^62 ≤ tube ∧ tube ≤ 2^62) (hx : -2^61 ≤ x ∧ x ≤ 2^61) (hr : -2^62 ≤ r ∧ r ≤ 2^62)
    (ht : -2^30 ≤ t ∧ t ≤ 2^30) (hv : -2^30 ≤ v ∧ v ≤ 2^30) (hu : -2^31 ≤ u ∧ u ≤ 2^31) :
    d.mul d < 2^127 ∧ hi*hi < 2^127 ∧ (-2^127 < lo*w ∧ lo*w < 2^127) ∧ (-2^127 < g.mul d ∧ g.mul d < 2^127)
    ∧ (lo - ring)*(lo - ring) + h*h < 2^127 ∧ (tube + x)*(tube + x) < 2^127
    ∧ (-2^127 < (tube - x)*w ∧ (tube - x)*w < 2^127) ∧ (-2^127 < t*(lo - ring) + v*h ∧ t*(lo - ring) + v*h < 2^127)
    ∧ (-2^127 < v*r + t*h - x*u ∧ v*r + t*h - x*u < 2^127) ∧ (-2^127 < v*r + t*h + x*u ∧ v*r + t*h + x*u < 2^127) := by
  have s := (square_fits d _ hd).2
  have gd : -2^127 < g.mul d ∧ g.mul d < 2^127 := by
    rw [P.within_iff] at hg hd
    have a := times_within hg.1.1 hg.1.2 hd.1.1 hd.1.2; have b := times_within hg.2.1.1 hg.2.1.2 hd.2.1.1 hd.2.1.2
    have c := times_within hg.2.2.1 hg.2.2.2 hd.2.2.1 hd.2.2.2
    simp only [P.mul]; omega
  have p1 := times_within hhi.1 hhi.2 hhi.1 hhi.2; have p2 := times_within hlo.1 hlo.2 hw.1 hw.2
  have p3 := times_within (a := lo - ring) (b := lo - ring) (m := 2^63) (n := 2^63) (by omega) (by omega) (by omega) (by omega)
  have p4 := times_within hh.1 hh.2 hh.1 hh.2
  have p5 := times_within (a := tube + x) (b := tube + x) (m := 2^63) (n := 2^63) (by omega) (by omega) (by omega) (by omega)
  have p6 := times_within (a := tube - x) (m := 2^63) (by omega) (by omega) hw.1 hw.2
  have p7 := times_within (b := lo - ring) (n := 2^63) ht.1 ht.2 (by omega) (by omega); have p8 := times_within hv.1 hv.2 hh.1 hh.2
  have p9 := times_within hv.1 hv.2 hr.1 hr.2; have pa := times_within ht.1 ht.2 hh.1 hh.2; have pb := times_within hx.1 hx.2 hu.1 hu.2
  refine ⟨by omega, by omega, by omega, gd, by omega, by omega, by omega, by omega, by omega, by omega⟩
/-- The same for a place that is too far, where all is times the sum of the shares, eight at most. -/
theorem far_fits (s w r t h x l lo ring tube gap : Int) (hs : 0 ≤ s ∧ s ≤ 8) (hw : 0 ≤ w ∧ w ≤ 2^30) (hr : -2^59 ≤ r ∧ r ≤ 2^59) (ht : -2^30 ≤ t ∧ t ≤ 2^30)
    (hh : -(3*2^60) ≤ h ∧ h ≤ 3*2^60) (hx : 0 ≤ x ∧ x ≤ 2^59) (hl : 0 ≤ l ∧ l ≤ 2^31) (hlo : 0 ≤ lo ∧ lo ≤ 2^62) (hR : 0 ≤ ring ∧ ring ≤ 2^59)
    (hT : 0 ≤ tube ∧ tube ≤ 2^59) (hg : 0 ≤ gap ∧ gap ≤ 2^62) :
    (-2^127 < s*(w*r) + t*h + s*(x*l) ∧ s*(w*r) + t*h + s*(x*l) < 2^127) ∧ (-2^127 < s*(w*r) + t*h ∧ s*(w*r) + t*h < 2^127) ∧ w*lo + s*(x*l) < 2^127
    ∧ (lo - s*ring)*(lo - s*ring) + h*h < 2^127 ∧ s*(tube + x)*(s*(tube + x)) < 2^127 ∧ gap*gap + h*h < 2^127 := by
  have hw' : -2^30 ≤ w ∧ w ≤ 2^30 := by omega
  have a := times_within hw'.1 hw'.2 hr.1 hr.2
  have b := times_within (a := s) (m := 8) (by omega) hs.2 a.1 a.2
  have c := times_within ht.1 ht.2 hh.1 hh.2
  have d := times_within (a := x) (b := l) (m := 2^59) (n := 2^31) (by omega) hx.2 (by omega) hl.2
  have e := times_within (a := s) (m := 8) (by omega) hs.2 d.1 d.2
  have f := times_within hw'.1 hw'.2 (b := lo) (n := 2^62) (by omega) hlo.2
  have g := times_within (a := s) (b := ring) (m := 8) (n := 2^59) (by omega) hs.2 (by omega) hR.2
  have g0 := Int.mul_nonneg hs.1 hR.1
  have i := times_within (a := lo - s*ring) (b := lo - s*ring) (m := 2^62) (n := 2^62) (by omega) (by omega) (by omega) (by omega)
  have j := times_within hh.1 hh.2 hh.1 hh.2
  have k := times_within (a := s) (b := tube + x) (m := 8) (n := 2^60) (by omega) hs.2 (by omega) (by omega)
  have l' := times_within k.1 k.2 k.1 k.2
  have o := times_within (a := gap) (b := gap) (m := 2^62) (n := 2^62) (by omega) hg.2 (by omega) hg.2
  refine ⟨by omega, by omega, by omega, by omega, by omega, by omega⟩
end Geo

#print axioms Geo.mul_self
#print axioms Geo.long_nonneg
#print axioms Geo.long_sq
#print axioms Geo.mul_le
#print axioms Geo.mul_mix
#print axioms Geo.shares_le
#print axioms Geo.long_mix
#print axioms Geo.mix_long
#print axioms Geo.inv_pos
#print axioms Geo.zero_of_sq
#print axioms Geo.stand_out
#print axioms Geo.brought
#print axioms Geo.mul_v
#print axioms Geo.cross_v
#print axioms Geo.look_sound
#print axioms Geo.face_mix
#print axioms Geo.cross_mix
#print axioms Geo.sq_of_abs
#print axioms Geo.cone_foot
#print axioms Geo.ring_foot
#print axioms Geo.ball_foot
#print axioms Geo.shares_one
#print axioms Geo.short
#print axioms Geo.tube_most
#print axioms Geo.tube_least
#print axioms Geo.cast_all
#print axioms Geo.near_sound
#print axioms Geo.half_plane
#print axioms Geo.abs_of_sq
#print axioms Geo.first_from
#print axioms Geo.long_times
#print axioms Geo.from_middle
#print axioms Geo.long_near
#print axioms Geo.inside_tube
#print axioms Geo.outside_tube
#print axioms Geo.on_tube
#print axioms Geo.far_sound
#print axioms Geo.times_within
#print axioms Geo.P.within_iff
#print axioms Geo.way_fits
#print axioms Geo.self_times
#print axioms Geo.square_fits
#print axioms Geo.near_fits
#print axioms Geo.far_fits
