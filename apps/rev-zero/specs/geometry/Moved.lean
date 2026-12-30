import Air
/-! A mesh and the exact solid it was made for. The exact skin is the skin of the mesh, moved by no more than `e`. Where the
mesh has no triangle within `e`, the two agree on what is material. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## A point behind a plane, and in front of it -/
/-- The side of a plane. -/
def V.dot (n p : V K) : K := n.x*p.x + n.y*p.y + n.z*p.z
/-- What is above zero stays so for a while. -/
theorem stays_over (c k : K) (h : 0 < c) : ∃ m : K, 0 < m ∧ ∀ e, 0 < e → e < m → 0 < c + e * k := by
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
theorem half_open (n : V K) (k : K) : Open (fun p => k < V.dot n p) where
  joined p d a b s h1 h2 := by
    have e : V.dot n (p.plus s d) = (1 - s) * V.dot n p + s * V.dot n (p.plus 1 d) := by simp only [V.dot, V.plus]; grind
    have m1 := OrderedRing.mul_nonneg h1 (show 0 ≤ V.dot n (p.plus 1 d) - k by grind)
    have m2 := OrderedRing.mul_nonneg (show 0 ≤ 1 - s by grind) (show 0 ≤ V.dot n p - k by grind)
    by_cases c : s = 0
    · subst c; grind
    · have := OrderedRing.mul_pos (show 0 < s by grind) (show 0 < V.dot n (p.plus 1 d) - k by grind)
      grind
  round p u a := by
    obtain ⟨m, hm, f⟩ := stays_over (V.dot n p - k) (V.dot n u) (by grind)
    refine ⟨m, hm, fun e h1 h2 => ?_⟩
    have := f e h1 h2
    rw [show V.dot n (p.plus e u) = V.dot n p + e * V.dot n u by simp only [V.dot, V.plus]; grind]; grind
/-- A ray that meets a triangle goes to the side on which its corners are. -/
theorem in_front (n d a b c : V K) (h : crosses d a b c ≠ 0) (ha : V.dot n a < 0) (hb : V.dot n b < 0) (hc : V.dot n c < 0) : V.dot n d < 0 := by
  have e : detV a b c * V.dot n d = detV d b c * V.dot n a + detV d c a * V.dot n b + detV d a b * V.dot n c := by simp only [detV, V.dot]; grind
  unfold crosses at h
  generalize detV d a b = x at *; generalize detV d b c = y at *; generalize detV d c a = z at *; generalize detV a b c = w at *
  by_cases k : 0 < x ∧ 0 < y ∧ 0 < z ∧ 0 < w
  · have m1 := mul_neg_pos ha k.2.1; have m2 := mul_neg_pos hb k.2.2.1; have m3 := mul_neg_pos hc k.1
    refine Classical.byContradiction fun g => ?_
    have := OrderedRing.mul_nonneg (show 0 ≤ w by grind) (show 0 ≤ V.dot n d by grind)
    grind
  · rw [ite_eq_right k] at h
    by_cases k' : x < 0 ∧ y < 0 ∧ z < 0 ∧ w < 0
    · have m1 := OrderedRing.mul_pos (show 0 < - V.dot n a by grind) (show 0 < -y by grind)
      have m2 := OrderedRing.mul_pos (show 0 < - V.dot n b by grind) (show 0 < -z by grind)
      have m3 := OrderedRing.mul_pos (show 0 < - V.dot n c by grind) (show 0 < -x by grind)
      refine Classical.byContradiction fun g => ?_
      have := OrderedRing.mul_nonneg (show 0 ≤ -w by grind) (show 0 ≤ V.dot n d by grind)
      grind
    · rw [ite_eq_right k'] at h; exact absurd rfl h
/-! ## One triangle, seen from beside it -/
/-- What a turning ray sweeps over a side, it sweeps over its two halves. -/
theorem sweepSg_between (a m b s t : Sg) (h1 : a.up = true → b.up = true → m.up = true) (h2 : a.up = false → b.up = false → m.up = false) :
    sweepSg a m s t + sweepSg m b s t = sweepSg a b s t := by
  revert h1 h2; cases a <;> cases m <;> cases b <;> cases s <;> cases t <;> decide
theorem up_iff (x : K) : (sg x).up = true ↔ 0 ≤ x := by
  rcases sg_cases x with ⟨h, e⟩ | ⟨h, e⟩ | ⟨h, e⟩ <;> rw [e] <;> simp only [Sg.up] <;> constructor <;> intro _ <;> first | rfl | grind | (exfalso; grind)
theorem sg_scale {k : K} (hk : 0 < k) (x : K) : sg (k * x) = sg x := by
  rcases sg_cases k with ⟨_, e⟩ | ⟨h, _⟩ | ⟨h, _⟩
  · rw [sg_mul, e]; cases sg x <;> rfl
  · grind
  · grind
/-- The place between `a` and `b`, seen the same way. -/
def V.between (s : K) (a b : V K) : V K := ⟨(1 - s)*a.x + s*b.x, (1 - s)*a.y + s*b.y, (1 - s)*a.z + s*b.z⟩
theorem sweep_self (d e a : V K) : sweep d e a a = 0 := by
  have : detV d a a = 0 := by simp only [detV]; grind
  unfold sweep; rw [this, sg_zero]; cases sg (detV a d e) <;> cases sg (detV e a a) <;> rfl
theorem sweep_between (d e a b : V K) (s : K) (h0 : 0 ≤ s) (h1 : s ≤ 1) :
    sweep d e a (V.between s a b) + sweep d e (V.between s a b) b = sweep d e a b := by
  by_cases z : s = 0
  · rw [show V.between s a b = a by cases a; simp only [V.between, z]; congr 1 <;> grind, sweep_self]; omega
  by_cases o : s = 1
  · rw [show V.between s a b = b by cases b; simp only [V.between, o]; congr 1 <;> grind, sweep_self]; omega
  have m1 : detV (V.between s a b) d e = (1 - s) * detV a d e + s * detV b d e := by simp only [detV, V.between]; grind
  have m2 : ∀ g : V K, detV g a (V.between s a b) = s * detV g a b := by intro g; simp only [detV, V.between]; grind
  have m3 : ∀ g : V K, detV g (V.between s a b) b = (1 - s) * detV g a b := by intro g; simp only [detV, V.between]; grind
  unfold sweep
  rw [m2, m2, m3, m3, sg_scale (by grind), sg_scale (by grind), sg_scale (by grind), sg_scale (by grind)]
  apply sweepSg_between
  · intro ha hb; rw [up_iff] at *; rw [m1]
    have := OrderedRing.mul_nonneg (show 0 ≤ 1 - s by grind) ha; have := OrderedRing.mul_nonneg h0 hb; grind
  · intro ha hb
    have na : ¬ 0 ≤ detV a d e := fun c => by rw [(up_iff _).2 c] at ha; cases ha
    have nb : ¬ 0 ≤ detV b d e := fun c => by rw [(up_iff _).2 c] at hb; cases hb
    refine Bool.eq_false_iff.2 fun c => ?_
    rw [up_iff, m1] at c
    have := OrderedRing.mul_pos (show 0 < 1 - s by grind) (show 0 < - detV a d e by grind)
    have := OrderedRing.mul_pos (show 0 < s by grind) (show 0 < - detV b d e by grind); grind

/-- Both rays pass the side, or it is seen end on. -/
def Side (d e a b : V K) : Prop := (detV d a b ≠ 0 ∧ detV e a b ≠ 0) ∨ ∃ k : K, 0 < k ∧ a = ⟨k*b.x, k*b.y, k*b.z⟩
theorem end_on (d e a b c : V K) (k : K) (hk : 0 < k) (h : a = ⟨k*b.x, k*b.y, k*b.z⟩) :
    crosses d a b c = 0 ∧ sweep d e a b + sweep d e b c + sweep d e c a = 0 := by
  subst h
  have z : ∀ g : V K, detV g (⟨k*b.x, k*b.y, k*b.z⟩ : V K) b = 0 := by intro g; simp only [detV]; grind
  constructor
  · unfold crosses; rw [z, ite_eq_right (by grind), ite_eq_right (by grind)]
  · have s0 : sweep d e (⟨k*b.x, k*b.y, k*b.z⟩ : V K) b = 0 := by
      unfold sweep; rw [z, z, sg_zero]; generalize sg (detV (⟨k*b.x, k*b.y, k*b.z⟩ : V K) d e) = u; generalize sg (detV b d e) = v
      cases u <;> cases v <;> rfl
    have s1 : sweep d e c (⟨k*b.x, k*b.y, k*b.z⟩ : V K) = sweep d e c b := by
      unfold sweep
      rw [show detV (⟨k*b.x, k*b.y, k*b.z⟩ : V K) d e = k * detV b d e by simp only [detV]; grind,
        show detV d c (⟨k*b.x, k*b.y, k*b.z⟩ : V K) = k * detV d c b by simp only [detV]; grind,
        show detV e c (⟨k*b.x, k*b.y, k*b.z⟩ : V K) = k * detV e c b by simp only [detV]; grind, sg_scale hk, sg_scale hk, sg_scale hk]
    rw [s0, s1, sweep_flip d e b c]; omega
theorem crosses_round (d a b c : V K) : crosses d b c a = crosses d a b c := by
  unfold crosses
  rw [show detV b c a = detV a b c by simp only [detV]; grind]
  by_cases h : 0 < detV d a b ∧ 0 < detV d b c ∧ 0 < detV d c a ∧ 0 < detV a b c
  · rw [ite_eq_left (by grind), ite_eq_left h]
  · by_cases k : detV d a b < 0 ∧ detV d b c < 0 ∧ detV d c a < 0 ∧ detV a b c < 0
    · rw [ite_eq_right (by grind), ite_eq_right h, ite_eq_left (by grind), ite_eq_left k]
    · rw [ite_eq_right (by grind), ite_eq_right h, ite_eq_right (by grind), ite_eq_right k]
/-- **From beside a triangle, what a ray counts is what its three sides add up to**: `e` is a ray that points away from it. -/
theorem beside (n d e r a b c : V K) (ha : V.dot n a < 0) (hb : V.dot n b < 0) (hc : V.dot n c < 0) (he : 0 ≤ V.dot n e) (hr : detV r d e ≠ 0)
    (s1 : Side d e a b) (s2 : Side d e b c) (s3 : Side d e c a) :
    crosses d a b c = -(sweep d e a b + sweep d e b c + sweep d e c a) := by
  rcases s1 with ⟨p1, q1⟩ | ⟨k, hk, h⟩
  · rcases s2 with ⟨p2, q2⟩ | ⟨k, hk, h⟩
    · rcases s3 with ⟨p3, q3⟩ | ⟨k, hk, h⟩
      · have flat : ∀ g : V K, detV a b c = 0 → ¬ (0 < detV g a b ∧ 0 < detV g b c ∧ 0 < detV g c a) ∧ ¬ (detV g a b < 0 ∧ detV g b c < 0 ∧ detV g c a < 0) := by
          intro g z
          have k : detV g b c * V.dot n a + detV g c a * V.dot n b + detV g a b * V.dot n c = 0 := by
            have : detV a b c * V.dot n g = detV g b c * V.dot n a + detV g c a * V.dot n b + detV g a b * V.dot n c := by simp only [detV, V.dot]; grind
            rw [z] at this; grind
          constructor
          · rintro ⟨x, y, w⟩
            have m1 := mul_neg_pos ha y; have m2 := mul_neg_pos hb w; have m3 := mul_neg_pos hc x; grind
          · rintro ⟨x, y, w⟩
            have m1 := OrderedRing.mul_pos (show 0 < - V.dot n a by grind) (show 0 < - detV g b c by grind)
            have m2 := OrderedRing.mul_pos (show 0 < - V.dot n b by grind) (show 0 < - detV g c a by grind)
            have m3 := OrderedRing.mul_pos (show 0 < - V.dot n c by grind) (show 0 < - detV g a b by grind); grind
        have t := crosses_turn d e a b c r hr ⟨p1, p2, p3, flat d⟩ ⟨q1, q2, q3, flat e⟩
        have z : crosses e a b c = 0 := Classical.byContradiction fun g => by have := in_front n e a b c g ha hb hc; grind
        omega
      · have t := end_on d e c a b k hk h; rw [crosses_round] at t; have := crosses_round d a b c; omega
    · have t := end_on d e b c a k hk h; rw [crosses_round] at t; omega
  · have t := end_on d e a b c k hk h; omega

/-! ## A side that moves -/
/-- What the strip between a side and where it went counts. -/
noncomputable def strip (d a b a' b' : V K) : Int := crosses d a b b' + crosses d a b' a'
/-- Every two of these are passed by both rays, or are seen in one line. -/
def Sides (d e : V K) (l : List (V K)) : Prop := ∀ a ∈ l, ∀ b ∈ l, Side d e a b
theorem strip_is (n d e r a b a' b' : V K) (ha : V.dot n a < 0) (hb : V.dot n b < 0) (ha' : V.dot n a' < 0) (hb' : V.dot n b' < 0)
    (he : 0 ≤ V.dot n e) (hr : detV r d e ≠ 0) (s : Sides d e [a, b, a', b']) :
    strip d a b a' b' = -(sweep d e a b + sweep d e b b' - sweep d e a' b' - sweep d e a a') := by
  unfold strip
  rw [beside n d e r a b b' ha hb hb' he hr (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)),
    beside n d e r a b' a' ha hb' ha' he hr (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)),
    sweep_flip d e a b', sweep_flip d e a' b', sweep_flip d e a a']; omega
