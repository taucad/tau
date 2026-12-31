/-!
Anchors — which answers of a drag a picture is combined from, how much each counts, and what is refused
(`packages/core/brep-table/src/anchor-rules.ts`), in fractions.

A drag has been given some tables by the kernel, newest first, each at a value of the dragged parameter. Every word of a
picture at another value is the sum of that word in the chosen answers, each times its weight.

Lists of the TypeScript are functions from a place to an entry here, with a length. The TypeScript works in doubles: it
is checked against this model through the goldens `AnchorsOracle.lean` writes (`anchor-rules.differential.test.ts`), and
how far rounding takes a word is not proved. Squares of lengths are compared where the TypeScript takes a root.
-/
namespace Anchors

/-! ## Sums and distances -/

def sum : Nat → (Nat → Rat) → Rat
  | 0, _ => 0
  | n + 1, f => sum n f + f n

theorem square_nonneg (a : Rat) : 0 ≤ a * a := by
  by_cases h : 0 ≤ a
  · exact Rat.mul_nonneg h h
  · have : 0 ≤ (-a) * (-a) := Rat.mul_nonneg (by grind) (by grind)
    grind

theorem sum_congr (n : Nat) (f g : Nat → Rat) (h : ∀ i, i < n → f i = g i) : sum n f = sum n g := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sum]; rw [ih fun i hi => h i (by omega), h n (by omega)]

theorem sum_add (n : Nat) (f g : Nat → Rat) : sum n (fun i => f i + g i) = sum n f + sum n g := by
  induction n with
  | zero => simp [sum]; grind
  | succ n ih => simp only [sum, ih]; grind

theorem sum_scale (n : Nat) (s : Rat) (f : Nat → Rat) : sum n (fun i => s * f i) = s * sum n f := by
  induction n with
  | zero => simp [sum]
  | succ n ih => simp only [sum, ih]; grind

theorem sum_const (n : Nat) (c : Rat) : sum n (fun _ => c) = n * c := by
  induction n with
  | zero => simp [sum]
  | succ n ih => simp only [sum, ih]; have : ((n + 1 : Nat) : Rat) = n + 1 := by simp
                 grind

theorem sum_le (n : Nat) (f g : Nat → Rat) (h : ∀ i, i < n → f i ≤ g i) : sum n f ≤ sum n g := by
  induction n with
  | zero => simp [sum]
  | succ n ih =>
    have := ih fun i hi => h i (by omega)
    have := h n (by omega)
    simp only [sum]; grind

theorem sum_nonneg (n : Nat) (f : Nat → Rat) (h : ∀ i, i < n → 0 ≤ f i) : 0 ≤ sum n f := by
  induction n with
  | zero => simp [sum]
  | succ n ih =>
    have := ih fun i hi => h i (by omega)
    have := h n (by omega)
    simp only [sum]; grind

theorem one_le_sum (n : Nat) (f : Nat → Rat) (h : ∀ i, i < n → 0 ≤ f i) (i : Nat) (hi : i < n) : f i ≤ sum n f := by
  induction n with
  | zero => omega
  | succ n ih =>
    have h0 := sum_nonneg n f fun i hi => h i (by omega)
    have hn := h n (by omega)
    simp only [sum]
    by_cases e : i = n
    · subst e; grind
    · have := ih (fun i hi => h i (by omega)) (by omega); grind

theorem two_le_sum (n : Nat) (f : Nat → Rat) (h : ∀ i, i < n → 0 ≤ f i) (i j : Nat) (hij : i < j) (hj : j < n) :
    f i + f j ≤ sum n f := by
  induction n with
  | zero => omega
  | succ n ih =>
    have hn := h n (by omega)
    simp only [sum]
    by_cases e : j = n
    · subst e
      have := one_le_sum j f (fun i hi => h i (by omega)) i hij; grind
    · have := ih (fun i hi => h i (by omega)) (by omega); grind

structure Place where
  x : Rat
  y : Rat
  z : Rat
  deriving DecidableEq, Repr

/-- The square of the distance between two places. -/
def apart (a b : Place) : Rat := (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y) + (a.z - b.z) * (a.z - b.z)

/-- The product of two steps: negative where they go against each other. -/
def along (a b c d : Place) : Rat :=
  (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y) + (b.z - a.z) * (d.z - c.z)

def moved (s : Rat) (c a : Place) : Place := ⟨s * a.x + c.x, s * a.y + c.y, s * a.z + c.z⟩

theorem apart_nonneg (a b : Place) : 0 ≤ apart a b := by
  have := square_nonneg (a.x - b.x)
  have := square_nonneg (a.y - b.y)
  have := square_nonneg (a.z - b.z)
  simp only [apart]; grind

theorem apart_self (a : Place) : apart a a = 0 := by simp only [apart]; grind

/-! ## Which answers are combined -/

structure Answer where
  value : Rat
  structure_ : Nat
  deriving DecidableEq, Repr, Inhabited

/-- Whether no answer before this one, so none after it in time, has its value. -/
def isLatest (as : Nat → Answer) (i : Nat) : Bool := (List.range i).all fun j => (as j).value ≠ (as i).value

