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

/-- What a manifest carries stays within its limit, whatever is added. -/
theorem carried_small (size carried limit total : Nat) (h : mayCarry size carried limit total = true) :
    size ≤ limit ∧ carried + size ≤ total := by
  simpa [mayCarry] using h

/-- And a pack that fits does travel: otherwise every save would wait for two writes. -/
theorem carried_when_fits (size carried limit total : Nat) (a : size ≤ limit) (b : carried + size ≤ total) :
    mayCarry size carried limit total = true := by
  simp [mayCarry, a, b]

/-- Bytes leave the manifest as soon as their file is stored, so it does not grow for ever. -/
theorem carried_no_longer (listed : Bool) : mustCarry listed true = false := by
  cases listed <;> rfl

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

/-- What storage lists of a file: only when it was written. -/
abbrev File := Nat

structure Manifest where
  branch : Nat → Option Name
  packs : List Nat
  /-- The packs whose bytes the manifest itself holds. -/
  carried : List Nat

/-- One server's work on one push or join. It started from the manifest `base`, which it read as `version`. -/
structure Attempt where
  version : Nat
  base : Manifest
  mine : List Nat
  started : Nat

/-- Storage, and what every server is doing. -/
structure World where
  now : Nat
  version : Nat
  manifest : Manifest
  /-- What a pack of this key is. This says nothing about where its bytes are, or whether they still are. -/
  pack : Nat → Option (List Name)
  /-- The pack's own file, if it is there, with the time it was written. -/
  file : Nat → Option File
  /-- Storage once confirmed the pack's own file to some server. -/
  known : Nat → Prop
  condemned : Nat → Prop
  nextKey : Nat
  attempts : Nat → Option Attempt
  /-- Every branch value a client was ever told is saved, but for branches that were removed since. -/
  confirmed : Nat → Name → Prop

/-- An object is in one of these packs. -/
def Holds (w : World) (packs : List Nat) (o : Name) : Prop :=
  ∃ k ∈ packs, ∃ p, w.pack k = some p ∧ o ∈ p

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

/-- The next manifest carries what `mustCarry` says, and `fileStored` is only said of a pack where it is true. -/
def Carries (w : World) (a : Attempt) (packs carried : List Nat) : Prop :=
  ∀ k ∈ packs, ∃ fileStored, (mustCarry true fileStored = true → k ∈ carried) ∧
    (fileStored = true → w.known k ∨ k ∈ a.base.packs ∧ k ∉ a.base.carried)

