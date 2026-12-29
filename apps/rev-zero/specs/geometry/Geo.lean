/-! What a declared shape is, and why passing a check means something about it.

Core Lean only. Every theorem holds for any ordered field with square roots, so for the real
numbers too, without this file having to know what a real number is. Lengths are whole ticks of
0.0001 mm, so the checker computes with integers and never rounds unless it says which way. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast

/-- What is assumed of numbers: an ordered field in which roots exist. -/
class Number (K : Type) extends Field K, LE K, LT K where
  linear : Std.IsLinearOrder K
  lawful : Std.LawfulOrderLT K
  ordered : OrderedRing K
  sqrt : K → K
  sqrt_nonneg : ∀ x, 0 ≤ sqrt x
  sqrt_sq : ∀ x, 0 ≤ x → sqrt x * sqrt x = x
attribute [instance] Number.linear Number.lawful Number.ordered

variable {K : Type} [Number K]

/-- A declared shape or claim. Axes 0, 1, 2 are x, y, z; the rest are sliders. -/
inductive E
  | ax (i : Nat) | c (q : Int)
  | add (a b : E) | sub (a b : E) | min (a b : E) | max (a b : E)
  | hyp (a b : E)
deriving Repr, BEq, DecidableEq, Inhabited

open Classical in
noncomputable def lesser (a b : K) : K := if a ≤ b then a else b
open Classical in
noncomputable def greater (a b : K) : K := if a ≤ b then b else a

noncomputable def E.eval (p : Nat → K) : E → K
  | .ax i => p i | .c q => (q : K)
  | .add a b => a.eval p + b.eval p
  | .sub a b => a.eval p - b.eval p
  | .min a b => lesser (a.eval p) (b.eval p)
  | .max a b => greater (a.eval p) (b.eval p)
  | .hyp a b => Number.sqrt (a.eval p * a.eval p + b.eval p * b.eval p)

/-- The solid a formula stands for: a set of points. -/
def E.solid (e : E) (p : Nat → K) : Prop := e.eval p ≤ 0

/-! ## Numbers -/
theorem cast_le {a b : Int} (h : a ≤ b) : (a : K) ≤ (b : K) := by
  have := OrderedRing.nonneg_intCast_of_nonneg (R := K) (b - a) (by omega)
  rw [Ring.intCast_sub] at this; grind
theorem cast_add (a b : Int) : ((a + b : Int) : K) = (a : K) + b := Ring.intCast_add a b
theorem cast_sub (a b : Int) : ((a - b : Int) : K) = (a : K) - b := Ring.intCast_sub a b
theorem cast_mul (a b : Int) : ((a * b : Int) : K) = (a : K) * b := Ring.intCast_mul a b
theorem cast_neg (a : Int) : ((-a : Int) : K) = -(a : K) := Ring.intCast_neg a
theorem cast_zero : ((0 : Int) : K) = 0 := Ring.intCast_zero
theorem cast_one : ((1 : Int) : K) = 1 := Ring.intCast_one

theorem square_nonneg (a : K) : 0 ≤ a * a := by
  have : 0 ≤ a ^ 2 := OrderedRing.sq_nonneg
  grind
theorem le_of_sq_le {a b : K} (hb : 0 ≤ b) (h : a * a ≤ b * b) : a ≤ b := by
  by_cases q : a ≤ b
  · exact q
  · have := OrderedRing.mul_pos (show 0 < a - b by grind) (show 0 < a + b by grind)
    grind
theorem sq_le {a b : K} (ha : 0 ≤ a) (h : a ≤ b) : a * a ≤ b * b := by
  have h1 := OrderedRing.mul_le_mul_of_nonneg_left h ha
  have h2 := OrderedRing.mul_le_mul_of_nonneg_right h (show 0 ≤ b by grind)
  grind

theorem hyp_nonneg (a b : K) : 0 ≤ Number.sqrt (a*a + b*b) := Number.sqrt_nonneg _
theorem hyp_sq (a b : K) : Number.sqrt (a*a + b*b) * Number.sqrt (a*a + b*b) = a*a + b*b :=
  Number.sqrt_sq _ (by have := square_nonneg a; have := square_nonneg b; grind)

