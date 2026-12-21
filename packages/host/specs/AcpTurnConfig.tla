----------------------------- MODULE AcpTurnConfig -----------------------------
(***************************************************************************)
(* How one ACP turn's permission mode and model are decided and applied    *)
(* (WP0 of research/claude-agent-permissions-and-model-resolution.md, R4   *)
(* to R9). One chat at a time on one desktop, the composer's execution     *)
(* config, the device cookie that seeds new chats, the host's per-chat     *)
(* record, and the adapter child that serves the chat.                     *)
(*                                                                         *)
(* A turn: TurnStart sends the execution config, possibly opening a child  *)
(* (Open); SetModel configures the model against this child's list;        *)
(* SetMode decides and applies the mode; then the prompt runs. Between     *)
(* turns the child may be replaced, the CLI may leave `auto` on its own    *)
(* (CliDrift), and the composer may copy the session's values (Echo).      *)
(*                                                                         *)
(* Knobs (target value in brackets):                                       *)
(*   ECHO_INFERENCE [F] the host infers a pick by comparing the requested  *)
(*                      mode with the last default (`modeDecisionOf`), and *)
(*                      an owned chat whose turn names no mode reads the   *)
(*                      child's current value (`acp-session.machine.ts`    *)
(*                      :692). FALSE: presence means pick, and the host    *)
(*                      stores the pick's value (R4, WP3)                  *)
(*   UI_WRITEBACK   [F] the composer writes session-confirmed values back  *)
(*                      through the setter for the person's choices, into  *)
(*                      the chat and the cookie (R5, WP4)                  *)
(*   REASSERT_MODE  [T] the host sets the mode every turn rather than only *)
(*                      when the adapter-reported value differs (R6, WP3)  *)
(*   MIRROR_MODE    [T] the adapter reports CLI-side mode changes          *)
(*                      (`current_mode_update`, R7, WP6)                   *)
(*   RETRY_DEGRADED [T] a wanted id missing from this child's list but     *)
(*                      known to the host reopens the child up to          *)
(*                      MAX_REOPEN times, then fails as `degraded`, never  *)
(*                      as `unavailable` (R8, WP3)                         *)
(*   NAIVE_FUZZY    [F] witness only: the host sends a missing id anyway   *)
(*                      and the adapter's fuzzy preference resolves it     *)
(*                      (`fable[1m]` to `fable`)                           *)
(*                                                                         *)
(* Environment assumption for liveness: the CLI answers with a degraded    *)
(* list at most DEGRADED_BUDGET times (it is transient), and              *)
(* MAX_REOPEN >= DEGRADED_BUDGET.                                          *)
(*                                                                         *)
(* Abstractions: one chat is current (NewChat replaces it and inherits the *)
(* cookie's mode and the chat's model); the model cookie, reasoning effort *)
(* and the `plan` mode are not modelled; a child's replacement, a resume   *)
(* and an app restart are the same step (the next turn opens a child);     *)
(* every new child opens in the settings default `default` on the adapter  *)
(* default model; a mid-turn drift is R7's notice and not asserted; a CLI  *)
(* that refuses a listed model after the set (R9's readback) is a failed   *)
(* turn and folds into `failed`. `intent`, `cookiePick` and `hostPick` are *)
(* ghosts; `act` labels the step.                                          *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS ECHO_INFERENCE, UI_WRITEBACK, REASSERT_MODE, MIRROR_MODE, RETRY_DEGRADED, NAIVE_FUZZY,
          MAX_REOPEN, DEGRADED_BUDGET

Modes == {"auto", "acceptEdits", "default"}
ModeOpt == Modes \cup {"none"}
SettingsDefault == "default"

\* Two lanes of one family, a model without auto, and an id the agent no longer lists.
Models == {"fable", "fable[1m]", "noauto", "withdrawn"}
Full == {"fable", "fable[1m]", "noauto"}         \* the authoritative list (the host's known set)
Degraded == {"fable", "noauto"}                  \* unversioned aliases only (2026-11-27 boot under load)
AdapterDefault == "fable"
Fuzzy(m) == IF m = "fable[1m]" THEN "fable" ELSE m

ListOf(l) == IF l = "full" THEN Full ELSE Degraded
OfferedFor(m, refused) == IF m = "noauto" \/ refused THEN Modes \ {"auto"} ELSE Modes
DefaultOf(offered) == IF "auto" \in offered THEN "auto" ELSE "acceptEdits"

ASSUME MAX_REOPEN \in Nat /\ DEGRADED_BUDGET \in Nat

VARIABLES
  intent,        \* ghost: the person's mode pick for this chat, or none
  cookiePick,    \* ghost: the last mode the person picked on this device, or none
  cookie,        \* the device cookie's mode (seeds new chats)
  uiMode,        \* the chat's execution config mode (what a turn sends)
  namedOnce,     \* a configured turn has named the current uiMode to the host
  wantModel,     \* the chat's model id
  hostPick,      \* ghost: the value the host treats as the person's pick, or none
  recDefault,    \* today's record: "norecord", "picked" (defaultModeId null) or the defaulted mode
  child,         \* an adapter child serves the chat
  cliMode,       \* the CLI's actual mode
  reportedMode,  \* the mode the adapter reports
  sessionModel,  \* the model the child runs
  list,          \* this child's model list: "full" or "degraded"
  autoRefused,   \* this child refused auto (typed "auto unavailable")
  sent,          \* this turn's mode on the wire, or none
  decision,      \* this turn's mode decision, or none
  phase,         \* idle, opening, configuring, setmode, prompting, failed
  failReason,    \* none, unavailable, degraded
  reopens,
  degradedLeft,
  act

vars == <<intent, cookiePick, cookie, uiMode, namedOnce, wantModel, hostPick, recDefault, child, cliMode,
          reportedMode, sessionModel, list, autoRefused, sent, decision, phase, failReason, reopens,
          degradedLeft, act>>

ChatVars == <<intent, cookiePick, cookie, uiMode, namedOnce, wantModel>>
ChildVars == <<child, cliMode, reportedMode, sessionModel, list, autoRefused>>
TurnVars == <<sent, decision, phase, failReason, reopens>>

Between == phase \in {"idle", "failed"}

TypeOK ==
  /\ intent \in ModeOpt /\ cookiePick \in ModeOpt /\ cookie \in ModeOpt /\ uiMode \in ModeOpt
  /\ namedOnce \in BOOLEAN /\ wantModel \in Models /\ hostPick \in ModeOpt
  /\ recDefault \in {"norecord", "picked"} \cup Modes
  /\ child \in BOOLEAN /\ cliMode \in Modes /\ reportedMode \in Modes /\ sessionModel \in Models
  /\ list \in {"full", "degraded"} /\ autoRefused \in BOOLEAN
  /\ sent \in ModeOpt /\ decision \in ModeOpt
  /\ phase \in {"idle", "opening", "configuring", "setmode", "prompting", "failed"}
  /\ failReason \in {"none", "unavailable", "degraded"}
  /\ reopens \in 0..MAX_REOPEN /\ degradedLeft \in 0..DEGRADED_BUDGET

\* The device may already hold a pick; a chat may hold any id, a withdrawn one included.
Init ==
  /\ cookiePick \in ModeOpt /\ cookie = cookiePick /\ intent = cookiePick /\ uiMode = cookiePick
  /\ namedOnce = FALSE /\ wantModel \in Models /\ hostPick = "none" /\ recDefault = "norecord"
  /\ child = FALSE /\ cliMode = SettingsDefault /\ reportedMode = SettingsDefault
  /\ sessionModel = AdapterDefault /\ list = "full" /\ autoRefused = FALSE
  /\ sent = "none" /\ decision = "none" /\ phase = "idle" /\ failReason = "none" /\ reopens = 0
  /\ degradedLeft = DEGRADED_BUDGET /\ act = "Init"

-----------------------------------------------------------------------------
(* The person and the composer *)

\* The picker offers the modes of the chat's model.
PickMode(m) ==
  /\ Between /\ m \in OfferedFor(wantModel, FALSE) /\ act' = "PickMode"
  /\ intent' = m /\ uiMode' = m /\ cookie' = m /\ cookiePick' = m /\ namedOnce' = FALSE
  /\ UNCHANGED <<wantModel, hostPick, recDefault>> /\ UNCHANGED ChildVars /\ UNCHANGED TurnVars
  /\ UNCHANGED degradedLeft

\* The picker lists the authoritative ids; switching clears a failed turn (the error card's switch action).
PickModel(m) ==
  /\ Between /\ m \in Full /\ m # wantModel /\ act' = "PickModel"
  /\ wantModel' = m /\ phase' = "idle" /\ failReason' = "none"
  /\ UNCHANGED <<intent, cookiePick, cookie, uiMode, namedOnce, hostPick, recDefault>>
  /\ UNCHANGED ChildVars /\ UNCHANGED <<sent, decision, reopens, degradedLeft>>

\* A new chat: the cookie seeds its mode, it keeps the model, and it has its own child and host record.
NewChat ==
  /\ Between /\ act' = "NewChat"
  /\ intent' = cookiePick /\ uiMode' = cookie /\ namedOnce' = FALSE
  /\ hostPick' = "none" /\ recDefault' = "norecord" /\ child' = FALSE
  /\ phase' = "idle" /\ failReason' = "none" /\ decision' = "none" /\ sent' = "none"
  /\ UNCHANGED <<cookiePick, cookie, wantModel, cliMode, reportedMode, sessionModel, list, autoRefused, reopens>>
  /\ UNCHANGED degradedLeft

\* `use-agent-config`: with a live session and no turn in flight, the session's confirmed mode is written
\* through `setActiveExecution`, into the chat and the cookie (Finding 6).
Echo ==
  /\ UI_WRITEBACK /\ Between /\ child /\ reportedMode # uiMode /\ act' = "Echo"
  /\ uiMode' = reportedMode /\ cookie' = reportedMode /\ namedOnce' = FALSE
  /\ UNCHANGED <<intent, cookiePick, wantModel, hostPick, recDefault>>
  /\ UNCHANGED ChildVars /\ UNCHANGED TurnVars /\ UNCHANGED degradedLeft

\* A turn sends the config's mode. A turn may also name none for a chat whose mode the host has already seen
\* (another client, or a stored execution whose mode was dropped once): "use my stored pick".
TurnStart ==
  /\ Between /\ act' = "TurnStart"
  /\ sent' \in {uiMode} \cup (IF namedOnce THEN {"none"} ELSE {})
  /\ phase' = IF child THEN "configuring" ELSE "opening"
  /\ decision' = "none" /\ failReason' = "none" /\ reopens' = 0
  /\ UNCHANGED <<intent, cookiePick, cookie, uiMode, namedOnce, wantModel, hostPick, recDefault>>
  /\ UNCHANGED ChildVars /\ UNCHANGED degradedLeft

-----------------------------------------------------------------------------
(* The adapter child *)

\* A new or resumed child opens in the settings default on the adapter default model, and its list may arrive
\* degraded.
Open ==
  /\ phase = "opening" /\ act' = "Open"
  /\ child' = TRUE /\ cliMode' = SettingsDefault /\ reportedMode' = SettingsDefault
  /\ sessionModel' = AdapterDefault /\ autoRefused' = FALSE
  /\ \/ list' = "full" /\ UNCHANGED degradedLeft
     \/ degradedLeft > 0 /\ list' = "degraded" /\ degradedLeft' = degradedLeft - 1
  /\ phase' = "configuring"
  /\ UNCHANGED ChatVars /\ UNCHANGED <<hostPick, recDefault, sent, decision, failReason, reopens>>

\* Idle expiry, eviction, a lease, a cwd change, a crash or an app restart.
ReplaceChild ==
  /\ Between /\ child /\ act' = "ReplaceChild"
  /\ child' = FALSE
  /\ UNCHANGED ChatVars /\ UNCHANGED <<hostPick, recDefault, cliMode, reportedMode, sessionModel, list, autoRefused>>
  /\ UNCHANGED TurnVars /\ UNCHANGED degradedLeft

\* The CLI leaves auto on its own (a classifier it cannot run, an unanswered request).
CliDrift ==
  /\ Between /\ child /\ cliMode = "auto" /\ act' = "CliDrift"
  /\ cliMode' = "default"
  /\ reportedMode' = IF MIRROR_MODE THEN "default" ELSE reportedMode
  /\ UNCHANGED ChatVars /\ UNCHANGED <<hostPick, recDefault, child, sessionModel, list, autoRefused>>
  /\ UNCHANGED TurnVars /\ UNCHANGED degradedLeft

-----------------------------------------------------------------------------
(* The host's configuring steps *)

\* The adapter clamps auto when the new model lacks it.
ApplyModel(m) ==
  /\ sessionModel' = m
  /\ IF m = "noauto" /\ cliMode = "auto"
       THEN cliMode' = "default" /\ reportedMode' = "default"
       ELSE UNCHANGED <<cliMode, reportedMode>>

SetModel ==
  /\ phase = "configuring" /\ act' = "SetModel"
  /\ \/ /\ wantModel \in ListOf(list)
        /\ ApplyModel(wantModel) /\ phase' = "setmode"
        /\ UNCHANGED <<child, failReason, reopens>>
     \/ /\ wantModel \notin ListOf(list) /\ NAIVE_FUZZY /\ Fuzzy(wantModel) \in ListOf(list)
        /\ ApplyModel(Fuzzy(wantModel)) /\ phase' = "setmode"
        /\ UNCHANGED <<child, failReason, reopens>>
     \/ /\ wantModel \notin ListOf(list) /\ ~(NAIVE_FUZZY /\ Fuzzy(wantModel) \in ListOf(list))
        /\ IF RETRY_DEGRADED /\ wantModel \in Full /\ reopens < MAX_REOPEN
             THEN /\ child' = FALSE /\ phase' = "opening" /\ reopens' = reopens + 1
                  /\ UNCHANGED <<failReason, cliMode, reportedMode, sessionModel>>
             ELSE /\ phase' = "failed"
                  /\ failReason' = IF RETRY_DEGRADED /\ wantModel \in Full THEN "degraded" ELSE "unavailable"
                  /\ UNCHANGED <<child, reopens, cliMode, reportedMode, sessionModel>>
  /\ UNCHANGED ChatVars /\ UNCHANGED <<hostPick, recDefault, list, autoRefused, sent, decision, degradedLeft>>

Offered == OfferedFor(sessionModel, autoRefused)

\* Today: `modeDecisionOf` with the `:692` fallback. Requested is the named mode, or the child's current value
\* for an owned chat; it is a pick when it differs from the last default and is offered.
TodayRequested == IF sent # "none" THEN sent ELSE IF recDefault = "picked" THEN reportedMode ELSE "none"
TodayIsPick == TodayRequested # "none" /\ TodayRequested # recDefault /\ TodayRequested \in Offered
\* Target: a named mode is the pick; an unnamed one uses the stored pick.
TargetPick == IF sent # "none" THEN sent ELSE hostPick

Decide ==
  IF ECHO_INFERENCE
    THEN IF TodayIsPick THEN TodayRequested ELSE DefaultOf(Offered)
    ELSE IF TargetPick # "none" /\ TargetPick \in Offered THEN TargetPick ELSE DefaultOf(Offered)

NextHostPick ==
  IF ECHO_INFERENCE THEN IF TodayIsPick THEN TodayRequested ELSE "none" ELSE TargetPick

NeedSet(d) == REASSERT_MODE \/ reportedMode # d

SetMode ==
  /\ phase = "setmode" /\ act' = "SetMode"
  /\ LET d == Decide IN
     /\ decision' = d /\ hostPick' = NextHostPick
     /\ recDefault' = IF ~ECHO_INFERENCE THEN recDefault ELSE IF TodayIsPick THEN "picked" ELSE DefaultOf(Offered)
     /\ IF NeedSet(d) THEN cliMode' = d /\ reportedMode' = d ELSE UNCHANGED <<cliMode, reportedMode>>
  /\ phase' = "prompting"
  /\ namedOnce' = (namedOnce \/ sent # "none")
  /\ UNCHANGED <<intent, cookiePick, cookie, uiMode, wantModel>>
  /\ UNCHANGED <<child, sessionModel, list, autoRefused, sent, failReason, reopens>>
  /\ UNCHANGED degradedLeft

\* The CLI refuses auto (plan, entitlement): a typed "auto unavailable" state, and the decision is taken again.
SetModeRefused ==
  /\ phase = "setmode" /\ Decide = "auto" /\ NeedSet("auto") /\ ~autoRefused /\ act' = "SetModeRefused"
  /\ autoRefused' = TRUE
  /\ UNCHANGED ChatVars /\ UNCHANGED <<hostPick, recDefault, child, cliMode, reportedMode, sessionModel, list>>
  /\ UNCHANGED TurnVars /\ UNCHANGED degradedLeft

TurnEnd ==
  /\ phase = "prompting" /\ act' = "TurnEnd"
  /\ phase' = "idle"
  /\ UNCHANGED ChatVars /\ UNCHANGED <<hostPick, recDefault>> /\ UNCHANGED ChildVars
  /\ UNCHANGED <<sent, decision, failReason, reopens, degradedLeft>>

Next ==
  \/ \E m \in Modes : PickMode(m)
  \/ \E m \in Models : PickModel(m)
  \/ NewChat \/ Echo \/ TurnStart
  \/ Open \/ ReplaceChild \/ CliDrift
  \/ SetModel \/ SetMode \/ SetModeRefused \/ TurnEnd

\* Fairness only on the host's and the adapter's own steps.
Fairness == WF_vars(Open) /\ WF_vars(SetModel) /\ WF_vars(SetMode)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

Prompting == phase = "prompting"

\* The prompt runs under the decided mode and the wanted model.
PromptUnderDecision == Prompting => cliMode = decision /\ sessionModel = wantModel

\* What the host treats as the person's pick is what the person picked, never a default or an echo.
DefaultNeverBecomesPick == Prompting => hostPick \in {"none", intent}

\* An offered pick is the decision after any replacement, failure or resume.
PickSurvives == Prompting /\ intent # "none" /\ intent \in Offered => decision = intent

\* A pick equal to the current default is still a pick.
PickEqualToDefaultIsKept == Prompting /\ intent # "none" => hostPick = intent

\* The cookie that seeds new chats carries only the person's picks.
CookieHoldsOnlyPicks == cookie = cookiePick

\* "Not offered" only when the id is absent from the authoritative list.
NoFalseRefusal == failReason = "unavailable" => wantModel \notin Full

\* The session never runs an id other than the one wanted.
NoLaneSwap == Prompting => sessionModel = wantModel

\* Quiescence: no turn in flight.
Quiescent == Between

\* The row shows the session's value; between turns it is the CLI's actual mode.
ShownIsEffective == Quiescent /\ child => reportedMode = cliMode

(* Liveness *)

TurnResolves == (phase \in {"opening", "configuring", "setmode"}) ~> (phase \in {"prompting", "failed"})

\* A wanted id the agent does list is reached despite a transient degraded list.
DegradedRecovers ==
  (phase \in {"opening", "configuring"} /\ wantModel \in Full) ~> Prompting
=============================================================================
