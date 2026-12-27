import SceneBuild
import SceneReconcile

/-!
# SceneMachine: one machine from recorded history to what is on screen

This file joins the three parts into the single state machine the blueprint calls the scene machine.

* The history is a set of events (`Scene.lean`).
* A *view* reads one version of it, with the values under the person's hand over it: the person's screen, the
  room, an agent's camera, or the private view of an agent thread exploring an alternative. Every view reads the
  same events and the same store of facts.
* A view keeps, for each item it shows, what the item's last look answered and what that look read: the
  registers under the item, each with its value. An item is looked at again exactly when one of those registers
  reads another value now, or when it shows nothing yet. A look is one build of the item's key through the
  shared store (`SceneBuild.lean`), and what it answers is one patch at most (`SceneReconcile.lean`). A look
  takes time: it is begun for what the view reads then and may end when the view reads something else.

The first half gives the builder as a function (`buildKey`) and proves it is the relation `B`, so every theorem
about `B` holds of the function the app code is matched against. The second half is the machine and its
invariant:

* M1 `step_inv`, `reach_inv`  every reachable state is valid and its store is true; each item on a surface has
  its from-scratch value in one reading of a version the device holds, with exactly what it reads there recorded
  under it; a surface shows no item that its view does not read;
* M2 `fresh_exact`, `capture_exact`  a view with no item that needs a look shows exactly what it reads, and
  exactly its version when nothing is under the hand (this is when a capture is allowed);
* M3 `looks_run_only_missing`  looks run only tasks with no matching fact, whichever view filled the store;
* M4 `other_views_untouched`, `admit_changes_nothing_seen`  views do not disturb each other, and events arriving
  from elsewhere change nothing on screen until a view turns to them;
* M5 `look_stands`  for any two readings of the registers: an item keeps its value, and the registers under it
  stay the same, while every register recorded under it reads as recorded. So it need not be looked at;
* M6 `looks_exactly`, `changed_iff`, `look_begins_only_listed`, `newly_stale`  a look begins for an item exactly
  when its view reads it, it has no look in progress, and it shows nothing yet or a register under it has another
  value than at its last look; no other item is looked at; and only an item with a changed register
  under it can come to need a look, which is all an index from registers to items is used for;
* M7 `newest_valid`, `can_look_newest`  an event is admitted only when the record of the view it names is held and
  it follows only that view or the version the view started from; then the version of every named view is always
  one a surface can turn to (H33 for the machine);
* M8 `unsettled_has_work`, `pending_can_end`  a view that does not show what it reads has a look to begin or one
  in progress, and a look in progress can always end;
* M9 `fresh_stays`  an item that needs no look keeps what it shows while its view reads the same: a look that
  ends late for it is not taken.

`buildKey_total` is B6 for the function: with fuel above the rank of the key it always answers.

What the machine does not say. A look is one step here, the one at which it ends: the build is made through the
store as it is then. That is the device when it runs one job at a time, adds a job's facts to the store when the
job ends and drops facts only between two jobs, which is the design: the store a job reads is then the same from
its beginning to its end. A look that the store can answer without running a task begins and ends at once. The
order in which looks begin, and how long they take, is outside this file; so is what a surface draws while a
shape is being built, which is `SceneDisplay.tla`. A surface of the design, with the version it reads, is a view
here. The list of items (`roster`) is one function of what a view reads, the same for every view. A camera made
for an ask for findings looks at those findings and not at the items of its version. This file covers it only
when the ask is counted among what the camera reads, as a value that no task reads, and states no theorem for
that case.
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

theorem checkReads_some {bk : KeyBuilder} {rank : Key → Nat} {n : Nat} (hbk : Refines inp T bk)
    (hkey : ∀ d, rank d < n → ∀ σ, TrueStore T σ → ∃ r, bk σ d = some r) :
    ∀ rs : List (Key × Val), (∀ p ∈ rs, rank p.1 < n) → ∀ σ, TrueStore T σ →
      ∃ r, checkReadsWith bk σ rs = some r := by
  intro rs
  induction rs with
  | nil => intro _ σ _; exact ⟨_, rfl⟩
  | cons q rs ih =>
    obtain ⟨d, x⟩ := q
    intro hr σ hσ
    obtain ⟨⟨y, σ1, log1⟩, hb⟩ := hkey d (hr (d, x) (by simp)) σ hσ
    have hσ1 := (sound inp T (hbk _ _ _ _ _ hb) hσ).2.1
    simp only [checkReadsWith, hb]
    by_cases hyx : y = x
    · obtain ⟨⟨b, σ2, log2⟩, hc⟩ := ih (fun p hp => hr p (List.mem_cons_of_mem _ hp)) σ1 hσ1
      simp [hyx, hc]
    · simp [hyx]

theorem tryFacts_some {bk : KeyBuilder} {rank : Key → Nat} {n : Nat} (hbk : Refines inp T bk)
    (hkey : ∀ d, rank d < n → ∀ σ, TrueStore T σ → ∃ r, bk σ d = some r) :
    ∀ fs : List Fact, (∀ f ∈ fs, ∀ p ∈ f.reads, rank p.1 < n) → ∀ σ, TrueStore T σ →
      ∃ r, tryFactsWith bk σ fs = some r := by
  intro fs
  induction fs with
  | nil => intro _ σ _; exact ⟨_, rfl⟩
  | cons f fs ih =>
    intro hr σ hσ
    obtain ⟨⟨b, σ1, log1⟩, hc⟩ := checkReads_some inp T hbk hkey f.reads (hr f (by simp)) σ hσ
    have hσ1 := (sound inp T (checkReads_refines inp T hbk _ _ _ _ _ hc) hσ).2.1
    simp only [tryFactsWith, hc]
    cases b with
    | true => exact ⟨_, rfl⟩
    | false =>
      obtain ⟨⟨r, σ2, log2⟩, ht⟩ := ih (fun g hg => hr g (List.mem_cons_of_mem _ hg)) σ1 hσ1
      simp [ht]

theorem exec_some {bk : KeyBuilder} {rank : Key → Nat} {n : Nat} (hbk : Refines inp T bk)
    (hkey : ∀ d, rank d < n → ∀ σ, TrueStore T σ → ∃ r, bk σ d = some r) :
    ∀ t : Scene.Task, Below rank n t → ∀ σ, TrueStore T σ → ∃ r, execWith bk σ t = some r := by
  intro t
  induction t with
  | done v => intro _ σ _; exact ⟨_, rfl⟩
  | need d next ih =>
    intro hb σ hσ
    simp only [Below] at hb
    obtain ⟨⟨x, σ1, log1⟩, hk⟩ := hkey d hb.1 σ hσ
    have hσ1 := (sound inp T (hbk _ _ _ _ _ hk) hσ).2.1
    obtain ⟨⟨rs, v, σ2, log2⟩, he⟩ := ih x (hb.2 x) σ1 hσ1
    simp [execWith, hk, he]