/-- The length of a side cannot change faster than its ends move: the triangle inequality. -/
theorem hyp_lipschitz (a b c d : K) :
    (Number.sqrt (a*a + b*b) - Number.sqrt (c*c + d*d)) * (Number.sqrt (a*a + b*b) - Number.sqrt (c*c + d*d))
      ≤ (a-c)*(a-c) + (b-d)*(b-d) := by
  have hh := hyp_sq a b; have gg := hyp_sq c d
  have h1 := hyp_nonneg a b; have g1 := hyp_nonneg c d
  generalize Number.sqrt (a*a + b*b) = h at *
  generalize Number.sqrt (c*c + d*d) = g at *
  have key : a*c + b*d ≤ h*g := by
    apply le_of_sq_le (OrderedRing.mul_nonneg h1 g1)
    have s := square_nonneg (a*d - b*c)
    have e : (h*g)*(h*g) = (a*a+b*b)*(c*c+d*d) := by rw [← hh, ← gg]; grind
    rw [e]; grind
  grind

/-! ## Sums that cancel: a claim is brought to a form in which equal parts cancel out -/
structure Lin where
  k : Int
  terms : List (Int × E)
deriving Repr, Inhabited
inductive N | lin (l : Lin) | mn (a b : N) | mx (a b : N)
deriving Repr, Inhabited

noncomputable def sumT (p : Nat → K) : List (Int × E) → K
  | [] => 0
  | (n, e) :: r => (n : K) * e.eval p + sumT p r
noncomputable def Lin.eval (p : Nat → K) (l : Lin) : K := (l.k : K) + sumT p l.terms
noncomputable def N.eval (p : Nat → K) : N → K
  | .lin l => l.eval p
  | .mn a b => lesser (a.eval p) (b.eval p)
  | .mx a b => greater (a.eval p) (b.eval p)

def ins (n : Int) (e : E) : List (Int × E) → List (Int × E)
  | [] => [(n, e)]
  | (m, f) :: r => if e = f then (if n + m = 0 then r else (n + m, f) :: r) else (m, f) :: ins n e r
def addT : List (Int × E) → List (Int × E) → List (Int × E)
  | [], r => r
  | (n, e) :: l, r => addT l (ins n e r)
def Lin.add (a b : Lin) : Lin := ⟨a.k + b.k, addT a.terms b.terms⟩
def addLin (l : Lin) : N → N
  | .lin m => .lin (l.add m)
  | .mn a b => .mn (addLin l a) (addLin l b)
  | .mx a b => .mx (addLin l a) (addLin l b)
def N.add : N → N → N
  | .lin l, n => addLin l n
  | .mn a b, n => .mn (a.add n) (b.add n)
  | .mx a b, n => .mx (a.add n) (b.add n)
def N.neg : N → N
  | .lin l => .lin ⟨-l.k, l.terms.map fun t => (-t.1, t.2)⟩
  | .mn a b => .mx a.neg b.neg
  | .mx a b => .mn a.neg b.neg
def E.norm : E → N
  | .c q => .lin ⟨q, []⟩
  | .add a b => a.norm.add b.norm
  | .sub a b => a.norm.add b.norm.neg
  | .min a b => .mn a.norm b.norm
  | .max a b => .mx a.norm b.norm
  | e => .lin ⟨0, [(1, e)]⟩

theorem sumT_ins (p : Nat → K) (n e) (r) : sumT p (ins n e r) = (n : K) * e.eval p + sumT p r := by
  induction r with
  | nil => simp [ins, sumT]
  | cons t r ih =>
    obtain ⟨m, f⟩ := t
    simp only [ins]
    split
    · rename_i h; subst h
      split
      · rename_i h0
        have : (n : K) + m = 0 := by rw [← cast_add, h0, cast_zero]
        simp only [sumT]; grind
      · simp only [sumT, cast_add]; grind
    · simp only [sumT, ih]; grind
theorem sumT_add (p : Nat → K) (l) : ∀ r, sumT p (addT l r) = sumT p l + sumT p r := by
  induction l with
  | nil => intro r; simp only [addT, sumT]; grind
  | cons t l ih => intro r; obtain ⟨n, e⟩ := t; simp only [addT, ih, sumT_ins, sumT]; grind
