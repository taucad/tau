import Waves
/-! The bounds of a whole formula, sums that cancel, and the check of a box that was cut into pieces. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type}

/-- Bounds over a box. `none` when a step may have no value there, or when the numbers grow too large. -/
def F.range (b : Box) : F → Option I
  | .ax i => fit (b.at i)
  | .c n d => fit ⟨n * one / (2 ^ d : Nat), up (n * one) (2 ^ d : Nat)⟩
  | .add x y => (x.range b).bind fun u => (y.range b).bind fun v => fit (addB u v)
  | .sub x y => (x.range b).bind fun u => (y.range b).bind fun v => fit (subB u v)
  | .mul x y => (x.range b).bind fun u => (y.range b).bind fun v => fit (if x = y then squareB u else mulB u v)
  | .div x y => (x.range b).bind fun u => (y.range b).bind fun v => (divB u v).bind fit
  | .min x y => (x.range b).bind fun u => (y.range b).bind fun v => fit (minB u v)
  | .max x y => (x.range b).bind fun u => (y.range b).bind fun v => fit (maxB u v)
  | .sqrt x => (x.range b).bind fun u => (sqrtB u).bind fit
  | .sin x => (x.range b).bind fun u => fit (sinB u)
  | .angle y x => (y.range b).bind fun u => (x.range b).bind fun v => fit (angleB u v)
  | .exp x => (x.range b).bind fun u => (expB u).bind fit
  | .ln x => (x.range b).bind fun u => (lnB u).bind fit
  | .floor x => (x.range b).bind fun u => fit (floorB u)
  | .le x y => (x.range b).bind fun u => (y.range b).bind fun v => fit (leB u v)
  | .pick t x y => (t.range b).bind fun r =>
    if 0 < r.lo then x.range b else if r.hi ≤ 0 then y.range b
    else (x.range b).bind fun u => (y.range b).bind fun v => fit (hull u v)

/-! ## Sums that cancel -/
/-- Sums of whole multiples of formulas, under least and greatest. In this form equal parts cancel. -/
inductive T | sum (l : List (Int × F)) | mn (a b : T) | mx (a b : T)
deriving Repr, Inhabited
noncomputable def total [Curves K] (p : Nat → K) : List (Int × F) → K
  | [] => 0
  | (n, e) :: r => (n : K) * e.eval p + total p r
noncomputable def T.eval [Curves K] (p : Nat → K) : T → K
  | .sum l => total p l
  | .mn a b => lesser (a.eval p) (b.eval p)
  | .mx a b => greater (a.eval p) (b.eval p)
def F.whole : F → Option Int
  | .c n 0 => some n
  | _ => none
/-- Half of a number is written as a number, and half of anything else as `e / b`, where `b` is two. -/
def F.half (b : F) : F → F
  | .c n d => if n % 2 = 0 then .c (n / 2) d else .c n (d + 1)
  | e => .div e b
def mostTimes : Nat := 1099511627776
def F.two : F := .c 2 0
def F.few (n m : Int) : Bool := n.natAbs ≤ mostTimes && m.natAbs ≤ mostTimes
/-- One more part of a sum. What is there already, as it is or as its half or its double, is counted together with it. -/
def put (n : Int) (e : F) : List (Int × F) → List (Int × F)
  | [] => [(n, e)]
  | (m, f) :: r => 
    if e = f then (if n + m = 0 then r else (n + m, f) :: r)
    else if e = F.half .two f && F.few n m then (if n + 2 * m = 0 then r else (n + 2 * m, e) :: r)
    else if f = F.half .two e && F.few n m then (if 2 * n + m = 0 then r else (2 * n + m, f) :: r)
    else (m, f) :: put n e r
def putAll : List (Int × F) → List (Int × F) → List (Int × F)
  | [], r => r
  | (n, e) :: l, r => putAll l (put n e r)
/-- The greatest goes outermost. It is the same number, but its bounds are closer: each part of a wall may then be settled
by another side of the region. -/
def T.plus : T → T → T
  | .mx a b, n => .mx (a.plus n) (b.plus n)
  | m, .mx a b => .mx (m.plus a) (m.plus b)
  | .mn a b, n => .mn (a.plus n) (b.plus n)
  | m, .mn a b => .mn (m.plus a) (m.plus b)
  | .sum l, .sum m => .sum (putAll l m)
termination_by m n => (sizeOf m) + (sizeOf n)
/-- At most zero where one of the two is. Each part of a greatest may be settled in its own way. -/
def T.orElse : T → T → T
  | .mx a b, n => .mx (a.orElse n) (b.orElse n)
  | m, .mx a b => .mx (m.orElse a) (m.orElse b)
  | m, .mn a b => .mn (m.orElse a) (m.orElse b)
  | .mn a b, n => .mn (a.orElse n) (b.orElse n)
  | .sum l, .sum m => .mn (.mn (.sum l) (.sum m)) (.sum (putAll l m))
