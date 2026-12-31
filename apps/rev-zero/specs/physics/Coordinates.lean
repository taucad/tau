import Core
/-!
# The coordinates are the solver's to choose, and so is the frame

A solver may count the motion of a model in coordinates of its own: the angles of a tree of frames, or the place of
every body, or what an observer in another frame sees. The speeds of the old coordinates are then sums of the new
ones, by a table `T` that can be undone. What a model means does not change: the same efforts solve it.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

/-- Picking one of the summands. -/
theorem sum_pick {n k : Nat} (hk : k < n) (p : Nat → K) :
    sum n (fun i => (if i = k then 1 else 0) * p i) = p k := by
  induction n with
  | zero => omega
  | succ n ih =>
    simp only [sum]
    by_cases c : k = n
    · subst c
      have none : sum k (fun i => (if i = k then (1 : K) else 0) * p i) = 0 :=
        sum_zero (fun i hi => by
          have : ¬ (i = k) := by omega
          simp only [this, ite_false]; grind)
      rw [none]
      simp only [ite_true]; grind
    · have : ¬ (n = k) := by omega
      rw [ih (by omega)]
      simp only [this, ite_false]; grind

/-- A primitive as other coordinates have it. The old speeds are `T` times the new ones, and the old second rates are
`T` times the new ones and `d` besides, which is there when `T` itself changes as things move. -/
def Seen.through (n : Nat) (T : Nat → Nat → K) (d : Nat → K) (s : Seen K) : Seen K where
  val := s.val
  row := fun j => sum n (fun i => s.row i * T i j)
  drift := s.drift + sum n (fun i => s.row i * d i)

theorem val_through (n : Nat) (T : Nat → Nat → K) (d : Nat → K) (see : G → Seen K) (m : Measure K G) :
    m.val (fun g => (see g).through n T d) = m.val see := by
  induction m with
  | prim g => rfl
  | times c m ih => simp only [Measure.val, ih]
  | plus a b iha ihb => simp only [Measure.val, iha, ihb]

theorem row_through (n : Nat) (T : Nat → Nat → K) (d : Nat → K) (see : G → Seen K) (m : Measure K G) (j : Nat) :
    m.row (fun g => (see g).through n T d) j = sum n (fun i => m.row see i * T i j) := by
  induction m with
  | prim g => rfl
  | times c m ih =>
    simp only [Measure.row, ih]
    rw [← sum_times]
    exact sum_same (fun i _ => by grind)
  | plus a b iha ihb =>
    simp only [Measure.row, iha, ihb]
    rw [← sum_add]
    exact sum_same (fun i _ => by grind)

theorem drift_through (n : Nat) (T : Nat → Nat → K) (d : Nat → K) (see : G → Seen K) (m : Measure K G) :
    m.drift (fun g => (see g).through n T d) = m.drift see + sum n (fun i => m.row see i * d i) := by
  induction m with
  | prim g => rfl
  | times c m ih =>
    simp only [Measure.drift, Measure.row, ih]
    rw [show (fun i => c * m.row see i * d i) = (fun i => c * (m.row see i * d i)) from funext (fun i => by grind),
      sum_times]
    grind
  | plus a b iha ihb =>
    simp only [Measure.drift, Measure.row, iha, ihb]
    rw [show (fun i => (a.row see i + b.row see i) * d i) = (fun i => a.row see i * d i + b.row see i * d i) from
      funext (fun i => by grind), sum_add]
    grind

/-- Rows times a table times new speeds is rows times old speeds. -/
theorem rows_through (n : Nat) (T : Nat → Nat → K) (row w : Nat → K) :
    sum n (fun j => sum n (fun i => row i * T i j) * w j) = sum n (fun i => row i * sum n (fun j => T i j * w j)) := by
  rw [sum_same (fun j _ => (sum_times_right n (w j) (fun i => row i * T i j)).symm), sum_swap]
  apply sum_same
  intro i _
  rw [← sum_times]
  exact sum_same (fun j _ => by grind)

