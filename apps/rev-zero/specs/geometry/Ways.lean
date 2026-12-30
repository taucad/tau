import Moves
/-! Hinges, slides and ways out: what a whole path of poses says about every angle, every stretch and every order of parts.
Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## A whole way -/
/-- Every leg begins where the one before it ends. -/
def joins : Leg → List Leg → Bool
  | _, [] => true
  | l, m :: r => l.r == m.q && l.f == m.e && joins m r
/-- The part stands as it was made. -/
def Leg.rests (l : Leg) (c : P) : Bool := decide (0 < l.q.a) && l.q.b == 0 && l.q.c == 0 && l.q.d == 0 && l.e == c
/-- Two closed meshes, planes between them for each leg, and a walk over the skin of each, as they stand at the start. -/
def wayAt (A B : Mesh) (d : Int) (c : P) (way : List (Leg × Pairs)) (over under : List Walk) : Bool :=
  decide (0 < d) && A.closed && B.closed
  && (match way.map Prod.fst with | [] => false | l :: r => l.rests c && joins l r)
  && (way.all fun s => s.1.sane && s.2.holdOn A B d s.1 c A.faces B.faces)
  && allOut A B d over && allOut B A d under
theorem at_rest (l : Leg) (c : P) (h : l.rests c = true) (v : V K) : l.at c 0 v = v := by
  simp only [Leg.rests, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨a, b⟩, c'⟩, d⟩, e⟩ := h
  have a := cast_lt (K := K) a; rw [cast_zero] at a
  have m := OrderedRing.mul_pos a a
  have i : ((l.q.a : K) * l.q.a) * ((l.q.a : K) * l.q.a)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have s : (mixQ 0 l.q.k l.r.k : Quat K).size (mixQ 0 l.q.k l.r.k) = (l.q.a : K) * l.q.a := by
    rw [mix_size, size_cast, size_cast, size_cast]; simp only [Quat.size, b, c', d, cast_add, cast_mul, cast_zero]; grind
  simp only [Leg.at, pose]; rw [s]
  subst e
  apply vext <;> simp only [mixQ, mixV, Quat.k, b, c', d, cast_zero, P.v] <;> generalize ((l.q.a : K) * l.q.a)⁻¹ = j at * <;> grind
theorem at_joint (l m : Leg) (c : P) (h : l.r = m.q) (g : l.f = m.e) : l.at c (1 : K) = m.at c 0 := by
  have q : (mixQ 1 l.q.k l.r.k : Quat K) = mixQ 0 m.q.k m.r.k := by simp only [mixQ, h]; congr 1 <;> grind
  have e : (mixV 1 l.e.v l.f.v : V K) = mixV 0 m.e.v m.f.v := by rw [g]; apply vext <;> simp only [mixV] <;> grind
  simp only [Leg.at, q, e]
/-- **What passes never comes nearer than `d`**, at no time of no leg. -/
theorem way_sound (A B : Mesh) (d : Int) (c : P) (way : List (Leg × Pairs)) (over under : List Walk) (h : wayAt A B d c way over under = true) :
    ∀ s ∈ way, ∀ t : K, During t → ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (s.1.at c t w) := by
  simp only [wayAt, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨hd, hA⟩, hB⟩, hj⟩, hl⟩, ho⟩, hu⟩ := h
  have zero : During (0 : K) := ⟨by grind, by have := OrderedRing.zero_lt_one (R := K); grind⟩
  have one : During (1 : K) := ⟨by have := OrderedRing.zero_lt_one (R := K); grind, by grind⟩
  have far : ∀ s ∈ way, s.1.sane = true ∧ ∀ t : K, During t → ∀ p q : V K, A.skin p → B.skin q → (d : K) * d ≤ dist p (s.1.at c t q) := by
    intro s hs
    have := List.all_eq_true.1 hl s hs
    simp only [Bool.and_eq_true] at this
    exact ⟨this.1, fun t ht p q ⟨f, hf, hp⟩ ⟨g, hg, hq⟩ => pairs_on A B d s.1 this.1 c s.2 _ _ this.2 f hf g hg t ht.1 ht.2 p q hp hq⟩
  -- From leg to leg.
  have along : ∀ (r : List (Leg × Pairs)) (s : Leg × Pairs), s ∈ way → (∀ x ∈ r, x ∈ way) → joins s.1 (r.map Prod.fst) = true →
      (∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (s.1.at c 0 w)) →
      ∀ x ∈ s :: r, ∀ t : K, During t → ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (x.1.at c t w) := by
    intro r
    induction r with
    | nil =>
      intro s hs _ _ first x hx
      rcases List.mem_cons.1 hx with rfl | hx
      · exact leg_apart A B hA hB d hd _ c (far _ hs).1 (far _ hs).2 first
      · exact absurd hx List.not_mem_nil
    | cons m r ih =>
      intro s hs hr j first x hx
      have go := leg_apart A B hA hB d hd _ c (far _ hs).1 (far _ hs).2 first
      simp only [List.map_cons, joins, Bool.and_eq_true, beq_iff_eq] at j
      rcases List.mem_cons.1 hx with rfl | hx
      · exact go
      · refine ih m (hr m List.mem_cons_self) (fun x hx => hr x (List.mem_cons_of_mem _ hx)) j.2 ?_ x hx
        rw [← at_joint s.1 m.1 c j.1.1 j.1.2]; exact go 1 one
  cases way with
  | nil => simp at hj
  | cons s r =>
    simp only [List.map_cons, Bool.and_eq_true] at hj
    refine along r s List.mem_cons_self (fun x hx => List.mem_cons_of_mem _ hx) hj.2 ?_
    have still : ∀ f ∈ A.faces, ∀ g ∈ B.faces, ∀ p q : V K, A.on f p → B.on g q → (d : K) * d ≤ dist p q := by
      intro f hf g hg p q hp hq
      have := (far s List.mem_cons_self).2 0 zero p q ⟨f, hf, hp⟩ ⟨g, hg, hq⟩
      rwa [at_rest _ _ hj.1] at this
    have d0 := cast_lt (K := K) hd; rw [cast_zero] at d0
    intro v w sv sw
    rw [at_rest _ _ hj.1]
    exact parts_apart A B hA hB (d : K) d0 (all_out A B hB d hd still over ho)
      (all_out B A hA d hd (fun f hf g hg p q hp hq => by rw [dist_comm]; exact still g hg f hf q p hq hp) under hu) v w sv sw

/-! ## A hinge -/
/-- A turn about the direction `u`. Its half angle has the cosine and the sine of `a` and `b`, whatever their common size. -/
def turnBy (u : P) (a b : K) : Quat K := ⟨a, b * u.x, b * u.y, b * u.z⟩
def turnByI (u : P) (s : Int × Int) : Quat Int := ⟨s.1, s.2 * u.x, s.2 * u.y, s.2 * u.z⟩
theorem turnBy_cast (u : P) (s : Int × Int) : ((turnByI u s).k : Quat K) = turnBy u (s.1 : K) (s.2 : K) := by simp only [turnByI, Quat.k, turnBy, cast_mul]
/-- **The angles from the pose at rest up to that of `s`**, the way that `u` turns: `a` and `b` lie between the two. -/
def UpTo (s : Int × Int) (a b : K) : Prop := (a ≠ 0 ∨ b ≠ 0) ∧ 0 ≤ b ∧ 0 ≤ a * s.2 - b * s.1
def legsOf (u c : P) : Int × Int → List (Int × Int) → List Leg
  | _, [] => []
  | s, r :: l => ⟨turnByI u s, turnByI u r, c, c⟩ :: legsOf u c r l
/-- Stops at growing angles, all below a whole turn. -/
def growing : Int × Int → List (Int × Int) → Bool
  | _, [] => true
  | s, r :: l => decide (0 < s.1 * r.2 - s.2 * r.1) && decide (0 < r.2) && growing r l
/-- The same turn, whatever the size of its four numbers. -/
theorem pose_scale (q : Quat K) (c e v : V K) (k : K) (hk : k ≠ 0) (h : 0 < q.size q) : pose ⟨k*q.a, k*q.b, k*q.c, k*q.d⟩ c e v = pose q c e v := by
  have s : (⟨k*q.a, k*q.b, k*q.c, k*q.d⟩ : Quat K).size ⟨k*q.a, k*q.b, k*q.c, k*q.d⟩ = k*k*q.size q := by simp only [Quat.size]; grind
  have i : (q.size q) * (q.size q)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have kk : k * k ≠ 0 := by grind
  have j : (k*k*q.size q) * (k*k*q.size q)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have e' : (k*k*q.size q)⁻¹ * (k*k) = (q.size q)⁻¹ := by
    generalize (k*k*q.size q)⁻¹ = x at *; generalize (q.size q)⁻¹ = y at *; generalize q.size q = z at *; clear s h; grind
  simp only [pose]; rw [s, ← e']; clear i j e' s
  generalize (k*k*q.size q)⁻¹ = x
  apply vext <;> simp only <;> grind
theorem hinge_covers (u c : P) (last : Int × Int) : ∀ (l : List (Int × Int)) (s : Int × Int), growing s l = true → lastOf s l = last → l ≠ [] →
    (∀ x ∈ legsOf u c s l, x.sane = true) → ∀ a b : K, (a ≠ 0 ∨ b ≠ 0) → 0 ≤ (s.1 : K) * b - s.2 * a → 0 ≤ a * last.2 - b * last.1 → 0 ≤ b →
    ∃ x ∈ legsOf u c s l, ∃ t : K, During t ∧ ∀ v, x.at c t v = pose (turnBy u a b) c.v c.v v := by
  intro l
  induction l with
  | nil => intro s _ _ n; exact absurd rfl n
  | cons r l ih =>
    intro s g e _ sane a b ne lo hi b0
    simp only [growing, Bool.and_eq_true, decide_eq_true_eq] at g
    obtain ⟨⟨g1, g2⟩, g3⟩ := g
    have in_leg : 0 ≤ a * r.2 - b * r.1 → ∃ x ∈ legsOf u c s (r :: l), ∃ t : K, During t ∧ ∀ v, x.at c t v = pose (turnBy u a b) c.v c.v v := by
      intro up
      refine ⟨_, List.mem_cons_self, ?_⟩
      have sn := sane _ List.mem_cons_self
      have w := cast_lt (K := K) g1; rw [cast_zero, cast_sub, cast_mul, cast_mul] at w
      -- Shares of the two stops, `x` and `y`, each times what they span.
      generalize hx : a * (r.2 : K) - b * r.1 = x at *; generalize hy : (s.1 : K) * b - s.2 * a = y at *
      generalize hw : (s.1 : K) * r.2 - s.2 * r.1 = z at *
      have ea : z * a = x * s.1 + y * r.1 := by grind
      have eb : z * b = x * s.2 + y * r.2 := by grind
      have pos : 0 < x + y := by
        refine Classical.byContradiction fun no => ?_
        have x0 : x = 0 := by grind
        have y0 : y = 0 := by grind
        rw [x0, y0] at ea eb
        have za : z * a = 0 := by grind
        have zb : z * b = 0 := by grind
        rcases ne with k | k
        · exact mul_ne (show z ≠ 0 by grind) k za
        · exact mul_ne (show z ≠ 0 by grind) k zb
      have i : (x + y) * (x + y)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
      have ip : 0 < (x + y)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 pos
      have t0 := OrderedRing.mul_nonneg lo (show 0 ≤ (x + y)⁻¹ by grind); have t1 := OrderedRing.mul_nonneg up (show 0 ≤ (x + y)⁻¹ by grind)
      have dt : During (y * (x + y)⁻¹) := ⟨t0, by grind⟩
      refine ⟨y * (x + y)⁻¹, dt, fun v => ?_⟩
      have half := size_half _ sn _ dt.1 dt.2
      have p0 : 0 < (mixQ (y * (x + y)⁻¹) (turnByI u s).k (turnByI u r).k : Quat K).size (mixQ (y * (x + y)⁻¹) (turnByI u s).k (turnByI u r).k) := by
        have := OrderedRing.zero_lt_one (R := K); grind
      have zi : z * z⁻¹ = 1 := Field.mul_inv_cancel (by grind)
      have same := pose_scale _ c.v (mixV (y * (x + y)⁻¹) c.v c.v) v ((x + y) * z⁻¹) (by
        have := (Field.IsOrdered.inv_pos_iff).2 w; have := OrderedRing.mul_pos pos this; grind) p0
      have mv : (mixV (y * (x + y)⁻¹) c.v c.v : V K) = c.v := by apply vext <;> simp only [mixV] <;> grind
      show pose _ _ _ _ = _
      rw [← same, mv]
      congr 1
      rw [turnBy_cast, turnBy_cast]
      have ea' : a = z⁻¹ * (x * s.1 + y * r.1) := by rw [← ea]; grind
      have eb' : b = z⁻¹ * (x * s.2 + y * r.2) := by rw [← eb]; grind
      simp only [mixQ, turnBy]
      generalize (x + y)⁻¹ = j at *; generalize z⁻¹ = k at *
      clear same half p0 dt t0 t1 hx hy hw ea eb zi mv up lo hi
      rw [ea', eb']; clear ea' eb'
      congr 1 <;> grind
    by_cases up : 0 ≤ a * (r.2 : K) - b * r.1
    · exact in_leg up
    · cases l with
      | nil => simp only [lastOf] at e; subst e; exact absurd hi up
      | cons r' l =>
        obtain ⟨x, hx, t⟩ := ih r g3 e (by simp) (fun x hx => sane x (List.mem_cons_of_mem _ hx)) a b ne (by grind) hi b0
        exact ⟨x, List.mem_cons_of_mem _ hx, t⟩
/-- The parts about a hinge: the stops, and planes for each stretch between two of them. -/
def hingeAt (A B : Mesh) (d : Int) (u c : P) (last : Int × Int) (stops : List (Int × Int)) (planes : List Pairs) (over under : List Walk) : Bool :=
  growing (1, 0) stops && lastOf (1, 0) stops == last && decide (stops.length ≤ planes.length)
  && wayAt A B d c ((legsOf u c (1, 0) stops).zip planes) over under
theorem legs_length (u c : P) : ∀ (l : List (Int × Int)) (s : Int × Int), (legsOf u c s l).length = l.length := by
  intro l; induction l with
  | nil => intro s; rfl
  | cons r l ih => intro s; simp only [legsOf, List.length_cons, ih]
/-- **A hinge that passes never collides**: at every angle from rest to the last stop, the parts are at least `d` apart. -/
theorem hinge_sound (A B : Mesh) (d : Int) (u c : P) (last : Int × Int) (stops : List (Int × Int)) (planes : List Pairs) (over under : List Walk)
    (h : hingeAt A B d u c last stops planes over under = true) (a b : K) (k : UpTo last a b) :
    ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (pose (turnBy u a b) c.v c.v w) := by
  simp only [hingeAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
  have all := way_sound (K := K) A B d c _ over under h4
  have mem : ∀ x ∈ legsOf u c (1, 0) stops, ∃ p, (x, p) ∈ (legsOf u c (1, 0) stops).zip planes := fun x hx => zipped _ _ (by rw [legs_length]; exact h3) x hx
  have ne : stops ≠ [] := by
    intro e; subst e
    simp only [wayAt, legsOf, List.zip_nil_left, List.map_nil, Bool.and_false, Bool.false_and] at h4
    exact absurd h4 (by simp)
  simp only [wayAt, Bool.and_eq_true] at h4
  have sane : ∀ x ∈ legsOf u c (1, 0) stops, x.sane = true := by
    intro x hx; obtain ⟨p, hp⟩ := mem x hx
    have := List.all_eq_true.1 h4.1.1.2 _ hp
    simp only [Bool.and_eq_true] at this; exact this.1
  obtain ⟨x, hx, t, ht, e⟩ := hinge_covers u c last stops (1, 0) h1 h2 ne sane a b k.1 (by rw [cast_one, cast_zero]; have := k.2.1; grind) k.2.2 k.2.1
  obtain ⟨p, hp⟩ := mem x hx
  intro v w sv sw
  rw [← e]; exact all _ hp t ht v w sv sw

/-- **The same hinge seen from the part that moves**: when the other part, turned the other way about the axis, passes against
this one, this one never collides either. Long triangles that sweep past a thin pin need many short legs, the pin past them few. -/
theorem hinge_other (A B : Mesh) (d : Int) (u c : P) (hu : 0 < u.dot u) (last : Int × Int) (stops : List (Int × Int)) (planes : List Pairs) (over under : List Walk)
    (h : hingeAt B A d ⟨-u.x, -u.y, -u.z⟩ c last stops planes over under = true) (a b : K) (k : UpTo last a b) :
    ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (pose (turnBy u a b) c.v c.v w) := by
  intro v w sv sw
  have back : (turnBy ⟨-u.x, -u.y, -u.z⟩ a b : Quat K) = (turnBy u a b).turnedBack := by
    simp only [turnBy, Quat.turnedBack, cast_neg]; congr 1 <;> grind
  have near := hinge_sound (K := K) B A d ⟨-u.x, -u.y, -u.z⟩ c last stops planes over under h a b k w v sw sv
  rw [back] at near
  have pos : 0 < (turnBy u a b : Quat K).size (turnBy u a b) := by
    have hu := cast_lt (K := K) hu
    rw [cast_zero, ← dot_v] at hu; simp only [dotV, P.v] at hu
    have s : (turnBy u a b : Quat K).size (turnBy u a b) = a * a + b * b * ((u.x : K) * u.x + u.y * u.y + u.z * u.z) := by simp only [Quat.size, turnBy]; grind
    rw [s]
    have a0 := square_nonneg a; have b0 := square_nonneg b
    have square_pos : ∀ {x : K}, x ≠ 0 → 0 < x * x := by
      intro x n; have := square_nonneg x
      exact Std.lt_of_le_of_ne this fun e => n (by rcases Field.of_mul_eq_zero e.symm with e | e <;> exact e)
    by_cases z : b = 0
    · have n : a ≠ 0 := by rcases k.1 with n | n; exact n; exact absurd z n
      subst z
      have := square_pos n; grind
    · have := OrderedRing.mul_pos (square_pos z) hu; grind
  have m := pose_motion (turnBy u a b : Quat K) c.v c.v pos
  have same := m.dist w (pose (turnBy u a b).turnedBack c.v c.v v)
  rw [m.redo] at same
  rw [dist_comm, same]; grind

/-! ## A slide -/
def P.times (p : P) (n : Int) : P := ⟨n * p.x, n * p.y, n * p.z⟩
def P.add (a b : P) : P := ⟨a.x + b.x, a.y + b.y, a.z + b.z⟩
def slides (w c : P) : Int → List Int → List Leg
  | _, [] => []
  | s, r :: l => ⟨⟨1, 0, 0, 0⟩, ⟨1, 0, 0, 0⟩, c.add (w.times s), c.add (w.times r)⟩ :: slides w c r l
def rising : Int → List Int → Bool | _, [] => true | s, r :: l => decide (s < r) && rising r l
def lastI : Int → List Int → Int | s, [] => s | _, r :: l => lastI r l
theorem slides_length (w c : P) : ∀ (l : List Int) (s : Int), (slides w c s l).length = l.length := by
  intro l; induction l with
  | nil => intro s; rfl
  | cons r l ih => intro s; simp only [slides, List.length_cons, ih]
theorem slide_covers (w c : P) (last : Int) : ∀ (l : List Int) (s : Int), rising s l = true → lastI s l = last → l ≠ [] →
    ∀ x : K, (s : K) ≤ x → x ≤ last → ∃ g ∈ slides w c s l, ∃ t : K, During t ∧ ∀ v : V K, g.at c t v = v.plus x w.v := by
  intro l
  induction l with
  | nil => intro s _ _ n; exact absurd rfl n
  | cons r l ih =>
    intro s g e _ x lo hi
    simp only [rising, Bool.and_eq_true, decide_eq_true_eq] at g
    by_cases up : x ≤ (r : K)
    · refine ⟨_, List.mem_cons_self, ?_⟩
      have z := cast_lt (K := K) g.1
      have zi : ((r : K) - s) * ((r : K) - s)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
      have ip : 0 < ((r : K) - s)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 (by grind)
      have t0 := OrderedRing.mul_nonneg (show 0 ≤ x - s by grind) (show 0 ≤ ((r : K) - s)⁻¹ by grind)
      have t1 := OrderedRing.mul_nonneg (show 0 ≤ (r : K) - x by grind) (show 0 ≤ ((r : K) - s)⁻¹ by grind)
      refine ⟨(x - s) * ((r : K) - s)⁻¹, ⟨t0, by grind⟩, fun v => ?_⟩
      have one : ∀ t : K, (mixQ t (⟨1, 0, 0, 0⟩ : Quat Int).k (⟨1, 0, 0, 0⟩ : Quat Int).k : Quat K) = ⟨1, 0, 0, 0⟩ := by
        intro t; simp only [mixQ, Quat.k, cast_one, cast_zero]; congr 1 <;> grind
      have i1 : ((1 : K) * 1 + 0 * 0 + 0 * 0 + 0 * 0)⁻¹ = 1 := by
        have : (1 : K) * 1 + 0 * 0 + 0 * 0 + 0 * 0 = 1 := by grind
        rw [this]; have := Field.mul_inv_cancel (show (1 : K) ≠ 0 by have := OrderedRing.zero_lt_one (R := K); grind); grind
      simp only [Leg.at]; rw [one]
      simp only [pose, Quat.size, i1, mixV, P.add, P.times, P.v, V.plus, cast_add, cast_mul]
      generalize ((r : K) - s)⁻¹ = j at *
      apply vext <;> simp only <;> grind
    · cases l with
      | nil => simp only [lastI] at e; subst e; exact absurd hi up
      | cons r' l =>
        obtain ⟨y, hy, t⟩ := ih r g.2 e (by simp) x (by grind) hi
        exact ⟨y, List.mem_cons_of_mem _ hy, t⟩
def slideAt (A B : Mesh) (d : Int) (w : P) (last : Int) (stops : List Int) (planes : List Pairs) (over under : List Walk) : Bool :=
  rising 0 stops && lastI 0 stops == last && decide (stops.length ≤ planes.length)
  && wayAt A B d ⟨0, 0, 0⟩ ((slides w ⟨0, 0, 0⟩ 0 stops).zip planes) over under
/-- **A slide that passes never collides**, from rest to `last` steps of `w`, nor anywhere between two steps. -/
theorem slide_sound (A B : Mesh) (d : Int) (w : P) (last : Int) (stops : List Int) (planes : List Pairs) (over under : List Walk)
    (h : slideAt A B d w last stops planes over under = true) (x : K) (h0 : 0 ≤ x) (h1 : x ≤ last) :
    ∀ v u : V K, A.solid v → B.solid u → (d : K) * d ≤ dist v (u.plus x w.v) := by
  simp only [slideAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨g1, g2⟩, g3⟩, g4⟩ := h
  have ne : stops ≠ [] := by
    intro e; subst e
    simp only [wayAt, slides, List.zip_nil_left, List.map_nil, Bool.and_false, Bool.false_and] at g4
    exact absurd g4 (by simp)
  obtain ⟨g, hg, t, ht, e⟩ := slide_covers (K := K) w ⟨0, 0, 0⟩ last stops 0 g1 g2 ne x (by rw [cast_zero]; exact h0) h1
  obtain ⟨p, hp⟩ := zipped (slides w ⟨0, 0, 0⟩ 0 stops) planes (by rw [slides_length]; exact g3) g hg
  intro v u sv su
  rw [← e]; exact way_sound A B d _ _ over under g4 _ hp t ht v u sv su

/-! ## Out, and for good -/
/-- Whatever lies beyond all corners along `n` is not material. -/
theorem solid_half (m : Mesh) (h : m.closed = true) (n : V K) (k : K) (hc : ∀ f ∈ m.faces, dotV n (m.corner f.1).v ≤ k ∧ dotV n (m.corner f.2.1).v ≤ k ∧ dotV n (m.corner f.2.2).v ≤ k)
    (p : V K) (hp : m.solid p) : dotV n p ≤ k := by
  refine Classical.byContradiction fun c => ?_
  let l := m.faces.flatMap fun f => [m.corner f.1, m.corner f.2.1, m.corner f.2.2]
  have used : ∀ f ∈ m.faces, m.corner f.1 ∈ l ∧ m.corner f.2.1 ∈ l ∧ m.corner f.2.2 ∈ l := fun f hf =>
    ⟨List.mem_flatMap.2 ⟨f, hf, by simp⟩, List.mem_flatMap.2 ⟨f, hf, by simp⟩, List.mem_flatMap.2 ⟨f, hf, by simp⟩⟩
  obtain ⟨q, hq, s⟩ := hp _ (open_before n l) fun a ha => by
    obtain ⟨f, hf, e⟩ := List.mem_flatMap.1 ha
    have := hc f hf
    simp only [List.mem_cons, List.not_mem_nil, or_false] at e
    rcases e with rfl | rfl | rfl <;> grind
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
    have w' := w; rw [winds_any m h d _ q fd fe] at w'
    obtain ⟨f, hf, k⟩ := some_crosses m _ q w; obtain ⟨g, hg, l⟩ := some_crosses m _ q w'
    obtain ⟨h1, h2, h3⟩ := used f hf; obtain ⟨g1, g2, g3⟩ := used g hg
    have k1 := ahead n _ _ _ _ k (rel _ h1) (rel _ h2) (rel _ h3)
    have k2 := ahead n _ _ _ _ l (rel _ g1) (rel _ g2) (rel _ g3)
    rw [show dotV n ((⟨0, 0, 0⟩ : V K).plus (-1) d) = - dotV n d by simp only [dotV, V.plus]; grind] at k2
    grind
/-- One plane, with all of `A` before it and all of `B`, moved by `at'`, at least `d` behind it, and `on` does not lead back. -/
def goneAt (A B : Mesh) (d : Int) (at' on n : P) (k m : Int) : Bool :=
  A.closed && B.closed && decide (0 < m) && decide (d*d * n.dot n ≤ m*m) && decide (0 ≤ n.dot on)
  && A.faces.all (A.upTo n k) && B.faces.all (B.from n (k + m - n.dot at'))
/-- **Once out, always out**: however far it goes on, nothing comes nearer. -/
theorem gone_sound (A B : Mesh) (d : Int) (at' on n : P) (k m : Int) (h : goneAt A B d at' on n k m = true) (x : K) (hx : 0 ≤ x) :
    ∀ v u : V K, A.solid v → B.solid u → (d : K) * d ≤ dist v ((u.plus 1 at'.v).plus x on.v) := by
  simp only [goneAt, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨hA, hB⟩, h1⟩, h2⟩, h3⟩, h4⟩, h5⟩ := h
  intro v u sv su
  have a := solid_half A hA (n.v : V K) k (fun f hf => by
    have := List.all_eq_true.1 h4 f hf
    simp only [Mesh.upTo, Bool.and_eq_true, decide_eq_true_eq] at this
    rw [dot_v, dot_v, dot_v]; exact ⟨cast_le this.1.1, cast_le this.1.2, cast_le this.2⟩) v sv
  have neg : ∀ q : V K, dotV ((⟨0, 0, 0⟩ : V K).plus (-1) n.v) q = - dotV n.v q := by intro q; simp only [dotV, V.plus]; grind
  have b := solid_half B hB ((⟨0, 0, 0⟩ : V K).plus (-1) n.v) (-((k + m - n.dot at' : Int) : K)) (fun f hf => by
    have := List.all_eq_true.1 h5 f hf
    simp only [Mesh.from, Bool.and_eq_true, decide_eq_true_eq] at this
    have k1 := cast_le (K := K) this.1.1; have k2 := cast_le (K := K) this.1.2; have k3 := cast_le (K := K) this.2
    rw [neg, neg, neg, dot_v, dot_v, dot_v]; exact ⟨by grind, by grind, by grind⟩) u su
  rw [neg, cast_sub, ← dot_v] at b
  have o := cast_le (K := K) h3; rw [cast_zero, ← dot_v] at o
  have := OrderedRing.mul_nonneg hx o
  refine slab_gap n k m d h1 h2 v _ a ?_
  have e : dotV (n.v : V K) ((u.plus 1 at'.v).plus x on.v) = dotV n.v u + dotV n.v at'.v + x * dotV n.v on.v := by simp only [dotV, V.plus]; grind
  rw [e]; grind

/-! ## A way that is not free -/
/-- A quotient, rounded away from zero, without its sign. -/
def roundUp (x n : Int) : Int := (x.natAbs + n - 1) / n
theorem roundUp_far (x n : Int) (h : 0 < n) : x.natAbs ≤ roundUp x n * n := by
  unfold roundUp
  have h1 := Int.emod_add_mul_ediv (x.natAbs + n - 1) n
  have h2 := Int.emod_lt_of_pos (x.natAbs + n - 1) h
  rw [Int.mul_comm n] at h1; omega
/-- In this pose the two places, one of each part, are nearer than `d`. -/
def bumpAt (A B : Mesh) (d : Int) (q : Quat Int) (c e : P) (p r : Spot) : Bool :=
  let n := q.size q
  let v := (r.times B).sub (c.times r.all)
  let w := (p.times A).sub (e.times p.all)
  let t := (⟨q.a, -q.b, -q.c, -q.d⟩ : Quat Int).seen ⟨q.a, -q.b, -q.c, -q.d⟩ v.x v.y v.z
  let x := roundUp (n * w.x - t.1) n; let y := roundUp (n * w.y - t.2.1) n; let z := roundUp (n * w.z - t.2.2) n
  decide (0 < n) && p.sane A && r.sane B && p.all == r.all && decide (x*x + y*y + z*z < d*d * (p.all*p.all))
theorem natAbs_sq (x y : Int) (h : x.natAbs ≤ y) : (x : K) * x ≤ (y : K) * y := by
  have a := cast_le (K := K) (show x ≤ y by omega); have b := cast_le (K := K) (show -y ≤ x by omega); rw [cast_neg] at b
  exact (mul_between b a b a).2
/-- **What is refused collides in that pose**: here is a point of each, too near to one another. -/
theorem bump_refused (A B : Mesh) (d : Int) (q : Quat Int) (c e : P) (p r : Spot) (h : bumpAt A B d q c e p r = true) :
    ∃ v w : V K, A.solid v ∧ B.solid w ∧ dist v (pose q.k c.v e.v w) < (d : K) * d := by
  simp only [bumpAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨hn, hp⟩, hr⟩, ha⟩, h⟩ := h
  refine ⟨p.at A, r.at B, spot_solid p A hp, spot_solid r B hr, ?_⟩
  have a0 : 0 < (p.all : K) := by simp only [Spot.sane, Bool.and_eq_true, decide_eq_true_eq] at hp; have := cast_lt (K := K) hp.2; rwa [cast_zero] at this
  have n0 := cast_lt (K := K) hn; rw [cast_zero] at n0
  have s : (q.k : Quat K).size q.k = (q.size q : K) := size_cast q q
  have i : (q.size q : K) * (q.size q : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have j : (p.all : K) * (p.all : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  generalize hx : (_ - Prod.fst _ : Int) = x at h
  generalize hy : (_ - Prod.fst (Prod.snd _) : Int) = y at h
  generalize hz : (_ - Prod.snd (Prod.snd _) : Int) = z at h
  -- What was reckoned is the way between the two, times both sizes.
  have big : ((q.size q : K) * p.all) * ((q.size q : K) * p.all) * dist (p.at A) (pose q.k c.v e.v (r.at B)) = (x : K)*x + (y : K)*y + (z : K)*z := by
    subst hx; subst hy; subst hz
    simp only [dist, pose]; rw [s]
    simp only [Spot.at, P.v, ← ha, cast_sub, cast_mul, Quat.seen, P.sub, P.times, cast_add, cast_neg, Quat.k]
    have e' : (q.size q : K) = (q.a : K)*q.a + (q.b : K)*q.b + (q.c : K)*q.c + (q.d : K)*q.d := by simp only [Quat.size, cast_add, cast_mul]
    have dv : ∀ u v : K, u / v = u * v⁻¹ := fun u v => Field.div_eq_mul_inv u v
    simp only [dv]
    generalize ((p.times A).x : K) = a1; generalize ((p.times A).y : K) = a2; generalize ((p.times A).z : K) = a3
    generalize ((r.times B).x : K) = b1; generalize ((r.times B).y : K) = b2; generalize ((r.times B).z : K) = b3
    clear e' h hn hp hr ha s a0 n0
    generalize (q.size q : K) = n at *; generalize n⁻¹ = m at *; generalize (p.all : K) = l at *; generalize l⁻¹ = k at *
    have go : ∀ u v w u' v' w' : K, u = u' → v = v' → w = w' → u*u + (v*v + w*w) = u'*u' + v'*v' + w'*w' := by intro u v w u' v' w' a b c; subst a; subst b; subst c; grind
    have pull : ∀ u v w : K, (n*l)*(n*l)*(u*u + (v*v + w*w)) = (n*l*u)*(n*l*u) + ((n*l*v)*(n*l*v) + (n*l*w)*(n*l*w)) := by intro u v w; grind
    rw [pull]
    exact go _ _ _ _ _ _ (by grind) (by grind) (by grind)
  have u1 := natAbs_sq (K := K) _ _ (roundUp_far x _ hn); have u2 := natAbs_sq (K := K) _ _ (roundUp_far y _ hn); have u3 := natAbs_sq (K := K) _ _ (roundUp_far z _ hn)
  have k := cast_lt (K := K) h
  simp only [cast_mul, cast_add] at k u1 u2 u3
  have nn := OrderedRing.mul_pos n0 n0
  have m1 := OrderedRing.mul_pos nn (show 0 < (d : K) * d * (p.all * p.all) - ((roundUp x (q.size q) : K) * roundUp x (q.size q) + (roundUp y (q.size q) : K) * roundUp y (q.size q) + (roundUp z (q.size q) : K) * roundUp z (q.size q)) by grind)
  refine Classical.byContradiction fun no => ?_
  have w0 := OrderedRing.mul_pos (OrderedRing.mul_pos n0 a0) (OrderedRing.mul_pos n0 a0)
  have m2 := OrderedRing.mul_nonneg (show 0 ≤ (q.size q : K) * p.all * ((q.size q : K) * p.all) by grind) (show 0 ≤ dist (p.at A) (pose q.k c.v e.v (r.at B)) - (d : K) * d by grind)
  clear hx hy hz i j s; grind
/-- So the hinge collides on its way, if the stop is one of those it goes through. -/
theorem hinge_refused (A B : Mesh) (d : Int) (u c : P) (last s : Int × Int) (p r : Spot) (g : (0 : Int) ≤ s.2 ∧ 0 ≤ s.1 * last.2 - s.2 * last.1)
    (h : bumpAt A B d (turnByI u s) c c p r = true) : ¬ ∀ a b : K, UpTo last a b → ∀ v w : V K, A.solid v → B.solid w → (d : K) * d ≤ dist v (pose (turnBy u a b) c.v c.v w) := by
  intro all
  obtain ⟨v, w, sv, sw, k⟩ := bump_refused (K := K) A B d _ c c p r h
  rw [turnBy_cast] at k
  have g1 := cast_le (K := K) g.1; have g2 := cast_le (K := K) g.2
  rw [cast_zero] at g1 g2; rw [cast_sub, cast_mul, cast_mul] at g2
  have := all s.1 s.2 ⟨?_, g1, g2⟩ v w sv sw
  · grind
  · refine Classical.byContradiction fun no => ?_
    have a : (s.1 : K) = 0 := Classical.byContradiction fun k => no (.inl k)
    have b : (s.2 : K) = 0 := Classical.byContradiction fun k => no (.inr k)
    have a := (cast_sign (K := K) s.1).2.2.1 a; have b := (cast_sign (K := K) s.2).2.2.1 b
    simp only [bumpAt, Bool.and_eq_true, decide_eq_true_eq] at h
    have := h.1.1.1.1; simp only [turnByI, Quat.size, a, b] at this; simp at this
theorem slide_refused (A B : Mesh) (d : Int) (w : P) (last s : Int) (p r : Spot) (g : 0 ≤ s ∧ s ≤ last)
    (h : bumpAt A B d ⟨1, 0, 0, 0⟩ ⟨0, 0, 0⟩ (w.times s) p r = true) : ¬ ∀ x : K, 0 ≤ x → x ≤ last → ∀ v u : V K, A.solid v → B.solid u → (d : K) * d ≤ dist v (u.plus x w.v) := by
  intro all
  obtain ⟨v, u, sv, su, k⟩ := bump_refused (K := K) A B d _ _ _ p r h
  have := all s (by have := cast_le (K := K) g.1; rwa [cast_zero] at this) (cast_le g.2) v u sv su
  have e : pose (⟨1, 0, 0, 0⟩ : Quat Int).k (⟨0, 0, 0⟩ : P).v (w.times s).v u = u.plus (s : K) w.v := by
    have i1 : ((1 : K) * 1 + 0 * 0 + 0 * 0 + 0 * 0)⁻¹ = 1 := by
      have : (1 : K) * 1 + 0 * 0 + 0 * 0 + 0 * 0 = 1 := by grind
      rw [this]; have := Field.mul_inv_cancel (show (1 : K) ≠ 0 by have := OrderedRing.zero_lt_one (R := K); grind); grind
    simp only [pose, Quat.size, Quat.k, cast_one, cast_zero, i1, P.v, P.times, V.plus, cast_mul]
    apply vext <;> simp only <;> grind
  rw [e] at k; grind

/-! ## It fits in 128 bits -/
def Quat.under (q : Quat Int) (m : Int) : Prop := (-m ≤ q.a ∧ q.a ≤ m) ∧ (-m ≤ q.b ∧ q.b ≤ m) ∧ (-m ≤ q.c ∧ q.c ≤ m) ∧ (-m ≤ q.d ∧ q.d ≤ m)
theorem size_fits (q r : Quat Int) (hq : q.under (2^24)) (hr : r.under (2^24)) : -(2^50) ≤ q.size r ∧ q.size r ≤ 2^50 := by
  obtain ⟨⟨a1, a2⟩, ⟨b1, b2⟩, ⟨c1, c2⟩, d1, d2⟩ := hq; obtain ⟨⟨e1, e2⟩, ⟨f1, f2⟩, ⟨g1, g2⟩, h1, h2⟩ := hr
  have p1 := fits_mul a1 a2 e1 e2; have p2 := fits_mul b1 b2 f1 f2; have p3 := fits_mul c1 c2 g1 g2; have p4 := fits_mul d1 d2 h1 h2
  simp only [Quat.size]; omega
/-- A direction up to `m`, turned back, has no number above `2⁵² m`. -/
theorem seen_fits (q r : Quat Int) (x y z m : Int) (hq : q.under (2^24)) (hr : r.under (2^24)) (hx : -m ≤ x ∧ x ≤ m) (hy : -m ≤ y ∧ y ≤ m) (hz : -m ≤ z ∧ z ≤ m) :
    let s := q.seen r x y z
    (-(2^52 * m) ≤ s.1 ∧ s.1 ≤ 2^52 * m) ∧ (-(2^52 * m) ≤ s.2.1 ∧ s.2.1 ≤ 2^52 * m) ∧ (-(2^52 * m) ≤ s.2.2 ∧ s.2.2 ≤ 2^52 * m) := by
  obtain ⟨⟨a1, a2⟩, ⟨b1, b2⟩, ⟨c1, c2⟩, d1, d2⟩ := hq; obtain ⟨⟨e1, e2⟩, ⟨f1, f2⟩, ⟨g1, g2⟩, h1, h2⟩ := hr
  have aa := fits_mul a1 a2 e1 e2; have bb := fits_mul b1 b2 f1 f2; have cc := fits_mul c1 c2 g1 g2; have dd := fits_mul d1 d2 h1 h2
  have ab := fits_mul a1 a2 f1 f2; have ba := fits_mul b1 b2 e1 e2; have ac := fits_mul a1 a2 g1 g2; have ca := fits_mul c1 c2 e1 e2
  have ad := fits_mul a1 a2 h1 h2; have da := fits_mul d1 d2 e1 e2; have bc := fits_mul b1 b2 g1 g2; have cb := fits_mul c1 c2 f1 f2
  have bd := fits_mul b1 b2 h1 h2; have db := fits_mul d1 d2 f1 f2; have cd := fits_mul c1 c2 h1 h2; have dc := fits_mul d1 d2 g1 g2
  simp only [Quat.seen]
  generalize q.a*r.a = AA at *; generalize q.b*r.b = BB at *; generalize q.c*r.c = CC at *; generalize q.d*r.d = DD at *
  generalize q.a*r.b = AB at *; generalize q.b*r.a = BA at *; generalize q.a*r.c = AC at *; generalize q.c*r.a = CA at *
  generalize q.a*r.d = AD at *; generalize q.d*r.a = DA at *; generalize q.b*r.c = BC at *; generalize q.c*r.b = CB at *
  generalize q.b*r.d = BD at *; generalize q.d*r.b = DB at *; generalize q.c*r.d = CD at *; generalize q.d*r.c = DC at *
  have by' : ∀ w v : Int, -(2^50) ≤ w → w ≤ 2^50 → -m ≤ v ∧ v ≤ m → -(2^50 * m) ≤ w * v ∧ w * v ≤ 2^50 * m := fun w v h1 h2 h => fits_mul h1 h2 h.1 h.2
  refine ⟨?_, ?_, ?_⟩
  · have p := by' (AA + BB - CC - DD) x (by omega) (by omega) hx; have q := by' ((BC + CB) + (AD + DA)) y (by omega) (by omega) hy
    have r := by' ((BD + DB) - (AC + CA)) z (by omega) (by omega) hz; omega
  · have p := by' ((BC + CB) - (AD + DA)) x (by omega) (by omega) hx; have q := by' (AA - BB + CC - DD) y (by omega) (by omega) hy
    have r := by' ((CD + DC) + (AB + BA)) z (by omega) (by omega) hz; omega
  · have p := by' ((BD + DB) + (AC + CA)) x (by omega) (by omega) hx; have q := by' ((CD + DC) - (AB + BA)) y (by omega) (by omega) hy
    have r := by' (AA - BB - CC + DD) z (by omega) (by omega) hz; omega
/-- With turns up to 2²⁴ and the rest as for parts at rest, no sum of the check of a leg is longer. -/
theorem swept_fits (q r : Quat Int) (n e v : P) (k : Int) (hq : q.under (2^24)) (hr : r.under (2^24)) (hn : n.under (2^26)) (he : e.under (2^31)) (hv : v.under (2^32))
    (k0 : -(2^61) ≤ k) (k1 : k ≤ 2^61) :
    let s := q.seen r n.x n.y n.z
    (-(2^112) ≤ s.1*v.x + s.2.1*v.y + s.2.2*v.z ∧ s.1*v.x + s.2.1*v.y + s.2.2*v.z ≤ 2^112) ∧ (-(2^112) ≤ (k - n.dot e) * q.size r ∧ (k - n.dot e) * q.size r ≤ 2^112) := by
  obtain ⟨n1, n2, n3, n4, n5, n6⟩ := hn; obtain ⟨e1, e2, e3, e4, e5, e6⟩ := he; obtain ⟨v1, v2, v3, v4, v5, v6⟩ := hv
  have s := seen_fits q r n.x n.y n.z (2^26) hq hr ⟨n1, n2⟩ ⟨n3, n4⟩ ⟨n5, n6⟩
  have z := size_fits q r hq hr
  have p1 := fits_mul n1 n2 e1 e2; have p2 := fits_mul n3 n4 e3 e4; have p3 := fits_mul n5 n6 e5 e6
  simp only at s ⊢
  have x1 := fits_mul s.1.1 s.1.2 v1 v2; have x2 := fits_mul s.2.1.1 s.2.1.2 v3 v4; have x3 := fits_mul s.2.2.1 s.2.2.2 v5 v6
  have y := fits_mul (a := k - n.dot e) (b := q.size r) (m := 2^62) (n := 2^50) (by simp only [P.dot]; omega) (by simp only [P.dot]; omega) z.1 z.2
  omega
/-- Nor is one of the check of two places in a pose, before they are divided. -/
theorem bump_fits (q : Quat Int) (v : P) (w : Int) (hq : q.under (2^24)) (hv : v.under (2^53)) (w0 : -(2^53) ≤ w) (w1 : w ≤ 2^53) :
    let t := q.seen q v.x v.y v.z
    ∀ x, x = t.1 ∨ x = t.2.1 ∨ x = t.2.2 → -(2^106) ≤ q.size q * w - x ∧ q.size q * w - x ≤ 2^106 := by
  obtain ⟨v1, v2, v3, v4, v5, v6⟩ := hv
  have s := seen_fits q q v.x v.y v.z (2^53) hq hq ⟨v1, v2⟩ ⟨v3, v4⟩ ⟨v5, v6⟩
  have z := size_fits q q hq hq
  have y := fits_mul z.1 z.2 w0 w1
  intro t x hx; simp only at s
  rcases hx with hx | hx | hx <;> simp only [t] at hx <;> omega
end Geo
#print axioms Geo.at_rest
#print axioms Geo.at_joint
#print axioms Geo.way_sound
#print axioms Geo.turnBy_cast
#print axioms Geo.pose_scale
#print axioms Geo.hinge_covers
#print axioms Geo.legs_length
#print axioms Geo.hinge_sound
#print axioms Geo.hinge_other
#print axioms Geo.slides_length
#print axioms Geo.slide_covers
#print axioms Geo.slide_sound
#print axioms Geo.solid_half
#print axioms Geo.gone_sound
#print axioms Geo.roundUp_far
#print axioms Geo.natAbs_sq
#print axioms Geo.bump_refused
#print axioms Geo.hinge_refused
#print axioms Geo.slide_refused
#print axioms Geo.size_fits
#print axioms Geo.seen_fits
#print axioms Geo.swept_fits
#print axioms Geo.bump_fits
