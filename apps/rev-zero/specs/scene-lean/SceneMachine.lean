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
* M5 `present_changed_exact`, `changed_exact`  after a change, building and patching only the items to look at
  again shows exactly the new version: the shown items that read a register which may read differently, the
  items that are no longer there and the new ones (`affected`). The step `presentChanged` does exactly this, with
  what is under each item taken from the log of its last look;
* M6 `changed_looks_only`  that step builds and patches no other key;
* M7 `newest_valid`, `can_look_newest`  an event is admitted only when the record of the view it names is held and
  it follows only that view or the version the view started from; then the version of every named view is always
  one a surface can turn to (H33 for the machine).

`buildKey_total` is B6 for the function: with fuel above the rank of the key it always answers.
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
variable (U : Id → Event) (T : Tasks) (roster : List Id → List Key)

/-- The inputs of a build for version `V`: every register as it reads (unset, which is 0, for a register never
set). Going back writes what a register read as, so a build cannot tell a register that was set back to unset
from one that was never set. -/
def inpOf (V : List Id) (k : Key) : Val := read U V k

/-- Two sets with the same events give the same inputs, so they build the same scene. -/
theorem inpOf_ext {V V' : List Id} (h : ∀ i, i ∈ V ↔ i ∈ V') : inpOf U V = inpOf U V' := by
  funext k
  simp [inpOf, read, value_ext U h k]

/-- Build the keys of a draw list one after another through one store. `idx` keeps, for each key built, the keys
that the log of its own look lists: what is under it (B13). -/
inductive BuildAll (inp : Key → Val) :
    List Fact → List Key → List Fact → Shown → Log → List (Key × List Key) → Prop
  | nil {σ : List Fact} : BuildAll inp σ [] σ [] [] []
  | cons {σ σ1 σ2 : List Fact} {j : Key} {js : List Key} {v : Val} {s : Shown} {log1 log2 : Log}
      {idx : List (Key × List Key)} :
      B inp T σ (.key j) σ1 log1 (.val v) → BuildAll inp σ1 js σ2 s log2 idx →
      BuildAll inp σ (j :: js) σ2 ((j, v) :: s) (log1 ++ log2) ((j, log1.map Prod.fst) :: idx)

