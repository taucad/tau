import Bounds
/-!
Bounds of sines, angles, powers of e and logarithms.

A sine and a power are bounded by the start of their series. An angle and a logarithm are guessed first, by steps that
nothing is claimed of, and the guess is then checked with a sine or a power. A guess that is no good costs a wider bound,
and never a wrong one.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type}

abbrev right : Int := 386547056640 -- 90 degrees
abbrev half : Int := 773094113280 -- 180 degrees
def exactly (q : Int) : I := ⟨q, q⟩

/-! ## Sine -/
def seriesB (u : I) (n : Int) (t : I) : I := subB (exactly one) (mulB (partB u n) t)
def sinStartB (r : I) : I :=
  let u := squareB r
  mulB r (seriesB u 6 (seriesB u 20 (seriesB u 42 (seriesB u 72 (subB (exactly one) (partB u 110))))))
/-- From 0 to 90 degrees. -/
def sinPart (x : Int) : I := let s := sinStartB (mulB (exactly x) ⟨74961320, 74961321⟩); ⟨s.lo, s.hi + 256⟩
/-- From -90 to 90 degrees. -/
def sinAt (x : Int) : I := if 0 ≤ x then sinPart x else negB (sinPart (-x))
def sinB (a : I) : I :=
  let k := (a.lo + right) / half
  let l := a.lo - k * half
  let h := a.hi - k * half
  let r : I :=
    if h ≤ right then ⟨(sinAt l).lo, (sinAt h).hi⟩
    else if h ≤ right + half then ⟨Min.min (sinAt l).lo (sinAt (half - h)).lo, one⟩
    else ⟨-one, one⟩
  if k % 2 = 0 then r else negB r

section
variable [Curves K]
theorem holds_exactly {q : Int} {x : K} (h : x * (one : K) = (q : K)) : (exactly q).holds x := by
  simp only [exactly, I.holds]; grind
theorem holds_one : (exactly one).holds (1 : K) := holds_exactly (by grind)
theorem degree_holds : I.holds ⟨74961320, 74961321⟩ (Curves.degree : K) := ⟨Curves.degree_low, Curves.degree_high⟩
theorem seriesB_holds {u t : I} {n : Int} (p : 0 < n) {x y : K} (h : u.holds x) (g : t.holds y) :
    (seriesB u n t).holds (1 - x / (n : K) * y) := subB_holds holds_one (mulB_holds (partB_holds p h) g)
theorem sinStartB_holds {a : I} {r : K} (h : a.holds r) : (sinStartB a).holds (sinStart r) := by
  have u := squareB_holds h
  exact mulB_holds h (seriesB_holds (by decide) u (seriesB_holds (by decide) u (seriesB_holds (by decide) u
    (seriesB_holds (by decide) u (subB_holds holds_one (partB_holds (by decide) u))))))
theorem mul_is {a b : Int} (c : Int) (h : a * b = c) : (c : K) = (a : K) * (b : K) := by rw [← h, cast_mul]
theorem add_is {a b : Int} (c : Int) (h : a + b = c) : (c : K) = (a : K) + (b : K) := by rw [← h, cast_add]
theorem of_whole {a : Int} {x : K} (b : Int) (h : ((a * one : Int) : K) ≤ x * (one : K)) (e : b = a) : (b : K) ≤ x := by
  subst e; rw [cast_mul] at h; exact le_of_mul one_cast_pos h
theorem to_whole {a : Int} {x : K} (b : Int) (h : x * (one : K) ≤ ((a * one : Int) : K)) (e : b = a) : x ≤ (b : K) := by
  subst e; rw [cast_mul] at h; exact le_of_mul one_cast_pos h
theorem sinPart_holds {q : Int} {x : K} (e : x * (one : K) = (q : K)) (l : 0 ≤ q) (h : q ≤ right) : (sinPart q).holds (Curves.sin x) := by
  have s := one_cast_pos (K := K)
  have x0 := of_whole (K := K) (a := 0) (x := x) 0 (by rw [e]; exact cast_le (by omega)) rfl
  have x1 := to_whole (K := K) (a := 90) (x := x) 90 (by rw [e]; exact cast_le (by simp only [right, one] at *; omega)) rfl
  rw [cast_zero] at x0
  have b := sinStartB_holds (mulB_holds (holds_exactly e) degree_holds)
  have h1 := Curves.sin_low x x0 x1; have h2 := Curves.sin_high x x0 x1
  have t : (one : K) = ((16777216 : Int) : K) * ((256 : Int) : K) := mul_is _ (by decide)
  have c : (0 : K) ≤ ((256 : Int) : K) := by have := cast_pos (K := K) (show (0:Int) < 256 by decide); grind
  have g1 := times_le (show 0 ≤ (one : K) by grind) h1; have g2 := times_le c h2
  constructor <;> simp only [sinPart]
  · have := b.1; grind
  · have := b.2; rw [cast_add]; rw [t] at this ⊢; grind
theorem sinAt_holds {q : Int} {x : K} (e : x * (one : K) = (q : K)) (l : -right ≤ q) (h : q ≤ right) : (sinAt q).holds (Curves.sin x) := by
  unfold sinAt; split
  · exact sinPart_holds e (by assumption) h
  · have := negB_holds (sinPart_holds (q := -q) (x := -x) (by rw [cast_neg]; grind) (by omega) (by omega))
    rw [Curves.sin_neg] at this; have e : - -Curves.sin x = Curves.sin x := by grind
    rwa [e] at this

