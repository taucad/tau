/-!
# When the result of a test stands

A model gives every key a value: the shape of a part, how one part lies to another, a material, a load. A test reads some of
the keys, and what it answers depends on nothing else. The record holds results with the values that were read. Nothing in it
is ever marked as out of date: a result stands for a model that has the same values at the keys of its test.

Keys, values and tests are of any number. In the app a value is a name of 16 bytes made from its content, and it is assumed
that two different contents never have the same one.
-/
namespace Checklist

variable {Key Val Test : Type}

abbrev Model (Key Val : Type) := Key → Val

/-- What the app can test. `answer` is what a whole run gives: `true` when the limit is kept with the error counted in. That
an answer gets only the values at the keys that are listed is what the names of the app have to see to. -/
structure Tests (Key Val Test : Type) where
  reads : Test → List Key
  answer : Test → List Val → Bool

/-- What a test reads of a model, which is its name there. -/
def read (T : Tests Key Val Test) (m : Model Key Val) (t : Test) : List Val := (T.reads t).map m

/-- What a run from nothing would say now. -/
def truth (T : Tests Key Val Test) (m : Model Key Val) (t : Test) : Bool := T.answer t (read T m t)

structure Result (Val Test : Type) where
  test : Test
  was : List Val
  passed : Bool

/-- Only whole runs write a result. -/
def Honest (T : Tests Key Val Test) (kept : List (Result Val Test)) : Prop :=
  ∀ r ∈ kept, r.passed = T.answer r.test r.was

/-- This result is of what the model holds now. -/
def Stands (T : Tests Key Val Test) (kept : List (Result Val Test)) (m : Model Key Val) (t : Test) (passed : Bool) : Prop :=
  ∃ r ∈ kept, r.test = t ∧ r.was = read T m t ∧ r.passed = passed

/-- Nothing that is kept stands, so it has to run. -/
def Due (T : Tests Key Val Test) (kept : List (Result Val Test)) (m : Model Key Val) (t : Test) : Prop :=
  ∀ passed, ¬ Stands T kept m t passed

/-! ## A result that stands is true -/

/-- What is shown is what a run from nothing would say of the model as it is now. -/
theorem stands_true (T : Tests Key Val Test) {kept : List (Result Val Test)} (h : Honest T kept) {m : Model Key Val}
    {t : Test} {passed : Bool} (s : Stands T kept m t passed) : passed = truth T m t := by
  obtain ⟨r, hr, rfl, hw, rfl⟩ := s
  rw [h r hr, hw]; rfl

/-- So a test never passes and fails at once. -/
theorem stands_once (T : Tests Key Val Test) {kept : List (Result Val Test)} (h : Honest T kept) {m : Model Key Val}
    {t : Test} {a b : Bool} (ha : Stands T kept m t a) (hb : Stands T kept m t b) : a = b :=
  (stands_true T h ha).trans (stands_true T h hb).symm

/-- Results may be thrown away at any time. What is left is as true as before. -/
theorem forget (T : Tests Key Val Test) {kept fewer : List (Result Val Test)} (h : Honest T kept)
    (sub : ∀ r ∈ fewer, r ∈ kept) : Honest T fewer :=
  fun r hr => h r (sub r hr)

/-! ## A change leaves alone what does not read it -/

theorem read_same (T : Tests Key Val Test) {m n : Model Key Val} {t : Test} (same : ∀ k ∈ T.reads t, m k = n k) :
    read T m t = read T n t :=
  List.map_congr_left same

theorem same_of_read (T : Tests Key Val Test) {m n : Model Key Val} {t : Test} (h : read T m t = read T n t) :
    ∀ k ∈ T.reads t, m k = n k :=
  List.map_inj_left.mp h

/-- Whatever else changed, and however much of it: a test whose keys have the values they had keeps its result. -/
theorem untouched (T : Tests Key Val Test) (kept : List (Result Val Test)) {m n : Model Key Val} {t : Test}
    (same : ∀ k ∈ T.reads t, m k = n k) (passed : Bool) : Stands T kept m t passed ↔ Stands T kept n t passed := by
  unfold Stands
  rw [read_same T same]