termination_by m n => (sizeOf m) + (sizeOf n)
def T.times (n : Int) : T → T
  | .sum l => .sum (l.map fun t => (n * t.1, t.2))
  | .mn a b => if 0 ≤ n then .mn (a.times n) (b.times n) else .mx (a.times n) (b.times n)
  | .mx a b => if 0 ≤ n then .mx (a.times n) (b.times n) else .mn (a.times n) (b.times n)
/-- Every part of every sum changed by `f`, which must scale by something not below zero. -/
def T.each (f : F → F) : T → T
  | .sum l => .sum (l.map fun t => (t.1, f t.2))
  | .mn a b => .mn (a.each f) (b.each f)
  | .mx a b => .mx (a.each f) (b.each f)
/-- One part of a sum divided by `b`. What was multiplied by it before is as it was, so `2 * r / 2` cancels with `r`. -/
def F.over (b : F) (t : Int × F) : Int × F :=
  match b.whole with
  | some n => if t.1 % n = 0 then (t.1 / n, t.2) else if n = 2 then (t.1, F.half b t.2) else (t.1, .div t.2 b)
  | none => (t.1, .div t.2 b)
def T.over (b : F) : T → T
  | .sum l => .sum (l.map (F.over b))
  | .mn x y => .mn (x.over b) (y.over b)
  | .mx x y => .mx (x.over b) (y.over b)
def T.size : T → Nat
  | .sum _ => 1
  | .mn a b | .mx a b => a.size + b.size
def T.largest : T → Nat
  | .sum l => l.foldl (fun m t => Nat.max m t.1.natAbs) 0
  | .mn a b | .mx a b => Nat.max a.largest b.largest
/-- More pieces than this are not taken apart, and no larger multiples. -/
def mostPieces : Nat := 512
def mostBranches : Nat := 1024
def F.positive : F → Bool
  | .c n _ => 0 < n
  | _ => false
def F.alone (e : F) : T := .sum [(1, e)]
/-- A sum of squares, and nothing else. -/
def F.squares : F → Bool
  | .mul a b => a = b
  | .add a b => a.squares && b.squares
  | _ => false
mutual
/-- A formula taken apart. `up` says that a bound from above is wanted. Where a root of squares counts against that, it is
said aloud that the root is no less than each side: `√(a² + b²) ≥ |a|`. What only touches then cancels. -/
def F.norm (up : Bool) : F → T
  | .add a b => let x := a.norm up; let y := b.norm up; if x.size * y.size ≤ mostPieces then x.plus y else (F.add a b).alone
  | .sub a b =>
    let x := a.norm up; let y := b.norm !up; if x.size * y.size ≤ mostPieces then x.plus (y.times (-1)) else (F.sub a b).alone
  | .mul a b =>
    match a.whole, b.whole with
    | some n, _ => let y := b.norm (up == decide (0 ≤ n)); if n.natAbs * y.largest ≤ mostTimes then y.times n else (F.mul a b).alone
    | none, some n => let x := a.norm (up == decide (0 ≤ n)); if n.natAbs * x.largest ≤ mostTimes then x.times n else (F.mul a b).alone
    | none, none =>
      if a.positive then (b.norm up).each (.mul a) else if b.positive then (a.norm up).each (.mul b) else (F.mul a b).alone
  | .div a b => if b.positive then (a.norm up).over b else (F.div a b).alone
  | .min a b => let x := a.norm up; let y := b.norm up; if x.size + y.size ≤ mostBranches then .mn x y else (F.min a b).alone
  | .max a b => let x := a.norm up; let y := b.norm up; if x.size + y.size ≤ mostBranches then .mx x y else (F.max a b).alone
  | .sqrt a =>
    if up || !a.squares then (F.sqrt a).alone
    else let s := a.sides; if s.size ≤ mostPieces then .mx (F.sqrt a).alone s else (F.sqrt a).alone
  | e => e.alone
/-- The greatest side of a sum of squares, either way round. -/
def F.sides : F → T
  | .mul a _ => .mx (a.norm false) ((a.norm true).times (-1))
  | .add a b => .mx a.sides b.sides
  | _ => .sum []
end
def rangeAll (b : Box) : List (Int × F) → Option I
  | [] => some ⟨0, 0⟩
  | (n, e) :: r => (e.range b).bind fun u => (rangeAll b r).map fun v => addB (scaleI n u) v