theorem strip_flip (n d e r a b a' b' : V K) (ha : V.dot n a < 0) (hb : V.dot n b < 0) (ha' : V.dot n a' < 0) (hb' : V.dot n b' < 0)
    (he : 0 ≤ V.dot n e) (hr : detV r d e ≠ 0) (s : Sides d e [a, b, a', b']) : strip d b a b' a' = - strip d a b a' b' := by
  have s' : Sides d e [b, a, b', a'] := fun x hx y hy => s x (by simp at hx ⊢; grind) y (by simp at hy ⊢; grind)
  rw [strip_is n d e r a b a' b' ha hb ha' hb' he hr s, strip_is n d e r b a b' a' hb ha hb' ha' he hr s', sweep_flip d e a b, sweep_flip d e a' b']; omega
/-- What a triangle counts changes by the strips that its sides leave behind. -/
theorem moved_face (n d e r a b c a' b' c' : V K) (h : ∀ x ∈ [a, b, c, a', b', c'], V.dot n x < 0) (he : 0 ≤ V.dot n e) (hr : detV r d e ≠ 0)
    (s : Sides d e [a, b, c, a', b', c']) :
    crosses d a' b' c' - crosses d a b c = -(strip d a b a' b' + strip d b c b' c' + strip d c a c' a') := by
  have sub : ∀ x y x' y', x ∈ [a, b, c, a', b', c'] → y ∈ [a, b, c, a', b', c'] → x' ∈ [a, b, c, a', b', c'] → y' ∈ [a, b, c, a', b', c'] → Sides d e [x, y, x', y'] := by
    intro x y x' y' h1 h2 h3 h4 u hu v hv
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hu hv
    exact s u (by rcases hu with rfl | rfl | rfl | rfl <;> assumption) v (by rcases hv with rfl | rfl | rfl | rfl <;> assumption)
  rw [strip_is n d e r a b a' b' (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) he hr (sub _ _ _ _ (by simp) (by simp) (by simp) (by simp)),
    strip_is n d e r b c b' c' (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) he hr (sub _ _ _ _ (by simp) (by simp) (by simp) (by simp)),
    strip_is n d e r c a c' a' (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) he hr (sub _ _ _ _ (by simp) (by simp) (by simp) (by simp)),
    beside n d e r a b c (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) he hr (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)),
    beside n d e r a' b' c' (h _ (by simp)) (h _ (by simp)) (h _ (by simp)) he hr (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp)) (s _ (by simp) _ (by simp))]
  omega

/-! ## A ray that passes everything -/
theorem dot_plus (m u w : V K) (c : K) : V.dot m (u.plus c w) = V.dot m u + c * V.dot m w := by simp only [V.dot, V.plus]; grind
theorem dot_self_ne (m : V K) (h : m ≠ ⟨0, 0, 0⟩) : V.dot m m ≠ 0 := by
  intro z; apply h
  have := square_nonneg m.x; have := square_nonneg m.y; have := square_nonneg m.z
  simp only [V.dot] at z
  have none : ∀ a : K, a * a = 0 → a = 0 := fun a h => by grind
  have x := none m.x (by grind)
  have y := none m.y (by grind)
  have w := none m.z (by grind)
  cases m; simp_all
theorem some_way (l : List (V K)) : ∃ u : V K, ∀ m ∈ l, m ≠ ⟨0, 0, 0⟩ → V.dot m u ≠ 0 := by
  induction l with
  | nil => exact ⟨⟨0, 0, 0⟩, fun _ h => absurd h List.not_mem_nil⟩
  | cons m l ih =>
    obtain ⟨u, hu⟩ := ih
    by_cases z : m = ⟨0, 0, 0⟩
    · exact ⟨u, fun x hx => (List.mem_cons.1 hx).elim (fun e n => absurd (e.trans z) n) (hu x)⟩
    obtain ⟨s, hs, k⟩ := a_while (m :: l) (fun x c => x ≠ ⟨0, 0, 0⟩ → V.dot x (u.plus c m) ≠ 0) fun x hx => by
      by_cases zx : x = ⟨0, 0, 0⟩
      · exact ⟨1, OrderedRing.zero_lt_one, fun _ _ _ n => absurd zx n⟩
      have : V.dot x u ≠ 0 ∨ V.dot x m ≠ 0 := (List.mem_cons.1 hx).elim (fun e => .inr (by rw [e]; exact dot_self_ne m z)) fun h => .inl (hu x h zx)
      obtain ⟨s, hs, k⟩ := leaves _ _ this
      exact ⟨s, hs, fun c h1 h2 _ => by rw [dot_plus]; exact k c h1 h2⟩
    have i := half_way s hs
    exact ⟨_, k _ i.1 i.2⟩
/-- Close to every direction is one that lies in none of these planes. -/
theorem some_ray (l : List (V K)) (d : V K) (P : V K → Prop) (h : ∀ u, ∃ s : K, 0 < s ∧ ∀ c, 0 < c → c < s → P (d.plus c u)) :
    ∃ g, P g ∧ ∀ m ∈ l, m ≠ ⟨0, 0, 0⟩ → V.dot m g ≠ 0 := by
  obtain ⟨u, hu⟩ := some_way l
  obtain ⟨s, hs, k⟩ := two_whiles (h u) (a_while l (fun m c => m ≠ ⟨0, 0, 0⟩ → V.dot m (d.plus c u) ≠ 0) fun m hm => by
    by_cases z : m = ⟨0, 0, 0⟩
    · exact ⟨1, OrderedRing.zero_lt_one, fun _ _ _ n => absurd z n⟩
    obtain ⟨s, hs, k⟩ := leaves (V.dot m d) (V.dot m u) (.inr (hu m hm z))
    exact ⟨s, hs, fun c h1 h2 _ => by rw [dot_plus]; exact k c h1 h2⟩)
  have i := half_way s hs
  exact ⟨_, k _ i.1 i.2⟩
def cross2 (a b : V K) : V K := ⟨a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x⟩
theorem det_cross (d a b : V K) : detV d a b = V.dot (cross2 a b) d := by simp only [detV, V.dot, cross2]; grind
/-- Two places on one hand of a plane through the eye that lie in one line with it lie in one direction. -/
theorem one_line (n a b : V K) (ha : V.dot n a < 0) (hb : V.dot n b < 0) (h : cross2 a b = ⟨0, 0, 0⟩) : ∃ k : K, 0 < k ∧ a = ⟨k*b.x, k*b.y, k*b.z⟩ := by
  simp only [cross2, V.mk.injEq] at h
  obtain ⟨h1, h2, h3⟩ := h
  have iv : (V.dot n b)⁻¹ < 0 := Field.IsOrdered.inv_neg_iff.2 hb
  have ic : (V.dot n b)⁻¹ * V.dot n b = 1 := Field.inv_mul_cancel (by grind)
  have x : V.dot n b * a.x = V.dot n a * b.x := by simp only [V.dot]; grind
  have y : V.dot n b * a.y = V.dot n a * b.y := by simp only [V.dot]; grind
  have z : V.dot n b * a.z = V.dot n a * b.z := by simp only [V.dot]; grind
  generalize (V.dot n b)⁻¹ = v at *; generalize V.dot n b = q at *; generalize V.dot n a = t at *
  refine ⟨v * t, ?_, ?_⟩
  · have := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -t by grind); grind
  · cases a; simp only at *; congr 1 <;> grind
/-- The planes through the eye and two of these places. -/
def planesOf (l : List (V K)) : List (V K) := l.flatMap fun a => l.map fun b => cross2 a b
theorem mem_planes (l : List (V K)) {a b : V K} (ha : a ∈ l) (hb : b ∈ l) : cross2 a b ∈ planesOf l :=
  List.mem_flatMap.2 ⟨a, ha, List.mem_map.2 ⟨b, hb, rfl⟩⟩
