/-!
The rules of USD composition that are only decisions: `src/composition.ts`. Which of two opinions is stronger, and what a
list op makes of a list.
-/
namespace Usd

/-! ## Strength -/

/-- Where an opinion stands: `arc` is its place in `arcOrder`. -/
structure Place where
  arc : Nat
  depth : Nat
  order : Nat
deriving DecidableEq, Repr

/-- Negative when the left is stronger. -/
def compare (l r : Place) : Int :=
  if (l.arc : Int) - r.arc ≠ 0 then (l.arc : Int) - r.arc
  else if (r.depth : Int) - l.depth ≠ 0 then (r.depth : Int) - l.depth
  else (l.order : Int) - r.order

/-- **Two opinions are as strong as each other only when they stand in the same place**, so a value never depends on the
order in which layers were read. -/
theorem compare_zero (l r : Place) : compare l r = 0 ↔ l = r := by
  obtain ⟨a, d, o⟩ := l; obtain ⟨a', d', o'⟩ := r
  simp only [compare, Place.mk.injEq]; split <;> (try split) <;> omega

theorem compare_swap (l r : Place) : compare l r < 0 ↔ 0 < compare r l := by
  simp only [compare]; repeat' split
  all_goals omega

/-- **Stronger than stronger is stronger**, so there is a strongest opinion. -/
theorem compare_trans (a b c : Place) (h : compare a b < 0) (k : compare b c < 0) : compare a c < 0 := by
  simp only [compare] at *; repeat' split at h
  all_goals repeat' split at k
  all_goals repeat' split
  all_goals omega

/-! ## List ops -/

variable {α κ : Type} [DecidableEq κ] (key : α → κ)

/-- The first item of each key. -/
def unique : List α → List α
  | [] => []
  | a :: rest => a :: (unique rest).filter (key · ≠ key a)

def without (items gone : List α) : List α := items.filter (key · ∉ gone.map key)

structure Op (α : Type) where
  explicit : Option (List α) := none
  delete : List α := []
  add : List α := []
  prepend : List α := []
  append : List α := []
  reorder : List α := []

def edited (weaker : List α) (op : Op α) : List α :=
  let kept := without key weaker op.delete
  let added := kept ++ without key (unique key op.add) kept
  let first := unique key op.prepend ++ without key added (unique key op.prepend)
  without key first (unique key op.append) ++ unique key op.append

def reordered (items order : List α) : List α :=
  let wanted := unique key order
  without key wanted (without key wanted items) ++ without key items wanted

def apply (weaker : List α) (op : Op α) : List α :=
  match op.explicit with
  | some items => unique key items
  | none =>
    if unique key op.reorder = [] then edited key weaker op else reordered key (edited key weaker op) op.reorder

theorem mem_unique (items : List α) (k : κ) : k ∈ (unique key items).map key ↔ k ∈ items.map key := by
  induction items with
  | nil => simp [unique]
  | cons a rest ih =>
    simp only [List.mem_map] at ih
    simp only [unique, List.map_cons, List.mem_cons, List.mem_map, List.mem_filter, decide_eq_true_eq]
    constructor
    · rintro (h | ⟨x, ⟨m, _⟩, rfl⟩)
      · exact .inl h
      · exact .inr (ih.mp ⟨x, m, rfl⟩)
    · rintro (h | h)
      · exact .inl h
      · by_cases e : k = key a
        · exact .inl e
        · obtain ⟨x, m, rfl⟩ := ih.mpr h
          exact .inr ⟨x, ⟨m, e⟩, rfl⟩

theorem mem_without (items gone : List α) (k : κ) :
    k ∈ (without key items gone).map key ↔ k ∈ items.map key ∧ k ∉ gone.map key := by
  simp only [without, List.mem_map, List.mem_filter, decide_eq_true_eq]
  constructor
  · rintro ⟨x, ⟨m, n⟩, rfl⟩; exact ⟨⟨x, m, rfl⟩, n⟩
  · rintro ⟨⟨x, m, rfl⟩, n⟩; exact ⟨x, ⟨m, n⟩, rfl⟩

omit [DecidableEq κ] in
theorem nodup_filter {items : List α} (h : (items.map key).Nodup) (p : α → Bool) :
    ((items.filter p).map key).Nodup :=
  List.Sublist.nodup (List.Sublist.map key List.filter_sublist) h

theorem nodup_unique (items : List α) : ((unique key items).map key).Nodup := by
  induction items with
  | nil => simp [unique]
  | cons a rest ih =>
    rw [unique, List.map_cons, List.nodup_cons]
    refine ⟨?_, nodup_filter key ih _⟩
    simp only [List.mem_map, List.mem_filter, decide_eq_true_eq]
    rintro ⟨x, ⟨_, n⟩, e⟩; exact n e

