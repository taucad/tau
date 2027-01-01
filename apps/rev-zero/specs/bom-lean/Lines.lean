/-!
# The list: every piece is on exactly one line

A piece is what somebody makes or buys: a thing of the model, or one solid of a thing that holds several. The list
puts every piece in one place. Models are of any size.

**The meaning** is `On`: a piece is inside something bought when D720 says so; else it is a thing to buy when its way
is "bought", built or not; else a named gap when it could not be built; else a thing to make when somebody says how;
else a gap of its own kind. Pieces with the same key are one line.

**Proved**: the program puts every piece where the meaning says, and the meaning allows one place only (`on_line`,
`one_line`). Nothing that nobody can say the way of is "to make" (`no_way_is_never_made`), and what is bought needs
no shape (`bought_needs_no_shape`). The list is the tally of those places: each line counts its pieces and no others
(`line_counts`), no line is there twice or for nothing (`list_one_line`, `list_no_empty_line`), and the counts of all
lines and gaps together are the number of pieces (`nothing_dropped`). Stock is asked only of what is on a line to
make (`stock_only_of_made`) and of what would be if it could be built (`unbuilt_is_asked_too`).
-/
namespace Say

/-- How a piece is got. -/
inductive Got where
  | bought
  | made (way : Nat)
  deriving DecidableEq

structure Part (κ : Type) where
  inside : Bool
  built : Bool
  way : Option Got
  key : κ

inductive Line (κ : Type) where
  | inside
  | buy (k : κ)
  | make (k : κ)
  | noWay (k : κ)
  | notBuilt
  deriving DecidableEq

variable {κ : Type}

/-- `bom_line` of the app. -/
def line (p : Part κ) : Line κ :=
  if p.inside then .inside
  else match p.way with
    | some .bought => .buy p.key
    | some (.made _) => if p.built then .make p.key else .notBuilt
    | none => if p.built then .noWay p.key else .notBuilt

/-- Where a piece belongs, said without the program. -/
inductive On : Part κ → Line κ → Prop where
  | inside (p : Part κ) (h : p.inside = true) : On p .inside
  | buy (p : Part κ) (h : p.inside = false) (hw : p.way = some .bought) : On p (.buy p.key)
  | make (p : Part κ) (w : Nat) (h : p.inside = false) (hb : p.built = true) (hw : p.way = some (.made w)) : On p (.make p.key)
  | noWay (p : Part κ) (h : p.inside = false) (hb : p.built = true) (hw : p.way = none) : On p (.noWay p.key)
  | notBuilt (p : Part κ) (h : p.inside = false) (hb : p.built = false) (hw : p.way ≠ some .bought) : On p .notBuilt

/-- **Every piece is on a line or a named gap.** -/
theorem on_line (p : Part κ) : On p (line p) := by
  unfold line
  cases hi : p.inside with
  | true => simpa using On.inside p hi
  | false =>
    cases hw : p.way with
    | none =>
      cases hb : p.built with
      | true => simpa using On.noWay p hi hb hw
      | false => simpa using On.notBuilt p hi hb (by simp [hw])
    | some g =>
      cases g with
      | bought => simpa using On.buy p hi hw
      | made w =>
        cases hb : p.built with
        | true => simpa using On.make p w hi hb hw
        | false => simpa using On.notBuilt p hi hb (by simp [hw])

/-- **And on one only.** -/
theorem one_line (p : Part κ) (l : Line κ) (h : On p l) : l = line p := by
  unfold line
  cases h with
  | inside hi => simp [hi]
  | buy hi hw => simp [hi, hw]
  | make w hi hb hw => simp [hi, hb, hw]
  | noWay hi hb hw => simp [hi, hb, hw]
  | notBuilt hi hb hw =>
    cases hw' : p.way with
    | none => simp [hi, hb]
    | some g =>
      cases g with
      | bought => exact absurd hw' hw
      | made w => simp [hi, hb]

theorem no_way_is_never_made (p : Part κ) (k : κ) (h : p.way = none) : line p ≠ .make k := by
  unfold line
  cases p.inside <;> cases p.built <;> simp [h]

theorem bought_needs_no_shape (p : Part κ) (hi : p.inside = false) (h : p.way = some .bought) : line p = .buy p.key := by
  simp [line, hi, h]

/-- Whether stock is asked of a piece: it is counted, it is made, and its material is the person's to buy. What could not be
built is asked too, and adds to the number of those that are missing from the amount (`missing_is_told` of `Stock.lean`). -/
def asksStock (p : Part κ) (takes : Bool) : Bool :=
  takes && !p.inside && match p.way with
    | some (.made _) => true
    | _ => false

