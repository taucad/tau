/-!
# Sums and squares

A stiffness is a square table of numbers `A`, and what it stores is `quad n A x x`. This file says how to find out that such a
table never gives a negative number, by taking away one square at a time. The Rust code does the same steps with numbers that are
rounded outwards.
-/
namespace Analysis

/-- Adding up over a list. -/
def sum {A : Type} (l : List A) (f : A → Rat) : Rat := l.foldr (fun a s => f a + s) 0

theorem sum_cons {A : Type} (a : A) (l : List A) (f : A → Rat) : sum (a :: l) f = f a + sum l f := rfl

theorem sum_add {A : Type} (l : List A) (f g : A → Rat) : sum l (fun a => f a + g a) = sum l f + sum l g := by
  induction l with | nil => simp only [sum, List.foldr]; grind | cons a l h => simp only [sum_cons, h]; grind

theorem sum_sub {A : Type} (l : List A) (f g : A → Rat) : sum l (fun a => f a - g a) = sum l f - sum l g := by
  induction l with | nil => simp only [sum, List.foldr]; grind | cons a l h => simp only [sum_cons, h]; grind

theorem sum_mul {A : Type} (l : List A) (c : Rat) (f : A → Rat) : sum l (fun a => c * f a) = c * sum l f := by
  induction l with | nil => simp only [sum, List.foldr]; grind | cons a l h => simp only [sum_cons, h]; grind

theorem sum_le {A : Type} (l : List A) (f g : A → Rat) (h : ∀ a, a ∈ l → f a ≤ g a) : sum l f ≤ sum l g := by
  induction l with
  | nil => exact Rat.le_refl
  | cons a l ih =>
    have := h a (by simp); have := ih fun b hb => h b (by simp [hb])
    simp only [sum_cons]; grind

theorem sum_eq {A : Type} (l : List A) (f g : A → Rat) (h : ∀ a, a ∈ l → f a = g a) : sum l f = sum l g := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [sum_cons, h a (by simp), ih fun b hb => h b (by simp [hb])]

theorem sum_zero {A : Type} (l : List A) : sum l (fun _ => (0 : Rat)) = 0 := by
  induction l with | nil => rfl | cons a l h => simp only [sum_cons, h]; grind

theorem sum_swap {A B : Type} (l : List A) (r : List B) (f : A → B → Rat) :
    sum l (fun a => sum r (f a)) = sum r fun b => sum l fun a => f a b := by
  induction l with
  | nil => simp only [sum, List.foldr]; exact (sum_zero r).symm
  | cons a l h => simp only [sum_cons, h, sum_add]

theorem sum_append {A : Type} (l r : List A) (g : A → Rat) : sum (l ++ r) g = sum l g + sum r g := by
  induction l with | nil => simp only [sum, List.nil_append, List.foldr]; grind | cons a l ih => simp only [List.cons_append, sum_cons, ih]; grind

theorem sum_last (n : Nat) (g : Nat → Rat) : sum (List.range (n + 1)) g = sum (List.range n) g + g n := by
  rw [List.range_succ, sum_append]; simp only [sum, List.foldr]; grind

/-- Picking one place out of a list of places gives what is there. -/
theorem sum_pick (n i : Nat) (f : Nat → Rat) (h : i < n) : sum (List.range n) (fun j => if i = j then f j else 0) = f i := by
  induction n with
  | zero => omega
  | succ n ih =>
    rw [sum_last]
    by_cases e : i = n
    · subst e
      rw [sum_eq _ _ (fun _ => 0) fun j hj => by have := List.mem_range.mp hj; rw [ite_eq_right (by omega)], sum_zero]; grind
    · rw [ih (by omega), ite_eq_right e]; grind

theorem sum_join (n m : Nat) (g : Nat → Rat) : sum (List.range (n + m)) g = sum (List.range n) g + sum (List.range m) fun i => g (n + i) := by
  induction m with
  | zero => simp only [Nat.add_zero, List.range_zero, sum, List.foldr]; grind
  | succ m ih => rw [← Nat.add_assoc, sum_last, ih, sum_last]; grind