theorem sin_zero : Curves.sin (0 : K) = 0 := by
  have := Curves.sin_neg (0 : K); have e : -(0 : K) = 0 := by grind
  rw [e] at this; grind
theorem sin_right : Curves.sin ((90 : Int) : K) = 1 := by
  have h := Curves.sin_sub ((90 : Int) : K) 0
  have a : ((90 : Int) : K) - 0 = ((90 : Int) : K) := by grind
  have b : (0 : K) + ((90 : Int) : K) = ((90 : Int) : K) := by grind
  rw [a, b, sin_zero] at h
  have p := Curves.sin_pos ((90 : Int) : K) (cast_pos (by decide)) (cast_lt (by decide))
  generalize Curves.sin ((90 : Int) : K) = s at *
  have : s * (s - 1) = 0 := by grind
  grind
theorem sin_mirror (x : K) : Curves.sin (((180 : Int) : K) - x) = Curves.sin x := by
  have := Curves.sin_half (-x); rw [Curves.sin_neg] at this
  have e : -x + ((180 : Int) : K) = ((180 : Int) : K) - x := by grind
  rw [e] at this; grind
/-- Every half turn turns the sign over. -/
theorem sin_turns (x : K) (k : Int) : Curves.sin (x + (k : K) * ((180 : Int) : K)) = if k % 2 = 0 then Curves.sin x else -Curves.sin x := by
  have up : ∀ k : Int, Curves.sin (x + ((k + 1 : Int) : K) * ((180 : Int) : K)) = -Curves.sin (x + (k : K) * ((180 : Int) : K)) := by
    intro k; rw [← Curves.sin_half]; congr 1; rw [cast_add, cast_one]; grind
  have rise : ∀ n : Nat, Curves.sin (x + (((n : Int)) : K) * ((180 : Int) : K)) = if (n : Int) % 2 = 0 then Curves.sin x else -Curves.sin x := by
    intro n; induction n with
    | zero =>
      have : x + (((0 : Nat) : Int) : K) * ((180 : Int) : K) = x := by rw [show (((0 : Nat) : Int)) = 0 from rfl, cast_zero]; grind
      rw [this]; simp
    | succ n ih => rw [show ((n + 1 : Nat) : Int) = (n : Int) + 1 by omega, up, ih]; split <;> split <;> first | omega | grind
  have fall : ∀ n : Nat, Curves.sin (x + ((-(n : Int) : Int) : K) * ((180 : Int) : K)) = if (-(n : Int)) % 2 = 0 then Curves.sin x else -Curves.sin x := by
    intro n; induction n with
    | zero => exact rise 0
    | succ n ih =>
      have := up (-((n + 1 : Nat) : Int)); rw [show -((n + 1 : Nat) : Int) + 1 = -(n : Int) by omega, ih] at this
      split <;> split at this <;> first | omega | grind
  rcases Int.lt_or_le k 0 with q | q
  · have := fall (-k).toNat; rwa [show -(((-k).toNat : Nat) : Int) = k by omega] at this
  · have := rise k.toNat; rwa [show ((k.toNat : Nat) : Int) = k by omega] at this
theorem sin_in {x : K} (l : -((90 : Int) : K) ≤ x) (h : x ≤ ((90 : Int) : K)) : -1 ≤ Curves.sin x ∧ Curves.sin x ≤ 1 := by
  have a := Curves.sin_mono x _ l h (by grind); have b := Curves.sin_mono _ x (by grind) l h
  rw [Curves.sin_neg, sin_right] at b; rw [sin_right] at a; exact ⟨b, a⟩