/-- **Stock is asked only of what is made**: never of what is inside something bought, of what is bought, or of what nobody
said how to make. -/
theorem stock_only_of_made (p : Part κ) (takes : Bool) (h : asksStock p takes = true) :
    p.inside = false ∧ ∃ w, p.way = some (.made w) := by
  unfold asksStock at h
  cases hi : p.inside <;> cases hw : p.way with
  | none => simp [hi, hw] at h
  | some g => cases g <;> simp [hi, hw] at h ⊢

/-- **And of all that is**, built or not. -/
theorem unbuilt_is_asked_too (p : Part κ) (hi : p.inside = false) (w) (hw : p.way = some (.made w)) :
    asksStock p true = true := by
  simp [asksStock, hi, hw]

/-! ## The list is the tally of the places -/

variable {α : Type} [DecidableEq α]

/-- One more of a key in a table. -/
def bump (k : α) : List (α × Nat) → List (α × Nat)
  | [] => [(k, 1)]
  | (key, n) :: rest => if key = k then (key, n + 1) :: rest else (key, n) :: bump k rest

/-- How many there are of each. -/
def tally (l : List α) : List (α × Nat) := l.foldl (fun table k => bump k table) []

def count (k : α) : List (α × Nat) → Nat
  | [] => 0
  | (key, n) :: rest => if key = k then n else count k rest

def total (table : List (α × Nat)) : Nat := (table.map (·.2)).sum

theorem count_bump (k key : α) (table : List (α × Nat)) :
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

theorem total_bump (key : α) (table : List (α × Nat)) : total (bump key table) = total table + 1 := by
  induction table with
  | nil => simp [bump, total]
  | cons a rest ih =>
    obtain ⟨key', n⟩ := a
    by_cases h1 : key' = key
    · simp only [bump, h1, ite_true, total, List.map_cons, List.sum_cons]; omega
    · simp only [bump, h1, ite_false, total, List.map_cons, List.sum_cons] at ih ⊢; omega

theorem count_foldl (k : α) (l : List α) (table : List (α × Nat)) :
    count k (l.foldl (fun table k => bump k table) table) = count k table + l.count k := by
  induction l generalizing table with
  | nil => simp
  | cons a rest ih =>
    simp only [List.foldl_cons, ih, count_bump, List.count_cons, beq_iff_eq]
    by_cases h : a = k <;> simp [h] <;> omega

theorem total_foldl (l : List α) (table : List (α × Nat)) :
    total (l.foldl (fun table k => bump k table) table) = total table + l.length := by
  induction l generalizing table with
  | nil => simp
  | cons a rest ih => simp only [List.foldl_cons, ih, total_bump, List.length_cons]; omega

/-- **For every place the list has exactly the number of things that stand there.** -/
theorem tally_counts (k : α) (l : List α) : count k (tally l) = l.count k := by
  simp [tally, count_foldl, count]

/-- **All the numbers of the list together are all the things.** None is counted twice and none is left out. -/
theorem tally_total (l : List α) : total (tally l) = l.length := by
  rw [tally, total_foldl]
  simp [total]

/-- Two lines that become one add up, and a line that splits in two loses nothing. -/
theorem tally_append (k : α) (a b : List α) : count k (tally (a ++ b)) = count k (tally a) + count k (tally b) := by
  simp [tally_counts, List.count_append]

def OneLine (table : List (α × Nat)) : Prop := table.Pairwise (fun a b => a.1 ≠ b.1)

theorem mem_bump {k : α} {table : List (α × Nat)} {line : α × Nat} (h : line ∈ bump k table) :
    line.1 = k ∨ ∃ n, (line.1, n) ∈ table := by
  induction table with
  | nil => simp [bump] at h; exact .inl (by rw [h])
  | cons a rest ih =>
    obtain ⟨key, n⟩ := a
    by_cases h1 : key = k
    · simp only [bump, h1, ite_true, List.mem_cons] at h
      rcases h with h | h
      · exact .inl (by rw [h])
      · exact .inr ⟨line.2, List.mem_cons_of_mem _ h⟩
    · simp only [bump, h1, ite_false, List.mem_cons] at h
      rcases h with h | h
      · exact .inr ⟨n, by rw [h]; exact List.mem_cons_self⟩
      · rcases ih h with h | ⟨m, h⟩
        · exact .inl h
        · exact .inr ⟨m, List.mem_cons_of_mem _ h⟩