/-- **A measure changes as fast, whatever the coordinates.** -/
theorem rate_through {n : Nat} {T : Nat → Nat → K} (d : Nat → K) (see : G → Seen K) {v w : Nat → K}
    (hv : ∀ i, i < n → v i = sum n (fun j => T i j * w j)) (m : Measure K G) :
    m.rate n (fun g => (see g).through n T d) w = m.rate n see v := by
  simp only [Measure.rate, row_through]
  rw [rows_through]
  exact sum_same (fun i hi => by rw [hv i hi])

theorem gain_through {n : Nat} {T : Nat → Nat → K} {d : Nat → K} (see : G → Seen K) {acc accw : Nat → K}
    (ha : ∀ i, i < n → acc i = sum n (fun j => T i j * accw j) + d i) (m : Measure K G) :
    m.gain n (fun g => (see g).through n T d) accw = m.gain n see acc := by
  simp only [Measure.gain, row_through, drift_through]
  rw [rows_through]
  have : sum n (fun i => m.row see i * acc i)
      = sum n (fun i => m.row see i * sum n (fun j => T i j * accw j)) + sum n (fun i => m.row see i * d i) := by
    rw [← sum_add]
    exact sum_same (fun i hi => by rw [ha i hi]; grind)
  rw [this]
  grind

/-- A moment as other coordinates have it. The efforts are the same. -/
def Moment.through (n : Nat) (T : Nat → Nat → K) (d w accw : Nat → K) (μ : Moment K G) : Moment K G where
  see := fun g => (μ.see g).through n T d
  v := w
  acc := accw
  eff := μ.eff
  gone := μ.gone

/-- What an element pushes with at a new coordinate is `T` times what it pushes with at the old ones. -/
theorem element_push_through (n : Nat) (T : Nat → Nat → K) (d w accw : Nat → K) (el : Element K G) (μ : Moment K G)
    (j : Nat) : el.push (μ.through n T d w accw) j = sum n (fun i => T i j * el.push μ i) := by
  unfold Element.push
  have each : ∀ c, (el.measure c).row (μ.through n T d w accw).see j * el.e (μ.through n T d w accw) c
      = sum n (fun i => T i j * ((el.measure c).row μ.see i * el.e μ c)) := by
    intro c
    simp only [Moment.through, Element.e, row_through]
    rw [← sum_times_right]
    exact sum_same (fun i _ => by grind)
  rw [sum_same (fun c _ => each c), sum_swap]
  exact sum_same (fun i _ => by rw [sum_times])

theorem push_through (n : Nat) (T : Nat → Nat → K) (d w accw : Nat → K) (model : List (Element K G)) (μ : Moment K G)
    (j : Nat) : push model (μ.through n T d w accw) j = sum n (fun i => T i j * push model μ i) := by
  unfold push
  rw [total_same (fun el _ => element_push_through n T d w accw el μ j), ← sum_total]
  exact sum_same (fun i _ => by rw [total_times])

/-- An element is kept in the new coordinates exactly when it is kept in the old. -/
theorem kept_through {n : Nat} {T : Nat → Nat → K} {d w accw : Nat → K} {μ : Moment K G}
    (hv : ∀ i, i < n → μ.v i = sum n (fun j => T i j * w j))
    (ha : ∀ i, i < n → μ.acc i = sum n (fun j => T i j * accw j) + d i) (el : Element K G) :
    el.Kept n (μ.through n T d w accw) ↔ el.Kept n μ := by
  have eh : el.h (μ.through n T d w accw) = el.h μ := funext (fun c => by
    simp only [Element.h, Moment.through, val_through])
  have er : el.r n (μ.through n T d w accw) = el.r n μ := funext (fun c => by
    simp only [Element.r, Moment.through]; exact rate_through d μ.see hv _)
  have ea : el.a n (μ.through n T d w accw) = el.a n μ := funext (fun c => by
    simp only [Element.a, Moment.through]; exact gain_through μ.see ha _)
  unfold Element.Kept
  rw [eh, er, ea]
  rfl

