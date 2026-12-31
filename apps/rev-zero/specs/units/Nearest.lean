/-!
# Rounding once, for numbers of any length

`nearest` is `nearest` of `core/src/protocol/units.rs`, line for line: Rust's
`div_euclid` and `rem_euclid` are Lean's `/` and `%` on `Int` where the divisor is above nothing.
-/
namespace Nearest

def nearest (n d : Int) : Int := if n % d ≥ d - n % d then n / d + 1 else n / d

/-- Off by a half at most. -/
theorem nearest_is_nearest (n d : Int) (h : 0 < d) :
    -d < 2 * (nearest n d * d - n) ∧ 2 * (nearest n d * d - n) ≤ d := by
  have split : n / d * d + n % d = n := by rw [Int.mul_comm]; exact Int.mul_ediv_add_emod n d
  have low := Int.emod_nonneg n (Int.ne_of_gt h)
  have high := Int.emod_lt_of_pos n h
  have next : (n / d + 1) * d = n / d * d + d := by rw [Int.add_mul, Int.one_mul]
  unfold nearest
  split <;> omega

/-- No other whole number is that near. -/
theorem only_one_is_nearest (n d m : Int) (h : 0 < d) (low : -d < 2 * (m * d - n)) (high : 2 * (m * d - n) ≤ d) :
    nearest n d = m := by
  have ⟨l, u⟩ := nearest_is_nearest n d h
  have apart : (m - nearest n d) * d = m * d - nearest n d * d := Int.sub_mul ..
  rcases Int.lt_trichotomy m (nearest n d) with less | same | more
  · have : (m - nearest n d) * d ≤ (-1) * d := Int.mul_le_mul_of_nonneg_right (by omega) (Int.le_of_lt h)
    omega
  · exact same.symm
  · have : 1 * d ≤ (m - nearest n d) * d := Int.mul_le_mul_of_nonneg_right (by omega) (Int.le_of_lt h)
    omega

/-- What is shown, typed back as it stands and shown again, is the same, however often: `d / n` ticks lie between two
numbers on the screen, and that has to be more than one tick. The value itself is a count of ticks of any size. -/
theorem no_creeping (value n d : Int) (hn : 0 < n) (coarser : n < d) :
    let seen := nearest (value * n) d
    nearest (nearest (seen * d) n * n) d = seen := by
  intro seen
  have ⟨l, u⟩ := nearest_is_nearest (seen * d) n hn
  apply only_one_is_nearest _ _ _ (by omega) <;> omega

/-- A number typed in ticks of the model's own unit is that number. -/
theorem own_unit_is_exact (value : Int) : nearest value 1 = value := by
  apply only_one_is_nearest <;> omega

/-- And one that comes out whole in the other unit does so exactly: 1/64 in is 396 875 ticks. -/
theorem whole_is_exact (m d : Int) (h : 0 < d) : nearest (m * d) d = m := by
  apply only_one_is_nearest <;> omega

end Nearest

#print axioms Nearest.nearest_is_nearest
#print axioms Nearest.only_one_is_nearest
#print axioms Nearest.no_creeping
#print axioms Nearest.own_unit_is_exact
#print axioms Nearest.whole_is_exact