theorem square_nonneg (x : Rat) : 0 ≤ x ^ 2 := Lean.Grind.OrderedRing.sq_nonneg

/-! ## Tables -/

abbrev Table := Nat → Nat → Rat

def quad (n : Nat) (A : Table) (x y : Nat → Rat) : Rat :=
  sum (List.range n) fun i => sum (List.range n) fun j => A i j * (x i * y j)

def Mirror (A : Table) : Prop := ∀ i j, A i j = A j i

/-- A table seen in another order, or a part of it. -/
def Table.pick (A : Table) (at_ : Nat → Nat) : Table := fun i j => A (at_ i) (at_ j)
def Table.times (A : Table) (s : Rat) : Table := fun i j => A i j * s

/-- What is left once the square that value `n` is in has been taken away. -/
def Table.less (A : Table) (n : Nat) : Table := fun i j => A i j - A i n * A n j / A n n

theorem quad_mirror {n : Nat} {A : Table} (h : Mirror A) (x y : Nat → Rat) : quad n A x y = quad n A y x := by
  simp only [quad]; rw [sum_swap]
  exact sum_eq _ _ _ fun i _ => sum_eq _ _ _ fun j _ => by rw [h j i]; grind

theorem quad_sub (n : Nat) (A : Table) (x y z : Nat → Rat) : quad n A (fun i => x i - y i) z = quad n A x z - quad n A y z := by
  simp only [quad, ← sum_sub]
  exact sum_eq _ _ _ fun i _ => sum_eq _ _ _ fun j _ => by grind

theorem quad_times (n : Nat) (A : Table) (s : Rat) (x y : Nat → Rat) : quad n (A.times s) x y = s * quad n A x y := by
  simp only [quad, ← sum_mul, Table.times]
  exact sum_eq _ _ _ fun i _ => sum_eq _ _ _ fun j _ => by grind

theorem quad_scale (n : Nat) (A : Table) (s : Rat) (x : Nat → Rat) : quad n A (fun i => s * x i) (fun i => s * x i) = s ^ 2 * quad n A x x := by
  simp only [quad, ← sum_mul]
  exact sum_eq _ _ _ fun i _ => sum_eq _ _ _ fun j _ => by grind

theorem quad_same {n : Nat} {A B : Table} {x y : Nat → Rat} (hA : ∀ i j, i < n → j < n → A i j = B i j) (hx : ∀ i, i < n → x i = y i) :
    quad n A x x = quad n B y y := by
  simp only [quad]
  exact sum_eq _ _ _ fun i hi => sum_eq _ _ _ fun j hj => by
    have hi := List.mem_range.mp hi; have hj := List.mem_range.mp hj
    rw [hA i j hi hj, hx i hi, hx j hj]

theorem Table.less_mirror {A : Table} (h : Mirror A) (n : Nat) : Mirror (A.less n) := fun i j => by
  simp only [Table.less]; rw [h i j, h i n, h n j]; grind

theorem Table.pick_mirror {A : Table} (h : Mirror A) (f : Nat → Nat) : Mirror (A.pick f) := fun _ _ => h _ _
theorem Table.times_mirror {A : Table} (h : Mirror A) (s : Rat) : Mirror (A.times s) := fun i j => by
  simp only [Table.times]; rw [h i j]

