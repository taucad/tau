/-!
# A run of the tree of agents comes to rest

`core/src/protocol/agents.rs` is proved by Kani one step at a time. This file proves what those
one-step results add up to over a whole run, for any machine that has them. It knows nothing of
agents: the machine, its invariant and its rank are parameters, and the three facts it needs are the
ones `core/proofs/src/agents.rs` asserts in every harness (`every_step`) and in
`what_every_fitting_tree_is_like`.

Two results, both about a stretch in which no model answers and the person neither speaks nor says to
go on. The host's owed answers that are taken number at most the rank of the tree the stretch began
from. And a host that keeps answering what it owes brings every such stretch to a tree that no longer
runs: it is idle, or it is paused and says why. So nothing goes round by itself. A request has no
limit of its own: it goes on for as long as its models answer.
-/

namespace AgentRuns

/-- A machine as the proofs see it. -/
structure Machine (State Event : Type) where
  /-- `board_step`. -/
  step : State → Event → State
  /-- `board_fits`, the invariant. -/
  fits : State → Prop
  /-- The tree is `Running`: neither idle nor paused. -/
  runs : State → Prop
  /-- `is_owed`: the event is an answer the host owes this tree now, under the ticket it was asked with. -/
  owed : State → Event → Bool
  /-- Every event but a model's answer (`Reply`), what its tools ask of other agents (`Start` and
  `Message`), the person's words (`Said`) and their word to go on (`Resume`). -/
  quiet : Event → Prop
  /-- `rank`: how much is left to do before a model has to answer again. -/
  rank : State → Nat

/-- What Kani proves of one step, from any tree that fits. -/
structure OneStep {State Event : Type} (m : Machine State Event) : Prop where
  /-- "the tree still fits". -/
  keeps : ∀ s e, m.fits s → m.fits (m.step s e)
  /-- "every answer the host owes is taken, and leaves less to do unless a model gave it". -/
  lowers : ∀ s e, m.fits s → m.quiet e → m.owed s e = true → m.rank (m.step s e) < m.rank s
  /-- "a stale answer changes nothing" and "nothing but the person's words, their word to go on and
  what a model asked for leaves more to do". -/
  holds : ∀ s e, m.fits s → m.quiet e → m.rank (m.step s e) ≤ m.rank s

variable {State Event : Type}

/-- The tree after a list of events. -/
def after (m : Machine State Event) : State → List Event → State
  | s, [] => s
  | s, e :: rest => after m (m.step s e) rest

/-- The owed answers among a list of events, each judged in the tree it arrived in. -/
def answered (m : Machine State Event) : State → List Event → Nat
  | _, [] => 0
  | s, e :: rest => (if m.owed s e then 1 else 0) + answered m (m.step s e) rest

theorem fits_after (m : Machine State Event) (p : OneStep m) :
    ∀ (events : List Event) (s : State), m.fits s → m.fits (after m s events) := by
  intro events
  induction events with
  | nil => intro s h; exact h
  | cons e rest ih => intro s h; exact ih (m.step s e) (p.keeps s e h)

/-- Over any quiet run, the answers taken and what is left to do afterwards
are together no more than what was left to do at the start. -/
theorem answers_are_counted (m : Machine State Event) (p : OneStep m) :
    ∀ (events : List Event) (s : State), m.fits s → (∀ e, e ∈ events → m.quiet e) →
      answered m s events + m.rank (after m s events) ≤ m.rank s := by
  intro events
  induction events with
  | nil => intro s _ _; simp [answered, after]
  | cons e rest ih =>
    intro s h quiet
    have here : m.quiet e := quiet e (List.mem_cons_self ..)
    have later : ∀ x, x ∈ rest → m.quiet x := fun x hx => quiet x (List.mem_cons_of_mem _ hx)
    have next := ih (m.step s e) (p.keeps s e h) later
    have kept := p.holds s e h here
    simp only [answered, after]
    cases taken : m.owed s e with
    | false => simp; omega
    | true =>
      have less := p.lowers s e h here taken
      simp; omega

