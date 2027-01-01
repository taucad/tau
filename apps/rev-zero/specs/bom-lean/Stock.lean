/-!
# How much to buy

What has to be bought is a number: of pieces, of grams, of millimetres. Three things can make it wrong without anybody
seeing, and each has a rule here, for numbers of any size.

**Rounding.** A number that is shown in a coarser unit, or bought in packs, goes up to the next whole one and never
down: it is enough (`roundUp_enough`) and not a whole step too much (`roundUp_least`), and a number that is already
whole stays (`roundUp_exact`). Rounding to the nearest says too little (`nearest_understates`).

**Sums.** A sum is made of amounts that their author stated, amounts that rest on an assumption, and things of which
nobody can say the amount. The sum keeps count of each kind (`sum_is`), so it does not depend on the order
(`sum_reordered`). Whatever the things without an amount really take, the sum is no more than the truth
(`never_overstated_as_known`, which is why it is then called "at least"), and it is the truth when none is missing
(`whole_when_none_missing`). A sum is called exact only when every amount in it was stated (`exact_iff`), a thing
without an amount always shows (`missing_is_told`), and so does an assumption (`guess_is_told`).
-/
namespace Say

/-! ## Rounding -/

/-- The least number of steps that hold a value. -/
def roundUp (value step : Nat) : Nat := value / step + if value % step = 0 then 0 else 1

/-- **Never too little.** -/
theorem roundUp_enough (value step : Nat) (hs : 0 < step) : value ≤ roundUp value step * step := by
  have h1 := Nat.div_add_mod value step
  have h2 := Nat.mod_lt value hs
  unfold roundUp
  split
  · rw [Nat.add_zero, Nat.mul_comm]; omega
  · rw [Nat.add_mul, Nat.one_mul, Nat.mul_comm]; omega

/-- **And not a whole step too much.** -/
theorem roundUp_least (value step : Nat) (hs : 0 < step) (hv : 0 < value) :
    (roundUp value step - 1) * step < value := by
  have h1 := Nat.div_add_mod value step
  have h2 := Nat.mod_lt value hs
  unfold roundUp
  split
  · rename_i h
    have hq : 0 < value / step := by
      rcases Nat.eq_zero_or_pos (value / step) with h0 | h0
      · rw [h0, h] at h1; omega
      · exact h0
    have : (value / step - 1) * step + step = value / step * step := by
      rw [← Nat.succ_mul]; congr 1; omega
    rw [Nat.add_zero]
    rw [Nat.mul_comm step] at h1
    omega
  · rw [Nat.add_sub_cancel, Nat.mul_comm]; omega

theorem roundUp_exact (count step : Nat) (hs : 0 < step) : roundUp (count * step) step = count := by
  simp [roundUp, Nat.mul_div_cancel _ hs]

theorem roundUp_nothing (step : Nat) : roundUp 0 step = 0 := by
  simp [roundUp]

/-- How many packs hold a number of pieces. A pack of which nobody said the size holds one. -/
def packs (count pack : Nat) : Nat := roundUp count (if pack = 0 then 1 else pack)

/-- **The packs hold all the pieces**, and one pack less would not. -/
theorem packs_enough (count pack : Nat) (hp : 0 < pack) :
    count ≤ packs count pack * pack ∧ (0 < count → (packs count pack - 1) * pack < count) := by
  have : (if pack = 0 then 1 else pack) = pack := by simp; omega
  simp only [packs, this]
  exact ⟨roundUp_enough count pack hp, roundUp_least count pack hp⟩

theorem packs_of_one (count : Nat) : packs count 0 = count ∧ packs count 1 = count := by
  simp [packs, roundUp, Nat.mod_one]

/-- To the nearest step, as a weight is shown. -/
def roundNearest (value step : Nat) : Nat := (value + step / 2) / step

/-- **A mistake that must show**: 14 pieces in packs of ten are two packs. To the nearest they would be one, which is
four pieces short. -/
theorem nearest_understates : roundNearest 14 10 * 10 < 14 ∧ 14 ≤ packs 14 10 * 10 := by decide

/-! ## Sums that say how sure they are -/

/-- What one thing adds to a sum. -/
inductive Part where
  /-- Its author said what it takes. -/
  | sure (amount : Nat)
  /-- It rests on what is usual: how full a print is, how much larger a block is than its part. -/
  | guess (amount : Nat)
  /-- It takes something, and nobody can say how much. -/
  | missing
  deriving DecidableEq, Repr

structure Sum where
  amount : Nat
  sure : Nat
  guessed : Nat
  missing : Nat
  deriving DecidableEq, Repr

def Sum.with (sum : Sum) : Part → Sum
  | .sure n => { sum with amount := sum.amount + n, sure := sum.sure + 1 }
  | .guess n => { sum with amount := sum.amount + n, guessed := sum.guessed + 1 }
  | .missing => { sum with missing := sum.missing + 1 }

