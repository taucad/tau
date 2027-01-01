/-!
# Boards to buy for the pieces that are sawn from them

What is sold by its length, timber and bars and tubes, is bought in whole lengths and sawn. The app saws the longest
piece first, each from the first board with room for it, and a cut takes its width between two pieces (D1004). This
file has that for any number of pieces of any length.

A board is the list of the pieces sawn from it, in their order. `most` is the longest length that is sold, with
what a piece may be off (`TIMBER_SLACK`) added by whoever calls.

**The meaning** of "what is gone of a board" is the lengths of its pieces and one cut between each two
(`usedOf_meaning`). The program keeps one number for a board and adds to it, as `Sawn::with` of the app does.

**Proved**: no board is longer than what is sold, and none is empty (`saw_boards_hold`). Every piece is on a board
or is named as one that no board gives, each once (`saw_nothing_lost`). Only a piece that is longer than any board is
left (`saw_left_too_long`), so when every piece fits, none is (`saw_all_when_fit`). Each board is then bought in the
shortest length that holds it, which there always is (`buy_holds`, `buy_always`). So the list never says too few
boards. It may say more than the fewest: that is not claimed.
-/
namespace Say

/-- What is gone of a board after one more piece: the cut before it, unless it is the first, and the piece. -/
def sawOne (kerf used piece : Nat) : Nat := (if used = 0 then 0 else used + kerf) + piece

/-- What is gone of a board that these pieces were sawn from. -/
def usedOf (kerf : Nat) (board : List Nat) : Nat := board.foldl (sawOne kerf) 0

/-- A piece goes onto the first board that has room for it, or onto a new one. -/
def put (kerf most piece : Nat) : List (List Nat) → List (List Nat)
  | [] => [[piece]]
  | board :: rest =>
    if sawOne kerf (usedOf kerf board) piece ≤ most then (board ++ [piece]) :: rest
    else board :: put kerf most piece rest

/-- One more piece: onto the boards, or among those that no board gives. -/
def sawStep (kerf most : Nat) (state : List (List Nat) × List Nat) (piece : Nat) : List (List Nat) × List Nat :=
  if piece ≤ most then (put kerf most piece state.1, state.2) else (state.1, state.2 ++ [piece])

/-- The boards for all pieces, and the pieces that are longer than any board. -/
def saw (kerf most : Nat) (pieces : List Nat) : List (List Nat) × List Nat :=
  pieces.foldl (sawStep kerf most) ([], [])

/-- The shortest length sold that holds what is gone of a board. The lengths are given the shortest first. -/
def lengthToBuy (lengths : List Nat) (used : Nat) : Option Nat := lengths.find? fun length => decide (used ≤ length)

/-! ## What is gone of a board -/

theorem foldl_sawOne (kerf : Nat) (board : List Nat) (used : Nat) (hu : 0 < used) (hp : ∀ p ∈ board, 0 < p) :
    board.foldl (sawOne kerf) used = used + board.sum + kerf * board.length := by
  induction board generalizing used with
  | nil => simp
  | cons p rest ih =>
    have h1 : sawOne kerf used p = used + kerf + p := by simp [sawOne]; omega
    have h2 : 0 < sawOne kerf used p := by omega
    rw [List.foldl_cons, ih _ h2 (fun q hq => hp q (List.mem_cons_of_mem _ hq)), h1]
    simp only [List.sum_cons, List.length_cons, Nat.mul_succ]
    omega

/-- **What is gone of a board is its pieces and one cut between each two.** -/
theorem usedOf_meaning (kerf : Nat) (board : List Nat) (hp : ∀ p ∈ board, 0 < p) :
    usedOf kerf board = board.sum + kerf * (board.length - 1) := by
  cases board with
  | nil => simp [usedOf]
  | cons p rest =>
    have h0 : 0 < p := hp p List.mem_cons_self
    have h1 : sawOne kerf 0 p = p := by simp [sawOne]
    unfold usedOf
    rw [List.foldl_cons, h1, foldl_sawOne kerf rest p h0 (fun q hq => hp q (List.mem_cons_of_mem _ hq))]
    simp

theorem usedOf_append (kerf : Nat) (board : List Nat) (piece : Nat) :
    usedOf kerf (board ++ [piece]) = sawOne kerf (usedOf kerf board) piece := by
  simp [usedOf, List.foldl_append]

