/-!
# Words that fade in get only stronger, and a bubble grows evenly

`core/src/protocol/pour.rs` uncovers an answer along its lines. What stands at a place `p` between the edge `u`, up to
which all is there in full, and the edge `f`, from which nothing is seen, is drawn `(f - p) / (f - u)` strong. Both edges
move with every picture, at speeds that change. Kani proves that neither ever goes back. This is why no word then gets
weaker again, wherever the edges go and however far: that is a product of two numbers that change, which it cannot follow
for all sizes.

A bubble's height grows with the front too, by a part of what the next line adds. `evenly` bounds what one picture adds.
-/
namespace Fade

/-- `part` in `pour.rs`: what `length` is, as `place` is of `whole`. -/
def part (length place whole : Nat) : Nat := length * place / whole

/-- `strength` in `pour.rs`, for a place that lies between the edges. -/
def strength (f u p : Nat) : Nat := part 1000 (f - p) (f - u)

/-- One division is no more than another when the products say so. -/
theorem div_le {a b c d : Nat} (hb : 0 < b) (hd : 0 < d) (h : a * d ≤ c * b) : a / b ≤ c / d := by
  rw [Nat.le_div_iff_mul_le hd]
  have one : a / b * b ≤ a := Nat.div_mul_le_self a b
  have two : a / b * d * b ≤ c * b := calc
    a / b * d * b = a / b * b * d := by rw [Nat.mul_right_comm]
    _ ≤ a * d := Nat.mul_le_mul_right d one
    _ ≤ c * b := h
  exact Nat.le_of_mul_le_mul_right two hb

/-- No word gets weaker while the two edges go on. -/
theorem stronger {f u f' u' p : Nat} (hu : u ≤ u') (hf : f ≤ f') (hp : u' ≤ p) (hs : p < f) :
    strength f u p ≤ strength f' u' p := by
  unfold strength part
  obtain ⟨x, hx⟩ : ∃ x, f = p + x := ⟨f - p, by omega⟩
  obtain ⟨d, hd⟩ : ∃ d, f' = p + x + d := ⟨f' - f, by omega⟩
  obtain ⟨w, hw⟩ : ∃ w, p = u' + w := ⟨p - u', by omega⟩
  obtain ⟨v, hv⟩ : ∃ v, u' = u + v := ⟨u' - u, by omega⟩
  have e1 : f - p = x := by omega
  have e2 : f - u = x + w + v := by omega
  have e3 : f' - p = x + d := by omega
  have e4 : f' - u' = x + d + w := by omega
  rw [e1, e2, e3, e4]
  apply div_le (by omega) (by omega)
  have key : x * (x + d + w) ≤ (x + d) * (x + w + v) := by
    have expand : (x + d) * (x + w + v) = x * (x + d + w) + (d * w + (x + d) * v) := by
      simp only [Nat.add_mul, Nat.mul_add, Nat.mul_comm d x]
      omega
    omega
  calc 1000 * x * (x + d + w) = 1000 * (x * (x + d + w)) := Nat.mul_assoc ..
    _ ≤ 1000 * ((x + d) * (x + w + v)) := Nat.mul_le_mul_left 1000 key
    _ = 1000 * (x + d) * (x + w + v) := (Nat.mul_assoc ..).symm

/-- It is never more than whole. -/
theorem at_most_whole {f u p : Nat} (hu : u ≤ p) (hs : p < f) : strength f u p ≤ 1000 := by
  unfold strength part
  apply Nat.div_le_of_le_mul
  rw [Nat.mul_comm (f - u)]
  exact Nat.mul_le_mul_left 1000 (by omega)

/-- While the front goes `d` further in a line, the bubble's height grows by a quarter of that and one unit at most, because
no line is shorter than four times what the next one adds (`line_length`). -/
theorem evenly {more i d long : Nat} (hl : 4 * more ≤ long) (h0 : 0 < long) :
    part more (i + d) long ≤ part more i long + d / 4 + 1 := by
  unfold part
  rw [Nat.mul_add]
  have quarter : more * d / long ≤ d / 4 := by
    apply div_le h0 (by omega)
    calc more * d * 4 = 4 * more * d := by rw [Nat.mul_comm (more * d), Nat.mul_assoc]
      _ ≤ long * d := Nat.mul_le_mul_right d hl
      _ = d * long := Nat.mul_comm ..
  have split : (more * i + more * d) / long ≤ more * i / long + more * d / long + 1 := by
    apply Nat.le_of_lt_succ
    rw [Nat.div_lt_iff_lt_mul h0]
    have a := Nat.lt_div_mul_add (a := more * i) h0
    have b := Nat.lt_div_mul_add (a := more * d) h0
    have e : (more * i / long + more * d / long + 1).succ * long
        = more * i / long * long + long + (more * d / long * long + long) := by
      simp only [Nat.succ_eq_add_one, Nat.add_mul, Nat.one_mul]
      omega
    omega
  omega

end Fade

#print axioms Fade.div_le
#print axioms Fade.stronger
#print axioms Fade.at_most_whole
#print axioms Fade.evenly
