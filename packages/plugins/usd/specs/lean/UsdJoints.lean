/-!
Which joint is moved with which, and by how much: `src/joint-rules.ts`. Joints are known by their place in a list.
-/
namespace Usd

structure Joint where
  own : Rat
  /-- The joint it follows, and how far it goes for each step of that. -/
  follows : Option (Nat × Rat) := none
  /-- The joint that moves what this one is mounted on. -/
  below : Option Nat := none
deriving Repr

variable (joint : Nat → Joint)

/-- The position of a joint, when no more than `steps` joints are led before the one that leads itself. -/
def positionOf : Nat → Nat → Option Rat
  | index, 0 =>
    match (joint index).follows with
    | none => some (joint index).own
    | some _ => none
  | index, steps + 1 =>
    match (joint index).follows with
    | none => some (joint index).own
    | some (leader, ratio) => (positionOf leader steps).map fun p => (joint index).own + ratio * p

/-- The joints from one down to the ground; none when that takes more than `limit`. -/
def chainOf : Nat → Option Nat → Option (List Nat)
  | _, none => some []
  | 0, some _ => none
  | limit + 1, some at_ => (chainOf limit (joint at_).below).map (at_ :: ·)

/-- Where each joint is, and whether some go round in a circle. -/
def positions (count : Nat) : List Rat × Bool :=
  let found := (List.range count).map fun i => positionOf joint i count
  ((List.range count).map fun i => (positionOf joint i count).getD (joint i).own, found.any Option.isNone)

/-! ## A walk that ends does so within as many steps as there are joints -/

/-- `next` taken `n` times. -/
def after (next : Nat → Option Nat) : Nat → Nat → Option Nat
  | 0, i => some i
  | n + 1, i => (next i).bind (after next n)

theorem after_add (next : Nat → Option Nat) (m n i : Nat) :
    after next (m + n) i = (after next m i).bind (after next n) := by
  induction m generalizing i with
  | zero => simp [after]
  | succ m ih =>
    rw [Nat.succ_add]; simp only [after]
    cases next i with
    | none => rfl
    | some j => simpa using ih j

/-- Among more places than there are joints, two are the same joint. -/
theorem pigeon (count : Nat) (f : Nat → Nat) (h : ∀ i ≤ count, f i < count) :
    ∃ i j, i < j ∧ j ≤ count ∧ f i = f j := by
  induction count generalizing f with
  | zero => exact absurd (h 0 (Nat.le_refl 0)) (Nat.not_lt_zero _)
  | succ count ih =>
    by_cases hit : ∃ i ≤ count, f i = f (count + 1)
    · obtain ⟨i, le, e⟩ := hit; exact ⟨i, count + 1, by omega, by omega, e⟩
    · have ne : ∀ i ≤ count, f i ≠ f (count + 1) := fun i le e => hit ⟨i, le, e⟩
      have last := h (count + 1) (Nat.le_refl _)
      obtain ⟨i, j, lt, le, e⟩ := ih (fun i => if f i = count then f (count + 1) else f i) (by
        intro i le
        have a := h i (by omega); have b := ne i le
        split <;> omega)
      refine ⟨i, j, lt, by omega, ?_⟩
      have a := ne i (by omega); have b := ne j (by omega)
      split at e <;> split at e <;> omega

