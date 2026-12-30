import RealInside
import Moved
import Around
/-! The volume of an exact solid lies between two numbers that are worked out from its mesh. Where they differ, a triangle is near, and the
space near a triangle is hardly more than its area on either side. -/
namespace Geo
open MeasureTheory Set

/-! ## The space between three pairs of planes -/
def crossV (a b : V ℝ) : V ℝ := ⟨a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x⟩
def rows (a b c : V ℝ) : Matrix (Fin 3) (Fin 3) ℝ := !![a.x, a.y, a.z; b.x, b.y, b.z; c.x, c.y, c.z]
theorem rows_apply (a b c : V ℝ) (p : Fin 3 → ℝ) : (rows a b c).toLin' p = ![V.dot a (pt p), V.dot b (pt p), V.dot c (pt p)] := by
  ext i; fin_cases i <;> simp [rows, Matrix.toLin'_apply, Matrix.mulVec, dotProduct, Fin.sum_univ_three, V.dot, pt]
theorem between_volume (a b c : V ℝ) (d : detV a b c ≠ 0) (lo t : Fin 3 → ℝ) :
    MeasureTheory.volume ((rows a b c).toLin' ⁻¹' Icc lo (lo + t)) = ENNReal.ofReal |(detV a b c)⁻¹| * ∏ i, ENNReal.ofReal (t i) := by
  have e : LinearMap.det (rows a b c).toLin' = detV a b c := by rw [LinearMap.det_toLin', Matrix.det_fin_three]; simp [rows, detV]; ring
  rw [Measure.addHaar_preimage_linearMap _ (by rw [e]; exact d), e, Real.volume_Icc_pi]
  simp

/-! ## The space near a triangle -/
theorem dot_step (n q p : V ℝ) (L e : ℝ) (hL : 0 ≤ L) (he : 0 ≤ e) (hn : V.dot n n ≤ L * L) (h : far2 p q ≤ e * e) : V.dot n q ≤ V.dot n p + L * e := by
  have c : (V.dot n q - V.dot n p) ^ 2 ≤ (L * e) ^ 2 := by
    have s1 := sq_nonneg (n.x*(q.y - p.y) - n.y*(q.x - p.x)); have s2 := sq_nonneg (n.y*(q.z - p.z) - n.z*(q.y - p.y)); have s3 := sq_nonneg (n.z*(q.x - p.x) - n.x*(q.z - p.z))
    have f0 : 0 ≤ far2 p q := by unfold far2; nlinarith [sq_nonneg (p.x - q.x), sq_nonneg (p.y - q.y), sq_nonneg (p.z - q.z)]
    have m := mul_le_mul hn h f0 (mul_nonneg hL hL)
    simp only [V.dot, far2] at *; nlinarith
  have := abs_le_of_sq_le_sq c (mul_nonneg hL he)
  linarith [(abs_le.1 this).2]
/-- A plane that leaves the point further than `e` behind it. -/
theorem clear_by (f : Tri ℝ) (p n : V ℝ) (L e k : ℝ) (hL : 0 ≤ L) (he : 0 ≤ e) (hn : V.dot n n ≤ L * L) (hk : ∀ x ∈ [f.1, f.2.1, f.2.2], k ≤ V.dot n x)
    (hp : V.dot n p + L * e < k) : Clear e p f :=
  ⟨n, fun q hq x hx => by have := dot_step n q p L e hL he hn hq; have := hk x hx; linarith⟩
