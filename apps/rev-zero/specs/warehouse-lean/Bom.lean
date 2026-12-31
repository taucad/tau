import Datasheet
/-!
# The list of parts to buy or make

A project is a tree. A prim with a model of its own, or a part marked to be made, is a thing to make, and what is
placed inside it is counted as well. A part marked as bought is a thing to buy, and what it has inside (the radio chip
on a board) is not bought again. Anything else is a group and is opened.

**What is decided and not proved**: that the inside of a bought part is not listed. That is the meaning of `need` below.

**What is proved**: the list, which the program makes in one walk with a table, has for every part at every set of
parameters exactly the number that the tree needs (`bom_counts`), has every such part on one line (`bom_one_line`), has
no line for nothing (`bom_no_empty_line`), and does not depend on the order of the prims (`need_swapped`). A part is
"the same" by its key: the package, its pin and the values of all its parameters after the part's own values are filled
in, so that `Datasheet.resolved_reordered` and `Datasheet.resolved_restated` make two ways of writing one bolt one line.
-/
namespace Warehouse

variable {κ : Type} [DecidableEq κ]

mutual
  /-- A prim of a project, as the list of parts sees it. -/
  inductive Node (κ : Type) where
    | made (key : κ) (inside : Forest κ)
    | bought (key : κ) (inside : Forest κ)
    | group (children : Forest κ)
  inductive Forest (κ : Type) where
    | none
    | more (first : Node κ) (rest : Forest κ)
end

/-! ## The meaning: how many of one key a tree needs -/

mutual
  def need (k : κ) : Node κ → Nat
    | .made key inside => (if key = k then 1 else 0) + needAll k inside
    | .bought key _ => if key = k then 1 else 0
    | .group children => needAll k children
  def needAll (k : κ) : Forest κ → Nat
    | .none => 0
    | .more first rest => need k first + needAll k rest
end

/-! ## The program: one walk, one table -/

/-- One more of a key in the table. -/
def bump (k : κ) : List (κ × Nat) → List (κ × Nat)
  | [] => [(k, 1)]
  | (key, n) :: rest => if key = k then (key, n + 1) :: rest else (key, n) :: bump k rest

mutual
  def walk : Node κ → List (κ × Nat) → List (κ × Nat)
    | .made key inside, table => walkAll inside (bump key table)
    | .bought key _, table => bump key table
    | .group children, table => walkAll children table
  def walkAll : Forest κ → List (κ × Nat) → List (κ × Nat)
    | .none, table => table
    | .more first rest, table => walkAll rest (walk first table)
end

/-- The list of parts of a project. -/
def bom (root : Node κ) : List (κ × Nat) := walk root []

/-- The number a table gives for a key: that of its first line for the key, or nothing. -/
def count (k : κ) : List (κ × Nat) → Nat
  | [] => 0
  | (key, n) :: rest => if key = k then n else count k rest

/-! ## Proofs -/

theorem count_bump (k key : κ) (table : List (κ × Nat)) :
    count k (bump key table) = count k table + if key = k then 1 else 0 := by
  induction table with
  | nil => simp [bump, count]
  | cons a rest ih =>
    obtain ⟨key', n⟩ := a
    by_cases h1 : key' = key
    · subst h1
      by_cases h2 : key' = k <;> simp [bump, count, h2]
    · by_cases h2 : key' = k
      · subst h2
        have : ¬ key = key' := fun e => h1 e.symm
        simp [bump, count, h1, this]
      · simp [bump, count, h1, h2, ih]

mutual
  theorem count_walk (k : κ) : ∀ (n : Node κ) (table : List (κ × Nat)), count k (walk n table) = count k table + need k n
    | .made key inside, table => by
      simp [walk, need, count_walkAll k inside (bump key table), count_bump, Nat.add_assoc]
    | .bought key _, table => by simp [walk, need, count_bump]
    | .group children, table => by simp [walk, need, count_walkAll k children table]
  theorem count_walkAll (k : κ) :
      ∀ (f : Forest κ) (table : List (κ × Nat)), count k (walkAll f table) = count k table + needAll k f
    | .none, table => by simp [walkAll, needAll]
    | .more first rest, table => by
      simp [walkAll, needAll, count_walkAll k rest (walk first table), count_walk k first table, Nat.add_assoc]
end