/-- A ray that lies in none of those planes. -/
def Passes (d : V K) (l : List (V K)) : Prop := ∀ m ∈ planesOf l, m ≠ ⟨0, 0, 0⟩ → V.dot m d ≠ 0
/-- For places on one hand there is a ray that points away from them and passes everything. -/
theorem two_rays (n d : V K) (l : List (V K)) (hd : d ≠ ⟨0, 0, 0⟩) (h : ∀ a ∈ l, V.dot n a < 0) (hn : n ≠ ⟨0, 0, 0⟩) (p : Passes d l) :
    ∃ e r : V K, 0 ≤ V.dot n e ∧ detV r d e ≠ 0 ∧ Sides d e l := by
  have r : ∃ r : V K, cross2 r d ≠ ⟨0, 0, 0⟩ := by
    refine Classical.byContradiction fun c => hd ?_
    have all : ∀ r : V K, cross2 r d = ⟨0, 0, 0⟩ := fun r => Classical.byContradiction fun k => c ⟨r, k⟩
    have x := all ⟨1, 0, 0⟩; have y := all ⟨0, 1, 0⟩
    simp only [cross2, V.mk.injEq] at x y
    cases d; simp only at *; congr 1 <;> grind
  obtain ⟨r, hr⟩ := r
  obtain ⟨e, he, k⟩ := some_ray (cross2 r d :: planesOf l) n (fun e => 0 ≤ V.dot n e) fun u => by
    have : 0 < V.dot n n := by
      have := dot_self_ne n hn; have := square_nonneg n.x; have := square_nonneg n.y; have := square_nonneg n.z
      simp only [V.dot] at *; grind
    obtain ⟨s, hs, k⟩ := stays_over (V.dot n n) (V.dot n u) this
    exact ⟨s, hs, fun c h1 h2 => by rw [dot_plus]; have := k c h1 h2; grind⟩
  refine ⟨e, r, he, ?_, fun a ha b hb => ?_⟩
  · have := k _ List.mem_cons_self hr
    rwa [show detV r d e = V.dot (cross2 r d) e by simp only [detV, V.dot, cross2]; grind]
  · by_cases z : cross2 a b = ⟨0, 0, 0⟩
    · exact .inr (one_line n a b (h a ha) (h b hb) z)
    · rw [Side, det_cross, det_cross]
      exact .inl ⟨p _ (mem_planes l ha hb) z, k _ (List.mem_cons_of_mem _ (mem_planes l ha hb)) z⟩

/-! ## A cut of a mesh, and where its pieces went -/
abbrev Tri (K : Type) := V K × V K × V K
/-- Something of the sides of a triangle, added up on the way round. -/
def round (g : V K → V K → Int) (t : Tri K) : Int := g t.1 t.2.1 + g t.2.1 t.2.2 + g t.2.2 t.1
def V.less (a p : V K) : V K := ⟨a.x - p.x, a.y - p.y, a.z - p.z⟩
/-- What a ray from `p` counts over some triangles. -/
noncomputable def countOf (l : List (Tri K)) (d p : V K) : Int := sumOf (fun t => crosses d (t.1.less p) (t.2.1.less p) (t.2.2.less p)) l
/-- The other way round it is as much the other way. -/
def Reverses (g : V K → V K → Int) : Prop := ∀ a b, g b a = - g a b
/-- Over the two halves of a side it is as much as over the side. -/
def Halves (g : V K → V K → Int) : Prop := ∀ a b (s : K), 0 ≤ s → s ≤ 1 → g a (V.between s a b) + g (V.between s a b) b = g a b
/-- **The faces of a mesh cut into pieces**, as fine as one likes: every piece lies on its face, the sides of the pieces add up to
those of the face, and all pieces together are closed. -/
structure Cut (faces : List (Tri K)) (cut : List (Tri K × List (Tri K))) : Prop where
  all : cut.map Prod.fst = faces
  on : ∀ f ∈ cut, ∀ t ∈ f.2, ∀ x ∈ [t.1, t.2.1, t.2.2], onFace f.1.1 f.1.2.1 f.1.2.2 x
  whole : ∀ f ∈ cut, ∀ g : V K → V K → Int, Reverses g → Halves g → sumOf (round g) f.2 = round g f.1
  closed : ∀ g : V K → V K → Int, Reverses g → sumOf (round g) (cut.flatMap Prod.snd) = 0
/-- Where a triangle went whose corners went by `go`. -/
def Tri.by (go : V K → V K) (t : Tri K) : Tri K := (go t.1, go t.2.1, go t.2.2)
def far2 (a b : V K) : K := (a.x - b.x)*(a.x - b.x) + (a.y - b.y)*(a.y - b.y) + (a.z - b.z)*(a.z - b.z)
/-- The skin moved, each face of the mesh by no more than the distance `e` gives for it. -/
def Moves (e : Tri K → K) (cut : List (Tri K × List (Tri K))) (go : V K → V K) : Prop :=
  ∀ f ∈ cut, ∀ t ∈ f.2, ∀ x ∈ [t.1, t.2.1, t.2.2], far2 x (go x) ≤ e f.1 * e f.1

theorem sumOf_same {A : Type} {g h : A → Int} (l : List A) (e : ∀ a ∈ l, g a = h a) : sumOf g l = sumOf h l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [sumOf]; rw [e a List.mem_cons_self, ih fun b hb => e b (List.mem_cons_of_mem _ hb)]
theorem sumOf_minus {A : Type} (g h : A → Int) (l : List A) : sumOf (fun a => g a - h a) l = sumOf g l - sumOf h l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [sumOf, ih]; omega
theorem sumOf_neg {A : Type} (g : A → Int) (l : List A) : sumOf (fun a => - g a) l = - sumOf g l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [sumOf, ih]; omega
theorem sumOf_flat {A B : Type} (g : B → Int) (f : A → List B) (l : List A) : sumOf g (l.flatMap f) = sumOf (fun a => sumOf g (f a)) l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [List.flatMap_cons, sumOf_append, sumOf, ih]
theorem sumOf_through {A B : Type} (g : B → Int) (f : A → B) (l : List A) : sumOf g (l.map f) = sumOf (fun a => g (f a)) l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [List.map_cons, sumOf, ih]

theorem less_dot (n a p : V K) : V.dot n (a.less p) = V.dot n a - V.dot n p := by simp only [V.dot, V.less]; grind
/-- What lies on a face lies on the same hand as its corners. -/
theorem on_hand (n a b c x : V K) (k : K) (o : onFace a b c x) (ha : k < V.dot n a) (hb : k < V.dot n b) (hc : k < V.dot n c) : k < V.dot n x := by
  obtain ⟨s, t, u, hs, ht, hu, one, rfl⟩ := o
  rw [show V.dot n ⟨s*a.x + t*b.x + u*c.x, s*a.y + t*b.y + u*c.y, s*a.z + t*b.z + u*c.z⟩ = s * V.dot n a + t * V.dot n b + u * V.dot n c by simp only [V.dot]; grind]
  generalize V.dot n a = x at *; generalize V.dot n b = y at *; generalize V.dot n c = z at *
  have m1 := OrderedRing.mul_nonneg hs (show 0 ≤ x - k by grind); have m2 := OrderedRing.mul_nonneg ht (show 0 ≤ y - k by grind)
  have m3 := OrderedRing.mul_nonneg hu (show 0 ≤ z - k by grind)
  have e : s*x + t*y + u*z - k = s*(x - k) + t*(y - k) + u*(z - k) := by grind
  refine Classical.byContradiction fun g => ?_
  have z1 : s*(x - k) = 0 := by grind
  have z2 : t*(y - k) = 0 := by grind
  have z3 : u*(z - k) = 0 := by grind
  have none : ∀ v w : K, 0 < w → v * w = 0 → v = 0 := fun v w h1 h2 => by grind
  have := none s _ (by grind) z1; have := none t _ (by grind) z2; have := none u _ (by grind) z3
  have := OrderedRing.zero_lt_one (R := K); grind
/-- All that a ray has to pass: the corners of the faces, of the pieces, and of where these went, seen from `p`. -/
def placesOf (cut : List (Tri K × List (Tri K))) (go : V K → V K) (p : V K) : List (V K) :=
  let three (t : Tri K) := [t.1.less p, t.2.1.less p, t.2.2.less p]
  cut.flatMap fun f => three f.1 ++ f.2.flatMap fun t => three t ++ three (t.by go)
/-- No face comes within `e` of `p`: a plane parts it from all that is as near to `p` as that. -/
def Clear (e : K) (p : V K) (f : Tri K) : Prop :=
  ∃ n : V K, ∀ q, far2 p q ≤ e * e → ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n q < V.dot n x
/-- What moves by no more than `e` stays on its hand of a point that is further than `e` away. -/
theorem moved_hand (e : K) (go : V K → V K) (p n a b c : V K) (hn : ∀ q, far2 p q ≤ e*e → ∀ x ∈ [a, b, c], V.dot n q < V.dot n x)
    (x : V K) (hm : far2 x (go x) ≤ e * e) (o : onFace a b c x) : V.dot n p < V.dot n (go x) := by
  -- What moved is as good as `p` moved the other way.
  let q : V K := ⟨p.x + (x.x - (go x).x), p.y + (x.y - (go x).y), p.z + (x.z - (go x).z)⟩
  have near : far2 p q ≤ e * e := by
    rwa [show far2 p q = far2 x (go x) by simp only [far2, q]; grind]
  have k := on_hand n _ _ _ x (V.dot n q) o (hn q near _ (by simp)) (hn q near _ (by simp)) (hn q near _ (by simp))
  have : V.dot n q = V.dot n p + V.dot n x - V.dot n (go x) := by simp only [V.dot, q]; grind
  grind