theorem buildAll_sound {inp : Key → Val} {σ σ' : List Fact} {js : List Key} {s : Shown} {log : Log}
    {idx : List (Key × List Key)} (h : BuildAll T inp σ js σ' s log idx) :
    TrueStore T σ → TrueStore T σ' ∧ (∀ f ∈ σ, f ∈ σ') ∧
      (∀ j ∈ js, ∃ v, Eval inp T j v ∧ get s j = some v) ∧ (∀ j, j ∉ js → get s j = none) := by
  induction h with
  | nil => intro hσ; exact ⟨hσ, fun _ h => h, by simp, by intro j _; simp [get]⟩
  | @cons σ σ1 σ2 j js v s log1 log2 idx hb _ ih =>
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
    {idx : List (Key × List Key)} (h : BuildAll T inp σ js σ' s log idx) :
    TrueStore T σ → ∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent inp T σ j := by
  induction h with
  | nil => intro _ j hj; simp at hj
  | @cons σ σ1 σ2 j js v s log1 log2 idx hb _ ih =>
    intro hσ i hi
    obtain ⟨_, hσ1, hsub1⟩ := sound inp T hb hσ
    rcases List.mem_append.mp hi with e | e
    · exact (minimal inp T hb hσ).1 i e
    · exact fun hc => ih hσ1 i e (hasCurrent_mono inp T hsub1 hc)

/-- A present of several items runs each task at most once, on a ranked table (B4 for a whole present). -/
theorem buildAll_once {rank : Key → Nat} (hR : Ranked T rank) {inp : Key → Val} {σ σ' : List Fact}
    {js : List Key} {s : Shown} {log : Log} {idx : List (Key × List Key)}
    (h : BuildAll T inp σ js σ' s log idx) : TrueStore T σ → ∀ j, List.count (j, Kind.ran) log ≤ 1 := by
  induction h with
  | nil => intro _ j; simp
  | @cons σ σ1 σ2 k js v s log1 log2 idx hb hrest ih =>
    intro hσ j
    have hσ1 := (sound inp T hb hσ).2.1
    apply count_le_one_append (once inp T hR hb hσ j) (ih hσ1 j)
    intro h1 h2
    exact buildAll_minimal T hrest hσ1 j h2 ((minimal inp T hb hσ).2 j h1)

/-- What a present records under each key it built is exactly what that key reads now, and it records nothing
under a key it did not build. -/
theorem buildAll_under {inp : Key → Val} {σ σ' : List Fact} {js : List Key} {s : Shown} {log : Log}
    {idx : List (Key × List Key)} (h : BuildAll T inp σ js σ' s log idx) :
    TrueStore T σ →
      (∀ j ∈ js, ∃ rs, idx.lookup j = some rs ∧ ∀ i, i ∈ rs ↔ Needs inp T j i) ∧
      (∀ j, j ∉ js → idx.lookup j = none) := by
  induction h with
  | nil => intro _; exact ⟨by simp, by simp⟩
  | @cons σ σ1 σ2 j js v s log1 log2 idx hb _ ih =>
    intro hσ
    have hσ1 := (sound inp T hb hσ).2.1
    obtain ⟨hall, hnone⟩ := ih hσ1
    constructor
    · intro i hi
      by_cases hij : i = j
      · subst hij
        refine ⟨log1.map Prod.fst, by simp, fun x => ?_⟩
        rw [log_registers_exact inp T hb hσ x]
        simp only [List.mem_map]
        constructor
        · rintro ⟨⟨a, kind⟩, hm, rfl⟩; exact ⟨kind, hm⟩
        · rintro ⟨kind, hm⟩; exact ⟨(x, kind), hm, rfl⟩
      · rcases List.mem_cons.mp hi with e | e
        · exact absurd e hij
        · obtain ⟨rs, hl, hrs⟩ := hall i e
          have hb : (i == j) = false := beq_eq_false_iff_ne.mpr hij
          exact ⟨rs, by rw [List.lookup_cons, hb]; exact hl, hrs⟩
    · intro i hi
      have hij : i ≠ j := fun e => hi (by simp [e])
      have hi' : i ∉ js := fun e => hi (List.mem_cons_of_mem _ e)
      have hb : (i == j) = false := beq_eq_false_iff_ne.mpr hij
      rw [List.lookup_cons, hb]
      exact hnone i hi'

/-- One viewer of the scene: the person's screen, the room, an agent's camera, or an agent thread's private view
of an alternative. -/
structure View where
  /-- The version the viewer has turned to. -/
  version : List Id
  /-- What is on the surface. -/
  shown : Shown
  /-- The version the surface was last made exact for. -/
  drawn : List Id
  /-- For each item on the surface, the keys its last look read: what is under it. -/
  under : Key → List Key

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

/-- `s` is exactly the from-scratch scene of version `W`: each item of its roster with its from-scratch value,
and nothing else. -/
def ShownIs (s : Shown) (W : List Id) : Prop :=
  (∀ j ∈ roster W, ∃ v, Eval (inpOf U W) T j v ∧ get s j = some v) ∧ ∀ j, j ∉ roster W → get s j = none

/-- The items to look at again when a surface that shows the items `old`, with `under` recorded for each, turns
to a version whose items are `new`, and `delta` lists the registers that may read differently: every shown item
with one of those registers under it, every item that is no longer there, and every new item. -/
def affected (old new : List Key) (under : Key → List Key) (delta : List Key) : List Key :=
  dedup (old.filter (fun j => (under j).any (fun i => delta.contains i) || !new.contains j) ++
    new.filter (fun j => !old.contains j))

theorem mem_affected {old new : List Key} {under : Key → List Key} {delta : List Key} {j : Key} :
    j ∈ affected old new under delta ↔
      (j ∈ old ∧ ((∃ i, i ∈ under j ∧ i ∈ delta) ∨ j ∉ new)) ∨ (j ∈ new ∧ j ∉ old) := by
  simp [affected, mem_dedup, List.mem_append, List.mem_filter, List.any_eq_true]

/-- What a view looks at again after a change, and which of those keys it builds: the ones its version has. -/
def lookAt (w : View) (delta : List Key) : List Key :=
  affected (roster w.drawn) (roster w.version) w.under delta

def toBuild (w : View) (delta : List Key) : List Key :=
  (lookAt roster w delta).filter (fun j => (roster w.version).contains j)

def admitted (m : Machine) (i : Id) : Machine :=
  { events := i :: m.events, store := m.store, views := m.views, records := m.records }

def recorded (m : Machine) (v : Nat) (start : List Id) : Machine :=
  { events := m.events, store := m.store, views := m.views,
    records := fun x => if x = v then some start else m.records x }

def looking (m : Machine) (v : Nat) (V : List Id) : Machine :=
  { events := m.events, store := m.store, records := m.records,
    views := setView m.views v ⟨V, (m.views v).shown, (m.views v).drawn, (m.views v).under⟩ }

/-- A view after presenting all of its version: what is under each item is what its look just listed. -/
def presented (m : Machine) (v : Nat) (σ' : List Fact) (s : Shown) (ks : List Key)
    (idx : List (Key × List Key)) : Machine :=
  { events := m.events, store := σ', records := m.records,
    views := setView m.views v
      ⟨(m.views v).version, applyAll (diff (m.views v).shown s ks) (m.views v).shown, (m.views v).version,
        fun j => (idx.lookup j).getD []⟩ }

/-- A view after looking again at `ks` only: an item that was looked at gets what its look listed, and every other
item keeps what was under it. -/
def presentedChanged (m : Machine) (v : Nat) (σ' : List Fact) (s : Shown) (ks : List Key)
    (idx : List (Key × List Key)) : Machine :=
  { events := m.events, store := σ', records := m.records,
    views := setView m.views v
      ⟨(m.views v).version, applyAll (diff (m.views v).shown s ks) (m.views v).shown, (m.views v).version,
        fun j => (idx.lookup j).getD ((m.views v).under j)⟩ }

def evicted (m : Machine) (σ0 : List Fact) : Machine :=
  { events := m.events, store := σ0, views := m.views, records := m.records }

/-- The registers that may read differently on a surface, found from the events alone: those touched by an event
that only one of the two versions has (H34). -/
def deltaOf (w : View) : List Key := touchedSince U w.version w.drawn ++ touchedSince U w.drawn w.version

/-- That list always fits the step `presentChanged`, whichever way the surface turned. -/
theorem deltaOf_covers (w : View) : ∀ k, inpOf U w.version k ≠ inpOf U w.drawn k → k ∈ deltaOf U w :=
  fun _ h => changed_sub_touched_either U h

inductive Step : Machine → Machine → Prop
  /-- An event is admitted (made here, or received): its dependencies are held and shallower, the record of the
  view it names is held, and it follows only events of that view or of the version the view started from. An event
  that does not meet this yet waits. Every way of making an event is this step: a change, a mark, going back,
  taking an alternative in, taking a step back. -/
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
  /-- A view turns to a version the device holds: the newest, an earlier one, or another view's. -/
  | look {m : Machine} {v : Nat} {V : List Id} :
      Valid U V → (∀ i ∈ V, i ∈ m.events) → Step m (looking m v V)
  /-- A view presents all of its version: build its items through the shared store, then patch the surface. -/
  | present {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log} {ks : List Key}
      {idx : List (Key × List Key)} :
      BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log idx →
      ks.Nodup → (∀ j, j ∉ ks → get (m.views v).shown j = none ∧ get s j = none) →
      Step m (presented m v σ' s ks idx)
  /-- A view presents what a change can have touched. `delta` lists every register that reads differently in its
  version than in the version on the surface; it may list more (H34 gives such a list from the events alone). The
  view builds only the items to look at again that its version has, and patches only the items to look at
  again. -/
  | presentChanged {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log}
      {idx : List (Key × List Key)} {delta : List Key} :
      (∀ k, inpOf U (m.views v).version k ≠ inpOf U (m.views v).drawn k → k ∈ delta) →
      BuildAll T (inpOf U (m.views v).version) m.store (toBuild roster (m.views v) delta) σ' s log idx →
      Step m (presentedChanged m v σ' s (lookAt roster (m.views v) delta) idx)
  /-- Facts are dropped to save memory. -/
  | evict {m : Machine} {σ0 : List Fact} : (∀ f ∈ σ0, f ∈ m.store) → Step m (evicted m σ0)

structure Inv (m : Machine) : Prop where
  events : Valid U m.events
  views : ∀ v, Valid U (m.views v).version ∧ ∀ i ∈ (m.views v).version, i ∈ m.events
  store : TrueStore T m.store
  drawn : ∀ v, Valid U (m.views v).drawn ∧ ∀ i ∈ (m.views v).drawn, i ∈ m.events
  /-- What is on a surface is exactly the scene of one version the device holds, never a mixture. -/
  shown : ∀ v, ShownIs U T roster (m.views v).shown (m.views v).drawn
  /-- What is recorded under a shown item is exactly what it reads in that version. -/
  under : ∀ v, ∀ j ∈ roster (m.views v).drawn, ∀ i,
    i ∈ (m.views v).under j ↔ Needs (inpOf U (m.views v).drawn) T j i
  /-- Every event held names a view whose record is held. -/
  named : ∀ i ∈ m.events, ∃ start, m.records (U i).view = some start
  /-- Each record held starts from a valid version that is held, and every event that names the view follows only
  events of the view or of that version. -/
  records : ∀ v start, m.records v = some start →
    Valid U start ∧ (∀ i ∈ start, i ∈ m.events) ∧
      ∀ i ∈ m.events, (U i).view = v → ∀ p ∈ deps U i, p ∈ start ∨ (U p).view = v

def init : Machine :=
  { events := [], store := [], records := fun _ => none,
    views := fun _ => { version := [], shown := [], drawn := [], under := fun _ => [] } }

theorem init_inv (h0 : roster [] = []) : Inv U T roster init := by
  refine ⟨valid_nil U, fun _ => ⟨valid_nil U, by simp [init]⟩, by intro f hf; simp [init] at hf,
    fun _ => ⟨valid_nil U, by simp [init]⟩, ?_, ?_, ?_, ?_⟩
  · intro v
    constructor
    · intro j hj; simp only [init] at hj; rw [h0] at hj; simp at hj
    · intro j _; simp [init, get]
  · intro v j hj
    simp only [init] at hj; rw [h0] at hj; simp at hj
  · intro i hi; simp [init] at hi
  · intro v start h; simp [init] at h

/-- What a view shows after it presents all of its version: exactly that version. -/
theorem present_shows {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log} {ks : List Key}
    {idx : List (Key × List Key)}
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log idx)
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

/-- **M5 Only what changed is looked at.** A surface shows exactly version `W` and its view turns to `W'`. `ks`
lists the items to look at again. Every other key is an item of both versions or of neither, and when it is an
item it reads no register whose value differs between them. Building only the listed items that `W'` has (`js`),
and patching only the listed keys, makes the surface show exactly `W'`. The work is in proportion to what changed,
not to the size of the scene. -/
theorem present_changed_exact {old : Shown} {W W' : List Id} {σ σ' : List Fact} {js ks : List Key}
    {s : Shown} {log : Log} {idx : List (Key × List Key)} (hold : ShownIs U T roster old W)
    (hσ : TrueStore T σ) (hb : BuildAll T (inpOf U W') σ js σ' s log idx) (hnd : ks.Nodup)
    (hjs : ∀ j, j ∈ js ↔ j ∈ ks ∧ j ∈ roster W')
    (hrest : ∀ j, j ∉ ks → (j ∈ roster W ↔ j ∈ roster W') ∧
      (j ∈ roster W → ∀ i, Needs (inpOf U W) T j i → T i = none → inpOf U W' i = inpOf U W i)) :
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
      exact ⟨v, eval_transfer (inpOf U W) T hv (hsame (hro.mpr hj)), by rw [hget j]; simp [hk, hg]⟩
  · intro j hj
    by_cases hk : j ∈ ks
    · have hnj : j ∉ js := fun h => hj ((hjs j).mp h).2
      rw [hget j]; simp [hk, hnone j hnj]
    · have hnw : j ∉ roster W := fun h => hj ((hrest j hk).1.mp h)
      rw [hget j]; simp [hk, hold.2 j hnw]

/-- A key the view does not look at again is an item of both versions or of neither, and when it is an item,
everything it reads has the same value in both. -/
theorem unaffected {m : Machine} {v : Nat} {delta : List Key} (hi : Inv U T roster m)
    (hdelta : ∀ k, inpOf U (m.views v).version k ≠ inpOf U (m.views v).drawn k → k ∈ delta) {j : Key}
    (hj : j ∉ lookAt roster (m.views v) delta) :
    (j ∈ roster (m.views v).drawn ↔ j ∈ roster (m.views v).version) ∧
    (j ∈ roster (m.views v).drawn → ∀ i, Needs (inpOf U (m.views v).drawn) T j i →
      inpOf U (m.views v).version i = inpOf U (m.views v).drawn i) := by
  simp only [lookAt, mem_affected] at hj
  refine ⟨⟨fun h => ?_, fun h => ?_⟩, fun h i hn => ?_⟩
  · apply Classical.byContradiction
    intro hn
    exact hj (Or.inl ⟨h, Or.inr hn⟩)
  · apply Classical.byContradiction
    intro hn
    exact hj (Or.inr ⟨h, hn⟩)
  · apply Classical.byContradiction
    intro hne
    exact hj (Or.inl ⟨h, Or.inl ⟨i, (hi.under v j h i).mpr hn, hdelta i hne⟩⟩)

/-- **M5 as the machine runs it.** After the step that looks only at what a change can have touched, the surface
shows exactly the view's version. -/
theorem changed_exact {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log}
    {idx : List (Key × List Key)} {delta : List Key} (hi : Inv U T roster m)
    (hdelta : ∀ k, inpOf U (m.views v).version k ≠ inpOf U (m.views v).drawn k → k ∈ delta)
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (toBuild roster (m.views v) delta) σ' s log idx) :
    ShownIs U T roster
      (applyAll (diff (m.views v).shown s (lookAt roster (m.views v) delta)) (m.views v).shown)
      (m.views v).version := by
  apply present_changed_exact U T roster (hi.shown v) hi.store hb (nodup_dedup _)
  · intro j
    constructor
    · intro h
      obtain ⟨h1, h2⟩ := List.mem_filter.mp h
      exact ⟨h1, by simpa using h2⟩
    · rintro ⟨h1, h2⟩
      exact List.mem_filter.mpr ⟨h1, by simpa using h2⟩
  · intro j hj
    obtain ⟨hro, hsame⟩ := unaffected U T roster hi hdelta hj
    exact ⟨hro, fun h i hn _ => hsame h i hn⟩

/-- **M1 The invariant is kept by every step.** -/
theorem step_inv {m m' : Machine} (hi : Inv U T roster m) (h : Step U T roster m m') : Inv U T roster m' := by
  cases h with
  | @admit i start0 hd hm hrec hfol =>
    refine ⟨valid_cons U hi.events hd hm, ?_, hi.store, ?_, hi.shown, hi.under, ?_, ?_⟩
    · intro v
      exact ⟨(hi.views v).1, fun i h => List.mem_cons_of_mem _ ((hi.views v).2 i h)⟩
    · intro v
      exact ⟨(hi.drawn v).1, fun i h => List.mem_cons_of_mem _ ((hi.drawn v).2 i h)⟩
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
    refine ⟨hi.events, hi.views, hi.store, hi.drawn, hi.shown, hi.under, ?_, ?_⟩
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
  | @look v V hV hsub =>
    refine ⟨hi.events, ?_, hi.store, ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact ⟨hV, hsub⟩
      · simp only [looking, setView_other _ _ hx]; exact hi.views x
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact hi.drawn x
      · simp only [looking, setView_other _ _ hx]; exact hi.drawn x
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact hi.shown x
      · simp only [looking, setView_other _ _ hx]; exact hi.shown x
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [looking, setView_same]; exact hi.under x
      · simp only [looking, setView_other _ _ hx]; exact hi.under x
  | @present v σ' s log ks idx hb hnd hcover =>
    obtain ⟨hσ', _, _, _⟩ := buildAll_sound T hb hi.store
    obtain ⟨hall, _⟩ := buildAll_under T hb hi.store
    refine ⟨hi.events, ?_, hσ', ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [presented, setView_same]; exact hi.views x
      · simp only [presented, setView_other _ _ hx]; exact hi.views x
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [presented, setView_same]; exact hi.views x
      · simp only [presented, setView_other _ _ hx]; exact hi.drawn x
    · intro x
      by_cases hx : x = v
      · subst hx
        simp only [presented, setView_same]
        exact present_shows U T roster hb hnd hcover hi.store
      · simp only [presented, setView_other _ _ hx]; exact hi.shown x
    · intro x
      by_cases hx : x = v
      · subst hx
        simp only [presented, setView_same]
        intro j hj i
        obtain ⟨rs, hl, hrs⟩ := hall j hj
        simp only [hl, Option.getD_some]
        exact hrs i
      · simp only [presented, setView_other _ _ hx]; exact hi.under x
  | @presentChanged v σ' s log idx delta hdelta hb =>
    obtain ⟨hσ', _, _, _⟩ := buildAll_sound T hb hi.store
    obtain ⟨hall, hnone⟩ := buildAll_under T hb hi.store
    refine ⟨hi.events, ?_, hσ', ?_, ?_, ?_, hi.named, hi.records⟩
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [presentedChanged, setView_same]; exact hi.views x
      · simp only [presentedChanged, setView_other _ _ hx]; exact hi.views x
    · intro x
      by_cases hx : x = v
      · subst hx; simp only [presentedChanged, setView_same]; exact hi.views x
      · simp only [presentedChanged, setView_other _ _ hx]; exact hi.drawn x
    · intro x
      by_cases hx : x = v
      · subst hx
        simp only [presentedChanged, setView_same]
        exact changed_exact U T roster hi hdelta hb
      · simp only [presentedChanged, setView_other _ _ hx]; exact hi.shown x
    · intro x
      by_cases hx : x = v
      · subst hx
        simp only [presentedChanged, setView_same]
        intro j hj i
        by_cases hk : j ∈ lookAt roster (m.views x) delta
        · have hjs : j ∈ toBuild roster (m.views x) delta :=
            List.mem_filter.mpr ⟨hk, by simpa using hj⟩
          obtain ⟨rs, hl, hrs⟩ := hall j hjs
          simp only [hl, Option.getD_some]
          exact hrs i
        · have hnjs : j ∉ toBuild roster (m.views x) delta := fun h => hk (List.mem_filter.mp h).1
          simp only [hnone j hnjs, Option.getD_none]
          obtain ⟨hro, hsame⟩ := unaffected U T roster hi hdelta hk
          have hjd : j ∈ roster (m.views x).drawn := hro.mpr hj
          rw [hi.under x j hjd i]
          obtain ⟨val, hev, _⟩ := (hi.shown x).1 j hjd
          have H : ∀ i', Needs (inpOf U (m.views x).drawn) T j i' → T i' = none →
              inpOf U (m.views x).version i' = inpOf U (m.views x).drawn i' :=
            fun i' hn _ => hsame hjd i' hn
          have hev' : Eval (inpOf U (m.views x).version) T j val :=
            eval_transfer (inpOf U (m.views x).drawn) T hev H
          have H' : ∀ i', Needs (inpOf U (m.views x).version) T j i' → T i' = none →
              inpOf U (m.views x).drawn i' = inpOf U (m.views x).version i' :=
            fun i' hn _ => (hsame hjd i' (needs_transfer (inpOf U (m.views x).drawn) T hn hev H)).symm
          exact ⟨fun hn => needs_transfer (inpOf U (m.views x).version) T hn hev' H',
            fun hn => needs_transfer (inpOf U (m.views x).drawn) T hn hev H⟩
      · simp only [presentedChanged, setView_other _ _ hx]; exact hi.under x
  | evict hsub =>
    exact ⟨hi.events, hi.views, evict_safe T hi.store hsub, hi.drawn, hi.shown, hi.under, hi.named, hi.records⟩

/-- The states the machine can reach. -/
inductive Reach : Machine → Prop
  | init : Reach init
  | step {m m' : Machine} : Reach m → Step U T roster m m' → Reach m'

/-- **M1 Every reachable state** is valid, has a true store, shows on each surface exactly one version, records
under each shown item exactly what it reads, and holds the record of every view an event names. -/
theorem reach_inv (h0 : roster [] = []) {m : Machine} (h : Reach U T roster m) : Inv U T roster m := by
  induction h with
  | init => exact init_inv U T roster h0
  | step _ hs ih => exact step_inv U T roster ih hs

/-- A view is settled when it shows exactly its own version. A capture is taken only from a settled view. -/
def Settled (m : Machine) (v : Nat) : Prop := ShownIs U T roster (m.views v).shown (m.views v).version

/-- **M2 Presenting settles the view**, so a capture taken then is a picture of exactly that version. -/
theorem present_exact {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log} {ks : List Key}
    {idx : List (Key × List Key)} (hi : Inv U T roster m)
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (roster (m.views v).version) σ' s log idx)
    (hnd : ks.Nodup) (hcover : ∀ j, j ∉ ks → get (m.views v).shown j = none ∧ get s j = none) :
    Settled U T roster (presented m v σ' s ks idx) v := by
  simp only [Settled, presented, setView_same]
  exact present_shows U T roster hb hnd hcover hi.store

/-- **M2** Presenting only what a change can have touched settles the view too. -/
theorem changed_settles {m : Machine} {v : Nat} {σ' : List Fact} {s : Shown} {log : Log}
    {idx : List (Key × List Key)} {delta : List Key} (hi : Inv U T roster m)
    (hdelta : ∀ k, inpOf U (m.views v).version k ≠ inpOf U (m.views v).drawn k → k ∈ delta)
    (hb : BuildAll T (inpOf U (m.views v).version) m.store (toBuild roster (m.views v) delta) σ' s log idx) :
    Settled U T roster (presentedChanged m v σ' s (lookAt roster (m.views v) delta) idx) v := by
  simp only [Settled, presentedChanged, setView_same]
  exact changed_exact U T roster hi hdelta hb

/-- **M3 Presenting runs only what no view has built before.** The store is shared, so a task with a matching
fact is not run again, whichever view, version or agent thread recorded it. This holds for any list of keys, so
for both ways of presenting. -/
theorem present_runs_only_missing {m : Machine} {W : List Id} {js : List Key} {σ' : List Fact} {s : Shown}
    {log : Log} {idx : List (Key × List Key)} (hi : Inv U T roster m)
    (hb : BuildAll T (inpOf U W) m.store js σ' s log idx) :
    ∀ j, (j, Kind.ran) ∈ log → ¬ HasCurrent (inpOf U W) T m.store j :=
  buildAll_minimal T hb hi.store

/-- **M6 Nothing else is looked at.** In the step that follows a change, a key is built or patched only if it is
a shown item that reads a register which may read differently, an item that is no longer there, or an item that
was not there. -/
theorem changed_looks_only {m : Machine} {v : Nat} {delta : List Key} (hi : Inv U T roster m) {j : Key}
    (hj : j ∈ lookAt roster (m.views v) delta) :
    (j ∈ roster (m.views v).drawn ∧ ∃ i, Needs (inpOf U (m.views v).drawn) T j i ∧ i ∈ delta) ∨
    j ∉ roster (m.views v).version ∨ j ∉ roster (m.views v).drawn := by
  simp only [lookAt, mem_affected] at hj
  rcases hj with ⟨h, ⟨i, hiu, hid⟩ | hn⟩ | ⟨_, hn⟩
  · exact Or.inl ⟨h, i, (hi.under v j h i).mp hiu, hid⟩
  · exact Or.inr (Or.inl hn)
  · exact Or.inr (Or.inr hn)

/-- **M4 Views do not disturb each other.** A step taken for one view leaves every other view as it was. -/
theorem other_views_untouched {m m' : Machine} (h : Step U T roster m m') :
    ∃ v, ∀ x, x ≠ v → m'.views x = m.views x := by
  cases h with
  | admit _ _ _ _ => exact ⟨0, fun _ _ => rfl⟩
  | record _ _ _ => exact ⟨0, fun _ _ => rfl⟩
  | @look v _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | @present v _ _ _ _ _ _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | @presentChanged v _ _ _ _ _ _ _ => exact ⟨v, fun x hx => setView_other _ _ hx⟩
  | evict _ => exact ⟨0, fun _ _ => rfl⟩

/-- **M4 Arriving events change nothing on screen.** Admitting an event leaves every view and the store as they
were; a view changes only when it looks. -/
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

/-- **M7** So any surface can turn to it. -/
theorem can_look_newest {m : Machine} (hi : Inv U T roster m) {v : Nat} {start : List Id}
    (hr : m.records v = some start) (x : Nat) :
    Step U T roster m (looking m x (viewVersion U m.events start v)) :=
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
#print axioms Scene.buildAll_sound
#print axioms Scene.buildAll_minimal
#print axioms Scene.buildAll_once
#print axioms Scene.buildAll_under
#print axioms Scene.setView_same
#print axioms Scene.setView_other
#print axioms Scene.mem_affected
#print axioms Scene.deltaOf_covers
#print axioms Scene.init_inv
#print axioms Scene.present_shows
#print axioms Scene.present_changed_exact
#print axioms Scene.unaffected
#print axioms Scene.changed_exact
#print axioms Scene.step_inv
#print axioms Scene.reach_inv
#print axioms Scene.present_exact
#print axioms Scene.changed_settles
#print axioms Scene.present_runs_only_missing
#print axioms Scene.changed_looks_only
#print axioms Scene.other_views_untouched
#print axioms Scene.admit_changes_nothing_seen
#print axioms Scene.newest_valid
#print axioms Scene.can_look_newest