noncomputable def longV (a : V ℝ) : ℝ := Real.sqrt (V.dot a a)
theorem longV_sq (a : V ℝ) : longV a * longV a = V.dot a a := Real.mul_self_sqrt (by simp only [V.dot]; nlinarith [sq_nonneg a.x, sq_nonneg a.y, sq_nonneg a.z])
/-- Twice the area of a triangle, and the way round it. -/
noncomputable def Tri.wide2 (f : Tri ℝ) : ℝ := longV (crossV (f.2.1.less f.1) (f.2.2.less f.1))
noncomputable def Tri.way (f : Tri ℝ) : ℝ := longV (f.2.1.less f.1) + longV (f.2.2.less f.2.1) + longV (f.1.less f.2.2)
/-- The space within `e` of a triangle takes up no more than this. -/
noncomputable def Tri.about (f : Tri ℝ) (e : ℝ) : ℝ := e * f.wide2 + 2 * e^2 * f.way + e^3 * f.way^2 / f.wide2
theorem about_volume (f : Tri ℝ) (e : ℝ) (he : 0 ≤ e) (w : cross2 (f.2.1.less f.1) (f.2.2.less f.1) ≠ ⟨0, 0, 0⟩) :
    MeasureTheory.volume {p : Fin 3 → ℝ | ¬ Clear e (pt p) f} ≤ ENNReal.ofReal (f.about e) := by
  obtain ⟨a, b, c⟩ := f
  simp only at w
  let u := b.less a; let v := c.less a; let s := c.less b
  let N := crossV u v
  let r1 := crossV v N; let r2 := crossV N u
  set g := longV N with hg
  have g2 : g * g = V.dot N N := longV_sq N
  have N0 : N ≠ ⟨0, 0, 0⟩ := w
  have g0 : 0 < g := by
    refine lt_of_le_of_ne (Real.sqrt_nonneg _) fun z => dot_self_ne N N0 ?_
    rw [← g2, ← z]; ring
  have lu := longV_sq u; have lv := longV_sq v; have ls := longV_sq s
  have u0 : 0 ≤ longV u := Real.sqrt_nonneg _; have v0 : 0 ≤ longV v := Real.sqrt_nonneg _; have s0 : 0 ≤ longV s := Real.sqrt_nonneg _
  let α := e * (longV v * g); let β := e * (longV u * g); let γ := e * (longV s * g)
  have α0 : 0 ≤ α := by positivity
  have β0 : 0 ≤ β := by positivity
  have γ0 : 0 ≤ γ := by positivity
  let T := g * g + α + β + γ
  have T0 : 0 < T := by have := mul_pos g0 g0; simp only [T]; linarith
  have det : detV r1 r2 N = (g * g) ^ 2 := by rw [g2]; simp only [r1, r2, N, crossV, detV, V.dot]; ring
  have det0 : detV r1 r2 N ≠ 0 := by rw [det]; positivity
  -- Seen from `a`, the space lies within these planes.
  let A : Set (Fin 3 → ℝ) := {q | -α ≤ V.dot r1 (pt q) ∧ -β ≤ V.dot r2 (pt q) ∧ V.dot r1 (pt q) + V.dot r2 (pt q) ≤ g * g + γ ∧ -(e * g) ≤ V.dot N (pt q) ∧ V.dot N (pt q) ≤ e * g}
  let o : Fin 3 → ℝ := ![a.x, a.y, a.z]
  have sub : {p : Fin 3 → ℝ | ¬ Clear e (pt p) (a, b, c)} ⊆ (fun p => p - o) ⁻¹' A := by
    intro p hp
    have at_ : ∀ n : V ℝ, V.dot n (pt (p - o)) = V.dot n (pt p) - V.dot n a := fun n => by simp [V.dot, pt, o]; ring
    have key : ∀ (n : V ℝ) (L k : ℝ), 0 ≤ L → V.dot n n = L * L → k ≤ 0 → k ≤ V.dot n u → k ≤ V.dot n v → k ≤ V.dot n (pt (p - o)) + L * e := by
      intro n L k hL hn k0 k1 k2
      by_contra h
      refine hp (clear_by _ _ n L e (k + V.dot n a) hL he hn.le ?_ (by rw [at_] at h; linarith))
      intro x hx
      have e1 : V.dot n u = V.dot n b - V.dot n a := less_dot n b a
      have e2 : V.dot n v = V.dot n c - V.dot n a := less_dot n c a
      simp only [List.mem_cons, List.not_mem_nil, or_false] at hx
      rcases hx with rfl | rfl | rfl <;> linarith
    have neg : ∀ n x : V ℝ, V.dot ⟨-n.x, -n.y, -n.z⟩ x = - V.dot n x := fun n x => by simp only [V.dot]; ring
    have neg2 : ∀ n : V ℝ, V.dot ⟨-n.x, -n.y, -n.z⟩ (⟨-n.x, -n.y, -n.z⟩ : V ℝ) = V.dot n n := fun n => by simp only [V.dot]; ring
    have Nu : V.dot N u = 0 := by simp only [N, crossV, V.dot]; ring
    have Nv : V.dot N v = 0 := by simp only [N, crossV, V.dot]; ring
    have h1u : V.dot r1 u = g * g := by rw [g2]; simp only [r1, N, crossV, V.dot]; ring
    have h1v : V.dot r1 v = 0 := by simp only [r1, N, crossV, V.dot]; ring
    have h2u : V.dot r2 u = 0 := by simp only [r2, N, crossV, V.dot]; ring
    have h2v : V.dot r2 v = g * g := by rw [g2]; simp only [r2, N, crossV, V.dot]; ring
    have gg := mul_pos g0 g0
    let r3 : V ℝ := ⟨r1.x + r2.x, r1.y + r2.y, r1.z + r2.z⟩
    have r3d : ∀ x, V.dot r3 x = V.dot r1 x + V.dot r2 x := fun x => by simp only [r3, V.dot]; ring
    have n1 : V.dot r1 r1 = (longV v * g) * (longV v * g) := by
      rw [show (longV v * g) * (longV v * g) = (longV v * longV v) * (g * g) by ring, lv, g2]; simp only [r1, N, crossV, V.dot]; ring
    have n2 : V.dot r2 r2 = (longV u * g) * (longV u * g) := by
      rw [show (longV u * g) * (longV u * g) = (longV u * longV u) * (g * g) by ring, lu, g2]; simp only [r2, N, crossV, V.dot]; ring
    have n3 : V.dot r3 r3 = (longV s * g) * (longV s * g) := by
      rw [show (longV s * g) * (longV s * g) = (longV s * longV s) * (g * g) by ring, ls, g2]; simp only [r3, r1, r2, N, u, v, s, crossV, V.dot, V.less]; ring
    refine ⟨?_, ?_, ?_, ?_, ?_⟩
    · have := key r1 (longV v * g) 0 (by positivity) n1 le_rfl (by rw [h1u]; exact gg.le) h1v.ge; simp only [α]; linarith
    · have := key r2 (longV u * g) 0 (by positivity) n2 le_rfl h2u.ge (by rw [h2v]; exact gg.le); simp only [β]; linarith
    · have := key ⟨-r3.x, -r3.y, -r3.z⟩ (longV s * g) (-(g * g)) (by positivity) ((neg2 r3).trans n3) (by linarith)
        (by rw [neg, r3d, h1u, h2u]; linarith) (by rw [neg, r3d, h1v, h2v]; linarith)
      rw [neg, r3d] at this; simp only [γ]; linarith
    · have := key N g 0 g0.le g2.symm le_rfl Nu.ge Nv.ge; linarith
    · have := key ⟨-N.x, -N.y, -N.z⟩ g 0 g0.le ((neg2 N).trans g2.symm) le_rfl (by rw [neg, Nu]; simp) (by rw [neg, Nv]; simp)
      rw [neg] at this; linarith
  refine (measure_mono sub).trans ?_
  have mA : MeasurableSet A := by
    have c : ∀ n : V ℝ, Continuous fun q : Fin 3 → ℝ => V.dot n (pt q) := fun n => by unfold V.dot pt; fun_prop
    exact ((isClosed_le continuous_const (c r1)).inter ((isClosed_le continuous_const (c r2)).inter ((isClosed_le ((c r1).add (c r2)) continuous_const).inter
      ((isClosed_le continuous_const (c N)).inter (isClosed_le (c N) continuous_const))))).measurableSet
  rw [(measurePreserving_sub_right (MeasureTheory.volume : MeasureTheory.Measure (Fin 3 → ℝ)) o).measure_preimage mA.nullMeasurableSet]
  -- Turned about the middle of them it fills the other half between three pairs of planes.
  let x := (T - 2 * α) / (g * g); let y := (T - 2 * β) / (g * g)
  let m : Fin 3 → ℝ := ![x * u.x + y * v.x, x * u.y + y * v.y, x * u.z + y * v.z]
  have gn : g * g ≠ 0 := (mul_pos g0 g0).ne'
  have m1 : V.dot r1 (pt m) = T - 2 * α := by
    have : V.dot r1 (pt m) = x * (g * g) := by rw [g2]; simp only [r1, N, crossV, V.dot, pt, m, Matrix.cons_val_zero, Matrix.cons_val_one, Matrix.cons_val]; ring
    rw [this]; exact div_mul_cancel₀ _ gn
  have m2 : V.dot r2 (pt m) = T - 2 * β := by
    have : V.dot r2 (pt m) = y * (g * g) := by rw [g2]; simp only [r2, N, crossV, V.dot, pt, m, Matrix.cons_val_zero, Matrix.cons_val_one, Matrix.cons_val]; ring
    rw [this]; exact div_mul_cancel₀ _ gn
  have m3 : V.dot N (pt m) = 0 := by simp only [N, crossV, V.dot, pt, m, Matrix.cons_val_zero, Matrix.cons_val_one, Matrix.cons_val]; ring
  have turned : ∀ (n : V ℝ) (q : Fin 3 → ℝ), V.dot n (pt (m - q)) = V.dot n (pt m) - V.dot n (pt q) := fun n q => by simp only [V.dot, pt, Pi.sub_apply]; ring
  let B := (fun q => m - q) ⁻¹' A
  have vB : MeasureTheory.volume B = MeasureTheory.volume A := (Measure.measurePreserving_sub_left (MeasureTheory.volume : MeasureTheory.Measure (Fin 3 → ℝ)) m).measure_preimage mA.nullMeasurableSet
  have mB : MeasurableSet B := mA.preimage (by fun_prop)
  have apart : AEDisjoint MeasureTheory.volume A B := by
    let r3 : V ℝ := ⟨r1.x + r2.x, r1.y + r2.y, r1.z + r2.z⟩
    have n : ¬ (r3.x = 0 ∧ r3.y = 0 ∧ r3.z = 0) := by
      rintro ⟨h1, h2, h3⟩
      have : V.dot r3 u = g * g := by rw [g2]; simp only [r3, r1, r2, N, crossV, V.dot]; ring
      simp only [V.dot, h1, h2, h3] at this; apply gn; rw [← this]; ring
    refine measure_mono_null ?_ (ae_iff.1 (plane_null r3 n (g * g + γ)))
    rintro q ⟨⟨_, _, h, _⟩, ⟨_, _, k, _⟩⟩
    rw [turned, turned, m1, m2] at k
    have e : r3.x * q 0 + r3.y * q 1 + r3.z * q 2 = V.dot r1 (pt q) + V.dot r2 (pt q) := by simp only [r3, V.dot, pt]; ring
    simp only [mem_ofPred_eq, not_not]; rw [e]; simp only [T] at k; linarith
  let lo : Fin 3 → ℝ := ![-α, -β, -(e * g)]; let t : Fin 3 → ℝ := ![T, T, 2 * (e * g)]
  have all : A ∪ B ⊆ (rows r1 r2 N).toLin' ⁻¹' Icc lo (lo + t) := by
    have inside : ∀ q ∈ A, V.dot r1 (pt q) ≤ T - α ∧ V.dot r2 (pt q) ≤ T - β := by
      rintro q ⟨h1, h2, h3, _⟩; constructor <;> simp only [T] <;> linarith
    rintro q (h | h)
    · obtain ⟨i1, i2⟩ := inside q h; obtain ⟨h1, h2, _, h4, h5⟩ := h
      rw [mem_preimage, rows_apply]
      constructor <;> intro i <;> fin_cases i <;> simp [lo, t] <;> linarith
    · obtain ⟨i1, i2⟩ := inside _ h; obtain ⟨h1, h2, _, h4, h5⟩ := h
      simp only [turned, m1, m2, m3] at i1 i2 h1 h2 h4 h5
      rw [mem_preimage, rows_apply]
      constructor <;> intro i <;> fin_cases i <;> simp [lo, t] <;> linarith
  have two := (measure_union₀ mB.nullMeasurableSet apart).symm.trans_le (measure_mono all)
  rw [vB, between_volume r1 r2 N det0, det] at two
  have way : Tri.way (a, b, c) = longV u + longV s + longV v := by
    unfold Tri.way; congr 1
    unfold longV; congr 1; simp only [v, V.less, V.dot]; ring
  have sum : |((g * g) ^ 2)⁻¹| * (T * T * (2 * (e * g))) = 2 * Tri.about (a, b, c) e := by
    rw [abs_of_pos (by positivity)]
    unfold Tri.about; rw [way, show Tri.wide2 (a, b, c) = g from rfl]
    simp only [T, α, β, γ]; field_simp; ring
  have e0 : 0 ≤ e * g := by positivity
  have prod : ∏ i, ENNReal.ofReal (t i) = ENNReal.ofReal (T * T * (2 * (e * g))) := by
    rw [Fin.prod_univ_three]
    show ENNReal.ofReal T * ENNReal.ofReal T * ENNReal.ofReal (2 * (e * g)) = _
    rw [← ENNReal.ofReal_mul T0.le, ← ENNReal.ofReal_mul (by positivity)]
  rw [prod, ← ENNReal.ofReal_mul (abs_nonneg _), sum] at two
  have fin : MeasureTheory.volume A ≠ ⊤ := ne_top_of_le_ne_top ENNReal.ofReal_ne_top (le_self_add.trans two)
  have ab0 : 0 ≤ 2 * Tri.about (a, b, c) e := by rw [← sum]; positivity
  have := ENNReal.toReal_mono ENNReal.ofReal_ne_top two
  rw [ENNReal.toReal_add fin fin, ENNReal.toReal_ofReal ab0] at this
  rw [← ENNReal.ofReal_toReal fin]
  exact ENNReal.ofReal_le_ofReal (by linarith)
