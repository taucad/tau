/-!
The rules of Tau's Git server and of a device that saves to it. Charter: Tau Brain,
`research/rev0-git-persistence-charter.md` (GD2).

Each rule is a function from facts to a decision. The caller finds the facts and carries out the
decision, so nothing here reads a clock, a file or a network. The Rust in `corpus/rules.expected` is
generated from this file; `GitPrograms.lean` proves that what it is generated from is the same function.

Only `if`, `==`, `<`, `≤`, `&&`, `||`, `!`, `+` and `-` (which stops at 0) are used, on `Bool`, `Nat` and
enumerations. The generator refuses anything else.
-/
namespace GitRules

/-! ## The server: one push -/

/-- What is known about one branch a push wants to move. -/
structure RefFacts where
  /-- The name is one a device may send. -/
  pushable : Bool
  /-- The push asks to remove it. -/
  removes : Bool
  /-- The branch does not exist yet. -/
  isNew : Bool
  /-- The version the push names as the present one is the present one. For a new branch: none was named. -/
  expected : Bool
  /-- The new version contains the present one. -/
  forward : Bool
  /-- The new version is in the repository or in the pack. -/
  present : Bool
  /-- It is a log, whose files may only grow. -/
  log : Bool
  grows : Bool
  /-- The name is in the space for undecided conflicts, and well formed. -/
  conflictSpace : Bool
  conflictName : Bool
  /-- It brings a version with an undecided conflict. -/
  undecided : Bool
  /-- It is a numbered version, and its number and record are right. -/
  numbered : Bool
  numberFree : Bool
  deriving DecidableEq, Repr

inductive Verdict where
  | accept | notPushable | removal | stale | notForward | missing | rewritten | conflictName | undecided | numberTaken
  deriving DecidableEq, Repr

def admitRef (f : RefFacts) : Verdict :=
  if !f.pushable then .notPushable
  else if f.removes then .removal
  else if !f.expected then .stale
  else if !f.present then .missing
  else if !f.isNew && !f.forward then .notForward
  else if f.log && !f.isNew && !f.grows then .rewritten
  else if f.conflictSpace && !f.conflictName then .conflictName
  else if !f.conflictSpace && f.undecided then .undecided
  else if f.numbered && !f.numberFree then .numberTaken
  else .accept

/-- A push is accepted whole or not at all: the first refusal stands. -/
def admitNext (soFar next : Verdict) : Verdict :=
  if soFar == .accept then next else soFar

structure SizeFacts where
  largestFile : Nat
  fileLimit : Nat
  incoming : Nat
  /-- What the owner's plan still allows. -/
  planLeft : Nat
  /-- What this repository may still hold. -/
  repositoryLeft : Nat
  deriving DecidableEq, Repr

inductive SizeVerdict where
  | fits | fileTooLarge | overPlan | overRepository
  deriving DecidableEq, Repr

def admitSize (f : SizeFacts) : SizeVerdict :=
  if f.fileLimit < f.largestFile then .fileTooLarge
  else if f.planLeft < f.incoming then .overPlan
  else if f.repositoryLeft < f.incoming then .overRepository
  else .fits

/-! ## The server: committing it -/

inductive Phase where
  | idle | storing | writing | checking
  deriving DecidableEq, Repr

structure Writer where
  phase : Phase
  /-- Objects still to be stored before the manifest may name them. -/
  left : Nat
  started : Nat
  deriving DecidableEq, Repr

inductive WriterEvent where
  /-- The push was admitted; `count` objects are to be stored. -/
  | admitted
  | stored
  | storeFailed
  /-- Answers to the conditional write of the manifest. -/
  | won
  | lost
  | noAnswer
  /-- After no answer the manifest was read again. -/
  | sawOurs
  | sawAnother
  deriving DecidableEq, Repr

inductive WriterEffect where
  | nothing | writeManifest | readManifest | confirm | tryLater
  deriving DecidableEq, Repr

structure WriterStep where
  next : Writer
  effect : WriterEffect
  deriving DecidableEq, Repr

