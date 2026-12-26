import SceneBuild
import SceneReconcile

/-!
# SceneMachine: one machine from recorded history to what is on screen

This file joins the three parts into the single state machine the blueprint calls the scene machine.

* The history is a set of events (`Scene.lean`).
* A *view* looks at one version of it: the person's screen, or the private view of an agent thread exploring an
  alternative. Every view reads the same events and the same store of facts.
* Presenting a view builds its keys with the builder (`SceneBuild.lean`) and patches the screen with the least
  list of patches (`SceneReconcile.lean`).

The first half gives the builder as a function (`buildKey`) and proves it is the relation `B`, so every theorem
about `B` holds of the function the app code is matched against. The second half is the machine and its
invariant:

* M1 `step_inv`, `reach_inv`  every reachable state is valid, its store is true, and what each view shows is
  exactly the from-scratch scene of one version the machine holds, never a mixture;
* M2 `present_exact`    after presenting, a view shows exactly its own version (this is when a capture is allowed);
* M3 `present_runs_only_missing`  presenting runs only tasks with no matching fact, whichever view filled the store;
* M4 `other_views_untouched`, `admit_changes_nothing_seen`  views do not disturb each other, and events arriving
  from elsewhere change nothing on screen until a view looks at them;
* M5 `present_changed_exact`  after a change, building and patching only the items that read a changed register
  shows exactly the new version.
-/
namespace Scene

/-! ## The builder as a function -/

section Function
variable (inp : Key → Val) (T : Tasks)

abbrev KeyBuilder := List Fact → Key → Option (Val × List Fact × Log)

def checkReadsWith (bk : KeyBuilder) : List Fact → List (Key × Val) → Option (Bool × List Fact × Log)
  | σ, [] => some (true, σ, [])
  | σ, (d, x) :: rs =>
    match bk σ d with
    | none => none
    | some (y, σ1, log1) =>
      if y = x then
        match checkReadsWith bk σ1 rs with
        | none => none
        | some (b, σ2, log2) => some (b, σ2, log1 ++ log2)
      else some (false, σ1, log1)

def tryFactsWith (bk : KeyBuilder) : List Fact → List Fact → Option (Option Val × List Fact × Log)
  | σ, [] => some (none, σ, [])
  | σ, f :: fs =>
    match checkReadsWith bk σ f.reads with
    | none => none
    | some (true, σ1, log1) => some (some f.result, σ1, log1)
    | some (false, σ1, log1) =>
      match tryFactsWith bk σ1 fs with
      | none => none
      | some (r, σ2, log2) => some (r, σ2, log1 ++ log2)

def execWith (bk : KeyBuilder) : List Fact → Task → Option (List (Key × Val) × Val × List Fact × Log)
  | σ, .done v => some ([], v, σ, [])
  | σ, .need d next =>
    match bk σ d with
    | none => none
    | some (x, σ1, log1) =>
      match execWith bk σ1 (next x) with
      | none => none
      | some (rs, v, σ2, log2) => some ((d, x) :: rs, v, σ2, log1 ++ log2)

/-- The builder. `fuel` bounds the depth of the dependency chain; `none` means the bound was too small. -/
def buildKey : Nat → KeyBuilder
  | 0, _, _ => none
  | fuel + 1, σ, k =>
    match T k with
    | none => some (inp k, σ, [(k, .input)])
    | some t =>
      match tryFactsWith (buildKey fuel) σ (σ.filter (fun f => f.key == k)) with
      | none => none
      | some (some v, σ1, log1) => some (v, σ1, log1 ++ [(k, .hit)])
      | some (none, σ1, log1) =>
        match execWith (buildKey fuel) σ1 t with
        | none => none
        | some (rs, v, σ2, log2) => some (v, ⟨k, rs, v⟩ :: σ2, log1 ++ log2 ++ [(k, .ran)])

def Refines (bk : KeyBuilder) : Prop :=
  ∀ σ k v σ' log, bk σ k = some (v, σ', log) → B inp T σ (.key k) σ' log (.val v)