/-- **A model that is solved in one set of coordinates is solved in every other, by the same efforts.** -/
theorem solves_through {n : Nat} {T : Nat → Nat → K} {d w accw : Nat → K} {model : List (Element K G)} {μ : Moment K G}
    (hv : ∀ i, i < n → μ.v i = sum n (fun j => T i j * w j))
    (ha : ∀ i, i < n → μ.acc i = sum n (fun j => T i j * accw j) + d i)
    (s : Solves n model μ) : Solves n model (μ.through n T d w accw) := by
  refine ⟨fun el h => (kept_through hv ha el).2 (s.1 el h), fun j _ => ?_⟩
  rw [push_through]
  exact sum_zero (fun i hi => by rw [s.2 i hi]; grind)

/-- **And back, when the change of coordinates can be undone.** `S` undoes `T`. -/
theorem solves_back {n : Nat} {T S : Nat → Nat → K} {d w accw : Nat → K} {model : List (Element K G)} {μ : Moment K G}
    (undo : ∀ i k, i < n → k < n → sum n (fun j => T i j * S j k) = if i = k then 1 else 0)
    (hv : ∀ i, i < n → μ.v i = sum n (fun j => T i j * w j))
    (ha : ∀ i, i < n → μ.acc i = sum n (fun j => T i j * accw j) + d i)
    (s : Solves n model (μ.through n T d w accw)) : Solves n model μ := by
  refine ⟨fun el h => (kept_through hv ha el).1 (s.1 el h), fun k hk => ?_⟩
  have zero : ∀ j, j < n → sum n (fun i => T i j * push model μ i) = 0 := fun j hj => by
    rw [← push_through n T d w accw]; exact s.2 j hj
  have picked := sum_pick hk (fun i => push model μ i)
  rw [← picked]
  have : sum n (fun i => (if i = k then 1 else 0) * push model μ i)
      = sum n (fun i => sum n (fun j => S j k * (T i j * push model μ i))) := by
    apply sum_same
    intro i hi
    rw [← undo i k hi hk, ← sum_times_right]
    exact sum_same (fun j _ => by grind)
  rw [this, sum_swap]
  exact sum_zero (fun j hj => by rw [sum_times, zero j hj]; grind)

/-- **A turn of the observer changes no length.** `R` is a turn: its columns are at right angles and of length one. -/
theorem turn_keeps_length (a b c d e f g h i x y z : K)
    (aa : a * a + d * d + g * g = 1) (bb : b * b + e * e + h * h = 1) (cc : c * c + f * f + i * i = 1)
    (ab : a * b + d * e + g * h = 0) (ac : a * c + d * f + g * i = 0) (bc : b * c + e * f + h * i = 0) :
    (a * x + b * y + c * z) * (a * x + b * y + c * z) + (d * x + e * y + f * z) * (d * x + e * y + f * z)
      + (g * x + h * y + i * z) * (g * x + h * y + i * z) = x * x + y * y + z * z := by
  have e1 : (a * x + b * y + c * z) * (a * x + b * y + c * z) + (d * x + e * y + f * z) * (d * x + e * y + f * z)
      + (g * x + h * y + i * z) * (g * x + h * y + i * z)
      = (a * a + d * d + g * g) * (x * x) + (b * b + e * e + h * h) * (y * y) + (c * c + f * f + i * i) * (z * z)
        + (a * b + d * e + g * h) * (2 * x * y) + (a * c + d * f + g * i) * (2 * x * z)
        + (b * c + e * f + h * i) * (2 * y * z) := by grind
  rw [e1, aa, bb, cc, ab, ac, bc]
  grind

#print axioms Phys.sum_pick
#print axioms Phys.val_through
#print axioms Phys.row_through
#print axioms Phys.drift_through
#print axioms Phys.rows_through
#print axioms Phys.rate_through
#print axioms Phys.gain_through
#print axioms Phys.element_push_through
#print axioms Phys.push_through
#print axioms Phys.kept_through
#print axioms Phys.solves_through
#print axioms Phys.solves_back
#print axioms Phys.turn_keeps_length
end Phys
