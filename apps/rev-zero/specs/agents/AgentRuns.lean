/-!
# A run of the tree of agents comes to rest

`core/src/protocol/agents.rs` is proved by Kani one step at a time. This file proves what those
one-step results add up to over a whole run, for any machine that has them. It knows nothing of
agents: the machine, its invariant and its rank are parameters, and the three facts it needs are the
ones `core/proofs/src/agents.rs` asserts in every harness (`every_step`) and in
`what_every_fitting_tree_is_like`.

Three results, all about a stretch in which no model answers and the person neither speaks nor says to
go on. The host's owed answers that are taken number at most the rank of the tree the stretch began
from. A host that keeps answering what it owes brings every such stretch to a tree that no longer
runs: it is idle, or it is paused and says why. And the host does keep answering, because the answers
it owes are part of the machine: `core/src/protocol/due.rs` gives every owed answer a time, counts it
down with the clock, and gives the answer itself when the time is up. So the last result needs no
promise from the host, only a clock that runs. Nothing goes round by itself, and nothing waits for
ever. A request has no limit of its own: it goes on for as long as its models answer.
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

/-! ## By the clock

`a_run_comes_to_rest` takes the host's word that it answers what it owes. Below, that word is
replaced by the machine's own clock. The machine is now `due_step` of `core/src/protocol/due.rs`: the
tree with, for every seat that is owed an answer, the time left for it. One more event, `Tick`, says
how much time has passed. -/

/-- What the proofs see of the clock. -/
structure Clocked (m : Machine State Event) where
  /-- `soonest`: the least time left among the answers the host owes this tree now. -/
  left : State → Nat
  /-- The time an event says has passed: `passed` of a `Tick`, nothing for any other event. -/
  passed : Event → Nat
  /-- A quiet event that is not the person's either: every event but a model's answer, what its
  tools ask of other agents, the person's words, their word to go on, and their two settings
  (`Route`, which model, and `Confine`, only this device). -/
  calm : Event → Prop

/-- What Kani proves of one step of the machine with its clock, from any tree that fits. -/
structure ByTheClock (m : Machine State Event) (c : Clocked m) : Prop where
  /-- A calm event is a quiet one. -/
  quiet : ∀ e, c.calm e → m.quiet e
  /-- "time is never given back": while the tree runs, a calm event that leaves as much to do
  leaves no more time than there was, less the time it says has passed. So a tick that passes more
  time than is left cannot leave as much to do: the machine gives the overdue answer itself. And
  asking again, as a landed change does to a check, starts no new time. -/
  nears : ∀ s e, m.fits s → m.runs s → c.calm e → m.rank (m.step s e) = m.rank s →
    c.left (m.step s e) + c.passed e ≤ c.left s

/-- The time that passed in the `k` events from moment `n` on. -/
def elapsed {m : Machine State Event} (c : Clocked m) (events : Nat → Event) (n : Nat) : Nat → Nat
  | 0 => 0
  | k + 1 => elapsed c events n k + c.passed (events (n + k))

/-- From any moment on: the tree has come to rest, or has less to do, or the time left has gone
down by all the time that passed. -/
theorem rests_falls_or_nears (m : Machine State Event) (p : OneStep m) (c : Clocked m) (q : ByTheClock m c)
    (start : State) (events : Nat → Event) (h : m.fits start) (calm : ∀ n, c.calm (events n)) (n : Nat) :
    ∀ k, (∃ j, j ≤ k ∧ (¬ m.runs (moment m start events (n + j))
        ∨ m.rank (moment m start events (n + j)) < m.rank (moment m start events n)))
      ∨ c.left (moment m start events (n + k)) + elapsed c events n k ≤ c.left (moment m start events n) := by
  have quiet : ∀ i, m.quiet (events i) := fun i => q.quiet _ (calm i)
  intro k
  induction k with
  | zero => exact Or.inr (by simp [elapsed])
  | succ k ih =>
    cases ih with
    | inl sooner =>
      obtain ⟨j, within, what⟩ := sooner
      exact Or.inl ⟨j, Nat.le_succ_of_le within, what⟩
    | inr near =>
      cases Classical.em (m.runs (moment m start events (n + k))) with
      | inr rests => exact Or.inl ⟨k, Nat.le_succ k, Or.inl rests⟩
      | inl runs =>
        have kept := rank_never_grows m p start events h quiet k n
        have next : m.rank (moment m start events (n + k + 1)) ≤ m.rank (moment m start events (n + k)) :=
          p.holds _ (events (n + k)) (fits_always m p start events h (n + k)) (quiet (n + k))
        cases Nat.lt_or_ge (m.rank (moment m start events (n + k + 1))) (m.rank (moment m start events n)) with
        | inl fell => exact Or.inl ⟨k + 1, Nat.le_refl _, Or.inr fell⟩
        | inr same =>
          have equal : m.rank (m.step (moment m start events (n + k)) (events (n + k)))
              = m.rank (moment m start events (n + k)) := by
            have : m.rank (moment m start events (n + k + 1)) = m.rank (moment m start events (n + k)) := by omega
            exact this
          have closer : c.left (moment m start events (n + k + 1)) + c.passed (events (n + k))
              ≤ c.left (moment m start events (n + k)) :=
            q.nears _ (events (n + k)) (fits_always m p start events h (n + k)) runs (calm (n + k)) equal
          refine Or.inr ?_
          show c.left (moment m start events (n + k + 1)) + (elapsed c events n k + c.passed (events (n + k)))
            ≤ c.left (moment m start events n)
          omega