inductive Step (links : Name → List Name) (c : Limits) : World → World → Prop where
  | time (w : World) (t : Nat) (h : w.now ≤ t) : Step links c w { w with now := t }
  /-- A server starts from a manifest it has in memory. If that is not the newest, it may be anything at all. -/
  | start (w : World) (i v : Nat) (m : Manifest) (hv : v ≤ w.version) (hm : v = w.version → m = w.manifest) :
      Step links c w
        { w with attempts := fun j => if j = i then some ⟨v, m, [], w.now⟩ else w.attempts j }
  /-- A server makes a pack, in its memory only. -/
  | make (w : World) (i : Nat) (a : Attempt) (objects : List Name) (h : w.attempts i = some a) :
      Step links c w
        { w with
          pack := fun k => if k = w.nextKey then some objects else w.pack k
          nextKey := w.nextKey + 1
          attempts := fun j => if j = i then some { a with mine := w.nextKey :: a.mine } else w.attempts j }
  /--
  A pack's own file is written: before the manifest, beside it, long after it, a second time, or for a push that
  lost or a server that has stopped. Whether the writer hears of it makes no difference here.
  -/
  | file (w : World) (k : Nat) (h : k < w.nextKey) :
      Step links c w
        { w with
          file := fun j => if j = k then some w.now else w.file j
          known := fun j => j = k ∨ w.known j }
  /-- A push lands. Only the objects it brings are checked, never the history. -/
  | push (w : World) (i : Nat) (a : Attempt) (branch : Nat → Option Name) (carried : List Nat)
      (h : w.attempts i = some a)
      (same : a.version = w.version) (intime : LandsInTime c w a)
      (check : ∀ o, Holds w a.mine o → ∀ l ∈ links o, Holds w (a.mine ++ a.base.packs) l)
      (moves : ∀ r, branch r = w.manifest.branch r ∨
        ∃ f new, branch r = some new ∧ admitRef f = .accept ∧ Faithful links w (a.mine ++ a.base.packs) f r new)
      (carries : Carries w a (a.mine ++ a.base.packs) carried) :
      Step links c w
        { w with
          version := w.version + 1
          manifest := ⟨branch, a.mine ++ a.base.packs, carried⟩
          attempts := fun j => if j = i then none else w.attempts j
          confirmed := fun r o => w.confirmed r o ∨ branch r = some o }
  /-- Packs are joined, or the manifest is only written again to carry less. The branches stay; what they reach must be in the new list. -/
  | join (w : World) (i : Nat) (a : Attempt) (packs carried : List Nat) (h : w.attempts i = some a)
      (same : a.version = w.version) (intime : LandsInTime c w a)
      (from_ : ∀ k ∈ packs, k ∈ a.mine ∨ k ∈ a.base.packs)
      (closed : Closed links w packs)
      (kept : ∀ r o, w.manifest.branch r = some o → Holds w packs o)
      (carries : Carries w a packs carried) :
      Step links c w
        { w with
          version := w.version + 1
          manifest := ⟨w.manifest.branch, packs, carried⟩
          attempts := fun j => if j = i then none else w.attempts j }
  /-- The line of a decided conflict is removed, because somebody asked for it. The packs stay. -/
  | remove (w : World) (i : Nat) (a : Attempt) (q : Nat) (carried : List Nat) (h : w.attempts i = some a)
      (same : a.version = w.version) (intime : LandsInTime c w a) (carries : Carries w a a.base.packs carried) :
      Step links c w
        { w with
          version := w.version + 1
          manifest := ⟨fun r => if r = q then none else w.manifest.branch r, a.base.packs, carried⟩
          attempts := fun j => if j = i then none else w.attempts j
          confirmed := fun r o => r ≠ q ∧ w.confirmed r o }
  /-- A server stops, crashes, or loses the race. -/
  | stop (w : World) (i : Nat) :
      Step links c w { w with attempts := fun j => if j = i then none else w.attempts j }
  /-- A sweep reads the manifest and decides on one file. It may delete it at any later time. -/
  | condemn (w : World) (k storedAt : Nat) (listed retired : Bool) (retiredAt : Nat) (h : w.file k = some storedAt)
      (hl : k ∈ w.manifest.packs → listed = true)
      (may : mayDelete listed retired storedAt retiredAt w.now c.grace c.retention = true) :
      Step links c w { w with condemned := fun j => j = k ∨ w.condemned j }
  | delete (w : World) (k : Nat) (h : w.condemned k) :
      Step links c w { w with file := fun j => if j = k then none else w.file j }

structure Good (links : Name → List Name) (c : Limits) (w : World) : Prop where
  /-- The bytes of a listed pack are in the manifest or in its own file. -/
  there : ∀ k ∈ w.manifest.packs, k ∈ w.manifest.carried ∨ w.known k
  knownThere : ∀ k, w.known k → w.condemned k ∨ ∃ t, w.file k = some t
  closed : Closed links w w.manifest.packs
  tips : ∀ r o, w.manifest.branch r = some o → Holds w w.manifest.packs o
  condemnedUnlisted : ∀ k, w.condemned k → k ∉ w.manifest.packs
  condemnedLate : ∀ k, w.condemned k → ∀ i a, w.attempts i = some a → k ∈ a.mine →
    a.started + c.deadline + c.slack < w.now
  condemnedOld : ∀ k, w.condemned k → k < w.nextKey
  fileOld : ∀ k t, w.file k = some t → k < w.nextKey
  packOld : ∀ k p, w.pack k = some p → k < w.nextKey
  startedPast : ∀ i a, w.attempts i = some a → a.started ≤ w.now
  /-- A file was written after the work that made its pack began. -/
  mineLater : ∀ i a, w.attempts i = some a → ∀ k ∈ a.mine, ∀ t, w.file k = some t → a.started ≤ t
  listedPack : ∀ k ∈ w.manifest.packs, ∃ p, w.pack k = some p
  minePack : ∀ i a, w.attempts i = some a → ∀ k ∈ a.mine, ∃ p, w.pack k = some p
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

theorem intime_started {c : Limits} {w : World} {a : Attempt} (h : LandsInTime c w a) :
    w.now ≤ a.started + c.deadline + c.slack := by
  obtain ⟨sent, h1, h2⟩ := h
  simp [inTime] at h1
  omega