/-- Whether the manifest may still be written. Later, a sweep may have taken what was stored. -/
def inTime (started now deadline : Nat) : Bool := now - started ≤ deadline

def writeOrStop (w : Writer) (now deadline : Nat) : WriterStep :=
  if now - w.started ≤ deadline then ⟨⟨.writing, 0, w.started⟩, .writeManifest⟩
  else ⟨⟨.idle, 0, 0⟩, .tryLater⟩

def writerStep (w : Writer) (e : WriterEvent) (count now deadline : Nat) : WriterStep :=
  if w.phase == .idle then
    if e == .admitted then
      if count == 0 then writeOrStop ⟨.storing, 0, now⟩ now deadline else ⟨⟨.storing, count, now⟩, .nothing⟩
    else ⟨w, .nothing⟩
  else if w.phase == .storing then
    if e == .stored then
      if w.left ≤ 1 then writeOrStop w now deadline else ⟨⟨.storing, w.left - 1, w.started⟩, .nothing⟩
    else if e == .storeFailed then ⟨⟨.idle, 0, 0⟩, .tryLater⟩
    else ⟨w, .nothing⟩
  else if w.phase == .writing then
    if e == .won then ⟨⟨.idle, 0, 0⟩, .confirm⟩
    else if e == .lost then ⟨⟨.idle, 0, 0⟩, .tryLater⟩
    else if e == .noAnswer then ⟨⟨.checking, 0, w.started⟩, .readManifest⟩
    else ⟨w, .nothing⟩
  else
    if e == .sawOurs then ⟨⟨.idle, 0, 0⟩, .confirm⟩
    else if e == .sawAnother then ⟨⟨.idle, 0, 0⟩, .tryLater⟩
    else ⟨w, .nothing⟩

/-!
## The server: a small pack inside the manifest

A push that brings little puts its pack into the manifest itself. Then one write saves it, and the pack's own
file follows. Such a pack is not among the objects that `writerStep` waits for.
-/

/-- Whether a new pack may travel in the manifest, which already carries `carried` bytes. Every reader pays for them. -/
def mayCarry (size carried limit total : Nat) : Bool := size ≤ limit && carried + size ≤ total

/--
Whether the next manifest must hold the bytes of this pack. `fileStored`: storage confirmed the pack's own file, or
the manifest this one replaces lists the pack without carrying it.
-/
def mustCarry (listed fileStored : Bool) : Bool := listed && !fileStored

/-! ## The server: cleaning up, joining packs, answering a fetch -/

/--
Whether a stored pack may be deleted. `listed` and `readAt` are of one reading of the manifest. The age
is taken at that reading, not at the deletion: a sweep that stalls must not grow bolder.
-/
def mayDelete (listed retired : Bool) (storedAt retiredAt readAt grace retention : Nat) : Bool :=
  !listed && grace < readAt - storedAt && (!retired || retention < readAt - retiredAt)

/-- Going from the newest pack to the oldest: whether this one is joined with the newer ones, of `newer` bytes together. -/
def joinPack (newer size : Nat) : Bool := size ≤ newer

/-- Whether a pack goes to a client that says which packs it has. -/
def sendPack (listed clientHas : Bool) : Bool := listed && !clientHas

/-- What a server knows about a fetch after looking at a manifest it has in memory, which may be old. -/
structure FetchFacts where
  /-- Every version it asks for by its commit is behind a branch of that manifest. -/
  allThere : Bool
  /-- It asks for a branch by its name. -/
  byName : Bool
  /-- It leaves out what is behind a branch that it names. -/
  upToBranch : Bool
  /-- The client's history ends at a version that is not in that manifest's packs. -/
  endsElsewhere : Bool
  deriving DecidableEq, Repr

/-- Whether that manifest is enough for the answer. If not, the newest one is read. -/
def mayAnswerHeld (f : FetchFacts) : Bool := f.allThere && !f.byName && !f.upToBranch && !f.endsElsewhere

/-! ## A device: saving, sending and bringing in -/

inductive Net where
  | idle | sending | fetching
  deriving DecidableEq, Repr