/-- A test that had a result and is due after a change reads something that changed. So nothing runs without a reason, and
the reason can be named. -/
theorem due_has_reason (T : Tests Key Val Test) {kept : List (Result Val Test)} {before after : Model Key Val} {t : Test}
    {passed : Bool} (had : Stands T kept before t passed) (due : Due T kept after t) :
    ∃ k ∈ T.reads t, before k ≠ after k := by
  refine Classical.byContradiction fun none => due passed ?_
  refine (untouched T kept (fun k hk => ?_) passed).mp had
  exact Classical.byContradiction fun ne => none ⟨k, hk, ne⟩

/-- The other way round, a result of the model before is never taken for one of the model after when anything that the test
reads has changed. -/
theorem changed_is_seen (T : Tests Key Val Test) {before after : Model Key Val} {t : Test} {k : Key} (hk : k ∈ T.reads t)
    (ne : before k ≠ after k) : read T before t ≠ read T after t :=
  fun h => ne (same_of_read T h k hk)

/-! ## Nothing is worked out twice -/

section Runs
variable [DecidableEq Val] [DecidableEq Test]

/-- Whether a result of this question is kept. -/
def isKept (kept : List (Result Val Test)) (t : Test) (was : List Val) : Bool :=
  kept.any fun r => decide (r.test = t ∧ r.was = was)

/-- Asks one test of one model: runs it only when no kept result stands. -/
def ask (T : Tests Key Val Test) (kept : List (Result Val Test)) (m : Model Key Val) (t : Test) : List (Result Val Test) :=
  if isKept kept t (read T m t) then kept else ⟨t, read T m t, truth T m t⟩ :: kept

/-- Any history: tests asked of models, in any order, with any changes between them. The record grows by one with each run
and by nothing else. -/
def after (T : Tests Key Val Test) (kept : List (Result Val Test)) : List (Model Key Val × Test) → List (Result Val Test)
  | [] => kept
  | (m, t) :: rest => after T (ask T kept m t) rest

def question (r : Result Val Test) : Test × List Val := (r.test, r.was)

theorem isKept_iff (kept : List (Result Val Test)) (t : Test) (was : List Val) :
    isKept kept t was = true ↔ (t, was) ∈ kept.map question := by
  simp only [isKept, List.any_eq_true, decide_eq_true_eq, List.mem_map, question, Prod.mk.injEq]

theorem ask_honest (T : Tests Key Val Test) {kept : List (Result Val Test)} (h : Honest T kept) (m : Model Key Val)
    (t : Test) : Honest T (ask T kept m t) := by
  unfold ask
  split
  · exact h
  · intro r hr
    rcases List.mem_cons.mp hr with rfl | hr
    · rfl
    · exact h r hr

/-- A test that was asked has a result that stands, and it is the true one. -/
theorem asked_stands (T : Tests Key Val Test) {kept : List (Result Val Test)} (h : Honest T kept) (m : Model Key Val)
    (t : Test) : Stands T (ask T kept m t) m t (truth T m t) := by
  unfold ask
  split
  · rename_i is
    simp only [isKept, List.any_eq_true, decide_eq_true_eq] at is
    obtain ⟨r, hr, ht, hw⟩ := is
    refine ⟨r, hr, ht, hw, ?_⟩
    rw [h r hr, ht, hw]; rfl
  · exact ⟨_, List.mem_cons_self, rfl, rfl, rfl⟩

theorem ask_once (T : Tests Key Val Test) {kept : List (Result Val Test)} (h : (kept.map question).Nodup)
    (m : Model Key Val) (t : Test) : ((ask T kept m t).map question).Nodup := by
  unfold ask
  split
  · exact h
  · rename_i no
    rw [isKept_iff] at no
    exact List.nodup_cons.mpr ⟨no, h⟩

/-- **Never twice.** In no history is the same question worked out a second time, as long as its result is kept. -/
theorem never_twice (T : Tests Key Val Test) (history : List (Model Key Val × Test)) :
    ∀ {kept : List (Result Val Test)}, (kept.map question).Nodup → ((after T kept history).map question).Nodup := by
  induction history with
  | nil => exact id
  | cons one rest ih => exact fun h => ih (ask_once T h one.1 one.2)