def T.range (b : Box) : T → Option I
  | .sum l => (rangeAll b l).bind fit
  | .mn x y => (x.range b).bind fun u => (y.range b).map fun v => minB u v
  | .mx x y => (x.range b).bind fun u => (y.range b).map fun v => maxB u v

section
variable [Curves K]
theorem holds_order {i : I} {x : K} (h : i.holds x) : i.lo ≤ i.hi := by
  have := lt_of_cast (K := K) (a := i.lo) (b := i.hi + 1) (by rw [cast_add, cast_one]; have := pos_one (K := K); have := h.1; have := h.2; grind)
  omega
theorem fit_holds {i j : I} (d : fit i = some j) {x : K} (h : i.holds x) : j.holds x := by rw [← fit_some d]; exact h
/-- **The bounds are right, and where there are bounds the formula has a value.** -/
theorem F.range_holds (e : F) (b : Box) (p : Nat → K) (h : b.holds p) : ∀ r, e.range b = some r → e.ok p ∧ r.holds (e.eval p) := by
  induction e with
  | ax i => intro r d; exact ⟨trivial, fit_holds d (h i)⟩
  | c n d =>
    intro r e; refine ⟨trivial, fit_holds e ?_⟩
    have k : (0 : Int) < (2 ^ d : Nat) := by have := Nat.pow_pos (n := d) (show 0 < 2 by decide); omega
    have k' := cast_pos (K := K) k
    have l := down_le (K := K) (n * one) k; have u := le_up (K := K) (n * one) k
    rw [cast_mul] at l u
    have z : (n : K) / (((2 ^ d : Nat) : Int) : K) * (one : K) * (((2 ^ d : Nat) : Int) : K) = (n : K) * (one : K) := by grind
    exact ⟨le_of_mul k' (by simp only [F.eval]; rw [z]; exact l), le_of_mul k' (by simp only [F.eval]; rw [z]; exact u)⟩
  | add x y hx hy | sub x y hx hy | min x y hx hy | max x y hx hy | angle x y hx hy | le x y hx hy =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, v, dv, d⟩ := d
    have a := hx u du; have c := hy v dv
    refine ⟨⟨a.1, c.1⟩, fit_holds d ?_⟩
    first
      | exact addB_holds a.2 c.2 | exact subB_holds a.2 c.2 | exact minB_holds a.2 c.2 | exact maxB_holds a.2 c.2
      | exact angleB_holds a.2 c.2 | exact leB_holds a.2 c.2
  | mul x y hx hy =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, v, dv, d⟩ := d
    have a := hx u du; have c := hy v dv
    refine ⟨⟨a.1, c.1⟩, fit_holds d ?_⟩
    split
    · rename_i s; subst s; exact squareB_holds a.2
    · exact mulB_holds a.2 c.2
  | div x y hx hy =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, v, dv, w, dw, d⟩ := d
    have a := hx u du; have c := hy v dv
    have q := divB_holds (holds_order c.2) dw a.2 c.2
    exact ⟨⟨a.1, c.1, q.1⟩, fit_holds d q.2⟩
  | sqrt x hx =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, w, dw, d⟩ := d
    have a := hx u du; have q := sqrtB_holds dw (holds_order a.2) a.2
    exact ⟨⟨a.1, q.1⟩, fit_holds d q.2⟩
  | ln x hx =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, w, dw, d⟩ := d
    have a := hx u du; have q := lnB_holds dw a.2
    exact ⟨⟨a.1, q.1⟩, fit_holds d q.2⟩
  | exp x hx =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, w, dw, d⟩ := d
    have a := hx u du; exact ⟨a.1, fit_holds d (expB_holds dw a.2)⟩
  | sin x hx | floor x hx =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, d⟩ := d
    have a := hx u du
    first | exact ⟨a.1, fit_holds d (sinB_holds a.2)⟩ | exact ⟨a.1, fit_holds d (floorB_holds a.2)⟩
  | pick t x y ht hx hy =>
    intro r d; simp only [F.range, Option.bind_eq_some_iff] at d
    obtain ⟨w, dw, d⟩ := d
    have s := one_cast_pos (K := K)
    have a := ht w dw
    split at d
    · rename_i q; have := cast_pos (K := K) q
      have pos : 0 < t.eval p := by
        by_cases c : 0 < t.eval p
        · exact c
        · have := times_le (show 0 ≤ (one : K) by grind) (show t.eval p ≤ 0 by grind); have := a.2.1; grind
      have c := hx r d
      exact ⟨⟨a.1, fun _ => c.1, fun n => absurd pos n⟩, by simp only [F.eval]; rw [ite_eq_left pos]; exact c.2⟩
    · split at d
      · rename_i q; have := cast_le (K := K) q; rw [cast_zero] at this
        have neg : ¬ 0 < t.eval p := by intro c; have := times_pos c s; have := a.2.2; grind
        have c := hy r d
        exact ⟨⟨a.1, fun n => absurd n neg, fun _ => c.1⟩, by simp only [F.eval]; rw [ite_eq_right neg]; exact c.2⟩
      · simp only [Option.bind_eq_some_iff] at d
        obtain ⟨u, du, v, dv, d⟩ := d
        have c := hx u du; have e := hy v dv
        refine ⟨⟨a.1, fun _ => c.1, fun _ => e.1⟩, fit_holds d ?_⟩
        simp only [F.eval]; split
        · exact hull_left v c.2
        · exact hull_right u e.2

