import Faces
/-! How far a straight side of a triangle can be from the exact edge it was made for. The edge may be of any form that is drawn by
control points with weights above zero: straight, a part of a circle, an ellipse or a spline. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## A piece of an edge -/
/-- A control point times its weight, the weight, and how far along the side it is matched, times the weight as well. -/
structure Hold (K : Type) where
  at_ : V K
  w : K
  along : K
/-- A share `t` of the way from one to the other. -/
def Hold.to (t : K) (a b : Hold K) : Hold K :=
  ⟨⟨(1 - t)*a.at_.x + t*b.at_.x, (1 - t)*a.at_.y + t*b.at_.y, (1 - t)*a.at_.z + t*b.at_.z⟩, (1 - t)*a.w + t*b.w, (1 - t)*a.along + t*b.along⟩
/-- Between every two that follow each other the same share of the way. -/
def bendStep (t : K) : Hold K → List (Hold K) → List (Hold K)
  | _, [] => []
  | a, b :: l => a.to t b :: bendStep t b l
/-- **Where a piece of an edge is at the time `t`**, by the way that Bézier and de Casteljau gave: the steps are taken until one is
left. -/
def bendAt (t : K) : Nat → Hold K → List (Hold K) → Hold K
  | 0, a, _ => a
  | _, a, [] => a
  | n + 1, a, b :: l => bendAt t n (a.to t b) (bendStep t b l)
def Bend.at (t : K) (first : Hold K) (rest : List (Hold K)) : Hold K := bendAt t rest.length first rest

/-- What holds of all control points, and of all that lies between two of which it holds, holds of the whole piece. -/
theorem bend_keeps (C : Hold K → Prop) (t : K) (mixes : ∀ a b, C a → C b → C (a.to t b)) (n : Nat) (a : Hold K) (l : List (Hold K))
    (ha : C a) (hl : ∀ b ∈ l, C b) : C (bendAt t n a l) := by
  induction n generalizing a l with
  | zero => exact ha
  | succ n ih =>
    cases l with
    | nil => exact ha
    | cons b l =>
      refine ih _ _ (mixes a b ha (hl b List.mem_cons_self)) ?_
      have step : ∀ (l : List (Hold K)) (b : Hold K), C b → (∀ c ∈ l, C c) → ∀ c ∈ bendStep t b l, C c := by
        intro l; induction l with
        | nil => intro _ _ _ c hc; exact absurd hc List.not_mem_nil
        | cons d l il =>
          intro b hb h c hc
          rcases List.mem_cons.1 hc with rfl | hc
          · exact mixes b d hb (h d List.mem_cons_self)
          · exact il d (h d List.mem_cons_self) (fun c hc => h c (List.mem_cons_of_mem _ hc)) c hc
      exact step l b (hl b List.mem_cons_self) fun c hc => hl c (List.mem_cons_of_mem _ hc)

/-! ## The check -/
/-- A control point and how many of `parts` equal parts along the side it is matched with. -/
abbrev Pin := P × Int
/-- How far the control point is from its place on the side, times `parts`, and that by itself. -/
def pinGap (parts : Int) (a b : P) (c : Pin) : Int :=
  let x := parts*(c.1.x - a.x) - c.2*(b.x - a.x); let y := parts*(c.1.y - a.y) - c.2*(b.y - a.y); let z := parts*(c.1.z - a.z) - c.2*(b.z - a.z)
  x*x + y*y + z*z
/-- The places run from one end of the side to the other and never back. -/
def pinsRun (parts : Int) : Int → List Pin → Bool
  | at_, [] => at_ == parts
  | at_, c :: l => decide (at_ ≤ c.2) && pinsRun parts c.2 l
/-- **Is the edge within `e` of the side from `a` to `b`?** -/
def sideNear (parts e : Int) (a b : P) (pins : List Pin) : Bool :=
  decide (0 < parts) && decide (0 ≤ e) && (pins.head?.map Prod.snd == some 0) && pinsRun parts 0 pins
  && pins.all fun c => decide (pinGap parts a b c ≤ (parts*e)*(parts*e))

