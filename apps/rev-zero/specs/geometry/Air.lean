import Mesh
/-! Air. On a closed mesh every fair ray from a point counts the same, and so do two points with no triangle
between them. So one ray shows that a whole region is free of material, or full of it. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## Signs -/
inductive Sg | n | z | p
deriving DecidableEq, Repr
def Sg.neg : Sg → Sg | n => p | z => z | p => n
def Sg.mul : Sg → Sg → Sg | z, _ => z | _, z => z | p, s => s | n, s => s.neg
/-- Can numbers with these signs add up to one with that sign? -/
def Sg.sum (t : Sg) (l : List Sg) : Bool :=
  if l.contains p then l.contains n || t == p else if l.contains n then t == n else t == z
open Classical in
noncomputable def sg (x : K) : Sg := if 0 < x then .p else if x < 0 then .n else .z
theorem sg_cases (x : K) : (0 < x ∧ sg x = .p) ∨ (x < 0 ∧ sg x = .n) ∨ (x = 0 ∧ sg x = .z) := by
  unfold sg
  by_cases a : 0 < x
  · exact .inl ⟨a, ite_eq_left a⟩
  · by_cases b : x < 0
    · exact .inr (.inl ⟨b, by rw [ite_eq_right a, ite_eq_left b]⟩)
    · exact .inr (.inr ⟨by grind, by rw [ite_eq_right a, ite_eq_right b]⟩)
theorem sg_neg (x : K) : sg (-x) = (sg x).neg := by
  rcases sg_cases x with ⟨a, h⟩ | ⟨a, h⟩ | ⟨a, h⟩ <;> rcases sg_cases (-x) with ⟨b, k⟩ | ⟨b, k⟩ | ⟨b, k⟩ <;>
    rw [h, k] <;> first | rfl | (exfalso; grind)
theorem mul_neg_pos {a b : K} (ha : a < 0) (hb : 0 < b) : a * b < 0 := by
  have := OrderedRing.mul_pos (show 0 < -a by grind) hb; grind
theorem sg_mul (x y : K) : sg (x * y) = (sg x).mul (sg y) := by
  have key : ∀ x y : K, 0 < x → sg (x * y) = sg y := by
    intro x y hx
    rcases sg_cases y with ⟨a, h⟩ | ⟨a, h⟩ | ⟨a, h⟩ <;> rcases sg_cases (x * y) with ⟨b, k⟩ | ⟨b, k⟩ | ⟨b, k⟩ <;> rw [h, k] <;> exfalso
    · have := OrderedRing.mul_pos hx a; grind
    · have := OrderedRing.mul_pos hx a; grind
    · have := mul_neg_pos a hx; grind
    · have := mul_neg_pos a hx; grind
    · subst a; grind
    · subst a; grind
  rcases sg_cases x with ⟨a, h⟩ | ⟨a, h⟩ | ⟨a, h⟩
  · rw [key x y a, h]; cases sg y <;> rfl
  · have := key (-x) y (by grind)
    rw [show -x * y = -(x * y) by grind, sg_neg] at this
    rw [h, show sg (x * y) = (sg y).neg by rw [← this]; cases sg (x * y) <;> rfl]; cases sg y <;> rfl
  · subst a; rw [h, show (0 : K) * y = 0 by grind, h]; rfl
theorem sg_sum2 {t x y : K} (e : t = x + y) : (sg t).sum [sg x, sg y] = true := by
  subst e
  rcases sg_cases x with ⟨a, h⟩ | ⟨a, h⟩ | ⟨a, h⟩ <;> rcases sg_cases y with ⟨b, k⟩ | ⟨b, k⟩ | ⟨b, k⟩ <;>
    rcases sg_cases (x + y) with ⟨c, l⟩ | ⟨c, l⟩ | ⟨c, l⟩ <;> rw [h, k, l] <;> first | rfl | (exfalso; grind)
theorem sg_sum3 {t x y w : K} (e : t = x + y + w) : (sg t).sum [sg x, sg y, sg w] = true := by
  subst e
  rcases sg_cases x with ⟨a, h⟩ | ⟨a, h⟩ | ⟨a, h⟩ <;> rcases sg_cases y with ⟨b, k⟩ | ⟨b, k⟩ | ⟨b, k⟩ <;>
    rcases sg_cases w with ⟨d, m⟩ | ⟨d, m⟩ | ⟨d, m⟩ <;>
    rcases sg_cases (x + y + w) with ⟨c, l⟩ | ⟨c, l⟩ | ⟨c, l⟩ <;> rw [h, k, m, l] <;> first | rfl | (exfalso; grind)

/-! ## A table of signs -/
/-- A corner on the plane counts as above it. -/
def Sg.up : Sg → Bool | n => false | _ => true
/-- Does the turn from one ray to another sweep over the side from `a` to `b`, and which way? `a` and `b` say on which hand of
the plane of the two rays its ends are, `s` and `t` on which hand of the side the rays are. -/
def sweepSg (a b s t : Sg) : Int :=
  if a.up && !b.up && s == .n && t == .p then 1 else if !a.up && b.up && s == .p && t == .n then -1 else 0
def crossSg (q r s t : Sg) : Int :=
  if q == .p && r == .p && s == .p && t == .p then 1 else if q == .n && r == .n && s == .n && t == .n then -1 else 0
def bothSg : List Sg := [.n, .p]
def allSg : List Sg := [.n, .z, .p]
theorem mem_both {s : Sg} (h : s ≠ .z) : s ∈ bothSg := by cases s <;> simp_all [bothSg]
theorem mem_all (s : Sg) : s ∈ allSg := by cases s <;> simp [allSg]
def rowSg (p1 p2 p3 q1 q2 q3 d a b c : Sg) : Bool :=
  !((a.mul d).sum [p3.mul q1, (p1.mul q3).neg] && (b.mul d).sum [p1.mul q2, (p2.mul q1).neg] && (c.mul d).sum [p2.mul q3, (p3.mul q2).neg]
    && Sg.sum .z [p2.mul a, p3.mul b, p1.mul c] && Sg.sum .z [q2.mul a, q3.mul b, q1.mul c] && !(a == .z && b == .z && c == .z))
  || crossSg p1 p2 p3 d - crossSg q1 q2 q3 d == -(sweepSg a b p1 q1 + sweepSg b c p2 q2 + sweepSg c a p3 q3)
/-- What changes when a ray turns is what it sweeps over, for every sign that the numbers can have. -/
theorem table : (bothSg.all fun p1 => bothSg.all fun p2 => bothSg.all fun p3 => bothSg.all fun q1 => bothSg.all fun q2 => bothSg.all fun q3 =>
    bothSg.all fun d => allSg.all fun a => allSg.all fun b => allSg.all fun c => rowSg p1 p2 p3 q1 q2 q3 d a b c) = true := by decide +kernel