/-- What `mustCarry` leaves out is in a file. -/
theorem there_after {links : Name → List Name} {c : Limits} {w : World} (g : Good links c w) {a : Attempt}
    (base : a.base = w.manifest) {packs carried : List Nat} (h : Carries w a packs carried) :
    ∀ k ∈ packs, k ∈ carried ∨ w.known k := by
  intro k hk
  obtain ⟨fileStored, must, says⟩ := h k hk
  cases hf : fileStored with
  | false => subst hf; exact .inl (must rfl)
  | true =>
    cases says hf with
    | inl hk => exact .inr hk
    | inr hk =>
      rw [base] at hk
      exact .inr ((g.there k hk.1).resolve_left hk.2)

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
      mineLater := fun j a ha k hk => by
        cases look j a ha with
        | inl e => subst e; cases hk
        | inr e => exact g.mineLater j a e k hk
      minePack := fun j a ha k hk => by
        cases look j a ha with
        | inl e => subst e; cases hk
        | inr e => exact g.minePack j a e k hk
      baseOld := fun j a ha => by
        cases look j a ha with
        | inl e => subst e; exact hv
        | inr e => exact g.baseOld j a e
      baseSame := fun j a ha hs => by
        cases look j a ha with
        | inl e => subst e; exact hm hs
        | inr e => exact g.baseSame j a e hs }
  | make i a objects h =>
    have old : ∀ k p, w.pack k = some p → (if k = w.nextKey then some objects else w.pack k) = some p := by
      intro k p hp
      have := g.packOld k p hp
      rw [ite_eq_right (by omega)]; exact hp
    have keeps : ∀ packs, (∀ k ∈ packs, ∃ p, w.pack k = some p) → ∀ o,
        Holds { w with
          pack := fun k => if k = w.nextKey then some objects else w.pack k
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
      there := g.there
      knownThere := g.knownThere
      closed := fun o ho l hl => (keeps _ g.listedPack l).mpr (g.closed o ((keeps _ g.listedPack o).mp ho) l hl)
      tips := fun r o ho => (keeps _ g.listedPack o).mpr (g.tips r o ho)
      condemnedUnlisted := g.condemnedUnlisted
      condemnedLate := fun k hk j b hb hm => by
        cases look j b hb with
        | inl e =>
          subst e
          cases hm with
          | head => exact absurd (g.condemnedOld _ hk) (Nat.lt_irrefl _)
          | tail _ hm => exact g.condemnedLate k hk i a h hm
        | inr e => exact g.condemnedLate k hk j b e hm
      condemnedOld := fun k hk => Nat.lt_succ_of_lt (g.condemnedOld k hk)
      fileOld := fun k t ht => Nat.lt_succ_of_lt (g.fileOld k t ht)
      packOld := fun k p hp => by
        show k < w.nextKey + 1
        simp only at hp
        split at hp
        · omega
        · exact Nat.lt_succ_of_lt (g.packOld k p hp)
      startedPast := fun j b hb => by
        cases look j b hb with
        | inl e => subst e; exact g.startedPast i a h
        | inr e => exact g.startedPast j b e
      mineLater := fun j b hb k hk t ht => by
        cases look j b hb with
        | inl e =>
          subst e
          cases hk with
          | head => exact absurd (g.fileOld _ t ht) (Nat.lt_irrefl _)
          | tail _ hk => exact g.mineLater i a h k hk t ht
        | inr e => exact g.mineLater j b e k hk t ht
      listedPack := fun k hk => (g.listedPack k hk).imp fun p hp => old k p hp
      minePack := fun j b hb k hk => by
        cases look j b hb with
        | inl e =>
          subst e
          cases hk with
          | head => exact ⟨objects, by simp⟩
          | tail _ hk => exact (g.minePack i a h k hk).imp fun p hp => old k p hp
        | inr e => exact (g.minePack j b e k hk).imp fun p hp => old k p hp
      baseOld := fun j b hb => by
        cases look j b hb with
        | inl e => subst e; exact g.baseOld i a h
        | inr e => exact g.baseOld j b e
      baseSame := fun j b hb hs => by
        cases look j b hb with
        | inl e => subst e; exact g.baseSame i a h hs
        | inr e => exact g.baseSame j b e hs
      confirmedKept := g.confirmedKept }
  | file k h =>
    have look : ∀ j t, (if j = k then some w.now else w.file j) = some t → j = k ∧ t = w.now ∨ w.file j = some t := by
      intro j t ht
      split at ht
      · next e => exact .inl ⟨e, (Option.some.inj ht).symm⟩
      · exact .inr ht
    exact { g with
      there := fun j hj => (g.there j hj).imp id .inr
      knownThere := fun j hj => by
        by_cases e : j = k
        · exact .inr ⟨w.now, by simp [e]⟩
        · cases hj with
          | inl hj => exact absurd hj e
          | inr hj => exact (g.knownThere j hj).imp id fun ⟨t, ht⟩ => ⟨t, by simp [e, ht]⟩
      fileOld := fun j t ht => by
        cases look j t ht with
        | inl e => rw [e.1]; exact h
        | inr ht => exact g.fileOld j t ht
      mineLater := fun i a ha j hj t ht => by
        cases look j t ht with
        | inl e => rw [e.2]; exact g.startedPast i a ha
        | inr ht => exact g.mineLater i a ha j hj t ht }
  | push i a branch carried h same intime check moves carries =>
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
      there := there_after g base carries
      knownThere := g.knownThere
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
      condemnedUnlisted := fun k hk hm => by
        cases List.mem_append.mp hm with
        | inl hm => have := g.condemnedLate k hk i a h hm; omega
        | inr hm => rw [base] at hm; exact g.condemnedUnlisted k hk hm
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      condemnedOld := g.condemnedOld
      fileOld := g.fileOld
      packOld := g.packOld
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineLater := fun j b hb => g.mineLater j b (look j b hb)
      listedPack := fun k hk => by
        cases List.mem_append.mp hk with
        | inl hk => exact g.minePack i a h k hk
        | inr hk => rw [base] at hk; exact g.listedPack k hk
      minePack := fun j b hb => g.minePack j b (look j b hb)
      baseOld := fun j b hb => Nat.le_succ_of_le (g.baseOld j b (look j b hb))
      baseSame := fun j b hb hs => by have := g.baseOld j b (look j b hb); simp only at hs; omega
      confirmedKept := fun r o hc => by
        cases hc with
        | inl hc =>
          obtain ⟨old, ho, hr⟩ := g.confirmedKept r o hc
          obtain ⟨new, hn, hr'⟩ := forward r old ho
          exact ⟨new, hn, hr'.trans hr⟩
        | inr hc => exact ⟨o, hc, .here o⟩ }
  | join i a packs carried h same intime from_ closed kept carries =>
    have base := g.baseSame i a h same
    have late := intime_started intime
    have look : ∀ j b, (if j = i then none else w.attempts j) = some b → w.attempts j = some b := by
      intro j b h; split at h
      · cases h
      · exact h
    exact {
      there := there_after g base carries
      knownThere := g.knownThere
      closed := closed
      tips := kept
      condemnedUnlisted := fun k hk hm => by
        cases from_ k hm with
        | inl hm => have := g.condemnedLate k hk i a h hm; omega
        | inr hm => rw [base] at hm; exact g.condemnedUnlisted k hk hm
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      condemnedOld := g.condemnedOld
      fileOld := g.fileOld
      packOld := g.packOld
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineLater := fun j b hb => g.mineLater j b (look j b hb)
      listedPack := fun k hk => by
        cases from_ k hk with
        | inl hk => exact g.minePack i a h k hk
        | inr hk => rw [base] at hk; exact g.listedPack k hk
      minePack := fun j b hb => g.minePack j b (look j b hb)
      baseOld := fun j b hb => Nat.le_succ_of_le (g.baseOld j b (look j b hb))
      baseSame := fun j b hb hs => by have := g.baseOld j b (look j b hb); simp only at hs; omega
      confirmedKept := g.confirmedKept }
  | remove i a q carried h same intime carries =>
    have base := g.baseSame i a h same
    have look : ∀ j b, (if j = i then none else w.attempts j) = some b → w.attempts j = some b := by
      intro j b h; split at h
      · cases h
      · exact h
    exact {
      there := there_after g base carries
      knownThere := g.knownThere
      closed := by rw [base]; exact g.closed
      tips := fun r o ho => by
        simp only at ho
        split at ho
        · cases ho
        · rw [base]; exact g.tips r o ho
      condemnedUnlisted := by rw [base]; exact g.condemnedUnlisted
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      condemnedOld := g.condemnedOld
      fileOld := g.fileOld
      packOld := g.packOld
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineLater := fun j b hb => g.mineLater j b (look j b hb)
      listedPack := by rw [base]; exact g.listedPack
      minePack := fun j b hb => g.minePack j b (look j b hb)
      baseOld := fun j b hb => Nat.le_succ_of_le (g.baseOld j b (look j b hb))
      baseSame := fun j b hb hs => by have := g.baseOld j b (look j b hb); simp only at hs; omega
      confirmedKept := fun r o hc => by
        obtain ⟨new, hn, hr⟩ := g.confirmedKept r o hc.2
        exact ⟨new, by simp [hc.1, hn], hr⟩ }
  | stop i =>
    have look : ∀ j b, (if j = i then none else w.attempts j) = some b → w.attempts j = some b := by
      intro j b h; split at h
      · cases h
      · exact h
    exact { g with
      condemnedLate := fun k hk j b hb hm => g.condemnedLate k hk j b (look j b hb) hm
      startedPast := fun j b hb => g.startedPast j b (look j b hb)
      mineLater := fun j b hb => g.mineLater j b (look j b hb)
      minePack := fun j b hb => g.minePack j b (look j b hb)
      baseOld := fun j b hb => g.baseOld j b (look j b hb)
      baseSame := fun j b hb => g.baseSame j b (look j b hb) }
  | condemn k storedAt listed retired retiredAt h hl may =>
    simp [mayDelete] at may
    exact { g with
      knownThere := fun j hj => (g.knownThere j hj).imp .inr id
      condemnedUnlisted := fun j hj => by
        cases hj with
        | inl e => subst e; intro hm; have := hl hm; simp_all
        | inr hj => exact g.condemnedUnlisted j hj
      condemnedLate := fun j hj i a ha hm => by
        cases hj with
        | inl e =>
          subst e
          have := g.mineLater i a ha _ hm storedAt h
          have := c.enough
          have := may.1.2
          simp only
          omega
        | inr hj => exact g.condemnedLate j hj i a ha hm
      condemnedOld := fun j hj => by
        cases hj with
        | inl e => subst e; exact g.fileOld _ storedAt h
        | inr hj => exact g.condemnedOld j hj }
  | delete k h =>
    have look : ∀ j t, (if j = k then none else w.file j) = some t → w.file j = some t := by
      intro j t ht; split at ht
      · cases ht
      · exact ht
    exact { g with
      knownThere := fun j hj => by
        by_cases e : j = k
        · subst e; exact .inl h
        · exact (g.knownThere j hj).imp id fun ⟨t, ht⟩ => ⟨t, by simp [e, ht]⟩
      fileOld := fun j t ht => g.fileOld j t (look j t ht)
      mineLater := fun i a ha j hj t ht => g.mineLater i a ha j hj t (look j t ht) }