theorem sumT_neg (p : Nat → K) (l) : sumT p (l.map fun t => (-t.1, t.2)) = - sumT p l := by
  induction l with
  | nil => simp only [List.map, sumT]; grind
  | cons t l ih => simp only [List.map, sumT, ih, cast_neg]; grind
theorem addLin_eval (p : Nat → K) (l : Lin) (n : N) : (addLin l n).eval p = l.eval p + n.eval p := by
  induction n with
  | lin m => simp only [addLin, N.eval, Lin.eval, Lin.add, sumT_add, cast_add]; grind
  | mn a b ha hb => simp only [addLin, N.eval, ha, hb, lesser]; grind
  | mx a b ha hb => simp only [addLin, N.eval, ha, hb, greater]; grind
theorem N.add_eval (p : Nat → K) (a b : N) : (a.add b).eval p = a.eval p + b.eval p := by
  induction a with
  | lin l => exact addLin_eval p l b
  | mn a c ha hc => simp only [N.add, N.eval, ha, hc, lesser]; grind
  | mx a c ha hc => simp only [N.add, N.eval, ha, hc, greater]; grind
theorem N.neg_eval (p : Nat → K) (a : N) : a.neg.eval p = - a.eval p := by
  induction a with
  | lin l => simp only [N.neg, N.eval, Lin.eval, sumT_neg, cast_neg]; grind
  | mn a c ha hc => simp only [N.neg, N.eval, ha, hc, lesser, greater]; grind
  | mx a c ha hc => simp only [N.neg, N.eval, ha, hc, lesser, greater]; grind
/-- Rewriting a claim never changes what it says. -/
theorem norm_eval (p : Nat → K) (e : E) : e.norm.eval p = e.eval p := by
  induction e with
  | ax i => simp only [E.norm, N.eval, Lin.eval, sumT, E.eval, cast_zero, cast_one]; grind
  | c q => simp only [E.norm, N.eval, Lin.eval, sumT, E.eval]; grind
  | add a b ha hb => simp only [E.norm, N.add_eval, ha, hb, E.eval]
  | sub a b ha hb => simp only [E.norm, N.add_eval, N.neg_eval, ha, hb, E.eval]; grind
  | min a b ha hb => simp only [E.norm, N.eval, ha, hb, E.eval]
  | max a b ha hb => simp only [E.norm, N.eval, ha, hb, E.eval]
  | hyp a b => simp only [E.norm, N.eval, Lin.eval, sumT, cast_zero, cast_one]; grind

/-! ## Bounds over a box, in whole ticks -/
structure I where
  lo : Int
  hi : Int
deriving Repr, Inhabited, BEq
def I.has (i : I) (x : K) : Prop := (i.lo : K) ≤ x ∧ x ≤ (i.hi : K)
abbrev Box := Array I
def Box.at (b : Box) (i : Nat) : I := b.getD i ⟨0, 0⟩
def Box.has (b : Box) (p : Nat → K) : Prop := ∀ i, (b.at i).has (p i)

def least (i : I) : Nat := if 0 ≤ i.lo then i.lo.toNat else if i.hi ≤ 0 then (-i.hi).toNat else 0
def most (i : I) : Nat := Nat.max i.lo.natAbs i.hi.natAbs
def hypI (a b : I) : I :=
  ⟨Nat.sqrt (least a * least a + least b * least b), Nat.sqrt (most a * most a + most b * most b) + 1⟩
def scaleI (n : Int) (i : I) : I := if 0 ≤ n then ⟨n * i.lo, n * i.hi⟩ else ⟨n * i.hi, n * i.lo⟩

def E.range (b : Box) : E → I
  | .ax i => b.at i | .c q => ⟨q, q⟩
  | .add a d => ⟨(a.range b).lo + (d.range b).lo, (a.range b).hi + (d.range b).hi⟩
  | .sub a d => ⟨(a.range b).lo - (d.range b).hi, (a.range b).hi - (d.range b).lo⟩
  | .min a d => ⟨Min.min (a.range b).lo (d.range b).lo, Min.min (a.range b).hi (d.range b).hi⟩
  | .max a d => ⟨Max.max (a.range b).lo (d.range b).lo, Max.max (a.range b).hi (d.range b).hi⟩
  | .hyp a d => hypI (a.range b) (d.range b)
