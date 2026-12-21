------------------------- MODULE AcpPermissionGrants -------------------------
(***************************************************************************)
(* Claude Code permission grants over ACP (WP0 of                          *)
(* research/claude-agent-permissions-and-model-resolution.md, R1 to R3).   *)
(*                                                                         *)
(* One project, one chat at a time, and the adapter child that serves it.  *)
(* A tool call names a key: the canonical change set the adapter offers    *)
(* with `allow_always` (`_meta.permission.changes[]`). The CLI saves a     *)
(* persistent key's rule to `<project>/.claude/settings.local.json` (the   *)
(* vendor file) and a session key's rule only inside the child. While Git  *)
(* tracks the vendor file the CLI neither saves to it nor honours it       *)
(* ("Allowed for this session only"), so the grant lives in the child.     *)
(*                                                                         *)
(* Three knobs, each TRUE in the target:                                   *)
(*   IGNORE_VENDOR_FILE the path registry lists the vendor file as         *)
(*                      unversioned agent state (R1, WP1), so revision     *)
(*                      capture never tracks it                            *)
(*   LEDGER             the host records an `allow_always` under its key,  *)
(*                      outside the working tree, and answers a later call *)
(*                      for the same key with the once option before any   *)
(*                      card is raised (R2, WP2)                           *)
(*   SCOPE_FROM_LEDGER  the card states the ledger's scope instead of      *)
(*                      `unspecified` and "saving unverified" (R3, WP2)    *)
(*                                                                         *)
(* Ledger scope follows the offered lifetime: a persistent key is held per *)
(* project and agent, a session key per chat. Card answers are fenced:     *)
(* a card cancelled by CancelTurn, ReplaceChild or NewChat stays visible   *)
(* until answered, and that late answer changes nothing (`stale`).         *)
(*                                                                         *)
(* Abstractions: an adapter child is a fresh set of in-memory rules (the   *)
(* pool lifecycle is AcpSessions.tla; every replacement cause folds into   *)
(* ReplaceChild); the CLI's rule matching is equality of keys; the mode    *)
(* change an "Always Allow" on an edit can make (`acceptEdits`) is         *)
(* AcpTurnConfig.tla's; Revoke removes a ledger entry only, because the    *)
(* vendor file and a live child's rules are the CLI's to change; Tau's own *)
(* `mcp__tau__*` tools are keys like any other (operator ruling: cards     *)
(* stay). `ran` and `chosen` are ghosts; `act` labels the step.            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Keys,          \* canonical change sets offered with allow_always
          Persistent,    \* the keys whose offered lifetime is persistent
          MaxEpoch,      \* bound on adapter-child replacements
          LEDGER, IGNORE_VENDOR_FILE, SCOPE_FROM_LEDGER

ASSUME Persistent \subseteq Keys /\ MaxEpoch \in Nat

VARIABLES epoch,       \* the adapter child serving the chat
          req,         \* [Keys -> {"none","pending","allowed","denied","cancelled"}]: the latest call's request
          stale,       \* keys whose cancelled card is still on screen
          cancelling,  \* a turn cancel is settling its cards
          childRules,  \* rules the current child holds in memory
          vendorFile,  \* rules in .claude/settings.local.json
          tracked,     \* Git tracks the vendor file
          ledger,      \* [Keys -> {"none","chat","project"}]: Tau's grant ledger
          shown,       \* [Keys -> {"none","unverified","chat","project"}]: the scope the card stated
          chosen,      \* ghost: the person answered "Always Allow" to a live card and has not revoked it
          ran,         \* ghost: keys whose latest call ran
          act

vars == <<epoch, req, stale, cancelling, childRules, vendorFile, tracked, ledger, shown, chosen, ran, act>>

ScopeOf(k) == IF k \in Persistent THEN "project" ELSE "chat"

\* The vendor file counts only while it is untracked.
VendorHolds(k) == k \in vendorFile /\ ~tracked

Covered(k) == \/ k \in childRules
              \/ VendorHolds(k)
              \/ (LEDGER /\ ledger[k] # "none")

\* The scope that actually holds a grant: what survives a child replacement or a new chat.
InForce(k) ==
  IF ledger[k] = "project" \/ VendorHolds(k) THEN "project"
  ELSE IF ledger[k] = "chat" THEN "chat"
  ELSE IF k \in childRules THEN "child"
  ELSE "none"

TypeOK ==
  /\ epoch \in 0..MaxEpoch
  /\ req \in [Keys -> {"none", "pending", "allowed", "denied", "cancelled"}]
  /\ stale \subseteq Keys
  /\ cancelling \in BOOLEAN
  /\ childRules \subseteq Keys /\ vendorFile \subseteq Persistent /\ tracked \in BOOLEAN
  /\ ledger \in [Keys -> {"none", "chat", "project"}]
  /\ shown \in [Keys -> {"none", "unverified", "chat", "project"}]
  /\ chosen \subseteq Keys /\ ran \subseteq Keys

Init ==
  /\ epoch = 0 /\ req = [k \in Keys |-> "none"] /\ stale = {} /\ cancelling = FALSE
  /\ childRules = {} /\ vendorFile = {} /\ tracked = FALSE
  /\ ledger = [k \in Keys |-> "none"] /\ shown = [k \in Keys |-> "none"]
  /\ chosen = {} /\ ran = {} /\ act = "Init"

Pending == {k \in Keys : req[k] = "pending"}

\* The agent calls the tool. A covered call runs with no card (the ledger answers with the once option);
\* otherwise the adapter raises `session/request_permission` and Tau shows a card. One call per key is in flight.
Call(k) ==
  /\ ~cancelling /\ req[k] # "pending" /\ act' = "Call"
  /\ IF Covered(k)
       THEN /\ req' = [req EXCEPT ![k] = "none"] /\ ran' = ran \cup {k}
       ELSE /\ req' = [req EXCEPT ![k] = "pending"] /\ ran' = ran \ {k}
  /\ UNCHANGED <<epoch, stale, cancelling, childRules, vendorFile, tracked, ledger, shown, chosen>>

AnswerOnce(k) ==
  /\ req[k] = "pending" /\ act' = "AnswerOnce"
  /\ req' = [req EXCEPT ![k] = "allowed"] /\ ran' = ran \cup {k}
  /\ UNCHANGED <<epoch, stale, cancelling, childRules, vendorFile, tracked, ledger, shown, chosen>>

AnswerDeny(k) ==
  /\ req[k] = "pending" /\ act' = "AnswerDeny"
  /\ req' = [req EXCEPT ![k] = "denied"]
  /\ UNCHANGED <<epoch, stale, cancelling, childRules, vendorFile, tracked, ledger, shown, chosen, ran>>

\* "Always Allow". The CLI applies the adapter's suggestion: a persistent rule goes to the vendor file unless
\* Git tracks it, and in every case into the child. With the ledger, Tau records the offered change set first.
AnswerAlways(k) ==
  /\ req[k] = "pending" /\ act' = "AnswerAlways"
  /\ req' = [req EXCEPT ![k] = "allowed"] /\ ran' = ran \cup {k}
  /\ childRules' = childRules \cup {k}
  /\ vendorFile' = IF k \in Persistent /\ ~tracked THEN vendorFile \cup {k} ELSE vendorFile
  /\ ledger' = IF LEDGER THEN [ledger EXCEPT ![k] = ScopeOf(k)] ELSE ledger
  /\ shown' = [shown EXCEPT ![k] = IF LEDGER /\ SCOPE_FROM_LEDGER THEN ScopeOf(k) ELSE "unverified"]
  /\ chosen' = chosen \cup {k}
  /\ UNCHANGED <<epoch, stale, cancelling, tracked>>

\* A card answered after its request was cancelled: the host's fence drops it.
LateAnswer(k) ==
  /\ k \in stale /\ act' = "LateAnswer"
  /\ stale' = stale \ {k}
  /\ UNCHANGED <<epoch, req, cancelling, childRules, vendorFile, tracked, ledger, shown, chosen, ran>>

CancelPending ==
  /\ req' = [k \in Keys |-> IF req[k] = "pending" THEN "cancelled" ELSE req[k]]
  /\ stale' = stale \cup Pending

CancelTurn ==
  /\ ~cancelling /\ Pending # {} /\ act' = "CancelTurn"
  /\ cancelling' = TRUE
  /\ UNCHANGED <<epoch, req, stale, childRules, vendorFile, tracked, ledger, shown, chosen, ran>>

CancelSettled ==
  /\ cancelling /\ act' = "CancelSettled"
  /\ CancelPending /\ cancelling' = FALSE
  /\ UNCHANGED <<epoch, childRules, vendorFile, tracked, ledger, shown, chosen, ran>>

\* Idle expiry, eviction, a capability lease, a cwd or MCP-set change, a candidate checkout, a crash or an app
\* restart: a new child resumes the conversation, not the rules.
ReplaceChild ==
  /\ epoch < MaxEpoch /\ ~cancelling /\ act' = "ReplaceChild"
  /\ epoch' = epoch + 1 /\ childRules' = {}
  /\ CancelPending
  /\ UNCHANGED <<cancelling, vendorFile, tracked, ledger, shown, chosen, ran>>

\* Tau's revision capture of a turn: the vendor file is versioned unless the ignore layout excludes it.
\* With R1 capture also removes an already tracked copy from the index (the file stays on disk).
Capture ==
  /\ act' = "Capture"
  /\ IF IGNORE_VENDOR_FILE
       THEN /\ tracked /\ tracked' = FALSE
       ELSE /\ vendorFile # {} /\ ~tracked /\ tracked' = TRUE
  /\ UNCHANGED <<epoch, req, stale, cancelling, childRules, vendorFile, ledger, shown, chosen, ran>>

\* The person revokes a grant Tau listed. Only a ledger entry can be revoked here.
Revoke(k) ==
  /\ LEDGER /\ ledger[k] # "none" /\ act' = "Revoke"
  /\ ledger' = [ledger EXCEPT ![k] = "none"] /\ shown' = [shown EXCEPT ![k] = "none"]
  /\ chosen' = chosen \ {k}
  /\ UNCHANGED <<epoch, req, stale, cancelling, childRules, vendorFile, tracked, ran>>

\* A new chat in the same project: its own child; chat-scoped grants end with the old chat.
NewChat ==
  /\ epoch < MaxEpoch /\ ~cancelling /\ act' = "NewChat"
  /\ epoch' = epoch + 1 /\ childRules' = {}
  /\ CancelPending
  /\ ledger' = [k \in Keys |-> IF ledger[k] = "chat" THEN "none" ELSE ledger[k]]
  /\ chosen' = chosen \cap Persistent
  /\ shown' = [k \in Keys |-> IF k \in Persistent THEN shown[k] ELSE "none"]
  /\ UNCHANGED <<cancelling, vendorFile, tracked, ran>>

Answer(k) == AnswerOnce(k) \/ AnswerDeny(k) \/ AnswerAlways(k)

Next ==
  \/ \E k \in Keys : Call(k) \/ Answer(k) \/ LateAnswer(k) \/ Revoke(k)
  \/ CancelTurn \/ CancelSettled \/ ReplaceChild \/ Capture \/ NewChat

\* Fairness: the person eventually answers a card, and the host settles a cancel.
Fairness == /\ \A k \in Keys : WF_vars(Answer(k))
            /\ WF_vars(CancelSettled)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

\* "Always Allow" is asked once: while the person's grant is live no card is raised for its key.
NoReaskWhileGranted == \A k \in chosen : req[k] # "pending"

\* The ledger holds only what the person chose "Always Allow" for (never a late or once answer).
GrantOnlyByPerson == \A k \in Keys : ledger[k] # "none" => k \in chosen

\* The card states the scope that actually holds.
PresentedScopeHolds == \A k \in chosen : shown[k] = InForce(k)

\* Tau never versions vendor-local agent state.
VendorFileUntracked == ~tracked

\* "Allow once" grants nothing: no rule, file entry or ledger entry is added.
OnceGrantsNothing ==
  [][\A k \in Keys : AnswerOnce(k) => UNCHANGED <<childRules, vendorFile, ledger, chosen>>]_vars

\* A denied call never runs and grants nothing.
DeniedNeverRuns ==
  /\ [](\A k \in Keys : req[k] = "denied" => k \notin ran)
  /\ [][\A k \in Keys : AnswerDeny(k) => UNCHANGED <<childRules, vendorFile, ledger, chosen>>]_vars

\* A request leaves pending at most once per call: once settled, only a new call changes it, and a late
\* answer changes nothing at all.
SettlesOnce ==
  /\ [][\A k \in Keys : req[k] \in {"allowed", "denied", "cancelled"} /\ req'[k] # req[k] => act' = "Call"]_vars
  /\ [][act' = "LateAnswer" => UNCHANGED <<req, childRules, vendorFile, ledger, shown, chosen, ran>>]_vars

(* Liveness. Quiescence: no card pending and no cancel settling. *)
Quiescent == Pending = {} /\ ~cancelling

RequestSettles == \A k \in Keys : (req[k] = "pending") ~> (req[k] # "pending")
CancelSettles == cancelling ~> Quiescent
=============================================================================
