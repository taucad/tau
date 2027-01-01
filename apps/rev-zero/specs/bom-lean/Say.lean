/-!
# What is said of a piece and of its row

A piece is known by its own name and with its row: all pieces whose names differ only in a copy's number. A word can be said
of each. Here it is one word and one row of any number of pieces, each with what is said of it by itself and whether a change
is meant for it. Words do not touch each other and nor do rows, so this is all there is to a change.

**The meaning** is `said`: what is said of the piece itself goes first, and without that the row speaks.

**Proved**: after a change, exactly the pieces that it was meant for have the new word, or none when it was taken back
(`meant_has_it`), and for every other piece holds what held before (`others_keep_theirs`). When the whole row is meant, a copy
that the model gets later has it too (`later_copy_has_it`). When nobody is meant, nothing is written (`nobody_changes_nothing`).
Setting a word never adds one to a piece that it was not meant for (`set_writes_only_meant`).
-/
namespace Say

variable {β : Type}

structure One (β : Type) where
  own : Option β
  meant : Bool

def said (own row : Option β) : Option β :=
  match own with
  | some v => some v
  | none => row

def allMeant (ps : List (One β)) : Bool := ps.all (·.meant)
def anyMeant (ps : List (One β)) : Bool := ps.any (·.meant)

/-- Whether the row's word is taken from it and given to the pieces that keep it. -/
def handsDown (ps : List (One β)) (row value : Option β) : Bool := !allMeant ps && value.isNone && row.isSome

/-- What is said of one piece by itself after the change. -/
def ownAfter (ps : List (One β)) (row value : Option β) (p : One β) : Option β :=
  if allMeant ps then none
  else if p.meant then value
  else if handsDown ps row value && p.own.isNone then row
  else p.own

def rowAfter (ps : List (One β)) (row value : Option β) : Option β :=
  if allMeant ps then value else if handsDown ps row value then none else row

/-- `bom_say` of the app. -/
def say (ps : List (One β)) (row value : Option β) : List (Option β) × Option β :=
  if anyMeant ps then (ps.map (ownAfter ps row value), rowAfter ps row value) else (ps.map (·.own), row)

theorem say_length (ps : List (One β)) (row value : Option β) : (say ps row value).1.length = ps.length := by
  unfold say; split <;> simp

theorem say_at (ps : List (One β)) (row value : Option β) (i : Nat) (h : i < ps.length) (any : anyMeant ps = true) :
    (say ps row value).1[i]'(by rw [say_length]; exact h) = ownAfter ps row value ps[i] := by
  simp [say, any]

theorem any_of (ps : List (One β)) (i : Nat) (h : i < ps.length) (m : ps[i].meant = true) : anyMeant ps = true :=
  List.any_eq_true.mpr ⟨ps[i], List.getElem_mem h, m⟩

/-- **Each piece that is meant has the new word.** -/
theorem meant_has_it (ps : List (One β)) (row value : Option β) (i : Nat) (h : i < ps.length) (m : ps[i].meant = true) :
    said ((say ps row value).1[i]'(by rw [say_length]; exact h)) (say ps row value).2 = value := by
  rw [say_at ps row value i h (any_of ps i h m)]
  simp only [say, any_of ps i h m, ite_true]
  cases ha : allMeant ps with
  | true => simp [ownAfter, rowAfter, ha, said]
  | false =>
    cases value with
    | some v => simp [ownAfter, ha, m, said]
    | none => cases row <;> simp [ownAfter, rowAfter, handsDown, ha, m, said]

/-- **For every other piece holds what held before.** -/
theorem others_keep_theirs (ps : List (One β)) (row value : Option β) (i : Nat) (h : i < ps.length) (m : ps[i].meant = false) :
    said ((say ps row value).1[i]'(by rw [say_length]; exact h)) (say ps row value).2 = said ps[i].own row := by
  have notAll : allMeant ps = false := by
    cases ha : allMeant ps with
    | false => rfl
    | true =>
      have := List.all_eq_true.mp ha ps[i] (List.getElem_mem h)
      simp [m] at this
  cases any : anyMeant ps with
  | false => simp [say, any]
  | true =>
    rw [say_at ps row value i h any]
    simp only [say, any, ite_true]
    cases value <;> cases row <;> cases ho : ps[i].own <;> simp [ownAfter, rowAfter, handsDown, notAll, m, ho, said]

/-- **What is said of a whole row holds for a copy that comes later**, of which nothing is said yet. -/
theorem later_copy_has_it (ps : List (One β)) (row value : Option β) (all : allMeant ps = true) (some' : ps ≠ []) :
    said none (say ps row value).2 = value := by
  have any : anyMeant ps = true := by
    cases ps with
    | nil => exact absurd rfl some'
    | cons p rest =>
      have := List.all_eq_true.mp all p List.mem_cons_self
      exact List.any_eq_true.mpr ⟨p, List.mem_cons_self, this⟩
  simp [say, any, rowAfter, all, said]

theorem nobody_changes_nothing (ps : List (One β)) (row value : Option β) (none' : anyMeant ps = false) :
    say ps row value = (ps.map (·.own), row) := by
  simp [say, none']

/-- A word that is set is written on no piece that it was not meant for, and the row keeps its own. -/
theorem set_writes_only_meant (ps : List (One β)) (row : Option β) (v : β) (i : Nat) (h : i < ps.length)
    (m : ps[i].meant = false) :
    (say ps row (some v)).1[i]'(by rw [say_length]; exact h) = ps[i].own ∧ (say ps row (some v)).2 = row := by
  have notAll : allMeant ps = false := by
    cases ha : allMeant ps with
    | false => rfl
    | true =>
      have := List.all_eq_true.mp ha ps[i] (List.getElem_mem h)
      simp [m] at this
  cases any : anyMeant ps with
  | false => simp [say, any]
  | true => simp [say, any, ownAfter, rowAfter, handsDown, notAll, m]

#print axioms Say.say_length
#print axioms Say.say_at
#print axioms Say.any_of
#print axioms Say.meant_has_it
#print axioms Say.others_keep_theirs
#print axioms Say.later_copy_has_it
#print axioms Say.nobody_changes_nothing
#print axioms Say.set_writes_only_meant

end Say