/-- **What differs between mesh and exact solid is near a triangle.** -/
theorem differ (S : V ℝ → Prop) (m : Mesh) (far : Tri ℝ → ℝ) (h0 : ∀ f ∈ m.tris, 0 ≤ far f) (st : Stands S m far) (h : m.closed = true) (wide : m.wide ℝ) :
    MeasureTheory.volume {p : Fin 3 → ℝ | ¬ (S (pt p) ↔ m.solid (pt p))} ≤ ENNReal.ofReal ((m.tris.map fun f => f.about (far f)).sum) := by
  have sub : {p : Fin 3 → ℝ | ¬ (S (pt p) ↔ m.solid (pt p))} ⊆ {p | ∃ f ∈ m.tris (K := ℝ), ¬ Clear (far f) (pt p) f} := by
    intro p hp
    by_contra n
    exact hp (agree S m far st h wide (pt p) fun f hf => by by_contra c; exact n ⟨f, hf, c⟩)
  refine (measure_mono sub).trans ?_
  have all : ∀ f ∈ m.tris (K := ℝ), 0 ≤ f.about (far f) ∧ MeasureTheory.volume {p : Fin 3 → ℝ | ¬ Clear (far f) (pt p) f} ≤ ENNReal.ofReal (f.about (far f)) := fun f hf => by
    refine ⟨?_, about_volume f _ (h0 f hf) (wide f hf)⟩
    have := h0 f hf
    have a : 0 ≤ f.wide2 := Real.sqrt_nonneg _
    have b : 0 ≤ f.way := add_nonneg (add_nonneg (Real.sqrt_nonneg _) (Real.sqrt_nonneg _)) (Real.sqrt_nonneg _)
    unfold Tri.about; positivity
  generalize m.tris (K := ℝ) = l at all
  induction l with
  | nil => simp
  | cons f l ih =>
    have e : {p : Fin 3 → ℝ | ∃ g ∈ f :: l, ¬ Clear (far g) (pt p) g} = {p | ¬ Clear (far f) (pt p) f} ∪ {p | ∃ g ∈ l, ¬ Clear (far g) (pt p) g} := by
      ext p; simp
    rw [e, List.map_cons, List.sum_cons]
    have s0 : 0 ≤ (l.map fun f => f.about (far f)).sum := List.sum_nonneg fun x hx => by
      obtain ⟨g, hg, rfl⟩ := List.mem_map.1 hx; exact (all g (List.mem_cons_of_mem _ hg)).1
    rw [ENNReal.ofReal_add (all f List.mem_cons_self).1 s0]
    exact (measure_union_le _ _).trans (add_le_add (all f List.mem_cons_self).2 (ih fun g hg => all g (List.mem_cons_of_mem _ hg)))