/-- A repository before its first push. -/
def empty : World :=
  ⟨0, 0, ⟨fun _ => none, [], []⟩, fun _ => none, fun _ => none, fun _ => False, fun _ => False, 0, fun _ => none,
    fun _ _ => False⟩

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
GI1 and GI5. Whatever a client was told is saved, and all it refers to, is in a pack the newest manifest lists. The
bytes of that pack are in the manifest itself or in a file that is there. For any number of servers, stale memory,
crashes, lost answers, files that come late or never, and sweeps.
-/
theorem saved_stays (links : Name → List Name) (c : Limits) (w : World) (h : Reachable links c w)
    (r : Nat) (o x : Name) (told : w.confirmed r o) (refers : Reach links o x) :
    ∃ k ∈ w.manifest.packs, (k ∈ w.manifest.carried ∨ ∃ t, w.file k = some t) ∧ ∃ p, w.pack k = some p ∧ x ∈ p := by
  have g := always_good links c w h
  obtain ⟨new, hn, hr⟩ := g.confirmedKept r o told
  obtain ⟨k, hk, p⟩ := closed_reach g.closed (hr.trans refers) (g.tips r new hn)
  refine ⟨k, hk, (g.there k hk).imp id fun known => ?_, p⟩
  exact (g.knownThere k known).resolve_left fun bad => g.condemnedUnlisted k bad hk