def sumOf (parts : List Part) : Sum := parts.foldl Sum.with ⟨0, 0, 0, 0⟩

/-- How a sum may be spoken of. -/
inductive Claim where
  | exact
  | guess
  | atLeast (guess : Bool)
  | nothing
  deriving DecidableEq, Repr

def claim (sum : Sum) : Claim :=
  if sum.sure + sum.guessed = 0 then .nothing
  else if 0 < sum.missing then .atLeast (decide (0 < sum.guessed))
  else if 0 < sum.guessed then .guess
  else .exact

/-- What a part is known to take. -/
def known : Part → Nat
  | .sure n => n
  | .guess n => n
  | .missing => 0

def isSure : Part → Bool
  | .sure _ => true
  | _ => false

def isGuess : Part → Bool
  | .guess _ => true
  | _ => false

def isMissing : Part → Bool
  | .missing => true
  | _ => false

theorem foldl_with (parts : List Part) (start : Sum) :
    parts.foldl Sum.with start =
      ⟨start.amount + (parts.map known).sum, start.sure + parts.countP isSure, start.guessed + parts.countP isGuess,
        start.missing + parts.countP isMissing⟩ := by
  induction parts generalizing start with
  | nil => simp
  | cons p rest ih =>
    rw [List.foldl_cons, ih]
    cases p <;> simp [Sum.with, known, isSure, isGuess, isMissing, List.countP_cons] <;> omega

/-- **What a sum is**: the amounts that are known, added up, and how many things of each kind went into it. -/
theorem sum_is (parts : List Part) :
    sumOf parts = ⟨(parts.map known).sum, parts.countP isSure, parts.countP isGuess, parts.countP isMissing⟩ := by
  simp [sumOf, foldl_with]

theorem perm_sum (a b : List Nat) (h : a.Perm b) : a.sum = b.sum := by
  induction h with
  | nil => rfl
  | cons x _ ih => simp [ih]
  | swap x y l => simp; omega
  | trans _ _ ih1 ih2 => exact ih1.trans ih2

/-- **The order in which things are added changes nothing.** -/
theorem sum_reordered (a b : List Part) (h : a.Perm b) : sumOf a = sumOf b := by
  rw [sum_is, sum_is, perm_sum _ _ (h.map known), h.countP_eq, h.countP_eq, h.countP_eq]

/-- Every thing is in the sum as one of the three kinds. -/
theorem sum_counts_all (parts : List Part) :
    (sumOf parts).sure + (sumOf parts).guessed + (sumOf parts).missing = parts.length := by
  rw [sum_is]
  induction parts with
  | nil => simp
  | cons p rest ih => cases p <;> simp [List.countP_cons, isSure, isGuess, isMissing] at ih ⊢ <;> omega

/-- **The sum never says more than is known, so it never passes off a thing without an amount as nothing more than
nothing.** `truth` is what each thing really takes: what is known of it where that is known, and anything at all
where it is not. -/
theorem never_overstated_as_known (parts : List Part) (truth : Part → Nat)
    (h : ∀ p ∈ parts, p ≠ .missing → truth p = known p) : (sumOf parts).amount ≤ (parts.map truth).sum := by
  rw [sum_is]
  induction parts with
  | nil => simp
  | cons p rest ih =>
    have hr := ih (fun q hq => h q (List.mem_cons_of_mem _ hq))
    have hp := h p List.mem_cons_self
    simp only [List.map_cons, List.sum_cons] at hr ⊢
    cases p with
    | sure n => have := hp (by simp); simp [known] at this ⊢; omega
    | guess n => have := hp (by simp); simp [known] at this ⊢; omega
    | missing => simp [known]; omega

/-- **With nothing missing the sum is the truth.** -/
theorem whole_when_none_missing (parts : List Part) (truth : Part → Nat)
    (h : ∀ p ∈ parts, p ≠ .missing → truth p = known p) (hm : Part.missing ∉ parts) :
    (sumOf parts).amount = (parts.map truth).sum := by
  rw [sum_is]
  induction parts with
  | nil => simp
  | cons p rest ih =>
    have hr := ih (fun q hq => h q (List.mem_cons_of_mem _ hq)) (fun hq => hm (List.mem_cons_of_mem _ hq))
    have hp := h p List.mem_cons_self (fun e => hm (by rw [e]; exact List.mem_cons_self))
    simp only [List.map_cons, List.sum_cons] at hr ⊢
    omega

theorem countP_pos_iff (parts : List Part) (f : Part → Bool) : 0 < parts.countP f ↔ ∃ p ∈ parts, f p = true := by
  simp [List.countP_pos_iff]