/-- The same for a triangle seen edge on. The ray does not start on it, so its sides are not all on one hand. -/
def flatSg (p1 p2 p3 q1 q2 q3 a b c : Sg) : Bool :=
  !(p3.mul q1 == p1.mul q3 && p1.mul q2 == p2.mul q1 && p2.mul q3 == p3.mul q2 && Sg.sum .z [p2.mul a, p3.mul b, p1.mul c]
    && !(p1 == p2 && p2 == p3))
  || sweepSg a b p1 q1 + sweepSg b c p2 q2 + sweepSg c a p3 q3 == 0
theorem flat_table : (bothSg.all fun p1 => bothSg.all fun p2 => bothSg.all fun p3 => bothSg.all fun q1 => bothSg.all fun q2 => bothSg.all fun q3 =>
    allSg.all fun a => allSg.all fun b => allSg.all fun c => flatSg p1 p2 p3 q1 q2 q3 a b c) = true := by decide +kernel
theorem sweepSg_flip (a b s t : Sg) : sweepSg b a s.neg t.neg = - sweepSg a b s t := by
  cases a <;> cases b <;> cases s <;> cases t <;> rfl

/-! ## One triangle -/
theorem crosses_sg (d a b c : V K) : crosses d a b c = crossSg (sg (detV d a b)) (sg (detV d b c)) (sg (detV d c a)) (sg (detV a b c)) := by
  unfold crosses
  generalize detV d a b = x; generalize detV d b c = y; generalize detV d c a = z; generalize detV a b c = w
  rcases sg_cases x with ⟨h1, e1⟩ | ⟨h1, e1⟩ | ⟨h1, e1⟩ <;> rcases sg_cases y with ⟨h2, e2⟩ | ⟨h2, e2⟩ | ⟨h2, e2⟩ <;>
    rcases sg_cases z with ⟨h3, e3⟩ | ⟨h3, e3⟩ | ⟨h3, e3⟩ <;> rcases sg_cases w with ⟨h4, e4⟩ | ⟨h4, e4⟩ | ⟨h4, e4⟩ <;>
    rw [e1, e2, e3, e4] <;> split <;> first | rfl | (exfalso; grind) | (split <;> first | rfl | (exfalso; grind))
noncomputable def sweep (d e a b : V K) : Int := sweepSg (sg (detV a d e)) (sg (detV b d e)) (sg (detV d a b)) (sg (detV e a b))
theorem sweep_flip (d e a b : V K) : sweep d e b a = - sweep d e a b := by
  unfold sweep
  rw [show detV d b a = - detV d a b by simp only [detV]; grind, show detV e b a = - detV e a b by simp only [detV]; grind, sg_neg, sg_neg]
  exact sweepSg_flip ..
theorem sg_ne {x : K} (h : x ≠ 0) : sg x ≠ .z := by
  rcases sg_cases x with ⟨_, e⟩ | ⟨_, e⟩ | ⟨a, _⟩
  · rw [e]; decide
  · rw [e]; decide
  · exact absurd a h
theorem sg_zero : sg (0 : K) = .z := by
  rcases sg_cases (0 : K) with ⟨h, _⟩ | ⟨h, _⟩ | ⟨_, e⟩
  · grind
  · grind
  · exact e