/-- **Where the mesh has no triangle within reach, a ray counts the same over the skin that moved.** -/
theorem moved_same (faces : List (Tri K)) (cut : List (Tri K × List (Tri K))) (hc : Cut faces cut) (e : Tri K → K) (go : V K → V K) (hm : Moves e cut go)
    (p d : V K) (hd : d ≠ ⟨0, 0, 0⟩) (hp : Passes d (placesOf cut go p)) (hf : ∀ f ∈ faces, Clear (e f) p f) :
    countOf ((cut.flatMap Prod.snd).map (Tri.by go)) d p = countOf faces d p := by
  let less (g : V K → V K → Int) (a b : V K) : Int := g (a.less p) (b.less p)
  let gone (a b : V K) : Int := strip d (a.less p) (b.less p) ((go a).less p) ((go b).less p)
  let both (a b : V K) : Int := gone a b - gone b a
  have face : ∀ f ∈ cut, sumOf (fun t : Tri K => crosses d (t.1.less p) (t.2.1.less p) (t.2.2.less p)) f.2 = crosses d (f.1.1.less p) (f.1.2.1.less p) (f.1.2.2.less p)
      ∧ sumOf (fun t : Tri K => 2 * (crosses d ((go t.1).less p) ((go t.2.1).less p) ((go t.2.2).less p) - crosses d (t.1.less p) (t.2.1.less p) (t.2.2.less p))) f.2
        = - sumOf (round both) f.2 := by
    intro f hF
    obtain ⟨n, hn⟩ := hf f.1 (by rw [← hc.all]; exact List.mem_map.2 ⟨f, hF, rfl⟩)
    have self : far2 p p ≤ e f.1 * e f.1 := by have := square_nonneg (e f.1); simp only [far2]; grind
    have corner := hn p self
    -- Seen from `p` all of it is on one hand.
    let m : V K := ⟨-n.x, -n.y, -n.z⟩
    have dm : ∀ x : V K, V.dot m x = - V.dot n x := fun x => by simp only [V.dot, m]; grind
    have hand : ∀ x, V.dot n p < V.dot n x → V.dot m (x.less p) < 0 := fun x h => by rw [dm, less_dot]; grind
    have piece : ∀ t ∈ f.2, ∀ x ∈ [t.1, t.2.1, t.2.2], V.dot n p < V.dot n x ∧ V.dot n p < V.dot n (go x) := by
      intro t ht x hx
      have o := hc.on f hF t ht x hx
      refine ⟨on_hand n _ _ _ x _ o (corner _ (by simp)) (corner _ (by simp)) (corner _ (by simp)), moved_hand (e f.1) go p n _ _ _ hn x (hm f hF t ht x hx) o⟩
    let l : List (V K) := [f.1.1.less p, f.1.2.1.less p, f.1.2.2.less p] ++ f.2.flatMap fun t =>
      [t.1.less p, t.2.1.less p, t.2.2.less p] ++ [(go t.1).less p, (go t.2.1).less p, (go t.2.2).less p]
    have lh : ∀ a ∈ l, V.dot m a < 0 := by
      intro a ha
      rcases List.mem_append.1 ha with ha | ha
      · have : ∃ x ∈ [f.1.1, f.1.2.1, f.1.2.2], a = x.less p := by simpa using ha
        obtain ⟨x, hx, rfl⟩ := this; exact hand x (corner x hx)
      · obtain ⟨t, ht, ha⟩ := List.mem_flatMap.1 ha
        rcases List.mem_append.1 ha with ha | ha
        · have : ∃ x ∈ [t.1, t.2.1, t.2.2], a = x.less p := by simpa using ha
          obtain ⟨x, hx, rfl⟩ := this; exact hand x (piece t ht x hx).1
        · have : ∃ x ∈ [t.1, t.2.1, t.2.2], a = (go x).less p := by simpa using ha
          obtain ⟨x, hx, rfl⟩ := this; exact hand _ (piece t ht x hx).2
    have ls : ∀ a ∈ l, a ∈ placesOf cut go p := fun a ha => List.mem_flatMap.2 ⟨f, hF, ha⟩
    have lp : Passes d l := by
      intro x hx
      obtain ⟨a, ha, hx⟩ := List.mem_flatMap.1 hx; obtain ⟨b, hb, rfl⟩ := List.mem_map.1 hx
      exact hp _ (mem_planes _ (ls a ha) (ls b hb))
    have mz : m ≠ ⟨0, 0, 0⟩ := by
      intro z; have := lh (f.1.1.less p) (by simp [l]); rw [z] at this; simp only [V.dot] at this; grind
    obtain ⟨v, r, hv, hr, sides⟩ := two_rays m d l hd lh mz lp
    have li : ∀ t ∈ f.2, ∀ x ∈ [t.1, t.2.1, t.2.2], x.less p ∈ l ∧ (go x).less p ∈ l := by
      intro t ht x hx
      constructor <;> refine List.mem_append.2 (.inr (List.mem_flatMap.2 ⟨t, ht, ?_⟩))
      · refine List.mem_append.2 (.inl ?_); simp only [List.mem_cons, List.not_mem_nil, or_false] at hx ⊢; rcases hx with rfl | rfl | rfl <;> simp
      · refine List.mem_append.2 (.inr ?_); simp only [List.mem_cons, List.not_mem_nil, or_false] at hx ⊢; rcases hx with rfl | rfl | rfl <;> simp
    have fi : ∀ x ∈ [f.1.1, f.1.2.1, f.1.2.2], x.less p ∈ l := by
      intro x hx; refine List.mem_append.2 (.inl ?_); simp only [List.mem_cons, List.not_mem_nil, or_false] at hx ⊢; rcases hx with rfl | rfl | rfl <;> simp
    have one : ∀ a ∈ l, ∀ b ∈ l, ∀ c ∈ l, crosses d a b c = -(sweep d v a b + sweep d v b c + sweep d v c a) := fun a ha b hb c hc =>
      beside m d v r a b c (lh a ha) (lh b hb) (lh c hc) hv hr (sides a ha b hb) (sides b hb c hc) (sides c hc a ha)
    constructor
    · rw [one _ (fi _ (by simp)) _ (fi _ (by simp)) _ (fi _ (by simp))]
      rw [sumOf_same (h := fun t => - round (less (sweep d v)) t) f.2 fun t ht =>
        one _ (li t ht _ (by simp)).1 _ (li t ht _ (by simp)).1 _ (li t ht _ (by simp)).1]
      rw [sumOf_neg, hc.whole f hF (less (sweep d v)) (fun a b => sweep_flip ..) fun a b s h0 h1 => by
        have := sweep_between d v (a.less p) (b.less p) s h0 h1
        rwa [show V.between s (a.less p) (b.less p) = (V.between s a b).less p by simp only [V.between, V.less]; congr 1 <;> grind] at this]
      rfl
    · rw [← sumOf_neg]
      refine sumOf_same f.2 fun t ht => ?_
      have flips : ∀ x ∈ [t.1, t.2.1, t.2.2], ∀ y ∈ [t.1, t.2.1, t.2.2], gone y x = - gone x y := by
        intro x hx y hy
        have ix := li t ht x hx; have iy := li t ht y hy
        refine strip_flip m d v r _ _ _ _ (lh _ ix.1) (lh _ iy.1) (lh _ ix.2) (lh _ iy.2) hv hr fun a ha b hb => ?_
        simp only [List.mem_cons, List.not_mem_nil, or_false] at ha hb
        exact sides a (by rcases ha with rfl | rfl | rfl | rfl <;> simp only [ix, iy]) b (by rcases hb with rfl | rfl | rfl | rfl <;> simp only [ix, iy])
      have mf := moved_face m d v r (t.1.less p) (t.2.1.less p) (t.2.2.less p) ((go t.1).less p) ((go t.2.1).less p) ((go t.2.2).less p)
        (fun x hx => by
          simp only [List.mem_cons, List.not_mem_nil, or_false] at hx
          have i1 := li t ht t.1 (by simp); have i2 := li t ht t.2.1 (by simp); have i3 := li t ht t.2.2 (by simp)
          exact lh x (by rcases hx with rfl | rfl | rfl | rfl | rfl | rfl <;> simp only [i1, i2, i3])) hv hr
        (fun x hx y hy => by
          simp only [List.mem_cons, List.not_mem_nil, or_false] at hx hy
          have i1 := li t ht t.1 (by simp); have i2 := li t ht t.2.1 (by simp); have i3 := li t ht t.2.2 (by simp)
          exact sides x (by rcases hx with rfl | rfl | rfl | rfl | rfl | rfl <;> simp only [i1, i2, i3]) y (by rcases hy with rfl | rfl | rfl | rfl | rfl | rfl <;> simp only [i1, i2, i3]))
      have f1 := flips t.1 (by simp) t.2.1 (by simp); have f2 := flips t.2.1 (by simp) t.2.2 (by simp); have f3 := flips t.2.2 (by simp) t.1 (by simp)
      simp only [round, both] at *
      rw [mf, f1, f2, f3]; simp only [gone]; omega
  have closed := hc.closed both fun a b => by simp only [both]; omega
  rw [sumOf_flat] at closed
  have a1 : countOf faces d p = sumOf (fun f : Tri K × List (Tri K) => crosses d (f.1.1.less p) (f.1.2.1.less p) (f.1.2.2.less p)) cut := by
    rw [← hc.all]; unfold countOf; rw [sumOf_through]
  have a2 : countOf (cut.flatMap Prod.snd) d p = countOf faces d p := by
    rw [a1]; unfold countOf; rw [sumOf_flat]; exact sumOf_same cut fun f hf => (face f hf).1
  have a3 : 2 * (countOf ((cut.flatMap Prod.snd).map (Tri.by go)) d p - countOf (cut.flatMap Prod.snd) d p) = 0 := by
    have double : ∀ (g : Tri K → Int) (l : List (Tri K)), 2 * sumOf g l = sumOf (fun t => 2 * g t) l := by
      intro g l; induction l with
      | nil => rfl
      | cons a l ih => simp only [sumOf, ← ih]; omega
    unfold countOf
    rw [sumOf_through, ← sumOf_minus, double, sumOf_flat]
    simp only [Tri.by]
    rw [sumOf_same cut fun f hf => (face f hf).2, sumOf_neg]
    omega
  omega

/-! ## A mesh in ticks -/
def Mesh.tris (m : Mesh) : List (Tri K) := m.faces.map fun f => ((m.corner f.1).v, (m.corner f.2.1).v, (m.corner f.2.2).v)
theorem winds_tris (m : Mesh) (d p : V K) : m.winds d p = countOf m.tris d p := by unfold countOf Mesh.tris Mesh.winds; rw [sumOf_through]; rfl
omit [Number K] in
theorem whole_flat (l : List (Tri K)) : (l.map fun f => (f, [f])).flatMap Prod.snd = l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [List.map_cons, List.flatMap_cons, ih]; rfl
/-- A closed mesh is a cut of itself. -/
theorem whole_cut (m : Mesh) (h : m.closed = true) : Cut (K := K) m.tris (m.tris.map fun f => (f, [f])) where
  all := by rw [List.map_map]; exact List.map_id _
  on f hf t ht x hx := by
    obtain ⟨g, _, rfl⟩ := List.mem_map.1 hf
    rw [List.mem_singleton.1 ht] at hx
    have one := OrderedRing.zero_lt_one (R := K)
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hx
    rcases hx with rfl | rfl | rfl
    · exact ⟨1, 0, 0, by grind, by grind, by grind, by grind, by generalize g.1 = a; cases a; simp only; congr 1 <;> grind⟩
    · exact ⟨0, 1, 0, by grind, by grind, by grind, by grind, by generalize g.2.1 = a; cases a; simp only; congr 1 <;> grind⟩
    · exact ⟨0, 0, 1, by grind, by grind, by grind, by grind, by generalize g.2.2 = a; cases a; simp only; congr 1 <;> grind⟩
  whole f hf g _ _ := by obtain ⟨g, _, rfl⟩ := List.mem_map.1 hf; simp only [sumOf]; omega
  closed g t := by
    rw [whole_flat]; unfold Mesh.tris; rw [sumOf_through]
    have := closed_cancels m h (fun s => g (m.corner s.1).v (m.corner s.2).v) fun s => t _ _
    unfold Mesh.sides at this; rw [← sumOf_faces] at this; exact this