omit [DecidableEq κ] in
theorem nodup_join {a b : List α} (h : (a.map key).Nodup) (k : (b.map key).Nodup)
    (apart : ∀ x, x ∈ a.map key → x ∉ b.map key) : ((a ++ b).map key).Nodup := by
  rw [List.map_append, List.nodup_append]
  exact ⟨h, k, fun x hx y hy e => apart x hx (e ▸ hy)⟩

theorem nodup_edited {weaker : List α} (h : (weaker.map key).Nodup) (op : Op α) :
    ((edited key weaker op).map key).Nodup := by
  have added := nodup_join key (nodup_filter key h (key · ∉ op.delete.map key))
    (nodup_filter key (nodup_unique key op.add) (key · ∉ (without key weaker op.delete).map key))
    (fun x hx hy => ((mem_without key _ _ x).mp hy).2 hx)
  have first := nodup_join key (nodup_unique key op.prepend)
    (nodup_filter key added (key · ∉ (unique key op.prepend).map key))
    (fun x hx hy => ((mem_without key _ _ x).mp hy).2 hx)
  exact nodup_join key (nodup_filter key first (key · ∉ (unique key op.append).map key)) (nodup_unique key op.append)
    (fun x hx => ((mem_without key _ _ x).mp hx).2)

theorem nodup_reordered {items : List α} (h : (items.map key).Nodup) (order : List α) :
    ((reordered key items order).map key).Nodup :=
  nodup_join key (nodup_filter key (nodup_unique key order) _) (nodup_filter key h _)
    (fun x hx hy => ((mem_without key _ _ x).mp hy).2 ((mem_without key _ _ x).mp hx).1)

theorem mem_reordered (items order : List α) (k : κ) :
    k ∈ (reordered key items order).map key ↔ k ∈ items.map key := by
  simp only [reordered, List.map_append, List.mem_append, mem_without]
  by_cases a : k ∈ items.map key <;> by_cases b : k ∈ (unique key order).map key <;> simp [a, b]

/-- **No list op makes a repeat.** A part that two layers both refer to is there once. -/
theorem apply_nodup {weaker : List α} (h : (weaker.map key).Nodup) (op : Op α) :
    ((apply key weaker op).map key).Nodup := by
  unfold apply; split
  · exact nodup_unique key _
  · split
    · exact nodup_edited key h op
    · exact nodup_reordered key (nodup_edited key h op) _

/-- **An explicit list replaces the weaker one.** -/
theorem apply_explicit (weaker items : List α) (op : Op α) (h : op.explicit = some items) (k : κ) :
    k ∈ (apply key weaker op).map key ↔ k ∈ items.map key := by
  simp only [apply, h, mem_unique]

/-- **What is in the list after any other op**: what was there and is not deleted, and what is added, prepended or
appended. Reordering adds nothing and loses nothing. -/
theorem apply_mem (weaker : List α) (op : Op α) (h : op.explicit = none) (k : κ) :
    k ∈ (apply key weaker op).map key ↔
      (k ∈ weaker.map key ∧ k ∉ op.delete.map key) ∨ k ∈ op.add.map key ∨ k ∈ op.prepend.map key ∨
        k ∈ op.append.map key := by
  have e : k ∈ (edited key weaker op).map key ↔
      (k ∈ weaker.map key ∧ k ∉ op.delete.map key) ∨ k ∈ op.add.map key ∨ k ∈ op.prepend.map key ∨
        k ∈ op.append.map key := by
    simp only [edited, List.map_append, List.mem_append, mem_without, mem_unique]
    by_cases a : k ∈ weaker.map key <;> by_cases b : k ∈ op.delete.map key <;> by_cases c : k ∈ op.add.map key <;>
      by_cases d : k ∈ op.prepend.map key <;> by_cases e : k ∈ op.append.map key <;> simp [a, b, c, d, e]
  unfold apply; simp only [h]; split
  · exact e
  · rw [mem_reordered]; exact e

/-- **What a layer prepends comes before everything weaker**, in the order in which it is written. -/
theorem apply_prepend (weaker order : List α) :
    apply key weaker { prepend := order } = unique key order ++ without key weaker (unique key order) := by
  simp [apply, edited, unique, without]

/-- **What a layer appends comes after everything weaker.** -/
theorem apply_append (weaker order : List α) :
    apply key weaker { append := order } = without key weaker (unique key order) ++ unique key order := by
  simp [apply, edited, unique, without]

end Usd

#print axioms Usd.compare_zero
#print axioms Usd.compare_swap
#print axioms Usd.compare_trans
#print axioms Usd.mem_unique
#print axioms Usd.mem_without
#print axioms Usd.nodup_filter
#print axioms Usd.nodup_unique
#print axioms Usd.nodup_join
#print axioms Usd.nodup_edited
#print axioms Usd.nodup_reordered
#print axioms Usd.mem_reordered
#print axioms Usd.apply_nodup
#print axioms Usd.apply_explicit
#print axioms Usd.apply_mem
#print axioms Usd.apply_prepend
#print axioms Usd.apply_append
