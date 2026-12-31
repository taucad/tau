/-!
What a link to a version guarantees, whoever answers for it. Charter: Tau Brain,
`research/rev0-git-persistence-charter.md` (GD6, W7).

A link holds the name of a version, which is the hash of its content. The reader asks somebody for
objects by name, hashes each itself, and goes from the version to its folder and on to the files. The
web (`apps/libs/share/src/git-objects.ts`) and Rev0 (`apps/rev-zero/core/src/version.rs`) do this walk by
hand; this file is about the walk, and not generated into either.

Assumed: no two objects share a name.
-/
namespace GitRules

variable {Name Bytes : Type} [DecidableEq Name]

/-- What a folder says about one thing in it. -/
structure LinkEntry (Name : Type) where
  segment : String
  isFolder : Bool
  name : Name

inductive LinkObject (Name Bytes : Type) where
  | version (root : Name)
  | folder (entries : List (LinkEntry Name))
  | file (content : Bytes)

/-- What the reader does with an entry: any rule that goes by the path and what the folder says. -/
inductive LinkChoice where
  | take | skip | refuse

/-- Somebody's answers. Nothing is known about them. -/
abbrev Answers (Name Bytes : Type) := Name → Option (LinkObject Name Bytes)

abbrev LinkFiles (Bytes : Type) := List (List String × Bytes)

/-- An answer is used only when its own hash is the name that was asked for. -/
def checked (hash : LinkObject Name Bytes → Name) (answers : Answers Name Bytes) : Answers Name Bytes :=
  fun name => match answers name with
    | some object => if hash object = name then some object else none
    | none => none

/-- All entries of one folder, each read by `below`. One that fails fails them all. -/
def takeAll (rule : List String → LinkEntry Name → LinkChoice) (above : List String)
    (below : List String → LinkEntry Name → Option (LinkFiles Bytes)) :
    List (LinkEntry Name) → Option (LinkFiles Bytes)
  | [] => some []
  | entry :: rest =>
    match rule above entry with
    | .refuse => none
    | .skip => takeAll rule above below rest
    | .take =>
      match below (above ++ [entry.segment]) entry, takeAll rule above below rest with
      | some files, some others => some (files ++ others)
      | _, _ => none

/-- The files under a folder, at most `depth` folders down. -/
def walkFolder (rule : List String → LinkEntry Name → LinkChoice) (ask : Answers Name Bytes) :
    Nat → List String → Name → Option (LinkFiles Bytes)
  | 0, _, _ => none
  | depth + 1, above, name =>
    match ask name with
    | some (.folder entries) =>
      takeAll rule above (fun path entry =>
        if entry.isFolder then walkFolder rule ask depth path entry.name
        else match ask entry.name with
          | some (.file content) => some [(path, content)]
          | _ => none) entries
    | _ => none

/-- From a folder to the one the link names in it. -/
def descend (ask : Answers Name Bytes) : List String → Name → Option Name
  | [], name => some name
  | segment :: rest, name =>
    match ask name with
    | some (.folder entries) =>
      match entries.find? (fun entry => entry.segment == segment && entry.isFolder) with
      | some entry => descend ask rest entry.name
      | none => none
    | _ => none

/-- Open a link: the version, the folder in it, and what that holds. -/
def followLink (hash : LinkObject Name Bytes → Name) (rule : List String → LinkEntry Name → LinkChoice)
    (depth : Nat) (answers : Answers Name Bytes) (version : Name) (path : List String) :
    Option (LinkFiles Bytes) :=
  let ask := checked hash answers
  match ask version with
  | some (.version root) =>
    match descend ask path root with
    | some folder => walkFolder rule ask depth [] folder
    | none => none
  | _ => none

/-- Two sources that never answer the same name with different objects. -/
def Agree (a b : Answers Name Bytes) : Prop :=
  ∀ name x y, a name = some x → b name = some y → x = y

theorem checked_hash {hash : LinkObject Name Bytes → Name} {answers : Answers Name Bytes} {name : Name}
    {object : LinkObject Name Bytes} (h : checked hash answers name = some object) : hash object = name := by
  unfold checked at h
  split at h
  · split at h
    · next same => cases h; exact same
    · cases h
  · cases h