theorem crosses_turn_open (d e a b c r : V K) (h : detV r d e ≠ 0) (n : detV a b c ≠ 0)
    (p1 : detV d a b ≠ 0) (p2 : detV d b c ≠ 0) (p3 : detV d c a ≠ 0) (q1 : detV e a b ≠ 0) (q2 : detV e b c ≠ 0) (q3 : detV e c a ≠ 0) :
    crosses d a b c - crosses e a b c = -(sweep d e a b + sweep d e b c + sweep d e c a) := by
  have k1 : detV a d e * detV a b c = detV d c a * detV e a b + -(detV d a b * detV e c a) := by simp only [detV]; grind
  have k2 : detV b d e * detV a b c = detV d a b * detV e b c + -(detV d b c * detV e a b) := by simp only [detV]; grind
  have k3 : detV c d e * detV a b c = detV d b c * detV e c a + -(detV d c a * detV e b c) := by simp only [detV]; grind
  have k4 : 0 = detV d b c * detV a d e + detV d c a * detV b d e + detV d a b * detV c d e := by simp only [detV]; grind
  have k5 : 0 = detV e b c * detV a d e + detV e c a * detV b d e + detV e a b * detV c d e := by simp only [detV]; grind
  have k6 : detV r d e * detV a b c = detV r b c * detV a d e + detV r c a * detV b d e + detV r a b * detV c d e := by simp only [detV]; grind
  have nz : ¬ (detV a d e = 0 ∧ detV b d e = 0 ∧ detV c d e = 0) := by
    intro ⟨x, y, z⟩; rw [x, y, z] at k6
    have : detV r d e * detV a b c = 0 := by grind
    grind
  rw [crosses_sg, crosses_sg]; unfold sweep
  have s1 := sg_sum2 k1; have s2 := sg_sum2 k2; have s3 := sg_sum2 k3; have s4 := sg_sum3 k4; have s5 := sg_sum3 k5
  simp only [sg_mul, sg_neg, sg_zero] at s1 s2 s3 s4 s5
  have nz' : ¬ (sg (detV a d e) = .z ∧ sg (detV b d e) = .z ∧ sg (detV c d e) = .z) := by
    have z : ∀ x : K, sg x = .z → x = 0 := fun x h => Classical.byContradiction fun c => sg_ne c h
    exact fun ⟨x, y, w⟩ => nz ⟨z _ x, z _ y, z _ w⟩
  have t := table
  simp only [List.all_eq_true] at t
  have t := t _ (mem_both (sg_ne p1)) _ (mem_both (sg_ne p2)) _ (mem_both (sg_ne p3)) _ (mem_both (sg_ne q1)) _ (mem_both (sg_ne q2))
    _ (mem_both (sg_ne q3)) _ (mem_both (sg_ne n)) _ (mem_all (sg (detV a d e))) _ (mem_all (sg (detV b d e))) _ (mem_all (sg (detV c d e)))
  unfold rowSg at t
  rw [s1, s2, s3, s4, s5] at t
  simp only [Bool.true_and, Bool.not_not, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at t
  rcases t with t | t
  · exact absurd ⟨t.1.1, t.1.2, t.2⟩ nz'
  · exact t

theorem crosses_flat (d a b c : V K) (n : detV a b c = 0) : crosses d a b c = 0 := by
  unfold crosses; rw [n, ite_eq_right (by grind), ite_eq_right (by grind)]
theorem sweep_flat (d e a b c : V K) (n : detV a b c = 0) (fd : fairFace d a b c) (fe : fairFace e a b c) :
    sweep d e a b + sweep d e b c + sweep d e c a = 0 := by
  obtain ⟨p1, p2, p3, np⟩ := fd; obtain ⟨q1, q2, q3, _⟩ := fe
  have np := np n
  have k1 : detV d c a * detV e a b = detV d a b * detV e c a + detV a d e * detV a b c := by simp only [detV]; grind
  have k2 : detV d a b * detV e b c = detV d b c * detV e a b + detV b d e * detV a b c := by simp only [detV]; grind
  have k3 : detV d b c * detV e c a = detV d c a * detV e b c + detV c d e * detV a b c := by simp only [detV]; grind
  have k4 : 0 = detV d b c * detV a d e + detV d c a * detV b d e + detV d a b * detV c d e := by simp only [detV]; grind
  rw [n] at k1 k2 k3
  have s1 := congrArg sg (show detV d c a * detV e a b = detV d a b * detV e c a by grind)
  have s2 := congrArg sg (show detV d a b * detV e b c = detV d b c * detV e a b by grind)
  have s3 := congrArg sg (show detV d b c * detV e c a = detV d c a * detV e b c by grind)
  have s4 := sg_sum3 k4
  simp only [sg_mul, sg_zero] at s1 s2 s3 s4
  have nz : ¬ (sg (detV d a b) = sg (detV d b c) ∧ sg (detV d b c) = sg (detV d c a)) := by
    intro ⟨x, y⟩
    rcases sg_cases (detV d a b) with ⟨a1, b1⟩ | ⟨a1, b1⟩ | ⟨a1, _⟩ <;> rcases sg_cases (detV d b c) with ⟨a2, b2⟩ | ⟨a2, b2⟩ | ⟨a2, _⟩ <;>
      rcases sg_cases (detV d c a) with ⟨a3, b3⟩ | ⟨a3, b3⟩ | ⟨a3, _⟩ <;>
      first
      | exact np.1 ⟨a1, a2, a3⟩
      | exact np.2 ⟨a1, a2, a3⟩
      | exact p1 a1
      | exact p2 a2
      | exact p3 a3
      | (rw [b1, b2] at x; exact absurd x (by decide))
      | (rw [b2, b3] at y; exact absurd y (by decide))
  have t := flat_table
  simp only [List.all_eq_true] at t
  have t := t _ (mem_both (sg_ne p1)) _ (mem_both (sg_ne p2)) _ (mem_both (sg_ne p3)) _ (mem_both (sg_ne q1)) _ (mem_both (sg_ne q2))
    _ (mem_both (sg_ne q3)) _ (mem_all (sg (detV a d e))) _ (mem_all (sg (detV b d e))) _ (mem_all (sg (detV c d e)))
  unfold flatSg at t; unfold sweep
  rw [s1, s2, s3, s4] at t
  simp only [beq_self_eq_true, Bool.true_and, Bool.not_not, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at t
  exact t.resolve_left nz
/-- **When a ray turns, a triangle is entered or left only over its sides.** -/
theorem crosses_turn (d e a b c r : V K) (h : detV r d e ≠ 0) (fd : fairFace d a b c) (fe : fairFace e a b c) :
    crosses d a b c - crosses e a b c = -(sweep d e a b + sweep d e b c + sweep d e c a) := by
  by_cases n : detV a b c = 0
  · rw [crosses_flat d a b c n, crosses_flat e a b c n, sweep_flat d e a b c n fd fe]; rfl
  · exact crosses_turn_open d e a b c r h n fd.1 fd.2.1 fd.2.2.1 fe.1 fe.2.1 fe.2.2.1

/-! ## The whole mesh -/
theorem sumOf_faces (g : Edge → Int) (l : List (Nat × Nat × Nat)) :
    sumOf (fun f => g (f.1, f.2.1) + g (f.2.1, f.2.2) + g (f.2.2, f.1)) l = sumOf g (l.flatMap sidesOf) := by
  induction l with
  | nil => rfl
  | cons f l ih => simp only [List.flatMap_cons, sumOf_append, sumOf, ih, sidesOf]; omega
/-- **On a closed mesh two fair rays from one point count the same**, unless they lie in one line. -/
theorem winds_turn (m : Mesh) (h : m.closed = true) (d e p r : V K) (n : detV r d e ≠ 0) (fd : m.fair d p) (fe : m.fair e p) :
    m.winds d p = m.winds e p := by
  let g : Edge → Int := fun s => sweep d e ((m.corner s.1).from p) ((m.corner s.2).from p)
  have z := closed_cancels m h g fun s => sweep_flip ..
  unfold Mesh.sides at z; rw [← sumOf_faces] at z
  have : ∀ l : List (Nat × Nat × Nat), (∀ f ∈ l, f ∈ m.faces) →
      sumOf (fun f => crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) l
      - sumOf (fun f => crosses e ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) l
      = - sumOf (fun f => g (f.1, f.2.1) + g (f.2.1, f.2.2) + g (f.2.2, f.1)) l := by
    intro l; induction l with
    | nil => intro _; rfl
    | cons f l ih =>
      intro s
      have i := ih fun x k => s x (List.mem_cons_of_mem _ k)
      have t := crosses_turn d e _ _ _ r n (fd f (s f List.mem_cons_self)) (fe f (s f List.mem_cons_self))
      simp only [sumOf, g] at i ⊢; omega
  have := this m.faces fun _ k => k
  unfold Mesh.winds; omega

/-! ## A little to one side -/
/-- What is not zero stays what it is for a while. -/
theorem stays (c k : K) (h : c ≠ 0) : ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → sg (c + e * k) = sg c := by
  have pos : ∀ c k : K, 0 < c → ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → 0 < c + e * k := by
    intro c k hc
    by_cases hk : 0 ≤ k
    · refine ⟨1, OrderedRing.zero_lt_one, fun e he _ => ?_⟩
      have := OrderedRing.mul_nonneg (show 0 ≤ e by grind) hk; grind
    · have hk' : 0 < -k := by grind
      have ik : 0 < (-k)⁻¹ := Field.IsOrdered.inv_pos_iff.2 hk'
      refine ⟨c * (-k)⁻¹, OrderedRing.mul_pos hc ik, fun e _ hm => ?_⟩
      have := OrderedRing.mul_lt_mul_of_pos_right hm hk'
      have : c * (-k)⁻¹ * -k = c := by
        have : (-k)⁻¹ * -k = 1 := Field.inv_mul_cancel (by grind)
        rw [Semiring.mul_assoc, this]; grind
      grind
  rcases sg_cases c with ⟨a, s⟩ | ⟨a, s⟩ | ⟨a, _⟩
  · obtain ⟨m, hm, f⟩ := pos c k a
    refine ⟨m, hm, fun e h1 h2 => ?_⟩
    have := f e h1 h2
    rcases sg_cases (c + e * k) with ⟨b, t⟩ | ⟨b, t⟩ | ⟨b, t⟩ <;> rw [s, t] <;> exfalso <;> grind
  · obtain ⟨m, hm, f⟩ := pos (-c) (-k) (by grind)
    refine ⟨m, hm, fun e h1 h2 => ?_⟩
    have := f e h1 h2
    rcases sg_cases (c + e * k) with ⟨b, t⟩ | ⟨b, t⟩ | ⟨b, t⟩ <;> rw [s, t] <;> exfalso <;> grind
  · exact absurd a h
/-- What moves at all is not zero for a while. -/
theorem leaves (c k : K) (h : c ≠ 0 ∨ k ≠ 0) : ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → c + e * k ≠ 0 := by
  by_cases hc : c = 0
  · refine ⟨1, OrderedRing.zero_lt_one, fun e he _ z => ?_⟩
    have hk : k ≠ 0 := by rcases h with h | h; exact absurd hc h; exact h
    have : e * k = 0 := by grind
    grind
  · obtain ⟨m, hm, f⟩ := stays c k hc
    refine ⟨m, hm, fun e h1 h2 z => ?_⟩
    have := f e h1 h2; rw [z, sg_zero] at this; exact sg_ne hc this.symm
/-- What holds for a while of each of finitely many things, holds for a while of all. -/
theorem a_while {A : Type} (l : List A) (P : A → K → Prop) (h : ∀ a ∈ l, ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → P a e) :
    ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → ∀ a ∈ l, P a e := by
  induction l with
  | nil => exact ⟨1, OrderedRing.zero_lt_one, fun _ _ _ a ha => absurd ha List.not_mem_nil⟩
  | cons a l ih =>
    obtain ⟨m, hm, f⟩ := h a List.mem_cons_self
    obtain ⟨n, hn, g⟩ := ih fun b hb => h b (List.mem_cons_of_mem _ hb)
    by_cases c : m ≤ n
    · refine ⟨m, hm, fun e h1 h2 b hb => ?_⟩
      rcases List.mem_cons.1 hb with rfl | hb
      · exact f e h1 h2
      · exact g e h1 (by grind) b hb
    · refine ⟨n, hn, fun e h1 h2 b hb => ?_⟩
      rcases List.mem_cons.1 hb with rfl | hb
      · exact f e h1 (by grind)
      · exact g e h1 h2 b hb
theorem two_whiles {P Q : K → Prop} (h : ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → P e) (k : ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → Q e) :
    ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → P e ∧ Q e := by
  obtain ⟨m, hm, f⟩ := h; obtain ⟨n, hn, g⟩ := k
  by_cases c : m ≤ n
  · exact ⟨m, hm, fun e a b => ⟨f e a b, g e a (by grind)⟩⟩
  · exact ⟨n, hn, fun e a b => ⟨f e a (by grind), g e a b⟩⟩

/-- What a triangle counts goes by signs alone. -/
theorem same_signs {d e a b c a' b' c' : V K} (h1 : sg (detV e a' b') = sg (detV d a b)) (h2 : sg (detV e b' c') = sg (detV d b c))
    (h3 : sg (detV e c' a') = sg (detV d c a)) (h4 : detV a b c ≠ 0 → sg (detV a' b' c') = sg (detV a b c)) (f : fairFace d a b c) :
    fairFace e a' b' c' ∧ crosses e a' b' c' = crosses d a b c := by
  obtain ⟨f1, f2, f3, f4⟩ := f
  have z : ∀ x y : K, sg x = sg y → y ≠ 0 → x ≠ 0 := fun x y h n c => by rw [c, sg_zero] at h; exact sg_ne n h.symm
  have up : ∀ x y : K, sg x = sg y → (0 < x ↔ 0 < y) ∧ (x < 0 ↔ y < 0) := by
    intro x y h
    rcases sg_cases x with ⟨p, k⟩ | ⟨p, k⟩ | ⟨p, k⟩ <;> rcases sg_cases y with ⟨q, l⟩ | ⟨q, l⟩ | ⟨q, l⟩ <;> rw [k, l] at h <;>
      first | exact absurd h (by decide) | (constructor <;> constructor <;> intro _ <;> grind)
  by_cases n : detV a b c = 0
  · have g := f4 n
    have g' : ¬ (0 < detV e a' b' ∧ 0 < detV e b' c' ∧ 0 < detV e c' a') ∧ ¬ (detV e a' b' < 0 ∧ detV e b' c' < 0 ∧ detV e c' a' < 0) := by
      rw [(up _ _ h1).1, (up _ _ h2).1, (up _ _ h3).1, (up _ _ h1).2, (up _ _ h2).2, (up _ _ h3).2]; exact g
    refine ⟨⟨z _ _ h1 f1, z _ _ h2 f2, z _ _ h3 f3, fun _ => g'⟩, ?_⟩
    rw [crosses_flat _ _ _ _ n]; unfold crosses
    rw [ite_eq_right fun k => g'.1 ⟨k.1, k.2.1, k.2.2.1⟩, ite_eq_right fun k => g'.2 ⟨k.1, k.2.1, k.2.2.1⟩]
  · exact ⟨⟨z _ _ h1 f1, z _ _ h2 f2, z _ _ h3 f3, fun k => absurd k (z _ _ (h4 n) n)⟩, by rw [crosses_sg, crosses_sg, h1, h2, h3, h4 n]⟩
theorem winds_same (m : Mesh) {d e p q : V K} (h : ∀ f ∈ m.faces, crosses e ((m.corner f.1).from q) ((m.corner f.2.1).from q) ((m.corner f.2.2).from q)
      = crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) : m.winds e q = m.winds d p := by
  have : ∀ l : List (Nat × Nat × Nat), (∀ g ∈ l, g ∈ m.faces) →
      sumOf (fun g => crosses e ((m.corner g.1).from q) ((m.corner g.2.1).from q) ((m.corner g.2.2).from q)) l
      = sumOf (fun g => crosses d ((m.corner g.1).from p) ((m.corner g.2.1).from p) ((m.corner g.2.2).from p)) l := by
    intro l; induction l with
    | nil => intro _; rfl
    | cons g l ih => intro s; simp only [sumOf]; rw [ih fun x k => s x (List.mem_cons_of_mem _ k), h g (s g List.mem_cons_self)]
  exact this m.faces fun _ k => k
/-- A fair ray stays fair, and counts the same, when its start moves a little. -/
theorem winds_near (m : Mesh) (d p u : V K) (f : m.fair d p) :
    ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → m.fair d (p.plus e u) ∧ m.winds d (p.plus e u) = m.winds d p := by
  have side : ∀ a b : P, detV d (a.from p) (b.from p) ≠ 0 → ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m →
      sg (detV d (a.from (p.plus e u)) (b.from (p.plus e u))) = sg (detV d (a.from p) (b.from p)) := by
    intro a b h
    obtain ⟨m, hm, k⟩ := stays _ (- detV d u (b.from p) - detV d (a.from p) u) h
    refine ⟨m, hm, fun e h1 h2 => ?_⟩
    rw [← k e h1 h2]; congr 1; simp only [detV, P.from, V.plus]; grind
  have flat : ∀ a b c : P, ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → detV (a.from p) (b.from p) (c.from p) ≠ 0 →
      sg (detV (a.from (p.plus e u)) (b.from (p.plus e u)) (c.from (p.plus e u))) = sg (detV (a.from p) (b.from p) (c.from p)) := by
    intro a b c
    by_cases h : detV (a.from p) (b.from p) (c.from p) = 0
    · exact ⟨1, OrderedRing.zero_lt_one, fun _ _ _ k => absurd h k⟩
    obtain ⟨m, hm, k⟩ := stays _ (- detV u (b.from p) (c.from p) - detV (a.from p) u (c.from p) - detV (a.from p) (b.from p) u) h
    refine ⟨m, hm, fun e h1 h2 _ => ?_⟩
    rw [← k e h1 h2]; congr 1; simp only [detV, P.from, V.plus]; grind
  obtain ⟨s, hs, k⟩ := a_while m.faces (fun g e => fairFace d ((m.corner g.1).from (p.plus e u)) ((m.corner g.2.1).from (p.plus e u)) ((m.corner g.2.2).from (p.plus e u))
      ∧ crosses d ((m.corner g.1).from (p.plus e u)) ((m.corner g.2.1).from (p.plus e u)) ((m.corner g.2.2).from (p.plus e u))
        = crosses d ((m.corner g.1).from p) ((m.corner g.2.1).from p) ((m.corner g.2.2).from p)) fun g hg => by
    have fg := f g hg
    obtain ⟨s, hs, k⟩ := two_whiles (side _ _ fg.1) (two_whiles (side _ _ fg.2.1) (two_whiles (side _ _ fg.2.2.1) (flat (m.corner g.1) (m.corner g.2.1) (m.corner g.2.2))))
    refine ⟨s, hs, fun e h1 h2 => ?_⟩
    obtain ⟨b1, b2, b3, b4⟩ := k e h1 h2
    exact same_signs b1 b2 b3 b4 fg
  exact ⟨s, hs, fun e h1 h2 => ⟨fun g hg => (k e h1 h2 g hg).1, winds_same m fun g hg => (k e h1 h2 g hg).2⟩⟩

/-- A little turn of a fair ray is fair as well. -/
theorem fair_near (m : Mesh) (d p u : V K) (f : m.fair d p) : ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → m.fair (d.plus e u) p := by
  apply a_while m.faces (fun g e => _) fun g hg => ?_
  have fg := f g hg
  have side : ∀ a b : V K, detV d a b ≠ 0 → ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → sg (detV (d.plus e u) a b) = sg (detV d a b) := by
    intro a b h
    obtain ⟨m, hm, k⟩ := stays _ (detV u a b) h
    refine ⟨m, hm, fun e h1 h2 => ?_⟩
    rw [← k e h1 h2]; congr 1; simp only [detV, V.plus]; grind
  obtain ⟨s, hs, k⟩ := two_whiles (side _ _ fg.1) (two_whiles (side _ _ fg.2.1) (side _ _ fg.2.2.1))
  exact ⟨s, hs, fun e h1 h2 => (same_signs (k e h1 h2).1 (k e h1 h2).2.1 (k e h1 h2).2.2 (fun _ => rfl) fg).1⟩

/-! ## Every fair ray from a point counts the same -/
theorem mul_ne {a b : K} (ha : a ≠ 0) (hb : b ≠ 0) : a * b ≠ 0 := by grind
theorem winds_empty (m : Mesh) (h : m.faces = []) (d p : V K) : m.winds d p = 0 := by unfold Mesh.winds; rw [h]; rfl
/-- **On a closed mesh all fair rays from one point count the same.** -/
theorem winds_any (m : Mesh) (h : m.closed = true) (d e p : V K) (fd : m.fair d p) (fe : m.fair e p) : m.winds d p = m.winds e p := by
  cases l : m.faces with
  | nil => rw [winds_empty m l, winds_empty m l]
  | cons f _ =>
    have some : f ∈ m.faces := by rw [l]; exact List.mem_cons_self
    by_cases n : ∃ r, detV r d e ≠ 0
    · obtain ⟨r, n⟩ := n; exact winds_turn m h d e p r n fd fe
    · have all : ∀ r, detV r d e = 0 := fun r => Classical.byContradiction fun c => n ⟨r, c⟩
      have a1 := (fd f some).1; have b1 := (fe f some).1
      have x := all ⟨1, 0, 0⟩; have y := all ⟨0, 1, 0⟩; have z := all ⟨0, 0, 1⟩
      have over : ∀ u r s : V K, detV r d u ≠ 0 → detV s u e ≠ 0 → m.winds d p = m.winds e p := by
        intro u r s hr hs
        obtain ⟨k, hk, near⟩ := fair_near m d p u fd
        have ik : 0 < k * (2 : K)⁻¹ ∧ k * (2 : K)⁻¹ < k := by
          have : (2 : K)⁻¹ * 2 = 1 := Field.inv_mul_cancel (by have := OrderedRing.zero_lt_one (R := K); grind)
          grind
        generalize k * (2 : K)⁻¹ = c at ik
        have fc := near c ik.1 ik.2
        rw [winds_turn m h d (d.plus c u) p r ?_ fd fc, winds_turn m h (d.plus c u) e p s ?_ fc fe]
        · rw [show detV s (d.plus c u) e = detV s d e + c * detV s u e by simp only [detV, V.plus]; grind, all s]
          have := mul_ne (show c ≠ 0 by grind) hs; grind
        · rw [show detV r d (d.plus c u) = c * detV r d u by simp only [detV, V.plus]; grind]
          exact mul_ne (by grind) hr
      generalize (m.corner f.1).from p = a at *; generalize (m.corner f.2.1).from p = b at *
      simp only [detV] at a1 b1 x y z
      by_cases dx : d.x = 0
      · by_cases dy : d.y = 0
        · have dz : d.z ≠ 0 := by grind
          exact over ⟨1, 0, 0⟩ ⟨0, 1, 0⟩ ⟨0, 1, 0⟩ (by simp only [detV]; grind) (by simp only [detV]; grind)
        · exact over ⟨1, 0, 0⟩ ⟨0, 0, 1⟩ ⟨0, 0, 1⟩ (by simp only [detV]; grind) (by simp only [detV]; grind)
      · exact over ⟨0, 1, 0⟩ ⟨0, 0, 1⟩ ⟨0, 0, 1⟩ (by simp only [detV]; grind) (by simp only [detV]; grind)

/-! ## Along a ray -/
/-- A ray that passes a triangle without meeting it counts it at the end as at the start. -/
theorem crosses_along (d p : V K) (t : K) (ht : 0 < t) (a b c : P)
    (free : ∀ s : K, 0 ≤ s → s ≤ t → ¬ onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) (p.plus s d)) :
    crosses d (a.from (p.plus t d)) (b.from (p.plus t d)) (c.from (p.plus t d)) = crosses d (a.from p) (b.from p) (c.from p) := by
  have e1 : detV d (a.from (p.plus t d)) (b.from (p.plus t d)) = detV d (a.from p) (b.from p) := by simp only [detV, P.from, V.plus]; grind
  have e2 : detV d (b.from (p.plus t d)) (c.from (p.plus t d)) = detV d (b.from p) (c.from p) := by simp only [detV, P.from, V.plus]; grind
  have e3 : detV d (c.from (p.plus t d)) (a.from (p.plus t d)) = detV d (c.from p) (a.from p) := by simp only [detV, P.from, V.plus]; grind
  have e4 : detV (a.from (p.plus t d)) (b.from (p.plus t d)) (c.from (p.plus t d)) = detV (a.from p) (b.from p) (c.from p)
      - t * (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) := by
    simp only [detV, P.from, V.plus]; grind
  have hit : ∀ v : K, v * (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) = 1 →
      0 ≤ v * detV d (a.from p) (b.from p) → 0 ≤ v * detV d (b.from p) (c.from p) → 0 ≤ v * detV d (c.from p) (a.from p) →
      0 ≤ v * detV (a.from p) (b.from p) (c.from p) → v * detV (a.from p) (b.from p) (c.from p) ≤ t → False := by
    intro v h1 h2 h3 h4 h5 h6
    refine free _ h5 h6 ⟨_, _, _, h3, h4, h2, by grind, ?_⟩
    have cx : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.x + detV (a.from p) (b.from p) (c.from p) * d.x
        = detV d (b.from p) (c.from p) * a.x + detV d (c.from p) (a.from p) * b.x + detV d (a.from p) (b.from p) * c.x := by simp only [detV, P.from]; grind
    have cy : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.y + detV (a.from p) (b.from p) (c.from p) * d.y
        = detV d (b.from p) (c.from p) * a.y + detV d (c.from p) (a.from p) * b.y + detV d (a.from p) (b.from p) * c.y := by simp only [detV, P.from]; grind
    have cz : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.z + detV (a.from p) (b.from p) (c.from p) * d.z
        = detV d (b.from p) (c.from p) * a.z + detV d (c.from p) (a.from p) * b.z + detV d (a.from p) (b.from p) * c.z := by simp only [detV, P.from]; grind
    generalize detV d (a.from p) (b.from p) = q1 at *; generalize detV d (b.from p) (c.from p) = q2 at *
    generalize detV d (c.from p) (a.from p) = q3 at *; generalize detV (a.from p) (b.from p) (c.from p) = q4 at *
    simp only [V.plus, P.from]
    congr 1 <;> grind
  unfold crosses; rw [e1, e2, e3]; rw [e4]
  generalize detV d (a.from p) (b.from p) = q1 at *; generalize detV d (b.from p) (c.from p) = q2 at *
  generalize detV d (c.from p) (a.from p) = q3 at *; generalize detV (a.from p) (b.from p) (c.from p) = q4 at *
  clear e1 e2 e3 e4 free
  by_cases g : 0 < q1 ∧ 0 < q2 ∧ 0 < q3
  · obtain ⟨g1, g2, g3⟩ := g
    have hs : 0 < q1 + q2 + q3 := by grind
    have iv : 0 < (q1 + q2 + q3)⁻¹ := Field.IsOrdered.inv_pos_iff.2 hs
    have ic : (q1 + q2 + q3)⁻¹ * (q1 + q2 + q3) = 1 := Field.inv_mul_cancel (by grind)
    have hit := hit _ ic
    generalize (q1 + q2 + q3)⁻¹ = v at *
    have m1 := OrderedRing.mul_pos iv g1; have m2 := OrderedRing.mul_pos iv g2; have m3 := OrderedRing.mul_pos iv g3
    have mt := OrderedRing.mul_pos ht hs
    by_cases k : 0 < q4
    · have k' : 0 < q4 - t * (q1 + q2 + q3) := by
        refine Classical.byContradiction fun c => ?_
        have m4 := OrderedRing.mul_pos iv k
        have m5 := OrderedRing.mul_nonneg (show 0 ≤ v by grind) (show 0 ≤ t * (q1 + q2 + q3) - q4 by grind)
        have m6 : v * (t * (q1 + q2 + q3) - q4) = t * (v * (q1 + q2 + q3)) - v * q4 := by grind
        rw [m6, ic] at m5
        exact hit (by grind) (by grind) (by grind) (by grind) (by grind)
      rw [ite_eq_left (by grind), ite_eq_left (by grind)]
    · rw [ite_eq_right (by grind), ite_eq_right (by grind), ite_eq_right (by grind), ite_eq_right (by grind)]
  · by_cases g' : q1 < 0 ∧ q2 < 0 ∧ q3 < 0
    · obtain ⟨g1, g2, g3⟩ := g'
      have hs : q1 + q2 + q3 < 0 := by grind
      have iv : (q1 + q2 + q3)⁻¹ < 0 := Field.IsOrdered.inv_neg_iff.2 hs
      have ic : (q1 + q2 + q3)⁻¹ * (q1 + q2 + q3) = 1 := Field.inv_mul_cancel (by grind)
      have hit := hit _ ic
      generalize (q1 + q2 + q3)⁻¹ = v at *
      have m1 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q1 by grind)
      have m2 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q2 by grind)
      have m3 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q3 by grind)
      have mt := OrderedRing.mul_pos ht (show 0 < -(q1 + q2 + q3) by grind)
      by_cases k : q4 < 0
      · have k' : q4 - t * (q1 + q2 + q3) < 0 := by
          refine Classical.byContradiction fun c => ?_
          have m4 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q4 by grind)
          have m5 := OrderedRing.mul_nonneg (show 0 ≤ -v by grind) (show 0 ≤ q4 - t * (q1 + q2 + q3) by grind)
          have m6 : -v * (q4 - t * (q1 + q2 + q3)) = t * (v * (q1 + q2 + q3)) - v * q4 := by grind
          rw [m6, ic] at m5
          exact hit (by grind) (by grind) (by grind) (by grind) (by grind)
        rw [ite_eq_right (by grind), ite_eq_left (by grind), ite_eq_right (by grind), ite_eq_left (by grind)]
      · rw [ite_eq_right (by grind), ite_eq_right (by grind), ite_eq_right (by grind), ite_eq_right (by grind)]
    · rw [ite_eq_right (by grind), ite_eq_right (by grind), ite_eq_right (by grind), ite_eq_right (by grind)]