theorem whole_eval (p : Nat → K) {e : F} {n : Int} (h : e.whole = some n) : e.eval p = (n : K) := by
  unfold F.whole at h; split at h
  · cases h; have : (((2 ^ 0 : Nat) : Int) : K) = 1 := cast_one
    simp only [F.eval]; rw [this]; grind
  · cases h
theorem cast_two : ((2 : Int) : K) = 2 := by
  have := cast_add (K := K) 1 1; rw [cast_one] at this; have e : (1 + 1 : Int) = 2 := rfl; rw [e] at this; grind
theorem half_of (p : Nat → K) {b : F} (h : b.whole = some 2) (e : F) : (F.half b e).eval p = (b.eval p)⁻¹ * e.eval p := by
  have two : b.eval p = (2 : K) := by rw [whole_eval p h]; exact cast_two
  have t0 : (2 : K) ≠ 0 := by grind
  rw [two]; unfold F.half; split
  · rename_i n d
    have k := cast_pos (K := K) (show (0 : Int) < (2 ^ d : Nat) by have := Nat.pow_pos (n := d) (show 0 < 2 by decide); omega)
    have value (m : Int) (c : Nat) : (F.c m c).eval p = (m : K) / (((2 ^ c : Nat) : Int) : K) := by simp only [F.eval]
    split
    · rename_i q
      have e : ((n : Int) : K) = (2 : K) * ((n / 2 : Int) : K) := by
        rw [← cast_two (K := K), ← cast_mul]; congr 1; omega
      rw [value, value, e]
      generalize ((n / 2 : Int) : K) = m at *; generalize (((2 ^ d : Nat) : Int) : K) = s at *
      have : s ≠ 0 := by grind
      grind
    · have e : (((2 ^ (d + 1) : Nat) : Int) : K) = (2 : K) * (((2 ^ d : Nat) : Int) : K) := by
        rw [← cast_two (K := K), ← cast_mul]; congr 1; rw [Nat.pow_succ]; omega
      rw [value, value, e]
      generalize (n : K) = m at *; generalize (((2 ^ d : Nat) : Int) : K) = s at *
      have : s ≠ 0 := by grind
      grind
  · simp only [F.eval, two]; grind
theorem twice_half (p : Nat → K) (e : F) : e.eval p = (2 : K) * (F.half .two e).eval p := by
  have := half_of p (b := .two) rfl e; have q : F.two.eval p = ((2 : Int) : K) := whole_eval p rfl
  rw [this, q, cast_two]; grind
theorem total_put (p : Nat → K) (n e) (r) : total p (put n e r) = (n : K) * e.eval p + total p r := by
  induction r with
  | nil => simp [put, total]
  | cons t r ih =>
    obtain ⟨m, f⟩ := t
    simp only [put]; split
    · rename_i h; subst h; split
      · rename_i h0
        have : (n : K) + m = 0 := by rw [← cast_add, h0, cast_zero]
        simp only [total]; grind
      · simp only [total, cast_add]; grind
    · split
      · rename_i h; simp only [Bool.and_eq_true, decide_eq_true_eq] at h; have q := twice_half p f; rw [← h.1] at q
        split
        · rename_i h0
          have : (n : K) + 2 * m = 0 := by rw [← cast_two, ← cast_mul, ← cast_add, h0, cast_zero]
          simp only [total]; grind
        · simp only [total, cast_add, cast_mul, cast_two]; grind
      · split
        · rename_i h; simp only [Bool.and_eq_true, decide_eq_true_eq] at h; have q := twice_half p e; rw [← h.1] at q
          split
          · rename_i h0
            have : (2 : K) * n + m = 0 := by rw [← cast_two, ← cast_mul, ← cast_add, h0, cast_zero]
            simp only [total]; grind
          · simp only [total, cast_add, cast_mul, cast_two]; grind
        · simp only [total, ih]; grind