/-- **B6 for the function.** On a ranked table, with fuel above the rank of the key, `buildKey` always answers.
So `none` from the function means only that the fuel was not above the rank. -/
theorem buildKey_total {rank : Key → Nat} (hR : Ranked T rank) :
    ∀ fuel k, rank k < fuel → ∀ σ, TrueStore T σ → ∃ r, buildKey inp T fuel σ k = some r := by
  intro fuel
  induction fuel with
  | zero => intro k hk; omega
  | succ fuel ih =>
    intro k hk σ hσ
    cases hT : T k with
    | none => simp [buildKey, hT]
    | some t =>
      have hkey : ∀ d, rank d < rank k → ∀ σ, TrueStore T σ → ∃ r, buildKey inp T fuel σ d = some r :=
        fun d hd => ih d (by omega)
      have hbk := buildKey_refines inp T fuel
      have hfb := filter_below T hR hσ k
      simp only [JobBelow] at hfb
      obtain ⟨⟨r1, σ1, log1⟩, hf⟩ := tryFacts_some inp T hbk hkey _ hfb σ hσ
      have hσ1 := (sound inp T (tryFacts_refines inp T hbk k _ _ _ _ _ hf) hσ).2.1
      simp only [buildKey, hT, hf]
      cases r1 with
      | some v => exact ⟨_, rfl⟩
      | none =>
        obtain ⟨⟨rs, v, σ2, log2⟩, he⟩ := exec_some inp T hbk hkey t (hR k t hT) σ1 hσ1
        simp [he]

end Function

/-! ## The machine -/

section Machine
variable (U : Id → Event) (T : Tasks) (roster : (Key → Val) → List Key)

/-- The inputs of a build for version `V`: every register as it reads (unset, which is 0, for a register never
set). Going back writes what a register read as, so a build cannot tell a register that was set back to unset
from one that was never set. -/
def inpOf (V : List Id) (k : Key) : Val := read U V k

/-- Two sets with the same events give the same inputs, so they build the same scene. -/
theorem inpOf_ext {V V' : List Id} (h : ∀ i, i ∈ V ↔ i ∈ V') : inpOf U V = inpOf U V' := by
  funext k
  simp [inpOf, read, value_ext U h k]

/-- What a view reads: the registers of version `W`, with the values `d` that are under the person's hand over
them. A draft is not an event. It is a reading like any other, and it is shown and built by the same steps. -/
def reading (W : List Id) (d : List (Key × Val)) (k : Key) : Val :=
  match d.lookup k with
  | some x => x
  | none => inpOf U W k

/-- With nothing under the hand, a view reads its version. An agent's camera always does. -/
theorem reading_nil (W : List Id) : reading U W [] = inpOf U W := by
  funext k
  simp [reading]

/-- Looks one after another through one store, for one reading of the registers. -/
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