/-! ## What it means -/
/-- The control point with a weight. -/
def Pin.hold (parts : Int) (c : Pin) (w : K) : Hold K := ⟨⟨w * (c.1.x : K), w * (c.1.y : K), w * (c.1.z : K)⟩, w, w * ((c.2 : K) * (parts : K)⁻¹)⟩
/-- The point itself, without its weight. -/
def Hold.point (h : Hold K) : V K := ⟨h.at_.x * h.w⁻¹, h.at_.y * h.w⁻¹, h.at_.z * h.w⁻¹⟩
/-- Its place on the side. -/
def Hold.place (h : Hold K) (a b : P) : V K :=
  let s := h.along * h.w⁻¹
  ⟨(1 - s)*(a.x : K) + s*(b.x : K), (1 - s)*(a.y : K) + s*(b.y : K), (1 - s)*(a.z : K) + s*(b.z : K)⟩
/-- The way from the place on the side to the point, times the weight. -/
def Hold.gap (h : Hold K) (a b : P) : V K :=
  ⟨h.at_.x - ((h.w - h.along)*(a.x : K) + h.along*(b.x : K)), h.at_.y - ((h.w - h.along)*(a.y : K) + h.along*(b.y : K)), h.at_.z - ((h.w - h.along)*(a.z : K) + h.along*(b.z : K))⟩
/-- Close to the side, for its weight, and at a place that is on it. -/
def Hold.close (h : Hold K) (e : K) (a b : P) : Prop := 0 < h.w ∧ 0 ≤ h.along ∧ h.along ≤ h.w ∧ (h.gap a b).mul (h.gap a b) ≤ (h.w * e) * (h.w * e)
theorem close_mix (t e : K) (h0 : 0 ≤ t) (h1 : t ≤ 1) (he : 0 ≤ e) (a b : P) (x y : Hold K) (hx : x.close e a b) (hy : y.close e a b) :
    (x.to t y).close e a b := by
  obtain ⟨x0, x1, x2, x3⟩ := hx; obtain ⟨y0, y1, y2, y3⟩ := hy
  have u0 : 0 ≤ 1 - t := by grind
  have p1 := OrderedRing.mul_nonneg u0 (show 0 ≤ x.w by grind); have p2 := OrderedRing.mul_nonneg h0 (show 0 ≤ y.w by grind)
  have p3 := OrderedRing.mul_nonneg u0 x1; have p4 := OrderedRing.mul_nonneg h0 y1
  have p5 := OrderedRing.mul_nonneg u0 (show 0 ≤ x.w - x.along by grind); have p6 := OrderedRing.mul_nonneg h0 (show 0 ≤ y.w - y.along by grind)
  refine ⟨?_, ?_, ?_, ?_⟩
  · simp only [Hold.to]
    by_cases c : t = 0
    · subst c; grind
    · have := OrderedRing.mul_pos (show 0 < t by grind) y0; grind
  · simp only [Hold.to]; grind
  · simp only [Hold.to]; grind
  · have cross := mul_le (x.gap a b) (y.gap a b) (x.w * e) (y.w * e) (OrderedRing.mul_nonneg (by grind) he) (OrderedRing.mul_nonneg (by grind) he) x3 y3
    have m1 := OrderedRing.mul_le_mul_of_nonneg_left cross (OrderedRing.mul_nonneg u0 h0)
    have m2 := OrderedRing.mul_le_mul_of_nonneg_left x3 (OrderedRing.mul_nonneg u0 u0)
    have m3 := OrderedRing.mul_le_mul_of_nonneg_left y3 (OrderedRing.mul_nonneg h0 h0)
    have eq : ((x.to t y).gap a b).mul ((x.to t y).gap a b) = (1 - t)*(1 - t)*(x.gap a b).mul (x.gap a b) + 2*((1 - t)*t*(x.gap a b).mul (y.gap a b)) + t*t*(y.gap a b).mul (y.gap a b) := by
      simp only [Hold.to, Hold.gap, V.mul]; grind
    rw [eq]; simp only [Hold.to]
    generalize (x.gap a b).mul (x.gap a b) = A at *; generalize (y.gap a b).mul (y.gap a b) = B at *; generalize (x.gap a b).mul (y.gap a b) = C at *
    grind
