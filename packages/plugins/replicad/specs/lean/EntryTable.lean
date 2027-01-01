/-!
EntryTable — what the live operation tier keeps, and for how long (`src/live-tier/entry-table.ts`).

A build's answers are entries of the table. The build can be replayed without a kernel run as long as each of them is
still there. Proved, for tables, histories and bounds of any size:

- `run_whole`: whatever is used, admitted, held, dropped or decayed, every answer of a held build stays the same entry,
  up to the step where the table runs over its bounds.
- `own`, `ids_once`: a replay reads an entry only if it is the one the build had, and no two entries of a table are
  one: an answer made again by a later build is never taken for it.
- `decay_only`, `decay_done`: decay takes only what nobody holds and no build used in the window, and leaves none of
  that which could go. So what is no longer held still goes.
- `spare_only`: what a file gives up for the builds of another is only what its holders kept, nothing that decay would
  have left without them.
- `sweep_same`: when old lineages are forgotten, those a held build names keep their token.

`today_loses` is the defect this replaced: decay that ignores who holds an entry ends a revisited build's answers after
a few builds. `made_again` is why a replay asks for the entry and not for its key.

Assumptions. `hold` is given answers the table has then, and every `drop` ends one `hold`, which the tier sees to.
A key whose entry is there is not admitted again. Pressure may evict held entries: that is the rule, not a gap, and a
replay then refuses. Entries share one byte budget with other tables here only through the bound `over`. That equal keys
mean equal geometry is the tier's own claim and no part of this. The TypeScript is checked against this model through
the goldens `EntryTableOracle.lean` writes (`src/live-tier/entry-table.differential.test.ts`).
-/
namespace EntryTable

/-- `id` is which object the entry is: a key made again has a new one. -/
structure Entry where
  id : Nat
  key : Nat
  cost : Nat
  gen : Nat
  parents : List Nat
  holds : Nat
deriving DecidableEq, Repr

/-- A build's answers: key and entry. -/
abbrev Answers := List (Nat × Nat)

def Answers.has (s : Answers) (id : Nat) : Bool := s.any (·.2 == id)

structure Table where
  /-- Least recently used first. -/
  entries : List Entry := []
  gen : Nat := 0
  next : Nat := 0
  /-- Who holds what. The code keeps only each entry's count; `counts` says that they agree. -/
  held : List Answers := []
deriving Repr

inductive Event where
  | use (key : Nat)
  | admit (key cost : Nat) (parents : List Nat)
  | hold (answers : Answers)
  | drop (answers : Answers)
  | decay
  | relieve
  /-- Gives up what only holders keep, while more than `target` is in use. -/
  | spare (target : Nat)
deriving Repr

/-- No live entry was made from this one. -/
def free (l : List Entry) (e : Entry) : Bool := !(l.any fun d => d.parents.contains e.key)
/-- What decay may take. -/
def gone (oldest : Nat) (l : List Entry) (e : Entry) : Bool :=
  decide (e.gen < oldest) && e.holds == 0 && free l e

def decayLoop (oldest : Nat) : Nat → List Entry → List Entry
  | 0, l => l
  | n + 1, l => if l.any (gone oldest l) then decayLoop oldest n (l.eraseP (gone oldest l)) else l

def relieveLoop (over : List Entry → Bool) : Nat → List Entry → List Entry
  | 0, l => l
  | n + 1, l => if over l && l.any (free l) then relieveLoop over n (l.eraseP (free l)) else l

def relieve (over : List Entry → Bool) (l : List Entry) : List Entry := relieveLoop over l.length l

def spareLoop (target oldest : Nat) : Nat → List Entry → List Entry
  | 0, l => l
  | n + 1, l =>
    let may := fun e => decide (e.gen < oldest) && free l e
    if decide (target < (l.map (·.cost)).sum) && l.any may then spareLoop target oldest n (l.eraseP may) else l

/-- The entry as last used now. -/
def useIn (gen key : Nat) (l : List Entry) : List Entry :=
  l.filter (·.key != key) ++ (l.filter (·.key == key)).map fun e => { e with gen }

def admitted (t : Table) (key cost : Nat) (parents : List Nat) : List Entry :=
  t.entries ++ [{ id := t.next, key, cost, gen := t.gen, holds := 0
                  parents := parents.filter fun p => t.entries.any (·.key == p) && p != key }]