def rangeT (b : Box) : List (Int × E) → I
  | [] => ⟨0, 0⟩
  | (n, e) :: r => let x := scaleI n (e.range b); let y := rangeT b r; ⟨x.lo + y.lo, x.hi + y.hi⟩
def N.range (b : Box) : N → I
  | .lin l => let y := rangeT b l.terms; ⟨l.k + y.lo, l.k + y.hi⟩
  | .mn a c => ⟨Min.min (a.range b).lo (c.range b).lo, Min.min (a.range b).hi (c.range b).hi⟩
  | .mx a c => ⟨Max.max (a.range b).lo (c.range b).lo, Max.max (a.range b).hi (c.range b).hi⟩

theorem least_le {i : I} {x : K} (h : i.has x) : ((least i : Int) : K) * (least i : Int) ≤ x * x := by
  obtain ⟨h1, h2⟩ := h
  unfold least
  split
  · rename_i q
    have : ((i.lo.toNat : Nat) : Int) = i.lo := Int.toNat_of_nonneg q
    rw [this]; exact sq_le (by have := cast_le (K := K) q; rw [cast_zero] at this; exact this) h1
  · split
    · rename_i q
      have : (((-i.hi).toNat : Nat) : Int) = -i.hi := Int.toNat_of_nonneg (by omega)
      rw [this]
      have c := cast_le (K := K) (show (0:Int) ≤ -i.hi by omega); rw [cast_zero] at c
      have := sq_le (a := ((-i.hi : Int) : K)) (b := -x) c (by rw [cast_neg]; grind)
      grind
    · have := square_nonneg x
      have z : (((0:Nat):Int) : K) = 0 := cast_zero
      rw [z]; grind
theorem le_most {i : I} {x : K} (h : i.has x) : x * x ≤ ((most i : Int) : K) * (most i : Int) := by
  obtain ⟨h1, h2⟩ := h
  have a1 : i.hi ≤ (most i : Int) := by have : i.hi.natAbs ≤ most i := Nat.le_max_right _ _; omega
  have a2 : -(most i : Int) ≤ i.lo := by have : i.lo.natAbs ≤ most i := Nat.le_max_left _ _; omega
  have b1 := cast_le (K := K) a1; have b2 := cast_le (K := K) a2; rw [cast_neg] at b2
  by_cases q : 0 ≤ x
  · exact sq_le q (by grind)
  · have := sq_le (a := -x) (b := ((most i : Int) : K)) (by grind) (by grind)
    grind

theorem hypI_sound {a b : I} {x y : K} (hx : a.has x) (hy : b.has y) :
    (hypI a b).has (Number.sqrt (x*x + y*y)) := by
  have l1 := least_le hx; have l2 := least_le hy; have m1 := le_most hx; have m2 := le_most hy
  have s := hyp_sq x y; have s0 := hyp_nonneg x y
  constructor
  · apply le_of_sq_le s0
    rw [s]
    have q := Nat.sqrt_le (least a * least a + least b * least b)
    have q' : ((Nat.sqrt (least a * least a + least b * least b) : Nat) : Int) * (Nat.sqrt (least a * least a + least b * least b) : Nat)
        ≤ (least a : Int) * least a + (least b : Int) * least b := by exact_mod_cast q
    have := cast_le (K := K) q'
    rw [cast_mul, cast_add, cast_mul, cast_mul] at this
    simp only [hypI]; grind
  · have q := Nat.lt_succ_sqrt (most a * most a + most b * most b)
    have q' : (most a : Int) * most a + (most b : Int) * most b ≤
       ((Nat.sqrt (most a * most a + most b * most b) : Nat) + 1 : Int) * ((Nat.sqrt (most a * most a + most b * most b) : Nat) + 1 : Int) := by
      exact_mod_cast Nat.le_of_lt q
    have := cast_le (K := K) q'
    rw [cast_mul, cast_add, cast_mul, cast_mul] at this
    apply le_of_sq_le
    · have := cast_le (K := K) (show (0:Int) ≤ (hypI a b).hi by simp only [hypI]; omega)
      rw [cast_zero] at this; exact this
    · rw [s]; simp only [hypI]; grind