inductive Landing where
  | none
  /-- Newer work was fetched and is not in the files yet. -/
  | ready
  /-- The target is noted and the files are being written. After a crash this finishes first. -/
  | noted
  deriving DecidableEq, Repr

structure Device where
  /-- The project syncs: signed in, not deleted, not full. -/
  live : Bool
  /-- The screen holds something the files do not. -/
  unsaved : Bool
  /-- The files hold something no version does. -/
  unrecorded : Bool
  /-- A finger is on a control or the assistant is working. -/
  busy : Bool
  /-- There is a version the cloud was never seen to have. -/
  ahead : Bool
  /-- What is being sent is the newest version. -/
  sentNewest : Bool
  /-- The cloud may have something this device has not. -/
  behind : Bool
  net : Net
  landing : Landing
  deriving DecidableEq, Repr

inductive DeviceEvent where
  | edited | saved | busyBegan | busyEnded | recorded
  | sendStarted | sendDone | sendRefused | sendLost
  | news | fetchStarted | fetchedNothing | fetchedNewer | fetchFailed
  | targetNoted
  /-- The files are written and the branch moved. The merge is a version of its own if both sides had changed. -/
  | landed | landedMerge
  | paused | resumed
  deriving DecidableEq, Repr

inductive DeviceEffect where
  | nothing | record | send | fetch | noteTarget | writeFiles
  deriving DecidableEq, Repr

/-- What to do now. Asked after every event; `nothing` means wait for the next one. -/
def decide' (d : Device) : DeviceEffect :=
  if d.landing == .noted then .writeFiles
  else if d.unsaved || d.busy then .nothing
  else if d.unrecorded then .record
  else if d.landing == .ready then .noteTarget
  else if !d.live || !(d.net == .idle) then .nothing
  else if d.behind then .fetch
  else if d.ahead then .send
  else .nothing

/-- Whether the screen may be written to the files now. Not while a target is being written to them. -/
def maySave (d : Device) : Bool := !(d.landing == .noted)

def deviceStep (d : Device) (e : DeviceEvent) : Device :=
  if e == .edited then { d with unsaved := true }
  else if e == .saved then { d with unsaved := false, unrecorded := d.unrecorded || d.unsaved }
  else if e == .busyBegan then { d with busy := true }
  else if e == .busyEnded then { d with busy := false }
  else if e == .recorded then { d with unrecorded := false, ahead := true, sentNewest := false }
  else if e == .sendStarted then { d with net := .sending, sentNewest := true }
  else if e == .sendDone then { d with net := .idle, ahead := d.ahead && !d.sentNewest }
  else if e == .sendRefused then { d with net := .idle, behind := true }
  else if e == .sendLost then { d with net := .idle, behind := true }
  else if e == .news then { d with behind := true }
  else if e == .fetchStarted then { d with net := .fetching, behind := false }
  else if e == .fetchedNothing then { d with net := .idle }
  -- While files are being written the noted target stands, and the newer work is fetched again after it.
  else if e == .fetchedNewer then
    { d with net := .idle, behind := d.behind || d.landing == .noted, landing := if d.landing == .noted then .noted else .ready }
  else if e == .fetchFailed then { d with net := .idle, behind := true }
  else if e == .targetNoted then { d with landing := if d.landing == .ready then .noted else d.landing }
  else if e == .landed then { d with landing := .none, ahead := false }
  else if e == .landedMerge then { d with landing := .none, ahead := true, sentNewest := false }
  else if e == .paused then { d with live := false }
  else { d with live := true, behind := true }

/-- The cloud says the project was deleted. -/
inductive Deleted where
  | removeHere | keepAsCopy
  deriving DecidableEq, Repr

def onDeleted (d : Device) : Deleted :=
  if d.unsaved || d.unrecorded || d.ahead || d.landing == .noted then .keepAsCopy else .removeHere

/-! ## Signatures and links -/