def mapHolds (s : Answers) (f : Nat → Nat) (l : List Entry) : List Entry :=
  l.map fun e => if s.has e.id then { e with holds := f e.holds } else e

/-- `window` is how many delivered builds an unused entry survives. -/
def step (window : Nat) (over : List Entry → Bool) (t : Table) : Event → Table
  | .use key => { t with entries := useIn t.gen key t.entries }
  | .admit key cost parents =>
    { t with entries := relieve over (admitted t key cost parents), next := t.next + 1 }
  | .hold s => { t with entries := mapHolds s (· + 1) t.entries, held := s :: t.held }
  | .drop s =>
    if s ∈ t.held then { t with entries := mapHolds s (· - 1) t.entries, held := t.held.erase s } else t
  | .decay =>
    { t with entries := decayLoop (t.gen + 1 - window) t.entries.length t.entries, gen := t.gen + 1 }
  | .relieve => { t with entries := relieve over t.entries }
  | .spare target => { t with entries := spareLoop target (t.gen - window) t.entries.length t.entries }

def run (window : Nat) (over : List Entry → Bool) (t : Table) (es : List Event) : Table :=
  es.foldl (step window over) t

/-- The answers the table has for these keys. -/
def answersOf (t : Table) (keys : List Nat) : Answers :=
  (t.entries.filter fun e => keys.contains e.key).map fun e => (e.key, e.id)

/-- What a replay of a build gets for a key. -/
def ask (t : Table) (s : Answers) (key : Nat) : Option Nat :=
  (t.entries.find? fun e => e.key == key && s.contains (key, e.id)).map (·.id)

/-! ## Decay -/

theorem mem_of_mem_eraseP {p : Entry → Bool} {l : List Entry} {e : Entry} (h : e ∈ l.eraseP p) : e ∈ l :=
  List.mem_of_mem_eraseP h

theorem kept_of_not {p : Entry → Bool} {l : List Entry} {e : Entry} (h : e ∈ l) (no : p e = false) :
    e ∈ l.eraseP p :=
  (List.mem_eraseP_of_neg (by simp [no])).mpr h

theorem decay_sub {oldest n : Nat} {l : List Entry} {e : Entry} (h : e ∈ decayLoop oldest n l) : e ∈ l := by
  induction n generalizing l with
  | zero => exact h
  | succ n ih =>
    unfold decayLoop at h
    split at h
    · exact mem_of_mem_eraseP (ih h)
    · exact h

/-- Decay takes only what nobody holds and no build used in the window. -/
theorem decay_only {oldest n : Nat} {l : List Entry} {e : Entry} (h : e ∈ l)
    (out : e ∉ decayLoop oldest n l) : e.holds = 0 ∧ e.gen < oldest := by
  induction n generalizing l with
  | zero => exact absurd h out
  | succ n ih =>
    unfold decayLoop at out
    split at out
    · by_cases g : gone oldest l e = true
      · simp [gone] at g; exact ⟨g.1.2, g.1.1⟩
      · exact ih (kept_of_not h (by simpa using g)) out
    · exact absurd h out

/-- Decay leaves nothing that could go. -/
theorem decay_done {oldest n : Nat} {l : List Entry} (fuel : l.length ≤ n) :
    ∀ e ∈ decayLoop oldest n l, gone oldest (decayLoop oldest n l) e = false := by
  induction n generalizing l with
  | zero =>
    have : l = [] := List.eq_nil_of_length_eq_zero (by omega)
    subst this; simp [decayLoop]
  | succ n ih =>
    unfold decayLoop
    split
    · rename_i some
      apply ih
      obtain ⟨a, ma, pa⟩ := List.any_eq_true.mp some
      have := List.length_eraseP_of_mem ma pa
      omega
    · rename_i none
      intro e he
      cases g : gone oldest l e with
      | false => rfl
      | true => exact absurd (List.any_eq_true.mpr ⟨e, he, g⟩) none

/-! ## Pressure -/

