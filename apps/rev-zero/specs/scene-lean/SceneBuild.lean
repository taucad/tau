import Scene

/-!
# SceneBuild: the least work between two states

Everything shown is derived from the authored state by *tasks*. A task asks for the values of other keys one at a
time (what it asks next may depend on what it was told, so dependencies are dynamic) and then answers. The engine
keeps *facts*: "task `k`, told exactly these values in this order, answered `v`". A fact is true or false of the
task alone; it never mentions a version, a device, a branch or an agent. That is why one store serves every
version and every alternative explored side by side.

`B` is the builder as a big-step machine. This file proves, for every task table and every store:

* B1 `build_correct`      what the builder returns is the from-scratch value (incremental = from scratch);
* B2 `store_only_grows_true` the store stays true, and losing facts is safe (`evict_safe`, `store_independent`);
* B3 `runs_only_without_fact` a task runs only when no stored fact matches the present values;
* B4 `runs_at_most_once`  a task runs at most once per build;
* B5 `asks_only_needed`   the builder never even asks for a key that the from-scratch run would not read;
* B6 `build_total`        the builder always finishes with a value (acyclic tasks);
* B7 `necessity`          each run was forced: the store and every other task are consistent with any answer;
* B8 `dirty_only`         a task with a usable fact runs again only if an input it read (transitively) changed;
* B9 `second_build_free`  building the same state again runs nothing;
* B10 `share`             one store serves every version;
* B11 `reask_free`        asking for a built key again is free and lists nothing new, so a key may be remembered
                          within one look, and only there;
* B12 `eval_transfer`     a key keeps its value in any version that agrees on the inputs it reads;
* B13 `log_covers_needs`  the log of a look lists every key the target reads, hit or run, and with B5 exactly those;
* B14 `needs_transfer`    a key reads nothing new in any version that agrees on the inputs it reads.

B4, B6 and B7 are stated for a *ranked* table: every key has a rank, and a task only ever asks for keys of lower
rank, whatever it is told. The engine makes its tables ranked by construction (a task's name carries how deep it
may still nest). A table that is not ranked can still have a value for every key; those three laws say nothing
about it, and the others hold for it as for any table.
-/
namespace Scene

/-- A task: ask for a key and continue with its value, or answer. -/
inductive Task where
  | done (v : Val)
  | need (k : Key) (next : Val → Task)

/-- The task of each derived key; `none` marks an input key (a register of the authored state). -/
abbrev Tasks := Key → Option Task

/-- "Task `key`, told `reads` in this order, answered `result`." -/
structure Fact where
  key : Key
  reads : List (Key × Val)
  result : Val