/-! ## A region that no triangle enters -/
/-- A ray from a point in the plane of a triangle, with all sides on one hand, starts on it. -/
theorem starts_on (d p : V K) (a b c : P) (n : detV (a.from p) (b.from p) (c.from p) = 0)
    (h : (0 < detV d (a.from p) (b.from p) ∧ 0 < detV d (b.from p) (c.from p) ∧ 0 < detV d (c.from p) (a.from p)) ∨
      (detV d (a.from p) (b.from p) < 0 ∧ detV d (b.from p) (c.from p) < 0 ∧ detV d (c.from p) (a.from p) < 0)) :
    onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p := by
  have cx : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.x + detV (a.from p) (b.from p) (c.from p) * d.x
      = detV d (b.from p) (c.from p) * a.x + detV d (c.from p) (a.from p) * b.x + detV d (a.from p) (b.from p) * c.x := by simp only [detV, P.from]; grind
  have cy : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.y + detV (a.from p) (b.from p) (c.from p) * d.y
      = detV d (b.from p) (c.from p) * a.y + detV d (c.from p) (a.from p) * b.y + detV d (a.from p) (b.from p) * c.y := by simp only [detV, P.from]; grind
  have cz : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.z + detV (a.from p) (b.from p) (c.from p) * d.z
      = detV d (b.from p) (c.from p) * a.z + detV d (c.from p) (a.from p) * b.z + detV d (a.from p) (b.from p) * c.z := by simp only [detV, P.from]; grind
  rw [n] at cx cy cz
  generalize detV d (a.from p) (b.from p) = q1 at *; generalize detV d (b.from p) (c.from p) = q2 at *; generalize detV d (c.from p) (a.from p) = q3 at *
  clear n
  have shares : ∃ v : K, v * (q1 + q2 + q3) = 1 ∧ 0 ≤ v * q1 ∧ 0 ≤ v * q2 ∧ 0 ≤ v * q3 := by
    refine ⟨(q1 + q2 + q3)⁻¹, Field.inv_mul_cancel (by grind), ?_⟩
    rcases h with ⟨g1, g2, g3⟩ | ⟨g1, g2, g3⟩
    · have iv : 0 < (q1 + q2 + q3)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
      have m1 := OrderedRing.mul_pos iv g1; have m2 := OrderedRing.mul_pos iv g2; have m3 := OrderedRing.mul_pos iv g3
      exact ⟨by grind, by grind, by grind⟩
    · have iv : (q1 + q2 + q3)⁻¹ < 0 := Field.IsOrdered.inv_neg_iff.2 (by grind)
      generalize (q1 + q2 + q3)⁻¹ = v at *
      have m1 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q1 by grind)
      have m2 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q2 by grind)
      have m3 := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q3 by grind)
      exact ⟨by grind, by grind, by grind⟩
  obtain ⟨v, h1, h2, h3, h4⟩ := shares
  refine ⟨v * q2, v * q3, v * q1, h3, h4, h2, by grind, ?_⟩
  simp only [P.from]; cases p; congr 1 <;> grind