theorem total_putAll (p : Nat → K) (l) : ∀ r, total p (putAll l r) = total p l + total p r := by
  induction l with
  | nil => intro r; simp only [putAll, total]; grind
  | cons t l ih => intro r; obtain ⟨n, e⟩ := t; simp only [putAll, ih, total_put, total]; grind
theorem total_times (p : Nat → K) (n : Int) (l) : total p (l.map fun t => (n * t.1, t.2)) = (n : K) * total p l := by
  induction l with
  | nil => simp only [List.map, total]; grind
  | cons t l ih => simp only [List.map, total, ih, cast_mul]; grind
theorem plus_eval (p : Nat → K) (a b : T) : (a.plus b).eval p = a.eval p + b.eval p := by
  fun_induction T.plus a b with
  | case1 a b n ha hb => simp only [T.eval, ha, hb, greater]; grind
  | case2 m a b _ ha hb => simp only [T.eval, ha, hb, greater]; grind
  | case3 a b n _ ha hb => simp only [T.eval, ha, hb, lesser]; grind
  | case4 m a b _ _ ha hb => simp only [T.eval, ha, hb, lesser]; grind
  | case5 l m => simp only [T.eval, total_putAll]
/-- At most zero just where one of the two is. -/
noncomputable def oneOr (a b : K) : K := lesser (lesser a b) (a + b)
theorem lesser_grows {a b c d : K} (h : a ≤ c) (g : b ≤ d) : lesser a b ≤ lesser c d := by simp only [lesser]; split <;> split <;> grind
theorem oneOr_grows {a b n : K} (h : a ≤ b) : oneOr a n ≤ oneOr b n := lesser_grows (lesser_grows h (by grind)) (by grind)
theorem oneOr_turned (a b : K) : oneOr a b = oneOr b a := by simp only [oneOr, lesser]; grind
theorem oneOr_greater (a b n : K) : greater (oneOr a n) (oneOr b n) = oneOr (greater a b) n := by
  by_cases h : a ≤ b
  · have := oneOr_grows (n := n) h
    rw [show greater a b = b by simp only [greater]; grind]; simp only [greater]; grind
  · have := oneOr_grows (n := n) (show b ≤ a by grind)
    rw [show greater a b = a by simp only [greater]; grind]; simp only [greater]; grind
theorem oneOr_lesser (a b n : K) : lesser (oneOr a n) (oneOr b n) = oneOr (lesser a b) n := by
  by_cases h : a ≤ b
  · have := oneOr_grows (n := n) h
    rw [show lesser a b = a by simp only [lesser]; grind]; simp only [lesser]; grind
  · have := oneOr_grows (n := n) (show b ≤ a by grind)
    rw [show lesser a b = b by simp only [lesser]; grind]; simp only [lesser]; grind
theorem orElse_same (p : Nat → K) (a b : T) : (a.orElse b).eval p = oneOr (a.eval p) (b.eval p) := by
  fun_induction T.orElse a b with
  | case1 a b n ha hb => simp only [T.eval, ha, hb, oneOr_greater]
  | case2 m a b _ ha hb => simp only [T.eval, ha, hb]; rw [oneOr_turned, oneOr_turned (m.eval p) (b.eval p), oneOr_greater, oneOr_turned]
  | case3 m a b _ ha hb => simp only [T.eval, ha, hb]; rw [oneOr_turned, oneOr_turned (m.eval p) (b.eval p), oneOr_lesser, oneOr_turned]
  | case4 a b n _ _ ha hb => simp only [T.eval, ha, hb, oneOr_lesser]
  | case5 l m => simp only [T.eval, total_putAll]; rfl
theorem lesser_up {n a b : K} (h : 0 ≤ n) : lesser (n * a) (n * b) = n * lesser a b := by
  simp only [lesser]; by_cases q : a ≤ b
  · have := times_le h q; rw [ite_eq_left q, ite_eq_left (by grind)]
  · have := times_le h (show b ≤ a by grind); rw [ite_eq_right q]; split <;> grind
theorem greater_up {n a b : K} (h : 0 ≤ n) : greater (n * a) (n * b) = n * greater a b := by
  simp only [greater]; by_cases q : a ≤ b
  · have := times_le h q; rw [ite_eq_left q, ite_eq_left (by grind)]
  · have := times_le h (show b ≤ a by grind); rw [ite_eq_right q]; split <;> grind
theorem lesser_down {n a b : K} (h : n ≤ 0) : greater (n * a) (n * b) = n * lesser a b := by
  have h' : 0 ≤ -n := by grind
  simp only [lesser, greater]; by_cases q : a ≤ b
  · have := times_le h' q; rw [ite_eq_left q]; split <;> grind
  · have := times_le h' (show b ≤ a by grind); rw [ite_eq_right q]; split <;> grind