/-- A manifest that carries nothing can be read by a server that knows only files. -/
theorem plain_when_nothing_carried (links : Name → List Name) (c : Limits) (w : World) (h : Reachable links c w)
    (none_ : w.manifest.carried = []) : ∀ k ∈ w.manifest.packs, ∃ t, w.file k = some t := by
  have g := always_good links c w h
  intro k hk
  have known := (g.there k hk).resolve_left (by simp [none_])
  exact (g.knownThere k known).resolve_left fun bad => g.condemnedUnlisted k bad hk

/-! ## A fetch that is answered from a manifest in memory -/

/--
What a client asks for. `wants` are commits, `named` branches. It leaves out the commits that `limit` leaves out,
which history alone decides (a number of versions, a date) once it is known where the client's history `ends`, and those behind
the branches `upTo`. `has` is everything the client holds, `haves` what it says of it.
-/
structure Asking where
  wants : List Name
  named : List Nat
  upTo : List Nat
  limit : (Name → Prop) → Name → Prop
  ends : Name → Prop
  haves : List Name
  has : Name → Prop

/-- The client's ends that these packs hold. A server knows no others. -/
def Asking.endsIn (q : Asking) (w : World) (packs : List Nat) (o : Name) : Prop := q.ends o ∧ Holds w packs o