/-- Every owed answer comes in its time. Take any moment of a calm run, and let more time pass
than the tree had left for the answers it was owed. Then, at the latest when that time has passed,
the tree has come to rest or has less left to do. Nothing is assumed of the host here, and nothing
of the kernel: this is what the machine does with the ticks it is given. -/
theorem an_answer_comes_in_its_time (m : Machine State Event) (p : OneStep m) (c : Clocked m)
    (q : ByTheClock m c) (start : State) (events : Nat → Event) (h : m.fits start)
    (calm : ∀ n, c.calm (events n)) (n k : Nat)
    (late : c.left (moment m start events n) < elapsed c events n k) :
    ∃ j, j ≤ k ∧ (¬ m.runs (moment m start events (n + j))
      ∨ m.rank (moment m start events (n + j)) < m.rank (moment m start events n)) := by
  cases rests_falls_or_nears m p c q start events h calm n k with
  | inl sooner => exact sooner
  | inr near => omega

/-- A run comes to rest, by the clock. Take any run in which no model answers any more and the
person does nothing. If the clock runs, so that from every moment on any length of time passes in
the end, then at some moment the tree no longer runs. It is idle, or paused with its reason.

This is `a_run_comes_to_rest` without the host's promise. What is left to assume is the clock. -/
theorem a_run_comes_to_rest_by_the_clock (m : Machine State Event) (p : OneStep m) (c : Clocked m)
    (q : ByTheClock m c) (start : State) (events : Nat → Event) (h : m.fits start)
    (calm : ∀ n, c.calm (events n))
    (clock : ∀ n t, ∃ k, t < elapsed c events n k) :
    ∃ n, ¬ m.runs (moment m start events n) := by
  have least : ∀ bound n, m.rank (moment m start events n) ≤ bound →
      ∃ i, ¬ m.runs (moment m start events i) := by
    intro bound
    induction bound with
    | zero =>
      intro n small
      obtain ⟨k, late⟩ := clock n (c.left (moment m start events n))
      obtain ⟨j, _, what⟩ := an_answer_comes_in_its_time m p c q start events h calm n k late
      cases what with
      | inl rests => exact ⟨n + j, rests⟩
      | inr fell => omega
    | succ bound ih =>
      intro n small
      obtain ⟨k, late⟩ := clock n (c.left (moment m start events n))
      obtain ⟨j, _, what⟩ := an_answer_comes_in_its_time m p c q start events h calm n k late
      cases what with
      | inl rests => exact ⟨n + j, rests⟩
      | inr fell => exact ih (n + j) (by omega)
  exact least (m.rank start) 0 (Nat.le_refl _)

end AgentRuns

#print axioms AgentRuns.fits_after
#print axioms AgentRuns.answers_are_counted
#print axioms AgentRuns.answers_are_bounded
#print axioms AgentRuns.fits_always
#print axioms AgentRuns.rank_never_grows
#print axioms AgentRuns.a_run_comes_to_rest
#print axioms AgentRuns.rests_falls_or_nears
#print axioms AgentRuns.an_answer_comes_in_its_time
#print axioms AgentRuns.a_run_comes_to_rest_by_the_clock
