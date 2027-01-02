/-!
Nesting — whether a header is nested deeper than it may be (`packages/core/brep-table/src/nesting.ts`).

A parsed JSON value is a tree of its lists and objects; what else it holds has nothing in it and is left out. The
TypeScript takes the trees level by level, `most` times at most, and says whether any are left. Proved: some are left just
where the value has `most + 1` lists or objects one in the other (`deeper_iff`), and a value that is refused is refused
under every smaller limit too (`deeper_less`). That the rounds end is the recursion of `deeper` on their number.

Assumed: `Object.values` gives each entry of a list or an object once, and `JSON.parse` a tree. The TypeScript is checked
against this model through the goldens `AnchorsOracle.lean` writes (`src/nesting.differential.test.ts`).

The namespace is that of the package's first module, which the runner's audit asks for.
-/
namespace Anchors

/-- A list or an object, by the lists and objects it holds. -/
inductive Tree where
  | node (inner : List Tree)

def Tree.inner : Tree → List Tree
  | .node l => l

/-- There are `n` lists or objects one in the other, and the tree is the outermost. -/
inductive Nested : Tree → Nat → Prop
  | one (t : Tree) : Nested t 1
  | more {t c : Tree} {n : Nat} : c ∈ t.inner → Nested c n → Nested t (n + 1)

/-- Whether trees are left after `most` levels were taken off. -/
def deeper : Nat → List Tree → Bool
  | 0, level => !level.isEmpty
  | most + 1, level => deeper most (level.flatMap Tree.inner)

theorem deeper_iff (most : Nat) (level : List Tree) :
    deeper most level = true ↔ ∃ t ∈ level, Nested t (most + 1) := by
  induction most generalizing level with
  | zero =>
    cases level with
    | nil => simp [deeper]
    | cons t l => simp only [deeper, List.isEmpty_cons, Bool.not_false, true_iff]
                  exact ⟨t, List.mem_cons_self, .one t⟩
  | succ most ih =>
    rw [deeper, ih]
    constructor
    · rintro ⟨c, m, h⟩
      obtain ⟨t, mt, mc⟩ := List.mem_flatMap.mp m
      exact ⟨t, mt, .more mc h⟩
    · rintro ⟨t, mt, h⟩
      cases h with
      | more mc h => exact ⟨_, List.mem_flatMap.mpr ⟨t, mt, mc⟩, h⟩

theorem nested_less {t : Tree} {n : Nat} (h : Nested t (n + 2)) : Nested t (n + 1) := by
  induction n generalizing t with
  | zero => exact .one t
  | succ n ih =>
    cases h with
    | more m h => exact .more m (ih h)

theorem deeper_less {most : Nat} {level : List Tree} (h : deeper (most + 1) level = true) :
    deeper most level = true := by
  obtain ⟨t, m, h⟩ := (deeper_iff _ _).mp h
  exact (deeper_iff _ _).mpr ⟨t, m, nested_less h⟩

/-- Two lists side by side are no deeper than one. -/
theorem side_by_side : deeper 2 [.node [.node [], .node []]] = false ∧ deeper 1 [.node [.node [], .node []]] = true := by
  decide

end Anchors

#print axioms Anchors.deeper_iff
#print axioms Anchors.nested_less
#print axioms Anchors.deeper_less
#print axioms Anchors.side_by_side