/-- No quiet run holds more owed answers than the rank of the tree it began from. -/
theorem answers_are_bounded (m : Machine State Event) (p : OneStep m) (events : List Event) (s : State)
    (h : m.fits s) (quiet : ∀ e, e ∈ events → m.quiet e) : answered m s events ≤ m.rank s := by
  have := answers_are_counted m p events s h quiet
  omega

/-- The tree at each moment of a run that never ends. -/
def moment (m : Machine State Event) (start : State) (events : Nat → Event) : Nat → State
  | 0 => start
  | n + 1 => m.step (moment m start events n) (events n)

theorem fits_always (m : Machine State Event) (p : OneStep m) (start : State) (events : Nat → Event)
    (h : m.fits start) : ∀ n, m.fits (moment m start events n) := by
  intro n
  induction n with
  | zero => exact h
  | succ n ih => exact p.keeps _ _ ih

theorem rank_never_grows (m : Machine State Event) (p : OneStep m) (start : State) (events : Nat → Event)
    (h : m.fits start) (quiet : ∀ n, m.quiet (events n)) :
    ∀ k n, m.rank (moment m start events (n + k)) ≤ m.rank (moment m start events n) := by
  intro k
  induction k with
  | zero => intro n; exact Nat.le_refl _
  | succ k ih =>
    intro n
    have step := p.holds _ (events (n + k)) (fits_always m p start events h (n + k)) (quiet (n + k))
    exact Nat.le_trans step (ih n)

/-- A run comes to rest. Take any run in which no model answers any more and the person neither
speaks nor says to go on, and a host that keeps its deadlines: whenever the tree runs, an answer it owes arrives at that moment or
later. Then at some moment the tree no longer runs. It is idle, or paused with its reason.

A running tree always owes someone ("a running tree always owes someone" in
`what_every_fitting_tree_is_like`), so there is always an answer to give. The promise is still
the host's to keep: an event that voids what is owed and asks again, such as a change that
landed, must not come without end. -/
theorem a_run_comes_to_rest (m : Machine State Event) (p : OneStep m) (start : State) (events : Nat → Event)
    (h : m.fits start) (quiet : ∀ n, m.quiet (events n))
    (answers : ∀ n, m.runs (moment m start events n) →
      ∃ k, m.owed (moment m start events (n + k)) (events (n + k)) = true) :
    ∃ n, ¬ m.runs (moment m start events n) := by
  apply Classical.byContradiction
  intro never
  have always : ∀ n, m.runs (moment m start events n) := by
    intro n
    apply Classical.byContradiction
    intro stopped
    exact never ⟨n, stopped⟩
  have impossible : ∀ left n, m.rank (moment m start events n) ≤ left → False := by
    intro left
    induction left with
    | zero =>
      intro n small
      obtain ⟨k, taken⟩ := answers n (always n)
      have less := p.lowers _ _ (fits_always m p start events h (n + k)) (quiet (n + k)) taken
      have kept := rank_never_grows m p start events h quiet k n
      have : m.rank (moment m start events (n + k + 1)) < m.rank (moment m start events (n + k)) := less
      omega
    | succ left ih =>
      intro n small
      obtain ⟨k, taken⟩ := answers n (always n)
      have less := p.lowers _ _ (fits_always m p start events h (n + k)) (quiet (n + k)) taken
      have kept := rank_never_grows m p start events h quiet k n
      have : m.rank (moment m start events (n + k + 1)) < m.rank (moment m start events (n + k)) := less
      exact ih (n + k + 1) (by omega)
  exact impossible (m.rank start) 0 (Nat.le_refl _)

end AgentRuns

#print axioms AgentRuns.fits_after
#print axioms AgentRuns.answers_are_counted
#print axioms AgentRuns.answers_are_bounded
#print axioms AgentRuns.fits_always
#print axioms AgentRuns.rank_never_grows
#print axioms AgentRuns.a_run_comes_to_rest
