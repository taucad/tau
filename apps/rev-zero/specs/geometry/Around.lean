import Edges
/-! How much space can lie within a distance of a triangle, in whole ticks. `mathlib/RealMoved.lean` proves that the number is enough, and
that an exact solid holds as much as its mesh, less or more what these add up to. Core Lean only. -/
namespace Geo

/-- What shows a number for the space round a triangle. `low` and `high` are twice its area from below and from above, and `sides` the
lengths of its sides from above. -/
structure Around where
  low : Int
  high : Int
  sides : Int × Int × Int
deriving DecidableEq, Repr
def Around.way (s : Around) : Int := s.sides.1 + s.sides.2.1 + s.sides.2.2
/-- What of `most` is left for the corners, once there is room for both sides of the triangle and along its three sides. -/
def Around.rest (s : Around) (e most : Int) : Int := most - e*s.high - 2*(e*(e*s.way))
/-- **Is no more than `most` within `e` of the triangle?** In cubic ticks. -/
def roundMost (e most : Int) (s : Around) (a b c : P) : Bool :=
  let u := b.sub a; let v := c.sub a; let w := c.sub b; let n := u.cross v
  decide (0 ≤ e) && decide (0 < s.low) && decide (s.low*s.low ≤ n.mul n) && decide (0 ≤ s.high) && decide (n.mul n ≤ s.high*s.high)
  && decide (0 ≤ s.sides.1) && decide (u.mul u ≤ s.sides.1*s.sides.1) && decide (0 ≤ s.sides.2.1) && decide (w.mul w ≤ s.sides.2.1*s.sides.2.1)
  && decide (0 ≤ s.sides.2.2) && decide (v.mul v ≤ s.sides.2.2*s.sides.2.2)
  && decide (0 ≤ s.rest e most) && decide (e*((e*s.way)*(e*s.way)) ≤ s.rest e most*s.low)
/-- What is asked of the numbers first, so that every sum fits in 128 bits. -/
def roundFits (e most : Int) (s : Around) (a b c : P) : Bool :=
  let l := [s.sides.1, s.sides.2.1, s.sides.2.2]
  a.within (2^28) && b.within (2^28) && c.within (2^28) && decide (0 ≤ e) && decide (e ≤ 2^20) && l.all (fun x => decide (0 ≤ x) && decide (x ≤ 2^30))
  && decide (0 ≤ s.low) && decide (s.low ≤ 2^61) && decide (0 ≤ s.high) && decide (s.high ≤ 2^61) && decide (0 ≤ most) && decide (most ≤ 2^126) && decide (most*s.low ≤ 2^126)
