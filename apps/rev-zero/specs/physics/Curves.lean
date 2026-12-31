import Shapes
/-!
# Curves that can be stored

A law in this folder is a function, and a function can be neither stored nor sent to a solver. This file says what is
stored instead: a line, and then pieces of polynomials, each from its knot on. The energy is not stored. It is what the
pieces add up to, so it can never disagree with its slope. And whether such a curve is a well formed law is a question
about its coefficients that a program can answer (`Pieces.Rises`).
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

/-- A whole number as a number. -/
def num : Nat → K
  | 0 => 0
  | n + 1 => num n + 1

theorem num_nonneg (n : Nat) : (0 : K) ≤ num n := by
  induction n with
  | zero => simp only [num]; grind
  | succ n ih => simp only [num]; have := OrderedRing.zero_lt_one (R := K); grind

theorem num_pos (n : Nat) : (0 : K) < num (n + 1) := by
  have := num_nonneg (K := K) n
  have := OrderedRing.zero_lt_one (R := K)
  simp only [num]; grind

/-- A polynomial by its coefficients. The first is of the power `n`. -/
def poly : Nat → List K → K → K
  | _, [], _ => 0
  | n, c :: cs, u => c * u ^ n + poly (n + 1) cs u

/-- What it adds up to from nought. -/
def polySum : Nat → List K → K → K
  | _, [], _ => 0
  | n, c :: cs, u => c * (u ^ (n + 1) / num (n + 1)) + polySum (n + 1) cs u

theorem pow_nonneg {u : K} (h : 0 ≤ u) (n : Nat) : 0 ≤ u ^ n := by
  induction n with
  | zero => rw [Semiring.pow_zero]; have := OrderedRing.zero_lt_one (R := K); grind
  | succ n ih => rw [Semiring.pow_succ]; exact mul_nonneg ih h

/-- A power lies above each of its tangents, from nought on. -/
theorem power_bowed {u v : K} (hu : 0 ≤ u) (hv : 0 ≤ v) (n : Nat) :
    num (n + 1) * (u ^ n * v) ≤ num n * u ^ (n + 1) + v ^ (n + 1) := by
  induction n with
  | zero => simp only [num, Semiring.pow_succ, Semiring.pow_zero]; grind
  | succ n ih =>
    have a := mul_nonneg hv (show 0 ≤ num n * u ^ (n + 1) + v ^ (n + 1) - num (n + 1) * (u ^ n * v) by grind)
    have b := mul_nonneg (mul_nonneg (num_nonneg (K := K) (n + 1)) (pow_nonneg hu n)) (square_nonneg (u - v))
    simp only [Semiring.pow_succ, num] at a b ⊢
    generalize u ^ n = p at a b ⊢
    generalize v ^ n = q at a b ⊢
    generalize (num n : K) = m at a b ⊢
    grind

theorem powerSum_bowed {u v : K} (hu : 0 ≤ u) (hv : 0 ≤ v) (n : Nat) :
    u ^ (n + 1) / num (n + 1) + u ^ n * (v - u) ≤ v ^ (n + 1) / num (n + 1) := by
  have one := power_bowed hu hv n
  have pos := num_pos (K := K) n
  apply Classical.byContradiction
  intro no
  have := OrderedRing.mul_pos pos
    (show (0 : K) < u ^ (n + 1) / num (n + 1) + u ^ n * (v - u) - v ^ (n + 1) / num (n + 1) by grind)
  have e : num (n + 1) * (u ^ (n + 1) / num (n + 1) + u ^ n * (v - u) - v ^ (n + 1) / num (n + 1))
      = u ^ (n + 1) + num (n + 1) * (u ^ n * (v - u)) - v ^ (n + 1) := by
    have : (num (n + 1) : K) ≠ 0 := by grind
    grind
  rw [e] at this
  simp only [Semiring.pow_succ, num] at this one
  grind

/-- **A polynomial with no coefficient below nought is the slope of what it adds up to, and that is bowed upward,** from
nought on. -/
theorem poly_bowed {u v : K} (hu : 0 ≤ u) (hv : 0 ≤ v) (cs : List K) (n : Nat) (up : ∀ c ∈ cs, 0 ≤ c) :
    polySum n cs u + poly n cs u * (v - u) ≤ polySum n cs v := by
  induction cs generalizing n with
  | nil => simp only [polySum, poly]; grind
  | cons c cs ih =>
    have a := mul_nonneg (up c List.mem_cons_self) (show 0 ≤ v ^ (n + 1) / num (n + 1) - (u ^ (n + 1) / num (n + 1) + u ^ n * (v - u)) by
      have := powerSum_bowed hu hv n; grind)
    have b := ih (n + 1) (fun x m => up x (List.mem_cons_of_mem c m))
    simp only [polySum, poly]
    grind