theorem sinB_holds {a : I} {x : K} (o : a.holds x) : (sinB a).holds (Curves.sin x) := by
  have s := one_cast_pos (K := K)
  obtain ⟨h1, h2⟩ := o
  unfold sinB
  have k1 : ((a.lo + right) / half) * half ≤ a.lo + right := Int.ediv_mul_le _ (by decide)
  have k2 : a.lo + right < ((a.lo + right) / half + 1) * half := Int.lt_ediv_add_one_mul_self _ (by decide)
  generalize (a.lo + right) / half = k at *
  have r90 : (right : K) = ((90 : Int) : K) * (one : K) := mul_is _ (by decide)
  have r180 : (half : K) = ((180 : Int) : K) * (one : K) := mul_is _ (by decide)
  let y : K := x - (k : K) * ((180 : Int) : K)
  have yx : y + (k : K) * ((180 : Int) : K) = x := by grind
  have y1 : ((a.lo - k * half : Int) : K) ≤ y * (one : K) := by rw [cast_sub, cast_mul, r180]; grind
  have y2 : y * (one : K) ≤ ((a.hi - k * half : Int) : K) := by rw [cast_sub, cast_mul, r180]; grind
  have low : -((90 : Int) : K) ≤ y := by
    have := cast_le (K := K) (show -right ≤ a.lo - k * half by omega); rw [cast_neg, r90] at this
    exact le_of_mul s (by grind)
  have b : -1 ≤ Curves.sin y ∧ Curves.sin y ≤ 1 := by
    by_cases q : y ≤ ((90 : Int) : K)
    · exact sin_in low q
    · by_cases t : y ≤ ((270 : Int) : K)
      · rw [← sin_mirror]
        have : ((270 : Int) : K) = ((180 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
        have : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
        exact sin_in (by grind) (by grind)
      · -- any other angle, brought near by whole half turns
        have f1 := Curves.floor_le ((y + ((90 : Int) : K)) / ((180 : Int) : K)); have f2 := Curves.lt_floor ((y + ((90 : Int) : K)) / ((180 : Int) : K))
        generalize Curves.floor ((y + ((90 : Int) : K)) / ((180 : Int) : K)) = j at *
        have p := cast_pos (K := K) (show (0:Int) < 180 by decide)
        have g1 := times_le (show 0 ≤ ((180 : Int) : K) by grind) f1
        have g2 := times_le (show 0 ≤ ((180 : Int) : K) by grind) (show (y + ((90 : Int) : K)) / ((180 : Int) : K) ≤ (j : K) + 1 by grind)
        have e : (y + ((90 : Int) : K)) / ((180 : Int) : K) * ((180 : Int) : K) = y + ((90 : Int) : K) := by grind
        rw [e] at g1 g2
        have : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
        have w := sin_in (x := y - (j : K) * ((180 : Int) : K)) (by grind) (by grind)
        have z := sin_turns (y - (j : K) * ((180 : Int) : K)) j
        have : y - (j : K) * ((180 : Int) : K) + (j : K) * ((180 : Int) : K) = y := by grind
        rw [this] at z; rw [z]; split <;> grind
  have main : ∀ r : I, r.holds (Curves.sin y) → (if k % 2 = 0 then r else negB r).holds (Curves.sin x) := by
    intro r h; have := sin_turns y k; rw [yx] at this; rw [this]; split
    · exact h
    · exact negB_holds h
  apply main
  -- the lowest point of the piece, and its value
  let l : K := ((a.lo - k * half : Int) : K) / (one : K); let h : K := ((a.hi - k * half : Int) : K) / (one : K)
  have el : l * (one : K) = ((a.lo - k * half : Int) : K) := by grind
  have eh : h * (one : K) = ((a.hi - k * half : Int) : K) := by grind
  have ly : l ≤ y := le_of_mul s (by grind); have yh : y ≤ h := le_of_mul s (by grind)
  have ll : -((90 : Int) : K) ≤ l := by
    have := cast_le (K := K) (show -right ≤ a.lo - k * half by omega); rw [cast_neg, r90] at this
    exact le_of_mul s (by grind)
  have bl := sinAt_holds (x := l) el (by omega) (by simp only [right, half] at *; omega)
  have lt90 : l ≤ ((90 : Int) : K) := by
    have := cast_le (K := K) (show a.lo - k * half ≤ right by simp only [right, half] at *; omega); rw [r90] at this
    exact le_of_mul s (by grind)
  have le : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
  split
  · rename_i q
    have := cast_le (K := K) q; rw [r90, ← eh] at this
    have h90 : h ≤ ((90 : Int) : K) := le_of_mul s this
    have order : -right ≤ a.hi - k * half := by
      have := lt_of_cast (K := K) (a := a.lo - k * half) (b := a.hi - k * half + 1) (by rw [cast_add, cast_one]; have := pos_one (K := K); grind)
      omega
    have bh := sinAt_holds (x := h) eh order q
    have m1 := times_le (show 0 ≤ (one : K) by grind) (Curves.sin_mono l y ll ly (by grind))
    have m2 := times_le (show 0 ≤ (one : K) by grind) (Curves.sin_mono y h low yh h90)
    exact ⟨by have := bl.1; simp only; grind, by have := bh.2; simp only; grind⟩
  · split
    · rename_i q1 q
      have := cast_le (K := K) q; rw [cast_add, r90, r180, ← eh] at this
      have h270 : h ≤ ((180 : Int) : K) + ((90 : Int) : K) := le_of_mul s (by grind)
      have bh := sinAt_holds (q := half - (a.hi - k * half)) (x := ((180 : Int) : K) - h) (by rw [cast_sub, r180, ← eh]; grind) (by omega) (by simp only [right, half] at *; omega)
      have cm := cast_min (K := K) (sinAt (a.lo - k * half)).lo (sinAt (half - (a.hi - k * half))).lo
      constructor <;> simp only
      · by_cases t : y ≤ ((90 : Int) : K)
        · have := times_le (show 0 ≤ (one : K) by grind) (Curves.sin_mono l y ll ly t); have := bl.1; grind
        · have m := Curves.sin_mono (((180 : Int) : K) - h) (((180 : Int) : K) - y) (by grind) (by grind) (by grind)
          rw [sin_mirror y] at m
          have := times_le (show 0 ≤ (one : K) by grind) m; have := bh.1; grind
      · have := times_le (show 0 ≤ (one : K) by grind) b.2; grind
    · have m1 := times_le (show 0 ≤ (one : K) by grind) b.1; have m2 := times_le (show 0 ≤ (one : K) by grind) b.2
      exact ⟨by simp only [cast_neg]; grind, by simp only; grind⟩
end

/-! ## Angle -/
/-- The angles whose slope is 1, 1/2, 1/4 and so on. -/
def slopes : List Int := [193273528320, 114096026022, 60285206653, 30601712202, 15360239180, 7687607525, 3844741810, 1922488225,
  961258780, 480631223, 240315841, 120157949, 60078978, 30039490, 15019745, 7509872, 3754936, 1877468, 938734, 469367, 234684,
  117342, 58671, 29335, 14668, 7334, 3667, 1833]
/-- Turns a point down onto the x axis, by ever smaller angles, and counts what it took. -/
def turned : List Int → Nat → Int → Int → Int → Int
  | [], _, _, _, z => z
  | s :: r, i, y, x, z =>
    let m : Int := 2 ^ i
    if 0 < y then turned r (i + 1) (y - x / m) (x + y / m) (z + s) else turned r (i + 1) (y + x / m) (x - y / m) (z - s)
/-- About the angle of a point. Nothing is claimed of it. -/
def guess (y x : Int) : Int :=
  let (y', x', z) := if x < 0 then (-y, -x, if 0 ≤ y then half else -half) else (y, x, 0)
  let n := Nat.log2 (Nat.max y'.natAbs x'.natAbs)
  let near (v : Int) : Int := if n ≤ 40 then v * 2 ^ (40 - n) else v / 2 ^ (n - 40)
  turned slopes 0 (near y') (near x') z
/-- The first try that passes. -/
def firstOf (test : Int → Bool) (other : Int) : List Int → Int
  | [] => other
  | v :: r => if test v then v else firstOf test other r
/-- Above zero for no point of the box, where `turn` is the side of the line at angle `q` that is asked about. -/
def beside (y x : I) (q : Int) : I := subB (mulB y (sinB (exactly (q + right)))) (mulB x (sinB (exactly q)))
def margins : List Int := [131072, 2097152, 33554432]
def turnB (y x : I) (base : Int) : I :=
  let a := guess y.lo x.lo; let b := guess y.lo x.hi; let c := guess y.hi x.lo; let d := guess y.hi x.hi
  let l := Min.min (Min.min a b) (Min.min c d)
  let h := Max.max (Max.max a b) (Max.max c d)
  ⟨firstOf (fun q => base ≤ q && q < base + half && 0 ≤ (beside y x q).lo) base (margins.map fun m => l - m),
   firstOf (fun q => base < q && q ≤ base + half && (beside y x q).hi ≤ 0) (base + half) (margins.map fun m => h + m)⟩
def angleB (y x : I) : I :=
  if 0 < x.lo then turnB y x (-right) else if 0 < y.lo then turnB y x 0 else if y.hi < 0 then turnB y x (-half)
  else ⟨-half, half⟩

section
variable [Curves K]
theorem firstOf_holds (P : Int → Prop) (test : Int → Bool) (other : Int) (h : ∀ q, test q = true → P q) (o : P other) :
    ∀ l, P (firstOf test other l) := by
  intro l; induction l with
  | nil => exact o
  | cons v r ih => simp only [firstOf]; split
                   · exact h v (by assumption)
                   · exact ih
theorem exact_part (q : Int) : (exactly q).holds ((q : K) / (one : K)) := by
  have := one_cast_pos (K := K); exact holds_exactly (by grind)
theorem beside_holds {y x : I} {v u : K} (h : y.holds v) (g : x.holds u) (q : Int) :
    (beside y x q).holds (v * Curves.sin ((q : K) / (one : K) + ((90 : Int) : K)) - u * Curves.sin ((q : K) / (one : K))) := by
  have e : ((q + right : Int) : K) / (one : K) = (q : K) / (one : K) + ((90 : Int) : K) := by
    have := one_cast_pos (K := K); rw [cast_add, show (right : K) = ((90 : Int) : K) * (one : K) from mul_is _ (by decide)]; grind
  have a := sinB_holds (exact_part (K := K) (q + right)); rw [e] at a
  exact subB_holds (mulB_holds h a) (mulB_holds g (sinB_holds (exact_part q)))
/-- What lies ahead by less than half a turn has the sine of the difference above zero. -/
theorem turn_low {v u : K} (n : 0 < Number.sqrt (v * v + u * u)) (q : K)
    (d : q - Curves.angle v u < ((180 : Int) : K)) (s : 0 ≤ v * Curves.sin (q + ((90 : Int) : K)) - u * Curves.sin q) : q ≤ Curves.angle v u := by
  have y := Curves.angle_y v u; have x := Curves.angle_x v u
  by_cases c : q ≤ Curves.angle v u
  · exact c
  · have p := Curves.sin_pos (q - Curves.angle v u) (by grind) d
    rw [Curves.sin_sub] at p
    have := times_pos n p
    generalize Number.sqrt (v * v + u * u) = r at *
    generalize Curves.sin (Curves.angle v u) = a at *; generalize Curves.sin (Curves.angle v u + ((90 : Int) : K)) = b at *
    have e : r * (Curves.sin q * b - Curves.sin (q + ((90 : Int) : K)) * a) = u * Curves.sin q - v * Curves.sin (q + ((90 : Int) : K)) := by
      generalize Curves.sin (q + ((90 : Int) : K)) = c'; rw [y, x]; grind
    rw [e] at this; grind
theorem turn_high {v u : K} (n : 0 < Number.sqrt (v * v + u * u)) (q : K)
    (d : Curves.angle v u - q < ((180 : Int) : K)) (s : v * Curves.sin (q + ((90 : Int) : K)) - u * Curves.sin q ≤ 0) : Curves.angle v u ≤ q := by
  have y := Curves.angle_y v u; have x := Curves.angle_x v u
  by_cases c : Curves.angle v u ≤ q
  · exact c
  · have p := Curves.sin_pos (Curves.angle v u - q) (by grind) d
    rw [Curves.sin_sub] at p
    have := times_pos n p
    generalize Number.sqrt (v * v + u * u) = r at *
    generalize Curves.sin (Curves.angle v u) = a at *; generalize Curves.sin (Curves.angle v u + ((90 : Int) : K)) = b at *
    have e : r * (a * Curves.sin (q + ((90 : Int) : K)) - b * Curves.sin q) = v * Curves.sin (q + ((90 : Int) : K)) - u * Curves.sin q := by
      generalize Curves.sin (q + ((90 : Int) : K)) = c'; rw [y, x]; grind
    rw [e] at this; grind
theorem turnB_holds {y x : I} {v u : K} (h : y.holds v) (g : x.holds u) (n : 0 < Number.sqrt (v * v + u * u)) (base : Int)
    (b1 : (base : K) ≤ Curves.angle v u * (one : K)) (b2 : Curves.angle v u * (one : K) ≤ ((base + half : Int) : K)) :
    (turnB y x base).holds (Curves.angle v u) := by
  have s := one_cast_pos (K := K)
  have r180 : (half : K) = ((180 : Int) : K) * (one : K) := mul_is _ (by decide)
  have z : ∀ q : Int, (q : K) / (one : K) * (one : K) = (q : K) := by intro q; grind
  constructor <;> simp only [turnB]
  · refine firstOf_holds (fun q => (q : K) ≤ Curves.angle v u * (one : K)) _ _ ?_ b1 _
    intro q t; simp only [Bool.and_eq_true, decide_eq_true_eq] at t
    have k := (beside_holds h g q).1; have k0 := cast_le (K := K) t.2; rw [cast_zero] at k0
    have w : (q : K) / (one : K) - Curves.angle v u < ((180 : Int) : K) := by
      have := cast_lt (K := K) t.1.2; rw [cast_add, r180] at this
      by_cases c : (q : K) / (one : K) - Curves.angle v u < ((180 : Int) : K)
      · exact c
      · have := times_le (show 0 ≤ (one : K) by grind) (show ((180 : Int) : K) ≤ (q : K) / (one : K) - Curves.angle v u by grind)
        have := z q; grind
    have := times_le (show 0 ≤ (one : K) by grind) (turn_low n _ w (le_of_mul s (by grind))); rwa [z] at this
  · refine firstOf_holds (fun q => Curves.angle v u * (one : K) ≤ (q : K)) _ _ ?_ b2 _
    intro q t; simp only [Bool.and_eq_true, decide_eq_true_eq] at t
    have k := (beside_holds h g q).2; have k0 := cast_le (K := K) t.2; rw [cast_zero] at k0
    have w : Curves.angle v u - (q : K) / (one : K) < ((180 : Int) : K) := by
      have := cast_lt (K := K) t.1.1; rw [cast_add, r180] at b2
      by_cases c : Curves.angle v u - (q : K) / (one : K) < ((180 : Int) : K)
      · exact c
      · have := times_le (show 0 ≤ (one : K) by grind) (show ((180 : Int) : K) ≤ Curves.angle v u - (q : K) / (one : K) by grind)
        have := z q; grind
    have := times_le (show 0 ≤ (one : K) by grind) (turn_high n _ w (le_of_mul s (by grind))); rwa [z] at this

theorem sin_not_neg {x : K} (l : 0 ≤ x) (h : x ≤ ((180 : Int) : K)) : 0 ≤ Curves.sin x := by
  by_cases a : 0 < x
  · by_cases b : x < ((180 : Int) : K)
    · have := Curves.sin_pos x a b; grind
    · have e : x = ((180 : Int) : K) - 0 := by grind
      rw [e, sin_mirror, sin_zero]; grind
  · have e : x = 0 := by grind
    rw [e, sin_zero]; grind
theorem far (v u : K) (n : v ≠ 0 ∨ u ≠ 0) : 0 < Number.sqrt (v * v + u * u) := by
  have a := Number.sqrt_nonneg (v * v + u * u); have y := Curves.angle_y v u; have x := Curves.angle_x v u
  by_cases z : Number.sqrt (v * v + u * u) = 0
  · rw [z] at x y; rcases n with n | n <;> exfalso <;> apply n <;> grind
  · grind
theorem sign_of {r s v : K} (n : 0 < r) (e : v = r * s) (h : 0 < v) : 0 < s := by
  by_cases c : 0 < s
  · exact c
  · have := times_nonneg (show 0 ≤ r by grind) (show 0 ≤ -s by grind); grind
theorem angleB_holds {y x : I} {v u : K} (h : y.holds v) (g : x.holds u) : (angleB y x).holds (Curves.angle v u) := by
  have s := one_cast_pos (K := K)
  have r180 : (half : K) = ((180 : Int) : K) * (one : K) := mul_is _ (by decide)
  have r90 : (right : K) = ((90 : Int) : K) * (one : K) := mul_is _ (by decide)
  have two : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
  have p90 := cast_pos (K := K) (show (0 : Int) < 90 by decide)
  have l := Curves.angle_low v u; have m := Curves.angle_high v u
  have ey := Curves.angle_y v u; have ex := Curves.angle_x v u
  have pos : ∀ {i : I} {w : K}, 0 < i.lo → i.holds w → 0 < w := by
    intro i w q h; have := cast_pos (K := K) q
    by_cases c : 0 < w
    · exact c
    · have := times_le (show 0 ≤ (one : K) by grind) (show w ≤ 0 by grind); have := h.1; grind
  unfold angleB; split
  · rename_i q
    have u0 := pos q g; have n := far v u (.inr (by grind)); have c := sign_of n ex u0
    generalize tt : Curves.angle v u = t at *
    have a1 : -((90 : Int) : K) ≤ t := by
      by_cases c1 : -((90 : Int) : K) ≤ t
      · exact c1
      · have := sin_not_neg (x := -(t + ((90 : Int) : K))) (by grind) (by grind); rw [Curves.sin_neg] at this; grind
    have a2 : t ≤ ((90 : Int) : K) := by
      by_cases c1 : t ≤ ((90 : Int) : K)
      · exact c1
      · have e : t + ((90 : Int) : K) = (t - ((90 : Int) : K)) + ((180 : Int) : K) := by grind
        rw [e, Curves.sin_half] at c
        have := sin_not_neg (x := t - ((90 : Int) : K)) (by grind) (by grind); grind
    have t1 := times_le (show 0 ≤ (one : K) by grind) a1; have t2 := times_le (show 0 ≤ (one : K) by grind) a2
    rw [← tt] at t1 t2 ⊢
    exact turnB_holds h g n (-right) (by rw [cast_neg, r90]; grind) (by rw [cast_add, cast_neg, r90, r180]; grind)
  · split
    · rename_i q
      have v0 := pos q h; have n := far v u (.inl (by grind)); have c := sign_of n ey v0
      have a1 : 0 ≤ Curves.angle v u := by
        by_cases c1 : 0 ≤ Curves.angle v u
        · exact c1
        · have := sin_not_neg (x := -Curves.angle v u) (by grind) (by grind); rw [Curves.sin_neg] at this; grind
      have t1 := times_le (show 0 ≤ (one : K) by grind) a1; have t2 := times_le (show 0 ≤ (one : K) by grind) m
      exact turnB_holds h g n 0 (by rw [cast_zero]; grind) (by rw [cast_add, cast_zero, r180]; grind)
    · split
      · rename_i q
        have v0 := pos (i := negB y) (by simp only [negB]; omega) (negB_holds h)
        have n := far v u (.inl (by grind)); have c := sign_of (s := -Curves.sin (Curves.angle v u)) n (by grind) v0
        have a1 : Curves.angle v u ≤ 0 := by
          by_cases c1 : Curves.angle v u ≤ 0
          · exact c1
          · have := sin_not_neg (x := Curves.angle v u) (by grind) (by grind); grind
        have t1 := times_le (show 0 ≤ (one : K) by grind) a1; have t2 := times_le (show 0 ≤ (one : K) by grind) l
        exact turnB_holds h g n (-half) (by rw [cast_neg, r180]; grind) (by rw [cast_add, cast_neg, r180]; grind)
      · have t1 := times_le (show 0 ≤ (one : K) by grind) l; have t2 := times_le (show 0 ≤ (one : K) by grind) m
        exact ⟨by simp only [cast_neg]; rw [r180]; grind, by simp only; rw [r180]; grind⟩
end

/-! ## Powers of e, and logarithms -/
def expStepB (x : I) (n : Int) (t : I) : I := addB (exactly one) (mulB (partB x n) t)
def expStartB (x : I) : I :=
  addB (exactly one) (mulB x (expStepB x 2 (expStepB x 3 (expStepB x 4 (expStepB x 5 (expStepB x 6 (expStepB x 7 (expStepB x 8
    (expStepB x 9 (expStepB x 10 (expStepB x 11 (addB (exactly one) (partB x 12)))))))))))))
/-- From 0 to 1. -/
def expPart (q : Int) : I := let s := expStartB (exactly q); ⟨s.lo, s.hi + 2⟩
/-- `n` more. -/
def expUp : Nat → Int → I
  | 0, q => expPart q
  | n + 1, q => mulB (expPart one) (expUp n q)
/-- Beyond this a power of e is too large to be of use, and below its opposite too small. -/
abbrev most21 : Int := 90194313216
def expAt (q : Int) : Option I :=
  if 0 ≤ q then if q ≤ most21 then some (expUp (q / one).toNat (q % one)) else none
  else if -most21 ≤ q then divB (exactly one) (expUp ((-q) / one).toNat ((-q) % one)) else none
def expB (a : I) : Option I :=
  match expAt (Max.max a.hi (-most21)) with
  | none => none
  | some h => if a.lo < -most21 then some ⟨0, h.hi⟩ else (expAt a.lo).map fun l => ⟨l.lo, h.hi⟩

/-- About the logarithm. Nothing is claimed of it. -/
def guessBits : Nat → Int → Int → Int
  | 0, _, b => b
  | n + 1, m, b => let m := m * m / one; if 2 * one ≤ m then guessBits n (m / 2) (2 * b + 1) else guessBits n m (2 * b)
def guessLn (q : Int) : Int :=
  let k := Nat.log2 q.toNat
  let m : Int := if k ≤ 32 then q * 2 ^ (32 - k) else q / 2 ^ (k - 32)
  guessBits 24 m ((k : Int) - 32) * 2977044472 / 16777216
def lnMargins : List Int := [4096, 65536, 1048576, 33554432]
def lnB (a : I) : Option I :=
  if a.lo ≤ 0 then none else
  let low (q : Int) : Bool := match expAt q with | some e => e.hi ≤ a.lo | none => false
  let high (q : Int) : Bool := match expAt q with | some e => a.hi ≤ e.lo | none => false
  match (lnMargins.map fun m => guessLn a.lo - m).find? low, (lnMargins.map fun m => guessLn a.hi + m).find? high with
  | some l, some h => some ⟨l, h⟩
  | _, _ => none

section
variable [Curves K]
theorem expStepB_holds {x t : I} {n : Int} (p : 0 < n) {v w : K} (h : x.holds v) (g : t.holds w) :
    (expStepB x n t).holds (1 + v / (n : K) * w) := addB_holds holds_one (mulB_holds (partB_holds p h) g)
theorem expStartB_holds {a : I} {x : K} (h : a.holds x) : (expStartB a).holds (expStart x) := by
  exact addB_holds holds_one (mulB_holds h (expStepB_holds (by decide) h (expStepB_holds (by decide) h (expStepB_holds (by decide) h
    (expStepB_holds (by decide) h (expStepB_holds (by decide) h (expStepB_holds (by decide) h (expStepB_holds (by decide) h
    (expStepB_holds (by decide) h (expStepB_holds (by decide) h (expStepB_holds (by decide) h
    (addB_holds holds_one (partB_holds (by decide) h)))))))))))))
theorem expPart_holds {q : Int} {x : K} (e : x * (one : K) = (q : K)) (l : 0 ≤ q) (h : q ≤ one) : (expPart q).holds (Curves.exp x) := by
  have s := one_cast_pos (K := K)
  have x0 := of_whole (K := K) (a := 0) (x := x) 0 (by rw [e]; exact cast_le (by omega)) rfl
  have x1 := to_whole (K := K) (a := 1) (x := x) 1 (by rw [e]; exact cast_le (by simp only [one] at *; omega)) rfl
  rw [cast_zero] at x0; rw [cast_one] at x1
  have b := expStartB_holds (holds_exactly e)
  have h1 := Curves.exp_low x x0 x1; have h2 := Curves.exp_high x x0 x1
  have t : (one : K) = ((2147483648 : Int) : K) * ((2 : Int) : K) := mul_is _ (by decide)
  have c := cast_pos (K := K) (show (0:Int) < 2 by decide)
  have g1 := times_le (show 0 ≤ (one : K) by grind) h1; have g2 := times_le (show 0 ≤ ((2 : Int) : K) by grind) h2
  constructor <;> simp only [expPart]
  · have := b.1; grind
  · have := b.2; rw [cast_add]; rw [t] at this ⊢; grind
theorem expUp_holds {q : Int} {x : K} (e : x * (one : K) = (q : K)) (l : 0 ≤ q) (h : q ≤ one) :
    ∀ n : Nat, (expUp n q).holds (Curves.exp (x + ((n : Int) : K))) := by
  intro n; induction n with
  | zero => have : x + (((0 : Nat) : Int) : K) = x := by rw [show ((0 : Nat) : Int) = 0 from rfl, cast_zero]; grind
            rw [this]; exact expPart_holds e l h
  | succ n ih =>
    have : x + (((n + 1 : Nat) : Int) : K) = 1 + (x + ((n : Int) : K)) := by
      rw [show ((n + 1 : Nat) : Int) = (n : Int) + 1 by omega, cast_add, cast_one]; grind
    rw [this, Curves.exp_add]
    exact mulB_holds (expPart_holds (by grind) (by decide) (by decide)) ih
theorem expUp_whole {q : Int} {x : K} (e : x * (one : K) = (q : K)) (l : 0 ≤ q) : (expUp (q / one).toNat (q % one)).holds (Curves.exp x) := by
  have s := one_cast_pos (K := K)
  have o : (0 : Int) < one := by decide
  have a := Int.emod_nonneg q (show one ≠ 0 by decide); have b := Int.emod_lt_of_pos q o
  have c := expUp_holds (K := K) (q := q % one) (x := ((q % one : Int) : K) / (one : K)) (by grind) a (by omega) (q / one).toNat
  have d : (((q / one).toNat : Nat) : Int) = q / one := Int.toNat_of_nonneg (Int.ediv_nonneg l (by decide))
  have f : ((q % one : Int) : K) + ((q / one : Int) : K) * (one : K) = (q : K) := by
    rw [← cast_mul, ← cast_add]; congr 1; have := Int.emod_add_mul_ediv q one; grind
  have g : ((q % one : Int) : K) / (one : K) + (((q / one).toNat : Nat) : Int) = x := by rw [d]; grind
  rwa [g] at c
theorem exp_zero : Curves.exp (0 : K) = 1 := by
  have := Curves.exp_add (0 : K) 0; have p := Curves.exp_pos (0 : K); have e : (0 : K) + 0 = 0 := by grind
  rw [e] at this; generalize Curves.exp (0 : K) = s at *
  have : s * (s - 1) = 0 := by grind
  grind
theorem expAt_holds {q : Int} {r : I} (d : expAt q = some r) {x : K} (e : x * (one : K) = (q : K)) : r.holds (Curves.exp x) := by
  unfold expAt at d; split at d
  · split at d
    · cases d; exact expUp_whole e (by assumption)
    · cases d
  · split at d
    · have u := expUp_whole (q := -q) (x := -x) (by rw [cast_neg]; grind) (by omega)
      have o : (expUp ((-q) / one).toNat ((-q) % one)).lo ≤ (expUp ((-q) / one).toNat ((-q) % one)).hi := by
        have := lt_of_cast (K := K) (a := (expUp ((-q) / one).toNat ((-q) % one)).lo) (b := (expUp ((-q) / one).toNat ((-q) % one)).hi + 1)
          (by rw [cast_add, cast_one]; have := pos_one (K := K); have := u.1; have := u.2; grind)
        omega
      have v := (divB_holds o d (holds_one (K := K)) u).2
      have m := Curves.exp_add x (-x); have z : x + -x = 0 := by grind
      rw [z, exp_zero] at m; have p := Curves.exp_pos (-x)
      have : 1 / Curves.exp (-x) = Curves.exp x := by grind
      rwa [this] at v
    · cases d
theorem exp_order {x y : K} (h : x ≤ y) : Curves.exp x ≤ Curves.exp y := by
  by_cases c : x < y
  · have := Curves.exp_mono x y c; grind
  · have : x = y := by grind
    rw [this]; grind
theorem expB_holds {a r : I} (d : expB a = some r) {x : K} (h : a.holds x) : r.holds (Curves.exp x) := by
  have s := one_cast_pos (K := K)
  unfold expB at d; split at d
  · cases d
  · rename_i u e
    have top := expAt_holds (K := K) e (x := ((Max.max a.hi (-most21) : Int) : K) / (one : K)) (by grind)
    have ord : x ≤ ((Max.max a.hi (-most21) : Int) : K) / (one : K) := le_of_mul s (by
      have := (cast_max (K := K) a.hi (-most21)).1; have := h.2; grind)
    have t := times_le (show 0 ≤ (one : K) by grind) (exp_order ord)
    split at d
    · cases d
      have := times_nonneg (show 0 ≤ Curves.exp x by have := Curves.exp_pos x; grind) (show 0 ≤ (one : K) by grind)
      exact ⟨by simp only [cast_zero]; exact this, by have := top.2; simp only; grind⟩
    · cases w : expAt a.lo with
      | none => rw [w] at d; cases d
      | some l =>
        rw [w] at d; cases d
        have bot := expAt_holds (K := K) w (x := (a.lo : K) / (one : K)) (by grind)
        have ord : (a.lo : K) / (one : K) ≤ x := le_of_mul s (by have := h.1; grind)
        have t2 := times_le (show 0 ≤ (one : K) by grind) (exp_order ord)
        exact ⟨by have := bot.1; simp only; grind, by have := top.2; simp only; grind⟩
theorem lnB_holds {a r : I} (d : lnB a = some r) {x : K} (h : a.holds x) : 0 < x ∧ r.holds (Curves.ln x) := by
  have s := one_cast_pos (K := K)
  unfold lnB at d; split at d
  · cases d
  · rename_i q
    have x0 : 0 < x := by
      have := cast_pos (K := K) (show 0 < a.lo by omega)
      by_cases c : 0 < x
      · exact c
      · have := times_le (show 0 ≤ (one : K) by grind) (show x ≤ 0 by grind); have := h.1; grind
    refine ⟨x0, ?_⟩
    have ex := Curves.exp_ln x x0
    simp only at d; split at d
    · rename_i l g hl hg; cases d
      have hl := List.find?_some hl; have hg := List.find?_some hg
      constructor <;> simp only
      · split at hl
        · rename_i e w; simp only [decide_eq_true_eq] at hl
          have b := (expAt_holds (K := K) w (x := (l : K) / (one : K)) (by grind)).2
          have := cast_le (K := K) hl
          have o : Curves.exp ((l : K) / (one : K)) ≤ x := le_of_mul s (by have := h.1; grind)
          by_cases c : (l : K) / (one : K) ≤ Curves.ln x
          · have := times_le (show 0 ≤ (one : K) by grind) c; grind
          · have := Curves.exp_mono _ _ (show Curves.ln x < (l : K) / (one : K) by grind); grind
        · cases hl
      · split at hg
        · rename_i e w; simp only [decide_eq_true_eq] at hg
          have b := (expAt_holds (K := K) w (x := (g : K) / (one : K)) (by grind)).1
          have := cast_le (K := K) hg
          have o : x ≤ Curves.exp ((g : K) / (one : K)) := le_of_mul s (by have := h.2; grind)
          by_cases c : Curves.ln x ≤ (g : K) / (one : K)
          · have := times_le (show 0 ≤ (one : K) by grind) c; grind
          · have := Curves.exp_mono _ _ (show (g : K) / (one : K) < Curves.ln x by grind); grind
        · cases hg
    · cases d
end
end Geo
#print axioms Geo.holds_exactly
#print axioms Geo.holds_one
#print axioms Geo.degree_holds
#print axioms Geo.seriesB_holds
#print axioms Geo.sinStartB_holds
#print axioms Geo.mul_is
#print axioms Geo.add_is
#print axioms Geo.of_whole
#print axioms Geo.to_whole
#print axioms Geo.sinPart_holds
#print axioms Geo.sinAt_holds
#print axioms Geo.sin_zero
#print axioms Geo.sin_right
#print axioms Geo.sin_mirror
#print axioms Geo.sin_turns
#print axioms Geo.sin_in
#print axioms Geo.sinB_holds
#print axioms Geo.firstOf_holds
#print axioms Geo.exact_part
#print axioms Geo.beside_holds
#print axioms Geo.turn_low
#print axioms Geo.turn_high
#print axioms Geo.turnB_holds
#print axioms Geo.sin_not_neg
#print axioms Geo.far
#print axioms Geo.sign_of
#print axioms Geo.angleB_holds
#print axioms Geo.expStepB_holds
#print axioms Geo.expStartB_holds
#print axioms Geo.expPart_holds
#print axioms Geo.expUp_holds
#print axioms Geo.expUp_whole
#print axioms Geo.exp_zero
#print axioms Geo.expAt_holds
#print axioms Geo.exp_order
#print axioms Geo.expB_holds
#print axioms Geo.lnB_holds