theorem scaleI_sound (n : Int) {i : I} {x : K} (h : i.has x) : (scaleI n i).has ((n : K) * x) := by
  obtain ⟨h1, h2⟩ := h
  unfold scaleI
  split
  · rename_i q; have q' := cast_le (K := K) q; rw [cast_zero] at q'
    constructor <;> simp only [cast_mul]
    · exact OrderedRing.mul_le_mul_of_nonneg_left h1 q'
    · exact OrderedRing.mul_le_mul_of_nonneg_left h2 q'
  · rename_i q; have q' := cast_le (K := K) (show n ≤ 0 by omega); rw [cast_zero] at q'
    constructor <;> simp only [cast_mul]
    · exact OrderedRing.mul_le_mul_of_nonpos_left h2 q'
    · exact OrderedRing.mul_le_mul_of_nonpos_left h1 q'

theorem cast_min (a b : Int) : ((Min.min a b : Int) : K) ≤ a ∧ ((Min.min a b : Int) : K) ≤ b :=
  ⟨cast_le (Int.min_le_left _ _), cast_le (Int.min_le_right _ _)⟩
theorem cast_max (a b : Int) : (a : K) ≤ (Max.max a b : Int) ∧ (b : K) ≤ (Max.max a b : Int) :=
  ⟨cast_le (Int.le_max_left _ _), cast_le (Int.le_max_right _ _)⟩
theorem min_sound {a b : I} {x y : K} (hx : a.has x) (hy : b.has y) :
    I.has ⟨Min.min a.lo b.lo, Min.min a.hi b.hi⟩ (lesser x y) := by
  obtain ⟨h1,h2⟩ := hx; obtain ⟨h3,h4⟩ := hy
  have m := cast_min (K := K) a.lo b.lo
  constructor
  · simp only [lesser]; grind
  · simp only [lesser]
    rcases Int.le_total a.hi b.hi with q | q
    · have := cast_le (K := K) q; rw [Int.min_eq_left q]; grind
    · have := cast_le (K := K) q; rw [Int.min_eq_right q]; grind
theorem max_sound {a b : I} {x y : K} (hx : a.has x) (hy : b.has y) :
    I.has ⟨Max.max a.lo b.lo, Max.max a.hi b.hi⟩ (greater x y) := by
  obtain ⟨h1,h2⟩ := hx; obtain ⟨h3,h4⟩ := hy
  have m := cast_max (K := K) a.hi b.hi
  constructor
  · simp only [greater]
    rcases Int.le_total a.lo b.lo with q | q
    · have := cast_le (K := K) q; rw [Int.max_eq_right q]; grind
    · have := cast_le (K := K) q; rw [Int.max_eq_left q]; grind
  · simp only [greater]; grind

theorem range_sound (e : E) (b : Box) (p : Nat → K) (h : b.has p) : (e.range b).has (e.eval p) := by
  induction e with
  | ax i => exact h i
  | c q => simp only [E.range, E.eval, I.has]; grind
  | add a c ha hc => simp only [E.range, E.eval, I.has, cast_add] at *; grind
  | sub a c ha hc => simp only [E.range, E.eval, I.has, cast_sub] at *; grind
  | min a c ha hc => exact min_sound ha hc
  | max a c ha hc => exact max_sound ha hc
  | hyp a c ha hc => exact hypI_sound ha hc
theorem rangeT_sound (l) (b : Box) (p : Nat → K) (h : b.has p) : (rangeT b l).has (sumT p l) := by
  induction l with
  | nil => simp only [rangeT, sumT, I.has, cast_zero]; grind
  | cons t l ih =>
    obtain ⟨n, e⟩ := t
    have := scaleI_sound n (range_sound e b p h)
    simp only [rangeT, sumT, I.has, cast_add] at *; grind
theorem N.range_sound (n : N) (b : Box) (p : Nat → K) (h : b.has p) : (n.range b).has (n.eval p) := by
  induction n with
  | lin l => have := rangeT_sound l.terms b p h; simp only [N.range, N.eval, Lin.eval, I.has, cast_add] at *; grind
  | mn a c ha hc => exact min_sound ha hc
  | mx a c ha hc => exact max_sound ha hc