/-- The places of the answers that may be combined with the newest, which is at 0. -/
def admitted (n : Nat) (as : Nat → Answer) : List Nat :=
  (List.range n).filter fun i => 0 < i && (as i).structure_ == (as 0).structure_ && isLatest as i

/-- Only answers of the newest's structure take part. -/
theorem admitted_one_structure (n : Nat) (as : Nat → Answer) (i : Nat) (h : i ∈ admitted n as) :
    0 < i ∧ i < n ∧ (as i).structure_ = (as 0).structure_ := by
  simp [admitted] at h; exact ⟨h.2.1.1, h.1, h.2.1.2⟩

theorem latest_distinct (as : Nat → Answer) (i j : Nat) (hj : isLatest as j = true) (h : i < j) :
    (as i).value ≠ (as j).value := by
  simp [isLatest] at hj; exact hj i h

/-- No two of the answers that take part, the newest among them, are at one value. -/
theorem admitted_distinct (n : Nat) (as : Nat → Answer) (i j : Nat) (hi : i = 0 ∨ i ∈ admitted n as)
    (hj : j = 0 ∨ j ∈ admitted n as) (h : i ≠ j) : (as i).value ≠ (as j).value := by
  have latest : ∀ k, k = 0 ∨ k ∈ admitted n as → isLatest as k = true := by
    intro k hk
    cases hk with
    | inl h => subst h; simp [isLatest]
    | inr h => simp [admitted] at h; exact h.2.2
  rcases Nat.lt_or_gt_of_ne h with h | h
  · exact latest_distinct as i j (latest j hj) h
  · exact fun e => latest_distinct as j i (latest i hi) h e.symm

def size (a : Rat) : Rat := if 0 ≤ a then a else -a