/-- **The list has for every key exactly the number the project needs.** -/
theorem bom_counts (k : κ) (root : Node κ) : count k (bom root) = need k root := by
  simp [bom, count_walk, count]

def OneLine (table : List (κ × Nat)) : Prop := table.Pairwise (fun a b => a.1 ≠ b.1)

theorem mem_bump {k : κ} {table : List (κ × Nat)} {line : κ × Nat} (h : line ∈ bump k table) :
    line.1 = k ∨ line ∈ table := by
  induction table with
  | nil => simp [bump] at h; exact .inl (by rw [h])
  | cons a rest ih =>
    obtain ⟨key, n⟩ := a
    by_cases h1 : key = k
    · simp only [bump, h1, ite_true, List.mem_cons] at h
      rcases h with h | h
      · exact .inl (by rw [h])
      · exact .inr (List.mem_cons_of_mem _ h)
    · simp only [bump, h1, ite_false, List.mem_cons] at h
      rcases h with h | h
      · exact .inr (by rw [h]; exact List.mem_cons_self)
      · rcases ih h with h | h
        · exact .inl h
        · exact .inr (List.mem_cons_of_mem _ h)

theorem bump_one_line (k : κ) (table : List (κ × Nat)) (h : OneLine table) : OneLine (bump k table) := by
  unfold OneLine at *
  induction table with
  | nil => simp [bump]
  | cons a rest ih =>
    obtain ⟨key, n⟩ := a
    have ⟨hfirst, hrest⟩ := List.pairwise_cons.mp h
    by_cases h1 : key = k
    · simp only [bump, h1, ite_true]
      exact List.pairwise_cons.mpr ⟨fun b hb => by have := hfirst b hb; rw [h1] at this; exact this, hrest⟩
    · simp only [bump, h1, ite_false]
      refine List.pairwise_cons.mpr ⟨fun b hb => ?_, ih hrest⟩
      rcases mem_bump hb with e | hb'
      · rw [e]; exact h1
      · exact hfirst b hb'

def NoEmptyLine (table : List (κ × Nat)) : Prop := ∀ line ∈ table, 0 < line.2