/--
Whether to sign the history with the quantum-resistant key now. When a device was removed, another one
signs at once, so that what the removed one signed before stays good and what it signs later does not.
-/
def sealDue (unsealed deviceRemoved closing sharing : Bool) (quietFor quiet openFor longest : Nat) : Bool :=
  deviceRemoved || (unsealed && (closing || sharing || quiet ≤ quietFor || longest ≤ openFor))

inductive Key where
  | trusted | removed | unknown
  deriving DecidableEq, Repr

inductive Form where
  | none
  /-- Of a kind that is not read here, such as GitHub's own signature on a merge. -/
  | unread
  | invalid
  /-- Valid. For a seal: both of its halves. -/
  | valid
  deriving DecidableEq, Repr

/-- What the newest seal says about a version. -/
inductive Covers where
  | no | same
  /-- It reaches the version by its SHA-1 name, and the content has another SHA-256 name. -/
  | otherContent
  deriving DecidableEq, Repr

inductive Shown where
  | unsigned | wrong | signed | sealed | byRemovedDevice | byOther
  deriving DecidableEq, Repr

structure SignatureFacts where
  classicalForm : Form
  classicalKey : Key
  sealForm : Form
  sealKey : Key
  covers : Covers
  deriving DecidableEq, Repr

/--
Only a valid seal by a trusted key changes the answer: anyone who can write to a repository can add any
other. And a seal does not make other people's versions this person's own, though it covers them.
-/
def showSignature (f : SignatureFacts) : Shown :=
  if f.sealForm == .valid && f.sealKey == .trusted && f.covers == .otherContent then .wrong
  else if f.classicalForm == .invalid then .wrong
  else if f.classicalForm == .none then .unsigned
  else if f.classicalForm == .unread || f.classicalKey == .unknown then .byOther
  else if f.sealForm == .valid && f.sealKey == .trusted && f.covers == .same then .sealed
  else if f.classicalKey == .removed then .byRemovedDevice
  else .signed

inductive LinkAnswer where
  | open | notAllowed | notWhatItNames
  deriving DecidableEq, Repr

/-- A hash is not permission, and permission is not proof. -/
def openLink (allowed hashMatches : Bool) : LinkAnswer :=
  if !allowed then .notAllowed else if !hashMatches then .notWhatItNames else .open

/-!
## Artifacts: files of one version, shown to others

An artifact names a version of the project and a file or folder in it. It is kept in the manifest, so every
change to it is a conditional write like a push. Only members see a new one. Its link carries a random key.
-/

structure ArtifactFacts where
  /-- The number the request names is the present one. For a new artifact: none was named. -/
  expected : Bool
  /-- A branch that nobody can remove leads to the version, so its files stay. -/
  lasting : Bool
  isNew : Bool
  /-- How many artifacts the project has. -/
  held : Nat
  heldLimit : Nat
  files : Nat
  fileLimit : Nat
  bytes : Nat
  byteLimit : Nat
  /-- One of the files is only a pointer to a large file kept elsewhere. -/
  elsewhere : Bool
  deriving DecidableEq, Repr

inductive ArtifactVerdict where
  | accept | stale | unsaved | empty | tooMany | tooLarge | elsewhere | full
  deriving DecidableEq, Repr

def admitArtifact (f : ArtifactFacts) : ArtifactVerdict :=
  if !f.expected then .stale
  else if !f.lasting then .unsaved
  else if f.files == 0 then .empty
  else if f.fileLimit < f.files then .tooMany
  else if f.byteLimit < f.bytes then .tooLarge
  else if f.elsewhere then .elsewhere
  else if f.isNew && f.heldLimit ≤ f.held then .full
  else .accept

/-- What becomes of a link's key when somebody turns sharing on or off. -/
inductive KeyChange where
  | keep | make | drop
  deriving DecidableEq, Repr

/-- A key that was dropped is never taken up again: sharing once more makes a new one. -/
def changeKey (share shared : Bool) : KeyChange :=
  if share then if shared then .keep else .make else .drop

/-- Who sees an artifact: whoever may read the project, and while it is shared whoever has the key it has now. -/
def showArtifact (member shared keyMatches : Bool) : Bool := member || shared && keyMatches

end GitRules
