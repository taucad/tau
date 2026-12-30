/-!
# Looking at parts instead of joining them

A check asks which bodies of a model touch. `core/src/contact` answers from triangles, and leaves out most of the work: a
tree of boxes skips what is far, a sweep skips bodies that are nowhere near, and answers of earlier checks are kept. Here
it is shown that none of that changes an answer.
-/
namespace Contact

/-! ## From triangles to surfaces -/

/-- Each surface is within a stray of its triangles. So the distance between two surfaces and the one between their
triangles differ by no more than both strays. `far` is any distance: it is symmetric and has no short cuts. -/
theorem strays_bound {Point : Type} (far : Point → Point → Nat) (same : ∀ a b, far a b = far b a)
    (short : ∀ a b c, far a c ≤ far a b + far b c) (p p' q q' : Point) (s t : Nat)
    (hp : far p p' ≤ s) (hq : far q q' ≤ t) :
    far p q ≤ far p' q' + s + t ∧ far p' q' ≤ far p q + s + t := by
  have := short p p' q
  have := short p' q' q
  have := short p' p q'
  have := short p q q'
  have := same p p'
  have := same q q'
  omega

/-! ## Trees of boxes -/

/-- Triangles in boxes in boxes. -/
inductive Tree (α : Type) where
  | leaf (items : List α)
  | node (left right : Tree α)

namespace Tree

def size {α : Type} : Tree α → Nat
  | leaf _ => 1
  | node l r => l.size + r.size + 1

def items {α : Type} : Tree α → List α
  | leaf xs => xs
  | node l r => l.items ++ r.items

end Tree

/-- The pairs that are looked at. Where `far` says that two boxes are out of reach, nothing in them is. `first` says which
of the two is opened, and may choose as it likes. -/
def walk {α : Type} (far first : Tree α → Tree α → Bool) (a b : Tree α) : List (α × α) :=
  if far a b then [] else
  match a, b with
  | .leaf xs, .leaf ys => xs.flatMap fun x => ys.map fun y => (x, y)
  | .node l r, .leaf ys => walk far first l (.leaf ys) ++ walk far first r (.leaf ys)
  | .leaf xs, .node l r => walk far first (.leaf xs) l ++ walk far first (.leaf xs) r
  | .node l r, .node l' r' =>
    if first (.node l r) (.node l' r') then walk far first l (.node l' r') ++ walk far first r (.node l' r')
    else walk far first (.node l r) l' ++ walk far first (.node l r) r'
termination_by a.size + b.size
decreasing_by all_goals simp only [Tree.size]; omega

/-- Two triangles that are near each other are always looked at. -/
theorem walk_misses_nothing {α : Type} (near : α → α → Prop) (far first : Tree α → Tree α → Bool)
    (sound : ∀ a b, far a b = true → ∀ x ∈ a.items, ∀ y ∈ b.items, ¬ near x y)
    (a b : Tree α) (x y : α) (hx : x ∈ a.items) (hy : y ∈ b.items) (h : near x y) :
    (x, y) ∈ walk far first a b := by
  fun_induction walk far first a b with
  | case1 a b out => exact absurd h (sound a b out x hx y hy)
  | case2 xs ys _ => simpa [Tree.items] using ⟨hx, hy⟩
  | case3 l r ys _ left right =>
    simp only [Tree.items, List.mem_append] at hx ⊢
    exact hx.imp (left · hy) (right · hy)
  | case4 xs l r _ left right =>
    simp only [Tree.items, List.mem_append] at hy ⊢
    exact hy.imp (left hx ·) (right hx ·)
  | case5 l r l' r' _ _ left right =>
    simp only [Tree.items, List.mem_append] at hx ⊢
    exact hx.imp (left · hy) (right · hy)
  | case6 l r l' r' _ _ left right =>
    simp only [Tree.items, List.mem_append] at hy ⊢
    exact hy.imp (left hx ·) (right hx ·)

/-- And nothing else is: a pair that is looked at has one triangle of each. -/
theorem walk_stays_inside {α : Type} (far first : Tree α → Tree α → Bool) (a b : Tree α) (x y : α)
    (h : (x, y) ∈ walk far first a b) : x ∈ a.items ∧ y ∈ b.items := by
  fun_induction walk far first a b with
  | case1 => simp at h
  | case2 xs ys _ => simpa [Tree.items] using h
  | case3 l r ys _ left right =>
    simp only [Tree.items, List.mem_append] at h ⊢
    exact h.elim (fun h => ⟨.inl (left h).1, (left h).2⟩) (fun h => ⟨.inr (right h).1, (right h).2⟩)
  | case4 xs l r _ left right =>
    simp only [Tree.items, List.mem_append] at h ⊢
    exact h.elim (fun h => ⟨(left h).1, .inl (left h).2⟩) (fun h => ⟨(right h).1, .inr (right h).2⟩)
  | case5 l r l' r' _ _ left right =>
    simp only [Tree.items, List.mem_append] at h left right ⊢
    exact h.elim (fun h => ⟨.inl (left h).1, (left h).2⟩) (fun h => ⟨.inr (right h).1, (right h).2⟩)
  | case6 l r l' r' _ _ left right =>
    simp only [Tree.items, List.mem_append] at h left right ⊢
    exact h.elim (fun h => ⟨(left h).1, .inl (left h).2⟩) (fun h => ⟨(right h).1, .inr (right h).2⟩)