/-- The commits that are not to be sent, by what this manifest says. `isCommit` tells commits from files. -/
def Asking.leftOut (q : Asking) (links : Name → List Name) (isCommit : Name → Prop) (ends : Name → Prop)
    (branch : Nat → Option Name) (o : Name) : Prop :=
  isCommit o ∧ (q.limit ends o ∨ ∃ r ∈ q.upTo, ∃ tip, branch r = some tip ∧ Reach links tip o)

/-- What someone gets who starts at `a` and never enters what is `out`. -/
inductive Through (links : Name → List Name) (out : Name → Prop) : Name → Name → Prop where
  | here (a) : Through links out a a
  | step {a b c} : b ∈ links a → ¬out b → Through links out b c → Through links out a c

theorem Through.reach {links : Name → List Name} {out : Name → Prop} {a b : Name} (h : Through links out a b) :
    Reach links a b := by
  induction h with
  | here => exact .here _
  | step l _ _ ih => exact .step l ih

/-- What is asked for, by the branches `branch` and the client's `ends` as far as they are known. -/
def Asking.asked (q : Asking) (links : Name → List Name) (isCommit : Name → Prop) (ends : Name → Prop)
    (branch : Nat → Option Name) (x : Name) : Prop :=
  ∃ o, (o ∈ q.wants ∨ ∃ r ∈ q.named, branch r = some o) ∧ Through links (q.leftOut links isCommit ends branch) o x

/-- What the server takes the client to have: all behind what both have, up to the ends it knows. -/
inductive Asking.Taken (q : Asking) (links : Name → List Name) (isCommit : Name → Prop) (w : World) (packs : List Nat) :
    Name → Prop where
  | have_ {o} : o ∈ q.haves → Holds w packs o → Taken q links isCommit w packs o
  | step {a b} : Taken q links isCommit w packs a → b ∈ links a → ¬(q.endsIn w packs a ∧ isCommit b) →
      Taken q links isCommit w packs b

/-- The client tells the truth: it has what it says, and all behind it up to its own ends. -/
structure Asking.True (q : Asking) (links : Name → List Name) (isCommit : Name → Prop) : Prop where
  haves : ∀ o ∈ q.haves, q.has o
  behind : ∀ a, q.has a → ∀ b ∈ links a, ¬(q.ends a ∧ isCommit b) → q.has b

/-- The facts of `mayAnswerHeld` are true of the manifest `m`. -/
structure FetchFaithful (links : Name → List Name) (w : World) (m : Manifest) (q : Asking) (f : FetchFacts) : Prop where
  allThere : f.allThere = true → ∀ o ∈ q.wants, ∃ r tip, m.branch r = some tip ∧ Reach links tip o
  byName : f.byName = false → q.named = []
  upToBranch : f.upToBranch = false → q.upTo = []
  endsElsewhere : f.endsElsewhere = false → ∀ o, q.ends o → Holds w m.packs o

/-- `v` came after `w`. Only the branches in `gone` were removed between them. -/
inductive Later (links : Name → List Name) (c : Limits) (gone : Nat → Prop) : World → World → Prop where
  | same (w) : Later links c gone w w
  | step {w v u} : Later links c gone w v → Step links c v u →
      (∀ r, v.manifest.branch r ≠ none → u.manifest.branch r = none → gone r) → Later links c gone w u