/-- One square is taken away, and the rest does not know of value `n`. -/
theorem quad_less {n : Nat} {A : Table} (h : Mirror A) (p : A n n ≠ 0) (x : Nat → Rat) :
    quad (n + 1) A x x = A n n * (x n + sum (List.range n) (fun j => A n j * x j) / A n n) ^ 2 + quad n (A.less n) x x := by
  have inv : A n n * (A n n)⁻¹ = 1 := Rat.mul_inv_cancel _ p
  have a : quad (n + 1) A x x = quad n A x x + 2 * x n * sum (List.range n) (fun j => A n j * x j) + A n n * x n ^ 2 := by
    have e : sum (List.range n) (fun i => A i n * (x i * x n)) = x n * sum (List.range n) fun j => A n j * x j := by
      rw [← sum_mul]; exact sum_eq _ _ _ fun i _ => by rw [h i n]; grind
    have e' : sum (List.range n) (fun j => A n j * (x n * x j)) = x n * sum (List.range n) fun j => A n j * x j := by
      rw [← sum_mul]; exact sum_eq _ _ _ fun i _ => by grind
    simp only [quad, sum_last, sum_add]; rw [e, e']; grind
  have b : quad n (A.less n) x x = quad n A x x - (sum (List.range n) fun j => A n j * x j) ^ 2 * (A n n)⁻¹ := by
    have t : quad n (A.less n) x x = quad n A x x
        - sum (List.range n) fun i => (A n i * x i * (A n n)⁻¹) * sum (List.range n) fun j => A n j * x j := by
      simp only [quad, ← sum_sub, ← sum_mul]
      exact sum_eq _ _ _ fun i _ => sum_eq _ _ _ fun j _ => by simp only [Table.less, Rat.div_def]; rw [h i n]; grind
    rw [t, sum_eq (List.range n) (fun i => (A n i * x i * (A n n)⁻¹) * sum (List.range n) fun j => A n j * x j)
      (fun i => ((A n n)⁻¹ * sum (List.range n) fun j => A n j * x j) * (A n i * x i)) fun i _ => by grind, sum_mul]
    grind
  rw [a, b, Rat.div_def]
  generalize sum (List.range n) (fun j => A n j * x j) = S at *
  generalize (A n n)⁻¹ = w at *
  grind

/-- Every square that is taken away, from the last value to the first, has a number above zero in front of it. -/
def Firm : Nat → Table → Prop
  | 0, _ => True
  | n + 1, A => 0 < A n n ∧ Firm n (A.less n)

theorem firm_nonneg {n : Nat} {A : Table} (h : Mirror A) (f : Firm n A) (x : Nat → Rat) : 0 ≤ quad n A x x := by
  induction n generalizing A with
  | zero => exact Rat.le_refl
  | succ n ih =>
    rw [quad_less h (by have := f.1; grind)]
    have := ih (Table.less_mirror h n) f.2
    have := Rat.mul_nonneg (Rat.le_of_lt f.1) (square_nonneg (x n + sum (List.range n) (fun j => A n j * x j) / A n n))
    grind

/-- With the last value free to settle, what is left is the least there can be, and it is reached. -/
theorem less_least {n : Nat} {A : Table} (h : Mirror A) (p : 0 < A n n) (x : Nat → Rat) : quad n (A.less n) x x ≤ quad (n + 1) A x x := by
  rw [quad_less h (by grind)]
  have := Rat.mul_nonneg (Rat.le_of_lt p) (square_nonneg (x n + sum (List.range n) (fun j => A n j * x j) / A n n))
  grind

theorem less_reached {n : Nat} {A : Table} (h : Mirror A) (p : 0 < A n n) (x : Nat → Rat) :
    ∃ t, quad (n + 1) A (fun i => if i = n then t else x i) (fun i => if i = n then t else x i) = quad n (A.less n) x x := by
  refine ⟨-(sum (List.range n) (fun j => A n j * x j) / A n n), ?_⟩
  rw [quad_less h (by grind)]
  have s : sum (List.range n) (fun j => A n j * if j = n then -(sum (List.range n) (fun j => A n j * x j) / A n n) else x j)
      = sum (List.range n) fun j => A n j * x j :=
    sum_eq _ _ _ fun j hj => by have := List.mem_range.mp hj; rw [ite_eq_right (by omega)]
  have q : quad n (A.less n) (fun i => if i = n then -(sum (List.range n) (fun j => A n j * x j) / A n n) else x i)
      (fun i => if i = n then -(sum (List.range n) (fun j => A n j * x j) / A n n) else x i) = quad n (A.less n) x x :=
    quad_same (fun _ _ _ _ => rfl) fun i hi => ite_eq_right (by omega)
  rw [s, q]; simp only [ite_true]; grind

/-! ## What forces can do -/

/-- Whatever `x` does, the work of `y` on it is paid for by its energy and by what `J` asks for `y`. -/
def Pays (n : Nat) (K J : Table) : Prop :=
  ∀ x y : Nat → Rat, 2 * sum (List.range n) (fun i => x i * y i) ≤ quad n K x x + quad n J y y

/-- Both tables in one, with the work between them. -/
def tied (n : Nat) (K J : Table) : Table := fun i j =>
  if i < n then if j < n then K i j else if j = n + i then -1 else 0
  else if j < n then if i = n + j then -1 else 0 else J (i - n) (j - n)

theorem tied_mirror {n : Nat} {K J : Table} (hK : Mirror K) (hJ : Mirror J) : Mirror (tied n K J) := fun i j => by
  simp only [tied]; have := hK i j; have := hJ (i - n) (j - n); grind

/-- So to know that `J` asks for enough, take squares away from the two in one. This is what the Rust code does. -/
theorem firm_pays {n : Nat} {K J : Table} (hK : Mirror K) (hJ : Mirror J) (f : Firm (n + n) (tied n K J)) : Pays n K J := by
  intro x y
  have h := firm_nonneg (tied_mirror hK hJ) f fun i => if i < n then x i else y (i - n)
  have e : quad (n + n) (tied n K J) (fun i => if i < n then x i else y (i - n)) (fun i => if i < n then x i else y (i - n))
      = quad n K x x + quad n J y y - 2 * sum (List.range n) fun i => x i * y i := by
    have one (i : Nat) (hi : i < n) : sum (List.range n) (fun j => tied n K J i (n + j) * (x i * y j)) = -(x i * y i) := by
      rw [← sum_pick n i (fun j => -(x i * y j)) hi]
      exact sum_eq _ _ _ fun j hj => by have := List.mem_range.mp hj; simp only [tied]; grind
    have two (i : Nat) (hi : i < n) : sum (List.range n) (fun j => tied n K J (n + i) j * (y i * x j)) = -(x i * y i) := by
      rw [show -(x i * y i) = -(y i * x i) by grind, ← sum_pick n i (fun j => -(y i * x j)) hi]
      exact sum_eq _ _ _ fun j hj => by have := List.mem_range.mp hj; simp only [tied]; grind
    have r1 : sum (List.range n) (fun i => sum (List.range (n + n)) fun j =>
        tied n K J i j * ((if i < n then x i else y (i - n)) * (if j < n then x j else y (j - n))))
        = quad n K x x - sum (List.range n) fun i => x i * y i := by
      simp only [quad, ← sum_sub]
      exact sum_eq _ _ _ fun i hi => by
        have hi := List.mem_range.mp hi
        rw [sum_join, show ∀ a b : Rat, a - b = a + -b from fun a b => by grind, ← one i hi]; congr 1
        · exact sum_eq _ _ _ fun j hj => by have := List.mem_range.mp hj; simp only [tied, hi, this, ite_true]
        · exact sum_eq _ _ _ fun j hj => by
            simp only [hi, ite_true, show ¬ n + j < n by omega, ite_false, show n + j - n = j by omega]
    have r2 : sum (List.range n) (fun i => sum (List.range (n + n)) fun j =>
        tied n K J (n + i) j * ((if n + i < n then x (n + i) else y (n + i - n)) * (if j < n then x j else y (j - n))))
        = quad n J y y - sum (List.range n) fun i => x i * y i := by
      simp only [quad, ← sum_sub]
      exact sum_eq _ _ _ fun i hi => by
        have hi := List.mem_range.mp hi
        rw [sum_join, show ∀ a b : Rat, a - b = -b + a from fun a b => by grind, ← two i hi]; congr 1
        · exact sum_eq _ _ _ fun j hj => by
            have := List.mem_range.mp hj
            simp only [this, ite_true, show ¬ n + i < n by omega, ite_false, show n + i - n = i by omega]
        · exact sum_eq _ _ _ fun j hj => by
            simp only [tied, show ¬ n + i < n by omega, show ¬ n + j < n by omega, ite_false, show n + i - n = i by omega, show n + j - n = j by omega]
    show sum (List.range (n + n)) _ = _
    rw [sum_join, r1, r2]; grind
  rw [e] at h; grind

/-- With `a` times as much of the material, one over `a` of the price will do, or a little more. -/
theorem Pays.scaled {n : Nat} {K J : Table} (h : Pays n K J) {a b : Rat} (ha : 0 < a) (hab : 1 ≤ a * b) (x y : Nat → Rat) :
    2 * sum (List.range n) (fun i => x i * y i) ≤ a * quad n K x x + b * quad n J y y := by
  have p := h x fun i => a⁻¹ * y i
  have z := h (fun _ => 0) y
  have e : quad n K (fun _ => 0) (fun _ => 0) = 0 := by have := quad_scale n K 0 fun _ => 0; grind
  have e' : sum (List.range n) (fun i => (0 : Rat) * y i) = 0 := by rw [sum_mul]; grind
  rw [e, e'] at z
  have w : a * a⁻¹ = 1 := Rat.mul_inv_cancel _ (by grind)
  rw [quad_scale, show sum (List.range n) (fun i => x i * (a⁻¹ * y i)) = a⁻¹ * sum (List.range n) fun i => x i * y i by
    rw [← sum_mul]; exact sum_eq _ _ _ fun i _ => by grind] at p
  have ip : 0 < a⁻¹ := Rat.inv_pos.mpr ha
  have bb : a⁻¹ ≤ b := by
    have := Rat.mul_le_mul_of_nonneg_left hab (Rat.le_of_lt ip)
    rw [show a⁻¹ * (a * b) = (a * a⁻¹) * b by grind, w] at this; grind
  have more := Rat.mul_nonneg (show 0 ≤ b - a⁻¹ by grind) (show 0 ≤ quad n J y y by grind)
  have q := Rat.mul_le_mul_of_nonneg_left p (Rat.le_of_lt ha)
  generalize quad n K x x = Q at *; generalize quad n J y y = R at *; generalize sum (List.range n) (fun i => x i * y i) = S at *
  rw [show a * (2 * (a⁻¹ * S)) = (a * a⁻¹) * (2 * S) by grind, show a * (Q + a⁻¹ ^ 2 * R) = a * Q + (a * a⁻¹) * (a⁻¹ * R) by grind, w] at q
  grind

end Analysis

#print axioms Analysis.sum_cons
#print axioms Analysis.sum_add
#print axioms Analysis.sum_sub
#print axioms Analysis.sum_mul
#print axioms Analysis.sum_le
#print axioms Analysis.sum_eq
#print axioms Analysis.sum_zero
#print axioms Analysis.sum_swap
#print axioms Analysis.sum_append
#print axioms Analysis.sum_last
#print axioms Analysis.sum_pick
#print axioms Analysis.sum_join
#print axioms Analysis.square_nonneg
#print axioms Analysis.quad_mirror
#print axioms Analysis.quad_sub
#print axioms Analysis.quad_times
#print axioms Analysis.quad_scale
#print axioms Analysis.quad_same
#print axioms Analysis.Table.less_mirror
#print axioms Analysis.Table.pick_mirror
#print axioms Analysis.Table.times_mirror
#print axioms Analysis.quad_less
#print axioms Analysis.firm_nonneg
#print axioms Analysis.less_least
#print axioms Analysis.less_reached
#print axioms Analysis.tied_mirror
#print axioms Analysis.firm_pays
#print axioms Analysis.Pays.scaled
