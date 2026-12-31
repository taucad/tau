import GitRules

/-!
What the rules for artifacts guarantee, for any number of servers, stale copies, lost races, restores and a
deletion in between.

Assumed: storage's conditional write is one, a visit reads the manifest from storage after it was asked, a
branch outside `conflicts/` is never removed (`admitRef`), and a new key is one that was never used. The keys
are 128 random bits, so the last is a matter of chance; that nobody guesses one is too, and not proved.
-/
namespace GitRules

/-! ## One decision at a time -/

/-- What is published is saved for good, is something, fits, and replaces what the person had seen. -/
theorem publish_means (f : ArtifactFacts) :
    admitArtifact f = .accept ↔
      f.expected = true ∧ f.lasting = true ∧ 0 < f.files ∧ f.files ≤ f.fileLimit ∧ f.bytes ≤ f.byteLimit ∧
        f.elsewhere = false ∧ (f.isNew = true → f.held < f.heldLimit) := by
  simp only [admitArtifact]
  repeat' split
  all_goals simp_all
  all_goals omega

theorem members_see (shared keyMatches : Bool) : showArtifact true shared keyMatches = true := rfl

/-- Somebody from outside sees it exactly while it is shared, with the key it has. -/
theorem visitors_need (shared keyMatches : Bool) :
    showArtifact false shared keyMatches = true ↔ shared = true ∧ keyMatches = true := by
  simp [showArtifact]

/-! ## Between machines -/

/-- One artifact as the manifest has it. -/
structure Artifact where
  key : Option Nat
  version : Nat
  deriving DecidableEq

structure World where
  /-- Nothing once the project is deleted. -/
  cloud : Option Artifact
  /-- Different for each manifest there ever was. -/
  stamp : Nat
  /-- What servers have read, however long ago. -/
  copies : List (Nat × Option Artifact)
  /-- Every key there ever was. -/
  used : List Nat
  /-- Keys that were taken back. -/
  dead : List Nat

/-- What sharing or not sharing does to an artifact. `fresh` is the new key, should one be needed. -/
def Artifact.share (a : Artifact) (share : Bool) (fresh : Nat) : Artifact :=
  match changeKey share a.key.isSome with
  | .keep => a
  | .make => { a with key := some fresh }
  | .drop => { a with key := none }

def keyOf (a : Option Artifact) : List Nat := (a.bind Artifact.key).toList

/-- The keys that `now` no longer has. -/
def lost (before now : Option Artifact) : List Nat := (keyOf before).filter (fun k => !(keyOf now).contains k)

/-- Storage takes a new manifest. -/
def World.write (w : World) (now : Option Artifact) : World :=
  { w with cloud := now, stamp := w.stamp + 1, used := keyOf now ++ w.used, dead := lost w.cloud now ++ w.dead }

inductive Step : World → World → Prop where
  /-- A server reads the manifest. It may act on it at any later time. -/
  | read (w : World) : Step w ⟨w.cloud, w.stamp, (w.stamp, w.cloud) :: w.copies, w.used, w.dead⟩
  /-- A server changes the sharing it has read about. Storage takes that only if nothing came between. -/
  | share (w : World) (stamp a on fresh) (has : (stamp, some a) ∈ w.copies) (same : stamp = w.stamp) (new : fresh ∉ w.used) :
      Step w (w.write (some (a.share on fresh)))
  /-- Publishes a newer version. The link stays as it is. -/
  | publish (w : World) (stamp a version) (has : (stamp, some a) ∈ w.copies) (same : stamp = w.stamp) :
      Step w (w.write (some { a with version }))
  /-- A push, or packs that are joined: another manifest with the same artifact. -/
  | push (w : World) (stamp a) (has : (stamp, a) ∈ w.copies) (same : stamp = w.stamp) : Step w (w.write a)
  /-- An operator brings back any earlier state from the backup. Links are left out. -/
  | restore (w : World) (a : Artifact) : Step w (w.write (some { a with key := none }))
  | delete (w : World) : Step w (w.write none)

inductive Run : World → World → Prop where
  | done (w) : Run w w
  | more {a b c} : Run a b → Step b c → Run a c

/-- What a new artifact is: whoever publishes it cannot share it by that. -/
def newWorld (version : Nat) : World :=
  { cloud := some { key := none, version }, stamp := 0, copies := [], used := [], dead := [] }