theorem relieveLoop_sub {over : List Entry → Bool} {n : Nat} {l : List Entry} {e : Entry}
    (h : e ∈ relieveLoop over n l) : e ∈ l := by
  induction n generalizing l with
  | zero => exact h
  | succ n ih =>
    unfold relieveLoop at h
    split at h
    · exact mem_of_mem_eraseP (ih h)
    · exact h

theorem relieve_quiet {over : List Entry → Bool} {l : List Entry} (quiet : over l = false) : relieve over l = l := by
  unfold relieve
  cases l.length <;> simp [relieveLoop, quiet]

theorem spare_quiet {target oldest n : Nat} {l : List Entry} (quiet : (l.map (·.cost)).sum ≤ target) :
    spareLoop target oldest n l = l := by
  cases n <;> simp [spareLoop, Nat.not_lt.mpr quiet]

/-- What is given up is past the window: without holders, decay would have taken it once nothing made from it lived. -/
theorem spare_only {target oldest n : Nat} {l : List Entry} {e : Entry} (h : e ∈ l)
    (out : e ∉ spareLoop target oldest n l) : e.gen < oldest := by
  induction n generalizing l with
  | zero => exact absurd h out
  | succ n ih =>
    simp only [spareLoop] at out
    split at out
    · by_cases old : e.gen < oldest
      · exact old
      · exact ih (kept_of_not h (by simp [old])) out
    · exact absurd h out

/-! ## Who holds what -/

/-- Each entry's count is the number of holders, entries are told apart by `id`, and ids are not given twice. -/
structure Sound (t : Table) : Prop where
  counts : ∀ e ∈ t.entries, e.holds = t.held.countP (·.has e.id)
  fresh : ∀ e ∈ t.entries, e.id < t.next
  heldFresh : ∀ s ∈ t.held, ∀ id, s.has id = true → id < t.next
  once : (t.entries.map (·.id)).Nodup

/-- What the tier sees to: a build holds answers the table gave it. -/
def Given (t : Table) : Event → Prop
  | .hold s => ∀ id, s.has id = true → id < t.next
  | _ => True

theorem sound_empty : Sound {} :=
  ⟨by simp, by simp, by simp, by simp⟩

theorem decay_sublist {oldest n : Nat} {l : List Entry} : (decayLoop oldest n l).Sublist l := by
  induction n generalizing l with
  | zero => exact List.Sublist.refl _
  | succ n ih =>
    unfold decayLoop
    split
    · exact ih.trans List.eraseP_sublist
    · exact List.Sublist.refl _

theorem relieve_sublist {over : List Entry → Bool} {n : Nat} {l : List Entry} :
    (relieveLoop over n l).Sublist l := by
  induction n generalizing l with
  | zero => exact List.Sublist.refl _
  | succ n ih =>
    unfold relieveLoop
    split
    · exact ih.trans List.eraseP_sublist
    · exact List.Sublist.refl _

theorem spare_sublist {target oldest n : Nat} {l : List Entry} : (spareLoop target oldest n l).Sublist l := by
  induction n generalizing l with
  | zero => exact List.Sublist.refl _
  | succ n ih =>
    simp only [spareLoop]
    split
    · exact ih.trans List.eraseP_sublist
    · exact List.Sublist.refl _

/-- Fewer entries are as sound. -/
theorem sound_sublist {t : Table} (sound : Sound t) {l : List Entry} (sub : l.Sublist t.entries) (gen : Nat) :
    Sound { t with entries := l, gen } :=
  ⟨fun e h => sound.counts e (sub.subset h), fun e h => sound.fresh e (sub.subset h), sound.heldFresh,
    (sub.map _).nodup sound.once⟩

theorem mem_useIn {gen key : Nat} {l : List Entry} {e : Entry} (h : e ∈ useIn gen key l) :
    ∃ f ∈ l, f.id = e.id ∧ f.holds = e.holds ∧ f.key = e.key := by
  rcases List.mem_append.mp h with h | h
  · exact ⟨e, (List.mem_filter.mp h).1, rfl, rfl, rfl⟩
  · obtain ⟨f, hf, rfl⟩ := List.mem_map.mp h
    exact ⟨f, (List.mem_filter.mp hf).1, rfl, rfl, rfl⟩

