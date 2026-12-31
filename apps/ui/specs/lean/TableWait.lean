/-!
TableWait — how long a parameter drag waits for the panes' BRep tables (`apps/ui/app/utils/table-wait.ts`).

The next sample of a drag that runs the kernel waits while a pane has yet to show the table of the last one, for at most
`limit`. Once one wait of a gesture has run out, the rest of that gesture waits no more: a table that is slower than the
limit would otherwise cost every sample the whole of it.

One gesture is a list of events. `frame now owed` is an animation frame with a sample in hand and no load running: `owed`
says that the sample runs the kernel and that some pane owes a table. `load` is a frame while the kernel works, which is
no part of a wait. A gesture begins at `idle`. Times are whole milliseconds here; the TypeScript only subtracts and
compares them. It is checked against this model through the goldens `TableWaitOracle.lean` writes
(`table-wait.differential.test.ts`). That `owed` is told rightly is the caller's part and not modelled.
-/
namespace TableWait

inductive Wait where
  | idle
  | since (start : Nat)
  | over
  deriving DecidableEq, Repr

inductive Event where
  | load
  | frame (now : Nat) (owed : Bool)
  deriving DecidableEq, Repr

/-- The wait after a frame, and whether the sample is held. -/
def onFrame (limit : Nat) (w : Wait) (now : Nat) (owed : Bool) : Wait × Bool :=
  match w with
  | .over => (.over, false)
  | .idle => if owed then (if 0 < limit then (.since now, true) else (.over, false)) else (.idle, false)
  | .since start =>
    if owed then (if now - start < limit then (.since start, true) else (.over, false)) else (.idle, false)

/-- The wait after a load: the next one starts anew, unless the gesture has given up. -/
def onLoad : Wait → Wait
  | .over => .over
  | _ => .idle

/-- One event: the wait after it, and whether it held a sample for a table. -/
def step (limit : Nat) (w : Wait) : Event → Wait × Bool
  | .load => (onLoad w, false)
  | .frame now owed => onFrame limit w now owed

/-- What each event of a gesture held. -/
def helds (limit : Nat) (w : Wait) : List Event → List Bool
  | [] => []
  | e :: es => (step limit w e).2 :: helds limit (step limit w e).1 es

/-- The wait after some events. -/
def after (limit : Nat) (w : Wait) (es : List Event) : Wait :=
  es.foldl (fun w e => (step limit w e).1) w

theorem over_step (limit : Nat) (e : Event) : step limit .over e = (.over, false) := by
  cases e <;> rfl

/-- Once a wait has run out, nothing in the rest of the gesture is held, whatever comes. -/
theorem over_holds_nothing (limit : Nat) (es : List Event) : ∀ b ∈ helds limit .over es, b = false := by
  induction es with
  | nil => simp [helds]
  | cons e es ih =>
    intro b hb
    simp only [helds, over_step, List.mem_cons] at hb
    cases hb with
    | inl h => exact h
    | inr h => exact ih b h

/-- The gesture never takes the wait up again. -/
theorem over_stays (limit : Nat) (es : List Event) : after limit .over es = .over := by
  induction es with
  | nil => rfl
  | cons e es ih => simpa [after, over_step] using ih

/-- A sample no table is owed for is never held: a drag beside meshes alone, or one that a program draws. -/
theorem unowed_not_held (limit : Nat) (w : Wait) (now : Nat) : (onFrame limit w now false).2 = false := by
  cases w <;> simp [onFrame]

/-- A wait that began at `start` holds only within the limit. -/
theorem held_within_limit (limit start now : Nat) (owed : Bool) (h : (onFrame limit (.since start) now owed).2 = true) :
    now - start < limit := by
  cases owed <;> simp only [onFrame] at h
  · simp at h
  · by_cases hl : now - start < limit
    · exact hl
    · simp [hl] at h

/-- A held sample keeps the start of its wait, so frames in between cannot make it longer. -/
theorem held_keeps_start (limit start now : Nat) (owed : Bool)
    (h : (onFrame limit (.since start) now owed).2 = true) : (onFrame limit (.since start) now owed).1 = .since start := by
  cases owed <;> simp only [onFrame] at h ⊢
  · simp at h
  · by_cases hl : now - start < limit
    · simp [hl]
    · simp [hl] at h

/-- The first frame at or past the limit lets the sample go, and ends the waits of the gesture. -/
theorem runs_out (limit start now : Nat) (h : start + limit ≤ now) :
    onFrame limit (.since start) now true = (.over, false) := by
  have hl : ¬ now - start < limit := by omega
  simp [onFrame, hl]

/-- A table that comes in time holds nothing back and leaves the next sample a whole wait of its own. -/
theorem in_time_starts_anew (limit start now : Nat) : onFrame limit (.since start) now false = (.idle, false) := by
  simp [onFrame]

/-- The gesture gives up only where a wait has run out. -/
theorem over_only_when_run_out (limit start now : Nat) (owed : Bool)
    (h : (onFrame limit (.since start) now owed).1 = .over) : owed = true ∧ limit ≤ now - start := by
  cases owed <;> simp only [onFrame] at h
  · simp at h
  · by_cases hl : now - start < limit
    · simp [hl] at h
    · exact ⟨rfl, Nat.le_of_not_lt hl⟩

/-- As built in #4065: a wait that has run out is forgotten with the send, so the next sample waits all over again. -/
def stepBefore (limit : Nat) (w : Wait) (e : Event) : Wait × Bool :=
  match step limit w e with
  | (.over, held) => (.idle, held)
  | next => next

def heldsBefore (limit : Nat) (w : Wait) : List Event → List Bool
  | [] => []
  | e :: es => (stepBefore limit w e).2 :: heldsBefore limit (stepBefore limit w e).1 es

/-- A pane whose table never comes, for two samples: the frames of one wait, the load, and the frames of the next. -/
def slowTable : List Event := [.frame 0 true, .frame 2000 true, .load, .frame 2080 true, .frame 4080 true]

/-- The counterexample: the second sample was held as well. -/
theorem before_waits_again : heldsBefore 2000 .idle slowTable = [true, false, false, true, false] := by
  decide

theorem now_waits_once : helds 2000 .idle slowTable = [true, false, false, false, false] := by
  decide

end TableWait

#print axioms TableWait.over_step
#print axioms TableWait.over_holds_nothing
#print axioms TableWait.over_stays
#print axioms TableWait.unowed_not_held
#print axioms TableWait.held_within_limit
#print axioms TableWait.held_keeps_start
#print axioms TableWait.runs_out
#print axioms TableWait.in_time_starts_anew
#print axioms TableWait.over_only_when_run_out
#print axioms TableWait.before_waits_again
#print axioms TableWait.now_waits_once