/-! ## The checker. How the box was cut up is the kernel's evidence, and is not trusted. -/
inductive Tree | leaf | cut (axis : Nat) (l r : Tree)
deriving Inhabited
def Box.left (b : Box) (i : Nat) : Box := b.setIfInBounds i ⟨(b.at i).lo, ((b.at i).lo + (b.at i).hi) / 2⟩
def Box.right (b : Box) (i : Nat) : Box := b.setIfInBounds i ⟨((b.at i).lo + (b.at i).hi) / 2, (b.at i).hi⟩

def check (n : N) : Tree → Box → Bool
  | .leaf, b => (n.range b).hi ≤ 0
  | .cut i l r, b => check n l (b.left i) && check n r (b.right i)

theorem at_set (b : Box) (i j : Nat) (v : I) :
    Box.at (b.setIfInBounds i v) j = if i = j ∧ j < b.size then v else b.at j := by
  unfold Box.at; simp only [Array.getD_eq_getD_getElem?, Array.getElem?_setIfInBounds]
  split <;> split <;> simp_all <;> omega
theorem cut_cover (b : Box) (i : Nat) (p : Nat → K) (h : b.has p) : (b.left i).has p ∨ (b.right i).has p := by
  rcases Std.IsLinearPreorder.le_total (p i) (((((b.at i).lo + (b.at i).hi) / 2 : Int)) : K) with q | q
  · left; intro j; unfold Box.left; rw [at_set]; split
    · rename_i c; obtain ⟨rfl, _⟩ := c; exact ⟨(h i).1, q⟩
    · exact h j
  · right; intro j; unfold Box.right; rw [at_set]; split
    · rename_i c; obtain ⟨rfl, _⟩ := c; exact ⟨q, (h i).2⟩
    · exact h j

/-- If the checker accepts, the claim holds at every point of the box and every position of every slider. -/
theorem check_sound (e : E) (t : Tree) : ∀ b, check e.norm t b = true →
    ∀ p : Nat → K, b.has p → e.eval p ≤ 0 := by
  induction t with
  | leaf =>
    intro b h p hp
    have q := (N.range_sound e.norm b p hp).2; rw [norm_eval] at q
    simp only [check, decide_eq_true_eq] at h
    have := cast_le (K := K) h; rw [cast_zero] at this; grind
  | cut i l r hl hr =>
    intro b h p hp
    simp only [check, Bool.and_eq_true] at h
    rcases cut_cover b i p hp with q | q
    · exact hl _ h.1 p q
    · exact hr _ h.2 p q

/-! ## How fast a formula can change -/
def E.free (S : List Nat) : E → Bool
  | .ax i => !S.contains i | .c _ => true
  | .add a b | .sub a b | .min a b | .max a b | .hyp a b => a.free S && b.free S