/-- A piece whose first coefficient may be anything: a constant changes no bow. -/
theorem piece_bowed {u v : K} (hu : 0 ≤ u) (hv : 0 ≤ v) (c : K) (cs : List K) (up : ∀ c ∈ cs, 0 ≤ c) :
    polySum 0 (c :: cs) u + poly 0 (c :: cs) u * (v - u) ≤ polySum 0 (c :: cs) v := by
  have := poly_bowed hu hv cs 1 up
  simp only [polySum, poly, num, Semiring.pow_succ, Semiring.pow_zero] at this ⊢
  grind

/-- A curve that is stored: the line `value + slope * (x - start)`, and from each knot on a polynomial of how far `x` is
beyond that knot. Each piece is its knot, its value there and its further coefficients. -/
structure Pieces (K : Type) where
  start : K
  value : K
  slope : K
  rest : List (K × K × List K)

/-- The value of the pieces from one on. `f` is the piece before them. -/
noncomputable def pieces : (K → K) → List (K × K × List K) → K → K
  | f, [] => f
  | f, (knot, c, cs) :: l => glued knot f (pieces (fun x => poly 0 (c :: cs) (x - knot)) l)

/-- What they add up to. `held` is what the piece before them adds up to. -/
noncomputable def piecesSum : (K → K) → List (K × K × List K) → K → K
  | held, [] => held
  | held, (knot, c, cs) :: l => glued knot held (piecesSum (fun x => held knot + polySum 0 (c :: cs) (x - knot)) l)

noncomputable def Pieces.at_ (p : Pieces K) : K → K := pieces (fun x => p.value + p.slope * (x - p.start)) p.rest
noncomputable def Pieces.energy (p : Pieces K) : K → K :=
  piecesSum (fun x => p.value * (x - p.start) + p.slope * (x - p.start) * (x - p.start) / 2) p.rest

/-- What a program checks: the knots are in order, no piece begins below where the one before it ends, and no
coefficient but the first of a piece is below nought. -/
def rises : K → (K → K) → List (K × K × List K) → Prop
  | _, _, [] => True
  | last, f, (knot, c, cs) :: l =>
      last ≤ knot ∧ f knot ≤ c ∧ (∀ x ∈ cs, 0 ≤ x) ∧ rises knot (fun x => poly 0 (c :: cs) (x - knot)) l

def Pieces.Rises (p : Pieces K) : Prop :=
  0 ≤ p.slope ∧
    match p.rest with
    | [] => True
    | (knot, c, cs) :: l => p.value + p.slope * (knot - p.start) ≤ c ∧ (∀ x ∈ cs, 0 ≤ x) ∧
        rises knot (fun x => poly 0 (c :: cs) (x - knot)) l

/-- Two pieces that meet, looked at only from `a` on. -/
theorem glue_from {a c : K} {held1 still1 held2 still2 : K → K} (ac : a ≤ c)
    (left : ∀ x y, a ≤ x → a ≤ y → held1 x + still1 x * (y - x) ≤ held1 y)
    (right : ∀ x y, c ≤ x → c ≤ y → held2 x + still2 x * (y - x) ≤ held2 y)
    (meet : held1 c = held2 c) (grows : still1 c ≤ still2 c) (x y : K) (hax : a ≤ x) (hay : a ≤ y) :
    glued c held1 held2 x + glued c still1 still2 x * (y - x) ≤ glued c held1 held2 y := by
  unfold glued
  by_cases hx : x ≤ c
  · by_cases hy : y ≤ c
    · simp only [hx, hy, ite_true]; exact left x y hax hay
    · simp only [hx, hy, ite_true, ite_false]
      have a1 := left x c hax ac
      have a2 := left c x ac hax
      have b := right c y (by grind) (by grind)
      have slope : still1 x ≤ still1 c := by
        by_cases e : x = c
        · rw [e]; grind
        · apply Classical.byContradiction
          intro no
          have := OrderedRing.mul_pos (show (0 : K) < still1 x - still1 c by grind) (show (0 : K) < c - x by grind)
          grind
      have := mul_nonneg (show 0 ≤ still2 c - still1 x by grind) (show 0 ≤ y - c by grind)
      grind
  · by_cases hy : y ≤ c
    · simp only [hx, hy, ite_true, ite_false]
      have a1 := right x c (by grind) (by grind)
      have a2 := right c x (by grind) (by grind)
      have b := left c y ac hay
      have slope : still2 c ≤ still2 x := by
        apply Classical.byContradiction
        intro no
        have := OrderedRing.mul_pos (show (0 : K) < still2 c - still2 x by grind) (show (0 : K) < x - c by grind)
        grind
      have := mul_nonneg (show 0 ≤ still2 x - still1 c by grind) (show 0 ≤ c - y by grind)
      grind
    · simp only [hx, hy, ite_false]; exact right x y (by grind) (by grind)

