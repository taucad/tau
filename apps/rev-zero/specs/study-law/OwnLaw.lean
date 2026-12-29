/-!
# An equation of a project's own gives no energy from nothing

A study can say for itself what a material does: a matrix `d` that turns a slope, or a strain, into what flows, or
pulls. `core/src/study/law.rs` takes the last row and column out of `d`, looks at the number in its corner, and goes on
with what is left. It does so with exact fractions. This is why the matrix may be used when every corner was above 0.

A cube of the grid adds up the energy at a few points inside it, and a part adds up its cubes. So neither gives energy
from nothing (`added`), and only a slope of zero costs none (`costs`).
-/
namespace OwnLaw

def sum : Nat → (Nat → Rat) → Rat
  | 0, _ => 0
  | n + 1, f => sum n f + f n

/-- The energy of a slope `x`, twice over. -/
def energy (n : Nat) (d : Nat → Nat → Rat) (x : Nat → Rat) : Rat := sum n fun i => sum n fun j => x i * d i j * x j

/-- What is left of `d` without its row and column `n`. -/
def left (n : Nat) (d : Nat → Nat → Rat) (i j : Nat) : Rat := d i j - d i n * d n j / d n n

/-- What `law.rs` looks at: the last corner is above 0, and so is every corner of what is left. -/
def Sound : Nat → (Nat → Nat → Rat) → Prop
  | 0, _ => True
  | n + 1, d => 0 < d n n ∧ Sound n (left n d)

def Mirrored (d : Nat → Nat → Rat) : Prop := ∀ i j, d i j = d j i

theorem sum_add (n : Nat) (f g : Nat → Rat) : sum n (fun i => f i + g i) = sum n f + sum n g := by
  induction n with
  | zero => simp only [sum]; grind
  | succ n ih => simp only [sum, ih]; grind

theorem sum_times (n : Nat) (c : Rat) (f : Nat → Rat) : sum n (fun i => c * f i) = c * sum n f := by
  induction n with
  | zero => simp [sum]
  | succ n ih => simp only [sum, ih]; grind

theorem sum_same {n : Nat} {f g : Nat → Rat} (h : ∀ i, f i = g i) : sum n f = sum n g := by
  rw [show f = g from funext h]

theorem mirrored_left {n : Nat} {d : Nat → Nat → Rat} (h : Mirrored d) : Mirrored (left n d) := by
  intro i j
  simp only [left]
  rw [h i j, h i n, h n j]
  grind

/-- The energy is a square, times the corner, and the energy of what is left. -/
theorem split {n : Nat} {d : Nat → Nat → Rat} (h : Mirrored d) (corner : d n n ≠ 0) (x : Nat → Rat) :
    energy (n + 1) d x = d n n * (x n + sum n (fun j => d n j * x j) / d n n) ^ 2 + energy n (left n d) x := by
  have rows : energy n (left n d) x =
      energy n d x - sum n (fun j => d n j * x j) * sum n (fun j => d n j * x j) / d n n := by
    have inner : ∀ i, sum n (fun j => x i * left n d i j * x j) =
        sum n (fun j => x i * d i j * x j) + (- (sum n (fun j => d n j * x j) / d n n)) * (d n i * x i) := by
      intro i
      have : ∀ j, x i * left n d i j * x j = x i * d i j * x j + (- (x i * d n i / d n n)) * (d n j * x j) := by
        intro j
        simp only [left]
        rw [h i n]
        grind
      rw [sum_same this, sum_add, sum_times]
      grind
    simp only [energy]
    rw [sum_same inner, sum_add, sum_times]
    grind
  have last : energy (n + 1) d x = energy n d x + 2 * x n * sum n (fun j => d n j * x j) + x n * d n n * x n := by
    have column : ∀ i, sum (n + 1) (fun j => x i * d i j * x j) = sum n (fun j => x i * d i j * x j) + x n * (d n i * x i) := by
      intro i
      simp only [sum]
      rw [h i n]
      grind
    have row : sum n (fun j => x n * d n j * x j) = x n * sum n (fun j => d n j * x j) := by
      rw [← sum_times]
      exact sum_same fun j => by grind
    simp only [energy]
    rw [show ∀ f : Nat → Rat, sum (n + 1) f = sum n f + f n from fun _ => rfl, sum_same column, sum_add, sum_times]
    simp only [sum]
    rw [row]
    grind
  rw [last, rows]
  grind

theorem square (x : Rat) : 0 ≤ x ^ 2 := Lean.Grind.OrderedRing.sq_nonneg

/-- No slope gives energy. -/
theorem sound : ∀ (n : Nat) (d : Nat → Nat → Rat), Mirrored d → Sound n d → ∀ x, 0 ≤ energy n d x
  | 0, _, _, _, _ => by simp [energy, sum]
  | n + 1, d, h, ⟨corner, rest⟩, x => by
    rw [split h (by grind) x]
    have := sound n (left n d) (mirrored_left h) rest x
    have := Rat.mul_nonneg (Rat.le_of_lt corner) (square (x n + sum n (fun j => d n j * x j) / d n n))
    grind

/-- Only no slope at all costs nothing. So a part that is held has one answer. -/
theorem costs : ∀ (n : Nat) (d : Nat → Nat → Rat), Mirrored d → Sound n d → ∀ x, energy n d x = 0 → ∀ i, i < n → x i = 0
  | 0, _, _, _, _, _ => by intro i hi; omega
  | n + 1, d, h, ⟨corner, rest⟩, x, free => by
    have e := split (n := n) h (Rat.ne_of_gt corner) x
    have below := sound n (left n d) (mirrored_left h) rest x
    have above := Rat.mul_nonneg (Rat.le_of_lt corner) (square (x n + sum n (fun j => d n j * x j) / d n n))
    have zero : energy n (left n d) x = 0 := by grind
    have others := costs n (left n d) (mirrored_left h) rest x zero
    have quiet : ∀ m, m ≤ n → sum m (fun j => d n j * x j) = 0 := by
      intro m
      induction m with
      | zero => intro _; rfl
      | succ m ih =>
        intro hm
        simp only [sum]
        rw [ih (by omega), others m (by omega)]
        grind
    have own : x n = 0 := by
      have whole := quiet n (Nat.le_refl n)
      rw [whole, zero] at e
      have : d n n * (x n * x n) = 0 := by grind
      have : x n * x n = 0 := by
        rcases Rat.mul_eq_zero.mp this with h | h
        · grind
        · exact h
      rcases Rat.mul_eq_zero.mp this with h | h <;> exact h
    intro i hi
    by_cases last : i = n
    · rw [last]; exact own
    · exact others i (by omega)

/-- A cube adds up points with weights that are not negative, and a part adds up cubes. -/
theorem added {n : Nat} {d : Nat → Nat → Rat} (h : Mirrored d) (s : Sound n d) (count : Nat) (weight : Nat → Rat)
    (w : ∀ p, 0 ≤ weight p) (slope : Nat → Nat → Rat) : 0 ≤ sum count (fun p => weight p * energy n d (slope p)) := by
  induction count with
  | zero => simp [sum]
  | succ m ih =>
    have := Rat.mul_nonneg (w m) (sound n d h s (slope m))
    simp only [sum]
    grind

end OwnLaw

#print axioms OwnLaw.sum_add
#print axioms OwnLaw.sum_times
#print axioms OwnLaw.sum_same
#print axioms OwnLaw.mirrored_left
#print axioms OwnLaw.split
#print axioms OwnLaw.square
#print axioms OwnLaw.sound
#print axioms OwnLaw.costs
#print axioms OwnLaw.added