theorem countP_zero_iff (parts : List Part) (f : Part → Bool) : parts.countP f = 0 ↔ ∀ p ∈ parts, f p = false := by
  simp [List.countP_eq_zero]

/-- **A sum is called exact only when it is**: there is something in it, and every amount was stated. -/
theorem exact_iff (parts : List Part) :
    claim (sumOf parts) = .exact ↔ parts ≠ [] ∧ ∀ p ∈ parts, ∃ n, p = .sure n := by
  rw [sum_is]
  unfold claim
  simp only
  constructor
  · intro h
    split at h
    · cases h
    · rename_i h0
      split at h
      · cases h
      · rename_i h1
        split at h
        · cases h
        · rename_i h2
          have hg : parts.countP isGuess = 0 := by omega
          have hm : parts.countP isMissing = 0 := by omega
          refine ⟨fun e => by subst e; simp at h0, ?_⟩
          intro p hp
          have g := (countP_zero_iff parts isGuess).mp hg p hp
          have m := (countP_zero_iff parts isMissing).mp hm p hp
          cases p with
          | sure n => exact ⟨n, rfl⟩
          | guess n => simp [isGuess] at g
          | missing => simp [isMissing] at m
  · rintro ⟨hne, hall⟩
    have hg : parts.countP isGuess = 0 :=
      (countP_zero_iff parts isGuess).mpr (fun p hp => by obtain ⟨n, e⟩ := hall p hp; subst e; rfl)
    have hm : parts.countP isMissing = 0 :=
      (countP_zero_iff parts isMissing).mpr (fun p hp => by obtain ⟨n, e⟩ := hall p hp; subst e; rfl)
    have hs : 0 < parts.countP isSure := by
      cases parts with
      | nil => exact absurd rfl hne
      | cons p rest =>
        obtain ⟨n, e⟩ := hall p List.mem_cons_self
        subst e
        simp [List.countP_cons, isSure]
    simp [hg, hm]
    exact (countP_pos_iff parts isSure).mp hs

/-- **A thing without an amount always shows**: the sum is then "at least", or it is nothing at all. -/
theorem missing_is_told (parts : List Part) (h : Part.missing ∈ parts) :
    claim (sumOf parts) = .nothing ∨ ∃ g, claim (sumOf parts) = .atLeast g := by
  rw [sum_is]
  have hm : 0 < parts.countP isMissing := (countP_pos_iff parts isMissing).mpr ⟨_, h, rfl⟩
  unfold claim
  simp only
  split
  · exact .inl rfl
  · exact .inr ⟨_, rfl⟩

/-- **And an assumption always shows**: a sum with one in it is never called exact. -/
theorem guess_is_told (parts : List Part) (n : Nat) (h : Part.guess n ∈ parts) :
    claim (sumOf parts) = .guess ∨ claim (sumOf parts) = .atLeast true := by
  rw [sum_is]
  have hg : 0 < parts.countP isGuess := (countP_pos_iff parts isGuess).mpr ⟨_, h, rfl⟩
  unfold claim
  simp only
  have : ¬ (parts.countP isSure + parts.countP isGuess = 0) := by omega
  simp only [this, ite_false, hg, decide_true, ite_true]
  split
  · exact .inr rfl
  · exact .inl rfl

/-- Filament for a printed bracket is an assumption, the board for a rafter is known, and a part without a material is
missing: together that is at least 25, and partly assumed. -/
theorem worked_sum :
    sumOf [.guess 12, .sure 13, .missing] = ⟨25, 1, 1, 1⟩ ∧ claim (sumOf [.guess 12, .sure 13, .missing]) = .atLeast true := by
  decide

/-- **A mistake that must show**: a sum that leaves out what it cannot count, and says nothing, calls 13 exact for
a list that takes more. -/
theorem silent_drop_is_exact :
    claim (sumOf ([Part.sure 13, .missing].filter fun p => !isMissing p)) = .exact ∧
      claim (sumOf [Part.sure 13, .missing]) = .atLeast false := by
  decide

#print axioms Say.roundUp_enough
#print axioms Say.roundUp_least
#print axioms Say.roundUp_exact
#print axioms Say.roundUp_nothing
#print axioms Say.packs_enough
#print axioms Say.packs_of_one
#print axioms Say.nearest_understates
#print axioms Say.foldl_with
#print axioms Say.sum_is
#print axioms Say.perm_sum
#print axioms Say.sum_reordered
#print axioms Say.sum_counts_all
#print axioms Say.never_overstated_as_known
#print axioms Say.whole_when_none_missing
#print axioms Say.countP_pos_iff
#print axioms Say.countP_zero_iff
#print axioms Say.exact_iff
#print axioms Say.missing_is_told
#print axioms Say.guess_is_told
#print axioms Say.worked_sum
#print axioms Say.silent_drop_is_exact

end Say
