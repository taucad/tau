/-!
# What a part weighs

A bought part gives what it weighs (`physics:mass`), because its maker says so and because its shape is an envelope
whose volume means nothing. A part may hold other parts that give a mass too: the radio chip on a board. The rule: the
mass given outermost wins, counts once, and needs no material; where none is given, a prim weighs what its own shape
weighs by its material, and what is inside it. A shape without a material and without a given mass above it makes the
weight unknown, and an unknown is never counted as nothing.

Weights are whole microgrammes, as in the app.
-/
namespace Warehouse

mutual
  /-- A prim as the scales see it: the mass it gives, if any; what its own shape weighs by its material (`some 0` when
  it has no shape, `none` when it has a shape and no material); and what is inside it. -/
  inductive Body where
    | prim (stated : Option Nat) (own : Option Nat) (inside : Bodies)
  inductive Bodies where
    | none
    | more (first : Body) (rest : Bodies)
end

def plus : Option Nat → Option Nat → Option Nat
  | some a, some b => some (a + b)
  | _, _ => none

mutual
  def weigh : Body → Option Nat
    | .prim (some (mass + 1)) _ _ => some (mass + 1)
    | .prim (some 0) own inside => plus own (weighAll inside)
    | .prim none own inside => plus own (weighAll inside)
  def weighAll : Bodies → Option Nat
    | .none => some 0
    | .more first rest => plus (weigh first) (weighAll rest)
end

/-- **A mass that is given wins and needs no material**: whatever the shape and whatever is inside, known or not.
Given means written and greater than nought. -/
theorem given_wins (mass : Nat) (own : Option Nat) (inside : Bodies) :
    weigh (.prim (some (mass + 1)) own inside) = some (mass + 1) := by
  simp [weigh]

/-- **It counts once**: what is inside a prim that gives its mass adds nothing, also when it gives a mass itself. -/
theorem given_counts_once (mass : Nat) (own : Option Nat) (inside more : Bodies) :
    weigh (.prim (some (mass + 1)) own inside) = weigh (.prim (some (mass + 1)) own more) := by
  simp [weigh]

/-- Where none is given, a prim weighs its own shape and what is inside it. -/
theorem without_one_adds (own : Option Nat) (inside : Bodies) : weigh (.prim none own inside) = plus own (weighAll inside) := by
  simp [weigh]

/-- **Nought is not a mass.** A mass schema that is applied with nothing written reads as nought in one USD library
and as nothing in the other; both mean that no mass was given. -/
theorem nought_is_not_given (own : Option Nat) (inside : Bodies) :
    weigh (.prim (some 0) own inside) = weigh (.prim none own inside) := by
  simp [weigh]

/-- **An unknown is never counted as nothing**: a known total means every part of it was known. -/
theorem known_total_known_parts (first : Body) (rest : Bodies) (total : Nat)
    (h : weighAll (.more first rest) = some total) :
    ∃ a b, weigh first = some a ∧ weighAll rest = some b ∧ total = a + b := by
  simp only [weighAll] at h
  cases hf : weigh first with
  | none => simp [hf, plus] at h
  | some a =>
    cases hr : weighAll rest with
    | none => simp [hf, hr, plus] at h
    | some b =>
      simp only [hf, hr, plus, Option.some.injEq] at h
      exact ⟨a, b, rfl, rfl, h.symm⟩

/-! ## The board of the brief: 3.4 g with its chip, not 3.8 g -/

def chipBody : Body := .prim (some 400000) (some 0) .none
def boardBody : Body := .prim (some 3400000) none (.more chipBody .none)
/-- A printed bracket of 12 g by its material, holding two boards. -/
def assembly : Body := .prim none (some 12000000) (.more boardBody (.more boardBody .none))

theorem board_weighs_what_it_gives : weigh boardBody = some 3400000 := by decide
theorem assembly_weighs : weigh assembly = some 18800000 := by decide
/-- A shape without a material beside them makes the whole unknown. -/
theorem unknown_stays_unknown :
    weigh (.prim none (some 0) (.more boardBody (.more (.prim none none .none) .none))) = none := by decide

#print axioms Warehouse.given_wins
#print axioms Warehouse.given_counts_once
#print axioms Warehouse.without_one_adds
#print axioms Warehouse.nought_is_not_given
#print axioms Warehouse.known_total_known_parts
#print axioms Warehouse.board_weighs_what_it_gives
#print axioms Warehouse.assembly_weighs
#print axioms Warehouse.unknown_stays_unknown

end Warehouse