/-- Follow a task along recorded answers. -/
def replay : Task → List (Key × Val) → Option Val
  | .done v, [] => some v
  | .done _, _ :: _ => none
  | .need _ _, [] => none
  | .need k next, (k', x) :: rs => if k = k' then replay (next x) rs else none

/-- A fact is true when the task, told those values, gives that answer. No input appears in this definition. -/
def TrueFact (T : Tasks) (f : Fact) : Prop := ∃ t, T f.key = some t ∧ replay t f.reads = some f.result

def TrueStore (T : Tasks) (σ : List Fact) : Prop := ∀ f ∈ σ, TrueFact T f

/-- How a key was obtained. -/
inductive Kind where
  | input
  | hit
  | ran
  deriving DecidableEq, Repr

abbrev Log := List (Key × Kind)

inductive Job where
  /-- The value of a key. -/
  | key (k : Key)
  /-- Try stored facts of `k` in order. -/
  | facts (k : Key) (fs : List Fact)
  /-- Are these recorded reads still what the keys evaluate to? Stops at the first that is not. -/
  | reads (rs : List (Key × Val))
  /-- Run a task. -/
  | exec (t : Task)

inductive Out where
  | val (v : Val)
  | hit (v : Val)
  | miss
  | ok (b : Bool)
  | ran (rs : List (Key × Val)) (v : Val)

section
variable (inp : Key → Val) (T : Tasks)

/-! ## From scratch -/

/-- `Run t rs v`: run from scratch, `t` reads exactly `rs` in order and answers `v`. -/
inductive Run : Task → List (Key × Val) → Val → Prop
  | done {v : Val} : Run (.done v) [] v
  | input {k : Key} {next : Val → Task} {rs : List (Key × Val)} {v : Val} :
      T k = none → Run (next (inp k)) rs v → Run (.need k next) ((k, inp k) :: rs) v
  | derived {k : Key} {next : Val → Task} {t : Task} {rs' rs : List (Key × Val)} {x v : Val} :
      T k = some t → Run t rs' x → Run (next x) rs v → Run (.need k next) ((k, x) :: rs) v

/-- The from-scratch value of a key. -/
def Eval (k : Key) (v : Val) : Prop :=
  (T k = none ∧ v = inp k) ∨ ∃ t rs, T k = some t ∧ Run inp T t rs v

theorem run_det {t : Task} {rs : List (Key × Val)} {v : Val} (h : Run inp T t rs v) :
    ∀ {rs' : List (Key × Val)} {v' : Val}, Run inp T t rs' v' → rs = rs' ∧ v = v' := by
  induction h with
  | done => intro rs' v' h'; cases h'; exact ⟨rfl, rfl⟩
  | input hk _ ih =>
    intro rs' v' h'
    cases h' with
    | input _ hr => obtain ⟨e1, e2⟩ := ih hr; exact ⟨by rw [e1], e2⟩
    | derived hk' _ _ => rw [hk] at hk'; cases hk'
  | derived hk _ _ ih1 ih2 =>
    intro rs' v' h'
    cases h' with
    | input hk' _ => rw [hk] at hk'; cases hk'
    | derived hk' hr1 hr2 =>
      rw [hk] at hk'
      cases hk'
      obtain ⟨_, ex⟩ := ih1 hr1
      subst ex
      obtain ⟨e1, e2⟩ := ih2 hr2
      exact ⟨by rw [e1], e2⟩

theorem eval_det {k : Key} {v v' : Val} (h : Eval inp T k v) (h' : Eval inp T k v') : v = v' := by
  rcases h with ⟨hk, hv⟩ | ⟨t, rs, hk, hr⟩
  · rcases h' with ⟨_, hv'⟩ | ⟨t', rs', hk', _⟩
    · rw [hv, hv']
    · rw [hk] at hk'; cases hk'
  · rcases h' with ⟨hk', _⟩ | ⟨t', rs', hk', hr'⟩
    · rw [hk] at hk'; cases hk'
    · rw [hk] at hk'; cases hk'
      exact (run_det inp T hr hr').2

/-- Everything a from-scratch run reads is the from-scratch value of that key. -/
theorem run_reads {t : Task} {rs : List (Key × Val)} {v : Val} (h : Run inp T t rs v) :
    ∀ p ∈ rs, Eval inp T p.1 p.2 := by
  induction h with
  | done => intro p hp; simp at hp
  | input hk _ ih =>
    intro p hp
    rcases List.mem_cons.mp hp with h | h
    · subst h; exact Or.inl ⟨hk, rfl⟩
    · exact ih p h
  | derived hk hr1 _ _ ih2 =>
    intro p hp
    rcases List.mem_cons.mp hp with h | h
    · subst h; exact Or.inr ⟨_, _, hk, hr1⟩
    · exact ih2 p h

theorem run_replay {t : Task} {rs : List (Key × Val)} {v : Val} (h : Run inp T t rs v) :
    replay t rs = some v := by
  induction h with
  | done => simp [replay]
  | input _ _ ih => simp [replay, ih]
  | derived _ _ _ _ ih2 => simp [replay, ih2]

theorem run_need {d : Key} {next : Val → Task} {x : Val} {rs : List (Key × Val)} {v : Val}
    (hd : Eval inp T d x) (hr : Run inp T (next x) rs v) : Run inp T (.need d next) ((d, x) :: rs) v := by
  rcases hd with ⟨hk, hv⟩ | ⟨t, rs', hk, hr'⟩
  · subst hv; exact Run.input hk hr
  · exact Run.derived hk hr' hr

/-- A true fact whose reads are all present values is a from-scratch run. -/
theorem replay_run {t : Task} : ∀ {rs : List (Key × Val)} {v : Val}, replay t rs = some v →
    (∀ p ∈ rs, Eval inp T p.1 p.2) → Run inp T t rs v := by
  induction t with
  | done v0 =>
    intro rs v h _
    cases rs with
    | nil => simp [replay] at h; subst h; exact Run.done
    | cons p rs => simp [replay] at h
  | need k next ih =>
    intro rs v h hc
    cases rs with
    | nil => simp [replay] at h
    | cons p rs =>
      obtain ⟨k', x⟩ := p
      simp only [replay] at h
      split at h
      · rename_i hkk
        subst hkk
        exact run_need inp T (hc (k, x) (by simp)) (ih x h (fun p hp => hc p (List.mem_cons_of_mem _ hp)))
      · simp at h

/-- The reads of a fact are present values. -/
def Current (f : Fact) : Prop := ∀ p ∈ f.reads, Eval inp T p.1 p.2

/-- The store holds a fact of `k` that matches the present values. -/
def HasCurrent (σ : List Fact) (k : Key) : Prop := ∃ f ∈ σ, f.key = k ∧ Current inp T f

theorem hasCurrent_mono {σ σ' : List Fact} (h : ∀ f ∈ σ, f ∈ σ') {k : Key} :
    HasCurrent inp T σ k → HasCurrent inp T σ' k := by
  rintro ⟨f, hf, hk, hc⟩
  exact ⟨f, h f hf, hk, hc⟩

/-! ## The builder -/

/-- The builder: `B σ job σ' log out` — from store `σ`, doing `job` ends in store `σ'` with outcome `out`, and
`log` lists every key it asked for with how the key was obtained. -/
inductive B : List Fact → Job → List Fact → Log → Out → Prop
  | keyInput {σ : List Fact} {k : Key} : T k = none → B σ (.key k) σ [(k, .input)] (.val (inp k))
  | keyHit {σ σ' : List Fact} {k : Key} {t : Task} {log : Log} {v : Val} :
      T k = some t → B σ (.facts k (σ.filter (fun f => f.key == k))) σ' log (.hit v) →
      B σ (.key k) σ' (log ++ [(k, .hit)]) (.val v)
  | keyRun {σ σ1 σ2 : List Fact} {k : Key} {t : Task} {log1 log2 : Log} {rs : List (Key × Val)} {v : Val} :
      T k = some t → B σ (.facts k (σ.filter (fun f => f.key == k))) σ1 log1 .miss →
      B σ1 (.exec t) σ2 log2 (.ran rs v) →
      B σ (.key k) (⟨k, rs, v⟩ :: σ2) (log1 ++ log2 ++ [(k, .ran)]) (.val v)
  | factsNil {σ : List Fact} {k : Key} : B σ (.facts k []) σ [] .miss
  | factsHit {σ σ' : List Fact} {k : Key} {f : Fact} {fs : List Fact} {log : Log} :
      B σ (.reads f.reads) σ' log (.ok true) → B σ (.facts k (f :: fs)) σ' log (.hit f.result)
  | factsNext {σ σ1 σ2 : List Fact} {k : Key} {f : Fact} {fs : List Fact} {log1 log2 : Log} {out : Out} :
      B σ (.reads f.reads) σ1 log1 (.ok false) → B σ1 (.facts k fs) σ2 log2 out →
      B σ (.facts k (f :: fs)) σ2 (log1 ++ log2) out
  | readsNil {σ : List Fact} : B σ (.reads []) σ [] (.ok true)
  | readsSame {σ σ1 σ2 : List Fact} {d : Key} {x : Val} {rs : List (Key × Val)} {log1 log2 : Log} {b : Bool} :
      B σ (.key d) σ1 log1 (.val x) → B σ1 (.reads rs) σ2 log2 (.ok b) →
      B σ (.reads ((d, x) :: rs)) σ2 (log1 ++ log2) (.ok b)
  | readsDiffer {σ σ1 : List Fact} {d : Key} {x y : Val} {rs : List (Key × Val)} {log1 : Log} :
      B σ (.key d) σ1 log1 (.val y) → y ≠ x → B σ (.reads ((d, x) :: rs)) σ1 log1 (.ok false)
  | execDone {σ : List Fact} {v : Val} : B σ (.exec (.done v)) σ [] (.ran [] v)
  | execNeed {σ σ1 σ2 : List Fact} {d : Key} {next : Val → Task} {x : Val} {rs : List (Key × Val)} {v : Val}
      {log1 log2 : Log} :
      B σ (.key d) σ1 log1 (.val x) → B σ1 (.exec (next x)) σ2 log2 (.ran rs v) →
      B σ (.exec (.need d next)) σ2 (log1 ++ log2) (.ran ((d, x) :: rs) v)

/-- What each outcome means against the from-scratch semantics. -/
def Good : Job → Out → Prop
  | .key k, .val v => Eval inp T k v
  | .facts k fs, .hit v => (∀ f ∈ fs, f.key = k ∧ TrueFact T f) → Eval inp T k v
  | .facts _ fs, .miss => ∀ f ∈ fs, ¬ Current inp T f
  | .reads rs, .ok true => ∀ p ∈ rs, Eval inp T p.1 p.2
  | .reads rs, .ok false => ¬ ∀ p ∈ rs, Eval inp T p.1 p.2
  | .exec t, .ran rs v => Run inp T t rs v
  | _, _ => False

theorem sound {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out) :
    TrueStore T σ → Good inp T job out ∧ TrueStore T σ' ∧ ∀ f ∈ σ, f ∈ σ' := by
  induction h with
  | keyInput hk => intro hσ; exact ⟨Or.inl ⟨hk, rfl⟩, hσ, fun _ hf => hf⟩
  | keyHit hk _ ih =>
    intro hσ
    obtain ⟨hg, hσ', hsub⟩ := ih hσ
    refine ⟨?_, hσ', hsub⟩
    simp only [Good] at hg ⊢
    apply hg
    intro f hf
    have := List.mem_filter.mp hf
    exact ⟨by simpa using this.2, hσ f this.1⟩
  | keyRun hk _ _ ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, hsub1⟩ := ih1 hσ
    obtain ⟨hg2, hσ2, hsub2⟩ := ih2 hσ1
    simp only [Good] at hg2
    refine ⟨Or.inr ⟨_, _, hk, hg2⟩, ?_, ?_⟩
    · intro f hf
      rcases List.mem_cons.mp hf with h | h
      · subst h; exact ⟨_, hk, run_replay inp T hg2⟩
      · exact hσ2 f h
    · intro f hf; exact List.mem_cons_of_mem _ (hsub2 f (hsub1 f hf))
  | factsNil => intro hσ; exact ⟨by simp [Good], hσ, fun _ hf => hf⟩
  | @factsHit σ σ' k f fs log _ ih =>
    intro hσ
    obtain ⟨hg, hσ', hsub⟩ := ih hσ
    refine ⟨?_, hσ', hsub⟩
    simp only [Good] at hg ⊢
    intro hall
    obtain ⟨hkey, t, ht, hrep⟩ := hall f (by simp)
    exact Or.inr ⟨t, f.reads, by rw [← hkey]; exact ht, replay_run inp T hrep hg⟩
  | @factsNext σ σ1 σ2 k f fs log1 log2 out _ _ ih1 ih2 =>
    intro hσ
    obtain ⟨hg1, hσ1, hsub1⟩ := ih1 hσ
    obtain ⟨hg2, hσ2, hsub2⟩ := ih2 hσ1
    refine ⟨?_, hσ2, fun f hf => hsub2 f (hsub1 f hf)⟩
    simp only [Good] at hg1
    cases out with
    | hit v =>
      simp only [Good] at hg2 ⊢
      intro hall
      exact hg2 (fun g hg => hall g (List.mem_cons_of_mem _ hg))
    | miss =>
      simp only [Good] at hg2 ⊢
      intro g hg
      rcases List.mem_cons.mp hg with h | h
      · subst h; exact hg1
      · exact hg2 g h
    | val v => simp [Good] at hg2
    | ok b => simp [Good] at hg2
    | ran rs v => simp [Good] at hg2
  | readsNil => intro hσ; exact ⟨by simp [Good], hσ, fun _ hf => hf⟩
  | @readsSame σ σ1 σ2 d x rs log1 log2 b _ _ ih1 ih2 =>
    intro hσ
    obtain ⟨hg1, hσ1, hsub1⟩ := ih1 hσ
    obtain ⟨hg2, hσ2, hsub2⟩ := ih2 hσ1
    refine ⟨?_, hσ2, fun f hf => hsub2 f (hsub1 f hf)⟩
    simp only [Good] at hg1
    cases b with
    | true =>
      simp only [Good] at hg2 ⊢
      intro p hp
      rcases List.mem_cons.mp hp with h | h
      · subst h; exact hg1
      · exact hg2 p h
    | false =>
      simp only [Good] at hg2 ⊢
      intro hall
      exact hg2 (fun p hp => hall p (List.mem_cons_of_mem _ hp))
  | @readsDiffer σ σ1 d x y rs log1 _ hne ih =>
    intro hσ
    obtain ⟨hg, hσ1, hsub⟩ := ih hσ
    refine ⟨?_, hσ1, hsub⟩
    simp only [Good] at hg ⊢
    intro hall
    exact hne (eval_det inp T hg (hall (d, x) (by simp)))
  | execDone => intro hσ; exact ⟨Run.done, hσ, fun _ hf => hf⟩
  | execNeed _ _ ih1 ih2 =>
    intro hσ
    obtain ⟨hg1, hσ1, hsub1⟩ := ih1 hσ
    obtain ⟨hg2, hσ2, hsub2⟩ := ih2 hσ1
    simp only [Good] at hg1 hg2
    exact ⟨run_need inp T hg1 hg2, hσ2, fun f hf => hsub2 f (hsub1 f hf)⟩

/-- **B1 Incremental equals from scratch.** Whatever the store holds, the builder returns the from-scratch value. -/
theorem build_correct {σ σ' : List Fact} {k : Key} {log : Log} {v : Val}
    (h : B inp T σ (.key k) σ' log (.val v)) (hσ : TrueStore T σ) : Eval inp T k v :=
  (sound inp T h hσ).1

/-- **B2 The store only grows and stays true.** -/
theorem store_only_grows_true {σ σ' : List Fact} {job : Job} {log : Log} {out : Out}
    (h : B inp T σ job σ' log out) (hσ : TrueStore T σ) : TrueStore T σ' ∧ ∀ f ∈ σ, f ∈ σ' :=
  (sound inp T h hσ).2

/-- Dropping facts keeps the store true: eviction is always safe. -/
theorem evict_safe {σ σ0 : List Fact} (hσ : TrueStore T σ) (h : ∀ f ∈ σ0, f ∈ σ) : TrueStore T σ0 :=
  fun f hf => hσ f (h f hf)

/-- The value does not depend on what the store happens to hold: a lost fact costs time and nothing else. -/
theorem store_independent {σ σ' σ0 σ0' : List Fact} {k : Key} {log log0 : Log} {v v0 : Val}
    (h : B inp T σ (.key k) σ' log (.val v)) (h0 : B inp T σ0 (.key k) σ0' log0 (.val v0))
    (hσ : TrueStore T σ) (hσ0 : TrueStore T σ0) : v = v0 :=
  eval_det inp T (build_correct inp T h hσ) (build_correct inp T h0 hσ0)

/-! ## A task runs only when no stored fact matches -/

theorem minimal {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out) :
    TrueStore T σ → (∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent inp T σ j) ∧
      (∀ j, (j, Kind.ran) ∈ log → HasCurrent inp T σ' j) := by
  induction h with
  | keyInput hk => intro _; simp
  | keyHit hk _ ih =>
    intro hσ
    obtain ⟨h1, h2⟩ := ih hσ
    constructor
    · intro j hj
      simp at hj
      exact h1 j hj
    · intro j hj
      simp at hj
      exact h2 j hj
  | @keyRun σ σ1 σ2 k t log1 log2 rs v hk hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨hg1, hσ1, hsub1⟩ := sound inp T hb1 hσ
    obtain ⟨hg2, hσ2, hsub2⟩ := sound inp T hb2 hσ1
    simp only [Good] at hg1 hg2
    obtain ⟨a1, a2⟩ := ih1 hσ
    obtain ⟨b1, b2⟩ := ih2 hσ1
    constructor
    · intro j hj
      simp only [List.mem_append, List.mem_singleton, Prod.mk.injEq, and_true] at hj
      rcases hj with (hj | hj) | hj
      · exact a1 j hj
      · exact fun hc => b1 j hj (hasCurrent_mono inp T hsub1 hc)
      · subst hj
        rintro ⟨f, hf, hfk, hc⟩
        exact hg1 f (List.mem_filter.mpr ⟨hf, by simpa using hfk⟩) hc
    · intro j hj
      simp only [List.mem_append, List.mem_singleton, Prod.mk.injEq, and_true] at hj
      rcases hj with (hj | hj) | hj
      · exact hasCurrent_mono inp T (fun f hf => List.mem_cons_of_mem _ (hsub2 f hf)) (a2 j hj)
      · exact hasCurrent_mono inp T (fun f hf => List.mem_cons_of_mem _ hf) (b2 j hj)
      · subst hj
        exact ⟨⟨j, rs, v⟩, by simp, rfl, run_reads inp T hg2⟩
  | factsNil => intro _; simp
  | factsHit _ ih => intro hσ; exact ih hσ
  | @factsNext σ σ1 σ2 k f fs log1 log2 out hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, hsub1⟩ := sound inp T hb1 hσ
    obtain ⟨_, _, hsub2⟩ := sound inp T hb2 hσ1
    obtain ⟨a1, a2⟩ := ih1 hσ
    obtain ⟨b1, b2⟩ := ih2 hσ1
    constructor
    · intro j hj
      rcases List.mem_append.mp hj with hj | hj
      · exact a1 j hj
      · exact fun hc => b1 j hj (hasCurrent_mono inp T hsub1 hc)
    · intro j hj
      rcases List.mem_append.mp hj with hj | hj
      · exact hasCurrent_mono inp T hsub2 (a2 j hj)
      · exact b2 j hj
  | readsNil => intro _; simp
  | @readsSame σ σ1 σ2 d x rs log1 log2 b hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, hsub1⟩ := sound inp T hb1 hσ
    obtain ⟨_, _, hsub2⟩ := sound inp T hb2 hσ1
    obtain ⟨a1, a2⟩ := ih1 hσ
    obtain ⟨b1, b2⟩ := ih2 hσ1
    constructor
    · intro j hj
      rcases List.mem_append.mp hj with hj | hj
      · exact a1 j hj
      · exact fun hc => b1 j hj (hasCurrent_mono inp T hsub1 hc)
    · intro j hj
      rcases List.mem_append.mp hj with hj | hj
      · exact hasCurrent_mono inp T hsub2 (a2 j hj)
      · exact b2 j hj
  | readsDiffer _ _ ih => intro hσ; exact ih hσ
  | execDone => intro _; simp
  | @execNeed σ σ1 σ2 d next x rs v log1 log2 hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, hsub1⟩ := sound inp T hb1 hσ
    obtain ⟨_, _, hsub2⟩ := sound inp T hb2 hσ1
    obtain ⟨a1, a2⟩ := ih1 hσ
    obtain ⟨b1, b2⟩ := ih2 hσ1
    constructor
    · intro j hj
      rcases List.mem_append.mp hj with hj | hj
      · exact a1 j hj
      · exact fun hc => b1 j hj (hasCurrent_mono inp T hsub1 hc)
    · intro j hj
      rcases List.mem_append.mp hj with hj | hj
      · exact hasCurrent_mono inp T hsub2 (a2 j hj)
      · exact b2 j hj

/-- **B3 A task runs only when no stored fact matches the present values**, and afterwards one does. -/
theorem runs_only_without_fact {σ σ' : List Fact} {job : Job} {log : Log} {out : Out}
    (h : B inp T σ job σ' log out) (hσ : TrueStore T σ) {j : Key} (hj : (j, Kind.ran) ∈ log) :
    ¬ HasCurrent inp T σ j ∧ HasCurrent inp T σ' j :=
  ⟨(minimal inp T h hσ).1 j hj, (minimal inp T h hσ).2 j hj⟩

/-! ## Acyclic tasks: at most once, and always a value -/

/-- Every key the task can ask for has rank below `n`. -/
def Below (rank : Key → Nat) (n : Nat) : Task → Prop
  | .done _ => True
  | .need d next => rank d < n ∧ ∀ x, Below rank n (next x)

/-- Tasks only ask for keys of lower rank, so the dependency graph has no cycle. -/
def Ranked (rank : Key → Nat) : Prop := ∀ k t, T k = some t → Below rank (rank k) t

theorem replay_below {rank : Key → Nat} {n : Nat} {t : Task} :
    Below rank n t → ∀ {rs : List (Key × Val)} {v : Val}, replay t rs = some v → ∀ p ∈ rs, rank p.1 < n := by
  induction t with
  | done v0 =>
    intro _ rs v h p hp
    cases rs with
    | nil => simp at hp
    | cons q rs => simp [replay] at h
  | need k next ih =>
    intro hb rs v h p hp
    simp only [Below] at hb
    cases rs with
    | nil => simp at hp
    | cons q rs =>
      obtain ⟨k', x⟩ := q
      simp only [replay] at h
      split at h
      · rename_i hkk
        subst hkk
        rcases List.mem_cons.mp hp with e | e
        · subst e; exact hb.1
        · exact ih x (hb.2 x) h p e
      · simp at h

/-- The reads of a true fact of `k` have rank below `k`. -/
theorem fact_below {rank : Key → Nat} (hR : Ranked T rank) {f : Fact} (hf : TrueFact T f) :
    ∀ p ∈ f.reads, rank p.1 < rank f.key := by
  obtain ⟨t, ht, hrep⟩ := hf
  exact replay_below (hR _ _ ht) hrep

def JobBelow (rank : Key → Nat) (n : Nat) : Job → Prop
  | .key k => rank k < n
  | .facts _ fs => ∀ f ∈ fs, ∀ p ∈ f.reads, rank p.1 < n
  | .reads rs => ∀ p ∈ rs, rank p.1 < n
  | .exec t => Below rank n t

theorem filter_below {rank : Key → Nat} (hR : Ranked T rank) {σ : List Fact} (hσ : TrueStore T σ) (k : Key) :
    JobBelow rank (rank k) (.facts k (σ.filter (fun f => f.key == k))) := by
  simp only [JobBelow]
  intro f hf p hp
  have hm := List.mem_filter.mp hf
  have hk : f.key = k := by simpa using hm.2
  have := fact_below T hR (hσ f hm.1) p hp
  rw [hk] at this
  exact this

theorem ranks {rank : Key → Nat} (hR : Ranked T rank) {σ σ' : List Fact} {job : Job} {log : Log} {out : Out}
    (h : B inp T σ job σ' log out) :
    TrueStore T σ → ∀ n, JobBelow rank n job → ∀ e ∈ log, rank e.1 < n := by
  induction h with
  | keyInput hk =>
    intro _ n hn e he
    simp only [JobBelow] at hn
    simp at he; subst he; exact hn
  | @keyHit σ σ' k t log v hk hb ih =>
    intro hσ n hn e he
    simp only [JobBelow] at hn
    rcases List.mem_append.mp he with h | h
    · exact Nat.lt_trans (ih hσ (rank k) (filter_below T hR hσ k) e h) hn
    · simp at h; subst h; exact hn
  | @keyRun σ σ1 σ2 k t log1 log2 rs v hk hb1 hb2 ih1 ih2 =>
    intro hσ n hn e he
    simp only [JobBelow] at hn
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    simp only [List.mem_append, List.mem_singleton] at he
    rcases he with (h | h) | h
    · exact Nat.lt_trans (ih1 hσ (rank k) (filter_below T hR hσ k) e h) hn
    · exact Nat.lt_trans (ih2 hσ1 (rank k) (by simp only [JobBelow]; exact hR k t hk) e h) hn
    · subst h; exact hn
  | factsNil => intro _ n _ e he; simp at he
  | @factsHit σ σ' k f fs log _ ih =>
    intro hσ n hn e he
    simp only [JobBelow] at hn
    exact ih hσ n (by simp only [JobBelow]; exact hn f (by simp)) e he
  | @factsNext σ σ1 σ2 k f fs log1 log2 out hb1 _ ih1 ih2 =>
    intro hσ n hn e he
    simp only [JobBelow] at hn
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    rcases List.mem_append.mp he with h | h
    · exact ih1 hσ n (by simp only [JobBelow]; exact hn f (by simp)) e h
    · exact ih2 hσ1 n (by simp only [JobBelow]; exact fun g hg => hn g (List.mem_cons_of_mem _ hg)) e h
  | readsNil => intro _ n _ e he; simp at he
  | @readsSame σ σ1 σ2 d x rs log1 log2 b hb1 _ ih1 ih2 =>
    intro hσ n hn e he
    simp only [JobBelow] at hn
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    rcases List.mem_append.mp he with h | h
    · exact ih1 hσ n (by simp only [JobBelow]; exact hn (d, x) (by simp)) e h
    · exact ih2 hσ1 n (by simp only [JobBelow]; exact fun p hp => hn p (List.mem_cons_of_mem _ hp)) e h
  | @readsDiffer σ σ1 d x y rs log1 _ _ ih =>
    intro hσ n hn e he
    simp only [JobBelow] at hn
    exact ih hσ n (by simp only [JobBelow]; exact hn (d, x) (by simp)) e he
  | execDone => intro _ n _ e he; simp at he
  | @execNeed σ σ1 σ2 d next x rs v log1 log2 hb1 _ ih1 ih2 =>
    intro hσ n hn e he
    simp only [JobBelow, Below] at hn
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    rcases List.mem_append.mp he with h | h
    · exact ih1 hσ n (by simp only [JobBelow]; exact hn.1) e h
    · exact ih2 hσ1 n (by simp only [JobBelow]; exact hn.2 x) e h

theorem count_le_one_append {α : Type} [BEq α] [LawfulBEq α] {a : α} {l1 l2 : List α}
    (h1 : List.count a l1 ≤ 1) (h2 : List.count a l2 ≤ 1) (hd : a ∈ l1 → a ∉ l2) :
    List.count a (l1 ++ l2) ≤ 1 := by
  rw [List.count_append]
  by_cases hm : a ∈ l1
  · have := List.count_eq_zero.mpr (hd hm); omega
  · have := List.count_eq_zero.mpr hm; omega

/-- Two builds in a row: what the first ran has a matching fact, so the second does not run it. -/
theorem ran_disjoint {σ σ1 σ2 : List Fact} {job1 job2 : Job} {log1 log2 : Log} {out1 out2 : Out}
    (h1 : B inp T σ job1 σ1 log1 out1) (h2 : B inp T σ1 job2 σ2 log2 out2) (hσ : TrueStore T σ) (j : Key) :
    (j, Kind.ran) ∈ log1 → (j, Kind.ran) ∉ log2 := by
  intro hj1 hj2
  have hσ1 := (sound inp T h1 hσ).2.1
  exact (minimal inp T h2 hσ1).1 j hj2 ((minimal inp T h1 hσ).2 j hj1)

theorem once {rank : Key → Nat} (hR : Ranked T rank) {σ σ' : List Fact} {job : Job} {log : Log} {out : Out}
    (h : B inp T σ job σ' log out) : TrueStore T σ → ∀ j, List.count (j, Kind.ran) log ≤ 1 := by
  induction h with
  | keyInput hk => intro _ j; simp
  | @keyHit σ σ' k t log v hk hb ih =>
    intro hσ j
    exact count_le_one_append (ih hσ j) (by simp) (fun _ => by simp)
  | @keyRun σ σ1 σ2 k t log1 log2 rs v hk hb1 hb2 ih1 ih2 =>
    intro hσ j
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have hin : List.count (j, Kind.ran) (log1 ++ log2) ≤ 1 :=
      count_le_one_append (ih1 hσ j) (ih2 hσ1 j) (ran_disjoint inp T hb1 hb2 hσ j)
    apply count_le_one_append hin
    · have := List.count_le_length (a := (j, Kind.ran)) (l := [(k, Kind.ran)])
      simpa using this
    · intro hm hk'
      simp only [List.mem_singleton, Prod.mk.injEq, and_true] at hk'
      subst hk'
      rcases List.mem_append.mp hm with h | h
      · have := ranks inp T hR hb1 hσ (rank j) (filter_below T hR hσ j) _ h
        simp at this
      · have := ranks inp T hR hb2 hσ1 (rank j) (by simp only [JobBelow]; exact hR j t hk) _ h
        simp at this
  | factsNil => intro _ j; simp
  | factsHit _ ih => intro hσ j; exact ih hσ j
  | @factsNext σ σ1 σ2 k f fs log1 log2 out hb1 hb2 ih1 ih2 =>
    intro hσ j
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    exact count_le_one_append (ih1 hσ j) (ih2 hσ1 j) (ran_disjoint inp T hb1 hb2 hσ j)
  | readsNil => intro _ j; simp
  | @readsSame σ σ1 σ2 d x rs log1 log2 b hb1 hb2 ih1 ih2 =>
    intro hσ j
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    exact count_le_one_append (ih1 hσ j) (ih2 hσ1 j) (ran_disjoint inp T hb1 hb2 hσ j)
  | readsDiffer _ _ ih => intro hσ j; exact ih hσ j
  | execDone => intro _ j; simp
  | @execNeed σ σ1 σ2 d next x rs v log1 log2 hb1 hb2 ih1 ih2 =>
    intro hσ j
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    exact count_le_one_append (ih1 hσ j) (ih2 hσ1 j) (ran_disjoint inp T hb1 hb2 hσ j)

/-- **B4 A task runs at most once per build.** -/
theorem runs_at_most_once {rank : Key → Nat} (hR : Ranked T rank) {σ σ' : List Fact} {k : Key} {log : Log}
    {v : Val} (h : B inp T σ (.key k) σ' log (.val v)) (hσ : TrueStore T σ) (j : Key) :
    List.count (j, Kind.ran) log ≤ 1 :=
  once inp T hR h hσ j

theorem total_reads {rank : Key → Nat} {n : Nat}
    (hkey : ∀ d, rank d < n → ∀ σ, TrueStore T σ → ∃ σ' log v, B inp T σ (.key d) σ' log (.val v)) :
    ∀ rs : List (Key × Val), (∀ p ∈ rs, rank p.1 < n) → ∀ σ, TrueStore T σ →
      ∃ σ' log b, B inp T σ (.reads rs) σ' log (.ok b) := by
  intro rs
  induction rs with
  | nil => intro _ σ _; exact ⟨σ, [], true, B.readsNil⟩
  | cons q rs ih =>
    obtain ⟨d, x⟩ := q
    intro hr σ hσ
    obtain ⟨σ1, log1, y, hb1⟩ := hkey d (hr (d, x) (by simp)) σ hσ
    by_cases hyx : y = x
    · subst hyx
      have hσ1 := (sound inp T hb1 hσ).2.1
      obtain ⟨σ2, log2, b, hb2⟩ := ih (fun p hp => hr p (List.mem_cons_of_mem _ hp)) σ1 hσ1
      exact ⟨σ2, log1 ++ log2, b, B.readsSame hb1 hb2⟩
    · exact ⟨σ1, log1, false, B.readsDiffer hb1 hyx⟩

theorem total_facts {rank : Key → Nat} {n : Nat} (k : Key)
    (hkey : ∀ d, rank d < n → ∀ σ, TrueStore T σ → ∃ σ' log v, B inp T σ (.key d) σ' log (.val v)) :
    ∀ fs : List Fact, (∀ f ∈ fs, ∀ p ∈ f.reads, rank p.1 < n) → ∀ σ, TrueStore T σ →
      (∃ σ' log v, B inp T σ (.facts k fs) σ' log (.hit v)) ∨ (∃ σ' log, B inp T σ (.facts k fs) σ' log .miss) := by
  intro fs
  induction fs with
  | nil => intro _ σ _; exact Or.inr ⟨σ, [], B.factsNil⟩
  | cons f fs ih =>
    intro hr σ hσ
    obtain ⟨σ1, log1, b, hb1⟩ := total_reads inp T hkey f.reads (hr f (by simp)) σ hσ
    cases b with
    | true => exact Or.inl ⟨σ1, log1, f.result, B.factsHit hb1⟩
    | false =>
      have hσ1 := (sound inp T hb1 hσ).2.1
      rcases ih (fun g hg => hr g (List.mem_cons_of_mem _ hg)) σ1 hσ1 with ⟨σ2, log2, v, hb2⟩ | ⟨σ2, log2, hb2⟩
      · exact Or.inl ⟨σ2, log1 ++ log2, v, B.factsNext hb1 hb2⟩
      · exact Or.inr ⟨σ2, log1 ++ log2, B.factsNext hb1 hb2⟩

theorem total_exec {rank : Key → Nat} {n : Nat}
    (hkey : ∀ d, rank d < n → ∀ σ, TrueStore T σ → ∃ σ' log v, B inp T σ (.key d) σ' log (.val v)) :
    ∀ t : Task, Below rank n t → ∀ σ, TrueStore T σ →
      ∃ σ' log rs v, B inp T σ (.exec t) σ' log (.ran rs v) := by
  intro t
  induction t with
  | done v => intro _ σ _; exact ⟨σ, [], [], v, B.execDone⟩
  | need d next ih =>
    intro hb σ hσ
    simp only [Below] at hb
    obtain ⟨σ1, log1, x, hb1⟩ := hkey d hb.1 σ hσ
    have hσ1 := (sound inp T hb1 hσ).2.1
    obtain ⟨σ2, log2, rs, v, hb2⟩ := ih x (hb.2 x) σ1 hσ1
    exact ⟨σ2, log1 ++ log2, (d, x) :: rs, v, B.execNeed hb1 hb2⟩

/-- **B6 The builder always finishes with a value**, from any true store, when tasks are acyclic. -/
theorem build_total {rank : Key → Nat} (hR : Ranked T rank) :
    ∀ n k, rank k < n → ∀ σ, TrueStore T σ → ∃ σ' log v, B inp T σ (.key k) σ' log (.val v) := by
  intro n
  induction n with
  | zero => intro k hk; omega
  | succ n ih =>
    intro k hk σ hσ
    cases hT : T k with
    | none => exact ⟨σ, [(k, .input)], inp k, B.keyInput hT⟩
    | some t =>
      have hkey : ∀ d, rank d < rank k → ∀ σ, TrueStore T σ → ∃ σ' log v, B inp T σ (.key d) σ' log (.val v) :=
        fun d hd => ih d (by omega)
      have hfb := filter_below T hR hσ k
      simp only [JobBelow] at hfb
      rcases total_facts inp T k hkey _ hfb σ hσ with ⟨σ1, log1, v, hb1⟩ | ⟨σ1, log1, hb1⟩
      · exact ⟨σ1, log1 ++ [(k, .hit)], v, B.keyHit hT hb1⟩
      · have hσ1 := (sound inp T hb1 hσ).2.1
        obtain ⟨σ2, log2, rs, v, hb2⟩ := total_exec inp T hkey t (hR k t hT) σ1 hσ1
        exact ⟨_, log1 ++ log2 ++ [(k, .ran)], v, B.keyRun hT hb1 hb2⟩

/-- Every key has a from-scratch value when tasks are acyclic. -/
theorem eval_total {rank : Key → Nat} (hR : Ranked T rank) (k : Key) : ∃ v, Eval inp T k v := by
  obtain ⟨σ', log, v, hb⟩ := build_total inp T hR (rank k + 1) k (by omega) [] (by intro f hf; simp at hf)
  exact ⟨v, build_correct inp T hb (by intro f hf; simp at hf)⟩

/-! ## The builder asks only for what the from-scratch run reads -/

/-- `Needs k j`: the from-scratch evaluation of `k` reads `j`, directly or through other keys. -/
inductive Needs : Key → Key → Prop
  | refl (k : Key) : Needs k k
  | step {k d j : Key} {t : Task} {rs : List (Key × Val)} {v x : Val} :
      T k = some t → Run inp T t rs v → (d, x) ∈ rs → Needs d j → Needs k j

/-- A true fact agrees with the from-scratch run for as long as its reads are present values: the key it asks for
next is a key the from-scratch run reads. -/
theorem replay_prefix_run {t : Task} : ∀ {pre : List (Key × Val)} {d : Key} {x : Val} {post : List (Key × Val)}
    {r : Val} {rs0 : List (Key × Val)} {v0 : Val}, replay t (pre ++ (d, x) :: post) = some r →
    Run inp T t rs0 v0 → (∀ p ∈ pre, Eval inp T p.1 p.2) → ∃ y, (d, y) ∈ rs0 := by
  induction t with
  | done v =>
    intro pre d x post r rs0 v0 h _ _
    cases pre <;> simp [replay] at h
  | need k next ih =>
    intro pre d x post r rs0 v0 h hrun hpre
    cases pre with
    | nil =>
      simp only [List.nil_append, replay] at h
      split at h
      · rename_i hkd
        subst hkd
        cases hrun with
        | input _ _ => exact ⟨_, List.mem_cons_self⟩
        | derived _ _ _ => exact ⟨_, List.mem_cons_self⟩
      · simp at h
    | cons q pre =>
      obtain ⟨k', x'⟩ := q
      simp only [List.cons_append, replay] at h
      split at h
      · rename_i hkk
        subst hkk
        have hq : Eval inp T k x' := hpre (k, x') (by simp)
        have hrest : ∀ p ∈ pre, Eval inp T p.1 p.2 := fun p hp => hpre p (List.mem_cons_of_mem _ hp)
        cases hrun with
        | input hk hr =>
          have e : x' = inp k := eval_det inp T hq (Or.inl ⟨hk, rfl⟩)
          subst e
          obtain ⟨y, hy⟩ := ih (inp k) h hr hrest
          exact ⟨y, List.mem_cons_of_mem _ hy⟩
        | derived hk hr1 hr2 =>
          have e := eval_det inp T hq (Or.inr ⟨_, _, hk, hr1⟩)
          subst e
          obtain ⟨y, hy⟩ := ih x' h hr2 hrest
          exact ⟨y, List.mem_cons_of_mem _ hy⟩
      · simp at h

def NeededBy (log : Log) : Job → Out → Prop
  | .key k, _ => ∀ e ∈ log, Needs inp T k e.1
  | .exec _, .ran rs _ => ∀ e ∈ log, ∃ p ∈ rs, Needs inp T p.1 e.1
  | .exec _, _ => True
  | .reads rs, _ => ∀ e ∈ log, ∃ pre d x post, rs = pre ++ (d, x) :: post ∧
      (∀ p ∈ pre, Eval inp T p.1 p.2) ∧ Needs inp T d e.1
  | .facts k fs, _ => ∀ t rs0 v0, T k = some t → Run inp T t rs0 v0 →
      (∀ f ∈ fs, f.key = k ∧ TrueFact T f) → ∀ e ∈ log, Needs inp T k e.1

theorem facts_step {k : Key} {f : Fact} {t : Task} {rs0 : List (Key × Val)} {v0 : Val} {j : Key}
    (hk : T k = some t) (hrun : Run inp T t rs0 v0) (hfk : f.key = k) (hft : TrueFact T f)
    (h : ∃ pre d x post, f.reads = pre ++ (d, x) :: post ∧ (∀ p ∈ pre, Eval inp T p.1 p.2) ∧ Needs inp T d j) :
    Needs inp T k j := by
  obtain ⟨pre, d, x, post, hsplit, hpre, hn⟩ := h
  obtain ⟨t', ht', hrep⟩ := hft
  rw [hfk, hk] at ht'
  cases ht'
  rw [hsplit] at hrep
  obtain ⟨y, hy⟩ := replay_prefix_run inp T hrep hrun hpre
  exact Needs.step hk hrun hy hn

theorem needed {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out) :
    TrueStore T σ → NeededBy inp T log job out := by
  induction h with
  | keyInput hk =>
    intro _
    simp only [NeededBy]
    intro e he
    simp at he; subst he; exact Needs.refl _
  | @keyHit σ σ' k t log v hk hb ih =>
    intro hσ
    have hall : ∀ f ∈ σ.filter (fun f => f.key == k), f.key = k ∧ TrueFact T f := by
      intro f hf
      have := List.mem_filter.mp hf
      exact ⟨by simpa using this.2, hσ f this.1⟩
    have hg := (sound inp T hb hσ).1
    simp only [Good] at hg
    have hev := hg hall
    have ihn := ih hσ
    simp only [NeededBy] at ihn ⊢
    rcases hev with ⟨hk', _⟩ | ⟨t', rs0, hk', hrun⟩
    · rw [hk] at hk'; cases hk'
    · rw [hk] at hk'; cases hk'
      intro e he
      rcases List.mem_append.mp he with h | h
      · exact ihn t rs0 v hk hrun hall e h
      · simp at h; subst h; exact Needs.refl _
  | @keyRun σ σ1 σ2 k t log1 log2 rs v hk hb1 hb2 ih1 ih2 =>
    intro hσ
    have hall : ∀ f ∈ σ.filter (fun f => f.key == k), f.key = k ∧ TrueFact T f := by
      intro f hf
      have := List.mem_filter.mp hf
      exact ⟨by simpa using this.2, hσ f this.1⟩
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have hrun := (sound inp T hb2 hσ1).1
    simp only [Good] at hrun
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    simp only [NeededBy] at i1 i2 ⊢
    intro e he
    simp only [List.mem_append, List.mem_singleton] at he
    rcases he with (h | h) | h
    · exact i1 t rs v hk hrun hall e h
    · obtain ⟨p, hp, hn⟩ := i2 e h
      exact Needs.step (x := p.2) hk hrun hp hn
    · subst h; exact Needs.refl _
  | factsNil => intro _; simp only [NeededBy]; intro _ _ _ _ _ _ e he; simp at he
  | @factsHit σ σ' k f fs log _ ih =>
    intro hσ
    have i := ih hσ
    simp only [NeededBy] at i ⊢
    intro t rs0 v0 hk hrun hall e he
    exact facts_step inp T hk hrun (hall f (by simp)).1 (hall f (by simp)).2 (i e he)
  | @factsNext σ σ1 σ2 k f fs log1 log2 out hb1 _ ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    simp only [NeededBy] at i1 i2 ⊢
    intro t rs0 v0 hk hrun hall e he
    rcases List.mem_append.mp he with h | h
    · exact facts_step inp T hk hrun (hall f (by simp)).1 (hall f (by simp)).2 (i1 e h)
    · exact i2 t rs0 v0 hk hrun (fun g hg => hall g (List.mem_cons_of_mem _ hg)) e h
  | readsNil => intro _; simp only [NeededBy]; intro e he; simp at he
  | @readsSame σ σ1 σ2 d x rs log1 log2 b hb1 _ ih1 ih2 =>
    intro hσ
    obtain ⟨hg1, hσ1, _⟩ := sound inp T hb1 hσ
    simp only [Good] at hg1
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    simp only [NeededBy] at i1 i2 ⊢
    intro e he
    rcases List.mem_append.mp he with h | h
    · exact ⟨[], d, x, rs, rfl, by simp, i1 e h⟩
    · obtain ⟨pre, d', x', post, hsplit, hpre, hn⟩ := i2 e h
      refine ⟨(d, x) :: pre, d', x', post, by rw [hsplit]; rfl, ?_, hn⟩
      intro p hp
      rcases List.mem_cons.mp hp with e1 | e1
      · subst e1; exact hg1
      · exact hpre p e1
  | @readsDiffer σ σ1 d x y rs log1 _ _ ih =>
    intro hσ
    have i := ih hσ
    simp only [NeededBy] at i ⊢
    intro e he
    exact ⟨[], d, x, rs, rfl, by simp, i e he⟩
  | execDone => intro _; simp only [NeededBy]; intro e he; simp at he
  | @execNeed σ σ1 σ2 d next x rs v log1 log2 hb1 _ ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    simp only [NeededBy] at i1 i2 ⊢
    intro e he
    rcases List.mem_append.mp he with h | h
    · exact ⟨(d, x), by simp, i1 e h⟩
    · obtain ⟨p, hp, hn⟩ := i2 e h
      exact ⟨p, List.mem_cons_of_mem _ hp, hn⟩

/-- **B5 The builder asks only for keys the from-scratch run reads.** No key outside the present dependencies of
the target is looked at, verified or run, even when stale facts mention other keys. -/
theorem asks_only_needed {σ σ' : List Fact} {k : Key} {log : Log} {v : Val}
    (h : B inp T σ (.key k) σ' log (.val v)) (hσ : TrueStore T σ) : ∀ e ∈ log, Needs inp T k e.1 := by
  have := needed inp T h hσ
  simpa only [NeededBy] using this

/-! ## The log of a build lists everything the target reads -/

def CoversOf (log : Log) : Job → Out → Prop
  | .key k, _ => ∀ j, Needs inp T k j → ∃ kind, (j, kind) ∈ log
  | .exec _, .ran rs _ => ∀ p ∈ rs, ∀ j, Needs inp T p.1 j → ∃ kind, (j, kind) ∈ log
  | .reads rs, .ok true => ∀ p ∈ rs, ∀ j, Needs inp T p.1 j → ∃ kind, (j, kind) ∈ log
  | .facts k fs, .hit _ => (∀ f ∈ fs, f.key = k ∧ TrueFact T f) →
      ∃ f ∈ fs, Current inp T f ∧ ∀ p ∈ f.reads, ∀ j, Needs inp T p.1 j → ∃ kind, (j, kind) ∈ log
  | _, _ => True

theorem covers {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out) :
    TrueStore T σ → CoversOf inp T log job out := by
  induction h with
  | @keyInput σ k hk =>
    intro _
    simp only [CoversOf]
    intro j hn
    cases hn with
    | refl => exact ⟨.input, by simp⟩
    | step hk' _ _ _ => rw [hk] at hk'; cases hk'
  | @keyHit σ σ' k t log v hk hb ih =>
    intro hσ
    have hall : ∀ f ∈ σ.filter (fun f => f.key == k), f.key = k ∧ TrueFact T f := by
      intro f hf
      have := List.mem_filter.mp hf
      exact ⟨by simpa using this.2, hσ f this.1⟩
    have i := ih hσ
    simp only [CoversOf] at i ⊢
    obtain ⟨f, hf, hcur, hreads⟩ := i hall
    have hfk := (hall f hf).1
    obtain ⟨t', ht', hrep⟩ := (hall f hf).2
    rw [hfk, hk] at ht'
    cases ht'
    have hrunf : Run inp T t f.reads f.result := replay_run inp T hrep hcur
    intro j hn
    cases hn with
    | refl => exact ⟨.hit, by simp⟩
    | step hk' hrun' hp hn' =>
      rw [hk] at hk'
      cases hk'
      obtain ⟨e, _⟩ := run_det inp T hrun' hrunf
      rw [e] at hp
      obtain ⟨kind, hm⟩ := hreads _ hp j hn'
      exact ⟨kind, List.mem_append.mpr (Or.inl hm)⟩
  | @keyRun σ σ1 σ2 k t log1 log2 rs v hk hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    obtain ⟨hrun, _, _⟩ := sound inp T hb2 hσ1
    simp only [Good] at hrun
    have i2 := ih2 hσ1
    simp only [CoversOf] at i2 ⊢
    intro j hn
    cases hn with
    | refl => exact ⟨.ran, by simp⟩
    | step hk' hrun' hp hn' =>
      rw [hk] at hk'
      cases hk'
      obtain ⟨e, _⟩ := run_det inp T hrun' hrun
      rw [e] at hp
      obtain ⟨kind, hm⟩ := i2 _ hp j hn'
      exact ⟨kind, by simp [hm]⟩
  | factsNil => intro _; simp [CoversOf]
  | @factsHit σ σ' k f fs log hb ih =>
    intro hσ
    obtain ⟨hg, _, _⟩ := sound inp T hb hσ
    simp only [Good] at hg
    have i := ih hσ
    simp only [CoversOf] at i ⊢
    intro _
    exact ⟨f, by simp, hg, i⟩
  | @factsNext σ σ1 σ2 k f fs log1 log2 out hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have i2 := ih2 hσ1
    cases out with
    | hit v =>
      simp only [CoversOf] at i2 ⊢
      intro hall
      obtain ⟨g, hg, hc, hr⟩ := i2 (fun g hg => hall g (List.mem_cons_of_mem _ hg))
      refine ⟨g, List.mem_cons_of_mem _ hg, hc, ?_⟩
      intro p hp j hn
      obtain ⟨kind, hm⟩ := hr p hp j hn
      exact ⟨kind, List.mem_append.mpr (Or.inr hm)⟩
    | miss => simp [CoversOf]
    | val v => simp [CoversOf]
    | ok b => simp [CoversOf]
    | ran rs v => simp [CoversOf]
  | readsNil => intro _; simp [CoversOf]
  | @readsSame σ σ1 σ2 d x rs log1 log2 b hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    cases b with
    | true =>
      simp only [CoversOf] at i1 i2 ⊢
      intro p hp j hn
      rcases List.mem_cons.mp hp with e | e
      · subst e
        obtain ⟨kind, hm⟩ := i1 j hn
        exact ⟨kind, List.mem_append.mpr (Or.inl hm)⟩
      · obtain ⟨kind, hm⟩ := i2 p e j hn
        exact ⟨kind, List.mem_append.mpr (Or.inr hm)⟩
    | false => simp [CoversOf]
  | readsDiffer _ _ _ => intro _; simp [CoversOf]
  | execDone => intro _; simp [CoversOf]
  | @execNeed σ σ1 σ2 d next x rs v log1 log2 hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    simp only [CoversOf] at i1 i2 ⊢
    intro p hp j hn
    rcases List.mem_cons.mp hp with e | e
    · subst e
      obtain ⟨kind, hm⟩ := i1 j hn
      exact ⟨kind, List.mem_append.mpr (Or.inl hm)⟩
    · obtain ⟨kind, hm⟩ := i2 p e j hn
      exact ⟨kind, List.mem_append.mpr (Or.inr hm)⟩

/-- **B13 The log of a look lists every key the target reads**, whether the target was a hit or ran. With B5 the
keys of the log are exactly the keys the target reads now. So the registers under an item can be taken from the
log of its last look, and an item that was a hit has its registers refreshed like one that ran. -/
theorem log_covers_needs {σ σ' : List Fact} {k : Key} {log : Log} {v : Val}
    (h : B inp T σ (.key k) σ' log (.val v)) (hσ : TrueStore T σ) {j : Key} (hn : Needs inp T k j) :
    ∃ kind, (j, kind) ∈ log := by
  have := covers inp T h hσ
  simp only [CoversOf] at this
  exact this j hn

/-- **B13** For every key, being under the target (read by it, directly or through what it reads) and being in
the log of its look are the same. -/
theorem log_registers_exact {σ σ' : List Fact} {k : Key} {log : Log} {v : Val}
    (h : B inp T σ (.key k) σ' log (.val v)) (hσ : TrueStore T σ) (i : Key) :
    Needs inp T k i ↔ ∃ kind, (i, kind) ∈ log :=
  ⟨log_covers_needs inp T h hσ, fun ⟨kind, hm⟩ => asks_only_needed inp T h hσ (i, kind) hm⟩

/-! ## After a build, everything the target reads has a matching fact -/

def FullOf (σ' : List Fact) : Job → Out → Prop
  | .key k, _ => ∀ j, Needs inp T k j → T j ≠ none → HasCurrent inp T σ' j
  | .exec _, .ran rs _ => ∀ p ∈ rs, ∀ j, Needs inp T p.1 j → T j ≠ none → HasCurrent inp T σ' j
  | .reads rs, .ok true => ∀ p ∈ rs, ∀ j, Needs inp T p.1 j → T j ≠ none → HasCurrent inp T σ' j
  | .facts k fs, .hit _ => (∀ f ∈ fs, f.key = k ∧ TrueFact T f) →
      ∃ f ∈ fs, Current inp T f ∧ ∀ p ∈ f.reads, ∀ j, Needs inp T p.1 j → T j ≠ none → HasCurrent inp T σ' j
  | _, _ => True

theorem full {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out) :
    TrueStore T σ → FullOf inp T σ' job out := by
  induction h with
  | keyInput hk =>
    intro _
    simp only [FullOf]
    intro j hn hj
    cases hn with
    | refl => exact absurd hk hj
    | step hk' _ _ _ => rw [hk] at hk'; cases hk'
  | @keyHit σ σ' k t log v hk hb ih =>
    intro hσ
    have hall : ∀ f ∈ σ.filter (fun f => f.key == k), f.key = k ∧ TrueFact T f := by
      intro f hf
      have := List.mem_filter.mp hf
      exact ⟨by simpa using this.2, hσ f this.1⟩
    obtain ⟨_, _, hsub⟩ := sound inp T hb hσ
    have i := ih hσ
    simp only [FullOf] at i ⊢
    obtain ⟨f, hf, hcur, hreads⟩ := i hall
    have hfσ : f ∈ σ := (List.mem_filter.mp hf).1
    have hfk := (hall f hf).1
    obtain ⟨t', ht', hrep⟩ := (hall f hf).2
    rw [hfk, hk] at ht'
    cases ht'
    have hrunf : Run inp T t f.reads f.result := replay_run inp T hrep hcur
    intro j hn hj
    cases hn with
    | refl => exact ⟨f, hsub f hfσ, hfk, hcur⟩
    | step hk' hrun' hp hn' =>
      rw [hk] at hk'
      cases hk'
      obtain ⟨e, _⟩ := run_det inp T hrun' hrunf
      rw [e] at hp
      exact hreads _ hp j hn' hj
  | @keyRun σ σ1 σ2 k t log1 log2 rs v hk hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    obtain ⟨hrun, _, _⟩ := sound inp T hb2 hσ1
    simp only [Good] at hrun
    have i2 := ih2 hσ1
    simp only [FullOf] at i2 ⊢
    intro j hn hj
    cases hn with
    | refl => exact ⟨⟨k, rs, v⟩, by simp, rfl, run_reads inp T hrun⟩
    | step hk' hrun' hp hn' =>
      rw [hk] at hk'
      cases hk'
      obtain ⟨e, _⟩ := run_det inp T hrun' hrun
      rw [e] at hp
      exact hasCurrent_mono inp T (fun f hf => List.mem_cons_of_mem _ hf) (i2 _ hp j hn' hj)
  | factsNil => intro _; simp [FullOf]
  | @factsHit σ σ' k f fs log hb ih =>
    intro hσ
    obtain ⟨hg, _, _⟩ := sound inp T hb hσ
    simp only [Good] at hg
    have i := ih hσ
    simp only [FullOf] at i ⊢
    intro _
    exact ⟨f, by simp, hg, i⟩
  | @factsNext σ σ1 σ2 k f fs log1 log2 out hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    have i2 := ih2 hσ1
    cases out with
    | hit v =>
      simp only [FullOf] at i2 ⊢
      intro hall
      obtain ⟨g, hg, hc, hr⟩ := i2 (fun g hg => hall g (List.mem_cons_of_mem _ hg))
      exact ⟨g, List.mem_cons_of_mem _ hg, hc, hr⟩
    | miss => simp [FullOf]
    | val v => simp [FullOf]
    | ok b => simp [FullOf]
    | ran rs v => simp [FullOf]
  | readsNil => intro _; simp [FullOf]
  | @readsSame σ σ1 σ2 d x rs log1 log2 b hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    obtain ⟨_, _, hsub2⟩ := sound inp T hb2 hσ1
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    cases b with
    | true =>
      simp only [FullOf] at i1 i2 ⊢
      intro p hp j hn hj
      rcases List.mem_cons.mp hp with e | e
      · subst e; exact hasCurrent_mono inp T hsub2 (i1 j hn hj)
      · exact i2 p e j hn hj
    | false => simp [FullOf]
  | readsDiffer _ _ _ => intro _; simp [FullOf]
  | execDone => intro _; simp [FullOf]
  | @execNeed σ σ1 σ2 d next x rs v log1 log2 hb1 hb2 ih1 ih2 =>
    intro hσ
    obtain ⟨_, hσ1, _⟩ := sound inp T hb1 hσ
    obtain ⟨_, _, hsub2⟩ := sound inp T hb2 hσ1
    have i1 := ih1 hσ
    have i2 := ih2 hσ1
    simp only [FullOf] at i1 i2 ⊢
    intro p hp j hn hj
    rcases List.mem_cons.mp hp with e | e
    · subst e; exact hasCurrent_mono inp T hsub2 (i1 j hn hj)
    · exact i2 p e j hn hj

/-- A key that ran is a derived key. -/
theorem ran_is_derived {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out)
    (hσ : TrueStore T σ) {j : Key} (hj : (j, Kind.ran) ∈ log) : T j ≠ none := by
  obtain ⟨f, hf, hfk, _⟩ := (minimal inp T h hσ).2 j hj
  obtain ⟨t, ht, _⟩ := (sound inp T h hσ).2.1 f hf
  rw [hfk] at ht
  simp [ht]

/-- **B9 Building the same state again runs nothing.** -/
theorem second_build_free {σ σ1 σ2 : List Fact} {k : Key} {log1 log2 : Log} {v1 v2 : Val}
    (h1 : B inp T σ (.key k) σ1 log1 (.val v1)) (h2 : B inp T σ1 (.key k) σ2 log2 (.val v2))
    (hσ : TrueStore T σ) : ∀ j, (j, Kind.ran) ∉ log2 := by
  intro j hj
  have hσ1 := (sound inp T h1 hσ).2.1
  have hneed := asks_only_needed inp T h2 hσ1 (j, Kind.ran) hj
  have hfull := full inp T h1 hσ
  simp only [FullOf] at hfull
  exact (minimal inp T h2 hσ1).1 j hj (hfull j hneed (ran_is_derived inp T h2 hσ1 hj))

/-- A build that runs nothing leaves the store as it was. -/
theorem no_run_same_store {σ σ' : List Fact} {job : Job} {log : Log} {out : Out}
    (h : B inp T σ job σ' log out) : (∀ j, (j, Kind.ran) ∉ log) → σ' = σ := by
  induction h with
  | keyInput _ => intro _; rfl
  | keyHit _ _ ih => intro hn; exact ih (fun j hj => hn j (List.mem_append.mpr (Or.inl hj)))
  | @keyRun σ σ1 σ2 k t log1 log2 rs v _ _ _ _ _ => intro hn; exact absurd (by simp) (hn k)
  | factsNil => intro _; rfl
  | factsHit _ ih => intro hn; exact ih hn
  | factsNext _ _ ih1 ih2 =>
    intro hn
    rw [ih2 (fun j hj => hn j (List.mem_append.mpr (Or.inr hj))),
      ih1 (fun j hj => hn j (List.mem_append.mpr (Or.inl hj)))]
  | readsNil => intro _; rfl
  | readsSame _ _ ih1 ih2 =>
    intro hn
    rw [ih2 (fun j hj => hn j (List.mem_append.mpr (Or.inr hj))),
      ih1 (fun j hj => hn j (List.mem_append.mpr (Or.inl hj)))]
  | readsDiffer _ _ ih => intro hn; exact ih hn
  | execDone => intro _; rfl
  | execNeed _ _ ih1 ih2 =>
    intro hn
    rw [ih2 (fun j hj => hn j (List.mem_append.mpr (Or.inr hj))),
      ih1 (fun j hj => hn j (List.mem_append.mpr (Or.inl hj)))]

/-- **B11 Asking again is free and lists nothing new.** Once a key has been built, asking for it again from any
later true store gives the same value, runs nothing, leaves the store as it is, and asks only for keys that the
first ask already listed. So within one look an implementation may remember the value of a key instead of asking
again: the value, the store, the tasks that ran and the keys in the look's log are the same. Across two looks it
may not: the log of the second look would then lack the keys under the remembered one, and that log is what is
recorded under the second item (B13). -/
theorem reask_free {σ σ1 σ' σ'' : List Fact} {k : Key} {log1 log2 : Log} {v v' : Val}
    (h1 : B inp T σ (.key k) σ1 log1 (.val v)) (hσ : TrueStore T σ) (hsub : ∀ f ∈ σ1, f ∈ σ')
    (hσ' : TrueStore T σ') (h2 : B inp T σ' (.key k) σ'' log2 (.val v')) :
    v' = v ∧ σ'' = σ' ∧ (∀ j, (j, Kind.ran) ∉ log2) ∧ ∀ e ∈ log2, ∃ kind, (e.1, kind) ∈ log1 := by
  have hnr : ∀ j, (j, Kind.ran) ∉ log2 := by
    intro j hj
    have hneed := asks_only_needed inp T h2 hσ' (j, Kind.ran) hj
    have hfull := full inp T h1 hσ
    simp only [FullOf] at hfull
    exact (minimal inp T h2 hσ').1 j hj
      (hasCurrent_mono inp T hsub (hfull j hneed (ran_is_derived inp T h2 hσ' hj)))
  exact ⟨eval_det inp T (build_correct inp T h2 hσ') (build_correct inp T h1 hσ),
    no_run_same_store inp T h2 hnr, hnr,
    fun e he => log_covers_needs inp T h1 hσ (asks_only_needed inp T h2 hσ' e he)⟩

/-- In the log of any job, a key is marked as an input exactly when it has no task. -/
theorem log_input_iff {σ σ' : List Fact} {job : Job} {log : Log} {out : Out} (h : B inp T σ job σ' log out) :
    ∀ e ∈ log, (e.2 = Kind.input ↔ T e.1 = none) := by
  induction h with
  | keyInput hk =>
    intro e he
    simp only [List.mem_singleton] at he
    subst he
    simp [hk]
  | keyHit hk _ ih =>
    intro e he
    rcases List.mem_append.mp he with h | h
    · exact ih e h
    · simp only [List.mem_singleton] at h
      subst h
      simp [hk]
  | keyRun hk _ _ ih1 ih2 =>
    intro e he
    rcases List.mem_append.mp he with h | h
    · rcases List.mem_append.mp h with h | h
      · exact ih1 e h
      · exact ih2 e h
    · simp only [List.mem_singleton] at h
      subst h
      simp [hk]
  | factsNil => intro e he; simp at he
  | factsHit _ ih => exact ih
  | factsNext _ _ ih1 ih2 =>
    intro e he
    rcases List.mem_append.mp he with h | h
    · exact ih1 e h
    · exact ih2 e h
  | readsNil => intro e he; simp at he
  | readsSame _ _ ih1 ih2 =>
    intro e he
    rcases List.mem_append.mp he with h | h
    · exact ih1 e h
    · exact ih2 e h
  | readsDiffer _ _ ih => exact ih
  | execDone => intro e he; simp at he
  | execNeed _ _ ih1 ih2 =>
    intro e he
    rcases List.mem_append.mp he with h | h
    · exact ih1 e h
    · exact ih2 e h

/-- **B13 for the registers.** The registers under a key are exactly the entries of its look's log that are marked
as inputs. So what is recorded under an item can be read off the log alone, with each register's value. -/
theorem log_inputs_exact {σ σ' : List Fact} {k : Key} {log : Log} {v : Val}
    (h : B inp T σ (.key k) σ' log (.val v)) (hσ : TrueStore T σ) (i : Key) :
    (Needs inp T k i ∧ T i = none) ↔ (i, Kind.input) ∈ log := by
  constructor
  · rintro ⟨hn, hT⟩
    obtain ⟨kind, hk⟩ := (log_registers_exact inp T h hσ i).mp hn
    have := (log_input_iff inp T h (i, kind) hk).mpr hT
    simp only at this
    subst this
    exact hk
  · intro hi
    exact ⟨(log_registers_exact inp T h hσ i).mpr ⟨_, hi⟩, (log_input_iff inp T h (i, Kind.input) hi).mp rfl⟩

/-! ## Each run was forced -/

/-- Change the answer at the end of one path of a task and nothing else. -/
def setLeaf : Task → List (Key × Val) → Val → Task
  | .done _, [], w => .done w
  | .done v, _ :: _, _ => .done v
  | .need d next, [], _ => .need d next
  | .need d next, (_, x) :: rs, w => .need d (fun y => if y = x then setLeaf (next x) rs w else next y)

theorem replay_setLeaf_other {t : Task} : ∀ {rs rs' : List (Key × Val)} {v r : Val} (w : Val),
    replay t rs = some v → replay t rs' = some r → rs' ≠ rs → replay (setLeaf t rs w) rs' = some r := by
  induction t with
  | done v0 =>
    intro rs rs' v r w h h' hne
    cases rs with
    | nil =>
      cases rs' with
      | nil => exact absurd rfl hne
      | cons q rs' => simp [replay] at h'
    | cons q rs => simp [replay] at h
  | need k next ih =>
    intro rs rs' v r w h h' hne
    cases rs with
    | nil => simp [replay] at h
    | cons q rs =>
      obtain ⟨k1, x⟩ := q
      cases rs' with
      | nil => simp [replay] at h'
      | cons q' rs' =>
        obtain ⟨k2, x'⟩ := q'
        simp only [replay] at h h'
        split at h
        · rename_i hk1
          subst hk1
          split at h'
          · rename_i hk2
            subst hk2
            by_cases hx : x' = x
            · subst hx
              have hne' : rs' ≠ rs := fun e => hne (by rw [e])
              simp only [setLeaf, replay, ↓reduceIte]
              exact ih x' w h h' hne'
            · simp only [setLeaf, replay, ↓reduceIte, hx]
              exact h'
          · simp at h'
        · simp at h

theorem below_setLeaf {rank : Key → Nat} {n : Nat} {t : Task} :
    ∀ (rs : List (Key × Val)) (w : Val), Below rank n t → Below rank n (setLeaf t rs w) := by
  induction t with
  | done v => intro rs w _; cases rs <;> simp [setLeaf, Below]
  | need d next ih =>
    intro rs w hb
    simp only [Below] at hb
    cases rs with
    | nil => simp only [setLeaf, Below]; exact hb
    | cons q rs =>
      obtain ⟨k', x⟩ := q
      simp only [setLeaf, Below]
      refine ⟨hb.1, ?_⟩
      intro y
      by_cases hy : y = x
      · simp only [hy, ↓reduceIte]; exact ih x rs w (hb.2 x)
      · simp only [hy, ↓reduceIte]; exact hb.2 y

/-- A run stays a run in any task table that agrees on the keys below it. -/
theorem run_agree {rank : Key → Nat} (hR : Ranked T rank) {T' : Tasks} {t : Task} {rs : List (Key × Val)}
    {v : Val} (h : Run inp T t rs v) :
    ∀ n, Below rank n t → (∀ j, rank j < n → T' j = T j) → Run inp T' t rs v := by
  induction h with
  | done => intro _ _ _; exact Run.done
  | input hk _ ih =>
    intro n hb ha
    simp only [Below] at hb
    exact Run.input (by rw [ha _ hb.1]; exact hk) (ih n (hb.2 _) ha)
  | derived hk _ _ ih1 ih2 =>
    intro n hb ha
    simp only [Below] at hb
    exact Run.derived (by rw [ha _ hb.1]; exact hk)
      (ih1 _ (hR _ _ hk) (fun j hj => ha j (Nat.lt_trans hj hb.1))) (ih2 n (hb.2 _) ha)

theorem run_setLeaf {rank : Key → Nat} (hR : Ranked T rank) {T' : Tasks} {t : Task} {rs : List (Key × Val)}
    {v : Val} (w : Val) (h : Run inp T t rs v) :
    ∀ n, Below rank n t → (∀ j, rank j < n → T' j = T j) → Run inp T' (setLeaf t rs w) rs w := by
  induction h with
  | done => intro _ _ _; simp only [setLeaf]; exact Run.done
  | @input k next rs v hk hr ih =>
    intro n hb ha
    simp only [Below] at hb
    simp only [setLeaf]
    apply Run.input (by rw [ha _ hb.1]; exact hk)
    simp only [↓reduceIte]
    exact ih n (hb.2 _) ha
  | @derived k next t rs' rs x v hk hr1 hr2 ih1 ih2 =>
    intro n hb ha
    simp only [Below] at hb
    simp only [setLeaf]
    apply Run.derived (by rw [ha _ hb.1]; exact hk)
      (run_agree inp T hR hr1 _ (hR _ _ hk) (fun j hj => ha j (Nat.lt_trans hj hb.1)))
    simp only [↓reduceIte]
    exact ih2 n (hb.2 _) ha

/-- **B7 Each run was forced.** If no stored fact of `k` matches the present values, then for any value `w` there
is another task table that is acyclic, agrees with this one on every other key, keeps every stored fact true and
gives `k` the value `w`. So the store and all other tasks cannot tell what `k` evaluates to: only running it can. -/
theorem necessity {rank : Key → Nat} (hR : Ranked T rank) {σ : List Fact} (hσ : TrueStore T σ) {k : Key}
    {t : Task} {rs : List (Key × Val)} {v : Val} (ht : T k = some t) (hrun : Run inp T t rs v)
    (hno : ¬ HasCurrent inp T σ k) (w : Val) :
    ∃ T' : Tasks, (∀ j, j ≠ k → T' j = T j) ∧ Ranked T' rank ∧ TrueStore T' σ ∧ Eval inp T' k w := by
  refine ⟨fun j => if j = k then some (setLeaf t rs w) else T j, ?_, ?_, ?_, ?_⟩
  · intro j hj; simp [hj]
  · intro j tj hj
    by_cases hjk : j = k
    · subst hjk
      simp at hj
      subst hj
      exact below_setLeaf rs w (hR _ _ ht)
    · simp [hjk] at hj
      exact hR j tj hj
  · intro f hf
    obtain ⟨t', ht', hrep⟩ := hσ f hf
    by_cases hfk : f.key = k
    · rw [hfk, ht] at ht'
      cases ht'
      have hne : f.reads ≠ rs := by
        intro e
        apply hno
        refine ⟨f, hf, hfk, ?_⟩
        intro p hp
        rw [e] at hp
        exact run_reads inp T hrun p hp
      exact ⟨setLeaf t rs w, by simp [hfk], replay_setLeaf_other w (run_replay inp T hrun) hrep hne⟩
    · exact ⟨t', by simp [hfk, ht'], hrep⟩
  · refine Or.inr ⟨setLeaf t rs w, rs, by simp, ?_⟩
    apply run_setLeaf inp T hR w hrun (rank k) (hR _ _ ht)
    intro j hj
    have : j ≠ k := by intro e; subst e; omega
    simp [this]

/-- **B7 for the runs of a build.** Every task that a build ran was forced in that sense: no stored fact matched,
and another acyclic task table that agrees on every other task and keeps every stored fact true gives it any
value at all. This says that the task's own answer could not be known without running it. It does not say that
the answer mattered to what was asked for: a task that asks for a value and then ignores it still has it built. -/
theorem each_run_forced {rank : Key → Nat} (hR : Ranked T rank) {σ σ' : List Fact} {job : Job} {log : Log}
    {out : Out} (h : B inp T σ job σ' log out) (hσ : TrueStore T σ) {j : Key} (hj : (j, Kind.ran) ∈ log)
    (w : Val) : ∃ T' : Tasks, (∀ i, i ≠ j → T' i = T i) ∧ Ranked T' rank ∧ TrueStore T' σ ∧ Eval inp T' j w := by
  obtain ⟨hno, f, hf, hfk, hcur⟩ := runs_only_without_fact inp T h hσ hj
  obtain ⟨t, ht, hrep⟩ := (store_only_grows_true inp T h hσ).1 f hf
  rw [hfk] at ht
  exact necessity inp T hR hσ ht (replay_run inp T hrep hcur) hno w

/-! ## One store for every version: an unchanged key is not rebuilt -/

/-- A run under one assignment of the inputs is a run under another that agrees on the inputs it reads. -/
theorem transfer {inp2 : Key → Val} {t : Task} {rs : List (Key × Val)} {v : Val} (h : Run inp T t rs v) :
    (∀ p ∈ rs, ∀ i, Needs inp T p.1 i → T i = none → inp2 i = inp i) → Run inp2 T t rs v := by
  induction h with
  | done => intro _; exact Run.done
  | @input k next rs v hk hr ih =>
    intro H
    have e : inp2 k = inp k := H (k, inp k) (by simp) k (Needs.refl k) hk
    have h2 : Run inp2 T (next (inp2 k)) rs v := by
      rw [e]; exact ih (fun p hp => H p (List.mem_cons_of_mem _ hp))
    have := Run.input (inp := inp2) hk h2
    rw [e] at this
    exact this
  | @derived k next t rs' rs x v hk hr1 hr2 ih1 ih2 =>
    intro H
    exact Run.derived hk
      (ih1 (fun p hp i hn hi => H (k, x) (by simp) i (Needs.step (x := p.2) hk hr1 hp hn) hi))
      (ih2 (fun p hp => H p (List.mem_cons_of_mem _ hp)))

/-- **B12 A key keeps its value while what it reads keeps its value.** In any version that agrees on the inputs
the key reads, directly or through other keys, the key has the same from-scratch value. So after a change the
device asks again only for keys that read a changed register. -/
theorem eval_transfer {inp2 : Key → Val} {d : Key} {x : Val} (h : Eval inp T d x)
    (H : ∀ i, Needs inp T d i → T i = none → inp2 i = inp i) : Eval inp2 T d x := by
  rcases h with ⟨hk, hv⟩ | ⟨t, rs, hk, hr⟩
  · exact Or.inl ⟨hk, by rw [hv, H d (Needs.refl d) hk]⟩
  · exact Or.inr ⟨t, rs, hk, transfer inp T hr (fun p hp i hn hi =>
      H i (Needs.step (x := p.2) hk hr hp hn) hi)⟩

/-- **B14 A key keeps what it reads while what it reads keeps its value.** In any version that agrees on the inputs
a key reads, the key reads nothing it did not read before. So the registers recorded under an item that was not
looked at again are still the registers under it. -/
theorem needs_transfer {inp2 : Key → Val} {k j : Key} (h2 : Needs inp2 T k j) :
    ∀ {v : Val}, Eval inp T k v → (∀ i, Needs inp T k i → T i = none → inp2 i = inp i) → Needs inp T k j := by
  induction h2 with
  | refl k => intro _ _ _; exact Needs.refl k
  | @step k d j t rs v2 x hk hr2 hp _ ih =>
    intro v hev H
    rcases hev with ⟨hk', _⟩ | ⟨t', rs', hk', hr⟩
    · rw [hk] at hk'; cases hk'
    · rw [hk] at hk'
      cases hk'
      have hr' : Run inp2 T t rs' v :=
        transfer inp T hr (fun p hp' i hn hi => H i (Needs.step (x := p.2) hk hr hp' hn) hi)
      obtain ⟨e, _⟩ := run_det inp2 T hr2 hr'
      rw [e] at hp
      have hd : Eval inp T d x := run_reads inp T hr (d, x) hp
      exact Needs.step hk hr hp (ih hd (fun i hn hi => H i (Needs.step hk hr hp hn) hi))

/-- A matching fact still matches in any version that agrees on the inputs the key reads. -/
theorem unchanged_keeps_fact {inp2 : Key → Val} {σ : List Fact} (hσ : TrueStore T σ) {j : Key}
    (hc : HasCurrent inp T σ j) (H : ∀ i, Needs inp T j i → T i = none → inp2 i = inp i) :
    HasCurrent inp2 T σ j := by
  obtain ⟨f, hf, hfk, hcur⟩ := hc
  obtain ⟨t, ht, hrep⟩ := hσ f hf
  have hrun : Run inp T t f.reads f.result := replay_run inp T hrep hcur
  refine ⟨f, hf, hfk, ?_⟩
  intro p hp
  apply eval_transfer inp T (hcur p hp)
  intro i hn hi
  exact H i (by rw [← hfk]; exact Needs.step (x := p.2) ht hrun hp hn) hi

/-- **B8 Only what changed is rebuilt.** Going from one version (`inp`) to another (`inp2`), on this device or
another, in this branch or another: a key that had a matching fact runs again only if some input it read,
directly or through other keys, has a different value. -/
theorem dirty_only {inp2 : Key → Val} {σ σ' : List Fact} {job : Job} {log : Log} {out : Out}
    (h2 : B inp2 T σ job σ' log out) (hσ : TrueStore T σ) {j : Key} (hj : (j, Kind.ran) ∈ log)
    (hc : HasCurrent inp T σ j) : ∃ i, Needs inp T j i ∧ T i = none ∧ inp2 i ≠ inp i := by
  apply Classical.byContradiction
  intro hn
  have H : ∀ i, Needs inp T j i → T i = none → inp2 i = inp i := by
    intro i hni hi
    apply Classical.byContradiction
    intro hne
    exact hn ⟨i, hni, hi, hne⟩
  exact (minimal inp2 T h2 hσ).1 j hj (unchanged_keeps_fact inp T hσ hc H)

/-- **B10 One store serves every version.** A store filled while building one version is a true store for any
other; the second build is correct and runs only keys with no matching fact. -/
theorem share {inp2 : Key → Val} {σ σ1 σ2 : List Fact} {k k2 : Key} {log1 log2 : Log} {v1 v2 : Val}
    (h1 : B inp T σ (.key k) σ1 log1 (.val v1)) (h2 : B inp2 T σ1 (.key k2) σ2 log2 (.val v2))
    (hσ : TrueStore T σ) :
    Eval inp2 T k2 v2 ∧ ∀ j, (j, Kind.ran) ∈ log2 → ¬ HasCurrent inp2 T σ1 j := by
  have hσ1 := (sound inp T h1 hσ).2.1
  exact ⟨build_correct inp2 T h2 hσ1, (minimal inp2 T h2 hσ1).1⟩

end
end Scene

/-! ## Axiom audit (generated by audit.py) -/
#print axioms Scene.run_det
#print axioms Scene.eval_det
#print axioms Scene.run_reads
#print axioms Scene.run_replay
#print axioms Scene.run_need
#print axioms Scene.replay_run
#print axioms Scene.hasCurrent_mono
#print axioms Scene.sound
#print axioms Scene.build_correct
#print axioms Scene.store_only_grows_true
#print axioms Scene.evict_safe
#print axioms Scene.store_independent
#print axioms Scene.minimal
#print axioms Scene.runs_only_without_fact
#print axioms Scene.replay_below
#print axioms Scene.fact_below
#print axioms Scene.filter_below
#print axioms Scene.ranks
#print axioms Scene.count_le_one_append
#print axioms Scene.ran_disjoint
#print axioms Scene.once
#print axioms Scene.runs_at_most_once
#print axioms Scene.total_reads
#print axioms Scene.total_facts
#print axioms Scene.total_exec
#print axioms Scene.build_total
#print axioms Scene.eval_total
#print axioms Scene.replay_prefix_run
#print axioms Scene.facts_step
#print axioms Scene.needed
#print axioms Scene.asks_only_needed
#print axioms Scene.covers
#print axioms Scene.log_covers_needs
#print axioms Scene.log_registers_exact
#print axioms Scene.full
#print axioms Scene.ran_is_derived
#print axioms Scene.second_build_free
#print axioms Scene.no_run_same_store
#print axioms Scene.reask_free
#print axioms Scene.log_input_iff
#print axioms Scene.log_inputs_exact
#print axioms Scene.replay_setLeaf_other
#print axioms Scene.below_setLeaf
#print axioms Scene.run_agree
#print axioms Scene.run_setLeaf
#print axioms Scene.necessity
#print axioms Scene.each_run_forced
#print axioms Scene.transfer
#print axioms Scene.eval_transfer
#print axioms Scene.needs_transfer
#print axioms Scene.unchanged_keeps_fact
#print axioms Scene.dirty_only
#print axioms Scene.share