theorem after_honest (T : Tests Key Val Test) (history : List (Model Key Val × Test)) :
    ∀ {kept : List (Result Val Test)}, Honest T kept → Honest T (after T kept history) := by
  induction history with
  | nil => exact id
  | cons one rest ih => exact fun h => ih (ask_honest T h one.1 one.2)

theorem ask_keeps (T : Tests Key Val Test) (kept : List (Result Val Test)) (m : Model Key Val) (t : Test) :
    ∀ r ∈ kept, r ∈ ask T kept m t := by
  intro r hr
  unfold ask
  split
  · exact hr
  · exact List.mem_cons_of_mem _ hr

theorem after_keeps (T : Tests Key Val Test) (history : List (Model Key Val × Test)) :
    ∀ (kept : List (Result Val Test)), ∀ r ∈ kept, r ∈ after T kept history := by
  induction history with
  | nil => exact fun _ _ hr => hr
  | cons one rest ih => exact fun kept r hr => ih _ r (ask_keeps T kept one.1 one.2 r hr)

/-- **Undo is free.** Whatever was changed and tested in between, a model that reads as it did has its results. -/
theorem undo_free (T : Tests Key Val Test) {kept : List (Result Val Test)} {before again : Model Key Val} {t : Test}
    {passed : Bool} (had : Stands T kept before t passed) (between : List (Model Key Val × Test))
    (back : ∀ k ∈ T.reads t, before k = again k) : Stands T (after T kept between) again t passed := by
  obtain ⟨r, hr, ht, hw, hp⟩ := (untouched T kept back passed).mp had
  exact ⟨r, after_keeps T between kept r hr, ht, hw, hp⟩
end Runs

/-! ## Working out and judging apart -/

/-- Numbers are worked out from some keys and judged with others. A change that leaves the first alone, such as another limit,
gives the same numbers, so only the comparison is made again. -/
theorem limit_needs_no_run {Num : Type} (work : List Val → Num) (workKeys : List Key) {before after : Model Key Val}
    (same : ∀ k ∈ workKeys, before k = after k) : work (workKeys.map before) = work (workKeys.map after) := by
  rw [List.map_congr_left same]

/-! ## Complete -/

/-- `needed` is worked out from the model itself, so it can grow with a change. -/
def Complete (T : Tests Key Val Test) (kept : List (Result Val Test)) (needed : Model Key Val → List Test)
    (m : Model Key Val) : Prop :=
  needed m ≠ [] ∧ ∀ t ∈ needed m, Stands T kept m t true

/-- What is called complete passes every test it needs, run from nothing on the model as it is now. -/
theorem complete_true (T : Tests Key Val Test) {kept : List (Result Val Test)} (h : Honest T kept)
    {needed : Model Key Val → List Test} {m : Model Key Val} (c : Complete T kept needed m) :
    needed m ≠ [] ∧ ∀ t ∈ needed m, truth T m t = true :=
  ⟨c.1, fun t ht => (stands_true T h (c.2 t ht)).symm⟩

/-- **A new neighbour is seen.** When a change makes a test needed that has no result, such as the fit of two parts that did
not touch before, the model is not complete, whatever passed before. -/
theorem new_neighbour (T : Tests Key Val Test) {kept : List (Result Val Test)} {needed : Model Key Val → List Test}
    {m : Model Key Val} {t : Test} (now : t ∈ needed m) (due : Due T kept m t) : ¬ Complete T kept needed m :=
  fun c => due true (c.2 t now)

/-- A change that no needed test reads, and that makes no other test needed, leaves a complete model complete. -/
theorem stays_complete (T : Tests Key Val Test) {kept : List (Result Val Test)} {needed : Model Key Val → List Test}
    {before after : Model Key Val} (c : Complete T kept needed before) (list : needed after = needed before)
    (same : ∀ t ∈ needed before, ∀ k ∈ T.reads t, before k = after k) : Complete T kept needed after := by
  refine ⟨list ▸ c.1, fun t ht => ?_⟩
  rw [list] at ht
  exact (untouched T kept (same t ht) true).mp (c.2 t ht)