theorem small_step (u : V K) (e : K) (he : 0 < e) : ∃ s : K, 0 < s ∧ ∀ c, 0 < c → c < s → c*c*(u.x*u.x + u.y*u.y + u.z*u.z) ≤ e*e := by
  have u0 : 0 ≤ u.x*u.x + u.y*u.y + u.z*u.z := by have := square_nonneg u.x; have := square_nonneg u.y; have := square_nonneg u.z; grind
  generalize u.x*u.x + u.y*u.y + u.z*u.z = U at *
  have one := OrderedRing.zero_lt_one (R := K)
  have iv : 0 < (1 + U)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
  have ic : (1 + U)⁻¹ * (1 + U) = 1 := Field.inv_mul_cancel (by grind)
  generalize (1 + U)⁻¹ = v at *
  refine ⟨e * v, OrderedRing.mul_pos he iv, fun c h1 h2 => ?_⟩
  -- `c (1 + U) ≤ e`, and `c ≤ e`.
  have a1 := OrderedRing.mul_nonneg (show 0 ≤ e*v - c by grind) (show 0 ≤ 1 + U by grind)
  have a2 : c * (1 + U) ≤ e := by have : (e*v - c)*(1 + U) = e*(v*(1 + U)) - c*(1 + U) := by grind
                                  rw [this, ic] at a1; grind
  have a3 := OrderedRing.mul_nonneg (show 0 ≤ c by grind) u0
  have a4 : c ≤ e := by grind
  have a5 := OrderedRing.mul_nonneg (show 0 ≤ c by grind) (show 0 ≤ e - c*U by grind)
  have a6 := OrderedRing.mul_nonneg (show 0 ≤ e by grind) (show 0 ≤ e - c by grind)
  grind
theorem planes_free (m : Mesh) (q : V K) (h : ∀ f ∈ m.tris (K := K), ∃ n : V K, ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n q < V.dot n x) : ¬ m.skin q := by
  rintro ⟨f, hf, o⟩
  obtain ⟨n, k⟩ := h _ (List.mem_map.2 ⟨f, hf, rfl⟩)
  have z : ∀ a : P, a.from (⟨0, 0, 0⟩ : V K) = a.v := fun a => by simp only [P.from, P.v]; congr 1 <;> grind
  rw [z, z, z] at o
  have := on_hand n _ _ _ q _ o (k _ (by simp)) (k _ (by simp)) (k _ (by simp)); grind
/-- In a region that no triangle enters, a ray that passes everything counts what a fair one does, also from a place that lies in
line with a side. -/
theorem region_same (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R)
    (planes : ∀ f ∈ m.tris (K := K), ∃ n : V K, ∀ q, R q → ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n q < V.dot n x)
    (w g : V K) (hw : R w) (fw : m.fair g w) (e : K) (he : 0 < e) (p : V K) (hp : ∀ q, far2 p q ≤ e*e → R q) (l : List (V K)) :
    ∃ d : V K, d ≠ ⟨0, 0, 0⟩ ∧ Passes d l ∧ countOf m.tris d p = m.winds g w := by
  have free : ∀ q, R q → ¬ m.skin q := fun q hq => planes_free m q fun f hf => by
    obtain ⟨n, hn⟩ := planes f hf; exact ⟨n, hn q hq⟩
  let side (s : Edge) : V K := ((m.corner s.2).v : V K).less (m.corner s.1).v
  let axes : List (V K) := [⟨1, 0, 0⟩, ⟨0, 1, 0⟩, ⟨0, 0, 1⟩]
  have some_part : ∀ v : V K, v ≠ ⟨0, 0, 0⟩ → v.x ≠ 0 ∨ v.y ≠ 0 ∨ v.z ≠ 0 := fun v h =>
    Classical.byContradiction fun g => h (by
      have a : v.x = 0 := Classical.byContradiction fun k => g (.inl k)
      have b : v.y = 0 := Classical.byContradiction fun k => g (.inr (.inl k))
      have c : v.z = 0 := Classical.byContradiction fun k => g (.inr (.inr k))
      cases v; simp only at a b c; rw [a, b, c])
  -- A step along no side.
  obtain ⟨u, hu⟩ := some_way (m.sides.flatMap fun s => axes.map fun a => cross2 (side s) a)
  have across : ∀ s ∈ m.sides, side s ≠ ⟨0, 0, 0⟩ → cross2 u (side s) ≠ ⟨0, 0, 0⟩ := by
    intro s hs sn z
    have k : ∀ a ∈ axes, cross2 (side s) a = ⟨0, 0, 0⟩ := fun a ha => Classical.byContradiction fun g => by
      refine hu _ (List.mem_flatMap.2 ⟨s, hs, List.mem_map.2 ⟨a, ha, rfl⟩⟩) g ?_
      rw [show V.dot (cross2 (side s) a) u = V.dot (cross2 u (side s)) a by simp only [V.dot, cross2]; grind, z]; simp only [V.dot]; grind
    have k1 := k ⟨1, 0, 0⟩ (by simp [axes]); have k2 := k ⟨0, 1, 0⟩ (by simp [axes])
    simp only [cross2, V.mk.injEq] at k1 k2
    rcases some_part _ sn with h | h | h <;> grind
  -- No side has two ends in one place, for a fair ray passes them all.
  have long : ∀ s ∈ m.sides, side s ≠ ⟨0, 0, 0⟩ := by
    intro s hs z
    have same : ((m.corner s.1).from w) = ((m.corner s.2).from w) := by
      simp only [side, V.less, P.v, V.mk.injEq] at z; simp only [P.from]; congr 1 <;> grind
    obtain ⟨f, hf, hs⟩ := List.mem_flatMap.1 hs
    obtain ⟨k1, k2, k3, _⟩ := fw f hf
    have flat : ∀ a : V K, detV g a a = 0 := fun a => by simp only [detV]; grind
    simp only [sidesOf, List.mem_cons, List.not_mem_nil, or_false] at hs
    rcases hs with rfl | rfl | rfl
    · exact k1 (by rw [same]; exact flat _)
    · exact k2 (by rw [same]; exact flat _)
    · exact k3 (by rw [same]; exact flat _)
  -- A little along it no side is in line any more.
  have shift : ∀ (a : V K) (c : K), a.less (p.plus c u) = (a.less p).plus (-c) u := fun a c => by simp only [V.less, V.plus]; congr 1 <;> grind
  obtain ⟨s, hs, small⟩ := two_whiles (small_step u e he) (a_while m.sides (fun (s : Edge) (c : K) => cross2 (((m.corner s.1).v : V K).less (p.plus c u)) (((m.corner s.2).v : V K).less (p.plus c u)) ≠ ⟨0, 0, 0⟩) fun s hs => by
    have k := some_part _ (across s hs (long s hs))
    have eq : ∀ c : K, cross2 (((m.corner s.1).v : V K).less (p.plus c u)) (((m.corner s.2).v : V K).less (p.plus c u))
        = (cross2 (((m.corner s.1).v : V K).less p) (side s)).plus (-c) (cross2 u (side s)) := fun c => by
      simp only [cross2, V.less, V.plus, side]; congr 1 <;> grind
    rcases k with k | k | k
    · obtain ⟨n, hn, l⟩ := leaves (cross2 (((m.corner s.1).v : V K).less p) (side s)).x (-(cross2 u (side s)).x) (.inr (by grind))
      exact ⟨n, hn, fun c h1 h2 z => l c h1 h2 (by rw [eq] at z; have := congrArg V.x z; simp only [V.plus] at this; grind)⟩
    · obtain ⟨n, hn, l⟩ := leaves (cross2 (((m.corner s.1).v : V K).less p) (side s)).y (-(cross2 u (side s)).y) (.inr (by grind))
      exact ⟨n, hn, fun c h1 h2 z => l c h1 h2 (by rw [eq] at z; have := congrArg V.y z; simp only [V.plus] at this; grind)⟩
    · obtain ⟨n, hn, l⟩ := leaves (cross2 (((m.corner s.1).v : V K).less p) (side s)).z (-(cross2 u (side s)).z) (.inr (by grind))
      exact ⟨n, hn, fun c h1 h2 z => l c h1 h2 (by rw [eq] at z; have := congrArg V.z z; simp only [V.plus] at this; grind)⟩)
  have i := half_way s hs
  obtain ⟨near, apart⟩ := small _ i.1 i.2
  clear small i
  generalize s * (2 : K)⁻¹ = c at *
  -- To step from `p` is to move the mesh the other way.
  let go (x : V K) : V K := x.plus (-c) u
  have moves : ∀ x, far2 x (go x) ≤ e * e := fun x => by
    rw [show far2 x (go x) = c*c*(u.x*u.x + u.y*u.y + u.z*u.z) by simp only [far2, go, V.plus]; grind]; exact near
  have seen : ∀ a : V K, (go a).less p = a.less (p.plus c u) := fun a => by simp only [go, V.less, V.plus]; congr 1 <;> grind
  have hq : R (p.plus c u) := hp _ (by
    rw [show far2 p (p.plus c u) = c*c*(u.x*u.x + u.y*u.y + u.z*u.z) by simp only [far2, V.plus]; grind]; exact near)
  let cut := (m.tris (K := K)).map fun f => (f, [f])
  obtain ⟨d, hd⟩ := some_way (⟨1, 0, 0⟩ :: planesOf (l ++ placesOf cut go p))
  have one := OrderedRing.zero_lt_one (R := K)
  have dz : d ≠ ⟨0, 0, 0⟩ := fun z => hd _ List.mem_cons_self (by intro h; simp only [V.mk.injEq] at h; grind) (by rw [z]; simp only [V.dot]; grind)
  have more : ∀ k : List (V K), (∀ a ∈ k, a ∈ l ++ placesOf cut go p) → Passes d k := by
    intro k hk x hx
    obtain ⟨a, ha, hx⟩ := List.mem_flatMap.1 hx; obtain ⟨b, hb, rfl⟩ := List.mem_map.1 hx
    exact hd _ (List.mem_cons_of_mem _ (mem_planes _ (hk a ha) (hk b hb)))
  refine ⟨d, dz, more l fun a ha => List.mem_append.2 (.inl ha), ?_⟩
  have same := moved_same m.tris cut (whole_cut m h) (fun _ => e) go (fun _ _ _ _ x _ => moves x) p d dz (more _ fun a ha => List.mem_append.2 (.inr ha)) fun f hf => by
    obtain ⟨n, hn⟩ := planes f hf; exact ⟨n, fun q hq => hn q (hp q hq)⟩
  rw [← same, whole_flat, ← winds_all m h R o free w g hw fw (p.plus c u) d hq ?_, winds_tris]
  · unfold countOf; rw [sumOf_through]; simp only [Tri.by, seen]
  · refine fair_free m d _ (free _ hq) fun f hf => ?_
    have eq : ∀ a : P, a.from (p.plus c u) = (a.v : V K).less (p.plus c u) := fun a => rfl
    have pass : ∀ s ∈ sidesOf f, detV d ((m.corner s.1).from (p.plus c u)) ((m.corner s.2).from (p.plus c u)) ≠ 0 := by
      intro s hs
      have three : ∀ i ∈ [f.1, f.2.1, f.2.2], ((m.corner i).v : V K).less (p.plus c u) ∈ placesOf cut go p := by
        intro i hi
        refine List.mem_flatMap.2 ⟨_, List.mem_map.2 ⟨_, List.mem_map.2 ⟨f, hf, rfl⟩, rfl⟩, List.mem_append.2 (.inr (List.mem_flatMap.2 ⟨_, List.mem_singleton.2 rfl, List.mem_append.2 (.inr ?_)⟩))⟩
        simp only [Tri.by, seen]
        exact List.mem_map.2 ⟨i, hi, rfl⟩ |> fun k : _ ∈ [f.1, f.2.1, f.2.2].map (fun i => ((m.corner i).v : V K).less (p.plus c u)) => k
      have hm : ((m.corner s.1).v : V K).less (p.plus c u) ∈ placesOf cut go p ∧ ((m.corner s.2).v : V K).less (p.plus c u) ∈ placesOf cut go p := by
        simp only [sidesOf, List.mem_cons, List.not_mem_nil, or_false] at hs
        rcases hs with rfl | rfl | rfl <;> exact ⟨three _ (by simp), three _ (by simp)⟩
      rw [eq, eq, det_cross]
      have mine : s ∈ m.sides := List.mem_flatMap.2 ⟨f, hf, hs⟩
      have all : Passes d (placesOf cut go p) := more _ fun a ha => List.mem_append.2 (.inr ha)
      exact all _ (mem_planes _ hm.1 hm.2) (apart s mine)
    exact ⟨pass (f.1, f.2.1) (by simp [sidesOf]), pass (f.2.1, f.2.2) (by simp [sidesOf]), pass (f.2.2, f.1) (by simp [sidesOf])⟩