theorem useIn_ids {gen key : Nat} {l : List Entry} : ((useIn gen key l).map (·.id)).Perm (l.map (·.id)) := by
  have split : (l.filter (·.key != key) ++ l.filter (·.key == key)).Perm l := by
    have := List.filter_append_perm (fun e : Entry => e.key != key) l
    simpa [bne, Bool.not_not] using this
  have same : (useIn gen key l).map (·.id) = (l.filter (·.key != key) ++ l.filter (·.key == key)).map (·.id) := by
    simp [useIn, Function.comp_def]
  rw [same]
  exact split.map _

theorem mapHolds_ids {s : Answers} {f : Nat → Nat} {l : List Entry} :
    (mapHolds s f l).map (·.id) = l.map (·.id) := by
  simp only [mapHolds, List.map_map]
  apply List.map_congr_left
  intro e _
  simp only [Function.comp]
  split <;> rfl

theorem sound_step {window : Nat} {over : List Entry → Bool} {t : Table} {ev : Event} (sound : Sound t)
    (given : Given t ev) : Sound (step window over t ev) := by
  cases ev with
  | use key =>
    refine ⟨fun e h => ?_, fun e h => ?_, sound.heldFresh, useIn_ids.nodup_iff.mpr sound.once⟩
    · obtain ⟨f, mf, hid, hh, _⟩ := mem_useIn h
      rw [← hh, ← hid]; exact sound.counts f mf
    · obtain ⟨f, mf, hid, _⟩ := mem_useIn h
      rw [← hid]; exact sound.fresh f mf
  | admit key cost parents =>
    have big : Sound { t with entries := admitted t key cost parents, next := t.next + 1 } := by
      refine ⟨fun e h => ?_, fun e h => ?_, fun s hs id hid => Nat.lt_succ_of_lt (sound.heldFresh s hs id hid), ?_⟩
      · rcases List.mem_append.mp h with h | h
        · exact sound.counts e h
        · have := List.mem_singleton.mp h
          subst this
          symm
          apply List.countP_eq_zero.mpr
          intro s hs has
          exact absurd (sound.heldFresh s hs _ has) (Nat.lt_irrefl _)
      · rcases List.mem_append.mp h with h | h
        · exact Nat.lt_succ_of_lt (sound.fresh e h)
        · have := List.mem_singleton.mp h
          subst this; exact Nat.lt_succ_self _
      · simp only [admitted, List.map_append, List.map_cons, List.map_nil]
        refine List.nodup_append.mpr ⟨sound.once, by simp, ?_⟩
        intro a ha b hb
        obtain ⟨e, he, rfl⟩ := List.mem_map.mp ha
        have := List.mem_singleton.mp hb
        subst this
        exact Nat.ne_of_lt (sound.fresh e he)
    exact sound_sublist big relieve_sublist t.gen
  | hold s =>
    refine ⟨fun e h => ?_, fun e h => ?_, fun r hr id hid => ?_, by
      show ((mapHolds s (· + 1) t.entries).map (·.id)).Nodup
      rw [mapHolds_ids]; exact sound.once⟩
    · obtain ⟨f, mf, rfl⟩ := List.mem_map.mp h
      have := sound.counts f mf
      simp only [step, List.countP_cons]
      by_cases has : s.has f.id = true <;> simp [has, this]
    · obtain ⟨f, mf, rfl⟩ := List.mem_map.mp h
      have := sound.fresh f mf
      simp only [step]
      split <;> exact this
    · rcases List.mem_cons.mp hr with rfl | hr
      · exact given id hid
      · exact sound.heldFresh r hr id hid
  | drop s =>
    simp only [step]
    split
    · rename_i mem
      refine ⟨fun e h => ?_, fun e h => ?_, fun r hr => sound.heldFresh r (List.mem_of_mem_erase hr), by
        show ((mapHolds s (· - 1) t.entries).map (·.id)).Nodup
        rw [mapHolds_ids]; exact sound.once⟩
      · obtain ⟨f, mf, rfl⟩ := List.mem_map.mp h
        have count := sound.counts f mf
        have split := (List.perm_cons_erase mem).countP_eq (fun r : Answers => r.has f.id)
        rw [List.countP_cons] at split
        by_cases has : s.has f.id = true
        · simp only [has, ite_true] at split ⊢
          show f.holds - 1 = _
          omega
        · simp only [has] at split ⊢
          simp only [Bool.false_eq_true, ite_false] at split ⊢
          omega
      · obtain ⟨f, mf, rfl⟩ := List.mem_map.mp h
        have := sound.fresh f mf
        dsimp only
        split <;> exact this
    · exact sound
  | decay => exact sound_sublist sound decay_sublist _
  | relieve => exact sound_sublist sound relieve_sublist t.gen
  | spare target => exact sound_sublist sound spare_sublist t.gen