/-- What the pieces are where the first of them begins. -/
theorem pieces_begin (f : K → K) (l : List (K × K × List K)) (last : K) (order : rises last f l) : pieces f l last = f last := by
  cases l with
  | nil => rfl
  | cons p l =>
    obtain ⟨knot, c, cs⟩ := p
    simp only [rises] at order
    simp only [pieces, glued, order.1, ite_true]

theorem piecesSum_begin (f held : K → K) (l : List (K × K × List K)) (last : K) (order : rises last f l) :
    piecesSum held l last = held last := by
  cases l with
  | nil => rfl
  | cons p l =>
    obtain ⟨knot, c, cs⟩ := p
    simp only [rises] at order
    simp only [piecesSum, glued, order.1, ite_true]

theorem poly_nought (n : Nat) (cs : List K) : poly (n + 1) cs (0 : K) = 0 ∧ polySum n cs (0 : K) = 0 := by
  induction cs generalizing n with
  | nil => exact ⟨rfl, rfl⟩
  | cons c cs ih =>
    have := ih (n + 1)
    simp only [poly, polySum, this, Semiring.pow_succ]
    constructor <;> grind

theorem piece_begins (c : K) (cs : List K) (knot : K) :
    poly 0 (c :: cs) (knot - knot) = c ∧ polySum 0 (c :: cs) (knot - knot) = 0 := by
  have z : knot - knot = 0 := by grind
  rw [z]
  refine ⟨?_, (poly_nought 0 (c :: cs)).2⟩
  simp only [poly, (poly_nought 0 cs).1, Semiring.pow_zero]; grind

theorem pieces_bowed (l : List (K × K × List K)) : ∀ (last : K) (f held : K → K),
    (∀ x y, last ≤ x → last ≤ y → held x + f x * (y - x) ≤ held y) → rises last f l →
    ∀ x y, last ≤ x → last ≤ y → piecesSum held l x + pieces f l x * (y - x) ≤ piecesSum held l y := by
  induction l with
  | nil => intro last f held first _; exact first
  | cons p l ih =>
    intro last f held first order
    obtain ⟨knot, c, cs⟩ := p
    simp only [rises] at order
    obtain ⟨o1, o2, o3, o4⟩ := order
    have b := piece_begins c cs knot
    have next := ih knot (fun x => poly 0 (c :: cs) (x - knot)) (fun x => held knot + polySum 0 (c :: cs) (x - knot))
      (fun x y hx hy => by
        have := piece_bowed (show 0 ≤ x - knot by grind) (show 0 ≤ y - knot by grind) c cs o3
        grind) o4
    simp only [piecesSum, pieces]
    refine glue_from o1 first next ?_ ?_
    · rw [piecesSum_begin _ _ _ _ o4, b.2]; grind
    · rw [pieces_begin _ _ _ o4, b.1]; exact o2