/-- **The volume of the exact solid lies between**: that of the mesh, less or more what lies near its triangles. -/
theorem volume_between (S : V ℝ → Prop) (m : Mesh) (far : Tri ℝ → ℝ) (h0 : ∀ f ∈ m.tris, 0 ≤ far f) (st : Stands S m far) (h : m.closed = true) (wide : m.wide ℝ)
    (bound : Bounded (K := ℝ) m.solid) : |vol S - vol m.solid| ≤ (m.tris.map fun f => f.about (far f)).sum := by
  have d := differ S m far h0 st h wide
  have fin := finite_of m.solid bound
  set D := {p : Fin 3 → ℝ | ¬ (S (pt p) ↔ m.solid (pt p))}
  set x := (m.tris.map fun f => f.about (far f)).sum
  have x0 : 0 ≤ x := by
    refine List.sum_nonneg fun y hy => ?_
    obtain ⟨g, hg, rfl⟩ := List.mem_map.1 hy
    have := h0 g hg
    have a : 0 ≤ g.wide2 := Real.sqrt_nonneg _
    have b : 0 ≤ g.way := add_nonneg (add_nonneg (Real.sqrt_nonneg _) (Real.sqrt_nonneg _)) (Real.sqrt_nonneg _)
    unfold Tri.about; positivity
  have a1 : MeasureTheory.volume {p : Fin 3 → ℝ | S (pt p)} ≤ MeasureTheory.volume {p : Fin 3 → ℝ | m.solid (pt p)} + ENNReal.ofReal x := by
    refine (measure_mono (t := {p | m.solid (pt p)} ∪ D) fun p hp => ?_).trans ((measure_union_le _ _).trans (by gcongr))
    by_cases k : m.solid (pt p)
    · exact .inl k
    · exact .inr fun i => k (i.1 hp)
  have a2 : MeasureTheory.volume {p : Fin 3 → ℝ | m.solid (pt p)} ≤ MeasureTheory.volume {p : Fin 3 → ℝ | S (pt p)} + ENNReal.ofReal x := by
    refine (measure_mono (t := {p | S (pt p)} ∪ D) fun p hp => ?_).trans ((measure_union_le _ _).trans (by gcongr))
    by_cases k : S (pt p)
    · exact .inl k
    · exact .inr fun i => k (i.2 hp)
  have finS : MeasureTheory.volume {p : Fin 3 → ℝ | S (pt p)} ≠ ⊤ := ne_top_of_le_ne_top (by simp [fin]) a1
  have b1 := ENNReal.toReal_mono (by simp [fin]) a1; have b2 := ENNReal.toReal_mono (by simp [finS]) a2
  rw [ENNReal.toReal_add (by assumption) (by simp), ENNReal.toReal_ofReal x0] at b1 b2
  unfold vol; rw [abs_le]; constructor <;> linarith