/-- Every number on the way is short enough: a side, what stands across two sides, and the sums made of them. -/
theorem round_fits (e most : Int) (s : Around) (a b c : P) (h : roundFits e most s a b c = true) :
    let n := (b.sub a).cross (c.sub a)
    (b.sub a).within (2^29) = true ∧ (c.sub a).within (2^29) = true ∧ (c.sub b).within (2^29) = true ∧ n.within (2^59) = true ∧ n.mul n < 2^127 ∧ s.low*s.low < 2^127 ∧ s.high*s.high < 2^127
    ∧ (0 ≤ e*((e*s.way)*(e*s.way)) ∧ e*((e*s.way)*(e*s.way)) < 2^127) ∧ (-2^127 < s.rest e most ∧ s.rest e most < 2^127)
    ∧ (0 ≤ s.rest e most → 0 ≤ s.rest e most*s.low ∧ s.rest e most*s.low < 2^127) := by
  simp only [roundFits, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, List.mem_cons, List.not_mem_nil, or_false, forall_eq_or_imp, forall_eq, P.within_iff] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨ha, hb⟩, hc⟩, e0⟩, e1⟩, ⟨s1, s2, s3⟩⟩, l0⟩, l1⟩, h0⟩, h1⟩, m0⟩, m2⟩, m1⟩ := h
  have way : 0 ≤ s.way ∧ s.way ≤ 2^32 := by simp only [Around.way]; omega
  have sub : ∀ p q : P, ((-2^28 ≤ p.x ∧ p.x ≤ 2^28) ∧ (-2^28 ≤ p.y ∧ p.y ≤ 2^28) ∧ -2^28 ≤ p.z ∧ p.z ≤ 2^28) → ((-2^28 ≤ q.x ∧ q.x ≤ 2^28) ∧ (-2^28 ≤ q.y ∧ q.y ≤ 2^28) ∧ -2^28 ≤ q.z ∧ q.z ≤ 2^28) →
      (-2^29 ≤ (p.sub q).x ∧ (p.sub q).x ≤ 2^29) ∧ (-2^29 ≤ (p.sub q).y ∧ (p.sub q).y ≤ 2^29) ∧ -2^29 ≤ (p.sub q).z ∧ (p.sub q).z ≤ 2^29 := by
    intro p q hp hq; simp only [P.sub]; omega
  have hu := sub b a hb ha; have hv := sub c a hc ha; have hw := sub c b hc hb
  have hn : ((b.sub a).cross (c.sub a)).within (2^59) = true := by
    rw [P.within_iff]
    obtain ⟨⟨u1, u2⟩, ⟨u3, u4⟩, u5, u6⟩ := hu; obtain ⟨⟨v1, v2⟩, ⟨v3, v4⟩, v5, v6⟩ := hv
    have yz := times_within u3 u4 v5 v6; have zy := times_within u5 u6 v3 v4; have zx := times_within u5 u6 v1 v2
    have xz := times_within u1 u2 v5 v6; have xy := times_within u1 u2 v3 v4; have yx := times_within u3 u4 v1 v2
    simp only [P.cross]; omega
  have nn := (square_fits _ _ hn).2
  have ll := times_within (a := s.low) (b := s.low) (m := 2^61) (n := 2^61) (by omega) l1 (by omega) l1
  have hh := times_within (a := s.high) (b := s.high) (m := 2^61) (n := 2^61) (by omega) h1 (by omega) h1
  have ew := times_within (a := e) (b := s.way) (m := 2^20) (n := 2^32) (by omega) e1 (by omega) way.2
  have ew0 := Int.mul_nonneg e0 way.1
  have sq := times_within (a := e*s.way) (b := e*s.way) (m := 2^52) (n := 2^52) (by omega) (by omega) (by omega) (by omega)
  have sq0 := Int.mul_nonneg ew0 ew0
  have cu := times_within (a := e) (b := (e*s.way)*(e*s.way)) (m := 2^20) (n := 2^104) (by omega) e1 (by omega) (by omega)
  have cu0 := Int.mul_nonneg e0 sq0
  have eh := times_within (a := e) (b := s.high) (m := 2^20) (n := 2^61) (by omega) e1 (by omega) h1
  have eh0 := Int.mul_nonneg e0 h0
  have ee := times_within (a := e) (b := e*s.way) (m := 2^20) (n := 2^52) (by omega) e1 (by omega) (by omega)
  have ee0 := Int.mul_nonneg e0 ew0
  refine ⟨by rw [P.within_iff]; exact hu, by rw [P.within_iff]; exact hv, by rw [P.within_iff]; exact hw, hn, by omega, by omega, by omega, by omega, by simp only [Around.rest]; omega, fun r0 => ?_⟩
  have low := Int.mul_nonneg r0 l0
  have less := Int.mul_nonneg (show 0 ≤ most - s.rest e most by simp only [Around.rest]; omega) l0
  rw [Int.sub_mul] at less; omega

/-! ## A triangle with sides of 3, 4 and 5 thousand ticks, and ten ticks round it -/
/-- Both sides of it take 10 · 12,000,000, its sides 2 · 100 · 12,000, and its corners 1000 · 144,000,000 / 12,000,000. -/
def set345 : Around := ⟨12000000, 12000000, (3000, 5000, 4000)⟩
theorem round_enough : roundMost 10 122412000 set345 ⟨0, 0, 0⟩ ⟨3000, 0, 0⟩ ⟨0, 4000, 0⟩ = true := by decide +kernel
theorem round_too_little : roundMost 10 122411999 set345 ⟨0, 0, 0⟩ ⟨3000, 0, 0⟩ ⟨0, 4000, 0⟩ = false := by decide +kernel
end Geo

#print axioms Geo.round_fits
#print axioms Geo.round_enough
#print axioms Geo.round_too_little