theorem bump_no_empty_line (k : κ) (table : List (κ × Nat)) (h : NoEmptyLine table) : NoEmptyLine (bump k table) := by
  unfold NoEmptyLine at *
  induction table with
  | nil => intro line hl; simp [bump] at hl; rw [hl]; exact Nat.one_pos
  | cons a rest ih =>
    obtain ⟨key, n⟩ := a
    by_cases h1 : key = k
    · simp only [bump, h1, ite_true]
      intro line hl
      rcases List.mem_cons.mp hl with e | hl'
      · rw [e]; exact Nat.succ_pos n
      · exact h line (List.mem_cons_of_mem _ hl')
    · simp only [bump, h1, ite_false]
      intro line hl
      rcases List.mem_cons.mp hl with e | hl'
      · rw [e]; exact h (key, n) List.mem_cons_self
      · exact ih (fun l hm => h l (List.mem_cons_of_mem _ hm)) line hl'

mutual
  theorem walk_keeps (P : List (κ × Nat) → Prop) (step : ∀ k table, P table → P (bump k table)) :
      ∀ (n : Node κ) (table : List (κ × Nat)), P table → P (walk n table)
    | .made key inside, table, h => by simpa [walk] using walkAll_keeps P step inside _ (step key table h)
    | .bought key _, table, h => by simpa [walk] using step key table h
    | .group children, table, h => by simpa [walk] using walkAll_keeps P step children table h
  theorem walkAll_keeps (P : List (κ × Nat) → Prop) (step : ∀ k table, P table → P (bump k table)) :
      ∀ (f : Forest κ) (table : List (κ × Nat)), P table → P (walkAll f table)
    | .none, table, h => by simpa [walkAll] using h
    | .more first rest, table, h => by
      simpa [walkAll] using walkAll_keeps P step rest _ (walk_keeps P step first table h)
end

/-- **Equal parts at equal parameters are on one line.** -/
theorem bom_one_line (root : Node κ) : OneLine (bom root) :=
  walk_keeps OneLine bump_one_line root [] List.Pairwise.nil

/-- No line of the list is for nothing. -/
theorem bom_no_empty_line (root : Node κ) : NoEmptyLine (bom root) :=
  walk_keeps NoEmptyLine bump_no_empty_line root [] (fun _ h => by cases h)

/-- A part is on the list exactly when the project needs at least one. -/
theorem bom_lists_iff (k : κ) (root : Node κ) : (∃ n, (k, n) ∈ bom root) ↔ 0 < need k root := by
  rw [← bom_counts]
  have hpos := bom_no_empty_line root
  generalize bom root = table at *
  induction table with
  | nil => simp [count]
  | cons a rest ih =>
    obtain ⟨key, m⟩ := a
    by_cases h1 : key = k
    · subst h1
      simp only [count, ite_true]
      exact ⟨fun _ => hpos (key, m) List.mem_cons_self, fun _ => ⟨m, List.mem_cons_self⟩⟩
    · simp only [count, h1, ite_false]
      refine Iff.trans ?_ (ih (fun l hm => hpos l (List.mem_cons_of_mem _ hm)))
      constructor
      · rintro ⟨n, hn⟩
        rcases List.mem_cons.mp hn with e | hn'
        · cases e; exact absurd rfl h1
        · exact ⟨n, hn'⟩
      · rintro ⟨n, hn⟩; exact ⟨n, List.mem_cons_of_mem _ hn⟩

/-- **The order of two prims does not change what the project needs.** -/
theorem need_swapped (k : κ) (a b : Node κ) (rest : Forest κ) :
    need k (.group (.more a (.more b rest))) = need k (.group (.more b (.more a rest))) := by
  simp only [need, needAll]
  omega

/-- What is inside a bought part is not counted, whatever it is. -/
theorem need_bought_is_one (k key : κ) (inside : Forest κ) : need k (.bought key inside) = if key = k then 1 else 0 := by
  simp [need]

/-! ## The example of the brief -/

def chip : Node String := .bought "rev0/cyw43439" .none
def picoW : Node String := .bought "rev0/raspberry-pi-pico wireless=true" (.more chip .none)
def bolt_m3_12 : Node String := .bought "rev0/iso-4762 thread=M3 length=12" .none
/-- A bracket that the person makes, with the two bolts that hold it placed inside it. -/
def bracket : Node String := .made "bracket.scad" (.more bolt_m3_12 (.more bolt_m3_12 .none))
def project : Node String := .group (.more picoW (.more bracket (.more picoW (.more bracket .none))))

theorem project_list : bom project =
    [("rev0/raspberry-pi-pico wireless=true", 2), ("bracket.scad", 2), ("rev0/iso-4762 thread=M3 length=12", 4)] := by
  decide

/-- **What is inside a thing that is made is counted**: the bolts placed in a printed bracket are bought. -/
theorem need_made_counts_inside (k key : κ) (inside : Forest κ) :
    need k (.made key inside) = (if key = k then 1 else 0) + needAll k inside := by
  simp [need]

theorem bolts_in_brackets_listed : need "rev0/iso-4762 thread=M3 length=12" project = 4 := by decide

/-- The same part marked to be made (`tau:part:made`) is another key, and so another line, than the part bought. -/
theorem made_is_another_line :
    bom (.group (.more (.bought "rev0/gridfinity-bin made=bought" .none)
      (.more (.made "rev0/gridfinity-bin made=3d-printing" .none) .none)))
      = [("rev0/gridfinity-bin made=bought", 1), ("rev0/gridfinity-bin made=3d-printing", 1)] := by decide

/-- The chip on the board is not bought twice. -/
theorem chip_not_listed : need "rev0/cyw43439" project = 0 := by decide

#print axioms Warehouse.count_bump
#print axioms Warehouse.count_walk
#print axioms Warehouse.count_walkAll
#print axioms Warehouse.bom_counts
#print axioms Warehouse.mem_bump
#print axioms Warehouse.bump_one_line
#print axioms Warehouse.bump_no_empty_line
#print axioms Warehouse.walk_keeps
#print axioms Warehouse.walkAll_keeps
#print axioms Warehouse.bom_one_line
#print axioms Warehouse.bom_no_empty_line
#print axioms Warehouse.bom_lists_iff
#print axioms Warehouse.need_swapped
#print axioms Warehouse.need_bought_is_one
#print axioms Warehouse.need_made_counts_inside
#print axioms Warehouse.bolts_in_brackets_listed
#print axioms Warehouse.made_is_another_line
#print axioms Warehouse.project_list
#print axioms Warehouse.chip_not_listed

end Warehouse