theorem checkReads_refines {bk : KeyBuilder} (hbk : Refines inp T bk) :
    ∀ (rs : List (Key × Val)) (σ : List Fact) (b : Bool) (σ' : List Fact) (log : Log),
      checkReadsWith bk σ rs = some (b, σ', log) → B inp T σ (.reads rs) σ' log (.ok b) := by
  intro rs
  induction rs with
  | nil =>
    intro σ b σ' log h
    simp only [checkReadsWith, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, rfl, rfl⟩ := h
    exact B.readsNil
  | cons q rs ih =>
    obtain ⟨d, x⟩ := q
    intro σ b σ' log h
    simp only [checkReadsWith] at h
    cases hb : bk σ d with
    | none => simp [hb] at h
    | some r =>
      obtain ⟨y, σ1, log1⟩ := r
      simp only [hb] at h
      by_cases hyx : y = x
      · subst hyx
        simp only [↓reduceIte] at h
        cases hc : checkReadsWith bk σ1 rs with
        | none => simp [hc] at h
        | some r2 =>
          obtain ⟨b2, σ2, log2⟩ := r2
          simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
          obtain ⟨rfl, rfl, rfl⟩ := h
          exact B.readsSame (hbk _ _ _ _ _ hb) (ih _ _ _ _ hc)
      · simp only [hyx, ↓reduceIte, Option.some.injEq, Prod.mk.injEq] at h
        obtain ⟨rfl, rfl, rfl⟩ := h
        exact B.readsDiffer (hbk _ _ _ _ _ hb) hyx

theorem tryFacts_refines {bk : KeyBuilder} (hbk : Refines inp T bk) (k : Key) :
    ∀ (fs : List Fact) (σ : List Fact) (r : Option Val) (σ' : List Fact) (log : Log),
      tryFactsWith bk σ fs = some (r, σ', log) →
      B inp T σ (.facts k fs) σ' log (match r with | some v => .hit v | none => .miss) := by
  intro fs
  induction fs with
  | nil =>
    intro σ r σ' log h
    simp only [tryFactsWith, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, rfl, rfl⟩ := h
    exact B.factsNil
  | cons f fs ih =>
    intro σ r σ' log h
    simp only [tryFactsWith] at h
    cases hc : checkReadsWith bk σ f.reads with
    | none => simp [hc] at h
    | some c =>
      obtain ⟨b, σ1, log1⟩ := c
      cases b with
      | true =>
        simp only [hc, Option.some.injEq, Prod.mk.injEq] at h
        obtain ⟨rfl, rfl, rfl⟩ := h
        exact B.factsHit (checkReads_refines inp T hbk _ _ _ _ _ hc)
      | false =>
        simp only [hc] at h
        cases ht : tryFactsWith bk σ1 fs with
        | none => simp [ht] at h
        | some r2 =>
          obtain ⟨r', σ2, log2⟩ := r2
          simp only [ht, Option.some.injEq, Prod.mk.injEq] at h
          obtain ⟨rfl, rfl, rfl⟩ := h
          exact B.factsNext (checkReads_refines inp T hbk _ _ _ _ _ hc) (ih _ _ _ _ ht)

theorem exec_refines {bk : KeyBuilder} (hbk : Refines inp T bk) :
    ∀ (t : Task) (σ : List Fact) (rs : List (Key × Val)) (v : Val) (σ' : List Fact) (log : Log),
      execWith bk σ t = some (rs, v, σ', log) → B inp T σ (.exec t) σ' log (.ran rs v) := by
  intro t
  induction t with
  | done v0 =>
    intro σ rs v σ' log h
    simp only [execWith, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := h
    exact B.execDone
  | need d next ih =>
    intro σ rs v σ' log h
    simp only [execWith] at h
    cases hb : bk σ d with
    | none => simp [hb] at h
    | some r =>
      obtain ⟨x, σ1, log1⟩ := r
      simp only [hb] at h
      cases he : execWith bk σ1 (next x) with
      | none => simp [he] at h
      | some r2 =>
        obtain ⟨rs2, v2, σ2, log2⟩ := r2
        simp only [he, Option.some.injEq, Prod.mk.injEq] at h
        obtain ⟨rfl, rfl, rfl, rfl⟩ := h
        exact B.execNeed (hbk _ _ _ _ _ hb) (ih x _ _ _ _ _ he)

/-- **The function is the relation.** Whatever `buildKey` returns is a derivation of `B`, so B1–B10 hold of it. -/
theorem buildKey_refines : ∀ fuel, Refines inp T (buildKey inp T fuel) := by
  intro fuel
  induction fuel with
  | zero => intro σ k v σ' log h; simp [buildKey] at h
  | succ fuel ih =>
    intro σ k v σ' log h
    simp only [buildKey] at h
    cases hT : T k with
    | none =>
      simp only [hT, Option.some.injEq, Prod.mk.injEq] at h
      obtain ⟨rfl, rfl, rfl⟩ := h
      exact B.keyInput hT
    | some t =>
      simp only [hT] at h
      cases hf : tryFactsWith (buildKey inp T fuel) σ (σ.filter (fun f => f.key == k)) with
      | none => simp [hf] at h
      | some r =>
        obtain ⟨r1, σ1, log1⟩ := r
        have hfacts := tryFacts_refines inp T ih k _ _ _ _ _ hf
        cases r1 with
        | some v1 =>
          simp only [hf, Option.some.injEq, Prod.mk.injEq] at h
          obtain ⟨rfl, rfl, rfl⟩ := h
          exact B.keyHit hT hfacts
        | none =>
          simp only [hf] at h
          cases he : execWith (buildKey inp T fuel) σ1 t with
          | none => simp [he] at h
          | some r2 =>
            obtain ⟨rs, v2, σ2, log2⟩ := r2
            simp only [he, Option.some.injEq, Prod.mk.injEq] at h
            obtain ⟨rfl, rfl, rfl⟩ := h
            exact B.keyRun hT hfacts (exec_refines inp T ih _ _ _ _ _ _ he)

/-- Correctness of the function, as the app uses it. -/
theorem buildKey_correct {fuel : Nat} {σ σ' : List Fact} {k : Key} {v : Val} {log : Log}
    (h : buildKey inp T fuel σ k = some (v, σ', log)) (hσ : TrueStore T σ) :
    Eval inp T k v ∧ TrueStore T σ' ∧ ∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent inp T σ j :=
  have hb := buildKey_refines inp T fuel σ k v σ' log h
  ⟨build_correct inp T hb hσ, (store_only_grows_true inp T hb hσ).1, (minimal inp T hb hσ).1⟩

end Function

/-! ## The machine -/

section Machine
variable (U : Id → Event) (T : Tasks) (roster : List Id → List Key)

/-- The inputs of a build for version `V`: every register as it reads (unset, which is 0, for a register never
set). Going back writes what a register read as, so a build cannot tell a register that was set back to unset
from one that was never set. -/
def inpOf (V : List Id) (k : Key) : Val := read U V k

/-- Two sets with the same events give the same inputs, so they build the same scene. -/
theorem inpOf_ext {V V' : List Id} (h : ∀ i, i ∈ V ↔ i ∈ V') : inpOf U V = inpOf U V' := by
  funext k
  simp [inpOf, read, value_ext U h k]

/-- Build the keys of a draw list one after another through one store. -/
inductive BuildAll (inp : Key → Val) : List Fact → List Key → List Fact → Shown → Log → Prop
  | nil {σ : List Fact} : BuildAll inp σ [] σ [] []
  | cons {σ σ1 σ2 : List Fact} {j : Key} {js : List Key} {v : Val} {s : Shown} {log1 log2 : Log} :
      B inp T σ (.key j) σ1 log1 (.val v) → BuildAll inp σ1 js σ2 s log2 →
      BuildAll inp σ (j :: js) σ2 ((j, v) :: s) (log1 ++ log2)

theorem buildAll_sound {inp : Key → Val} {σ σ' : List Fact} {js : List Key} {s : Shown} {log : Log}
    (h : BuildAll T inp σ js σ' s log) :
    TrueStore T σ → TrueStore T σ' ∧ (∀ f ∈ σ, f ∈ σ') ∧
      (∀ j ∈ js, ∃ v, Eval inp T j v ∧ get s j = some v) ∧ (∀ j, j ∉ js → get s j = none) := by
  induction h with
  | nil => intro hσ; exact ⟨hσ, fun _ h => h, by simp, by intro j _; simp [get]⟩
  | @cons σ σ1 σ2 j js v s log1 log2 hb _ ih =>
    intro hσ
    obtain ⟨hev, hσ1, hsub1⟩ := sound inp T hb hσ
    simp only [Good] at hev
    obtain ⟨hσ2, hsub2, hall, hnone⟩ := ih hσ1
    refine ⟨hσ2, fun f hf => hsub2 f (hsub1 f hf), ?_, ?_⟩
    · intro i hi
      by_cases hij : i = j
      · subst hij; exact ⟨v, hev, by simp [get_cons]⟩
      · rcases List.mem_cons.mp hi with e | e
        · exact absurd e hij
        · obtain ⟨w, hw, hg⟩ := hall i e
          exact ⟨w, hw, by rw [get_cons]; simp [hij, hg]⟩
    · intro i hi
      have hij : i ≠ j := fun e => hi (by simp [e])
      have hi' : i ∉ js := fun e => hi (List.mem_cons_of_mem _ e)
      rw [get_cons]; simp [hij, hnone i hi']

theorem buildAll_minimal {inp : Key → Val} {σ σ' : List Fact} {js : List Key} {s : Shown} {log : Log}
    (h : BuildAll T inp σ js σ' s log) :
    TrueStore T σ → ∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent inp T σ j := by
  induction h with
  | nil => intro _ j hj; simp at hj
  | @cons σ σ1 σ2 j js v s log1 log2 hb _ ih =>
    intro hσ i hi
    obtain ⟨_, hσ1, hsub1⟩ := sound inp T hb hσ
    rcases List.mem_append.mp hi with e | e
    · exact (minimal inp T hb hσ).1 i e
    · exact fun hc => ih hσ1 i e (hasCurrent_mono inp T hsub1 hc)

/-- One viewer of the scene: the person's screen, or an agent thread's private view of an alternative. -/
structure View where
  version : List Id
  shown : Shown

structure Machine where
  /-- Every event this device holds, from every device, agent and branch. -/
  events : List Id
  /-- The facts, shared by every view. -/
  store : List Fact
  views : Nat → View

def setView (views : Nat → View) (v : Nat) (w : View) : Nat → View := fun x => if x = v then w else views x

theorem setView_same (views : Nat → View) (v : Nat) (w : View) : setView views v w v = w := by
  simp [setView]

theorem setView_other (views : Nat → View) {v x : Nat} (w : View) (h : x ≠ v) : setView views v w x = views x := by
  simp [setView, h]

/-- `s` is exactly the from-scratch scene of version `W`: each item of its roster with its from-scratch value,
and nothing else. -/
def ShownIs (s : Shown) (W : List Id) : Prop :=
  (∀ j ∈ roster W, ∃ v, Eval (inpOf U W) T j v ∧ get s j = some v) ∧ ∀ j, j ∉ roster W → get s j = none

def admitted (m : Machine) (i : Id) : Machine :=
  { events := i :: m.events, store := m.store, views := m.views }

def looking (m : Machine) (v : Nat) (V : List Id) : Machine :=
  { events := m.events, store := m.store, views := setView m.views v ⟨V, (m.views v).shown⟩ }

def presented (m : Machine) (v : Nat) (σ' : List Fact) (s : Shown) (ks : List Key) : Machine :=
  { events := m.events, store := σ',
    views := setView m.views v ⟨(m.views v).version, applyAll (diff (m.views v).shown s ks) (m.views v).shown⟩ }

def evicted (m : Machine) (σ0 : List Fact) : Machine :=
  { events := m.events, store := σ0, views := m.views }

inductive Step : Machine → Machine → Prop
  /-- An event is admitted (made here, or received): its dependencies are held and shallower. -/
  | admit {m : Machine} {i : Id} :
      (∀ p ∈ deps U i, p ∈ m.events ∧ (U p).depth < (U i).depth) →
      (∀ t ∈ targets U i, isChange U t = true) →
      Step m (admitted m i)
  /-- A view turns to a version the device holds: the newest, an earlier one (rewind), or a merge. -/
  | look {m : Machine} {v : Nat} {V : List Id} :
      Valid U V → (∀ i ∈ V, i ∈ m.events) → Step m (looking m v V)
  /-- A view presents its version: build its items through the shared store, then patch the screen. -/
  | present {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log} {ks : List Key} :
      BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log →
      ks.Nodup → (∀ j, j ∉ ks → get (m.views v).shown j = none ∧ get s j = none) →
      Step m (presented m v σ' s ks)
  /-- Facts are dropped to save memory. -/
  | evict {m : Machine} {σ0 : List Fact} : (∀ f ∈ σ0, f ∈ m.store) → Step m (evicted m σ0)

structure Inv (m : Machine) : Prop where
  events : Valid U m.events
  views : ∀ v, Valid U (m.views v).version ∧ ∀ i ∈ (m.views v).version, i ∈ m.events
  store : TrueStore T m.store
  shown : ∀ v, ∃ W, Valid U W ∧ (∀ i ∈ W, i ∈ m.events) ∧ ShownIs U T roster (m.views v).shown W

def init : Machine := { events := [], store := [], views := fun _ => { version := [], shown := [] } }

theorem init_inv (h0 : roster [] = []) : Inv U T roster init := by
  refine ⟨valid_nil U, fun _ => ⟨valid_nil U, by simp [init]⟩, by intro f hf; simp [init] at hf, ?_⟩
  intro v
  refine ⟨[], valid_nil U, by simp, ?_, ?_⟩
  · intro j hj; rw [h0] at hj; simp at hj
  · intro j _; simp [init, get]

/-- What a view shows after it presents: exactly its own version. -/
theorem present_shows {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log} {ks : List Key}
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log)
    (hnd : ks.Nodup) (hcover : ∀ j, j ∉ ks → get (m.views v).shown j = none ∧ get s j = none)
    (hσ : TrueStore T m.store) :
    ShownIs U T roster (applyAll (diff (m.views v).shown s ks) (m.views v).shown) (m.views v).version := by
  obtain ⟨_, _, hall, hnone⟩ := buildAll_sound T hb hσ
  have hex := diff_exact (m.views v).shown s ks hnd hcover
  constructor
  · intro j hj
    obtain ⟨w, hw, hg⟩ := hall j hj
    exact ⟨w, hw, by rw [hex j, hg]⟩
  · intro j hj
    rw [hex j]
    exact hnone j hj

/-- **M1 The invariant is kept by every step.** -/
theorem step_inv {m m' : Machine} (hi : Inv U T roster m) (h : Step U T roster m m') : Inv U T roster m' := by
  cases h with
  | admit hd hm =>
    refine ⟨valid_cons U hi.events hd hm, ?_, hi.store, ?_⟩
    · intro v
      exact ⟨(hi.views v).1, fun i h => List.mem_cons_of_mem _ ((hi.views v).2 i h)⟩
    · intro v
      obtain ⟨W, hW, hsub, hs⟩ := hi.shown v
      exact ⟨W, hW, fun i h => List.mem_cons_of_mem _ (hsub i h), hs⟩
  | @look v V hV hsub =>
    refine ⟨hi.events, ?_, hi.store, ?_⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact ⟨hV, hsub⟩
      · simp only [looking, setView_other _ _ hx]; exact hi.views x
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact hi.shown x
      · simp only [looking, setView_other _ _ hx]; exact hi.shown x
  | @present v σ' s log ks hb hnd hcover =>
    obtain ⟨hσ', _, _, _⟩ := buildAll_sound T hb hi.store
    refine ⟨hi.events, ?_, hσ', ?_⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [presented, setView_same]; exact hi.views x
      · simp only [presented, setView_other _ _ hx]; exact hi.views x
    · intro x
      by_cases hx : x = v
      · subst hx
        simp only [presented, setView_same]
        exact ⟨(m.views x).version, (hi.views x).1, (hi.views x).2,
          present_shows U T roster hb hnd hcover hi.store⟩
      · simp only [presented, setView_other _ _ hx]; exact hi.shown x
  | evict hsub => exact ⟨hi.events, hi.views, evict_safe T hi.store hsub, hi.shown⟩

/-- The states the machine can reach. -/
inductive Reach : Machine → Prop
  | init : Reach init
  | step {m m' : Machine} : Reach m → Step U T roster m m' → Reach m'

/-- **M1 Every reachable state** is valid, has a true store, and shows in each view exactly one version. -/
theorem reach_inv (h0 : roster [] = []) {m : Machine} (h : Reach U T roster m) : Inv U T roster m := by
  induction h with
  | init => exact init_inv U T roster h0
  | step _ hs ih => exact step_inv U T roster ih hs

/-- A view is settled when it shows exactly its own version. A capture is taken only from a settled view. -/
def Settled (m : Machine) (v : Nat) : Prop := ShownIs U T roster (m.views v).shown (m.views v).version

/-- **M2 Presenting settles the view**, so a capture taken then is a picture of exactly that version. -/
theorem present_exact {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log} {ks : List Key}
    (hi : Inv U T roster m)
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log)
    (hnd : ks.Nodup) (hcover : ∀ j, j ∉ ks → get (m.views v).shown j = none ∧ get s j = none) :
    Settled U T roster (presented m v σ' s ks) v := by
  simp only [Settled, presented, setView_same]
  exact present_shows U T roster hb hnd hcover hi.store

/-- **M3 Presenting runs only what no view has built before.** The store is shared, so a task with a matching
fact is not run again, whichever view, version or agent thread recorded it. -/
theorem present_runs_only_missing {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log}
    (hi : Inv U T roster m)
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log) :
    ∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent (inpOf U (m.views v).version) T m.store j :=
  buildAll_minimal T hb hi.store

/-- **M5 Only what changed is looked at.** A screen shows exactly version `W` and its view turns to `W'`. `ks`
lists the items to look at again. Every other item is in both versions or in neither, and reads no register whose
value differs between them. Building only the listed items that `W'` has (`js`), and patching only the listed
keys, makes the screen show exactly `W'`. The work is in proportion to what changed, not to the size of the
scene. -/
theorem present_changed_exact {old : Shown} {W W' : List Id} {σ σ' : List Fact} {js ks : List Key}
    {s : Shown} {log : Log} (hold : ShownIs U T roster old W) (hσ : TrueStore T σ)
    (hb : BuildAll T (inpOf U W') σ js σ' s log) (hnd : ks.Nodup)
    (hjs : ∀ j, j ∈ js ↔ j ∈ ks ∧ j ∈ roster W')
    (hrest : ∀ j, j ∉ ks → (j ∈ roster W ↔ j ∈ roster W') ∧
      ∀ i, Needs (inpOf U W) T j i → T i = none → inpOf U W' i = inpOf U W i) :
    ShownIs U T roster (applyAll (diff old s ks) old) W' := by
  obtain ⟨_, _, hall, hnone⟩ := buildAll_sound T hb hσ
  have hget : ∀ j, get (applyAll (diff old s ks) old) j = if j ∈ ks then get s j else get old j :=
    get_diff old s ks hnd old (fun _ _ => rfl)
  constructor
  · intro j hj
    by_cases hk : j ∈ ks
    · obtain ⟨v, hv, hg⟩ := hall j ((hjs j).mpr ⟨hk, hj⟩)
      exact ⟨v, hv, by rw [hget j]; simp [hk, hg]⟩
    · obtain ⟨hro, hsame⟩ := hrest j hk
      obtain ⟨v, hv, hg⟩ := hold.1 j (hro.mpr hj)
      exact ⟨v, eval_transfer (inpOf U W) T hv hsame, by rw [hget j]; simp [hk, hg]⟩
  · intro j hj
    by_cases hk : j ∈ ks
    · have hnj : j ∉ js := fun h => hj ((hjs j).mp h).2
      rw [hget j]; simp [hk, hnone j hnj]
    · have hnw : j ∉ roster W := fun h => hj ((hrest j hk).1.mp h)
      rw [hget j]; simp [hk, hold.2 j hnw]

/-- **M4 Views do not disturb each other.** A step taken for one view leaves every other view as it was. -/
theorem other_views_untouched {m m' : Machine} (h : Step U T roster m m') :
    ∃ v, ∀ x, x ≠ v → m'.views x = m.views x := by
  cases h with
  | admit _ _ => exact ⟨0, fun _ _ => rfl⟩
  | @look v _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | @present v _ _ _ _ _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | evict _ => exact ⟨0, fun _ _ => rfl⟩

/-- **M4 Arriving events change nothing on screen.** Admitting an event leaves every view and the store as they
were; a view changes only when it looks. -/
theorem admit_changes_nothing_seen (m : Machine) (i : Id) :
    (admitted m i).views = m.views ∧ (admitted m i).store = m.store :=
  ⟨rfl, rfl⟩

end Machine
end Scene

/-! ## Axiom audit (generated by audit.py) -/
#print axioms Scene.checkReads_refines
#print axioms Scene.tryFacts_refines
#print axioms Scene.exec_refines
#print axioms Scene.buildKey_refines
#print axioms Scene.buildKey_correct
#print axioms Scene.inpOf_ext
#print axioms Scene.buildAll_sound
#print axioms Scene.buildAll_minimal
#print axioms Scene.setView_same
#print axioms Scene.setView_other
#print axioms Scene.init_inv
#print axioms Scene.present_shows
#print axioms Scene.step_inv
#print axioms Scene.reach_inv
#print axioms Scene.present_exact
#print axioms Scene.present_runs_only_missing
#print axioms Scene.present_changed_exact
#print axioms Scene.other_views_untouched
#print axioms Scene.admit_changes_nothing_seen