/-- Looks one after another for one reading run each task at most once between them, on a ranked table (B4 for
several looks): a task that several items need is run by the first look that needs it and found by the others. -/
theorem buildAll_once {rank : Key → Nat} (hR : Ranked T rank) {inp : Key → Val} {σ σ' : List Fact}
    {js : List Key} {s : Shown} {log : Log}
    (h : BuildAll T inp σ js σ' s log) : TrueStore T σ → ∀ j, List.count (j, Kind.ran) log ≤ 1 := by
  induction h with
  | nil => intro _ j; simp
  | @cons σ σ1 σ2 k js v s log1 log2 hb hrest ih =>
    intro hσ j
    have hσ1 := (sound inp T hb hσ).2.1
    apply count_le_one_append (once inp T hR hb hσ j) (ih hσ1 j)
    intro h1 h2
    exact buildAll_minimal T hrest hσ1 j h2 ((minimal inp T hb hσ).2 j h1)

/-! ### What a look leaves under its item -/

/-- What a look leaves under its item: the registers in its log, each with the value it read. -/
def readsOf (inp : Key → Val) (log : Log) : List (Key × Val) :=
  (log.filter (fun e => e.2 == Kind.input)).map (fun e => (e.1, inp e.1))

theorem mem_readsOf {inp : Key → Val} {log : Log} {i : Key} {x : Val} :
    (i, x) ∈ readsOf inp log ↔ (i, Kind.input) ∈ log ∧ x = inp i := by
  simp only [readsOf, List.mem_map, List.mem_filter]
  constructor
  · rintro ⟨⟨a, kind⟩, ⟨hm, hk⟩, heq⟩
    simp only [beq_iff_eq] at hk
    simp only [Prod.mk.injEq] at heq
    obtain ⟨rfl, rfl⟩ := heq
    subst hk
    exact ⟨hm, rfl⟩
  · rintro ⟨hm, rfl⟩
    exact ⟨(i, Kind.input), ⟨hm, by simp⟩, rfl⟩

/-- `rs` is exactly what is under `j` in the reading `inp`: the registers `j` reads, directly or through what it
reads, each with its value. -/
def UnderIs (inp : Key → Val) (j : Key) (rs : List (Key × Val)) : Prop :=
  ∀ i x, (i, x) ∈ rs ↔ (Needs inp T j i ∧ T i = none ∧ x = inp i)

/-- What a look leaves under its item is exactly what is under it, whether the look ran tasks or found facts. -/
theorem readsOf_under {inp : Key → Val} {σ σ' : List Fact} {j : Key} {log : Log} {v : Val}
    (h : B inp T σ (.key j) σ' log (.val v)) (hσ : TrueStore T σ) : UnderIs T inp j (readsOf inp log) := by
  intro i x
  rw [mem_readsOf, ← log_inputs_exact inp T h hσ i]
  exact and_assoc

/-- An item needs a look in the reading `inp`: it shows nothing yet, or a register that its last look read has
another value now. -/
def stale (inp : Key → Val) (shown : Shown) (under : Key → List (Key × Val)) (j : Key) : Bool :=
  (get shown j).isNone || (under j).any (fun p => inp p.1 != p.2)

theorem stale_iff {inp : Key → Val} {shown : Shown} {under : Key → List (Key × Val)} {j : Key} :
    stale inp shown under j = true ↔ get shown j = none ∨ ∃ p ∈ under j, inp p.1 ≠ p.2 := by
  simp [stale, List.any_eq_true]

theorem fresh_iff {inp : Key → Val} {shown : Shown} {under : Key → List (Key × Val)} {j : Key} :
    stale inp shown under j = false ↔ (∃ v, get shown j = some v) ∧ ∀ p ∈ under j, inp p.1 = p.2 := by
  cases hg : get shown j with
  | none => simp [stale, hg]
  | some v => simp [stale, hg]

/-- **M5 An item stands while what is under it stands.** `inp` and `inp2` are any two readings of the registers:
two versions, a version and a draft over it, the same view before and after an event. An item that has its
from-scratch value in `inp`, with exactly what it reads there recorded under it, has the same value in `inp2`
when every recorded register reads there as recorded, and the same registers are under it. So it need not be
looked at, and what is recorded under it stays right. -/
theorem look_stands {inp inp2 : Key → Val} {j : Key} {val : Val} {rs : List (Key × Val)}
    (hev : Eval inp T j val) (hrs : UnderIs T inp j rs) (hsame : ∀ p ∈ rs, inp2 p.1 = p.2) :
    Eval inp2 T j val ∧ UnderIs T inp2 j rs := by
  have H : ∀ i, Needs inp T j i → T i = none → inp2 i = inp i :=
    fun i hn ht => hsame (i, inp i) ((hrs i (inp i)).mpr ⟨hn, ht, rfl⟩)
  have hev2 : Eval inp2 T j val := eval_transfer inp T hev H
  have H2 : ∀ i, Needs inp2 T j i → T i = none → inp i = inp2 i :=
    fun i hn ht => (H i (needs_transfer inp T hn hev H) ht).symm
  refine ⟨hev2, fun i x => ?_⟩
  rw [hrs i x]
  constructor
  · rintro ⟨hn, ht, hx⟩
    exact ⟨needs_transfer inp2 T hn hev2 H2, ht, by rw [hx, H i hn ht]⟩
  · rintro ⟨hn, ht, hx⟩
    have hn1 := needs_transfer inp T hn hev H
    exact ⟨hn1, ht, by rw [hx, H i hn1 ht]⟩

/-- **M6 The test is exact.** A recorded register reads another value exactly when a register under the item has
another value than at its last look. A register that was written and reads as before does not count. -/
theorem changed_iff {inp inp2 : Key → Val} {j : Key} {rs : List (Key × Val)} (hrs : UnderIs T inp j rs) :
    (∃ p ∈ rs, inp2 p.1 ≠ p.2) ↔ ∃ i, Needs inp T j i ∧ T i = none ∧ inp2 i ≠ inp i := by
  constructor
  · rintro ⟨⟨i, x⟩, hp, hne⟩
    obtain ⟨hn, ht, hx⟩ := (hrs i x).mp hp
    exact ⟨i, hn, ht, by rw [← hx]; exact hne⟩
  · rintro ⟨i, hn, ht, hne⟩
    exact ⟨(i, inp i), (hrs i (inp i)).mpr ⟨hn, ht, rfl⟩, hne⟩

/-- **M6 Where to search.** When the reading changes, an item that needed no look comes to need one only if a
register recorded under it changed its value. So the device may take the registers whose value changed, find the
items that have one of them under them, and test only those: an index from a register to the items over it is a
way to find them faster and nothing more. -/
theorem newly_stale {inp inp2 : Key → Val} {shown : Shown} {under : Key → List (Key × Val)} {j : Key}
    (h1 : stale inp shown under j = false) (h2 : stale inp2 shown under j = true) :
    ∃ p ∈ under j, inp2 p.1 ≠ inp p.1 := by
  obtain ⟨⟨v, hv⟩, hsame⟩ := fresh_iff.mp h1
  rcases stale_iff.mp h2 with hn | ⟨p, hp, hne⟩
  · rw [hv] at hn; cases hn
  · exact ⟨p, hp, by rw [hsame p hp]; exact hne⟩

/-! ### Views, and the steps of the machine -/

/-- One viewer of the scene: the person's screen, the room, an agent's camera, or an agent thread's private view
of an alternative. -/
structure View where
  /-- The version the viewer has turned to. -/
  version : List Id
  /-- The values under the person's hand, which the viewer reads over its version. -/
  draft : List (Key × Val)
  /-- What its looks have answered so far, item by item: the scene on the surface. -/
  shown : Shown
  /-- For each shown item, the registers that its last look read, directly or through what it read, each with
  the value it had then: what is under the item. -/
  under : Key → List (Key × Val)
  /-- For each item, the reading that a look in progress was begun for: a version and what was under the hand. -/
  pending : Key → Option (List Id × List (Key × Val))

structure Machine where
  /-- Every event this device holds, from every device, agent and branch. -/
  events : List Id
  /-- The facts, shared by every view. -/
  store : List Fact
  /-- The surfaces: the person's screen, the room, each agent's camera. -/
  views : Nat → View
  /-- The record of each named view this device holds: the version the view started from. -/
  records : Nat → Option (List Id)

def setView (views : Nat → View) (v : Nat) (w : View) : Nat → View := fun x => if x = v then w else views x

theorem setView_same (views : Nat → View) (v : Nat) (w : View) : setView views v w v = w := by
  simp [setView]

theorem setView_other (views : Nat → View) {v x : Nat} (w : View) (h : x ≠ v) : setView views v w x = views x := by
  simp [setView, h]

/-- What a view reads now. -/
def seen (w : View) : Key → Val := reading U w.version w.draft

/-- `s` is exactly the from-scratch scene of the reading `inp`: each of its items with its from-scratch value, and
nothing else. The list of items is worked out from the reading, as every other value is. -/
def ShownIs (s : Shown) (inp : Key → Val) : Prop :=
  (∀ j ∈ roster inp, ∃ v, Eval inp T j v ∧ get s j = some v) ∧ ∀ j, j ∉ roster inp → get s j = none

/-- The items a view looks at now: those it reads that need a look and have none in progress. This is the whole
rule for what is looked at: after an event, an undo, a turn to another version, a value under the hand and the
end of a look alike. -/
def toLook (w : View) : List Key :=
  (roster (seen U w)).filter (fun j => stale (seen U w) w.shown w.under j && (w.pending j).isNone)

theorem mem_toLook {w : View} {j : Key} :
    j ∈ toLook U roster w ↔
      j ∈ roster (seen U w) ∧ stale (seen U w) w.shown w.under j = true ∧ w.pending j = none := by
  simp [toLook, List.mem_filter]

/-- The items of `old` that `new` no longer has. -/
def gone (old new : List Key) : List Key := dedup (old.filter (fun j => !new.contains j))

theorem mem_gone {old new : List Key} {j : Key} : j ∈ gone old new ↔ j ∈ old ∧ j ∉ new := by
  simp [gone, mem_dedup, List.mem_filter]

theorem nodup_gone (old new : List Key) : (gone old new).Nodup := nodup_dedup _

def admitted (m : Machine) (i : Id) : Machine :=
  { events := i :: m.events, store := m.store, views := m.views, records := m.records }

def recorded (m : Machine) (v : Nat) (start : List Id) : Machine :=
  { events := m.events, store := m.store, views := m.views,
    records := fun x => if x = v then some start else m.records x }

/-- A view turns to version `V` with `d` under the hand. The items that the new reading does not have leave the
surface in the same step, one `remove` patch each. Nothing else on the surface changes yet. -/
def looking (m : Machine) (v : Nat) (V : List Id) (d : List (Key × Val)) : Machine :=
  { events := m.events, store := m.store, records := m.records,
    views := setView m.views v
      ⟨V, d, applyAll (diff (m.views v).shown []
          (gone (roster (seen U (m.views v))) (roster (reading U V d)))) (m.views v).shown,
        (m.views v).under, (m.views v).pending⟩ }

/-- A look at item `j` begins, for what the view reads now. -/
def began (m : Machine) (v : Nat) (j : Key) : Machine :=
  { events := m.events, store := m.store, records := m.records,
    views := setView m.views v
      ⟨(m.views v).version, (m.views v).draft, (m.views v).shown, (m.views v).under,
        fun x => if x = j then some ((m.views v).version, (m.views v).draft) else (m.views v).pending x⟩ }

/-- A look at item `j` ends and is taken: at most one patch, and what the look read is recorded under the item. -/
def finished (m : Machine) (v : Nat) (j : Key) (σ' : List Fact) (val : Val) (rs : List (Key × Val)) : Machine :=
  { events := m.events, store := σ', records := m.records,
    views := setView m.views v
      ⟨(m.views v).version, (m.views v).draft,
        applyAll (diff (m.views v).shown [(j, val)] [j]) (m.views v).shown,
        fun x => if x = j then rs else (m.views v).under x,
        fun x => if x = j then none else (m.views v).pending x⟩ }

/-- A look at item `j` ends and is not taken: its facts stay in the store and the surface is as it was. -/
def lapsed (m : Machine) (v : Nat) (j : Key) (σ' : List Fact) : Machine :=
  { events := m.events, store := σ', records := m.records,
    views := setView m.views v
      ⟨(m.views v).version, (m.views v).draft, (m.views v).shown, (m.views v).under,
        fun x => if x = j then none else (m.views v).pending x⟩ }

def evicted (m : Machine) (σ0 : List Fact) : Machine :=
  { events := m.events, store := σ0, views := m.views, records := m.records }

inductive Step : Machine → Machine → Prop
  /-- An event is admitted (made here, or received): its dependencies are held and shallower, the record of the
  view it names is held, and it follows only events of that view or of the version the view started from. An event
  that does not meet this yet waits. Every way of making an event is this step: a change, a mark, going back,
  taking an alternative in. -/
  | admit {m : Machine} {i : Id} {start : List Id} :
      (∀ p ∈ deps U i, p ∈ m.events ∧ (U p).depth < (U i).depth) →
      (∀ t ∈ targets U i, isChange U t = true) →
      m.records (U i).view = some start →
      (∀ p ∈ deps U i, p ∈ start ∨ (U p).view = (U i).view) →
      Step m (admitted m i)
  /-- The record of a named view is made here or arrives: the version the view starts from is valid and held. A
  name is recorded once. -/
  | record {m : Machine} {v : Nat} {start : List Id} :
      m.records v = none → Valid U start → (∀ i ∈ start, i ∈ m.events) → Step m (recorded m v start)
  /-- A view comes to read something else: it turns to a version the device holds (the newest, an earlier one,
  another view's), or the values under the person's hand change, or both. -/
  | look {m : Machine} {v : Nat} {V : List Id} {d : List (Key × Val)} :
      Valid U V → (∀ i ∈ V, i ∈ m.events) → Step m (looking U roster m v V d)
  /-- A look at an item begins: the view reads the item, the item needs a look, and it has none in progress. The
  look is for what the view reads at this moment. -/
  | begin {m : Machine} {v : Nat} {j : Key} :
      j ∈ toLook U roster (m.views v) → Step m (began m v j)
  /-- A look ends and is taken. It was made through the shared store for the reading it was begun for, which
  need not be what the view reads by now. It is taken because the view still reads the item and the item still
  needs a look. -/
  | finish {m : Machine} {v : Nat} {j : Key} {W : List Id} {d : List (Key × Val)} {σ' : List Fact} {val : Val}
      {log : Log} :
      (m.views v).pending j = some (W, d) →
      j ∈ roster (seen U (m.views v)) →
      stale (seen U (m.views v)) (m.views v).shown (m.views v).under j = true →
      B (reading U W d) T m.store (.key j) σ' log (.val val) →
      Step m (finished m v j σ' val (readsOf (reading U W d) log))
  /-- A look ends and is not taken: the view no longer reads the item, or the item needs no look any more,
  because every register under it reads again as its last look read it. Its facts stay in the store. -/
  | lapse {m : Machine} {v : Nat} {j : Key} {W : List Id} {d : List (Key × Val)} {σ' : List Fact} {val : Val}
      {log : Log} :
      (m.views v).pending j = some (W, d) →
      (j ∉ roster (seen U (m.views v)) ∨
        stale (seen U (m.views v)) (m.views v).shown (m.views v).under j = false) →
      B (reading U W d) T m.store (.key j) σ' log (.val val) →
      Step m (lapsed m v j σ')
  /-- Facts are dropped to save memory. -/
  | evict {m : Machine} {σ0 : List Fact} : (∀ f ∈ σ0, f ∈ m.store) → Step m (evicted m σ0)
  /-- A job that is no look ends: the build of a shape, made through the shared store for a reading of a version
  the device holds. Its facts, a mesh or a failure among them, are added to the store and no surface changes. -/
  | build {m : Machine} {k : Key} {W : List Id} {d : List (Key × Val)} {σ' : List Fact} {val : Val} {log : Log} :
      B (reading U W d) T m.store (.key k) σ' log (.val val) → Step m (evicted m σ')

structure Inv (m : Machine) : Prop where
  events : Valid U m.events
  views : ∀ v, Valid U (m.views v).version ∧ ∀ i ∈ (m.views v).version, i ∈ m.events
  store : TrueStore T m.store
  /-- Each item on a surface has its from-scratch value in one reading of a version the device holds, and what is
  recorded under it is exactly what it reads there. -/
  shown : ∀ v j val, get (m.views v).shown j = some val →
    ∃ W d, (Valid U W ∧ ∀ i ∈ W, i ∈ m.events) ∧ Eval (reading U W d) T j val ∧
      UnderIs T (reading U W d) j ((m.views v).under j)
  /-- A surface shows no item that its view does not read. -/
  only : ∀ v j, j ∉ roster (seen U (m.views v)) → get (m.views v).shown j = none
  /-- A look in progress is for a version the device holds. -/
  pending : ∀ v j W d, (m.views v).pending j = some (W, d) → Valid U W ∧ ∀ i ∈ W, i ∈ m.events
  /-- Every event held names a view whose record is held. -/
  named : ∀ i ∈ m.events, ∃ start, m.records (U i).view = some start
  /-- Each record held starts from a valid version that is held, and every event that names the view follows only
  events of the view or of that version. -/
  records : ∀ v start, m.records v = some start →
    Valid U start ∧ (∀ i ∈ start, i ∈ m.events) ∧
      ∀ i ∈ m.events, (U i).view = v → ∀ p ∈ deps U i, p ∈ start ∨ (U p).view = v

def init : Machine :=
  { events := [], store := [], records := fun _ => none,
    views := fun _ => { version := [], draft := [], shown := [], under := fun _ => [], pending := fun _ => none } }

theorem init_inv : Inv U T roster init := by
  refine ⟨valid_nil U, fun _ => ⟨valid_nil U, by simp [init]⟩, by intro f hf; simp [init] at hf, ?_, ?_, ?_, ?_, ?_⟩
  · intro v j val h; simp [init, get] at h
  · intro v j _; simp [init, get]
  · intro v j W d h; simp [init] at h
  · intro i hi; simp [init] at hi
  · intro v start h; simp [init] at h

/-- **M1 The invariant is kept by every step.** -/
theorem step_inv {m m' : Machine} (hi : Inv U T roster m) (h : Step U T roster m m') : Inv U T roster m' := by
  cases h with
  | @admit i start0 hd hm hrec hfol =>
    refine ⟨valid_cons U hi.events hd hm, ?_, hi.store, ?_, hi.only, ?_, ?_, ?_⟩
    · intro v
      exact ⟨(hi.views v).1, fun i h => List.mem_cons_of_mem _ ((hi.views v).2 i h)⟩
    · intro v j val hg
      obtain ⟨W, d, ⟨hW, hheld⟩, hev, hu⟩ := hi.shown v j val hg
      exact ⟨W, d, ⟨hW, fun i h => List.mem_cons_of_mem _ (hheld i h)⟩, hev, hu⟩
    · intro v j W d hp
      exact ⟨(hi.pending v j W d hp).1, fun i h => List.mem_cons_of_mem _ ((hi.pending v j W d hp).2 i h)⟩
    · intro x hx
      rcases List.mem_cons.mp hx with e | e
      · subst e; exact ⟨start0, hrec⟩
      · exact hi.named x e
    · intro v start hr
      obtain ⟨hS, hheld, hwf⟩ := hi.records v start hr
      refine ⟨hS, fun x hx => List.mem_cons_of_mem _ (hheld x hx), ?_⟩
      intro x hx hv
      rcases List.mem_cons.mp hx with e | e
      · subst e
        have hsame : start = start0 := by
          have h1 : m.records (U x).view = some start := by rw [hv]; exact hr
          rw [hrec] at h1
          exact (Option.some.inj h1).symm
        subst hsame
        intro p hp
        rw [← hv]
        exact hfol p hp
      · exact hwf x e hv
  | @record v0 start0 hnone hS0 hheld0 =>
    refine ⟨hi.events, hi.views, hi.store, hi.shown, hi.only, hi.pending, ?_, ?_⟩
    · intro x hx
      obtain ⟨start, hr⟩ := hi.named x hx
      have hne : (U x).view ≠ v0 := fun e => by rw [e, hnone] at hr; cases hr
      refine ⟨start, ?_⟩
      simp only [recorded, hne, ↓reduceIte]
      exact hr
    · intro v start hr
      by_cases hv : v = v0
      · subst hv
        have hs : start0 = start := by simpa [recorded] using hr
        subst hs
        refine ⟨hS0, hheld0, ?_⟩
        intro x hx hxv
        obtain ⟨s, hs⟩ := hi.named x hx
        rw [hxv, hnone] at hs
        cases hs
      · have hr' : m.records v = some start := by simpa [recorded, hv] using hr
        exact hi.records v start hr'
  | @look v V d hV hsub =>
    have hget : ∀ j, get (applyAll (diff (m.views v).shown []
        (gone (roster (seen U (m.views v))) (roster (reading U V d)))) (m.views v).shown) j =
        if j ∈ gone (roster (seen U (m.views v))) (roster (reading U V d)) then none
        else get (m.views v).shown j := by
      intro j
      rw [get_diff (m.views v).shown [] _ (nodup_gone _ _) (m.views v).shown (fun _ _ => rfl) j]
      simp [get]
    refine ⟨hi.events, ?_, hi.store, ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact ⟨hV, hsub⟩
      · simp only [looking, setView_other _ _ hx]; exact hi.views x
    · intro x j val hg
      by_cases hx : x = v
      · subst hx
        simp only [looking, setView_same] at hg ⊢
        rw [hget j] at hg
        by_cases hgone : j ∈ gone (roster (seen U (m.views x))) (roster (reading U V d))
        · simp [hgone] at hg
        · simp only [hgone, ↓reduceIte] at hg
          exact hi.shown x j val hg
      · simp only [looking, setView_other _ _ hx] at hg ⊢; exact hi.shown x j val hg
    · intro x j hj
      by_cases hx : x = v
      · subst hx
        simp only [looking, setView_same] at hj ⊢
        have hj' : j ∉ roster (reading U V d) := hj
        rw [hget j]
        by_cases hgone : j ∈ gone (roster (seen U (m.views x))) (roster (reading U V d))
        · simp [hgone]
        · simp only [hgone, ↓reduceIte]
          apply hi.only x j
          intro hold
          exact hgone (mem_gone.mpr ⟨hold, hj'⟩)
      · simp only [looking, setView_other _ _ hx] at hj ⊢; exact hi.only x j hj
    · intro x j W d' hp
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same] at hp; exact hi.pending x j W d' hp
      · simp only [looking, setView_other _ _ hx] at hp; exact hi.pending x j W d' hp
  | @begin v j hj =>
    refine ⟨hi.events, ?_, hi.store, ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [began, setView_same]; exact hi.views x
      · simp only [began, setView_other _ _ hx]; exact hi.views x
    · intro x i val hg
      by_cases hx : x = v
      · subst hx; simp only [began, setView_same] at hg ⊢; exact hi.shown x i val hg
      · simp only [began, setView_other _ _ hx] at hg ⊢; exact hi.shown x i val hg
    · intro x i hn
      by_cases hx : x = v
      · subst hx; simp only [began, setView_same, seen] at hn ⊢; exact hi.only x i hn
      · simp only [began, setView_other _ _ hx] at hn ⊢; exact hi.only x i hn
    · intro x i W d hp
      by_cases hx : x = v
      · subst hx
        simp only [began, setView_same] at hp
        by_cases hij : i = j
        · simp only [hij, ↓reduceIte, Option.some.injEq, Prod.mk.injEq] at hp
          obtain ⟨rfl, _⟩ := hp
          exact hi.views x
        · simp only [hij, ↓reduceIte] at hp
          exact hi.pending x i W d hp
      · simp only [began, setView_other _ _ hx] at hp; exact hi.pending x i W d hp
  | @finish v j W d σ' val log hp hj hst hb =>
    have hσ' := (sound (reading U W d) T hb hi.store).2.1
    have hget : ∀ i, get (applyAll (diff (m.views v).shown [(j, val)] [j]) (m.views v).shown) i =
        if i = j then some val else get (m.views v).shown i := by
      intro i
      rw [get_diff (m.views v).shown [(j, val)] [j] (by simp) (m.views v).shown (fun _ _ => rfl) i]
      by_cases hij : i = j
      · subst hij; simp [get]
      · simp [hij]
    refine ⟨hi.events, ?_, hσ', ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [finished, setView_same]; exact hi.views x
      · simp only [finished, setView_other _ _ hx]; exact hi.views x
    · intro x i val' hg
      by_cases hx : x = v
      · subst hx
        simp only [finished, setView_same] at hg ⊢
        rw [hget i] at hg
        by_cases hij : i = j
        · subst hij
          simp only [↓reduceIte, Option.some.injEq] at hg
          subst hg
          simp only [↓reduceIte]
          exact ⟨W, d, hi.pending x i W d hp, build_correct (reading U W d) T hb hi.store,
            readsOf_under T hb hi.store⟩
        · simp only [hij, ↓reduceIte] at hg ⊢
          exact hi.shown x i val' hg
      · simp only [finished, setView_other _ _ hx] at hg ⊢; exact hi.shown x i val' hg
    · intro x i hn
      by_cases hx : x = v
      · subst hx
        simp only [finished, setView_same, seen] at hn ⊢
        rw [hget i]
        have hij : i ≠ j := fun e => hn (e ▸ hj)
        simp only [hij, ↓reduceIte]
        exact hi.only x i hn
      · simp only [finished, setView_other _ _ hx] at hn ⊢; exact hi.only x i hn
    · intro x i W' d' hp'
      by_cases hx : x = v
      · subst hx
        simp only [finished, setView_same] at hp'
        by_cases hij : i = j
        · simp [hij] at hp'
        · simp only [hij, ↓reduceIte] at hp'
          exact hi.pending x i W' d' hp'
      · simp only [finished, setView_other _ _ hx] at hp'; exact hi.pending x i W' d' hp'
  | @lapse v j W d σ' val log hp _ hb =>
    have hσ' := (sound (reading U W d) T hb hi.store).2.1
    refine ⟨hi.events, ?_, hσ', ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [lapsed, setView_same]; exact hi.views x
      · simp only [lapsed, setView_other _ _ hx]; exact hi.views x
    · intro x i val' hg
      by_cases hx : x = v
      · subst hx; simp only [lapsed, setView_same] at hg ⊢; exact hi.shown x i val' hg
      · simp only [lapsed, setView_other _ _ hx] at hg ⊢; exact hi.shown x i val' hg
    · intro x i hn
      by_cases hx : x = v
      · subst hx; simp only [lapsed, setView_same, seen] at hn ⊢; exact hi.only x i hn
      · simp only [lapsed, setView_other _ _ hx] at hn ⊢; exact hi.only x i hn
    · intro x i W' d' hp'
      by_cases hx : x = v
      · subst hx
        simp only [lapsed, setView_same] at hp'
        by_cases hij : i = j
        · simp [hij] at hp'
        · simp only [hij, ↓reduceIte] at hp'
          exact hi.pending x i W' d' hp'
      · simp only [lapsed, setView_other _ _ hx] at hp'; exact hi.pending x i W' d' hp'
  | evict hsub =>
    exact ⟨hi.events, hi.views, evict_safe T hi.store hsub, hi.shown, hi.only, hi.pending, hi.named, hi.records⟩
  | @build k W d σ' val log hb =>
    exact ⟨hi.events, hi.views, (sound (reading U W d) T hb hi.store).2.1, hi.shown, hi.only, hi.pending, hi.named,
      hi.records⟩

/-- The states the machine can reach. -/
inductive Reach : Machine → Prop
  | init : Reach init
  | step {m m' : Machine} : Reach m → Step U T roster m m' → Reach m'

/-- **M1 Every reachable state** is valid and has a true store. Each item on a surface has its from-scratch value
in one reading of a version the device holds, with exactly what it reads there recorded under it; a surface shows
no item that its view does not read; and the record of every view an event names is held. -/
theorem reach_inv {m : Machine} (h : Reach U T roster m) : Inv U T roster m := by
  induction h with
  | init => exact init_inv U T roster
  | step _ hs ih => exact step_inv U T roster ih hs

/-- A view is settled when it shows exactly what it reads: its own version, with what is under the hand. A
capture is taken only from a settled view with nothing under the hand, which then shows exactly its version
(`reading_nil`). -/
def Settled (m : Machine) (v : Nat) : Prop := ShownIs T roster (m.views v).shown (seen U (m.views v))

/-- **M2 A view with no item that needs a look shows exactly what it reads.** This is when a capture is allowed.
The items may have been looked at one by one, for different versions and in any order, and looks may still be in
progress for other readings: what counts is only that no item the view reads needs a look now. -/
theorem fresh_exact {m : Machine} {v : Nat} (hi : Inv U T roster m)
    (h : ∀ j ∈ roster (seen U (m.views v)), stale (seen U (m.views v)) (m.views v).shown (m.views v).under j = false) :
    Settled U T roster m v := by
  refine ⟨fun j hj => ?_, hi.only v⟩
  obtain ⟨⟨val, hg⟩, hsame⟩ := fresh_iff.mp (h j hj)
  obtain ⟨W, d, _, hev, hu⟩ := hi.shown v j val hg
  exact ⟨val, (look_stands T hev hu hsame).1, hg⟩

/-- **M2 for a picture.** A view with nothing under the hand and no item that needs a look shows exactly the
from-scratch scene of its version. An agent's camera never has anything under the hand. -/
theorem capture_exact {m : Machine} {v : Nat} (hi : Inv U T roster m) (hd : (m.views v).draft = [])
    (h : ∀ j ∈ roster (inpOf U (m.views v).version),
      stale (inpOf U (m.views v).version) (m.views v).shown (m.views v).under j = false) :
    ShownIs T roster (m.views v).shown (inpOf U (m.views v).version) := by
  have hs : seen U (m.views v) = inpOf U (m.views v).version := by
    simp only [seen, hd]
    exact reading_nil U _
  have := fresh_exact U T roster (v := v) hi (by rw [hs]; exact h)
  simp only [Settled, hs] at this
  exact this

/-- **M8 A view that does not show what it reads always has a look to begin or one in progress.** So no wrong
scene can stay on a surface with nothing left that would correct it. -/
theorem unsettled_has_work {m : Machine} {v : Nat} (hi : Inv U T roster m) (h : ¬ Settled U T roster m v) :
    ∃ j, j ∈ roster (seen U (m.views v)) ∧
      stale (seen U (m.views v)) (m.views v).shown (m.views v).under j = true ∧
      ((∃ p, (m.views v).pending j = some p) ∨ Step U T roster m (began m v j)) := by
  apply Classical.byContradiction
  intro hno
  apply h
  apply fresh_exact U T roster hi
  intro j hj
  cases hs : stale (seen U (m.views v)) (m.views v).shown (m.views v).under j with
  | false => rfl
  | true =>
    exfalso
    apply hno
    refine ⟨j, hj, hs, ?_⟩
    cases hp : (m.views v).pending j with
    | some p => exact Or.inl ⟨p, rfl⟩
    | none => exact Or.inr (Step.begin (mem_toLook U roster |>.mpr ⟨hj, hs, hp⟩))

/-- **M8 A look in progress can always end**, on a ranked table: it is taken or it is not, and either way the
item has no look in progress afterwards. -/
theorem pending_can_end {rank : Key → Nat} (hR : Ranked T rank) {m : Machine} {v : Nat} {j : Key} {W : List Id}
    {d : List (Key × Val)} (hi : Inv U T roster m) (hp : (m.views v).pending j = some (W, d)) :
    ∃ m', Step U T roster m m' ∧ (m'.views v).pending j = none := by
  obtain ⟨σ', log, val, hb⟩ :=
    build_total (reading U W d) T hR (rank j + 1) j (Nat.lt_succ_self _) m.store hi.store
  by_cases hj : j ∈ roster (seen U (m.views v)) ∧
      stale (seen U (m.views v)) (m.views v).shown (m.views v).under j = true
  · exact ⟨_, Step.finish hp hj.1 hj.2 hb, by simp [finished, setView_same]⟩
  · refine ⟨_, Step.lapse hp ?_ hb, by simp [lapsed, setView_same]⟩
    by_cases hr : j ∈ roster (seen U (m.views v))
    · right
      cases hs : stale (seen U (m.views v)) (m.views v).shown (m.views v).under j with
      | false => rfl
      | true => exact absurd ⟨hr, hs⟩ hj
    · exact Or.inl hr

/-- **M3 Looks run only what no view has built before.** The store is shared, so a task with a matching fact is
not run again, whichever view, version or agent thread recorded it. This holds for any reading and any list of
items looked at one after another. -/
theorem looks_run_only_missing {m : Machine} {inp : Key → Val} {js : List Key} {σ' : List Fact} {s : Shown}
    {log : Log} (hi : Inv U T roster m) (hb : BuildAll T inp m.store js σ' s log) :
    ∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent inp T m.store j :=
  buildAll_minimal T hb hi.store

/-- **M6 Exactly these items are looked at.** A look begins for an item exactly when the view reads it, it has no
look in progress, and it shows nothing yet or a register under it has another value in what the view reads now
than in the reading of its last look. No other item is built or patched, and none of these is left out. -/
theorem looks_exactly {m : Machine} {v : Nat} (hi : Inv U T roster m) (j : Key) :
    j ∈ toLook U roster (m.views v) ↔
      j ∈ roster (seen U (m.views v)) ∧ (m.views v).pending j = none ∧
        (get (m.views v).shown j = none ∨
          ∃ W d, (Valid U W ∧ ∀ i ∈ W, i ∈ m.events) ∧ UnderIs T (reading U W d) j ((m.views v).under j) ∧
            ∃ i, Needs (reading U W d) T j i ∧ T i = none ∧ seen U (m.views v) i ≠ reading U W d i) := by
  rw [mem_toLook, stale_iff]
  constructor
  · rintro ⟨hj, hs, hp⟩
    refine ⟨hj, hp, ?_⟩
    cases hg : get (m.views v).shown j with
    | none => exact Or.inl rfl
    | some val =>
      obtain ⟨W, d, hW, _, hu⟩ := hi.shown v j val hg
      rcases hs with hn | hc
      · rw [hg] at hn; cases hn
      · exact Or.inr ⟨W, d, hW, hu, (changed_iff T hu).mp hc⟩
  · rintro ⟨hj, hp, hn | ⟨W, d, _, hu, hc⟩⟩
    · exact ⟨hj, Or.inl hn, hp⟩
    · exact ⟨hj, Or.inr ((changed_iff T hu).mpr hc), hp⟩

/-- **M6 A look is in progress only for an item that was to be looked at**, and for what its view read when the
look began. The two steps that end a look, `finish` and `lapse`, need a look in progress, so no other item is
looked at. The step `build` is the build of a shape: which shape is built, and when, is checked in the TLA+ models
`SceneJobs` and `SceneDisplay`. -/
theorem look_begins_only_listed {m m' : Machine} (h : Step U T roster m m') {v : Nat} {j : Key}
    {p : List Id × List (Key × Val)} (hp : (m'.views v).pending j = some p) :
    (m.views v).pending j = some p ∨
      (j ∈ toLook U roster (m.views v) ∧ p = ((m.views v).version, (m.views v).draft)) := by
  cases h with
  | admit _ _ _ _ => exact Or.inl hp
  | record _ _ _ => exact Or.inl hp
  | @look v0 V d _ _ =>
    by_cases hx : v = v0
    · subst hx; simp only [looking, setView_same] at hp; exact Or.inl hp
    · simp only [looking, setView_other _ _ hx] at hp; exact Or.inl hp
  | @begin v0 j0 hj0 =>
    by_cases hx : v = v0
    · subst hx
      simp only [began, setView_same] at hp
      by_cases hij : j = j0
      · subst hij
        simp only [↓reduceIte, Option.some.injEq] at hp
        exact Or.inr ⟨hj0, hp.symm⟩
      · simp only [hij, ↓reduceIte] at hp; exact Or.inl hp
    · simp only [began, setView_other _ _ hx] at hp; exact Or.inl hp
  | @finish v0 j0 W0 d0 σ' val log _ _ _ _ =>
    by_cases hx : v = v0
    · subst hx
      simp only [finished, setView_same] at hp
      by_cases hij : j = j0
      · simp [hij] at hp
      · simp only [hij, ↓reduceIte] at hp; exact Or.inl hp
    · simp only [finished, setView_other _ _ hx] at hp; exact Or.inl hp
  | @lapse v0 j0 W0 d0 σ' val log _ _ _ =>
    by_cases hx : v = v0
    · subst hx
      simp only [lapsed, setView_same] at hp
      by_cases hij : j = j0
      · simp [hij] at hp
      · simp only [hij, ↓reduceIte] at hp; exact Or.inl hp
    · simp only [lapsed, setView_other _ _ hx] at hp; exact Or.inl hp
  | evict _ => exact Or.inl hp
  | build _ => exact Or.inl hp

/-- **M9 An item that needs no look is left alone.** While its view reads the same, an item that needs no look
keeps its value and what is recorded under it, whatever looks begin or end and whatever arrives. So an item that
shows what its view reads never goes back to an earlier value: a look that ends late for it is not taken. -/
theorem fresh_stays {m m' : Machine} (h : Step U T roster m m') {v : Nat} {j : Key}
    (hv : seen U (m'.views v) = seen U (m.views v))
    (hf : stale (seen U (m.views v)) (m.views v).shown (m.views v).under j = false)
    (hj : j ∈ roster (seen U (m.views v))) :
    get (m'.views v).shown j = get (m.views v).shown j ∧ (m'.views v).under j = (m.views v).under j := by
  cases h with
  | admit _ _ _ _ => exact ⟨rfl, rfl⟩
  | record _ _ _ => exact ⟨rfl, rfl⟩
  | @look v0 V d _ _ =>
    by_cases hx : v = v0
    · subst hx
      have hV : reading U V d = seen U (m.views v) := by simpa [looking, setView_same, seen] using hv
      have hng : j ∉ gone (roster (seen U (m.views v))) (roster (reading U V d)) := by
        intro hg
        exact (mem_gone.mp hg).2 (hV ▸ hj)
      have hget := get_diff (m.views v).shown [] _
        (nodup_gone (roster (seen U (m.views v))) (roster (reading U V d))) (m.views v).shown (fun _ _ => rfl) j
      simp only [hng, ↓reduceIte] at hget
      simp only [looking, setView_same]
      exact ⟨hget, trivial⟩
    · rw [show (looking U roster m v0 V d).views v = m.views v from setView_other _ _ hx]
      exact ⟨rfl, rfl⟩
  | @begin v0 j0 _ =>
    by_cases hx : v = v0
    · subst hx
      rw [show (began m v j0).views v = _ from setView_same _ _ _]
      exact ⟨rfl, rfl⟩
    · rw [show (began m v0 j0).views v = m.views v from setView_other _ _ hx]
      exact ⟨rfl, rfl⟩
  | @finish v0 j0 W0 d0 σ' val log _ _ hst _ =>
    by_cases hx : v = v0
    · subst hx
      have hij : j ≠ j0 := by
        intro e
        subst e
        rw [hf] at hst
        cases hst
      have hget := get_diff (m.views v).shown [(j0, val)] [j0] (by simp) (m.views v).shown (fun _ _ => rfl) j
      simp only [List.mem_singleton, hij, ↓reduceIte] at hget
      rw [show (finished m v j0 σ' val (readsOf (reading U W0 d0) log)).views v = _ from setView_same _ _ _]
      exact ⟨hget, by simp [hij]⟩
    · rw [show (finished m v0 j0 σ' val (readsOf (reading U W0 d0) log)).views v = m.views v from
        setView_other _ _ hx]
      exact ⟨rfl, rfl⟩
  | @lapse v0 j0 W0 d0 σ' val log _ _ _ =>
    by_cases hx : v = v0
    · subst hx
      rw [show (lapsed m v j0 σ').views v = _ from setView_same _ _ _]
      exact ⟨rfl, rfl⟩
    · rw [show (lapsed m v0 j0 σ').views v = m.views v from setView_other _ _ hx]
      exact ⟨rfl, rfl⟩
  | evict _ => exact ⟨rfl, rfl⟩
  | build _ => exact ⟨rfl, rfl⟩

/-- **M4 Views do not disturb each other.** A step taken for one view leaves every other view as it was. -/
theorem other_views_untouched {m m' : Machine} (h : Step U T roster m m') :
    ∃ v, ∀ x, x ≠ v → m'.views x = m.views x := by
  cases h with
  | admit _ _ _ _ => exact ⟨0, fun _ _ => rfl⟩
  | record _ _ _ => exact ⟨0, fun _ _ => rfl⟩
  | @look v _ _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | @begin v _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | @finish v _ _ _ _ _ _ _ _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | @lapse v _ _ _ _ _ _ _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | evict _ => exact ⟨0, fun _ _ => rfl⟩
  | build _ => exact ⟨0, fun _ _ => rfl⟩

/-- **M4 Arriving events change nothing on screen.** Admitting an event leaves every view and the store as they
were; a view changes only when it turns or a look of its own ends. -/
theorem admit_changes_nothing_seen (m : Machine) (i : Id) :
    (admitted m i).views = m.views ∧ (admitted m i).store = m.store :=
  ⟨rfl, rfl⟩

/-- **M7 A view can always be shown.** Whatever arrived, and in whatever order, the version this device works out
for a named view it has the record of is a valid version that it holds (H33 for the machine). -/
theorem newest_valid {m : Machine} (hi : Inv U T roster m) {v : Nat} {start : List Id}
    (hr : m.records v = some start) :
    Valid U (viewVersion U m.events start v) ∧ ∀ i ∈ viewVersion U m.events start v, i ∈ m.events := by
  obtain ⟨hS, hheld, hwf⟩ := hi.records v start hr
  refine ⟨view_valid U hi.events hS hwf, ?_⟩
  intro i hi'
  rcases (mem_viewVersion U).mp hi' with h | ⟨h, _⟩
  · exact hheld i h
  · exact h

/-- **M7** So any surface can turn to it, whatever is under the hand. -/
theorem can_look_newest {m : Machine} (hi : Inv U T roster m) {v : Nat} {start : List Id}
    (hr : m.records v = some start) (x : Nat) (d : List (Key × Val)) :
    Step U T roster m (looking U roster m x (viewVersion U m.events start v) d) :=
  Step.look (newest_valid U T roster hi hr).1 (newest_valid U T roster hi hr).2

end Machine
end Scene

/-! ## Axiom audit (generated by audit.py) -/
#print axioms Scene.checkReads_refines
#print axioms Scene.tryFacts_refines
#print axioms Scene.exec_refines
#print axioms Scene.buildKey_refines
#print axioms Scene.buildKey_correct
#print axioms Scene.checkReads_some
#print axioms Scene.tryFacts_some
#print axioms Scene.exec_some
#print axioms Scene.buildKey_total
#print axioms Scene.inpOf_ext
#print axioms Scene.reading_nil
#print axioms Scene.buildAll_sound
#print axioms Scene.buildAll_minimal
#print axioms Scene.buildAll_once
#print axioms Scene.mem_readsOf
#print axioms Scene.readsOf_under
#print axioms Scene.stale_iff
#print axioms Scene.fresh_iff
#print axioms Scene.look_stands
#print axioms Scene.changed_iff
#print axioms Scene.newly_stale
#print axioms Scene.setView_same
#print axioms Scene.setView_other
#print axioms Scene.mem_toLook
#print axioms Scene.mem_gone
#print axioms Scene.nodup_gone
#print axioms Scene.init_inv
#print axioms Scene.step_inv
#print axioms Scene.reach_inv
#print axioms Scene.fresh_exact
#print axioms Scene.capture_exact
#print axioms Scene.unsettled_has_work
#print axioms Scene.pending_can_end
#print axioms Scene.looks_run_only_missing
#print axioms Scene.looks_exactly
#print axioms Scene.look_begins_only_listed
#print axioms Scene.fresh_stays
#print axioms Scene.other_views_untouched
#print axioms Scene.admit_changes_nothing_seen
#print axioms Scene.newest_valid
#print axioms Scene.can_look_newest