/-! ## The boards hold what is sawn from them -/

def Sound (kerf most : Nat) (boards : List (List Nat)) : Prop := ∀ b ∈ boards, usedOf kerf b ≤ most ∧ b ≠ []

theorem put_sound (kerf most piece : Nat) (boards : List (List Nat)) (hp : piece ≤ most)
    (h : Sound kerf most boards) : Sound kerf most (put kerf most piece boards) := by
  induction boards with
  | nil =>
    intro b hb
    simp only [put, List.mem_singleton] at hb
    subst hb
    simp [usedOf, sawOne, hp]
  | cons board rest ih =>
    have hrest : Sound kerf most rest := fun b hb => h b (List.mem_cons_of_mem _ hb)
    intro b hb
    unfold put at hb
    split at hb
    · rename_i hfit
      rcases List.mem_cons.mp hb with e | hb
      · subst e
        exact ⟨by rw [usedOf_append]; exact hfit, by simp⟩
      · exact hrest b hb
    · rcases List.mem_cons.mp hb with e | hb
      · subst e; exact h _ List.mem_cons_self
      · exact ih hrest b hb

theorem foldl_sound (kerf most : Nat) (pieces : List Nat) (state : List (List Nat) × List Nat)
    (h : Sound kerf most state.1) : Sound kerf most (pieces.foldl (sawStep kerf most) state).1 := by
  induction pieces generalizing state with
  | nil => exact h
  | cons p rest ih =>
    rw [List.foldl_cons]
    apply ih
    unfold sawStep
    split
    · rename_i hp; exact put_sound kerf most p state.1 hp h
    · exact h

/-- **No board gives more than it has**, and none is bought for nothing. -/
theorem saw_boards_hold (kerf most : Nat) (pieces : List Nat) :
    ∀ b ∈ (saw kerf most pieces).1, usedOf kerf b ≤ most ∧ b ≠ [] :=
  foldl_sound kerf most pieces ([], []) (fun _ hb => by cases hb)

/-! ## No piece is lost -/

theorem put_perm (kerf most piece : Nat) (boards : List (List Nat)) :
    (put kerf most piece boards).flatten.Perm (piece :: boards.flatten) := by
  induction boards with
  | nil => simp [put]
  | cons board rest ih =>
    unfold put
    split
    · simp only [List.flatten_cons, List.append_assoc, List.singleton_append]
      exact List.perm_middle
    · simp only [List.flatten_cons]
      exact (List.Perm.append_left board ih).trans List.perm_middle

theorem foldl_perm (kerf most : Nat) (pieces : List Nat) (state : List (List Nat) × List Nat) :
    ((pieces.foldl (sawStep kerf most) state).1.flatten ++ (pieces.foldl (sawStep kerf most) state).2).Perm
      (state.1.flatten ++ state.2 ++ pieces) := by
  induction pieces generalizing state with
  | nil => simp
  | cons p rest ih =>
    rw [List.foldl_cons]
    refine (ih _).trans ?_
    unfold sawStep
    split
    · simp only [List.append_assoc]
      have h1 := put_perm kerf most p state.1
      have h2 : (state.1.flatten ++ (state.2 ++ p :: rest)).Perm (p :: (state.1.flatten ++ (state.2 ++ rest))) := by
        rw [← List.append_assoc, ← List.append_assoc]
        exact List.perm_middle
      exact (List.Perm.append_right _ h1).trans h2.symm
    · simp

/-- **Every piece is on a board, or is named as one that no board gives. Each is there once.** -/
theorem saw_nothing_lost (kerf most : Nat) (pieces : List Nat) :
    ((saw kerf most pieces).1.flatten ++ (saw kerf most pieces).2).Perm pieces := by
  have := foldl_perm kerf most pieces ([], [])
  simpa [saw] using this

theorem foldl_left (kerf most : Nat) (pieces : List Nat) (state : List (List Nat) × List Nat)
    (h : ∀ p ∈ state.2, most < p) : ∀ p ∈ (pieces.foldl (sawStep kerf most) state).2, most < p := by
  induction pieces generalizing state with
  | nil => exact h
  | cons q rest ih =>
    rw [List.foldl_cons]
    apply ih
    unfold sawStep
    split
    · exact h
    · intro p hp
      rcases List.mem_append.mp hp with hp | hp
      · exact h p hp
      · simp only [List.mem_singleton] at hp; omega