/-- **A stored curve that rises is the slope of an energy that is bowed upward.** -/
theorem curve_bowed {p : Pieces K} (up : p.Rises) (x y : K) : p.energy x + p.at_ x * (y - x) ≤ p.energy y := by
  obtain ⟨start, value, slope, rest⟩ := p
  obtain ⟨s, r⟩ := up
  simp only at s
  have line : ∀ x y : K, value * (x - start) + slope * (x - start) * (x - start) / 2 + (value + slope * (x - start)) * (y - x)
      ≤ value * (y - start) + slope * (y - start) * (y - start) / 2 := by
    intro x y
    have := mul_nonneg s (square_nonneg (y - x))
    grind
  cases rest with
  | nil => exact line x y
  | cons q l =>
    obtain ⟨knot, c, cs⟩ := q
    simp only at r
    obtain ⟨r1, r2, r3⟩ := r
    have b := piece_begins c cs knot
    simp only [Pieces.energy, Pieces.at_, piecesSum, pieces]
    refine glue_sound (fun x y _ _ => line x y)
      (pieces_bowed l knot (fun x => poly 0 (c :: cs) (x - knot))
        (fun x => value * (knot - start) + slope * (knot - start) * (knot - start) / 2 + polySum 0 (c :: cs) (x - knot))
        (fun x y hx hy => ?_) r3) ?_ ?_ x y
    · have := piece_bowed (show 0 ≤ x - knot by grind) (show 0 ≤ y - knot by grind) c cs r2
      grind
    · rw [piecesSum_begin _ _ _ _ r3, b.2]; grind
    · rw [pieces_begin _ _ _ r3, b.1]; exact r1

/-- A law of one component as it is stored: a curve of the value and a curve of the rate. -/
noncomputable def Pieces.one (p : Pieces K) (resist : K → K) : One K :=
  One.mk p.energy p.at_ (fun x r => p.at_ x + resist r)

/-- **A stored law is well formed when its curve rises and its resistance never helps the motion.** Both are questions
about stored numbers. -/
theorem stored_sound {p : Pieces K} (up : p.Rises) {resist : K → K} (against : ∀ r, 0 ≤ resist r * r) :
    (p.one resist).Sound :=
  ⟨fun x y => curve_bowed up x y, fun h r => by have := against r; simp only [Pieces.one]; grind⟩

/-- **A stored curve that rises through nought never helps the motion.** So the same check serves a resistance. -/
theorem rising_resists {p : Pieces K} (up : p.Rises) (still : p.at_ 0 = 0) (r : K) : 0 ≤ p.at_ r * r := by
  have a := curve_bowed up 0 r
  have b := curve_bowed up r 0
  rw [still] at a
  grind

/-- A line through a rest. -/
def Pieces.line (k rest : K) : Pieces K := ⟨rest, 0, k, []⟩

/-- Nothing inside a band and a line on both sides. -/
def Pieces.band (k lo hi : K) : Pieces K := ⟨lo, 0, k, [(lo, 0, []), (hi, 0, [k])]⟩

/-- **The laws that the everyday words need are stored in this way.** A line, and a line on both sides of a band. -/
theorem stored_line (k rest c : K) (x r : K) :
    ((Pieces.line k rest).one (fun r => c * r)).answer x r = (One.linear k rest c).answer x r ∧
    (0 ≤ k → (Pieces.line k rest).Rises) := by
  refine ⟨?_, fun hk => ⟨hk, trivial⟩⟩
  simp only [Pieces.one, Pieces.line, Pieces.at_, pieces, One.linear]; grind

theorem stored_band {k lo hi c : K} (order : lo ≤ hi) (x r : K) :
    ((Pieces.band k lo hi).one (fun r => c * r)).answer x r = (One.band k lo hi c).answer x r ∧
    (0 ≤ k → (Pieces.band k lo hi).Rises) := by
  constructor
  · simp only [Pieces.one, Pieces.band, Pieces.at_, pieces, One.band, glued, poly, Semiring.pow_zero, Semiring.pow_succ]
    grind
  · intro hk
    simp only [Pieces.Rises, Pieces.band, rises, List.not_mem_nil, List.mem_cons, or_false, poly]
    refine ⟨hk, by grind, by grind, order, by grind, fun x h => by subst h; exact hk, trivial⟩

#print axioms Phys.num_nonneg
#print axioms Phys.num_pos
#print axioms Phys.pow_nonneg
#print axioms Phys.power_bowed
#print axioms Phys.powerSum_bowed
#print axioms Phys.poly_bowed
#print axioms Phys.piece_bowed
#print axioms Phys.glue_from
#print axioms Phys.pieces_begin
#print axioms Phys.piecesSum_begin
#print axioms Phys.poly_nought
#print axioms Phys.piece_begins
#print axioms Phys.pieces_bowed
#print axioms Phys.curve_bowed
#print axioms Phys.stored_sound
#print axioms Phys.rising_resists
#print axioms Phys.stored_line
#print axioms Phys.stored_band
end Phys