/-! ## A held build stays whole -/

/-- Every answer of the build is still the same entry. -/
def Whole (t : Table) (s : Answers) : Prop := ∀ a ∈ s, ∃ e ∈ t.entries, e.key = a.1 ∧ e.id = a.2

/-- The step does not run the table over its bounds. -/
def Quiet (over : List Entry → Bool) (t : Table) : Event → Prop
  | .admit key cost parents => over (admitted t key cost parents) = false
  | .relieve => over t.entries = false
  | .spare target => (t.entries.map (·.cost)).sum ≤ target
  | _ => True

theorem step_whole {window : Nat} {over : List Entry → Bool} {t : Table} {ev : Event} {s : Answers}
    (sound : Sound t) (quiet : Quiet over t ev) (holds : s ∈ t.held) (whole : Whole t s) :
    Whole (step window over t ev) s := by
  intro a ha
  obtain ⟨e, he, hk, hid⟩ := whole a ha
  cases ev with
  | use key =>
    by_cases same : e.key = key
    · refine ⟨{ e with gen := t.gen }, ?_, hk, hid⟩
      exact List.mem_append.mpr (.inr (List.mem_map.mpr ⟨e, List.mem_filter.mpr ⟨he, by simp [same]⟩, rfl⟩))
    · exact ⟨e, List.mem_append.mpr (.inl (List.mem_filter.mpr ⟨he, by simp [same]⟩)), hk, hid⟩
  | admit key cost parents =>
    refine ⟨e, ?_, hk, hid⟩
    show e ∈ relieve over (admitted t key cost parents)
    rw [relieve_quiet quiet]
    exact List.mem_append.mpr (.inl he)
  | hold r =>
    refine ⟨_, List.mem_map.mpr ⟨e, he, rfl⟩, ?_, ?_⟩ <;> split <;> assumption
  | drop r =>
    simp only [step]
    split
    · refine ⟨_, List.mem_map.mpr ⟨e, he, rfl⟩, ?_, ?_⟩ <;> split <;> assumption
    · exact ⟨e, he, hk, hid⟩
  | decay =>
    refine ⟨e, ?_, hk, hid⟩
    have pos : 0 < e.holds := by
      rw [sound.counts e he]
      exact List.countP_pos_iff.mpr ⟨s, holds, List.any_eq_true.mpr ⟨a, ha, by simp [hid]⟩⟩
    exact Decidable.byContradiction fun out => by have := (decay_only he out).1; omega
  | relieve =>
    refine ⟨e, ?_, hk, hid⟩
    show e ∈ relieve over t.entries
    rw [relieve_quiet quiet]
    exact he
  | spare target =>
    refine ⟨e, ?_, hk, hid⟩
    show e ∈ spareLoop target (t.gen - window) t.entries.length t.entries
    rw [spare_quiet quiet]
    exact he

/-- The build is held, and nothing runs over the bounds, before each step of a history. -/
def Calm (window : Nat) (over : List Entry → Bool) (s : Answers) : Table → List Event → Prop
  | _, [] => True
  | t, ev :: es => s ∈ t.held ∧ Given t ev ∧ Quiet over t ev ∧ Calm window over s (step window over t ev) es

/-- A held build keeps every one of its answers through any history within the bounds. -/
theorem run_whole {window : Nat} {over : List Entry → Bool} {t : Table} {es : List Event} {s : Answers}
    (sound : Sound t) (calm : Calm window over s t es) (whole : Whole t s) : Whole (run window over t es) s := by
  induction es generalizing t with
  | nil => exact whole
  | cons ev es ih =>
    obtain ⟨holds, given, quiet, rest⟩ := calm
    exact ih (sound_step sound given) rest (step_whole sound quiet holds whole)

/-! ## A replay reads the build's own entries -/