/-- Off the triangles a ray is fair as soon as it passes no side. -/
theorem fair_free (m : Mesh) (d p : V K) (o : ¬ m.skin p) (h : ∀ f ∈ m.faces, detV d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ≠ 0 ∧
    detV d ((m.corner f.2.1).from p) ((m.corner f.2.2).from p) ≠ 0 ∧ detV d ((m.corner f.2.2).from p) ((m.corner f.1).from p) ≠ 0) : m.fair d p :=
  fun f hf => ⟨(h f hf).1, (h f hf).2.1, (h f hf).2.2, fun n =>
    ⟨fun k => o ⟨f, hf, starts_on d p _ _ _ n (.inl k)⟩, fun k => o ⟨f, hf, starts_on d p _ _ _ n (.inr k)⟩⟩⟩
theorem half_way (k : K) (hk : 0 < k) : 0 < k * (2 : K)⁻¹ ∧ k * (2 : K)⁻¹ < k := by
  have : (2 : K)⁻¹ * 2 = 1 := Field.inv_mul_cancel (by have := OrderedRing.zero_lt_one (R := K); grind)
  grind
/-- **Where no triangle enters, one ray speaks for every point.** -/
theorem winds_all (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    (w e : V K) (hw : R w) (fw : m.fair e w) (x d : V K) (hx : R x) (fx : m.fair d x) : m.winds d x = m.winds e w := by
  -- A point close to `w` that a fair ray from `x` leads to.
  have way := a_while m.faces (fun f c => detV ((w.plus c d).plus (-1) x) ((m.corner f.1).from x) ((m.corner f.2.1).from x) ≠ 0 ∧
      detV ((w.plus c d).plus (-1) x) ((m.corner f.2.1).from x) ((m.corner f.2.2).from x) ≠ 0 ∧
      detV ((w.plus c d).plus (-1) x) ((m.corner f.2.2).from x) ((m.corner f.1).from x) ≠ 0) fun f hf => by
    obtain ⟨a1, a2, a3, _⟩ := fx f hf
    have side : ∀ a b : V K, detV d a b ≠ 0 → ∃ m : K, 0 < m ∧ ∀ c, 0 < c → c < m → detV ((w.plus c d).plus (-1) x) a b ≠ 0 := by
      intro a b k
      obtain ⟨m, hm, l⟩ := leaves (detV (w.plus (-1) x) a b) (detV d a b) (.inr k)
      refine ⟨m, hm, fun c h1 h2 => ?_⟩
      have := l c h1 h2
      rwa [show detV ((w.plus c d).plus (-1) x) a b = detV (w.plus (-1) x) a b + c * detV d a b by simp only [detV, V.plus]; grind]
    exact two_whiles (side _ _ a1) (two_whiles (side _ _ a2) (side _ _ a3))
  obtain ⟨k, hk, near⟩ := two_whiles way (two_whiles (winds_near m e w d fw) (o.round w d hw))
  have ik := half_way k hk
  obtain ⟨go, ⟨fe, same⟩, inside⟩ := near _ ik.1 ik.2
  generalize k * (2 : K)⁻¹ = c at *
  generalize hv : w.plus c d = v at *
  generalize hg : v.plus (-1) x = g at *
  have arrive : v = x.plus 1 g := by rw [← hg]; cases v; simp only [V.plus]; congr 1 <;> grind
  have f1 : m.fair g x := fair_free m g x (free x hx) go
  have f2 : m.fair g v := fair_free m g v (free v inside) fun f hf => by
    have turn : ∀ a b : P, detV g (a.from v) (b.from v) = detV g (a.from x) (b.from x) := by
      intro a b; rw [arrive]; simp only [detV, P.from, V.plus]; grind
    rw [turn, turn, turn]; exact go f hf
  have along : m.winds g v = m.winds g x := winds_same m fun f hf => by
    rw [arrive]
    exact crosses_along g x 1 OrderedRing.zero_lt_one _ _ _ fun s h1 h2 k => free _ (o.joined x g hx (by rw [← arrive]; exact inside) s h1 h2) ⟨f, hf, k⟩
  rw [winds_any m h d g x fx f1, ← along, winds_any m h g e v f2 fe, same]
/-- **Air**: nothing in the region is material. -/
theorem air (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    (w e : V K) (hw : R w) (fw : m.fair e w) (n : m.winds e w ≤ 0) (x : V K) (hx : R x) : ¬ m.solid x := by
  intro s
  obtain ⟨q, hq, s⟩ := s R o hx
  rcases s with s | ⟨d, fx, k⟩
  · exact free q hq s
  · have := winds_all m h R o free w e hw fw q d hq fx; omega
theorem Open.both {R S : V K → Prop} (r : Open R) (s : Open S) : Open (fun p => R p ∧ S p) where
  joined p d a b c h1 h2 := ⟨r.joined p d a.1 b.1 c h1 h2, s.joined p d a.2 b.2 c h1 h2⟩
  round p u a := two_whiles (r.round p u a.1) (s.round p u a.2)
/-- **Full**: every point of the region is material. -/
theorem full (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    (w e : V K) (hw : R w) (fw : m.fair e w) (n : 0 < m.winds e w) (x : V K) (hx : R x) : m.solid x := by
  intro S oS hS
  -- The ray that is fair from `w` is fair from points as close to `x` as one likes, on the way to `w`.
  have way := a_while m.faces (fun f c => detV e ((m.corner f.1).from (x.plus c (w.plus (-1) x))) ((m.corner f.2.1).from (x.plus c (w.plus (-1) x))) ≠ 0 ∧
      detV e ((m.corner f.2.1).from (x.plus c (w.plus (-1) x))) ((m.corner f.2.2).from (x.plus c (w.plus (-1) x))) ≠ 0 ∧
      detV e ((m.corner f.2.2).from (x.plus c (w.plus (-1) x))) ((m.corner f.1).from (x.plus c (w.plus (-1) x))) ≠ 0) fun f hf => by
    obtain ⟨a1, a2, a3, _⟩ := fw f hf
    have side : ∀ a b : P, detV e (a.from w) (b.from w) ≠ 0 → ∃ m : K, 0 < m ∧ ∀ c, 0 < c → c < m →
        detV e (a.from (x.plus c (w.plus (-1) x))) (b.from (x.plus c (w.plus (-1) x))) ≠ 0 := by
      intro a b k
      have line : ∀ c, detV e (a.from (x.plus c (w.plus (-1) x))) (b.from (x.plus c (w.plus (-1) x)))
          = detV e (a.from x) (b.from x) + c * (detV e (a.from w) (b.from w) - detV e (a.from x) (b.from x)) := by
        intro c; simp only [detV, P.from, V.plus]; grind
      obtain ⟨m, hm, l⟩ := leaves (detV e (a.from x) (b.from x)) (detV e (a.from w) (b.from w) - detV e (a.from x) (b.from x)) (by grind)
      exact ⟨m, hm, fun c h1 h2 => by rw [line]; exact l c h1 h2⟩
    exact two_whiles (side _ _ a1) (two_whiles (side _ _ a2) (side _ _ a3))
  obtain ⟨k, hk, near⟩ := two_whiles way ((o.both oS).round x (w.plus (-1) x) ⟨hx, hS⟩)
  have ik := half_way k hk
  obtain ⟨go, hR, hS⟩ := near _ ik.1 ik.2
  have fq := fair_free m e _ (free _ hR) go
  exact ⟨_, hS, .inr ⟨e, fq, by rw [winds_all m h R o free w e hw fw _ e hR fq]; exact n⟩⟩
end Geo
#print axioms Geo.sg_cases
#print axioms Geo.sg_neg
#print axioms Geo.mul_neg_pos
#print axioms Geo.sg_mul
#print axioms Geo.sg_sum2
#print axioms Geo.sg_sum3
#print axioms Geo.mem_both
#print axioms Geo.mem_all
#print axioms Geo.table
#print axioms Geo.flat_table
#print axioms Geo.sweepSg_flip
#print axioms Geo.crosses_sg
#print axioms Geo.sweep_flip
#print axioms Geo.sg_ne
#print axioms Geo.sg_zero
#print axioms Geo.crosses_turn_open
#print axioms Geo.crosses_flat
#print axioms Geo.sweep_flat
#print axioms Geo.crosses_turn
#print axioms Geo.sumOf_faces
#print axioms Geo.winds_turn
#print axioms Geo.stays
#print axioms Geo.leaves
#print axioms Geo.a_while
#print axioms Geo.two_whiles
#print axioms Geo.same_signs
#print axioms Geo.winds_same
#print axioms Geo.winds_near
#print axioms Geo.fair_near
#print axioms Geo.mul_ne
#print axioms Geo.winds_empty
#print axioms Geo.winds_any
#print axioms Geo.crosses_along
#print axioms Geo.starts_on
#print axioms Geo.fair_free
#print axioms Geo.half_way
#print axioms Geo.winds_all
#print axioms Geo.air
#print axioms Geo.Open.both
#print axioms Geo.full