theorem oneLine_bump (k : α) (table : List (α × Nat)) (h : OneLine table) : OneLine (bump k table) := by
  induction table with
  | nil => simp [bump, OneLine]
  | cons a rest ih =>
    obtain ⟨key, n⟩ := a
    simp only [OneLine, List.pairwise_cons] at h
    by_cases h1 : key = k
    · simp only [bump, h1, ite_true, OneLine, List.pairwise_cons]
      exact ⟨fun b hb => by have := h.1 b hb; rw [h1] at this; exact this, h.2⟩
    · simp only [bump, h1, ite_false, OneLine, List.pairwise_cons]
      refine ⟨?_, ih h.2⟩
      intro b hb
      rcases mem_bump hb with hk | ⟨m, hm⟩
      · rw [hk]; exact h1
      · exact h.1 (b.1, m) hm

theorem oneLine_foldl (l : List α) (table : List (α × Nat)) (h : OneLine table) :
    OneLine (l.foldl (fun table k => bump k table) table) := by
  induction l generalizing table with
  | nil => exact h
  | cons a rest ih => exact ih _ (oneLine_bump a table h)

/-- **Every place is one line of the list.** -/
theorem tally_one_line (l : List α) : OneLine (tally l) :=
  oneLine_foldl l [] List.Pairwise.nil

/-- A line of the list for a place that no thing stands at is not there. -/
theorem tally_no_empty_line (l : List α) (line : α × Nat) (h : line ∈ tally l) : line.1 ∈ l := by
  suffices ∀ (l : List α) (table : List (α × Nat)),
      line ∈ l.foldl (fun table k => bump k table) table → line.1 ∈ l ∨ ∃ n, (line.1, n) ∈ table by
    rcases this l [] h with h | ⟨_, h⟩
    · exact h
    · cases h
  intro l
  induction l with
  | nil => intro table h; exact .inr ⟨line.2, h⟩
  | cons a rest ih =>
    intro table h
    rcases ih _ h with h | ⟨n, h⟩
    · exact .inl (List.mem_cons_of_mem _ h)
    · rcases mem_bump h with h | h
      · exact .inl (List.mem_cons.mpr (.inl h))
      · exact .inr h


/-- The list of a model: each place with how many pieces are there. -/
def list [DecidableEq κ] (ps : List (Part κ)) : List (Line κ × Nat) := tally (ps.map line)

/-- **Each line counts its pieces and no others.** -/
theorem line_counts [DecidableEq κ] (ps : List (Part κ)) (l : Line κ) :
    count l (list ps) = (ps.filter fun p => line p = l).length := by
  unfold list
  rw [tally_counts, List.count_eq_countP, List.countP_map, List.countP_eq_length_filter]
  congr 1

/-- **Nothing is dropped**: the counts of all lines and gaps together are the number of pieces. -/
theorem nothing_dropped [DecidableEq κ] (ps : List (Part κ)) : total (list ps) = ps.length := by
  unfold list
  rw [tally_total, List.length_map]

theorem list_one_line [DecidableEq κ] (ps : List (Part κ)) : OneLine (list ps) := tally_one_line _

theorem list_no_empty_line [DecidableEq κ] (ps : List (Part κ)) (entry : Line κ × Nat) (h : entry ∈ list ps) :
    ∃ p, p ∈ ps ∧ line p = entry.1 := by
  have := tally_no_empty_line (ps.map line) entry h
  obtain ⟨p, hp, e⟩ := List.mem_map.mp this
  exact ⟨p, hp, e⟩

#print axioms Say.on_line
#print axioms Say.one_line
#print axioms Say.no_way_is_never_made
#print axioms Say.bought_needs_no_shape
#print axioms Say.stock_only_of_made
#print axioms Say.unbuilt_is_asked_too
#print axioms Say.count_bump
#print axioms Say.total_bump
#print axioms Say.count_foldl
#print axioms Say.total_foldl
#print axioms Say.tally_counts
#print axioms Say.tally_total
#print axioms Say.tally_append
#print axioms Say.mem_bump
#print axioms Say.oneLine_bump
#print axioms Say.oneLine_foldl
#print axioms Say.tally_one_line
#print axioms Say.tally_no_empty_line
#print axioms Say.line_counts
#print axioms Say.nothing_dropped
#print axioms Say.list_one_line
#print axioms Say.list_no_empty_line

end Say