/-! ## Sweeping along one axis -/

/-- From where to where a body reaches. -/
structure Span where
  low : Int
  high : Int

/-- Bodies come in the order of where they begin. `sweep` keeps those open that the next one may still meet, and pairs it
with them. -/
def sweep (reach : Int) : List Span → List Span → List (Span × Span)
  | _, [] => []
  | seen, next :: rest =>
    let still := seen.filter fun one => next.low ≤ one.high + reach
    still.map (fun one => (one, next)) ++ sweep reach (next :: still) rest

private theorem sweep_from (reach : Int) (seen order : List Span) (one other : Span)
    (sorted : order.Pairwise fun a b => a.low ≤ b.low) (open_ : one ∈ seen) (after : other ∈ order)
    (meets : other.low ≤ one.high + reach) : (one, other) ∈ sweep reach seen order := by
  induction order generalizing seen with
  | nil => simp at after
  | cons next rest ih =>
    rw [List.pairwise_cons] at sorted
    have still : one ∈ seen.filter fun one => next.low ≤ one.high + reach := by
      rw [List.mem_filter]
      refine ⟨open_, decide_eq_true ?_⟩
      rcases List.mem_cons.mp after with rfl | later
      · exact meets
      · exact Int.le_trans (sorted.1 _ later) meets
    simp only [sweep, List.mem_append, List.mem_map]
    rcases List.mem_cons.mp after with rfl | later
    · exact .inl ⟨one, still, rfl⟩
    · exact .inr (ih _ sorted.2 (List.mem_cons_of_mem _ still) later)

/-- Whatever two bodies come within reach of each other on the axis, the sweep pairs them. -/
theorem sweep_misses_no_pair (reach : Int) (before between after : List Span) (one other : Span)
    (sorted : (before ++ one :: between ++ other :: after).Pairwise fun a b => a.low ≤ b.low)
    (meets : other.low ≤ one.high + reach) :
    (one, other) ∈ sweep reach [] (before ++ one :: between ++ other :: after) := by
  suffices ∀ seen, (one, other) ∈ sweep reach seen (before ++ one :: between ++ other :: after) from this []
  induction before with
  | nil =>
    intro seen
    simp only [List.nil_append, List.cons_append] at sorted ⊢
    rw [List.pairwise_cons] at sorted
    simp only [sweep, List.mem_append]
    exact .inr (sweep_from _ _ _ _ _ sorted.2 List.mem_cons_self (by simp) meets)
  | cons first rest ih =>
    intro seen
    simp only [List.cons_append] at sorted ⊢
    rw [List.pairwise_cons] at sorted
    simp only [sweep, List.mem_append]
    exact .inr (ih sorted.2 _)

/-! ## Bodies that hold together -/

/-- A chain of touching bodies leads from one to the other. -/
inductive Chain (touch : List (Nat × Nat)) : Nat → Nat → Prop
  | here (a : Nat) : Chain touch a a
  | step {a b c : Nat} : Chain touch a b → (b, c) ∈ touch ∨ (c, b) ∈ touch → Chain touch a c

theorem Chain.trans {touch : List (Nat × Nat)} {a b c : Nat} (h : Chain touch a b) (k : Chain touch b c) : Chain touch a c := by
  induction k with
  | here => exact h
  | step _ e ih => exact ih.step e

theorem Chain.symm {touch : List (Nat × Nat)} {a b : Nat} (h : Chain touch a b) : Chain touch b a := by
  induction h with
  | here => exact .here _
  | step _ e ih => exact (Chain.step (.here _) e.symm).trans ih

theorem Chain.more {touch : List (Nat × Nat)} (e : Nat × Nat) {a b : Nat} (h : Chain touch a b) : Chain (e :: touch) a b := by
  induction h with
  | here => exact .here _
  | step _ k ih => exact ih.step (k.imp (List.mem_cons_of_mem _) (List.mem_cons_of_mem _))

/-- What joining does to the roots: the larger one gets the smaller. -/
def join (root : Nat → Nat) (a b : Nat) : Nat → Nat := fun i =>
  if root i = max (root a) (root b) then min (root a) (root b) else root i

def roots : List (Nat × Nat) → Nat → Nat
  | [] => id
  | (a, b) :: rest => join (roots rest) a b