theorem greater_down {n a b : K} (h : n ≤ 0) : lesser (n * a) (n * b) = n * greater a b := by
  have h' : 0 ≤ -n := by grind
  simp only [lesser, greater]; by_cases q : a ≤ b
  · have := times_le h' q; rw [ite_eq_left q]; split <;> grind
  · have := times_le h' (show b ≤ a by grind); rw [ite_eq_right q]; split <;> grind
theorem times_eval (p : Nat → K) (n : Int) (a : T) : (a.times n).eval p = (n : K) * a.eval p := by
  induction a with
  | sum l => exact total_times p n l
  | mn a c ha hc =>
    simp only [T.times]; split <;> rename_i q <;> simp only [T.eval, ha, hc]
    · exact lesser_up (by have := cast_le (K := K) q; rwa [cast_zero] at this)
    · exact lesser_down (by have := cast_le (K := K) (show n ≤ 0 by omega); rwa [cast_zero] at this)
  | mx a c ha hc =>
    simp only [T.times]; split <;> rename_i q <;> simp only [T.eval, ha, hc]
    · exact greater_up (by have := cast_le (K := K) q; rwa [cast_zero] at this)
    · exact greater_down (by have := cast_le (K := K) (show n ≤ 0 by omega); rwa [cast_zero] at this)
theorem each_eval (p : Nat → K) (f : F → F) {k : K} (h : 0 ≤ k) (g : ∀ e, (f e).eval p = k * e.eval p) (a : T) :
    (a.each f).eval p = k * a.eval p := by
  induction a with
  | sum l =>
    simp only [T.each, T.eval]
    induction l with
    | nil => simp only [List.map, total]; grind
    | cons t l ih => simp only [List.map, total, ih, g]; grind
  | mn a c ha hc => simp only [T.each, T.eval, ha, hc]; exact lesser_up h
  | mx a c ha hc => simp only [T.each, T.eval, ha, hc]; exact greater_up h
theorem shared_out {a b : K} (h : 0 < b) (g : 0 < a) : 0 < a / b := by
  by_cases c : 0 < a / b
  · exact c
  · have := times_le (show 0 ≤ b by grind) (show a / b ≤ 0 by grind); have : a / b * b = a := by grind
    grind
theorem positive_eval (p : Nat → K) {e : F} (h : e.positive = true) : 0 < e.eval p := by
  unfold F.positive at h; split at h
  · rename_i n d
    have k := cast_pos (K := K) (show (0 : Int) < (2 ^ d : Nat) by have := Nat.pow_pos (n := d) (show 0 < 2 by decide); omega)
    have m := cast_pos (K := K) (of_decide_eq_true h)
    exact shared_out k m
  · cases h
theorem alone_eval (p : Nat → K) (e : F) : e.alone.eval p = e.eval p := by
  simp only [F.alone, T.eval, total, cast_one]; grind
theorem part_over (p : Nat → K) {b : F} (h : 0 < b.eval p) (t : Int × F) :
    ((F.over b t).1 : K) * (F.over b t).2.eval p = (b.eval p)⁻¹ * ((t.1 : K) * t.2.eval p) := by
  unfold F.over; split
  · rename_i n w; have v := whole_eval p w
    split
    · rename_i q
      have e : ((t.1 : Int) : K) = (n : K) * ((t.1 / n : Int) : K) := by
        rw [← cast_mul]; congr 1; have := Int.mul_ediv_add_emod t.1 n; omega
      rw [e, v]; rw [v] at h; grind
    · split
      · rename_i q; subst q; simp only [half_of p w]; grind
      · simp only [F.eval]; grind
  · simp only [F.eval]; grind
theorem over_eval (p : Nat → K) {b : F} (h : 0 < b.eval p) (a : T) : (a.over b).eval p = (b.eval p)⁻¹ * a.eval p := by
  have g : (0 : K) ≤ (b.eval p)⁻¹ := by have := (Field.IsOrdered.inv_pos_iff (a := b.eval p)).2 h; grind
  induction a with
  | sum l =>
    simp only [T.over, T.eval]
    induction l with
    | nil => simp only [List.map, total]; grind
    | cons t l ih => simp only [List.map, total, ih]; rw [part_over p h t]; grind
  | mn a c ha hc => simp only [T.over, T.eval, ha, hc]; exact lesser_up g
  | mx a c ha hc => simp only [T.over, T.eval, ha, hc]; exact greater_up g