theorem free_eval (S) (e : E) (h : e.free S = true) (p q : Nat → K) (hp : ∀ i, i ∉ S → p i = q i) :
    e.eval p = e.eval q := by
  induction e with
  | ax i => simp only [E.free, Bool.not_eq_true', List.contains_eq_mem, decide_eq_false_iff_not] at h; exact hp i h
  | c _ => rfl
  | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
    simp only [E.free, Bool.and_eq_true] at h; simp only [E.eval, ha h.1, hb h.2]

/-- Square of the distance between two points along the axes in `S`. -/
def dist2 (p q : Nat → K) : List Nat → K
  | [] => 0
  | i :: S => (p i - q i) * (p i - q i) + dist2 p q S
theorem dist2_nonneg (p q : Nat → K) (S) : 0 ≤ dist2 p q S := by
  induction S with
  | nil => simp only [dist2]; grind
  | cons i S ih => have := square_nonneg (p i - q i); simp only [dist2]; grind
theorem dist2_mem (p q : Nat → K) (S) (i) (h : i ∈ S) : (p i - q i) * (p i - q i) ≤ dist2 p q S := by
  induction S with
  | nil => simp at h
  | cons j S ih =>
    simp only [dist2]
    rcases List.mem_cons.1 h with rfl | h
    · have := dist2_nonneg p q S; grind
    · have := ih h; have := square_nonneg (p j - q j); grind
theorem dist2_split (p q : Nat → K) (S) (f : Nat → Bool) :
    dist2 p q S = dist2 p q (S.filter f) + dist2 p q (S.filter fun i => !f i) := by
  induction S with
  | nil => simp only [List.filter, dist2]; grind
  | cons i S ih => simp only [dist2, List.filter_cons, ih]; cases f i <;> simp [dist2] <;> grind

/-- `gentle S e`: the value of `e` changes by no more than the distance moved along `S`. -/
def E.gentle (S : List Nat) : E → Bool
  | .ax _ => true | .c _ => true
  | .add a b | .sub a b => (a.gentle S && b.free S) || (a.free S && b.gentle S)
  | .min a b | .max a b => a.gentle S && b.gentle S
  | .hyp a b =>
    let A := S.filter fun i => !a.free [i]
    let B := S.filter fun i => !(!a.free [i])
    a.gentle A && b.gentle B && a.free B && b.free A

/-- Moves only along `S`, for the axes that matter. -/
def Along (S : List Nat) (e : E) (p q : Nat → K) : Prop := ∀ i, i ∉ S → e.free [i] = false → p i = q i
theorem Along.sub1 {S} {e a : E} {p q : Nat → K} (h : Along S e p q)
    (s : ∀ i, a.free [i] = false → e.free [i] = false) : Along S a p q := fun i hi ha => h i hi (s i ha)
theorem free_along (e : E) (p q : Nat → K) (h : ∀ i, e.free [i] = false → p i = q i) : e.eval p = e.eval q := by
  induction e with
  | ax i => exact h i (by simp [E.free])
  | c _ => rfl
  | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
    simp only [E.free, Bool.and_eq_false_iff] at h
    simp only [E.eval, ha fun i x => h i (.inl x), hb fun i x => h i (.inr x)]
theorem free_one {S} {e : E} (h : e.free S = true) {i} (hi : i ∈ S) : e.free [i] = true := by
  induction e with
  | ax j => simp only [E.free, Bool.not_eq_true', List.contains_eq_mem, decide_eq_false_iff_not] at *; intro c; simp at c; subst c; exact h hi
  | c _ => rfl
  | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
    simp only [E.free, Bool.and_eq_true] at *; exact ⟨ha h.1, hb h.2⟩
theorem still {S} {e : E} {p q : Nat → K} (f : e.free S = true) (h : Along S e p q) : e.eval p = e.eval q :=
  free_along e p q fun i hi => h i (fun c => by rw [free_one f c] at hi; cases hi) hi

theorem between {x y z D : K} (h1 : x ≤ y ∨ z ≤ y) (h2 : y ≤ x ∨ y ≤ z) (hx : x*x ≤ D) (hz : z*z ≤ D) : y*y ≤ D := by
  by_cases n : 0 ≤ y
  · rcases h2 with h | h
    · have := sq_le n h; grind
    · have := sq_le n h; grind
  · rcases h1 with h | h
    · have := sq_le (a := -y) (b := -x) (by grind) (by grind); grind
    · have := sq_le (a := -y) (b := -z) (by grind) (by grind); grind
theorem pick_min {a b c d D : K} (h1 : (a-b)*(a-b) ≤ D) (h2 : (c-d)*(c-d) ≤ D) :
    (lesser a c - lesser b d)*(lesser a c - lesser b d) ≤ D := by
  apply between (x := a-b) (z := c-d) _ _ h1 h2 <;> simp only [lesser] <;> clear h1 h2 <;> split <;> split <;>
    first | (left; grind) | (right; grind)
theorem pick_max {a b c d D : K} (h1 : (a-b)*(a-b) ≤ D) (h2 : (c-d)*(c-d) ≤ D) :
    (greater a c - greater b d)*(greater a c - greater b d) ≤ D := by
  apply between (x := a-b) (z := c-d) _ _ h1 h2 <;> simp only [greater] <;> clear h1 h2 <;> split <;> split <;>
    first | (left; grind) | (right; grind)

theorem gentle_sound (e : E) : ∀ S, e.gentle S = true → ∀ p q : Nat → K, Along S e p q →
    (e.eval p - e.eval q) * (e.eval p - e.eval q) ≤ dist2 p q S := by
  induction e with
  | ax i =>
    intro S _ p q h
    by_cases m : i ∈ S
    · exact dist2_mem p q S i m
    · have e := h i m (by simp [E.free]); have := dist2_nonneg p q S; simp only [E.eval, e]; grind
  | c _ => intro S _ p q _; have := dist2_nonneg p q S; simp only [E.eval]; grind
  | add a b ha hb | sub a b ha hb =>
    intro S g p q h
    have h1 : Along S a p q := h.sub1 fun i x => by simp only [E.free, x, Bool.false_and]
    have h2 : Along S b p q := h.sub1 fun i x => by simp only [E.free, x, Bool.and_false]
    simp only [E.gentle, Bool.or_eq_true, Bool.and_eq_true] at g
    simp only [E.eval]
    rcases g with ⟨g1, g2⟩ | ⟨g1, g2⟩
    · have := ha S g1 p q h1; have e := still g2 h2; clear ha hb; rw [e]; grind
    · have := hb S g2 p q h2; have e := still g1 h1; clear ha hb; rw [e]; grind
  | min a b ha hb | max a b ha hb =>
    intro S g p q h
    simp only [E.gentle, Bool.and_eq_true] at g
    have h1 := ha S g.1 p q (h.sub1 fun i x => by simp only [E.free, x, Bool.false_and])
    have h2 := hb S g.2 p q (h.sub1 fun i x => by simp only [E.free, x, Bool.and_false])
    first | exact pick_min h1 h2 | exact pick_max h1 h2
  | hyp a b ha hb =>
    intro S g p q h
    simp only [E.gentle, Bool.and_eq_true] at g
    obtain ⟨⟨⟨g1, g2⟩, g3⟩, g4⟩ := g
    have h1 := ha _ g1 p q fun i hi hf => h i (fun c => hi (List.mem_filter.2 ⟨c, by simp [hf]⟩)) (by simp only [E.free, hf, Bool.false_and])
    have h2 := hb _ g2 p q fun i hi hf => by
      by_cases c : i ∈ S
      · cases fa : a.free [i]
        · have := free_one g4 (List.mem_filter.2 ⟨c, by simp [fa]⟩); rw [this] at hf; cases hf
        · exact absurd (List.mem_filter.2 ⟨c, by simp [fa]⟩) hi
      · exact h i c (by simp only [E.free, hf, Bool.and_false])
    have := hyp_lipschitz (a.eval p) (b.eval p) (a.eval q) (b.eval q)
    rw [dist2_split p q S fun i => !a.free [i]]
    simp only [E.eval]; grind
end Geo

#print axioms Geo.cast_le
#print axioms Geo.cast_add
#print axioms Geo.cast_sub
#print axioms Geo.cast_mul
#print axioms Geo.cast_neg
#print axioms Geo.cast_zero
#print axioms Geo.cast_one
#print axioms Geo.square_nonneg
#print axioms Geo.le_of_sq_le
#print axioms Geo.sq_le
#print axioms Geo.hyp_nonneg
#print axioms Geo.hyp_sq
#print axioms Geo.hyp_lipschitz
#print axioms Geo.sumT_ins
#print axioms Geo.sumT_add
#print axioms Geo.sumT_neg
#print axioms Geo.addLin_eval
#print axioms Geo.N.add_eval
#print axioms Geo.N.neg_eval
#print axioms Geo.norm_eval
#print axioms Geo.least_le
#print axioms Geo.le_most
#print axioms Geo.hypI_sound
#print axioms Geo.scaleI_sound
#print axioms Geo.cast_min
#print axioms Geo.cast_max
#print axioms Geo.min_sound
#print axioms Geo.max_sound
#print axioms Geo.range_sound
#print axioms Geo.rangeT_sound
#print axioms Geo.N.range_sound
#print axioms Geo.at_set
#print axioms Geo.cut_cover
#print axioms Geo.check_sound
#print axioms Geo.free_eval
#print axioms Geo.dist2_nonneg
#print axioms Geo.dist2_mem
#print axioms Geo.dist2_split
#print axioms Geo.Along.sub1
#print axioms Geo.free_along
#print axioms Geo.free_one
#print axioms Geo.still
#print axioms Geo.between
#print axioms Geo.pick_min
#print axioms Geo.pick_max
#print axioms Geo.gentle_sound
