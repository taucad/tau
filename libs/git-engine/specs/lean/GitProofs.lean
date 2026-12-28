import GitRules

/-!
What the rules of `GitRules.lean` guarantee, for every input and any number of writers. The charter's
invariants GI1 to GI8 are named where they are proved.
-/
namespace GitRules

/-! ## One decision at a time -/

/-- GI2: an accepted branch moves from the version the push named, forwards, to something that is there. -/
theorem accept_means (f : RefFacts) (h : admitRef f = .accept) :
    f.pushable = true ∧ f.removes = false ∧ f.expected = true ∧ f.present = true ∧
      (f.isNew = false → f.forward = true) := by
  revert h
  simp only [admitRef]
  repeat' split
  all_goals simp_all

theorem accept_log_grows (f : RefFacts) (h : admitRef f = .accept) (l : f.log = true) (o : f.isNew = false) :
    f.grows = true := by
  revert h
  simp only [admitRef]
  repeat' split
  all_goals simp_all

theorem admitNext_from_refusal (v : Verdict) (h : v ≠ .accept) (l : List Verdict) : l.foldl admitNext v = v := by
  induction l with
  | nil => rfl
  | cons a l ih =>
    have : admitNext v a = v := by cases v <;> simp_all [admitNext] <;> rfl
    rw [List.foldl_cons, this, ih]

/-- GI2, the rest: conflict names, undecided conflicts and numbered versions are refused exactly where they must be. -/
theorem accept_keeps_names (f : RefFacts) (h : admitRef f = .accept) :
    (f.conflictSpace = true → f.conflictName = true) ∧ (f.undecided = true → f.conflictSpace = true) ∧
      (f.numbered = true → f.numberFree = true) := by
  revert h
  simp only [admitRef]
  repeat' split
  all_goals simp_all
  cases h : f.conflictSpace <;> simp_all

/-- And nothing is refused without one of these reasons, so honest work always gets in. -/
theorem honest_accepted (f : RefFacts) (a : f.pushable = true) (b : f.removes = false) (c : f.expected = true)
    (d : f.present = true) (e : f.isNew = true ∨ f.forward = true ∧ (f.log = true → f.grows = true))
    (g : f.conflictSpace = true → f.conflictName = true) (i : f.undecided = true → f.conflictSpace = true)
    (j : f.numbered = true → f.numberFree = true) : admitRef f = .accept := by
  simp only [admitRef]
  repeat' split
  all_goals simp_all

theorem fits_when (f : SizeFacts) (a : f.largestFile ≤ f.fileLimit) (b : f.incoming ≤ f.planLeft)
    (c : f.incoming ≤ f.repositoryLeft) : admitSize f = .fits := by
  simp only [admitSize]
  repeat' split
  all_goals first | rfl | omega

/-- GI3: a push is accepted only when each of its branches is. -/
theorem push_whole (l : List Verdict) (h : l.foldl admitNext .accept = .accept) : ∀ v ∈ l, v = .accept := by
  induction l with
  | nil => simp
  | cons a l ih =>
    have first : admitNext .accept a = a := by cases a <;> rfl
    rw [List.foldl_cons, first] at h
    by_cases ha : a = .accept
    · subst ha
      intro v hv
      cases hv with
      | head => rfl
      | tail _ hv => exact ih h v hv
    · rw [admitNext_from_refusal a ha] at h
      exact absurd h ha

theorem fits_means (f : SizeFacts) (h : admitSize f = .fits) :
    f.largestFile ≤ f.fileLimit ∧ f.incoming ≤ f.planLeft ∧ f.incoming ≤ f.repositoryLeft := by
  revert h
  simp only [admitSize]
  repeat' split
  all_goals simp_all
  all_goals omega