theorem root_grows {a b : K} (h : 0 ≤ a) (g : a ≤ b) : Number.sqrt a ≤ Number.sqrt b :=
  le_of_sq_le (Number.sqrt_nonneg b) (by rw [Number.sqrt_sq a h, Number.sqrt_sq b (by grind)]; exact g)
theorem greater_same {a b : K} (h : b ≤ a) : greater a b = a := by simp only [greater]; split <;> grind
theorem taken (p : Nat → K) (e : F) : (∀ up, (e.norm up).eval p = e.eval p) ∧
    (e.squares = true → 0 ≤ e.eval p ∧ e.sides.eval p ≤ Number.sqrt (e.eval p)) := by
  induction e with
  | add a b ha hb =>
    constructor
    · intro up; simp only [F.norm]; split
      · simp only [plus_eval, ha.1, hb.1, F.eval]
      · exact alone_eval p _
    · intro h; simp only [F.squares, Bool.and_eq_true] at h
      have x := ha.2 h.1; have y := hb.2 h.2
      have := root_grows x.1 (show a.eval p ≤ a.eval p + b.eval p by grind)
      have := root_grows y.1 (show b.eval p ≤ a.eval p + b.eval p by grind)
      simp only [F.eval, F.sides, T.eval, greater_at_most]; grind
  | sub a b ha hb =>
    refine ⟨fun up => ?_, fun h => by simp [F.squares] at h⟩
    simp only [F.norm]; split
    · simp only [plus_eval, times_eval, ha.1, hb.1, F.eval, cast_neg, cast_one]; grind
    · exact alone_eval p _
  | mul a b ha hb =>
    constructor
    · intro up; simp only [F.norm]; split
      · rename_i h; split
        · simp only [times_eval, hb.1, F.eval, whole_eval p h]
        · exact alone_eval p _
      · rename_i n h; split
        · simp only [times_eval, ha.1, F.eval, whole_eval p h]; grind
        · exact alone_eval p _
      · split
        · rename_i h
          rw [each_eval p (.mul a) (k := a.eval p) (by have := positive_eval p h; grind) (fun e => rfl), hb.1]; rfl
        · split
          · rename_i h
            rw [each_eval p (.mul b) (k := b.eval p) (by have := positive_eval p h; grind) (fun e => rfl), ha.1]; simp only [F.eval]; grind
          · exact alone_eval p _
    · intro h; simp only [F.squares, decide_eq_true_eq] at h; subst h
      have q := square_nonneg (a.eval p); have r := Number.sqrt_sq _ q; have r0 := Number.sqrt_nonneg (a.eval p * a.eval p)
      have u := le_of_sq_le (a := a.eval p) r0 (by grind); have v := le_of_sq_le (a := -a.eval p) r0 (by grind)
      simp only [F.eval, F.sides, T.eval, times_eval, ha.1, greater_at_most, cast_neg, cast_one]; grind
  | div a b ha hb =>
    refine ⟨fun up => ?_, fun h => by simp [F.squares] at h⟩
    simp only [F.norm]; split
    · rename_i h; have q := positive_eval p h
      rw [over_eval p q, ha.1]; simp only [F.eval]; grind
    · exact alone_eval p _
  | min a b ha hb | max a b ha hb =>
    refine ⟨fun up => ?_, fun h => by simp [F.squares] at h⟩
    simp only [F.norm]; split
    · simp only [T.eval, ha.1, hb.1, F.eval]
    · exact alone_eval p _
  | sqrt a ha =>
    refine ⟨fun up => ?_, fun h => by simp [F.squares] at h⟩
    simp only [F.norm]; split
    · exact alone_eval p _
    · rename_i h; have h : a.squares = true := by cases q : a.squares <;> simp [q] at h ⊢
      split
      · simp only [T.eval, alone_eval]; exact greater_same (ha.2 h).2
      · exact alone_eval p _
  | _ => exact ⟨fun up => alone_eval p _, fun h => by simp [F.squares] at h⟩