/-! ## The exact solid -/
/-- Where the corners of the pieces went, seen from `p`. -/
def goneOf (cut : List (Tri K × List (Tri K))) (go : V K → V K) (p : V K) : List (V K) :=
  ((cut.flatMap Prod.snd).map (Tri.by go)).flatMap fun t => [t.1.less p, t.2.1.less p, t.2.2.less p]
/-- **A solid stands by a mesh**: its skin is that of the mesh, cut as finely as one likes, with each face moved by no more than `e` of it.
So for each point that no triangle comes near, there is such a cut by which rays tell whether the point is of the solid. -/
def Stands (S : V K → Prop) (m : Mesh) (e : Tri K → K) : Prop := ∀ p, (∀ f ∈ m.tris, Clear (e f) p f) → ∃ cut go, Cut m.tris cut ∧ Moves e cut go ∧
  ∀ d, d ≠ ⟨0, 0, 0⟩ → Passes d (goneOf cut go p) → (S p ↔ 0 < countOf ((cut.flatMap Prod.snd).map (Tri.by go)) d p)
/-- **In a region that no triangle enters, mesh and solid agree** on every point that lies `e` within it. -/
theorem stands_same (S : V K → Prop) (m : Mesh) (far : Tri K → K) (e : K) (he : 0 < e) (all : ∀ f ∈ m.tris, far f * far f ≤ e * e) (st : Stands S m far) (h : m.closed = true) (R : V K → Prop) (o : Open R)
    (planes : ∀ f ∈ m.tris (K := K), ∃ n : V K, ∀ q, R q → ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n q < V.dot n x)
    (w g : V K) (hw : R w) (fw : m.fair g w) (p : V K) (hp : ∀ q, far2 p q ≤ e*e → R q) : S p ↔ 0 < m.winds g w := by
  have clear : ∀ f ∈ m.tris, Clear (far f) p f := fun f hf => by
    obtain ⟨n, hn⟩ := planes f hf; exact ⟨n, fun q hq => hn q (hp q (by have := all f hf; grind))⟩
  obtain ⟨cut, go, hc, hm, tell⟩ := st p clear
  obtain ⟨d, dz, pass, same⟩ := region_same m h R o planes w g hw fw e he p hp (goneOf cut go p ++ placesOf cut go p)
  have less : ∀ k : List (V K), (∀ a ∈ k, a ∈ goneOf cut go p ++ placesOf cut go p) → Passes d k := by
    intro k hk x hx
    obtain ⟨a, ha, hx⟩ := List.mem_flatMap.1 hx; obtain ⟨b, hb, rfl⟩ := List.mem_map.1 hx
    exact pass _ (mem_planes _ (hk a ha) (hk b hb))
  rw [tell d dz (less _ fun a ha => List.mem_append.2 (.inl ha)),
    moved_same m.tris cut hc far go hm p d dz (less _ fun a ha => List.mem_append.2 (.inr ha)) clear, same]

/-! ## Which solids stand by a mesh -/
/-- Finitely many planes that keep triangles off a point keep them off all that lies close to it. -/
theorem room_round (l : List (Tri K)) (p : V K) (h : ∀ f ∈ l, ∃ n : V K, ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n p < V.dot n x) :
    ∃ R : V K → Prop, Open R ∧ R p ∧ ∀ f ∈ l, ∃ n : V K, ∀ q, R q → ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n q < V.dot n x := by
  induction l with
  | nil => exact ⟨fun _ => True, ⟨fun _ _ _ _ _ _ _ => trivial, fun _ _ _ => ⟨1, OrderedRing.zero_lt_one, fun _ _ _ => trivial⟩⟩, trivial, fun _ h => absurd h List.not_mem_nil⟩
  | cons f l ih =>
    obtain ⟨R, o, hp, k⟩ := ih fun f hf => h f (List.mem_cons_of_mem _ hf)
    obtain ⟨n, hn⟩ := h f List.mem_cons_self
    let i : V K := ⟨-n.x, -n.y, -n.z⟩
    have hi : ∀ a : V K, V.dot i a = - V.dot n a := fun a => by simp only [V.dot, i]; grind
    refine ⟨fun q => R q ∧ (-(V.dot n f.1) < V.dot i q ∧ -(V.dot n f.2.1) < V.dot i q) ∧ -(V.dot n f.2.2) < V.dot i q,
      o.both (((half_open _ _).both (half_open _ _)).both (half_open _ _)), ⟨hp, ⟨?_, ?_⟩, ?_⟩, fun g hg => ?_⟩
    · have := hn f.1 (by simp); rw [hi]; grind
    · have := hn f.2.1 (by simp); rw [hi]; grind
    · have := hn f.2.2 (by simp); rw [hi]; grind
    rcases List.mem_cons.1 hg with rfl | hg
    · refine ⟨n, fun q hq x hx => ?_⟩
      obtain ⟨_, ⟨a, b⟩, c⟩ := hq; rw [hi] at a b c
      simp only [List.mem_cons, List.not_mem_nil, or_false] at hx
      rcases hx with rfl | rfl | rfl <;> grind
    · obtain ⟨n, hn⟩ := k g hg; exact ⟨n, fun q hq => hn q hq.1⟩
/-- And so no triangle comes within some distance. -/
theorem clear_round (f : Tri K) (p n : V K) (h : ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n p < V.dot n x) : ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → Clear e p f := by
  have one := OrderedRing.zero_lt_one (R := K)
  have per : ∀ x ∈ [f.1, f.2.1, f.2.2], ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → ∀ q, far2 p q ≤ e*e → V.dot n q < V.dot n x := by
    intro x hx
    have g : 0 < V.dot n x - V.dot n p := by have := h x hx; grind
    have N0 : 0 ≤ V.dot n n := by have := square_nonneg n.x; have := square_nonneg n.y; have := square_nonneg n.z; simp only [V.dot]; grind
    have iv : 0 < (1 + V.dot n n)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
    have ic : (1 + V.dot n n)⁻¹ * (1 + V.dot n n) = 1 := Field.inv_mul_cancel (by grind)
    refine ⟨(V.dot n x - V.dot n p) * (1 + V.dot n n)⁻¹, OrderedRing.mul_pos g iv, fun e e0 e1 q hq => ?_⟩
    have cs : (V.dot n q - V.dot n p) * (V.dot n q - V.dot n p) ≤ V.dot n n * far2 p q := by
      have h1 := square_nonneg (n.x*(q.y - p.y) - n.y*(q.x - p.x)); have h2 := square_nonneg (n.y*(q.z - p.z) - n.z*(q.y - p.y)); have h3 := square_nonneg (n.z*(q.x - p.x) - n.x*(q.z - p.z))
      simp only [V.dot, far2]; grind
    have b1 := OrderedRing.mul_nonneg N0 (show 0 ≤ e*e - far2 p q by grind)
    -- `e (1 + N) < g`, so `N e² ≤ (1 + N)² e² < g²`.
    have b2 : e * (1 + V.dot n n) < V.dot n x - V.dot n p := by
      have := OrderedRing.mul_pos (show 0 < (V.dot n x - V.dot n p) * (1 + V.dot n n)⁻¹ - e by grind) (show 0 < 1 + V.dot n n by grind)
      have k : ((V.dot n x - V.dot n p) * (1 + V.dot n n)⁻¹ - e) * (1 + V.dot n n) = (V.dot n x - V.dot n p) * ((1 + V.dot n n)⁻¹ * (1 + V.dot n n)) - e * (1 + V.dot n n) := by grind
      rw [k, ic] at this; grind
    generalize V.dot n n = N at *; generalize far2 p q = D at *; generalize V.dot n p = P at *; generalize V.dot n q = Q at *; generalize V.dot n x = X at *
    have b3 := OrderedRing.mul_nonneg N0 (square_nonneg e); have b4 := OrderedRing.mul_nonneg (OrderedRing.mul_nonneg N0 N0) (square_nonneg e); have b5 := square_nonneg e
    have b6 : Q - P ≤ e * (1 + N) := le_of_sq_le (OrderedRing.mul_nonneg (by grind) (by grind)) (by grind)
    grind
  obtain ⟨s, hs, k⟩ := a_while [f.1, f.2.1, f.2.2] (fun x e => ∀ q, far2 p q ≤ e*e → V.dot n q < V.dot n x) per
  exact ⟨s, hs, fun e h0 h1 => ⟨n, fun q hq x hx => k e h0 h1 x hx q hq⟩⟩