/-- A changed answer is no answer. -/
theorem changed_is_refused {hash : LinkObject Name Bytes → Name} {answers : Answers Name Bytes} {name : Name}
    {object : LinkObject Name Bytes} (given : answers name = some object) (other : hash object ≠ name) :
    checked hash answers name = none := by
  simp [checked, given, other]

theorem checked_agree {hash : LinkObject Name Bytes → Name} (one : ∀ x y, hash x = hash y → x = y)
    (a b : Answers Name Bytes) : Agree (checked hash a) (checked hash b) := by
  intro name x y hx hy
  exact one x y ((checked_hash hx).trans (checked_hash hy).symm)

omit [DecidableEq Name] in
theorem takeAll_agree (rule : List String → LinkEntry Name → LinkChoice) (above : List String)
    (p q : List String → LinkEntry Name → Option (LinkFiles Bytes))
    (same : ∀ path entry x y, p path entry = some x → q path entry = some y → x = y) :
    ∀ entries x y, takeAll rule above p entries = some x → takeAll rule above q entries = some y → x = y := by
  intro entries
  induction entries with
  | nil => intro x y hx hy; simp [takeAll] at hx hy; rw [hx, hy]
  | cons entry rest ih =>
    intro x y hx hy
    simp only [takeAll] at hx hy
    cases choice : rule above entry with
    | refuse => simp [choice] at hx
    | skip => simp only [choice] at hx hy; exact ih x y hx hy
    | take =>
      simp only [choice] at hx hy
      split at hx
      · next f g hf hg =>
        split at hy
        · next f' g' hf' hg' =>
          cases hx; cases hy
          rw [same _ _ f f' hf hf', ih g g' hg hg']
        · cases hy
      · cases hx

theorem walkFolder_agree (rule : List String → LinkEntry Name → LinkChoice) {a b : Answers Name Bytes}
    (agree : Agree a b) : ∀ depth above name x y,
      walkFolder rule a depth above name = some x → walkFolder rule b depth above name = some y → x = y := by
  intro depth
  induction depth with
  | zero => intro above name x y hx; simp [walkFolder] at hx
  | succ depth ih =>
    intro above name x y hx hy
    simp only [walkFolder] at hx hy
    split at hx
    · next entries ha =>
      split at hy
      · next entries' hb =>
        have := agree name _ _ ha hb
        cases this
        refine takeAll_agree rule above _ _ ?_ entries x y hx hy
        intro path entry u v hu hv
        cases folder : entry.isFolder with
        | true => simp only [folder, ite_true] at hu hv; exact ih _ _ u v hu hv
        | false =>
          simp only [folder, Bool.false_eq_true, ite_false] at hu hv
          split at hu
          · next c hc =>
            split at hv
            · next d hd =>
              have := agree _ _ _ hc hd
              cases this
              rw [← Option.some.inj hu, ← Option.some.inj hv]
            · cases hv
          · cases hu
      · cases hy
    · cases hx

omit [DecidableEq Name] in
theorem descend_agree {a b : Answers Name Bytes} (agree : Agree a b) : ∀ path name x y,
    descend a path name = some x → descend b path name = some y → x = y := by
  intro path
  induction path with
  | nil => intro name x y hx hy; simp [descend] at hx hy; rw [← hx, ← hy]
  | cons segment rest ih =>
    intro name x y hx hy
    simp only [descend] at hx hy
    split at hx
    · next entries ha =>
      split at hy
      · next entries' hb =>
        have := agree name _ _ ha hb
        cases this
        split at hx
        · next entry found =>
          rw [found] at hy
          exact ih _ x y hx hy
        · cases hx
      · cases hy
    · cases hx

/-- **A link opens the version it names.** Whatever two sources answer, honest or not, those who open the
same link and get anything get the same files, byte for byte. So nobody can put other content behind a link. -/
theorem link_opens_one_version {hash : LinkObject Name Bytes → Name} (one : ∀ x y, hash x = hash y → x = y)
    (rule : List String → LinkEntry Name → LinkChoice) (depth : Nat) (honest other : Answers Name Bytes)
    (version : Name) (path : List String) (x y : LinkFiles Bytes)
    (hx : followLink hash rule depth honest version path = some x)
    (hy : followLink hash rule depth other version path = some y) : x = y := by
  have agree := checked_agree one honest other
  simp only [followLink] at hx hy
  split at hx
  · next root ha =>
    split at hy
    · next root' hb =>
      have := agree version _ _ ha hb
      cases this
      split at hx
      · next folder da =>
        split at hy
        · next folder' db =>
          have := descend_agree agree path root _ _ da db
          cases this
          exact walkFolder_agree rule agree depth [] folder x y hx hy
        · cases hy
      · cases hx
    · cases hy
  · cases hx