theorem above_zero {a : Int} (h : 0 < a) : 0 < (a : K) := (cast_sign a).1.2 h
/-- A control point that passes is close, whatever weight above zero it has. -/
theorem pin_close (parts e : Int) (a b : P) (c : Pin) (w : K) (hw : 0 < w) (hp : 0 < parts) (k0 : 0 ≤ c.2) (k1 : c.2 ≤ parts)
    (h : pinGap parts a b c ≤ (parts*e)*(parts*e)) : (Pin.hold parts c w).close (e : K) a b := by
  obtain ⟨i0, i1⟩ := inv_pos (above_zero (K := K) hp)
  have c0 := cast_le (K := K) k0; have c1 := cast_le (K := K) k1; rw [cast_zero] at c0
  have h := cast_le (K := K) h
  simp only [pinGap, cast_add, cast_mul, cast_sub] at h
  obtain ⟨at_, k⟩ := c; simp only at h c0 c1
  have s0 : 0 ≤ (k : K) * (parts : K)⁻¹ := OrderedRing.mul_nonneg c0 (by grind)
  have s1 := OrderedRing.mul_nonneg (show 0 ≤ (parts : K) - k by grind) (show 0 ≤ (parts : K)⁻¹ by grind)
  have ks : (k : K) = (k : K) * (parts : K)⁻¹ * parts := by grind
  have s1 : (k : K) * (parts : K)⁻¹ ≤ 1 := by grind
  unfold Pin.hold; simp only
  -- The place of it, as a share of the side.
  generalize (k : K) * (parts : K)⁻¹ = s at *
  have m1 := OrderedRing.mul_nonneg (show 0 ≤ w by grind) s0; have m2 := OrderedRing.mul_nonneg (show 0 ≤ w by grind) (show 0 ≤ 1 - s by grind)
  refine ⟨hw, m1, by simp only; grind, ?_⟩
  have eq : (Hold.gap (⟨⟨w * (at_.x : K), w * (at_.y : K), w * (at_.z : K)⟩, w, w * s⟩ : Hold K) a b) = ⟨w * ((at_.x : K) - ((1 - s)*a.x + s*b.x)), w * ((at_.y : K) - ((1 - s)*a.y + s*b.y)), w * ((at_.z : K) - ((1 - s)*a.z + s*b.z))⟩ := by
    simp only [Hold.gap]; congr 1 <;> grind
  rw [eq]; simp only [V.mul]
  rw [ks] at h
  have r1 : ∀ x a b : K, (parts : K) * (x - a) - s * parts * (b - a) = parts * (x - ((1 - s)*a + s*b)) := fun x a b => by grind
  rw [r1, r1, r1] at h
  generalize (at_.x : K) - ((1 - s)*a.x + s*b.x) = x at *; generalize (at_.y : K) - ((1 - s)*a.y + s*b.y) = y at *
  generalize (at_.z : K) - ((1 - s)*a.z + s*b.z) = z at *; generalize (parts : K) = n at *; generalize (e : K) = e at *; generalize n⁻¹ = i at *
  have one : i * i * (n * n) = 1 := by grind
  have q := OrderedRing.mul_le_mul_of_nonneg_left h (square_nonneg i)
  have q : x*x + y*y + z*z ≤ e*e := by
    rwa [show i*i*(n*x*(n*x) + n*y*(n*y) + n*z*(n*z)) = i*i*(n*n)*(x*x + y*y + z*z) by grind, show i*i*(n*e*(n*e)) = i*i*(n*n)*(e*e) by grind, one,
      show ∀ v : K, 1 * v = v from fun v => by grind, show ∀ v : K, 1 * v = v from fun v => by grind] at q
  have := OrderedRing.mul_le_mul_of_nonneg_left q (square_nonneg w)
  grind