/-- Two bodies have one root exactly when a chain leads from one to the other. So the bodies that are counted are the
connected ones, in whatever order the pairs were found. -/
theorem one_root_is_one_body (touch : List (Nat × Nat)) (a b : Nat) : roots touch a = roots touch b ↔ Chain touch a b := by
  induction touch generalizing a b with
  | nil =>
    constructor
    · intro h; simp only [roots, id] at h; exact h ▸ .here a
    · intro h
      induction h with
      | here => rfl
      | step _ e => simp at e
  | cons e rest ih =>
    obtain ⟨p, q⟩ := e
    have link : Chain ((p, q) :: rest) p q := (Chain.here p).step (.inl List.mem_cons_self)
    have up {i j : Nat} (h : roots rest i = roots rest j) : Chain ((p, q) :: rest) i j := ((ih i j).mp h).more _
    have one : join (roots rest) p q p = join (roots rest) p q q := by simp only [join]; split <;> split <;> omega
    constructor
    · intro h
      simp only [roots, join] at h
      split at h <;> split at h
      · exact up (by omega)
      · rcases Nat.le_total (roots rest p) (roots rest q) with le | le
        · have ha : roots rest a = roots rest q := by omega
          have hb : roots rest p = roots rest b := by omega
          exact ((up ha).trans link.symm).trans (up hb)
        · have ha : roots rest a = roots rest p := by omega
          have hb : roots rest q = roots rest b := by omega
          exact ((up ha).trans link).trans (up hb)
      · rcases Nat.le_total (roots rest p) (roots rest q) with le | le
        · have ha : roots rest a = roots rest p := by omega
          have hb : roots rest q = roots rest b := by omega
          exact ((up ha).trans link).trans (up hb)
        · have ha : roots rest a = roots rest q := by omega
          have hb : roots rest p = roots rest b := by omega
          exact ((up ha).trans link.symm).trans (up hb)
      · exact up h
    · intro h
      induction h with
      | here => rfl
      | step _ e ih' =>
        refine ih'.trans ?_
        simp only [List.mem_cons, Prod.mk.injEq] at e
        have kept {i j : Nat} (h : roots rest i = roots rest j) : roots ((p, q) :: rest) i = roots ((p, q) :: rest) j := by
          simp only [roots, join, h]
        rcases e with (⟨rfl, rfl⟩ | e) | (⟨rfl, rfl⟩ | e)
        · exact one
        · exact kept ((ih _ _).mpr ((Chain.here _).step (.inl e)))
        · exact one.symm
        · exact kept ((ih _ _).mpr ((Chain.here _).step (.inr e)))

/-! ## What is kept -/

/-- Answers under their questions. A question names all that its answer depends on. -/
abbrev Kept (Question Answer : Type) := List (Question × Answer)

/-- Everything in it is what a fresh look would give. -/
def True_ {Question Answer : Type} (look : Question → Answer) (kept : Kept Question Answer) : Prop :=
  ∀ one ∈ kept, one.2 = look one.1

/-- Letting go of anything, for whatever reason, leaves only true answers. So how much room there is changes how long a
check takes, and never what it finds. -/
theorem forgetting_is_harmless {Question Answer : Type} (look : Question → Answer) (kept : Kept Question Answer)
    (stays : Question × Answer → Bool) (h : True_ look kept) : True_ look (kept.filter stays) :=
  fun one inside => h one (List.mem_filter.mp inside).1

def ask {Question Answer : Type} [DecidableEq Question] (look : Question → Answer) (kept : Kept Question Answer)
    (question : Question) : Answer × Kept Question Answer :=
  match kept.find? (·.1 = question) with
  | some one => (one.2, kept)
  | none => (look question, (question, look question) :: kept)

/-- An answer from memory is the one that a fresh look would give, and memory stays true. -/
theorem kept_is_fresh {Question Answer : Type} [DecidableEq Question] (look : Question → Answer)
    (kept : Kept Question Answer) (question : Question) (h : True_ look kept) :
    (ask look kept question).1 = look question ∧ True_ look (ask look kept question).2 := by
  unfold ask
  split
  · next one found =>
    have named : one.1 = question := by simpa using List.find?_some found
    exact ⟨named ▸ h one (List.mem_of_find?_eq_some found), h⟩
  · refine ⟨rfl, fun one inside => ?_⟩
    rcases List.mem_cons.mp inside with rfl | old
    · rfl
    · exact h one old

end Contact

#print axioms Contact.strays_bound
#print axioms Contact.walk_misses_nothing
#print axioms Contact.walk_stays_inside
#print axioms Contact.sweep_misses_no_pair
#print axioms Contact.one_root_is_one_body
#print axioms Contact.forgetting_is_harmless
#print axioms Contact.kept_is_fresh
#print axioms Contact.Chain.trans
#print axioms Contact.Chain.symm
#print axioms Contact.Chain.more
