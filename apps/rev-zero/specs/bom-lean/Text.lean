/-!
# Names of several texts

The name of an item is its part and its values, and the name of a line of stock its material, form and section. They
are written one after the other with `|` between, and each text is written so that it holds no `|` itself: `|` as
`%7C` and `%` as `%25`. Texts are lists of bytes of any length.

**Proved**: a text that is written reads back as itself (`read_written`), so no two texts are written alike
(`written_apart`). What is written holds no `|` (`written_has_no_bar`). So no two lists of texts make the same name
(`names_apart`): `#8-32`, `a|b` and `100%` are all safe in a value. `core/proofs/src/bom_name.rs` shows the same for
`bom_escaped` and `bom_unescaped`, to four bytes.
-/
namespace Say

/-- `|`. -/
def bar : Nat := 124
/-- `%`. -/
def mark : Nat := 37

/-- `bom_escaped` of the app. -/
def written : List Nat → List Nat
  | [] => []
  | c :: cs => if c = bar then mark :: 55 :: 67 :: written cs else if c = mark then mark :: 50 :: 53 :: written cs else c :: written cs

/-- `bom_unescaped` of the app. The first number is only there to show that it ends. -/
def readN : Nat → List Nat → Option (List Nat)
  | _, [] => some []
  | 0, _ => none
  | n + 1, c :: cs =>
    if c = bar then none
    else if c = mark then
      match cs with
      | a :: b :: rest =>
        if a = 55 ∧ b = 67 then (readN n rest).map (bar :: ·)
        else if a = 50 ∧ b = 53 then (readN n rest).map (mark :: ·)
        else none
      | _ => none
    else (readN n cs).map (c :: ·)

def read (s : List Nat) : Option (List Nat) := readN s.length s

theorem readN_written (s : List Nat) (n : Nat) (h : (written s).length ≤ n) : readN n (written s) = some s := by
  induction s generalizing n with
  | nil => cases n <;> simp [written, readN]
  | cons c cs ih =>
    unfold written at h ⊢
    by_cases hb : c = bar
    · simp only [hb, ite_true] at h ⊢
      cases n with
      | zero => simp at h
      | succ n =>
        have : (written cs).length ≤ n := by simp at h; omega
        simp [readN, bar, mark, ih n this]
    · by_cases hm : c = mark
      · simp only [hb, hm, ite_true, ite_false] at h ⊢
        have hmb : mark ≠ bar := by decide
        simp only [hmb, ite_false] at h ⊢
        cases n with
        | zero => simp at h
        | succ n =>
          have : (written cs).length ≤ n := by simp at h; omega
          simp [readN, bar, mark, ih n this]
      · simp only [hb, hm, ite_false] at h ⊢
        cases n with
        | zero => simp at h
        | succ n =>
          have : (written cs).length ≤ n := by simp at h; omega
          simp [readN, hb, hm, ih n this]

/-- **A text that is written reads back as itself.** -/
theorem read_written (s : List Nat) : read (written s) = some s := readN_written s _ (Nat.le_refl _)

/-- **No two texts are written alike.** -/
theorem written_apart (a b : List Nat) (h : written a = written b) : a = b := by
  have ha := read_written a
  rw [h, read_written b] at ha
  exact (Option.some.inj ha).symm

/-- **What is written holds nothing that stands between two texts.** -/
theorem written_has_no_bar (s : List Nat) : bar ∉ written s := by
  induction s with
  | nil => simp [written]
  | cons c cs ih =>
    unfold written
    by_cases hb : c = bar
    · simp only [hb, ite_true]
      simp [bar, mark] at ih ⊢
      exact ih
    · by_cases hm : c = mark
      · have hmb : mark ≠ bar := by decide
        simp only [hm, hmb, ite_true, ite_false]
        simp [bar, mark] at ih ⊢
        exact ih
      · simp only [hb, hm, ite_false]
        intro h
        cases List.mem_cons.mp h with
        | inl e => exact hb e.symm
        | inr m => exact ih m

/-- A name of several texts: the first, and then each with a `|` before it. -/
def name (first : List Nat) : List (List Nat) → List Nat
  | [] => written first
  | t :: rest => written first ++ bar :: name t rest

theorem split_at_bar (a b r r' : List Nat) (ha : bar ∉ a) (hb : bar ∉ b) (h : a ++ bar :: r = b ++ bar :: r') :
    a = b ∧ r = r' := by
  induction a generalizing b with
  | nil =>
    cases b with
    | nil => simpa using h
    | cons y ys =>
      simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
      exact absurd (by rw [← h.1]; simp) hb
  | cons x xs ih =>
    cases b with
    | nil =>
      simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
      exact absurd (by rw [h.1]; simp) ha
    | cons y ys =>
      simp only [List.cons_append, List.cons.injEq] at h
      have := ih ys (fun m => ha (List.mem_cons_of_mem _ m)) (fun m => hb (List.mem_cons_of_mem _ m)) h.2
      exact ⟨by rw [h.1, this.1], this.2⟩

theorem no_bar_no_split (a b r : List Nat) (ha : bar ∉ a) (h : a = b ++ bar :: r) : False := by
  apply ha
  rw [h]
  simp

/-- **No two lists of texts make the same name.** -/
theorem names_apart (a b : List Nat) (as bs : List (List Nat)) (h : name a as = name b bs) : a = b ∧ as = bs := by
  induction as generalizing a b bs with
  | nil =>
    cases bs with
    | nil => exact ⟨written_apart a b h, rfl⟩
    | cons t rest => exact (no_bar_no_split _ _ _ (written_has_no_bar a) h).elim
  | cons t rest ih =>
    cases bs with
    | nil => exact (no_bar_no_split _ _ _ (written_has_no_bar b) h.symm).elim
    | cons u more =>
      have := split_at_bar _ _ _ _ (written_has_no_bar a) (written_has_no_bar b) h
      have rest' := ih t u more this.2
      exact ⟨written_apart a b this.1, by rw [rest'.1, rest'.2]⟩

#print axioms Say.readN_written
#print axioms Say.read_written
#print axioms Say.written_apart
#print axioms Say.written_has_no_bar
#print axioms Say.split_at_bar
#print axioms Say.no_bar_no_split
#print axioms Say.names_apart

end Say