theorem close_point (h : Hold K) (e : K) (a b : P) (c : h.close e a b) : dist h.point (h.place a b) ≤ e * e ∧ 0 ≤ h.along * h.w⁻¹ ∧ h.along * h.w⁻¹ ≤ 1 := by
  obtain ⟨w0, a0, a1, g⟩ := c
  obtain ⟨i0, i1⟩ := inv_pos w0
  have n1 := OrderedRing.mul_nonneg a0 (show 0 ≤ h.w⁻¹ by grind); have n2 := OrderedRing.mul_nonneg (show 0 ≤ h.w - h.along by grind) (show 0 ≤ h.w⁻¹ by grind)
  refine ⟨?_, n1, by grind⟩
  obtain ⟨⟨x, y, z⟩, w, l⟩ := h
  simp only at *
  have q := OrderedRing.mul_le_mul_of_nonneg_left g (square_nonneg w⁻¹)
  have d : dist (Hold.point ⟨⟨x, y, z⟩, w, l⟩) (Hold.place ⟨⟨x, y, z⟩, w, l⟩ a b : V K) = w⁻¹ * w⁻¹ * (Hold.gap ⟨⟨x, y, z⟩, w, l⟩ a b).mul (Hold.gap (⟨⟨x, y, z⟩, w, l⟩ : Hold K) a b) := by
    have r1 : ∀ x a b : K, x * w⁻¹ - ((1 - l * w⁻¹)*a + l * w⁻¹*b) = w⁻¹ * (x - ((w - l)*a + l*b)) := fun x a b => by grind
    simp only [dist, Hold.point, Hold.place, Hold.gap, V.mul, r1]; grind
  rw [d]; rwa [show w⁻¹ * w⁻¹ * (w * e * (w * e)) = (w⁻¹ * w) * (w⁻¹ * w) * (e * e) by grind, i1, show (1 : K) * 1 * (e * e) = e * e by grind] at q
theorem runs (parts : Int) (l : List Pin) (at_ : Int) (h : pinsRun parts at_ l = true) : at_ ≤ parts ∧ ∀ c ∈ l, at_ ≤ c.2 ∧ c.2 ≤ parts := by
  induction l generalizing at_ with
  | nil => simp only [pinsRun, beq_iff_eq] at h; exact ⟨by omega, fun _ h => absurd h List.not_mem_nil⟩
  | cons c l ih =>
    simp only [pinsRun, Bool.and_eq_true, decide_eq_true_eq] at h
    obtain ⟨i, k⟩ := ih c.2 h.2
    exact ⟨by omega, fun d hd => (List.mem_cons.1 hd).elim (fun e => by subst e; exact ⟨h.1, i⟩) fun hd => ⟨by have := (k d hd).1; omega, (k d hd).2⟩⟩