/-- GI1: the client hears "done" only after storage said the manifest was written, or it was read back. -/
theorem confirm_only_after_write (w : Writer) (e : WriterEvent) (count now deadline : Nat)
    (h : (writerStep w e count now deadline).effect = .confirm) :
    (w.phase = .writing ∧ e = .won) ∨ (w.phase = .checking ∧ e = .sawOurs) := by
  revert h
  obtain ⟨phase, left, started⟩ := w
  cases phase <;> cases e <;> simp [writerStep, writeOrStop] <;> (repeat' split) <;> simp_all

/-- The manifest is written only when at most one object was left and it has just been stored, and only in time. -/
theorem write_only_when_stored (w : Writer) (e : WriterEvent) (count now deadline : Nat)
    (h : (writerStep w e count now deadline).effect = .writeManifest) :
    (w.phase = .idle ∧ e = .admitted ∧ count = 0) ∨
      (w.phase = .storing ∧ e = .stored ∧ w.left ≤ 1 ∧ inTime w.started now deadline = true) := by
  revert h
  obtain ⟨phase, left, started⟩ := w
  cases phase <;> cases e <;> simp [writerStep, writeOrStop, inTime] <;> (repeat' split) <;> simp_all

/-- GI4: what a client has after an answer: all it had, and all that was sent. Together that is every listed pack. -/
theorem answer_complete (listed : List Nat) (has : Nat → Bool) (k : Nat) (h : k ∈ listed) :
    has k = true ∨ k ∈ listed.filter (fun p => sendPack true (has p)) := by
  cases hk : has k
  · exact .inr (List.mem_filter.mpr ⟨h, by simp [sendPack, hk]⟩)
  · exact .inl rfl

/-! ## Joining packs keeps their number small -/

/-- Whether some pack is no bigger than all newer ones together. `newer` is what came before the list. -/
def needsJoin (newer : Nat) : List Nat → Bool
  | [] => false
  | size :: older => joinPack newer size || needsJoin (newer + size) older

/-- The sizes after joining, newest first. -/
def joined (newer : Nat) : List Nat → List Nat
  | [] => [newer]
  | size :: older => if needsJoin newer (size :: older) then joined (newer + size) older else newer :: size :: older

/-- Each pack is bigger than all newer ones together. -/
def Steep (newer : Nat) : List Nat → Prop
  | [] => True
  | size :: older => newer < size ∧ Steep (newer + size) older

theorem steep_of_no_need (l : List Nat) : ∀ newer, needsJoin newer l = false → Steep newer l := by
  induction l with
  | nil => intro _ _; trivial
  | cons a l ih =>
    intro n h
    simp [needsJoin, joinPack] at h
    exact ⟨by omega, ih _ h.2⟩

theorem joined_steep (l : List Nat) : ∀ newer, ∃ t rest, joined newer l = t :: rest ∧ Steep t rest := by
  induction l with
  | nil => intro n; exact ⟨n, [], rfl, trivial⟩
  | cons a l ih =>
    intro n
    by_cases h : needsJoin n (a :: l) = true
    · simp only [joined, h, ite_true]; exact ih _
    · simp only [joined, h]
      exact ⟨n, a :: l, rfl, steep_of_no_need _ _ (by simpa using h)⟩

/-- Joining loses no byte. -/
theorem joined_sum (l : List Nat) : ∀ newer, (joined newer l).sum = newer + l.sum := by
  induction l with
  | nil => intro n; simp [joined]
  | cons a l ih =>
    intro n
    simp only [joined]
    split
    · rw [ih]; simp; omega
    · simp

theorem steep_doubles (l : List Nat) : ∀ newer, 1 ≤ newer → Steep newer l → 2 ^ l.length * newer ≤ newer + l.sum := by
  induction l with
  | nil => intro n _ _; simp
  | cons a l ih =>
    intro n hn ⟨ha, hs⟩
    have := ih (n + a) (by omega) hs
    have two : 2 ^ (a :: l).length * n = 2 ^ l.length * (2 * n) := by
      rw [List.length_cons, Nat.pow_succ, Nat.mul_assoc]
    have more : 2 ^ l.length * (2 * n) ≤ 2 ^ l.length * (n + a) := Nat.mul_le_mul_left _ (by omega)
    simp only [List.sum_cons]
    omega

/-- With `n` packs after joining, the repository holds at least 2^(n-1) bytes: 1 GiB is at most 31 packs. -/
theorem few_packs (newest : Nat) (older : List Nat) (h : 1 ≤ newest) :
    2 ^ ((joined newest older).length - 1) ≤ newest + older.sum := by
  obtain ⟨t, rest, e, s⟩ := joined_steep older newest
  have total := joined_sum older newest
  have positive : ∀ (l : List Nat) (n : Nat), 1 ≤ n → ∀ t rest, joined n l = t :: rest → 1 ≤ t := by
    intro l
    induction l with
    | nil => intro n hn t rest e; simp [joined] at e; omega
    | cons a l ih =>
      intro n hn t rest e
      simp only [joined] at e
      split at e
      · exact ih (n + a) (by omega) t rest e
      · simp at e; omega
  have ht := positive older newest h t rest e
  have := steep_doubles rest t ht s
  rw [e] at total ⊢
  simp at total ⊢
  have : 2 ^ rest.length ≤ 2 ^ rest.length * t := Nat.le_mul_of_pos_right _ (by omega)
  omega

/-! ## Any number of servers on one repository -/

/-- Objects by name. `links` gives the names an object refers to. -/
abbrev Name := Nat

inductive Reach (links : Name → List Name) : Name → Name → Prop where
  | here (a) : Reach links a a
  | step {a b c} : b ∈ links a → Reach links b c → Reach links a c

theorem Reach.trans {links : Name → List Name} {a b c : Name} (h : Reach links a b) (g : Reach links b c) :
    Reach links a c := by
  induction h with
  | here => exact g
  | step l _ ih => exact .step l (ih g)

structure Pack where
  objects : List Name
  storedAt : Nat

structure Manifest where
  branch : Nat → Option Name
  packs : List Nat

/-- One server's work on one push or join. It started from the manifest `base`, which it read as `version`. -/
structure Attempt where
  version : Nat
  base : Manifest
  mine : List Nat
  started : Nat

/-- Storage, and what every server is doing. A pack that was deleted stays in `stored`, and `gone` says so. -/
structure World where
  now : Nat
  version : Nat
  manifest : Manifest
  stored : Nat → Option Pack
  gone : Nat → Prop
  condemned : Nat → Prop
  nextKey : Nat
  attempts : Nat → Option Attempt
  /-- Every branch value a client was ever told is saved. -/
  confirmed : Nat → Name → Prop

/-- An object is in one of these packs. -/
def Holds (w : World) (packs : List Nat) (o : Name) : Prop :=
  ∃ k ∈ packs, ∃ p, w.stored k = some p ∧ o ∈ p.objects

/-- Whatever an object in these packs refers to is in them too. -/
def Closed (links : Name → List Name) (w : World) (packs : List Nat) : Prop :=
  ∀ o, Holds w packs o → ∀ l ∈ links o, Holds w packs l

/-- `deadline` and `grace` go into the rules. `slack` is how late a write may land after it was sent, and how far clocks differ. -/
structure Limits where
  deadline : Nat
  slack : Nat
  grace : Nat
  retention : Nat
  enough : deadline + slack ≤ grace

/-- A write that was sent in time and lands within the slack. -/
def LandsInTime (c : Limits) (w : World) (a : Attempt) : Prop :=
  ∃ sent, inTime a.started sent c.deadline = true ∧ w.now ≤ sent + c.slack

/-- The facts of `admitRef` are true of branch `r`, which goes to `new`. -/
def Faithful (links : Name → List Name) (w : World) (packs : List Nat) (f : RefFacts) (r : Nat) (new : Name) : Prop :=
  (f.isNew = true → w.manifest.branch r = none) ∧
  (f.present = true → Holds w packs new) ∧
  (f.forward = true → ∀ old, w.manifest.branch r = some old → Reach links new old)

inductive Step (links : Name → List Name) (c : Limits) : World → World → Prop where
  | time (w : World) (t : Nat) (h : w.now ≤ t) : Step links c w { w with now := t }
  /-- A server starts from a manifest it has in memory. If that is not the newest, it may be anything at all. -/
  | start (w : World) (i v : Nat) (m : Manifest) (hv : v ≤ w.version) (hm : v = w.version → m = w.manifest) :
      Step links c w
        { w with attempts := fun j => if j = i then some ⟨v, m, [], w.now⟩ else w.attempts j }
  | store (w : World) (i : Nat) (a : Attempt) (objects : List Name) (h : w.attempts i = some a) :
      Step links c w
        { w with
          stored := fun k => if k = w.nextKey then some ⟨objects, w.now⟩ else w.stored k
          nextKey := w.nextKey + 1
          attempts := fun j => if j = i then some { a with mine := w.nextKey :: a.mine } else w.attempts j }
  /-- A push lands. Only the objects it brings are checked, never the history. -/
  | push (w : World) (i : Nat) (a : Attempt) (branch : Nat → Option Name) (h : w.attempts i = some a)
      (same : a.version = w.version) (intime : LandsInTime c w a)
      (check : ∀ o, Holds w a.mine o → ∀ l ∈ links o, Holds w (a.mine ++ a.base.packs) l)
      (moves : ∀ r, branch r = w.manifest.branch r ∨
        ∃ f new, branch r = some new ∧ admitRef f = .accept ∧ Faithful links w (a.mine ++ a.base.packs) f r new) :
      Step links c w
        { w with
          version := w.version + 1
          manifest := ⟨branch, a.mine ++ a.base.packs⟩
          attempts := fun j => if j = i then none else w.attempts j
          confirmed := fun r o => w.confirmed r o ∨ branch r = some o }
  /-- Packs are joined. The branches stay; what they reach must be in the new list. -/
  | join (w : World) (i : Nat) (a : Attempt) (packs : List Nat) (h : w.attempts i = some a)
      (same : a.version = w.version) (intime : LandsInTime c w a)
      (from_ : ∀ k ∈ packs, k ∈ a.mine ∨ k ∈ a.base.packs)
      (closed : Closed links w packs)
      (kept : ∀ r o, w.manifest.branch r = some o → Holds w packs o) :
      Step links c w
        { w with
          version := w.version + 1
          manifest := ⟨w.manifest.branch, packs⟩
          attempts := fun j => if j = i then none else w.attempts j }
  /-- A server stops, crashes, or loses the race. -/
  | stop (w : World) (i : Nat) :
      Step links c w { w with attempts := fun j => if j = i then none else w.attempts j }
  /-- A sweep reads the manifest and decides on one stored pack. It may delete it at any later time. -/
  | condemn (w : World) (k : Nat) (p : Pack) (listed retired : Bool) (retiredAt : Nat) (h : w.stored k = some p)
      (hl : k ∈ w.manifest.packs → listed = true)
      (may : mayDelete listed retired p.storedAt retiredAt w.now c.grace c.retention = true) :
      Step links c w { w with condemned := fun j => j = k ∨ w.condemned j }
  | delete (w : World) (k : Nat) (h : w.condemned k) :
      Step links c w { w with gone := fun j => j = k ∨ w.gone j }

structure Good (links : Name → List Name) (c : Limits) (w : World) : Prop where
  present : ∀ k ∈ w.manifest.packs, ∃ p, w.stored k = some p
  closed : Closed links w w.manifest.packs
  tips : ∀ r o, w.manifest.branch r = some o → Holds w w.manifest.packs o
  condemnedFirst : ∀ k, w.gone k → w.condemned k
  condemnedUnlisted : ∀ k, w.condemned k → k ∉ w.manifest.packs
  condemnedLate : ∀ k, w.condemned k → ∀ i a, w.attempts i = some a → k ∈ a.mine →
    a.started + c.deadline + c.slack < w.now
  condemnedKnown : ∀ k, w.condemned k → k < w.nextKey
  storedKnown : ∀ k p, w.stored k = some p → k < w.nextKey
  startedPast : ∀ i a, w.attempts i = some a → a.started ≤ w.now
  mineStored : ∀ i a, w.attempts i = some a → ∀ k ∈ a.mine, ∃ p, w.stored k = some p ∧ a.started ≤ p.storedAt
  baseOld : ∀ i a, w.attempts i = some a → a.version ≤ w.version
  baseSame : ∀ i a, w.attempts i = some a → a.version = w.version → a.base = w.manifest
  confirmedKept : ∀ r o, w.confirmed r o → ∃ new, w.manifest.branch r = some new ∧ Reach links new o

theorem holds_mono {w : World} {a b : List Nat} (h : ∀ k ∈ a, k ∈ b) {o : Name} : Holds w a o → Holds w b o :=
  fun ⟨k, hk, p, hp⟩ => ⟨k, h k hk, p, hp⟩

theorem holds_append {w : World} {a b : List Nat} {o : Name} (h : Holds w (a ++ b) o) : Holds w a o ∨ Holds w b o := by
  obtain ⟨k, hk, p⟩ := h
  cases List.mem_append.mp hk with
  | inl hk => exact .inl ⟨k, hk, p⟩
  | inr hk => exact .inr ⟨k, hk, p⟩

/-- `Holds` looks only at what is stored. -/
theorem holds_same {w v : World} (h : v.stored = w.stored) (packs : List Nat) (o : Name) :
    Holds v packs o ↔ Holds w packs o := by unfold Holds; rw [h]

theorem intime_started {c : Limits} {w : World} {a : Attempt} (h : LandsInTime c w a) :
    w.now ≤ a.started + c.deadline + c.slack := by
  obtain ⟨sent, h1, h2⟩ := h
  simp [inTime] at h1
  omega

theorem good_step (links : Name → List Name) (c : Limits) (w v : World) (g : Good links c w) (s : Step links c w v) :
    Good links c v := by
  cases s with
  | time t h =>
    exact { g with
      condemnedLate := fun k hk i a ha hm => Nat.lt_of_lt_of_le (g.condemnedLate k hk i a ha hm) h
      startedPast := fun i a ha => Nat.le_trans (g.startedPast i a ha) h }
  | start i x m hv hm =>
    have look : ∀ j a, (if j = i then some (⟨x, m, [], w.now⟩ : Attempt) else w.attempts j) = some a →
        a = ⟨x, m, [], w.now⟩ ∨ w.attempts j = some a := by
      intro j a h
      split at h
      · exact .inl (Option.some.inj h).symm
      · exact .inr h
    exact { g with
      condemnedLate := fun k hk j a ha hmine => by
        cases look j a ha with
        | inl e => subst e; cases hmine
        | inr e => exact g.condemnedLate k hk j a e hmine
      startedPast := fun j a ha => by
        cases look j a ha with
        | inl e => subst e; exact Nat.le_refl _
        | inr e => exact g.startedPast j a e
      mineStored := fun j a ha k hk => by
        cases look j a ha with
        | inl e => subst e; cases hk
        | inr e => exact g.mineStored j a e k hk
      baseOld := fun j a ha => by
        cases look j a ha with
        | inl e => subst e; exact hv
        | inr e => exact g.baseOld j a e
      baseSame := fun j a ha hs => by
        cases look j a ha with
        | inl e => subst e; exact hm hs
        | inr e => exact g.baseSame j a e hs }
  | store i a objects h =>
    have old : ∀ k p, w.stored k = some p →
        (if k = w.nextKey then some (⟨objects, w.now⟩ : Pack) else w.stored k) = some p := by
      intro k p hp
      have := g.storedKnown k p hp
      rw [ite_eq_right (by omega)]; exact hp
    have keeps : ∀ packs, (∀ k ∈ packs, ∃ p, w.stored k = some p) → ∀ o,
        Holds { w with
          stored := fun k => if k = w.nextKey then some ⟨objects, w.now⟩ else w.stored k
          nextKey := w.nextKey + 1
          attempts := fun j => if j = i then some { a with mine := w.nextKey :: a.mine } else w.attempts j } packs o ↔
        Holds w packs o := by
      intro packs there o
      constructor
      · intro ⟨k, hk, p, hp, ho⟩
        obtain ⟨q, hq⟩ := there k hk
        have := old k q hq
        simp only at hp
        rw [this] at hp
        exact ⟨k, hk, p, by rw [hq]; exact hp, ho⟩
      · intro ⟨k, hk, p, hp, ho⟩
        exact ⟨k, hk, p, old k p hp, ho⟩
    have look : ∀ j b, (if j = i then some { a with mine := w.nextKey :: a.mine } else w.attempts j) = some b →
        b = { a with mine := w.nextKey :: a.mine } ∨ w.attempts j = some b := by
      intro j b h
      split at h
      · exact .inl (Option.some.inj h).symm
      · exact .inr h
    exact {
      present := fun k hk => (g.present k hk).imp fun p hp => old k p hp
      closed := fun o ho l hl => (keeps _ g.present l).mpr (g.closed o ((keeps _ g.present o).mp ho) l hl)
      tips := fun r o ho => (keeps _ g.present o).mpr (g.tips r o ho)
      condemnedFirst := g.condemnedFirst
      condemnedUnlisted := g.condemnedUnlisted
      condemnedLate := fun k hk j b hb hm => by
        cases look j b hb with
        | inl e =>
          subst e
          cases hm with
          | head => exact absurd (g.condemnedKnown _ hk) (Nat.lt_irrefl _)
          | tail _ hm => exact g.condemnedLate k hk i a h hm
        | inr e => exact g.condemnedLate k hk j b e hm
      condemnedKnown := fun k hk => Nat.lt_succ_of_lt (g.condemnedKnown k hk)
      storedKnown := fun k p hp => by
        show k < w.nextKey + 1
        simp only at hp
        split at hp
        · omega
        · exact Nat.lt_succ_of_lt (g.storedKnown k p hp)
      startedPast := fun j b hb => by
        cases look j b hb with
        | inl e => subst e; exact g.startedPast i a h
        | inr e => exact g.startedPast j b e
      mineStored := fun j b hb k hk => by
        cases look j b hb with
        | inl e =>
          subst e
          cases hk with
          | head => exact ⟨⟨objects, w.now⟩, by simp, g.startedPast i a h⟩
          | tail _ hk => exact (g.mineStored i a h k hk).imp fun p hp => ⟨old k p hp.1, hp.2⟩
        | inr e => exact (g.mineStored j b e k hk).imp fun p hp => ⟨old k p hp.1, hp.2⟩
      baseOld := fun j b hb => by
        cases look j b hb with
        | inl e => subst e; exact g.baseOld i a h
        | inr e => exact g.baseOld j b e
      baseSame := fun j b hb hs => by
        cases look j b hb with
        | inl e => subst e; exact g.baseSame i a h hs
        | inr e => exact g.baseSame j b e hs
      confirmedKept := g.confirmedKept }
  | push i a branch h same intime check moves =>
    have base := g.baseSame i a h same
    have late := intime_started intime
    have look : ∀ j b, (if j = i then none else w.attempts j) = some b → w.attempts j = some b := by
      intro j b h; split at h
      · cases h
      · exact h
    have forward : ∀ r old, w.manifest.branch r = some old → ∃ new, branch r = some new ∧ Reach links new old := by
      intro r old ho
      cases moves r with
      | inl e => exact ⟨old, by rw [e]; exact ho, .here old⟩
      | inr e =>
        obtain ⟨f, new, hb, hf, hn, _, hr⟩ := e
        obtain ⟨_, _, _, _, hfw⟩ := accept_means f hf
        cases hi : f.isNew with
        | true => rw [hn hi] at ho; cases ho
        | false => exact ⟨new, hb, hr (hfw hi) old ho⟩
    have inBase : ∀ {o}, Holds w a.base.packs o → Holds w (a.mine ++ a.base.packs) o :=
      holds_mono fun k hk => List.mem_append_right _ hk
    exact {
      present := fun k hk => by
        cases List.mem_append.mp hk with
        | inl hk => exact (g.mineStored i a h k hk).imp fun _ hp => hp.1
        | inr hk => rw [base] at hk; exact g.present k hk
      closed := fun o ho l hl => by
        cases holds_append ho with
        | inl ho => exact check o ho l hl
        | inr ho => exact inBase (by rw [base] at ho ⊢; exact g.closed o ho l hl)
      tips := fun r o ho => by
        cases moves r with
        | inl e => exact inBase (by rw [base]; exact g.tips r o (by rw [← e]; exact ho))
        | inr e =>
          obtain ⟨f, new, hb, hf, _, hp, _⟩ := e
          have : new = o := by simp only at ho; rw [hb] at ho; exact Option.some.inj ho
          subst this
          exact hp (accept_means f hf).2.2.2.1
      condemnedFirst := g.condemnedFirst
      condemnedUnlisted := fun k hk hm => by
        cases List.mem_append.mp hm with
        | inl hm => have := g.condemnedLate k hk i a h hm; omega
        | inr hm => rw [base] at hm; exact g.condemnedUnlisted k hk hm
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      condemnedKnown := g.condemnedKnown
      storedKnown := g.storedKnown
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineStored := fun j b hb => g.mineStored j b (look j b hb)
      baseOld := fun j b hb => Nat.le_succ_of_le (g.baseOld j b (look j b hb))
      baseSame := fun j b hb hs => by have := g.baseOld j b (look j b hb); simp only at hs; omega
      confirmedKept := fun r o hc => by
        cases hc with
        | inl hc =>
          obtain ⟨old, ho, hr⟩ := g.confirmedKept r o hc
          obtain ⟨new, hn, hr'⟩ := forward r old ho
          exact ⟨new, hn, hr'.trans hr⟩
        | inr hc => exact ⟨o, hc, .here o⟩ }
  | join i a packs h same intime from_ closed kept =>
    have base := g.baseSame i a h same
    have late := intime_started intime
    have look : ∀ j b, (if j = i then none else w.attempts j) = some b → w.attempts j = some b := by
      intro j b h; split at h
      · cases h
      · exact h
    exact {
      present := fun k hk => by
        cases from_ k hk with
        | inl hk => exact (g.mineStored i a h k hk).imp fun _ hp => hp.1
        | inr hk => rw [base] at hk; exact g.present k hk
      closed := closed
      tips := kept
      condemnedFirst := g.condemnedFirst
      condemnedUnlisted := fun k hk hm => by
        cases from_ k hm with
        | inl hm => have := g.condemnedLate k hk i a h hm; omega
        | inr hm => rw [base] at hm; exact g.condemnedUnlisted k hk hm
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      condemnedKnown := g.condemnedKnown
      storedKnown := g.storedKnown
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineStored := fun j b hb => g.mineStored j b (look j b hb)
      baseOld := fun j b hb => Nat.le_succ_of_le (g.baseOld j b (look j b hb))
      baseSame := fun j b hb hs => by have := g.baseOld j b (look j b hb); simp only at hs; omega
      confirmedKept := g.confirmedKept }
  | stop i =>
    have look : ∀ j b, (if j = i then none else w.attempts j) = some b → w.attempts j = some b := by
      intro j b h; split at h
      · cases h
      · exact h
    exact { g with
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineStored := fun j b hb => g.mineStored j b (look j b hb)
      baseOld := fun j b hb => g.baseOld j b (look j b hb)
      baseSame := fun j b hb => g.baseSame j b (look j b hb) }
  | condemn k p listed retired retiredAt h hl may =>
    simp [mayDelete] at may
    exact { g with
      condemnedFirst := fun j hj => .inr (g.condemnedFirst j hj)
      condemnedUnlisted := fun j hj => by
        cases hj with
        | inl e => subst e; intro hm; have := hl hm; simp_all
        | inr hj => exact g.condemnedUnlisted j hj
      condemnedLate := fun j hj i a ha hm => by
        cases hj with
        | inl e =>
          subst e
          obtain ⟨q, hq, hs⟩ := g.mineStored i a ha _ hm
          rw [h] at hq
          cases hq
          have := c.enough
          have := may.1.2
          simp only
          omega
        | inr hj => exact g.condemnedLate j hj i a ha hm
      condemnedKnown := fun j hj => by
        cases hj with
        | inl e => subst e; exact g.storedKnown _ p h
        | inr hj => exact g.condemnedKnown j hj }
  | delete k h =>
    exact { g with
      condemnedFirst := fun j hj => by
        cases hj with
        | inl e => subst e; exact h
        | inr hj => exact g.condemnedFirst j hj }

/-- A repository before its first push. -/
def empty : World :=
  ⟨0, 0, ⟨fun _ => none, []⟩, fun _ => none, fun _ => False, fun _ => False, 0, fun _ => none, fun _ _ => False⟩

theorem good_empty (links : Name → List Name) (c : Limits) : Good links c empty := by
  constructor <;> simp [empty, Closed, Holds]

inductive Reachable (links : Name → List Name) (c : Limits) : World → Prop where
  | empty : Reachable links c empty
  | step {w v} : Reachable links c w → Step links c w v → Reachable links c v

theorem always_good (links : Name → List Name) (c : Limits) (w : World) (h : Reachable links c w) : Good links c w := by
  induction h with
  | empty => exact good_empty links c
  | step _ s ih => exact good_step links c _ _ ih s

theorem closed_reach {links : Name → List Name} {w : World} {packs : List Nat} (h : Closed links w packs) {a b : Name}
    (r : Reach links a b) : Holds w packs a → Holds w packs b := by
  induction r with
  | here => exact id
  | step l _ ih => exact fun ha => ih (h _ ha _ l)

/--
GI1 and GI5. Whatever a client was told is saved, and all it refers to, is in a pack the newest manifest
lists and that nobody deleted. For any number of servers, stale memory, crashes, lost answers and sweeps.
-/
theorem saved_stays (links : Name → List Name) (c : Limits) (w : World) (h : Reachable links c w)
    (r : Nat) (o x : Name) (told : w.confirmed r o) (refers : Reach links o x) :
    ∃ k ∈ w.manifest.packs, ¬ w.gone k ∧ ∃ p, w.stored k = some p ∧ x ∈ p.objects := by
  have g := always_good links c w h
  obtain ⟨new, hn, hr⟩ := g.confirmedKept r o told
  obtain ⟨k, hk, p⟩ := closed_reach g.closed (hr.trans refers) (g.tips r new hn)
  exact ⟨k, hk, fun hg => g.condemnedUnlisted k (g.condemnedFirst k hg) hk, p⟩

/-! ## A device -/

/-- GI6: newer work is brought in only when screen, files and versions agree. -/
theorem lands_on_nothing_unsaved (d : Device) (h : decide' d = .noteTarget) :
    d.unsaved = false ∧ d.unrecorded = false ∧ d.busy = false ∧ d.landing = .ready := by
  revert h
  obtain ⟨live, unsaved, unrecorded, busy, ahead, newest, behind, net, landing⟩ := d
  cases landing <;> cases unsaved <;> cases busy <;> cases unrecorded <;> simp [decide'] <;>
    (repeat' split) <;> simp_all

/-- Nothing is sent while something newer may be there, or while another request is open. -/
theorem sends_only_when_level (d : Device) (h : decide' d = .send) :
    d.behind = false ∧ d.net = .idle ∧ d.live = true ∧ d.unrecorded = false ∧ d.landing = .none := by
  revert h
  obtain ⟨live, unsaved, unrecorded, busy, ahead, newest, behind, net, landing⟩ := d
  cases landing <;> cases net <;> cases unsaved <;> cases busy <;> cases unrecorded <;> cases live <;> cases behind <;>
    cases ahead <;> simp [decide'] <;> intro h <;> cases h

/-- A landing that began is finished before anything else. -/
theorem landing_finishes_first (d : Device) (h : d.landing = .noted) : decide' d = .writeFiles := by
  obtain ⟨live, unsaved, unrecorded, busy, ahead, newest, behind, net, landing⟩ := d
  cases h; rfl

/-- A deletion elsewhere removes the project here only when nothing here is unsent. -/
theorem deletion_keeps_unsent (d : Device) (h : onDeleted d = .removeHere) :
    d.unsaved = false ∧ d.unrecorded = false ∧ d.ahead = false ∧ d.landing ≠ .noted := by
  revert h
  obtain ⟨live, unsaved, unrecorded, busy, ahead, newest, behind, net, landing⟩ := d
  cases landing <;> cases unsaved <;> cases unrecorded <;> cases ahead <;> simp [onDeleted] <;> intro h <;> cases h

/-- The device with where each edit is. Sets of edits stand for the screen, the files, the newest version and the cloud. -/
structure Desk where
  d : Device
  screen : Nat → Prop
  files : Nat → Prop
  head : Nat → Prop
  /-- What is being sent, what was fetched, and the noted target. -/
  sent : Nat → Prop
  fetched : Nat → Prop
  target : Nat → Prop
  cloud : Nat → Prop

/-- What each event does to them. `extra` is what other devices sent. -/
inductive DeskStep : Desk → Desk → Prop where
  | edit (k : Desk) (e : Nat) :
      DeskStep k { k with d := deviceStep k.d .edited, screen := fun x => x = e ∨ k.screen x }
  | save (k : Desk) (h : maySave k.d = true) :
      DeskStep k { k with d := deviceStep k.d .saved, files := k.screen }
  | busy (k : Desk) : DeskStep k { k with d := deviceStep k.d .busyBegan }
  | rest (k : Desk) : DeskStep k { k with d := deviceStep k.d .busyEnded }
  | record (k : Desk) (h : decide' k.d = .record) :
      DeskStep k { k with d := deviceStep k.d .recorded, head := fun x => k.files x ∨ k.head x }
  | send (k : Desk) (h : decide' k.d = .send) :
      DeskStep k { k with d := deviceStep k.d .sendStarted, sent := k.head }
  | sendDone (k : Desk) (h : k.d.net = .sending) :
      DeskStep k { k with d := deviceStep k.d .sendDone, cloud := fun x => k.sent x ∨ k.cloud x }
  | refused (k : Desk) (h : k.d.net = .sending) : DeskStep k { k with d := deviceStep k.d .sendRefused }
  /-- No answer: it may have landed. -/
  | lost (k : Desk) (h : k.d.net = .sending) (landed : Prop) :
      DeskStep k { k with d := deviceStep k.d .sendLost, cloud := fun x => (landed ∧ k.sent x) ∨ k.cloud x }
  | others (k : Desk) (extra : Nat → Prop) :
      DeskStep k { k with d := deviceStep k.d .news, cloud := fun x => extra x ∨ k.cloud x }
  | fetch (k : Desk) (h : decide' k.d = .fetch) : DeskStep k { k with d := deviceStep k.d .fetchStarted }
  | same (k : Desk) (h : k.d.net = .fetching) : DeskStep k { k with d := deviceStep k.d .fetchedNothing }
  | newer (k : Desk) (h : k.d.net = .fetching) :
      DeskStep k { k with d := deviceStep k.d .fetchedNewer, fetched := fun x => k.cloud x ∨ k.fetched x }
  | unreached (k : Desk) (h : k.d.net = .fetching) : DeskStep k { k with d := deviceStep k.d .fetchFailed }
  | note (k : Desk) (h : decide' k.d = .noteTarget) :
      DeskStep k { k with d := deviceStep k.d .targetNoted, target := fun x => k.head x ∨ k.fetched x }
  /-- The cloud's version had all of this one, so it is taken as it is. -/
  | land (k : Desk) (h : k.d.landing = .noted) (all : ∀ x, k.target x → k.cloud x) :
      DeskStep k { k with
        d := deviceStep k.d .landed, files := k.target, head := k.target, screen := fun x => k.screen x ∨ k.target x }
  | landMerge (k : Desk) (h : k.d.landing = .noted) :
      DeskStep k { k with
        d := deviceStep k.d .landedMerge, files := k.target, head := k.target, screen := fun x => k.screen x ∨ k.target x }
  | pause (k : Desk) : DeskStep k { k with d := deviceStep k.d .paused }
  | resume (k : Desk) : DeskStep k { k with d := deviceStep k.d .resumed }

/-- The flags tell the truth: with one off, that place really has everything the place before it has. -/
structure Honest (k : Desk) : Prop where
  saved : k.d.unsaved = false → k.d.landing ≠ .noted → ∀ x, k.screen x → k.files x
  recorded : k.d.unrecorded = false → k.d.landing ≠ .noted → ∀ x, k.files x → k.head x
  noted : k.d.landing = .noted → (∀ x, k.head x → k.target x) ∧ (∀ x, k.files x → k.target x) ∧
    k.d.unrecorded = false ∧ (k.d.unsaved = false → ∀ x, k.screen x → k.target x)
  sent : k.d.net = .sending → k.d.sentNewest = true → ∀ x, k.head x → k.sent x ∨ k.cloud x
  level : k.d.ahead = false → ∀ x, k.head x → k.cloud x

theorem records_only_at_rest (d : Device) (h : decide' d = .record) : d.landing ≠ .noted := by
  intro n
  rw [landing_finishes_first d n] at h
  cases h

theorem honest_step (k j : Desk) (g : Honest k) (s : DeskStep k j) : Honest j := by
  obtain ⟨g1, g2, g3, g4, g5⟩ := g
  cases s
  case record h => have := records_only_at_rest _ h; constructor <;> simp [deviceStep] <;> grind
  case send h => have := sends_only_when_level _ h; constructor <;> simp [deviceStep] <;> grind
  case note h => have := lands_on_nothing_unsaved _ h; constructor <;> simp [deviceStep] <;> grind
  case save h => simp [maySave] at h; constructor <;> simp [deviceStep] <;> grind
  case sendDone h =>
    constructor <;> simp [deviceStep] <;> cases ha : k.d.ahead <;> cases hn : k.d.sentNewest <;> grind
  all_goals constructor <;> simp [deviceStep] <;> grind

/-- When there is nothing left to do, every edit is in the cloud. -/
theorem quiet_means_saved (k : Desk) (g : Honest k) (live : k.d.live = true) (net : k.d.net = .idle)
    (seen : k.d.unsaved = false) (rest : k.d.busy = false) (h : decide' k.d = .nothing) :
    ∀ x, k.screen x → k.cloud x := by
  obtain ⟨d, screen, files, head, sent, fetched, target, cloud⟩ := k
  obtain ⟨live, unsaved, unrecorded, busy, ahead, newest, behind, net, landing⟩ := d
  obtain ⟨g1, g2, g3, g4, g5⟩ := g
  simp only [] at *
  subst live net seen rest
  cases landing <;> cases unrecorded <;> cases behind <;> cases ahead <;> simp_all [decide'] <;> grind

/-- The device after doing what `decide'` says, with the network answering. `newer` and `merges` are what is found. -/
def helped (d : Device) (newer merges : Bool) : Device :=
  match decide' d with
  | .nothing => d
  | .record => deviceStep d .recorded
  | .send => deviceStep (deviceStep d .sendStarted) .sendDone
  | .fetch => deviceStep (deviceStep d .fetchStarted) (if newer then .fetchedNewer else .fetchedNothing)
  | .noteTarget => deviceStep d .targetNoted
  | .writeFiles => deviceStep d (if merges then .landedMerge else .landed)

/-- How much is left to do, at most. -/
def remaining (d : Device) : Nat :=
  (if d.unrecorded then 7 else 0) + (if d.behind then 4 else 0) +
    (match d.landing with | .none => 0 | .ready => 3 | .noted => 2) + (if d.ahead then 1 else 0)

/-- Every step brings it closer, so a device that is left alone is done after at most 15. -/
theorem always_closer (d : Device) (newer merges : Bool) (h : decide' d ≠ .nothing) (n : d.net = .idle) :
    remaining (helped d newer merges) < remaining d := by
  revert h
  obtain ⟨live, unsaved, unrecorded, busy, ahead, newest, behind, net, landing⟩ := d
  cases n
  cases live <;> cases unsaved <;> cases unrecorded <;> cases busy <;> cases ahead <;> cases behind <;> cases landing <;>
    cases newer <;> cases merges <;> simp +decide [helped, decide', remaining, deviceStep]

/-! ## Signatures and links -/

/-- GI8: a version shows as this person's own only with a valid signature by one of their devices. -/
theorem own_means_signed (f : SignatureFacts) (h : showSignature f = .signed ∨ showSignature f = .sealed) :
    f.classicalForm = .valid ∧ f.classicalKey ≠ .unknown := by
  revert h
  obtain ⟨a, b, c, d, e⟩ := f
  cases a <;> cases b <;> cases c <;> cases d <;> cases e <;> decide

/-- `sealed` needs a valid seal by a device that was not removed, over this very content. -/
theorem sealed_means (f : SignatureFacts) (h : showSignature f = .sealed) :
    f.sealForm = .valid ∧ f.sealKey = .trusted ∧ f.covers = .same := by
  revert h
  obtain ⟨a, b, c, d, e⟩ := f
  cases a <;> cases b <;> cases c <;> cases d <;> cases e <;> decide

/-- Nobody else can change an answer by adding a seal. -/
theorem foreign_seal_is_absent (f : SignatureFacts) (h : ¬(f.sealForm = .valid ∧ f.sealKey = .trusted)) :
    showSignature f = showSignature { f with sealForm := .none } := by
  revert h
  obtain ⟨a, b, c, d, e⟩ := f
  cases a <;> cases b <;> cases c <;> cases d <;> cases e <;> decide

/-- Content that shares a SHA-1 name with what was signed is never shown as good. -/
theorem collision_is_wrong (f : SignatureFacts) (h : f.sealForm = .valid) (k : f.sealKey = .trusted)
    (o : f.covers = .otherContent) : showSignature f = .wrong := by
  obtain ⟨a, b, c, d, e⟩ := f
  cases h; cases k; cases o; rfl

/-- A removed device is answered with a seal at once, and unsealed work is sealed after a pause or, at the latest, after `longest`. -/
theorem sealed_in_time (unsealed removed closing sharing : Bool) (quietFor quiet openFor longest : Nat) :
    sealDue unsealed removed closing sharing quietFor quiet openFor longest = true ↔
      removed = true ∨ unsealed = true ∧ (closing = true ∨ sharing = true ∨ quiet ≤ quietFor ∨ longest ≤ openFor) := by
  simp [sealDue, or_assoc]

/-- GI7: a link opens only for someone who may see it, and only what it names. -/
theorem link_opens (allowed hashMatches : Bool) : openLink allowed hashMatches = .open ↔ allowed = true ∧ hashMatches = true := by
  cases allowed <;> cases hashMatches <;> decide

end GitRules

#print axioms GitRules.accept_means
#print axioms GitRules.accept_log_grows
#print axioms GitRules.admitNext_from_refusal
#print axioms GitRules.accept_keeps_names
#print axioms GitRules.honest_accepted
#print axioms GitRules.fits_when
#print axioms GitRules.push_whole
#print axioms GitRules.fits_means
#print axioms GitRules.confirm_only_after_write
#print axioms GitRules.write_only_when_stored
#print axioms GitRules.answer_complete
#print axioms GitRules.steep_of_no_need
#print axioms GitRules.joined_steep
#print axioms GitRules.joined_sum
#print axioms GitRules.steep_doubles
#print axioms GitRules.few_packs
#print axioms GitRules.Reach.trans
#print axioms GitRules.holds_mono
#print axioms GitRules.holds_append
#print axioms GitRules.holds_same
#print axioms GitRules.intime_started
#print axioms GitRules.good_step
#print axioms GitRules.good_empty
#print axioms GitRules.always_good
#print axioms GitRules.closed_reach
#print axioms GitRules.saved_stays
#print axioms GitRules.lands_on_nothing_unsaved
#print axioms GitRules.sends_only_when_level
#print axioms GitRules.landing_finishes_first
#print axioms GitRules.deletion_keeps_unsent
#print axioms GitRules.records_only_at_rest
#print axioms GitRules.honest_step
#print axioms GitRules.quiet_means_saved
#print axioms GitRules.always_closer
#print axioms GitRules.own_means_signed
#print axioms GitRules.sealed_means
#print axioms GitRules.foreign_seal_is_absent
#print axioms GitRules.collision_is_wrong
#print axioms GitRules.sealed_in_time
#print axioms GitRules.link_opens