theorem Later.reachable {links : Name → List Name} {c : Limits} {gone : Nat → Prop} {w v : World}
    (l : Later links c gone w v) (h : Reachable links c w) : Reachable links c v := by
  induction l with
  | same => exact h
  | step _ s _ ih => exact .step ih s

/-- What a pack is never changes. -/
theorem step_pack {links : Name → List Name} {c : Limits} {w v : World} (g : Good links c w) (s : Step links c w v)
    {k : Nat} {p : List Name} (h : w.pack k = some p) : v.pack k = some p := by
  cases s with
  | make i a objects ha =>
    have := g.packOld k p h
    simp only
    rw [ite_eq_right (by omega)]
    exact h
  | _ => exact h

theorem later_pack {links : Name → List Name} {c : Limits} {gone : Nat → Prop} {w v : World}
    (l : Later links c gone w v) (h : Reachable links c w) {k : Nat} {p : List Name} (hp : w.pack k = some p) :
    v.pack k = some p := by
  induction l with
  | same => exact hp
  | step l s _ ih => exact step_pack (always_good links c _ (l.reachable h)) s ih

/-- A branch only moves to a version that contains the one before, unless it is removed. -/
theorem step_branch {links : Name → List Name} {c : Limits} {w v : World} (s : Step links c w v) {r : Nat} {o : Name}
    (h : w.manifest.branch r = some o) :
    v.manifest.branch r = none ∨ ∃ new, v.manifest.branch r = some new ∧ Reach links new o := by
  cases s with
  | push i a branch carried ha same intime check moves carries =>
    cases moves r with
    | inl e => exact .inr ⟨o, by rw [← h]; exact e, .here o⟩
    | inr e =>
      obtain ⟨f, new, hb, hf, hn, _, hr⟩ := e
      obtain ⟨_, _, _, _, hfw⟩ := accept_means f hf
      cases hi : f.isNew with
      | true => rw [hn hi] at h; cases h
      | false => exact .inr ⟨new, hb, hr (hfw hi) o h⟩
  | remove i a q carried ha same intime carries =>
    by_cases e : r = q
    · exact .inl (by simp [e])
    · exact .inr ⟨o, by simp [e, h], .here o⟩
  | _ => exact .inr ⟨o, h, .here o⟩

theorem later_branch {links : Name → List Name} {c : Limits} {gone : Nat → Prop} {w v : World}
    (l : Later links c gone w v) {r : Nat} {o : Name} (h : w.manifest.branch r = some o) :
    gone r ∨ ∃ new, v.manifest.branch r = some new ∧ Reach links new o := by
  induction l with
  | same => exact .inr ⟨o, h, .here o⟩
  | step _ s only ih =>
    cases ih with
    | inl g => exact .inl g
    | inr ih =>
      obtain ⟨new, hn, hr⟩ := ih
      cases step_branch s hn with
      | inl e => exact .inl (only r (by rw [hn]; simp) e)
      | inr e =>
        obtain ⟨next, hx, hr'⟩ := e
        exact .inr ⟨next, hx, hr'.trans hr⟩

/--
A fetch that `mayAnswerHeld` lets a server answer from a manifest `w` had, long after others have replaced it. `sent` is
what a walk over that manifest finds: all that is asked for and that the client is not taken to have.