theorem cross_flip (a b : V K) (h : cross2 a b = ⟨0, 0, 0⟩) : cross2 b a = ⟨0, 0, 0⟩ := by
  simp only [cross2, V.mk.injEq] at h ⊢; grind
theorem in_line (a b c : V K) (ha : a ≠ ⟨0, 0, 0⟩) (h1 : cross2 a b = ⟨0, 0, 0⟩) (h2 : cross2 a c = ⟨0, 0, 0⟩) : cross2 b c = ⟨0, 0, 0⟩ := by
  have p : a.x ≠ 0 ∨ a.y ≠ 0 ∨ a.z ≠ 0 := Classical.byContradiction fun g => ha (by
    have x : a.x = 0 := Classical.byContradiction fun k => g (.inl k)
    have y : a.y = 0 := Classical.byContradiction fun k => g (.inr (.inl k))
    have z : a.z = 0 := Classical.byContradiction fun k => g (.inr (.inr k))
    cases a; simp only at x y z; rw [x, y, z])
  simp only [cross2, V.mk.injEq] at h1 h2 ⊢
  obtain ⟨a1, a2, a3⟩ := h1; obtain ⟨b1, b2, b3⟩ := h2
  have by1 : ∀ k v : K, k ≠ 0 → k * v = 0 → v = 0 := fun k v h1 h2 => by grind
  rcases p with k | k | k <;> refine ⟨by1 _ _ k ?_, by1 _ _ k ?_, by1 _ _ k ?_⟩ <;> grind
/-- No triangle of the mesh is a line or a point. -/
def Mesh.wide (m : Mesh) (K : Type) [Number K] : Prop := ∀ f ∈ m.tris (K := K), cross2 (f.2.1.less f.1) (f.2.2.less f.1) ≠ ⟨0, 0, 0⟩
/-- Corners seen from `p`. -/
def seenOf (l : List (Tri K)) (p : V K) : List (V K) := l.flatMap fun t => [t.1.less p, t.2.1.less p, t.2.2.less p]
/-- **Off its triangles every ray tells whether a point is of the solid**, also a ray that is not fair, if it only passes every plane
through the point and two corners that is one. -/
theorem ray_tells (m : Mesh) (h : m.closed = true) (wide : m.wide K) (p : V K)
    (planes : ∀ f ∈ m.tris (K := K), ∃ n : V K, ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n p < V.dot n x)
    (d : V K) (dz : d ≠ ⟨0, 0, 0⟩) (pass : Passes d (seenOf m.tris p)) : m.solid p ↔ 0 < countOf m.tris d p := by
  obtain ⟨R, o, hp, off⟩ := room_round m.tris p planes
  have free : ∀ q, R q → ¬ m.skin q := fun q hq => planes_free m q fun f hf => by
    obtain ⟨n, hn⟩ := off f hf; exact ⟨n, hn q hq⟩
  obtain ⟨e0, he0, clear⟩ := a_while m.tris (fun f e => Clear e p f) fun f hf => by
    obtain ⟨n, hn⟩ := planes f hf; exact clear_round f p n hn
  have ie := half_way e0 he0
  have clear := clear _ ie.1 ie.2
  generalize e0 * (2 : K)⁻¹ = e at *
  have he := ie.1
  let L := seenOf m.tris p
  have inL : ∀ f ∈ m.tris, ∀ x ∈ [f.1, f.2.1, f.2.2], x.less p ∈ L := fun f hf x hx => List.mem_flatMap.2 ⟨f, hf, by
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hx ⊢; rcases hx with rfl | rfl | rfl <;> simp⟩
  have pairs : ∀ A ∈ L, ∀ B ∈ L, detV d A B = 0 → cross2 A B = ⟨0, 0, 0⟩ := fun A ha B hb z =>
    Classical.byContradiction fun g => pass _ (mem_planes L ha hb) g (by rw [← det_cross]; exact z)
  -- No corner lies along the ray.
  have along : ∀ A ∈ L, A ≠ ⟨0, 0, 0⟩ ∧ cross2 d A ≠ ⟨0, 0, 0⟩ := by
    intro A hA
    obtain ⟨f, hf, hA⟩ := List.mem_flatMap.1 hA
    have hA : ∃ x ∈ [f.1, f.2.1, f.2.2], A = x.less p := by simpa using hA
    obtain ⟨x, hx, rfl⟩ := hA
    have nz : x.less p ≠ ⟨0, 0, 0⟩ := by
      intro z; obtain ⟨n, hn⟩ := planes f hf
      have := hn x hx; have k := less_dot n x p; rw [z] at k; simp only [V.dot] at this k; grind
    refine ⟨nz, fun z => wide f hf ?_⟩
    have all : ∀ y ∈ [f.1, f.2.1, f.2.2], cross2 (x.less p) (y.less p) = ⟨0, 0, 0⟩ := fun y hy =>
      pairs _ (inL f hf x hx) _ (inL f hf y hy) (by
        rw [show detV d (x.less p) (y.less p) = V.dot (cross2 d (x.less p)) (y.less p) by simp only [detV, V.dot, cross2]; grind, z]; simp only [V.dot]; grind)
    have a1 := all f.1 (by simp); have a2 := all f.2.1 (by simp); have a3 := all f.2.2 (by simp)
    have c1 := in_line _ _ _ nz a1 a2; have c2 := in_line _ _ _ nz a2 a3; have c3 := in_line _ _ _ nz a3 a1
    simp only [cross2, V.less, V.mk.injEq] at c1 c2 c3 ⊢; grind
  have part : ∀ A ∈ L, ∀ B ∈ L, A ≠ B → detV d A B ≠ 0 ∨ cross2 (B.less A) d ≠ ⟨0, 0, 0⟩ := by
    intro A hA B hB ne
    refine Classical.byContradiction fun g => ?_
    have z : detV d A B = 0 := Classical.byContradiction fun k => g (.inl k)
    have s : cross2 (B.less A) d = ⟨0, 0, 0⟩ := Classical.byContradiction fun k => g (.inr k)
    have t := pairs A hA B hB z
    have sn : B.less A ≠ ⟨0, 0, 0⟩ := fun z => ne (by simp only [V.less, V.mk.injEq] at z; cases A; cases B; simp only at z; congr 1 <;> grind)
    have t : cross2 (B.less A) A = ⟨0, 0, 0⟩ := by simp only [cross2, V.less, V.mk.injEq] at t ⊢; grind
    exact (along A hA).2 (in_line _ _ _ sn s t)
  -- So a small step off is seen the same, and from there the ray is fair.
  obtain ⟨u, hu⟩ := some_way (L.map (cross2 d) ++ L.flatMap fun A => L.map fun B => cross2 (B.less A) d)
  have u1 : ∀ A ∈ L, detV d A u ≠ 0 := fun A hA => by
    have := hu _ (List.mem_append.2 (.inl (List.mem_map.2 ⟨A, hA, rfl⟩))) (along A hA).2
    rwa [show detV d A u = V.dot (cross2 d A) u by simp only [detV, V.dot, cross2]; grind]
  have u2 : ∀ A ∈ L, ∀ B ∈ L, cross2 (B.less A) d ≠ ⟨0, 0, 0⟩ → detV d u (B.less A) ≠ 0 := fun A hA B hB n => by
    have := hu _ (List.mem_append.2 (.inr (List.mem_flatMap.2 ⟨A, hA, List.mem_map.2 ⟨B, hB, rfl⟩⟩))) n
    rwa [show detV d u (B.less A) = V.dot (cross2 (B.less A) d) u by simp only [detV, V.dot, cross2]; grind]
  obtain ⟨s, hs, small⟩ := two_whiles (two_whiles (small_step u e he) (o.round p u hp)) (a_while (L.flatMap fun A => L.map fun B => (A, B))
    (fun (t : V K × V K) (c : K) => (t.1 ≠ t.2 → detV d (t.1.plus (-c) u) (t.2.plus (-c) u) ≠ 0) ∧ detV d t.1 (t.2.plus (-c) u) ≠ 0) fun t ht => by
      obtain ⟨A, hA, ht⟩ := List.mem_flatMap.1 ht; obtain ⟨B, hB, rfl⟩ := List.mem_map.1 ht
      refine two_whiles ?_ ?_
      · by_cases same : A = B
        · exact ⟨1, OrderedRing.zero_lt_one, fun _ _ _ n => absurd same n⟩
        have k : detV d A B ≠ 0 ∨ -(detV d u (B.less A)) ≠ 0 := (part A hA B hB same).imp id fun n z => u2 A hA B hB n (by grind)
        obtain ⟨s, hs, f⟩ := leaves _ _ k
        exact ⟨s, hs, fun c h1 h2 _ => by
          rw [show detV d (A.plus (-c) u) (B.plus (-c) u) = detV d A B + c * -(detV d u (B.less A)) by simp only [detV, V.plus, V.less]; grind]; exact f c h1 h2⟩
      · obtain ⟨s, hs, f⟩ := leaves (detV d A B) (-(detV d A u)) (.inr fun z => u1 A hA (by grind))
        exact ⟨s, hs, fun c h1 h2 => by
          rw [show detV d A (B.plus (-c) u) = detV d A B + c * -(detV d A u) by simp only [detV, V.plus]; grind]; exact f c h1 h2⟩)
  have i := half_way s hs
  obtain ⟨⟨near, hq⟩, apart⟩ := small _ i.1 i.2
  clear small i
  generalize s * (2 : K)⁻¹ = c at *
  have apart : ∀ A ∈ L, ∀ B ∈ L, (A ≠ B → detV d (A.plus (-c) u) (B.plus (-c) u) ≠ 0) ∧ detV d A (B.plus (-c) u) ≠ 0 := fun A hA B hB =>
    apart (A, B) (List.mem_flatMap.2 ⟨A, hA, List.mem_map.2 ⟨B, hB, rfl⟩⟩)
  let go (x : V K) : V K := x.plus (-c) u
  have moves : ∀ x, far2 x (go x) ≤ e * e := fun x => by
    rw [show far2 x (go x) = c*c*(u.x*u.x + u.y*u.y + u.z*u.z) by simp only [far2, go, V.plus]; grind]; exact near
  have moved : ∀ a : V K, (go a).less p = (a.less p).plus (-c) u := fun a => by simp only [go, V.less, V.plus]; congr 1 <;> grind
  have shift : ∀ a : V K, (go a).less p = a.less (p.plus c u) := fun a => by simp only [go, V.less, V.plus]; congr 1 <;> grind
  let cut := (m.tris (K := K)).map fun f => (f, [f])
  have places : ∀ x ∈ placesOf cut go p, ∃ A ∈ L, x = A ∨ x = A.plus (-c) u := by
    intro x hx
    obtain ⟨g, hg, hx⟩ := List.mem_flatMap.1 hx
    obtain ⟨f, hf, rfl⟩ := List.mem_map.1 hg
    have k : ∃ y ∈ [f.1, f.2.1, f.2.2], x = y.less p ∨ x = (go y).less p := by
      simp only [List.flatMap_cons, List.flatMap_nil, Tri.by, List.mem_cons, List.mem_append, List.not_mem_nil, or_false] at hx
      rcases hx with (h | h | h) | (h | h | h) | (h | h | h) <;> subst h
      · exact ⟨f.1, by simp, .inl rfl⟩
      · exact ⟨f.2.1, by simp, .inl rfl⟩
      · exact ⟨f.2.2, by simp, .inl rfl⟩
      · exact ⟨f.1, by simp, .inl rfl⟩
      · exact ⟨f.2.1, by simp, .inl rfl⟩
      · exact ⟨f.2.2, by simp, .inl rfl⟩
      · exact ⟨f.1, by simp, .inr rfl⟩
      · exact ⟨f.2.1, by simp, .inr rfl⟩
      · exact ⟨f.2.2, by simp, .inr rfl⟩
    obtain ⟨y, hy, k⟩ := k
    exact ⟨y.less p, inL f hf y hy, k.imp id fun k => k.trans (moved y)⟩
  have pass2 : Passes d (placesOf cut go p) := by
    intro x hx n
    obtain ⟨a, ha, hx⟩ := List.mem_flatMap.1 hx; obtain ⟨b, hb, rfl⟩ := List.mem_map.1 hx
    rw [← det_cross]
    obtain ⟨A, hA, ka⟩ := places a ha; obtain ⟨B, hB, kb⟩ := places b hb
    have turn : ∀ x y : V K, detV d x y = -(detV d y x) := fun x y => by simp only [detV]; grind
    rcases ka with rfl | rfl <;> rcases kb with rfl | rfl
    · exact fun z => n (pairs _ hA _ hB z)
    · exact (apart _ hA _ hB).2
    · intro z; rw [turn] at z; exact (apart _ hB _ hA).2 (by grind)
    · by_cases same : A = B
      · refine absurd ?_ n; rw [same]; simp only [cross2, V.mk.injEq]; grind
      · exact (apart _ hA _ hB).1 same
  have same := moved_same m.tris cut (whole_cut m h) (fun _ => e) go (fun _ _ _ _ x _ => moves x) p d dz pass2 clear
  have fair : m.fair d (p.plus c u) := by
    refine fair_free m d _ (free _ hq) fun f hf => ?_
    have hf : ((m.corner f.1).v, (m.corner f.2.1).v, (m.corner f.2.2).v) ∈ m.tris (K := K) := List.mem_map.2 ⟨f, hf, rfl⟩
    have w := wide _ hf
    have differ : ∀ x y : V K, x ≠ y → x.less p ≠ y.less p := fun x y n z => n (by simp only [V.less, V.mk.injEq] at z; cases x; cases y; simp only at z; congr 1 <;> grind)
    have see : ∀ a b : P, detV d (a.from (p.plus c u)) (b.from (p.plus c u)) = detV d (((a.v : V K).less p).plus (-c) u) (((b.v : V K).less p).plus (-c) u) := fun a b => by
      rw [← moved, ← moved, shift, shift]; rfl
    have i1 := inL _ hf _ (List.mem_cons_self); have i2 := inL _ hf _ (List.mem_cons_of_mem _ List.mem_cons_self); have i3 := inL _ hf _ (List.mem_cons_of_mem _ (List.mem_cons_of_mem _ List.mem_cons_self))
    refine ⟨?_, ?_, ?_⟩ <;> rw [see]
    · exact (apart _ i1 _ i2).1 (differ _ _ fun z => w (by simp only at z ⊢; rw [z]; simp only [cross2, V.less, V.mk.injEq]; grind))
    · exact (apart _ i2 _ i3).1 (differ _ _ fun z => w (by simp only at z ⊢; rw [z]; simp only [cross2, V.less, V.mk.injEq]; grind))
    · exact (apart _ i3 _ i1).1 (differ _ _ fun z => w (by simp only at z ⊢; rw [z]; simp only [cross2, V.less, V.mk.injEq]; grind))
  have count : m.winds d (p.plus c u) = countOf m.tris d p := by
    rw [← same, whole_flat, winds_tris]; unfold countOf; rw [sumOf_through]; simp only [Tri.by, shift]
  constructor
  · intro solid
    refine Classical.byContradiction fun n => air m h R o free (p.plus c u) d hq fair (by omega) p hp solid
  · intro n
    exact full m h R o free (p.plus c u) d hq fair (by omega) p hp