/-- What a visitor with a key gets: a version, or nothing. -/
def World.visit (w : World) (key : Nat) : Option Nat :=
  match w.cloud with
  | some a => if showArtifact false a.key.isSome (a.key == some key) then some a.version else none
  | none => none

structure Sound (w : World) : Prop where
  copies : ∀ c ∈ w.copies, c.1 ≤ w.stamp ∧ (c.1 = w.stamp → c.2 = w.cloud)
  used : ∀ k ∈ keyOf w.cloud, k ∈ w.used
  dead : ∀ k ∈ w.dead, k ∈ w.used ∧ k ∉ keyOf w.cloud

theorem sound_new (version : Nat) : Sound (newWorld version) := by
  constructor <;> simp [newWorld, keyOf]

/-- Any write is sound if each key it has is the one there was or a new one. -/
theorem sound_write {w : World} (h : Sound w) (now : Option Artifact)
    (keys : ∀ k ∈ keyOf now, k ∈ keyOf w.cloud ∨ k ∉ w.used) : Sound (w.write now) := by
  refine ⟨?_, ?_, ?_⟩
  · intro c hc
    have := (h.copies c hc).1
    exact ⟨Nat.le_succ_of_le this, fun e => absurd e (by simp only [World.write]; omega)⟩
  · intro k hk
    exact List.mem_append_left _ hk
  · intro k hk
    rcases List.mem_append.mp hk with hk | hk
    · simp only [lost, List.mem_filter, Bool.not_eq_true', List.contains_eq_mem, decide_eq_false_iff_not] at hk
      exact ⟨List.mem_append_right _ (h.used k hk.1), hk.2⟩
    · have old := h.dead k hk
      refine ⟨List.mem_append_right _ old.1, fun again => ?_⟩
      rcases keys k again with there | new
      · exact old.2 there
      · exact new old.1

theorem key_after_share (a : Artifact) (on : Bool) (fresh k : Nat) (h : k ∈ keyOf (some (a.share on fresh))) :
    k ∈ keyOf (some a) ∨ k = fresh := by
  obtain ⟨key, version⟩ := a
  cases on <;> cases key <;> simp_all [Artifact.share, changeKey, keyOf]

theorem sound_step {w v : World} (h : Sound w) (s : Step w v) : Sound v := by
  cases s with
  | read =>
    refine ⟨?_, h.used, h.dead⟩
    intro c hc
    rcases List.mem_cons.mp hc with rfl | hc
    · exact ⟨Nat.le_refl _, fun _ => rfl⟩
    · exact h.copies c hc
  | share stamp a on fresh has same new =>
    have now := (h.copies _ has).2 same
    refine sound_write h _ fun k hk => ?_
    rcases key_after_share a on fresh k hk with old | rfl
    · exact .inl (now ▸ old)
    · exact .inr new
  | publish stamp a version has same =>
    have now := (h.copies _ has).2 same
    exact sound_write h _ fun k hk => .inl (now ▸ hk)
  | push stamp a has same =>
    have now := (h.copies _ has).2 same
    exact sound_write h _ fun k hk => .inl (now ▸ hk)
  | restore a => exact sound_write h _ fun k hk => by simp [keyOf] at hk
  | delete => exact sound_write h _ fun k hk => by simp [keyOf] at hk

theorem sound_run {w v : World} (h : Sound w) (r : Run w v) : Sound v := by
  induction r with
  | done => exact h
  | more _ s ih => exact sound_step ih s

theorem dead_stays {w v : World} (r : Run w v) (k : Nat) (h : k ∈ w.dead) : k ∈ v.dead := by
  induction r with
  | done => exact h
  | more _ s ih => cases s <;> first | exact ih | exact List.mem_append_right _ ih

theorem visit_needs_key (w : World) (k v : Nat) (h : w.visit k = some v) : k ∈ keyOf w.cloud := by
  unfold World.visit at h
  split at h
  · next a ha =>
    split at h
    · next shown =>
      have := (visitors_need _ _).mp shown
      simp [keyOf, ha, beq_iff_eq.mp this.2]
    · cases h
  · cases h

/-- **A new artifact is private**: until somebody shares it, no key opens it. -/
theorem starts_private (version k : Nat) : (newWorld version).visit k = none := rfl

/-- **What is taken back stays back.** A link that was taken back never opens again, whatever anyone does after
that, on any number of servers: sharing again, publishing, pushing, restoring a backup from before it. -/
theorem taken_back_stays_back (version k : Nat) {w v : World} (before : Run (newWorld version) w) (back : k ∈ w.dead)
    (after : Run w v) : v.visit k = none := by
  have sound := sound_run (sound_run (sound_new version) before) after
  cases seen : v.visit k with
  | none => rfl
  | some shown => exact absurd (visit_needs_key v k shown seen) (sound.dead k (dead_stays after k back)).2

/-- And turning sharing off does take the link back, at once. -/
theorem unshare_takes_back {w : World} (h : Sound w) (stamp : Nat) (a : Artifact) (fresh k : Nat)
    (has : (stamp, some a) ∈ w.copies) (same : stamp = w.stamp) (there : k ∈ keyOf w.cloud) :
    k ∈ (w.write (some (a.share false fresh))).dead := by
  have now := (h.copies _ has).2 same
  refine List.mem_append_left _ ?_
  simp [lost, Artifact.share, changeKey, keyOf] at there ⊢
  exact there

/-- So does deleting the project, and restoring it does not bring links back. -/
theorem delete_takes_back (w : World) (k : Nat) (there : k ∈ keyOf w.cloud) : k ∈ (w.write none).dead :=
  List.mem_append_left _ (by simp [lost, keyOf] at there ⊢; exact there)

/-- A key opens nothing that was not shared under it: what opens was made by sharing, and is the present key. -/
theorem opens_only_shared (version k shown : Nat) {w : World} (r : Run (newWorld version) w)
    (h : w.visit k = some shown) : k ∈ w.used ∧ k ∉ w.dead := by
  have sound := sound_run (sound_new version) r
  have here := visit_needs_key w k shown h
  exact ⟨sound.used k here, fun dead => (sound.dead k dead).2 here⟩

/-- Sharing works: whoever has the link sees the version that is published. -/
theorem shared_opens (w : World) (a : Artifact) (k : Nat) (there : w.cloud = some a) (key : a.key = some k) :
    w.visit k = some a.version := by
  simp [World.visit, there, key, showArtifact]

/-! ## What else a visitor learns: nothing -/

section
variable {Path Bytes : Type} [DecidableEq Path]

/-- The files of a version that are in the artifact. The server lists these and looks a name up among them. -/
def shownFiles (inside : Path → Bool) (version : List (Path × Bytes)) : List (Path × Bytes) :=
  version.filter fun file => inside file.1

def fileFor (inside : Path → Bool) (version : List (Path × Bytes)) (asked : Path) : Option Bytes :=
  ((shownFiles inside version).find? fun file => file.1 == asked).map (·.2)

/-- Whatever name a visitor asks for, the answer is the same for any two projects that agree on what was published. -/
theorem nothing_else_shows (inside : Path → Bool) (one other : List (Path × Bytes))
    (same : shownFiles inside one = shownFiles inside other) (asked : Path) :
    fileFor inside one asked = fileFor inside other asked := by
  simp [fileFor, same]

theorem outside_is_not_found (inside : Path → Bool) (version : List (Path × Bytes)) (asked : Path)
    (outside : inside asked = false) : fileFor inside version asked = none := by
  simp only [fileFor, Option.map_eq_none_iff, List.find?_eq_none]
  intro file hf
  have := (List.mem_filter.mp hf).2
  intro e
  rw [beq_iff_eq.mp e, outside] at this
  cases this

end

end GitRules

#print axioms GitRules.publish_means
#print axioms GitRules.members_see
#print axioms GitRules.visitors_need
#print axioms GitRules.sound_new
#print axioms GitRules.sound_write
#print axioms GitRules.key_after_share
#print axioms GitRules.sound_step
#print axioms GitRules.sound_run
#print axioms GitRules.dead_stays
#print axioms GitRules.visit_needs_key
#print axioms GitRules.starts_private
#print axioms GitRules.taken_back_stays_back
#print axioms GitRules.unshare_takes_back
#print axioms GitRules.delete_takes_back
#print axioms GitRules.opens_only_shared
#print axioms GitRules.shared_opens
#print axioms GitRules.nothing_else_shows
#print axioms GitRules.outside_is_not_found