1. The client then has all it asked for, by what the newest manifest `v` says it asked for.
2. All it asked for is in packs that the old manifest lists, and those packs are still what they were.
3. The newest manifest would let it have the same versions, unless the branch was removed since.
-/
theorem held_answer_is_whole (links : Name → List Name) (c : Limits) (isCommit : Name → Prop) (gone : Nat → Prop)
    (w v : World) (h : Reachable links c w) (l : Later links c gone w v) (q : Asking) (honest : q.True links isCommit)
    (f : FetchFacts) (faithful : FetchFaithful links w w.manifest q f) (may : mayAnswerHeld f = true)
    (sent : Name → Prop)
    (walked : ∀ x, q.asked links isCommit (q.endsIn w w.manifest.packs) w.manifest.branch x →
      sent x ∨ q.Taken links isCommit w w.manifest.packs x) :
    (∀ x, q.asked links isCommit q.ends v.manifest.branch x → q.has x ∨ sent x) ∧
    (∀ x, q.asked links isCommit q.ends v.manifest.branch x →
      ∃ k ∈ w.manifest.packs, ∃ p, v.pack k = some p ∧ x ∈ p) ∧
    (∀ o ∈ q.wants, ∃ r, gone r ∨ ∃ tip, v.manifest.branch r = some tip ∧ Reach links tip o) := by
  have g := always_good links c w h
  simp [mayAnswerHeld] at may
  obtain ⟨⟨⟨all, name⟩, upTo⟩, elsewhere⟩ := may
  have noName := faithful.byName name
  have noBranch := faithful.upToBranch upTo
  have ends : q.endsIn w w.manifest.packs = q.ends := by
    funext o
    exact propext ⟨fun e => e.1, fun e => ⟨e, faithful.endsElsewhere elsewhere o e⟩⟩
  have same : ∀ x, q.asked links isCommit q.ends v.manifest.branch x →
      q.asked links isCommit (q.endsIn w w.manifest.packs) w.manifest.branch x := by
    intro x hx
    have out : q.leftOut links isCommit q.ends v.manifest.branch = q.leftOut links isCommit q.ends w.manifest.branch := by
      funext o
      simp [Asking.leftOut, noBranch]
    rw [ends]
    simpa [Asking.asked, noName, out] using hx
  refine ⟨fun x hx => ?_, fun x hx => ?_, fun o ho => ?_⟩
  · refine (walked x (same x hx)).symm.imp (fun taken => ?_) id
    clear hx
    induction taken with
    | have_ ho _ => exact honest.haves _ ho
    | step _ hb notEnd ih => exact honest.behind _ ih _ hb (by rw [ends] at notEnd; exact notEnd)
  · obtain ⟨o, ho, way⟩ := hx
    have ho : o ∈ q.wants := by simpa [noName] using ho
    obtain ⟨r, tip, ht, hr⟩ := faithful.allThere all o ho
    obtain ⟨k, hk, p, hp, hx⟩ := closed_reach g.closed (hr.trans way.reach) (g.tips r tip ht)
    exact ⟨k, hk, p, later_pack l h hp, hx⟩
  · obtain ⟨r, tip, ht, hr⟩ := faithful.allThere all o ho
    refine ⟨r, (later_branch l ht).imp id fun ⟨new, hn, hr'⟩ => ⟨new, hn, hr'.trans hr⟩⟩

theorem step_version {links : Name → List Name} {c : Limits} {w v : World} (s : Step links c w v) :
    w.version ≤ v.version := by
  cases s <;> simp

/--
How long a removed branch can still be fetched from: a server uses no manifest older than the one the API has
recorded (`recorded ≤ (run i).version`), so once the API has recorded a removal or anything later, every manifest a server may use came after it.
-/
theorem recorded_removal_is_seen (links : Name → List Name) (c : Limits) (run : Nat → World)
    (steps : ∀ n, Step links c (run n) (run (n + 1))) (i removal recorded : Nat)
    (removes : (run removal).version < (run (removal + 1)).version)
    (known : (run (removal + 1)).version ≤ recorded) (used : recorded ≤ (run i).version) : removal + 1 ≤ i := by
  have grows : ∀ n m, n ≤ m → (run n).version ≤ (run m).version := by
    intro n m h
    induction h with
    | refl => exact Nat.le_refl _
    | step _ ih => exact Nat.le_trans ih (step_version (steps _))
  apply Decidable.byContradiction
  intro early
  have := grows i removal (by omega)
  omega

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
#print axioms GitRules.carried_small
#print axioms GitRules.carried_when_fits
#print axioms GitRules.carried_no_longer
#print axioms GitRules.steep_of_no_need
#print axioms GitRules.joined_steep
#print axioms GitRules.joined_sum
#print axioms GitRules.steep_doubles
#print axioms GitRules.few_packs
#print axioms GitRules.Reach.trans
#print axioms GitRules.holds_mono
#print axioms GitRules.holds_append
#print axioms GitRules.there_after
#print axioms GitRules.intime_started
#print axioms GitRules.good_step
#print axioms GitRules.good_empty
#print axioms GitRules.always_good
#print axioms GitRules.closed_reach
#print axioms GitRules.saved_stays
#print axioms GitRules.plain_when_nothing_carried
#print axioms GitRules.Through.reach
#print axioms GitRules.Later.reachable
#print axioms GitRules.step_pack
#print axioms GitRules.later_pack
#print axioms GitRules.step_branch
#print axioms GitRules.later_branch
#print axioms GitRules.held_answer_is_whole
#print axioms GitRules.step_version
#print axioms GitRules.recorded_removal_is_seen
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