/-- Taking a sum apart never changes what it comes to. -/
theorem taken_eval (p : Nat → K) (e : F) (up : Bool) : (e.norm up).eval p = e.eval p := (taken p e).1 up
theorem rangeAll_holds (b : Box) (p : Nat → K) (h : b.holds p) (l) : ∀ r, rangeAll b l = some r → r.holds (total p l) := by
  induction l with
  | nil => intro r d; cases d; simp only [total, I.holds, cast_zero]; grind
  | cons t l ih =>
    obtain ⟨n, e⟩ := t
    intro r d; simp only [rangeAll, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨u, du, v, dv, d⟩ := d; subst d
    exact addB_holds (scaleB_holds n (e.range_holds b p h u du).2) (ih v dv)
theorem T.range_holds (n : T) (b : Box) (p : Nat → K) (h : b.holds p) : ∀ r, n.range b = some r → r.holds (n.eval p) := by
  induction n with
  | sum l =>
    intro r d; simp only [T.range, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, d⟩ := d; exact fit_holds d (rangeAll_holds b p h l u du)
  | mn x y hx hy =>
    intro r d; simp only [T.range, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨u, du, v, dv, d⟩ := d; subst d; exact minB_holds (hx u du) (hy v dv)
  | mx x y hx hy =>
    intro r d; simp only [T.range, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨u, du, v, dv, d⟩ := d; subst d; exact maxB_holds (hx u du) (hy v dv)
end

/-! ## The check of a box that was cut into pieces. How it was cut is not trusted. -/
/-- Everywhere in the box the formula has a value, and it is at most zero. `n` is the formula taken apart. -/
def settled (e : F) (n : T) (b : Box) : Bool :=
  match e.range b with
  | none => false
  | some r => r.hi ≤ 0 || match n.range b with | some s => s.hi ≤ 0 | none => false
def covers (e : F) (n : T) : Tree → Box → Bool
  | .leaf, b => settled e n b
  | .cut i l r, b => covers e n l (b.left i) && covers e n r (b.right i)

section
variable [Curves K]
theorem at_most_zero {r : I} {x : K} (h : r.holds x) (q : r.hi ≤ 0) : x ≤ 0 := by
  have := cast_le (K := K) q; rw [cast_zero] at this
  exact le_of_mul (one_cast_pos (K := K)) (by have := h.2; grind)
theorem settled_holds {e : F} {n : T} (same : ∀ p : Nat → K, n.eval p = e.eval p) {b : Box} (h : settled e n b = true) (p : Nat → K) (q : b.holds p) : e.ok p ∧ e.eval p ≤ 0 := by
  unfold settled at h; split at h
  · cases h
  · rename_i r d; have a := e.range_holds b p q r d
    refine ⟨a.1, ?_⟩
    simp only [Bool.or_eq_true, decide_eq_true_eq] at h
    rcases h with h | h
    · exact at_most_zero a.2 h
    · split at h
      · rename_i s ds; simp only [decide_eq_true_eq] at h
        have := T.range_holds n b p q s ds; rw [same] at this; exact at_most_zero this h
      · cases h
theorem halves (b : Box) (i : Nat) (p : Nat → K) (h : b.holds p) : (b.left i).holds p ∨ (b.right i).holds p :=
  cut_cover b i (fun j => p j * (one : K)) h
/-- If the check passes, the formula is at most zero at every point of the box and every position of every slider. -/
theorem covers_holds (e : F) {n : T} (same : ∀ p : Nat → K, n.eval p = e.eval p) (t : Tree) : ∀ b, covers e n t b = true → ∀ p : Nat → K, b.holds p → e.ok p ∧ e.eval p ≤ 0 := by
  induction t with
  | leaf => exact fun b h p q => settled_holds same h p q
  | cut i l r hl hr =>
    intro b h p q
    simp only [covers, Bool.and_eq_true] at h
    rcases halves b i p q with c | c
    · exact hl _ h.1 p c
    · exact hr _ h.2 p c
end
end Geo
#print axioms Geo.holds_order
#print axioms Geo.fit_holds
#print axioms Geo.F.range_holds
#print axioms Geo.whole_eval
#print axioms Geo.cast_two
#print axioms Geo.half_of
#print axioms Geo.twice_half
#print axioms Geo.total_put
#print axioms Geo.total_putAll
#print axioms Geo.total_times
#print axioms Geo.plus_eval
#print axioms Geo.lesser_grows
#print axioms Geo.oneOr_grows
#print axioms Geo.oneOr_turned
#print axioms Geo.oneOr_greater
#print axioms Geo.oneOr_lesser
#print axioms Geo.orElse_same
#print axioms Geo.lesser_up
#print axioms Geo.greater_up
#print axioms Geo.lesser_down
#print axioms Geo.greater_down
#print axioms Geo.times_eval
#print axioms Geo.each_eval
#print axioms Geo.shared_out
#print axioms Geo.positive_eval
#print axioms Geo.alone_eval
#print axioms Geo.part_over
#print axioms Geo.over_eval
#print axioms Geo.root_grows
#print axioms Geo.greater_same
#print axioms Geo.taken
#print axioms Geo.taken_eval
#print axioms Geo.rangeAll_holds
#print axioms Geo.T.range_holds
#print axioms Geo.at_most_zero
#print axioms Geo.settled_holds
#print axioms Geo.halves
#print axioms Geo.covers_holds