/-! ## The same in whole ticks -/
noncomputable def triOf (a b c : P) : Tri ℝ := (a.v, b.v, c.v)
theorem less_v (a b : P) : (a.v : V ℝ).less b.v = (a.sub b).v := by simp only [V.less, P.v, P.sub, cast_sub]
theorem long_le (n : P) (m : Int) (h0 : 0 ≤ m) (h : n.mul n ≤ m * m) : longV (n.v : V ℝ) ≤ m := by
  refine Real.sqrt_le_iff.2 ⟨by exact_mod_cast h0, ?_⟩
  have : ((n.mul n : Int) : ℝ) ≤ ((m * m : Int) : ℝ) := by exact_mod_cast h
  simp only [V.dot, P.v, P.mul, Int.cast_add, Int.cast_mul] at *; nlinarith
theorem le_long (n : P) (m : Int) (h : m * m ≤ n.mul n) : (m : ℝ) ≤ longV (n.v : V ℝ) := by
  refine Real.le_sqrt_of_sq_le ?_
  have : ((m * m : Int) : ℝ) ≤ ((n.mul n : Int) : ℝ) := by exact_mod_cast h
  simp only [V.dot, P.v, P.mul, Int.cast_add, Int.cast_mul] at *; nlinarith
/-- **A number that passes is enough.** -/
theorem round_sound (e most : Int) (s : Around) (a b c : P) (h : roundMost e most s a b c = true) :
    (triOf a b c).about e ≤ most ∧ cross2 ((triOf a b c).2.1.less (triOf a b c).1) ((triOf a b c).2.2.less (triOf a b c).1) ≠ ⟨0, 0, 0⟩ := by
  simp only [roundMost, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨e0, l0⟩, l1⟩, h0⟩, h1⟩, u0⟩, u1⟩, w0⟩, w1⟩, v0⟩, v1⟩, _⟩, sum⟩ := h
  have cr : crossV (((b.v : V ℝ)).less a.v) ((c.v : V ℝ).less a.v) = (((b.sub a).cross (c.sub a)).v : V ℝ) := by
    rw [less_v, less_v]; simp only [crossV, P.v, P.cross, Int.cast_sub, Int.cast_mul]
  have low := le_long _ _ l1; have high := long_le _ _ h0 h1
  have lu := long_le _ _ u0 u1; have lw := long_le _ _ w0 w1; have lv := long_le _ _ v0 v1
  have wide : (triOf a b c).wide2 = longV (((b.sub a).cross (c.sub a)).v : V ℝ) := by unfold Tri.wide2 triOf; rw [cr]
  have back : longV ((a.v : V ℝ).less c.v) = longV ((c.sub a).v : V ℝ) := by
    rw [less_v]; unfold longV; congr 1; simp only [V.dot, P.v, P.sub, Int.cast_sub]; ring
  have way : (triOf a b c).way ≤ s.way := by
    unfold Tri.way triOf Around.way; rw [back, less_v, less_v]; push_cast; linarith
  have way0 : 0 ≤ (triOf a b c).way := add_nonneg (add_nonneg (Real.sqrt_nonneg _) (Real.sqrt_nonneg _)) (Real.sqrt_nonneg _)
  have l0' : (0:ℝ) < s.low := by exact_mod_cast l0
  have e0' : (0:ℝ) ≤ e := by exact_mod_cast e0
  have sum' : (e:ℝ)*((e*s.way)*(e*s.way)) ≤ (most - e*s.high - 2*(e*(e*s.way)))*s.low := by unfold Around.rest at sum; exact_mod_cast sum
  rw [← wide] at low high
  refine ⟨?_, fun z => ?_⟩
  · have q : (e:ℝ)^3 * (triOf a b c).way^2 / (triOf a b c).wide2 ≤ most - e*s.high - 2*(e*(e*s.way)) := by
      have a1 : (e:ℝ)^3 * (triOf a b c).way^2 / (triOf a b c).wide2 ≤ (e:ℝ)^3 * (s.way:ℝ)^2 / s.low := by gcongr
      refine a1.trans ((div_le_iff₀ l0').2 ?_); nlinarith
    have a2 : (e:ℝ) * (triOf a b c).wide2 ≤ e * s.high := by gcongr
    have a3 : 2 * (e:ℝ)^2 * (triOf a b c).way ≤ 2 * (e:ℝ)^2 * s.way := by gcongr
    unfold Tri.about; nlinarith
  · have : (triOf a b c).wide2 = 0 := by
      unfold Tri.wide2; rw [show crossV _ _ = (⟨0, 0, 0⟩ : V ℝ) from z]; simp [longV, V.dot]
    linarith
/-- **The volume of an exact solid, in whole ticks.** The numbers of all triangles are added up, and the mesh goes round no place twice. -/
theorem exact_volume (S : V ℝ → Prop) (m : Mesh) (far : Tri ℝ → ℝ) (st : Stands S m far) (h : m.closed = true) (bound : Bounded (K := ℝ) m.solid)
    (once : ∀ d p : V ℝ, m.fair d p → m.winds d p = 0 ∨ m.winds d p = 1) (e most : Nat × Nat × Nat → Int) (show_ : Nat × Nat × Nat → Around)
    (is : ∀ f ∈ m.faces, far (triOf (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2)) = e f)
    (pass : ∀ f ∈ m.faces, roundMost (e f) (most f) (show_ f) (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) = true) :
    |6 * vol S - m.volume6 ⟨0, 0, 0⟩| ≤ 6 * ((m.faces.map most).sum : Int) := by
  have sound := fun f hf => round_sound _ _ _ _ _ _ (pass f hf)
  have wide : m.wide ℝ := by
    intro t ht; obtain ⟨f, hf, rfl⟩ := List.mem_map.1 ht; exact (sound f hf).2
  have ap : m.apart := by
    intro f hf
    have w := (sound f hf).2
    refine ⟨fun e => w ?_, fun e => w ?_, fun e => w ?_⟩ <;> simp only [triOf] <;> rw [e] <;> simp only [cross2, V.less, V.mk.injEq] <;> refine ⟨?_, ?_, ?_⟩ <;> ring
  have h0 : ∀ t ∈ m.tris, 0 ≤ far t := by
    intro t ht; obtain ⟨f, hf, rfl⟩ := List.mem_map.1 ht
    have := pass f hf; simp only [roundMost, Bool.and_eq_true, decide_eq_true_eq] at this
    show 0 ≤ far (triOf _ _ _)
    rw [is f hf]; exact_mod_cast this.1.1.1.1.1.1.1.1.1.1.1.1
  have v := volume_between S m far h0 st h wide bound
  rw [mesh_volume m h ap once] at v
  have total : (m.tris.map fun f => f.about (far f)).sum ≤ (((m.faces.map most).sum : Int) : ℝ) := by
    unfold Mesh.tris; rw [List.map_map]
    have all : ∀ f ∈ m.faces, (triOf (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2)).about (far (triOf (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2))) ≤ most f := fun f hf => by
      rw [is f hf]; exact (sound f hf).1
    generalize m.faces = l at all
    induction l with
    | nil => simp
    | cons f l ih =>
      simp only [List.map_cons, List.sum_cons, Int.cast_add]
      exact add_le_add (all f List.mem_cons_self) (ih fun g hg => all g (List.mem_cons_of_mem _ hg))
  rw [abs_le] at v ⊢; constructor <;> linarith [v.1, v.2]
end Geo

#print axioms Geo.rows_apply
#print axioms Geo.between_volume
#print axioms Geo.dot_step
#print axioms Geo.clear_by
#print axioms Geo.longV_sq
#print axioms Geo.about_volume
#print axioms Geo.differ
#print axioms Geo.volume_between
#print axioms Geo.less_v
#print axioms Geo.long_le
#print axioms Geo.le_long
#print axioms Geo.round_sound
#print axioms Geo.exact_volume