/-- **Only a piece that is longer than any board is left.** -/
theorem saw_left_too_long (kerf most : Nat) (pieces : List Nat) : ∀ p ∈ (saw kerf most pieces).2, most < p :=
  foldl_left kerf most pieces ([], []) (fun _ hp => by cases hp)

/-- **When every piece fits a board, all are sawn.** -/
theorem saw_all_when_fit (kerf most : Nat) (pieces : List Nat) (h : ∀ p ∈ pieces, p ≤ most) :
    (saw kerf most pieces).2 = [] ∧ (saw kerf most pieces).1.flatten.Perm pieces := by
  have hleft : (saw kerf most pieces).2 = [] := by
    cases hl : (saw kerf most pieces).2 with
    | nil => rfl
    | cons p rest =>
      have hp : p ∈ (saw kerf most pieces).2 := by rw [hl]; exact List.mem_cons_self
      have h1 := saw_left_too_long kerf most pieces p hp
      have h2 : p ∈ pieces := (saw_nothing_lost kerf most pieces).mem_iff.mp (List.mem_append_right _ hp)
      have h3 := h p h2
      omega
  refine ⟨hleft, ?_⟩
  have := saw_nothing_lost kerf most pieces
  rw [hleft, List.append_nil] at this
  exact this

/-! ## Each board is bought in a length that holds it -/

theorem buy_holds (lengths : List Nat) (used length : Nat) (h : lengthToBuy lengths used = some length) :
    used ≤ length ∧ length ∈ lengths := by
  unfold lengthToBuy at h
  exact ⟨by simpa using List.find?_some h, List.mem_of_find?_eq_some h⟩

/-- A board that is no longer than the longest length sold is bought in some length. -/
theorem buy_always (lengths : List Nat) (used most : Nat) (hm : most ∈ lengths) (hu : used ≤ most) :
    ∃ length, lengthToBuy lengths used = some length := by
  cases h : lengthToBuy lengths used with
  | some length => exact ⟨length, rfl⟩
  | none =>
    unfold lengthToBuy at h
    have := List.find?_eq_none.mp h most hm
    simp at this
    omega

/-- **Every board of the list is bought in a length that is sold and holds it.** -/
theorem every_board_is_bought (kerf most : Nat) (lengths pieces : List Nat) (hm : most ∈ lengths) :
    ∀ b ∈ (saw kerf most pieces).1, ∃ length, lengthToBuy lengths (usedOf kerf b) = some length ∧
      usedOf kerf b ≤ length ∧ length ∈ lengths := by
  intro b hb
  obtain ⟨length, hl⟩ := buy_always lengths (usedOf kerf b) most hm (saw_boards_hold kerf most pieces b hb).1
  exact ⟨length, hl, buy_holds lengths _ _ hl⟩

/-! ## Worked lines, and what a wrong rule would do -/

/-- Two rafters of 1200 and a post of 900 from boards of 2400 with a cut of 3: the second rafter does not go beside the
first, because the cut between them makes 2403, and the post goes beside the first. -/
theorem coop_boards : saw 3 2400 [1200, 1200, 900] = ([[1200, 900], [1200]], []) := by decide

/-- A piece that is longer than any board is not dropped: it is named. -/
theorem too_long_is_named : saw 3 2400 [3000, 1200] = ([[1200]], [3000]) := by decide

/-- **A mistake that must show**: without the cut, two rafters of 1200 would be said to come from one board of 2400,
which is one board too few. -/
theorem no_kerf_says_too_few : (saw 0 2400 [1200, 1200]).1.length = 1 ∧ (saw 3 2400 [1200, 1200]).1.length = 2 := by
  decide

#print axioms Say.foldl_sawOne
#print axioms Say.usedOf_meaning
#print axioms Say.usedOf_append
#print axioms Say.put_sound
#print axioms Say.foldl_sound
#print axioms Say.saw_boards_hold
#print axioms Say.put_perm
#print axioms Say.foldl_perm
#print axioms Say.saw_nothing_lost
#print axioms Say.foldl_left
#print axioms Say.saw_left_too_long
#print axioms Say.saw_all_when_fit
#print axioms Say.buy_holds
#print axioms Say.buy_always
#print axioms Say.every_board_is_bought
#print axioms Say.coop_boards
#print axioms Say.too_long_is_named
#print axioms Say.no_kerf_says_too_few

end Say