/-- **An edge that passes is within `e` of the side, all along.** Each piece of it is drawn by some of the control points, with any
weights above zero, and at every time it is no further than `e` from its place on the side. -/
theorem side_near (parts e : Int) (a b : P) (pins : List Pin) (h : sideNear parts e a b pins = true) (weight : Pin → K) (hw : ∀ c, 0 < weight c)
    (first : Pin) (rest : List Pin) (hf : first ∈ pins) (hr : ∀ c ∈ rest, c ∈ pins) (t : K) (h0 : 0 ≤ t) (h1 : t ≤ 1) :
    let now := Bend.at t (first.hold parts (weight first)) (rest.map fun c => c.hold parts (weight c))
    dist now.point (now.place a b) ≤ (e : K) * (e : K) ∧ 0 ≤ now.along * now.w⁻¹ ∧ now.along * now.w⁻¹ ≤ 1 := by
  simp only [sideNear, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true] at h
  obtain ⟨⟨⟨⟨hp, he⟩, _⟩, run⟩, near⟩ := h
  have all : ∀ c ∈ pins, (c.hold parts (weight c)).close (e : K) a b := fun c hc =>
    have r := (runs parts pins 0 run).2 c hc
    pin_close parts e a b c _ (hw c) hp r.1 r.2 (near c hc)
  have e0 : 0 ≤ (e : K) := by have := cast_le (K := K) he; rwa [cast_zero] at this
  refine close_point _ _ a b (bend_keeps (fun h => h.close (e : K) a b) t (fun x y => close_mix t _ h0 h1 e0 a b x y) _ _ _ (all first hf) fun b' hb => ?_)
  obtain ⟨c, hc, rfl⟩ := List.mem_map.1 hb
  exact all c (hr c hc)

/-! ## What fits in the 128 bits of the program -/
def sideFits (parts e : Int) (a b : P) (pins : List Pin) : Bool :=
  decide (parts = 2^16) && decide (0 ≤ e) && decide (e ≤ 2^30) && a.within (2^30) && b.within (2^30) && pins.all fun c => c.1.within (2^30) && decide (0 ≤ c.2) && decide (c.2 ≤ 2^16)
theorem side_fits (e : Int) (a b : P) (pins : List Pin) (h : sideFits (2^16) e a b pins = true) :
    (2^16*e)*(2^16*e) < 2^127 ∧ ∀ c ∈ pins, 0 ≤ pinGap (2^16) a b c ∧ pinGap (2^16) a b c < 2^127 := by
  simp only [sideFits, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, P.within_iff] at h
  obtain ⟨⟨⟨⟨⟨_, e0⟩, e1⟩, ha⟩, hb⟩, hc⟩ := h
  have ee := times_within (a := 2^16*e) (b := 2^16*e) (m := 2^46) (n := 2^46) (by omega) (by omega) (by omega) (by omega)
  refine ⟨by omega, fun c h => ?_⟩
  obtain ⟨⟨hp, k0⟩, k1⟩ := hc c h
  have off : ∀ x a b k : Int, -2^30 ≤ x → x ≤ 2^30 → -2^30 ≤ a → a ≤ 2^30 → -2^30 ≤ b → b ≤ 2^30 → 0 ≤ k → k ≤ 2^16 →
      -2^48 ≤ 2^16*(x - a) - k*(b - a) ∧ 2^16*(x - a) - k*(b - a) ≤ 2^48 := by
    intro x a b k x0 x1 a0 a1 b0 b1 k0 k1
    have := times_within (a := k) (b := b - a) (m := 2^16) (n := 2^31) (by omega) k1 (by omega) (by omega); omega
  have ox := off c.1.x a.x b.x c.2 (by omega) (by omega) (by omega) (by omega) (by omega) (by omega) k0 k1
  have oy := off c.1.y a.y b.y c.2 (by omega) (by omega) (by omega) (by omega) (by omega) (by omega) k0 k1
  have oz := off c.1.z a.z b.z c.2 (by omega) (by omega) (by omega) (by omega) (by omega) (by omega) k0 k1
  have sx := times_within ox.1 ox.2 ox.1 ox.2; have sy := times_within oy.1 oy.2 oy.1 oy.2; have sz := times_within oz.1 oz.2 oz.1 oz.2
  have nx := self_times (2^16*(c.1.x - a.x) - c.2*(b.x - a.x)); have ny := self_times (2^16*(c.1.y - a.y) - c.2*(b.y - a.y)); have nz := self_times (2^16*(c.1.z - a.z) - c.2*(b.z - a.z))
  simp only [pinGap]; omega

/-! ## A part of a circle -/
/-- A circle of a million ticks, from one end of a side to the other, in two halves. Their control points stand on the line that
touches the circle half way, so none is further off than the circle is there. -/
def bow : List Pin := [(⟨800000, -600000, 0⟩, 0), (⟨1000000, -333333, 0⟩, 2), (⟨1000000, 0, 0⟩, 4), (⟨1000000, 333333, 0⟩, 7), (⟨800000, 600000, 0⟩, 9)]
theorem bow_near : sideNear 9 219508 ⟨800000, -600000, 0⟩ ⟨800000, 600000, 0⟩ bow = true := by decide +kernel
/-- With finer places it comes to what the circle is off in the middle, and one tick less is refused. -/
def bowFine : List Pin := [(⟨800000, -600000, 0⟩, 0), (⟨1000000, -333333, 0⟩, 266667), (⟨1000000, 0, 0⟩, 600000), (⟨1000000, 333333, 0⟩, 933333), (⟨800000, 600000, 0⟩, 1200000)]
theorem bow_as_near : sideNear 1200000 200000 ⟨800000, -600000, 0⟩ ⟨800000, 600000, 0⟩ bowFine = true := by decide +kernel
theorem bow_no_nearer : sideNear 1200000 199999 ⟨800000, -600000, 0⟩ ⟨800000, 600000, 0⟩ bowFine = false := by decide +kernel
/-- A point that goes back is refused, though it is close. -/
theorem back_refused : sideNear 4 10 ⟨0, 0, 0⟩ ⟨40, 0, 0⟩ [(⟨0, 0, 0⟩, 0), (⟨30, 0, 0⟩, 3), (⟨20, 0, 0⟩, 2), (⟨40, 0, 0⟩, 4)] = false := by decide +kernel
end Geo

#print axioms Geo.bend_keeps
#print axioms Geo.close_mix
#print axioms Geo.above_zero
#print axioms Geo.pin_close
#print axioms Geo.close_point
#print axioms Geo.runs
#print axioms Geo.side_near
#print axioms Geo.side_fits
#print axioms Geo.bow_near
#print axioms Geo.bow_as_near
#print axioms Geo.bow_no_nearer
#print axioms Geo.back_refused