/-- What a replay gets for a key is the very entry the build had for it, whatever happened in between. -/
theorem own {t : Table} {s : Answers} {key id : Nat} (got : ask t s key = some id) :
    (key, id) ∈ s ∧ ∃ e ∈ t.entries, e.key = key ∧ e.id = id := by
  simp only [ask, Option.map_eq_some_iff] at got
  obtain ⟨e, found, rfl⟩ := got
  have yes := List.find?_some found
  simp at yes
  exact ⟨yes.2, e, List.mem_of_find?_eq_some found, yes.1, rfl⟩

/-- No two entries have one id, so the entry a replay reads is the one that was made for the build. -/
theorem ids_once {window : Nat} {over : List Entry → Bool} {t : Table} {ev : Event} (sound : Sound t)
    (given : Given t ev) : ((step window over t ev).entries.map (·.id)).Nodup :=
  (sound_step sound given).once

/-! ## Lineages -/

/-- Recipes and their tokens; a key is a token and its occurrence. -/
def sweep (named : List (Nat × Nat)) (l : List (Nat × Nat)) : List (Nat × Nat) :=
  l.filter fun lineage => named.any (·.1 == lineage.2)

/-- A recipe whose token a held build names keeps it. -/
theorem sweep_same {named l : List (Nat × Nat)} {recipe token : Nat} (has : l.lookup recipe = some token)
    (names : named.any (·.1 == token) = true) : (sweep named l).lookup recipe = some token := by
  induction l with
  | nil => simp at has
  | cons a l ih =>
    obtain ⟨r, t⟩ := a
    by_cases same : recipe == r
    · simp only [List.lookup_cons, same] at has
      cases has
      simp only [sweep, List.filter_cons, names, ite_true, List.lookup_cons, same]
    · have same : (recipe == r) = false := by simpa using same
      simp only [List.lookup_cons, same] at has
      have rest := ih has
      unfold sweep at rest ⊢
      rw [List.filter_cons]
      split
      · simp only [List.lookup_cons, same]; exact rest
      · exact rest

/-! ## What was wrong, and what would be -/

def roomy : List Entry → Bool := fun _ => false

/-- One build, held, and three later ones that use nothing of it. -/
def revisit : List Event :=
  [.admit 1 1 [], .decay, .hold [(1, 0)], .admit 2 1 [], .decay, .admit 3 1 [], .decay, .admit 4 1 [], .decay]

/-- Before, nothing was held: the same history without the hold loses the build's answer, with it the answer stays. -/
theorem today_loses :
    ask (run 3 roomy {} (revisit.filter fun | .hold _ => false | _ => true)) [(1, 0)] 1 = none ∧
      ask (run 3 roomy {} revisit) [(1, 0)] 1 = some 0 := by decide

/-- A later build makes the key again: it is there, and it is not the build's own. -/
theorem made_again :
    let t := run 1 roomy {} [.admit 1 1 [], .decay, .decay, .admit 1 1 []]
    t.entries.map (fun e => (e.key, e.id)) = [(1, 1)] ∧ ask t [(1, 0)] 1 = none := by decide

#print axioms EntryTable.mem_of_mem_eraseP
#print axioms EntryTable.kept_of_not
#print axioms EntryTable.decay_sub
#print axioms EntryTable.decay_only
#print axioms EntryTable.decay_done
#print axioms EntryTable.relieveLoop_sub
#print axioms EntryTable.relieve_quiet
#print axioms EntryTable.spare_quiet
#print axioms EntryTable.spare_only
#print axioms EntryTable.spare_sublist
#print axioms EntryTable.sound_empty
#print axioms EntryTable.decay_sublist
#print axioms EntryTable.relieve_sublist
#print axioms EntryTable.sound_sublist
#print axioms EntryTable.mem_useIn
#print axioms EntryTable.useIn_ids
#print axioms EntryTable.mapHolds_ids
#print axioms EntryTable.sound_step
#print axioms EntryTable.step_whole
#print axioms EntryTable.run_whole
#print axioms EntryTable.own
#print axioms EntryTable.ids_once
#print axioms EntryTable.sweep_same
#print axioms EntryTable.today_loses
#print axioms EntryTable.made_again

end EntryTable