/-- The other answers by their distance to the value, the later first of two as far. -/
def byDistance (n : Nat) (vs : Nat → Rat) (v : Rat) : List Nat :=
  (List.range' 1 (n - 1)).mergeSort fun i j => decide (size (vs i - v) ≤ size (vs j - v))

/-- The answers a picture at `v` is combined from: the newest and the two nearest of the others, within the reach. -/
def chosen (reach : Rat) (n : Nat) (vs : Nat → Rat) (v : Rat) : Option (List Nat) :=
  match (byDistance n vs v).take 2 with
  | [] => none
  | i :: rest => if size (v - vs 0) ≤ reach * size (vs i - vs 0) then some (0 :: i :: rest) else none

theorem byDistance_mem (n : Nat) (vs : Nat → Rat) (v : Rat) (i : Nat) : i ∈ byDistance n vs v ↔ 0 < i ∧ i < n := by
  rw [byDistance, (List.mergeSort_perm _ _).mem_iff, List.mem_range'_1]; omega

theorem byDistance_nodup (n : Nat) (vs : Nat → Rat) (v : Rat) : (byDistance n vs v).Nodup :=
  (List.mergeSort_perm _ _).nodup_iff.2 List.nodup_range'

theorem byDistance_sorted (n : Nat) (vs : Nat → Rat) (v : Rat) :
    (byDistance n vs v).Pairwise fun i j => size (vs i - v) ≤ size (vs j - v) := by
  have := List.pairwise_mergeSort (le := fun i j => decide (size (vs i - v) ≤ size (vs j - v)))
    (by intro a b c; simp only [decide_eq_true_eq]; grind)
    (by intro a b; simp only [Bool.or_eq_true, decide_eq_true_eq]; grind) (List.range' 1 (n - 1))
  exact this.imp fun h => by simpa using h

theorem chosen_eq (reach : Rat) (n : Nat) (vs : Nat → Rat) (v : Rat) (l : List Nat) (h : chosen reach n vs v = some l) :
    l = 0 :: (byDistance n vs v).take 2 ∧
      ∃ i rest, (byDistance n vs v).take 2 = i :: rest ∧ size (v - vs 0) ≤ reach * size (vs i - vs 0) := by
  unfold chosen at h
  split at h
  · simp at h
  · rename_i i rest e
    split at h
    · rename_i hr
      simp at h; exact ⟨by rw [e, h], i, rest, e, hr⟩
    · simp at h

/-- The newest and one or two others, each once. -/
theorem chosen_newest_and_two (reach : Rat) (n : Nat) (vs : Nat → Rat) (v : Rat) (l : List Nat)
    (h : chosen reach n vs v = some l) :
    l.Nodup ∧ (∀ i ∈ l, i = 0 ∨ i < n) ∧ ((∃ a, l = [0, a]) ∨ ∃ a b, l = [0, a, b]) := by
  obtain ⟨hl, i, rest, e, _⟩ := chosen_eq reach n vs v l h
  have sub : ∀ i ∈ (byDistance n vs v).take 2, 0 < i ∧ i < n := fun i hi =>
    (byDistance_mem n vs v i).1 (List.mem_of_mem_take hi)
  refine ⟨?_, ?_, ?_⟩
  · rw [hl, List.nodup_cons]
    exact ⟨fun h0 => by have := sub 0 h0; omega, (byDistance_nodup n vs v).sublist (List.take_sublist _ _)⟩
  · intro i hi
    rw [hl, List.mem_cons] at hi
    cases hi with
    | inl h => exact .inl h
    | inr h => exact .inr (sub i h).2
  · have len : ((byDistance n vs v).take 2).length ≤ 2 := List.length_take_le _ _
    rw [e] at len
    rw [hl, e]
    match rest, len with
    | [], _ => exact .inl ⟨i, rfl⟩
    | [b], _ => exact .inr ⟨i, b, rfl⟩
    | _ :: _ :: _, h => simp at h

/-- No answer that is left out is nearer to the value than one that is taken. -/
theorem chosen_nearest (reach : Rat) (n : Nat) (vs : Nat → Rat) (v : Rat) (l : List Nat)
    (h : chosen reach n vs v = some l) (i j : Nat) (hi : i ∈ l) (h0 : i ≠ 0) (hj : 0 < j) (hn : j < n) (out : j ∉ l) :
    size (vs i - v) ≤ size (vs j - v) := by
  obtain ⟨hl, _⟩ := chosen_eq reach n vs v l h
  subst hl
  have hi' : i ∈ (byDistance n vs v).take 2 := by
    rcases List.mem_cons.1 hi with h | h
    · exact absurd h h0
    · exact h
  have all := (byDistance_mem n vs v j).2 ⟨hj, hn⟩
  have sorted := byDistance_sorted n vs v
  rw [← List.take_append_drop 2 (byDistance n vs v)] at all sorted
  rcases List.mem_append.1 all with h | h
  · exact absurd (List.mem_cons_of_mem _ h) out
  · exact (List.pairwise_append.1 sorted).2.2 i hi' j h

/-- No picture is past the reach: the nearest of the answers taken sets it. -/
theorem chosen_within_reach (reach : Rat) (n : Nat) (vs : Nat → Rat) (v : Rat) (l : List Nat)
    (h : chosen reach n vs v = some l) :
    ∃ i rest, l = 0 :: i :: rest ∧ size (v - vs 0) ≤ reach * size (vs i - vs 0) := by
  obtain ⟨hl, i, rest, e, hr⟩ := chosen_eq reach n vs v l h
  exact ⟨i, rest, by rw [hl, e], hr⟩

/-! ## The weights -/

/-- The weight of the answer at place `i` of the values. -/
def weight (vs : List Rat) (v : Rat) (i : Nat) : Rat :=
  (List.range vs.length).foldl
    (fun w j => w * (if j = i then 1 else (v - vs.getD j 0) / (vs.getD i 0 - vs.getD j 0))) 1

def weights (vs : List Rat) (v : Rat) : List Rat := (List.range vs.length).map (weight vs v)

/-- A word of the picture: what it is in each answer, times the answer's weight. -/
def word (f : Rat → Rat) (vs : List Rat) (v : Rat) : Rat :=
  ((List.range vs.length).map fun i => weight vs v i * f (vs.getD i 0)).foldl (· + ·) 0

theorem line_exact (m k a b v : Rat) (h : a ≠ b) : word (fun x => m * x + k) [a, b] v = m * v + k := by
  have h1 : a - b ≠ 0 := by grind
  have h2 : b - a ≠ 0 := by grind
  simp [word, weight, List.range_succ]
  grind

theorem parabola_exact (q m k a b c v : Rat) (h : a ≠ b) (h' : a ≠ c) (h'' : b ≠ c) :
    word (fun x => q * x * x + m * x + k) [a, b, c] v = q * v * v + m * v + k := by
  have h1 : a - b ≠ 0 := by grind
  have h2 : b - a ≠ 0 := by grind
  have h3 : a - c ≠ 0 := by grind
  have h4 : c - a ≠ 0 := by grind
  have h5 : b - c ≠ 0 := by grind
  have h6 : c - b ≠ 0 := by grind
  simp [word, weight, List.range_succ]
  grind

/-- At the newest answer's value the picture is that answer, whatever the words do between. -/
theorem newest_kept (f : Rat → Rat) (a b c : Rat) (h : a ≠ b) (h' : a ≠ c) :
    word f [a, b] a = f a ∧ word f [a, b, c] a = f a := by
  have h1 : a - b ≠ 0 := by grind
  have h3 : a - c ≠ 0 := by grind
  constructor <;> simp [word, weight, List.range_succ] <;> grind

/-- What the rules make together: with answers at values of their own, every picture is exact on linear words. -/
theorem picture_linear (reach : Rat) (n : Nat) (vs : Nat → Rat) (v m k : Rat) (l : List Nat) (hn : 0 < n)
    (own : ∀ i j, i < n → j < n → i ≠ j → vs i ≠ vs j) (h : chosen reach n vs v = some l) :
    word (fun x => m * x + k) (l.map vs) v = m * v + k := by
  obtain ⟨nodup, lt, shape⟩ := chosen_newest_and_two reach n vs v l h
  have lt' : ∀ i ∈ l, i < n := fun i hi => by rcases lt i hi with h | h <;> omega
  rcases shape with ⟨a, rfl⟩ | ⟨a, b, rfl⟩
  · simp at nodup lt'
    exact line_exact m k _ _ v (own 0 a hn lt'.2 (by omega))
  · simp at nodup lt'
    have := parabola_exact 0 m k (vs 0) (vs a) (vs b) v (own 0 a hn lt'.2.1 (by omega)) (own 0 b hn lt'.2.2 (by omega))
      (own a b lt'.2.1 lt'.2.2 (by omega))
    simp only [List.map]
    have e : (fun x : Rat => 0 * x * x + m * x + k) = fun x => m * x + k := by funext x; grind
    rw [e] at this; rw [this]; grind

/-- And one of three answers is exact on quadratic words. -/
theorem picture_quadratic (reach : Rat) (n : Nat) (vs : Nat → Rat) (v q m k : Rat) (l : List Nat) (hn : 0 < n)
    (own : ∀ i j, i < n → j < n → i ≠ j → vs i ≠ vs j) (h : chosen reach n vs v = some l) (three : l.length = 3) :
    word (fun x => q * x * x + m * x + k) (l.map vs) v = q * v * v + m * v + k := by
  obtain ⟨nodup, lt, shape⟩ := chosen_newest_and_two reach n vs v l h
  have lt' : ∀ i ∈ l, i < n := fun i hi => by rcases lt i hi with h | h <;> omega
  rcases shape with ⟨a, rfl⟩ | ⟨a, b, rfl⟩
  · simp at three
  · simp at nodup lt'
    exact parabola_exact q m k _ _ _ v (own 0 a hn lt'.2.1 (by omega)) (own 0 b hn lt'.2.2 (by omega))
      (own a b lt'.2.1 lt'.2.2 (by omega))

/-! ## Things that change places -/

/-- Places about their own middle. -/
def middle (n : Nat) (p : Nat → Place) : Place :=
  ⟨sum n (fun i => (p i).x) / n, sum n (fun i => (p i).y) / n, sum n (fun i => (p i).z) / n⟩

def centred (n : Nat) (p : Nat → Place) (i : Nat) : Place :=
  ⟨(p i).x - (middle n p).x, (p i).y - (middle n p).y, (p i).z - (middle n p).z⟩

/-- The nearest of the first `m` places to `a`, itself first: its number and how far it is. -/
def nearest (a : Place) (b : Nat → Place) (i : Nat) : Nat → Nat × Rat
  | 0 => (i, apart a (b i))
  | m + 1 => if apart a (b m) < (nearest a b i m).2 then (m, apart a (b m)) else nearest a b i m

/-- Whether two of `n` places are closer to where the other went. -/
def pairGains (still : Rat) (n : Nat) (a b : Nat → Place) : Bool :=
  (List.range n).any fun j => (List.range j).any fun i =>
    decide (apart (a i) (b j) + apart (a j) (b i) < apart (a i) (b i) + apart (a j) (b j) - still)

/-- Whether the nearest places are a shorter pairing of all of them. -/
def allGain (still : Rat) (n : Nat) (a b : Nat → Place) : Bool :=
  decide (((List.range n).map fun i => (nearest (a i) b i n).1).Nodup) &&
    decide (sum n (fun i => (nearest (a i) b i n).2) < sum n (fun i => apart (a i) (b i)) - still)

def reorderedAbout (still : Rat) (limit n : Nat) (a b : Nat → Place) : Bool :=
  if sum n (fun i => apart (a i) (b i)) ≤ still then false
  else decide (limit < n) || pairGains still n a b || allGain still n a b

def reordered (still : Rat) (limit n : Nat) (p q : Nat → Place) : Bool :=
  reorderedAbout still limit n (centred n p) (centred n q)

theorem swap_gain (a b c d : Place) : apart a c + apart b d - apart a d - apart b c = -2 * along a b c d := by
  simp only [apart, along]; grind

theorem along_centred (n : Nat) (p q : Nat → Place) (i j : Nat) :
    along (centred n p i) (centred n p j) (centred n q i) (centred n q j) = along (p i) (p j) (q i) (q j) := by
  simp only [along, centred]; grind

/--
Of a list that is taken for the same order, no two things have changed places: the step from one to the other has not
turned round, by more than what counts as still. Whatever else moved, and wherever all of them went.
-/
theorem accepted_pair (still : Rat) (limit n : Nat) (p q : Nat → Place) (h : reordered still limit n p q = false)
    (i j : Nat) (hij : i < j) (hj : j < n) : -2 * along (p i) (p j) (q i) (q j) ≤ still := by
  rw [← along_centred n p q i j, ← swap_gain]
  unfold reordered reorderedAbout at h
  split at h
  · rename_i hs
    have := two_le_sum n _ (fun i _ => apart_nonneg (centred n p i) (centred n q i)) i j hij hj
    have := apart_nonneg (centred n p i) (centred n q j)
    have := apart_nonneg (centred n p j) (centred n q i)
    grind
  · simp only [Bool.or_eq_false_iff, pairGains, List.any_eq_false, List.mem_range] at h
    have := h.1.2 j hj
    simp only [Bool.not_eq_true, List.any_eq_false, List.mem_range, decide_eq_true_eq] at this
    have := this i hij
    grind

/-- Two things that change places are refused, wherever all of them went and whatever the others did. -/
theorem swapped_refused (still : Rat) (limit n : Nat) (p q : Nat → Place) (c : Place) (i j : Nat) (hij : i < j)
    (hj : j < n) (toJ : q i = moved 1 c (p j)) (toI : q j = moved 1 c (p i)) (far : still < 2 * apart (p i) (p j)) :
    reordered still limit n p q = true := by
  cases h : reordered still limit n p q with
  | true => rfl
  | false =>
    have := accepted_pair still limit n p q h i j hij hj
    rw [toJ, toI] at this
    simp only [along, moved] at this
    simp only [apart] at far
    grind

/-- More things than their order is looked at for are refused where any moved. -/
theorem too_many_refused (still : Rat) (limit n : Nat) (p q : Nat → Place) (many : limit < n)
    (far : still < sum n fun i => apart (centred n p i) (centred n q i)) : reordered still limit n p q = true := by
  unfold reordered reorderedAbout
  rw [ite_eq_right (by grind)]
  simp [many]

theorem nearest_spec (a : Place) (b : Nat → Place) (i m : Nat) :
    (nearest a b i m).2 = apart a (b (nearest a b i m).1) ∧ ((nearest a b i m).1 = i ∨ (nearest a b i m).1 < m) := by
  induction m with
  | zero => simp [nearest]
  | succ m ih =>
    simp only [nearest]
    split
    · simp
    · exact ⟨ih.1, by omega⟩

/-- The sum over a list of places. -/
def total (l : List Nat) (f : Nat → Rat) : Rat := l.foldr (fun i r => f i + r) 0

theorem total_perm (f : Nat → Rat) {l l' : List Nat} (h : l.Perm l') : total l f = total l' f := by
  induction h with
  | nil => rfl
  | cons _ _ ih => simp only [total, List.foldr_cons] at ih ⊢; rw [ih]
  | swap _ _ _ => simp only [total, List.foldr_cons]; grind
  | trans _ _ ih ih' => rw [ih, ih']

theorem total_append (f : Nat → Rat) (l l' : List Nat) : total (l ++ l') f = total l f + total l' f := by
  induction l with
  | nil => simp [total]; grind
  | cons a l ih => simp only [total, List.cons_append, List.foldr_cons] at ih ⊢; rw [ih]; grind

theorem sum_total (n : Nat) (g : Nat → Nat) (f : Nat → Rat) :
    sum n (fun i => f (g i)) = total ((List.range n).map g) f := by
  induction n with
  | zero => rfl
  | succ n ih =>
    rw [List.range_succ, List.map_append, total_append, ← ih]
    simp only [sum, total, List.map, List.foldr]; grind

/-- A list of `n` places below `n`, each once, is all of them. -/
theorem all_places (n : Nat) (l : List Nat) (nodup : l.Nodup) (len : l.length = n) (lt : ∀ i ∈ l, i < n) :
    l.Perm (List.range n) := by
  refine (List.perm_ext_iff_of_nodup nodup List.nodup_range).2 fun a => ⟨fun h => List.mem_range.2 (lt a h), fun h => ?_⟩
  apply Classical.byContradiction
  intro out
  have := (List.nodup_cons.2 ⟨out, nodup⟩).length_le_of_subset (l₂ := List.range n) (by
    intro b hb
    rcases List.mem_cons.1 hb with rfl | hb
    · exact h
    · exact List.mem_range.2 (lt b hb))
  simp [len] at this
  omega

theorem sum_places (n : Nat) (g : Nat → Nat) (f : Nat → Rat) (nodup : ((List.range n).map g).Nodup)
    (lt : ∀ i, i < n → g i < n) : sum n (fun i => f (g i)) = sum n f := by
  have perm := all_places n _ nodup (by simp) (by simpa using lt)
  rw [sum_total n g f, total_perm f perm]
  have := sum_total n id f
  simpa using this.symm

def norm (a : Place) : Rat := a.x * a.x + a.y * a.y + a.z * a.z

/-- With all places stretched about their middle, no other place is nearer by more than what they are apart. -/
theorem stretch_step (s : Rat) (hs : 0 ≤ s) (a b : Place) :
    apart a (moved s ⟨0, 0, 0⟩ a) + (s - s * s) * norm a ≤ apart a (moved s ⟨0, 0, 0⟩ b) + (s - s * s) * norm b := by
  have := Rat.mul_nonneg hs (apart_nonneg a b)
  simp only [apart, moved, norm] at this ⊢
  grind

theorem centred_moved (n : Nat) (hn : 0 < n) (s : Rat) (c : Place) (p : Nat → Place) (i : Nat) :
    centred n (fun i => moved s c (p i)) i = moved s ⟨0, 0, 0⟩ (centred n p i) := by
  have hn' : (n : Rat) ≠ 0 := by
    intro h; have : n = 0 := by exact_mod_cast h
    omega
  simp only [centred, middle, moved, sum_add, sum_scale, sum_const, Place.mk.injEq]
  refine ⟨?_, ?_, ?_⟩ <;> grind

/--
Things that keep their order pass: all of them shifted by `c` and stretched by any `s ≥ 0`, however far. With `s = 1` and
no shift they stay in place. Only the number of them can refuse a list then.
-/
theorem in_order_passes (still : Rat) (h0 : 0 ≤ still) (limit n : Nat) (few : n ≤ limit) (s : Rat) (hs : 0 ≤ s)
    (c : Place) (p : Nat → Place) : reordered still limit n p (fun i => moved s c (p i)) = false := by
  by_cases hn : n = 0
  · subst hn; simp [reordered, reorderedAbout, sum, h0]
  have e : centred n (fun i => moved s c (p i)) = fun i => moved s ⟨0, 0, 0⟩ (centred n p i) :=
    funext (centred_moved n (by omega) s c p)
  unfold reordered
  rw [e]
  generalize centred n p = a
  unfold reorderedAbout
  split
  · rfl
  · have pairs : pairGains still n a (fun i => moved s ⟨0, 0, 0⟩ (a i)) = false := by
      simp only [pairGains, List.any_eq_false, List.mem_range, decide_eq_true_eq, Bool.not_eq_true]
      intro j _ i _
      have := stretch_step s hs (a i) (a j)
      have := stretch_step s hs (a j) (a i)
      grind
    have all : allGain still n a (fun i => moved s ⟨0, 0, 0⟩ (a i)) = false := by
      simp only [allGain, Bool.and_eq_false_iff, decide_eq_false_iff_not]
      apply Classical.or_iff_not_imp_left.2
      intro nodup
      have nodup := Classical.not_not.1 nodup
      have lt : ∀ i, i < n → (nearest (a i) (fun i => moved s ⟨0, 0, 0⟩ (a i)) i n).1 < n := by
        intro i hi
        rcases (nearest_spec (a i) (fun i => moved s ⟨0, 0, 0⟩ (a i)) i n).2 with h | h <;> omega
      have same := sum_places n _ (fun i => (s - s * s) * norm (a i)) nodup lt
      have le := sum_le n
        (fun i => apart (a i) (moved s ⟨0, 0, 0⟩ (a i)) + (s - s * s) * norm (a i))
        (fun i => (nearest (a i) (fun i => moved s ⟨0, 0, 0⟩ (a i)) i n).2 +
          (s - s * s) * norm (a (nearest (a i) (fun i => moved s ⟨0, 0, 0⟩ (a i)) i n).1))
        (by
          intro i _
          rw [(nearest_spec (a i) (fun i => moved s ⟨0, 0, 0⟩ (a i)) i n).1]
          exact stretch_step s hs (a i) _)
      rw [sum_add, sum_add] at le
      grind
    simp [pairs, all, few]

theorem nearest_least (a : Place) (b : Nat → Place) (i m j : Nat) (hj : j < m) :
    (nearest a b i m).2 ≤ apart a (b j) := by
  induction m with
  | zero => omega
  | succ m ih =>
    simp only [nearest]
    by_cases e : j = m
    · subst e; split <;> grind
    · have := ih (by omega)
      split <;> grind

theorem zero_of_square (a : Rat) (h : a * a ≤ 0) : a = 0 := by
  have := square_nonneg a
  rcases Rat.mul_eq_zero.1 (show a * a = 0 by grind) with h | h <;> exact h

theorem eq_of_apart (a b : Place) (h : apart a b ≤ 0) : a = b := by
  have hx := square_nonneg (a.x - b.x)
  have hy := square_nonneg (a.y - b.y)
  have hz := square_nonneg (a.z - b.z)
  simp only [apart] at h
  have := zero_of_square (a.x - b.x) (by grind)
  have := zero_of_square (a.y - b.y) (by grind)
  have := zero_of_square (a.z - b.z) (by grind)
  cases a; cases b; simp only [Place.mk.injEq] at *; grind

theorem middle_relisted (n : Nat) (p : Nat → Place) (g : Nat → Nat) (nodup : ((List.range n).map g).Nodup)
    (lt : ∀ i, i < n → g i < n) : middle n (fun i => p (g i)) = middle n p := by
  simp only [middle, sum_places n g (fun i => (p i).x) nodup lt, sum_places n g (fun i => (p i).y) nodup lt,
    sum_places n g (fun i => (p i).z) nodup lt]

/--
The same places in any other order are refused, wherever all of them went: pairs that change places, and three or more
that go round. `g` says what stands at each place of the list now, and `back` where each thing went.
-/
theorem relisted_refused (still : Rat) (limit n : Nat) (hn : 0 < n) (p : Nat → Place) (c : Place) (g back : Nat → Nat)
    (lt : ∀ i, i < n → g i < n) (lt' : ∀ i, i < n → back i < n) (there : ∀ i, i < n → g (back i) = i)
    (again : ∀ i, i < n → back (g i) = i) (own : ∀ i j, i < n → j < n → p i = p j → i = j)
    (far : still < sum n fun i => apart (centred n p i) (centred n p (g i))) :
    reordered still limit n p (fun i => moved 1 c (p (g i))) = true := by
  have nodup : ((List.range n).map g).Nodup := by
    rw [List.nodup_iff_pairwise_ne, List.pairwise_map]
    refine (List.nodup_range (n := n)).imp_of_mem ?_
    intro i j hi hj ne e
    exact ne (by rw [← again i (List.mem_range.1 hi), ← again j (List.mem_range.1 hj), e])
  have e : centred n (fun i => moved 1 c (p (g i))) = fun i => centred n p (g i) := by
    funext i
    rw [centred_moved n hn 1 c (fun i => p (g i)) i]
    simp only [centred, middle_relisted n p g nodup lt, moved, Place.mk.injEq]
    refine ⟨?_, ?_, ?_⟩ <;> grind
  unfold reordered
  rw [e]
  have own' : ∀ i j, i < n → j < n → centred n p i = centred n p j → i = j := by
    intro i j hi hj h
    apply own i j hi hj
    simp only [centred, Place.mk.injEq] at h
    obtain ⟨hx, hy, hz⟩ := h
    have : (p i).x = (p j).x := by grind
    have : (p i).y = (p j).y := by grind
    have : (p i).z = (p j).z := by grind
    cases hp : p i; cases hq : p j; simp only [hp, hq] at *; grind
  generalize centred n p = a at far own'
  have zero : ∀ i, i < n → (nearest (a i) (fun j => a (g j)) i n).2 ≤ 0 := by
    intro i hi
    have := nearest_least (a i) (fun j => a (g j)) i n (back i) (lt' i hi)
    simp only [there i hi, apart_self] at this; exact this
  have found : ∀ i, i < n → g (nearest (a i) (fun j => a (g j)) i n).1 = i := by
    intro i hi
    have spec := nearest_spec (a i) (fun j => a (g j)) i n
    have lt1 : (nearest (a i) (fun j => a (g j)) i n).1 < n := by rcases spec.2 with h | h <;> omega
    have z := zero i hi
    rw [spec.1] at z
    exact (own' i _ hi (lt _ lt1) (eq_of_apart _ _ z)).symm
  have all : allGain still n a (fun j => a (g j)) = true := by
    simp only [allGain, Bool.and_eq_true, decide_eq_true_eq]
    constructor
    · rw [List.nodup_iff_pairwise_ne, List.pairwise_map]
      refine (List.nodup_range (n := n)).imp_of_mem ?_
      intro i j hi hj ne e
      exact ne (by rw [← found i (List.mem_range.1 hi), ← found j (List.mem_range.1 hj), e])
    · have := sum_le n _ (fun _ => 0) zero
      rw [sum_const] at this
      grind
  unfold reorderedAbout
  rw [ite_eq_right (by grind)]
  simp [all]

/-! ## Loops that start at another corner -/

/-- How far a loop is from its former self when it is read from corner `by_` on. -/
def turnedBy (n : Nat) (a b : Nat → Place) (by_ : Nat) : Rat := sum n fun i => apart (a i) (b ((i + by_) % n))

def turned (still : Rat) (limit n : Nat) (a b : Nat → Place) : Bool :=
  if turnedBy n a b 0 ≤ still then false
  else decide (limit < n) || (List.range (n - 1)).any fun k => decide (turnedBy n a b (k + 1) < turnedBy n a b 0 - still)

theorem unturned_passes (still : Rat) (h0 : 0 ≤ still) (limit n : Nat) (a : Nat → Place) :
    turned still limit n a a = false := by
  have : turnedBy n a a 0 = 0 := by
    unfold turnedBy
    rw [sum_congr n _ (fun _ => 0) (fun i hi => by simp [Nat.mod_eq_of_lt hi, apart_self]), sum_const]; grind
  simp [turned, this, h0]

/-- A loop that is taken as it is fits no better from any other corner on. -/
theorem accepted_loop (still : Rat) (h0 : 0 ≤ still) (limit n : Nat) (a b : Nat → Place) (h : turned still limit n a b = false)
    (k : Nat) (hk : k < n) : turnedBy n a b 0 ≤ turnedBy n a b k + still := by
  have nonneg : 0 ≤ turnedBy n a b k := sum_nonneg n _ fun i _ => apart_nonneg _ _
  unfold turned at h
  split at h
  · grind
  · rename_i far
    simp only [Bool.or_eq_false_iff, List.any_eq_false, List.mem_range, decide_eq_true_eq] at h
    match k with
    | 0 => grind
    | k + 1 => have := h.2 k (by omega); grind

/-- A loop that is the same but for the corner it starts at is refused. -/
theorem turned_refused (still : Rat) (h0 : 0 ≤ still) (limit n : Nat) (a b : Nat → Place) (k : Nat) (hk : k < n)
    (same : ∀ i, i < n → b ((i + k) % n) = a i) (far : still < turnedBy n a b 0) :
    turned still limit n a b = true := by
  cases h : turned still limit n a b with
  | true => rfl
  | false =>
    have := accepted_loop still h0 limit n a b h k hk
    have zero : turnedBy n a b k = 0 := by
      unfold turnedBy
      rw [sum_congr n _ (fun _ => 0) (fun i hi => by rw [same i hi, apart_self]), sum_const]; grind
    grind

/-! ## Corners that meet -/

/-- Whether two corners are within a bound; one that has no place is within none. -/
def near (bound : Rat) : Option Place → Option Place → Bool
  | some a, some b => decide (apart a b ≤ bound * bound)
  | _, _ => false

/-- Whether every corner of each meeting is within the bound of the meeting's first. -/
def together (bound : Rat) (corners : Nat → Option Place) (meetings : List (List Nat)) : Bool :=
  meetings.all fun
    | [] => true
    | first :: others => others.all fun other => near bound (corners first) (corners other)

/-- Every pair that is checked in an accepted picture is within the bound, and has a place at all. -/
theorem accepted_corners (bound : Rat) (corners : Nat → Option Place) (meetings : List (List Nat))
    (h : together bound corners meetings = true) (first : Nat) (others : List Nat) (hm : first :: others ∈ meetings)
    (other : Nat) (ho : other ∈ others) :
    ∃ a b, corners first = some a ∧ corners other = some b ∧ apart a b ≤ bound * bound := by
  have := List.all_eq_true.1 (List.all_eq_true.1 h _ hm) other ho
  unfold near at this
  split at this
  · rename_i a b ha hb; exact ⟨a, b, ha, hb, by simpa using this⟩
  · simp at this

/-- So any two corners that meet are within twice the bound: the square of their distance is within its square. -/
theorem accepted_any_two (bound : Rat) (corners : Nat → Option Place) (meetings : List (List Nat))
    (h : together bound corners meetings = true) (first : Nat) (others : List Nat) (hm : first :: others ∈ meetings)
    (i j : Nat) (hi : i ∈ others) (hj : j ∈ others) :
    ∃ a b, corners i = some a ∧ corners j = some b ∧ apart a b ≤ (2 * bound) * (2 * bound) := by
  obtain ⟨f, a, hf, ha, da⟩ := accepted_corners bound corners meetings h first others hm i hi
  obtain ⟨f', b, hf', hb, db⟩ := accepted_corners bound corners meetings h first others hm j hj
  rw [hf] at hf'; cases hf'
  refine ⟨a, b, ha, hb, ?_⟩
  have := apart_nonneg ⟨2 * f.x, 2 * f.y, 2 * f.z⟩ ⟨a.x + b.x, a.y + b.y, a.z + b.z⟩
  simp only [apart] at this da db ⊢
  grind

/-- As built at first: a gap counted only where it was wider than the widest, which one of no place never was. -/
def nearBefore (bound : Rat) : Option Place → Option Place → Bool
  | some a, some b => decide (apart a b ≤ bound * bound)
  | _, _ => true

/-- The counterexample: a corner that had lost its place passed for one that meets the other. -/
theorem before_took_no_place : nearBefore 1 (some ⟨0, 0, 0⟩) none = true := by decide

theorem now_refuses_no_place (bound : Rat) (a : Option Place) : near bound a none = false := by
  cases a <;> rfl

end Anchors

#print axioms Anchors.square_nonneg
#print axioms Anchors.sum_congr
#print axioms Anchors.sum_add
#print axioms Anchors.sum_scale
#print axioms Anchors.sum_const
#print axioms Anchors.sum_le
#print axioms Anchors.sum_nonneg
#print axioms Anchors.one_le_sum
#print axioms Anchors.two_le_sum
#print axioms Anchors.apart_nonneg
#print axioms Anchors.apart_self
#print axioms Anchors.admitted_one_structure
#print axioms Anchors.latest_distinct
#print axioms Anchors.admitted_distinct
#print axioms Anchors.byDistance_mem
#print axioms Anchors.byDistance_nodup
#print axioms Anchors.byDistance_sorted
#print axioms Anchors.chosen_eq
#print axioms Anchors.chosen_newest_and_two
#print axioms Anchors.chosen_nearest
#print axioms Anchors.chosen_within_reach
#print axioms Anchors.line_exact
#print axioms Anchors.parabola_exact
#print axioms Anchors.newest_kept
#print axioms Anchors.picture_linear
#print axioms Anchors.picture_quadratic
#print axioms Anchors.swap_gain
#print axioms Anchors.along_centred
#print axioms Anchors.accepted_pair
#print axioms Anchors.swapped_refused
#print axioms Anchors.too_many_refused
#print axioms Anchors.nearest_spec
#print axioms Anchors.total_perm
#print axioms Anchors.total_append
#print axioms Anchors.sum_total
#print axioms Anchors.all_places
#print axioms Anchors.sum_places
#print axioms Anchors.stretch_step
#print axioms Anchors.centred_moved
#print axioms Anchors.in_order_passes
#print axioms Anchors.nearest_least
#print axioms Anchors.zero_of_square
#print axioms Anchors.eq_of_apart
#print axioms Anchors.middle_relisted
#print axioms Anchors.relisted_refused
#print axioms Anchors.unturned_passes
#print axioms Anchors.accepted_loop
#print axioms Anchors.turned_refused
#print axioms Anchors.accepted_corners
#print axioms Anchors.accepted_any_two
#print axioms Anchors.before_took_no_place
#print axioms Anchors.now_refuses_no_place