/-! Nothing is lost either: whoever has all that somebody opened the link with opens it too. -/

/-- `b` answers everything that `a` does, in the same way. -/
def Has (a b : Answers Name Bytes) : Prop := ∀ name x, a name = some x → b name = some x

theorem checked_has {hash : LinkObject Name Bytes → Name} {a b : Answers Name Bytes}
    (more : Has (checked hash a) b) : Has (checked hash a) (checked hash b) := by
  intro name x h
  have := more name x h
  simp [checked, this, checked_hash h]

omit [DecidableEq Name] in
theorem takeAll_has (rule : List String → LinkEntry Name → LinkChoice) (above : List String)
    (p q : List String → LinkEntry Name → Option (LinkFiles Bytes))
    (more : ∀ path entry x, p path entry = some x → q path entry = some x) :
    ∀ entries x, takeAll rule above p entries = some x → takeAll rule above q entries = some x := by
  intro entries
  induction entries with
  | nil => intro x h; exact h
  | cons entry rest ih =>
    intro x h
    simp only [takeAll] at h ⊢
    cases choice : rule above entry with
    | refuse => simp [choice] at h
    | skip => simp only [choice] at h ⊢; exact ih x h
    | take =>
      simp only [choice] at h ⊢
      split at h
      · next f g hf hg => rw [more _ _ f hf, ih g hg]; exact h
      · cases h

theorem walkFolder_has (rule : List String → LinkEntry Name → LinkChoice) {a b : Answers Name Bytes}
    (more : Has a b) : ∀ depth above name x,
      walkFolder rule a depth above name = some x → walkFolder rule b depth above name = some x := by
  intro depth
  induction depth with
  | zero => intro above name x h; simp [walkFolder] at h
  | succ depth ih =>
    intro above name x h
    simp only [walkFolder] at h ⊢
    split at h
    · next entries ha =>
      rw [more name _ ha]
      refine takeAll_has rule above _ _ ?_ entries x h
      intro path entry u hu
      cases folder : entry.isFolder with
      | true => simp only [folder, ite_true] at hu ⊢; exact ih _ _ u hu
      | false =>
        simp only [folder, Bool.false_eq_true, ite_false] at hu ⊢
        split at hu
        · next c hc => rw [more _ _ hc]; exact hu
        · cases hu
    · cases h

omit [DecidableEq Name] in
theorem descend_has {a b : Answers Name Bytes} (more : Has a b) : ∀ path name x,
    descend a path name = some x → descend b path name = some x := by
  intro path
  induction path with
  | nil => intro name x h; exact h
  | cons segment rest ih =>
    intro name x h
    simp only [descend] at h ⊢
    split at h
    · next entries ha =>
      rw [more name _ ha]
      split at h
      · next entry found => simp only [found]; exact ih _ x h
      · cases h
    · cases h

/-- **Whoever has what the version needs opens it**, and anything else they send changes nothing. -/
theorem link_opens_from_enough {hash : LinkObject Name Bytes → Name}
    (rule : List String → LinkEntry Name → LinkChoice) (depth : Nat) (a b : Answers Name Bytes)
    (more : Has (checked hash a) b) (version : Name) (path : List String) (x : LinkFiles Bytes)
    (h : followLink hash rule depth a version path = some x) :
    followLink hash rule depth b version path = some x := by
  have more := checked_has more
  simp only [followLink] at h ⊢
  split at h
  · next root ha =>
    rw [more version _ ha]
    split at h
    · next folder da =>
      simp only [descend_has more path root _ da]
      exact walkFolder_has rule more depth [] folder x h
    · cases h
  · cases h

end GitRules

#print axioms GitRules.checked_hash
#print axioms GitRules.changed_is_refused
#print axioms GitRules.checked_agree
#print axioms GitRules.takeAll_agree
#print axioms GitRules.walkFolder_agree
#print axioms GitRules.descend_agree
#print axioms GitRules.link_opens_one_version
#print axioms GitRules.checked_has
#print axioms GitRules.takeAll_has
#print axioms GitRules.walkFolder_has
#print axioms GitRules.descend_has
#print axioms GitRules.link_opens_from_enough