/-- What was reached twice is reached again and again: a walk of `count` steps never ends. -/
theorem endless (next : Nat → Option Nat) (count : Nat) (inside : ∀ i j, next i = some j → j < count) (i : Nat)
    (hi : i < count) (long : (after next count i).isSome) (n : Nat) : (after next n i).isSome := by
  have shorter : ∀ m ≤ count, (after next m i).isSome := by
    intro m le
    have e := after_add next m (count - m) i
    rw [Nat.add_sub_cancel' le] at e
    cases h : after next m i with
    | none => rw [e, h] at long; simp at long
    | some _ => rfl
  have bound : ∀ m j, after next m i = some j → j < count := by
    intro m
    cases m with
    | zero => intro j h; simp [after] at h; omega
    | succ m =>
      intro j h
      rw [after_add next m 1 i] at h
      cases k : after next m i with
      | none => simp [k] at h
      | some p =>
        rw [k] at h; simp only [Option.bind_some, after] at h
        cases q : next p with
        | none => simp [q] at h
        | some r => rw [q] at h; simp at h; exact h ▸ inside p r q
  obtain ⟨a, b, lt, le, e⟩ := pigeon count (fun m => (after next m i).getD 0) (by
    intro m le
    obtain ⟨j, hj⟩ := Option.isSome_iff_exists.mp (shorter m le)
    simpa [hj] using bound m j hj)
  have same : after next a i = after next b i := by
    obtain ⟨p, hp⟩ := Option.isSome_iff_exists.mp (shorter a (by omega))
    obtain ⟨q, hq⟩ := Option.isSome_iff_exists.mp (shorter b le)
    simp only [hp, hq, Option.getD_some] at e; rw [hp, hq, e]
  induction n using Nat.strongRecOn with
  | ind n ih =>
    by_cases small : n ≤ count
    · exact shorter n small
    · have back : after next n i = after next (a + (n - b)) i := by
        rw [after_add, same, ← after_add]; congr 1; omega
      rw [back]; exact ih _ (by omega)

/-! ## Joints that follow others -/

def leaderOf (i : Nat) : Option Nat := (joint i).follows.map (·.1)

theorem found_iff (steps i : Nat) : (positionOf joint i steps).isSome ↔ after (leaderOf joint) (steps + 1) i = none := by
  induction steps generalizing i with
  | zero => unfold positionOf; cases h : (joint i).follows <;> simp [after, leaderOf, h]
  | succ steps ih =>
    unfold positionOf
    cases h : (joint i).follows with
    | none => simp [after, leaderOf, h]
    | some f => rw [after]; simp only [leaderOf, h, Option.map_some, Option.bind_some, Option.isSome_map]; exact ih f.1

theorem found_more (steps i : Nat) (p : Rat) (h : positionOf joint i steps = some p) :
    positionOf joint i (steps + 1) = some p := by
  induction steps generalizing i p with
  | zero => unfold positionOf at *; cases f : (joint i).follows <;> simp_all
  | succ steps ih =>
    unfold positionOf at h ⊢
    cases f : (joint i).follows with
    | none => simpa [f] using h
    | some l =>
      simp only [f, Option.map_eq_some_iff] at h ⊢
      obtain ⟨q, hq, e⟩ := h
      exact ⟨q, ih l.1 q hq, e⟩

/-- **A joint that follows another is where its ratio says**, counted from where that one ends up, through whatever
number of others. -/
theorem follows_holds (count i leader : Nat) (ratio p : Rat) (f : (joint i).follows = some (leader, ratio))
    (h : positionOf joint i count = some p) :
    ∃ q, positionOf joint leader count = some q ∧ p = (joint i).own + ratio * q := by
  cases count with
  | zero => unfold positionOf at h; simp [f] at h
  | succ steps =>
    unfold positionOf at h; simp only [f, Option.map_eq_some_iff] at h
    obtain ⟨q, hq, e⟩ := h
    exact ⟨q, found_more joint steps leader q hq, e.symm⟩

theorem free_holds (count i : Nat) (f : (joint i).follows = none) :
    positionOf joint i count = some (joint i).own := by
  cases count <;> simp [positionOf, f]

/-- **Only a circle leaves a joint without a position.** When none is found in as many steps as there are joints, going
on would never end. -/
theorem only_circles (count : Nat) (inside : ∀ i j, leaderOf joint i = some j → j < count) (i : Nat) (hi : i < count)
    (h : positionOf joint i count = none) (steps : Nat) : positionOf joint i steps = none := by
  have some_ : ∀ n, positionOf joint i n = none ↔ (after (leaderOf joint) (n + 1) i).isSome := by
    intro n
    have := found_iff joint n i
    cases a : positionOf joint i n <;> cases b : after (leaderOf joint) (n + 1) i <;> simp_all
  have long := (some_ count).mp h
  have shorter : (after (leaderOf joint) count i).isSome := by
    rw [after_add] at long
    cases k : after (leaderOf joint) count i with
    | none => simp [k] at long
    | some _ => rfl
  exact (some_ steps).mpr (endless (leaderOf joint) count inside i hi shorter _)

/-! ## Joints that carry others -/

/-- **The list begins with the joint asked for, each next one is the one below it, and the last stands on the ground.** -/
theorem chain_linked (limit : Nat) (start : Option Nat) (chain : List Nat) (h : chainOf joint limit start = some chain) :
    ∀ n, chain[n]? = start.bind (after (fun i => (joint i).below) n) := by
  induction limit generalizing start chain with
  | zero => cases start <;> simp [chainOf] at h; subst h; simp
  | succ limit ih =>
    cases start with
    | none => simp [chainOf] at h; subst h; simp
    | some at_ =>
      simp only [chainOf, Option.map_eq_some_iff] at h
      obtain ⟨rest, hr, rfl⟩ := h
      intro n
      cases n with
      | zero => simp [after]
      | succ n => simpa [after] using ih _ rest hr n

theorem chain_none (limit i : Nat) (h : chainOf joint limit (some i) = none) :
    (after (fun i => (joint i).below) limit i).isSome := by
  induction limit generalizing i with
  | zero => rfl
  | succ limit ih =>
    simp only [chainOf, Option.map_eq_none_iff] at h
    simp only [after]
    cases b : (joint i).below with
    | none => simp [b, chainOf] at h
    | some j => rw [b] at h; simpa using ih j h

/-- **Only a circle leaves a joint without a way to the ground.** -/
theorem chain_circles (count : Nat) (inside : ∀ i j, (joint i).below = some j → j < count) (i : Nat) (hi : i < count)
    (h : chainOf joint count (some i) = none) (n : Nat) : (after (fun i => (joint i).below) n i).isSome :=
  endless _ count inside i hi (chain_none joint count i h) n

end Usd

#print axioms Usd.after_add
#print axioms Usd.pigeon
#print axioms Usd.endless
#print axioms Usd.found_iff
#print axioms Usd.found_more
#print axioms Usd.follows_holds
#print axioms Usd.free_holds
#print axioms Usd.only_circles
#print axioms Usd.chain_linked
#print axioms Usd.chain_none
#print axioms Usd.chain_circles