/-- **A mesh stands by another** when it is the other cut finer, with corners moved no further than each face may. So an exact solid
does that is ever better met by such meshes. -/
theorem mesh_stands (m n : Mesh) (hn : n.closed = true) (wide : n.wide K) (e : Tri K → K) (cut : List (Tri K × List (Tri K))) (go : V K → V K)
    (hc : Cut m.tris cut) (hm : Moves e cut go) (same : n.tris = (cut.flatMap Prod.snd).map (Tri.by go)) : Stands n.solid m e := by
  intro p clear
  refine ⟨cut, go, hc, hm, fun d dz pass => ?_⟩
  rw [← same]
  refine ray_tells n hn wide p (fun f hf => ?_) d dz ?_
  · rw [same] at hf
    obtain ⟨t, ht, rfl⟩ := List.mem_map.1 hf
    obtain ⟨g, hg, ht⟩ := List.mem_flatMap.1 ht
    obtain ⟨v, hv⟩ := clear g.1 (by rw [← hc.all]; exact List.mem_map.2 ⟨g, hg, rfl⟩)
    exact ⟨v, fun x hx => by
      have hx : ∃ y ∈ [t.1, t.2.1, t.2.2], x = go y := by simpa [Tri.by] using hx
      obtain ⟨y, hy, rfl⟩ := hx
      exact moved_hand (e g.1) go p v _ _ _ hv y (hm g hg t ht y hy) (hc.on g hg t ht y hy)⟩
  · rw [show seenOf n.tris p = goneOf cut go p by unfold goneOf; rw [← same]; rfl]; exact pass
/-- A mesh stands by itself. -/
theorem mesh_self (m : Mesh) (h : m.closed = true) (wide : m.wide K) (e : Tri K → K) : Stands (K := K) m.solid m e := by
  refine mesh_stands m m h wide e _ id (whole_cut m h) (fun f _ _ _ x _ => ?_) ?_
  · have := square_nonneg (e f.1); simp only [far2, id]; grind
  · rw [whole_flat]; exact (List.map_id _).symm
/-- **At every point that no triangle comes near, mesh and exact solid agree.** How near is a matter of each face: a flat one moves
nowhere, so by it they agree right up to it. -/
theorem agree (S : V K → Prop) (m : Mesh) (far : Tri K → K) (st : Stands S m far) (h : m.closed = true) (wide : m.wide K) (p : V K)
    (clear : ∀ f ∈ m.tris, Clear (far f) p f) : S p ↔ m.solid p := by
  obtain ⟨cut, go, hc, hm, tell⟩ := st p clear
  obtain ⟨d, hd⟩ := some_way (⟨1, 0, 0⟩ :: planesOf (goneOf cut go p ++ placesOf cut go p ++ seenOf m.tris p))
  have one := OrderedRing.zero_lt_one (R := K)
  have dz : d ≠ ⟨0, 0, 0⟩ := fun z => hd _ List.mem_cons_self (by intro h; simp only [V.mk.injEq] at h; grind) (by rw [z]; simp only [V.dot]; grind)
  have less : ∀ k : List (V K), (∀ a ∈ k, a ∈ goneOf cut go p ++ placesOf cut go p ++ seenOf m.tris p) → Passes d k := by
    intro k hk x hx
    obtain ⟨a, ha, hx⟩ := List.mem_flatMap.1 hx; obtain ⟨b, hb, rfl⟩ := List.mem_map.1 hx
    exact hd _ (List.mem_cons_of_mem _ (mem_planes _ (hk a ha) (hk b hb)))
  rw [tell d dz (less _ fun a ha => List.mem_append.2 (.inl (List.mem_append.2 (.inl ha)))),
    moved_same m.tris cut hc far go hm p d dz (less _ fun a ha => List.mem_append.2 (.inl (List.mem_append.2 (.inr ha)))) clear]
  refine (ray_tells m h wide p (fun f hf => ?_) d dz (less _ fun a ha => List.mem_append.2 (.inr ha))).symm
  obtain ⟨n, hn⟩ := clear f hf
  exact ⟨n, hn p (by have := square_nonneg (far f); simp only [far2]; grind)⟩
end Geo

#print axioms Geo.stays_over
#print axioms Geo.half_open
#print axioms Geo.in_front
#print axioms Geo.sweepSg_between
#print axioms Geo.up_iff
#print axioms Geo.sg_scale
#print axioms Geo.sweep_self
#print axioms Geo.sweep_between
#print axioms Geo.end_on
#print axioms Geo.crosses_round
#print axioms Geo.beside
#print axioms Geo.strip_is
#print axioms Geo.strip_flip
#print axioms Geo.moved_face
#print axioms Geo.dot_plus
#print axioms Geo.dot_self_ne
#print axioms Geo.some_way
#print axioms Geo.some_ray
#print axioms Geo.det_cross
#print axioms Geo.one_line
#print axioms Geo.mem_planes
#print axioms Geo.two_rays
#print axioms Geo.sumOf_same
#print axioms Geo.sumOf_minus
#print axioms Geo.sumOf_neg
#print axioms Geo.sumOf_flat
#print axioms Geo.sumOf_through
#print axioms Geo.less_dot
#print axioms Geo.on_hand
#print axioms Geo.moved_hand
#print axioms Geo.moved_same
#print axioms Geo.winds_tris
#print axioms Geo.whole_flat
#print axioms Geo.whole_cut
#print axioms Geo.small_step
#print axioms Geo.planes_free
#print axioms Geo.region_same
#print axioms Geo.stands_same
#print axioms Geo.room_round
#print axioms Geo.clear_round
#print axioms Geo.cross_flip
#print axioms Geo.in_line
#print axioms Geo.ray_tells
#print axioms Geo.mesh_stands
#print axioms Geo.mesh_self
#print axioms Geo.agree