/-! ## Moved as a whole

Where parts stand is an element of a group: turns and shifts one after the other. A test of several parts reads how each lies
to the first one, and not where they stand.
-/

structure Moves (G : Type) where
  one : G
  mul : G → G → G
  inv : G → G
  assoc : ∀ a b c, mul (mul a b) c = mul a (mul b c)
  one_mul : ∀ a, mul one a = a
  inv_mul : ∀ a, mul (inv a) a = one

/-- How `b` lies to `a`. -/
def Moves.to {G : Type} (M : Moves G) (a b : G) : G := M.mul (M.inv a) b

theorem Moves.cancel {G : Type} (M : Moves G) {a b c : G} (h : M.mul a b = M.mul a c) : b = c := by
  have := congrArg (M.mul (M.inv a)) h
  rwa [← M.assoc, ← M.assoc, M.inv_mul, M.one_mul, M.one_mul] at this

theorem Moves.mul_inv {G : Type} (M : Moves G) (a : G) : M.mul a (M.inv a) = M.one := by
  apply M.cancel (a := M.inv a)
  rw [← M.assoc, M.inv_mul, M.one_mul]
  apply M.cancel (a := M.inv (M.inv a))
  rw [← M.assoc, M.inv_mul, M.one_mul]

/-- `b` stands where `a` stands, and from there as it lies to `a`. -/
theorem Moves.back {G : Type} (M : Moves G) (a b : G) : M.mul a (M.to a b) = b := by
  unfold Moves.to
  rw [← M.assoc, M.mul_inv, M.one_mul]

/-- **Moved together, they read the same.** -/
theorem moved_together {G : Type} (M : Moves G) (move a b : G) : M.to (M.mul move a) (M.mul move b) = M.to a b := by
  apply M.cancel (a := M.mul move a)
  rw [M.back, M.assoc, M.back]

/-- And only then: when one lies to the other as it did, one movement took both to where they are. So a part that moved by
itself is always seen. -/
theorem moved_apart {G : Type} (M : Moves G) {a b c d : G} (h : M.to a b = M.to c d) :
    ∃ move, c = M.mul move a ∧ d = M.mul move b := by
  refine ⟨M.mul c (M.inv a), ?_, ?_⟩
  · apply Eq.symm
    rw [M.assoc, M.inv_mul]
    apply M.cancel (a := M.inv c)
    rw [← M.assoc, M.inv_mul, M.one_mul]
  · rw [M.assoc]
    exact (h ▸ M.back c d).symm

/-! ## Only the faces of a region

A claim about a region reads the faces that reach it. A change elsewhere on the part, in any number of faces, gives it the
same list. That such a claim depends on nothing more than these faces and one point is for the geometry to show.
-/

theorem elsewhere {Face : Type} (reaches : Face → Bool) (start old new rest : List Face)
    (away : ∀ f ∈ old, reaches f = false) (gone : ∀ f ∈ new, reaches f = false) :
    (start ++ old ++ rest).filter reaches = (start ++ new ++ rest).filter reaches := by
  have h1 : old.filter reaches = [] := List.filter_eq_nil_iff.mpr (fun f hf => by simp [away f hf])
  have h2 : new.filter reaches = [] := List.filter_eq_nil_iff.mpr (fun f hf => by simp [gone f hf])
  simp only [List.filter_append, h1, h2]

/-! ## Two inputs are never written down the same

A name is made from text: each thing that a test reads is written after the one before. `Clear` says that a way of writing
can be read back whatever follows, so two inputs with the same text are the same input. What is left to assume is that the
hash gives two texts two names. In the app a number is eight bytes, and what has no fixed length comes after its length
(`Namer` in `core/src/study/keep.rs`).
-/

/-- However it goes on, what was written first can be told from the text. -/
def Clear {A B : Type} (write : A → List B) : Prop :=
  ∀ a b rest more, write a ++ rest = write b ++ more → a = b ∧ rest = more

theorem Clear.injective {A B : Type} {write : A → List B} (h : Clear write) {a b : A} (same : write a = write b) : a = b :=
  (h a b [] [] (by simp [same])).1

/-- What always takes the same room and can be told apart, such as a number in eight bytes. -/
theorem clear_fixed {A B : Type} {write : A → List B} (n : Nat) (room : ∀ a, (write a).length = n)
    (apart : ∀ a b, write a = write b → a = b) : Clear write := by
  intro a b rest more h
  have := List.append_inj h ((room a).trans (room b).symm)
  exact ⟨apart a b this.1, this.2⟩

/-- One thing after another. -/
theorem clear_both {A C B : Type} {one : A → List B} {other : C → List B} (h : Clear one) (k : Clear other) :
    Clear (fun x : A × C => one x.1 ++ other x.2) := by
  intro x y rest more same
  simp only [List.append_assoc] at same
  obtain ⟨first, then_⟩ := h _ _ _ _ same
  obtain ⟨second, last⟩ := k _ _ _ _ then_
  exact ⟨Prod.ext first second, last⟩

/-- Many things of one kind after their number, such as the bytes of a mesh, the pieces of a part or the neighbours of one. -/
theorem clear_many {A B : Type} {write : A → List B} {count : Nat → List B} (h : Clear write) (k : Clear count) :
    Clear (fun all : List A => count all.length ++ (all.map write).flatten) := by
  intro all others rest more written
  simp only [List.append_assoc] at written
  obtain ⟨long, same⟩ := k _ _ _ _ written
  clear k written
  induction all generalizing others with
  | nil =>
    cases others with
    | nil => exact ⟨rfl, by simpa using same⟩
    | cons _ _ => simp at long
  | cons one all again =>
    cases others with
    | nil => simp at long
    | cons other others =>
      simp only [List.map_cons, List.flatten_cons, List.append_assoc] at same
      obtain ⟨first, same⟩ := h _ _ _ _ same
      obtain ⟨tail, last⟩ := again others (by simpa using long) same
      exact ⟨by rw [first, tail], last⟩

/-- A run is given an input, names it once more and keeps its answer only under that name. Then an answer that is found by the
name of what the model holds now is what a run would give now, whatever was handed to the run that wrote it. `hash` gives two
texts two names, which is assumed. -/
theorem kept_under_its_own_name {Input B Name Answer : Type} {write : Input → List B} (h : Clear write) (hash : List B → Name)
    (no_clash : ∀ a b, hash a = hash b → a = b) (run : Input → Answer) {given now : Input} {name : Name}
    (checked : hash (write given) = name) (found : hash (write now) = name) : run given = run now := by
  rw [h.injective (no_clash _ _ (checked.trans found.symm))]

end Checklist

#print axioms Checklist.stands_true
#print axioms Checklist.stands_once
#print axioms Checklist.forget
#print axioms Checklist.read_same
#print axioms Checklist.same_of_read
#print axioms Checklist.untouched
#print axioms Checklist.due_has_reason
#print axioms Checklist.changed_is_seen
#print axioms Checklist.isKept_iff
#print axioms Checklist.ask_honest
#print axioms Checklist.asked_stands
#print axioms Checklist.ask_once
#print axioms Checklist.never_twice
#print axioms Checklist.after_honest
#print axioms Checklist.ask_keeps
#print axioms Checklist.after_keeps
#print axioms Checklist.undo_free
#print axioms Checklist.limit_needs_no_run
#print axioms Checklist.complete_true
#print axioms Checklist.new_neighbour
#print axioms Checklist.stays_complete
#print axioms Checklist.Moves.cancel
#print axioms Checklist.Moves.mul_inv
#print axioms Checklist.Moves.back
#print axioms Checklist.moved_together
#print axioms Checklist.moved_apart
#print axioms Checklist.elsewhere
#print axioms Checklist.Clear.injective
#print axioms Checklist.clear_fixed
#print axioms Checklist.clear_both
#print axioms Checklist.clear_many
#print axioms Checklist.kept_under_its_own_name
