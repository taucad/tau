------------------------------ MODULE LiveResume ------------------------------
(***************************************************************************)
(* One run's open step of text or reasoning blocks, the host's live        *)
(* fan-out, the holder's broadcast buffer, and one page subscriber that    *)
(* can attach, detach and reattach at any step, directly on the writer's   *)
(* worker or through one relaying worker (chat reconnect charter D5 to D7, *)
(* invariants I5 to I7).                                                   *)
(*                                                                         *)
(* The properties are the page's: what it shows of a live block is a      *)
(* prefix of what the host produced, and with a subscriber attached and    *)
(* the host idle it shows all of it. The host's half (the tail, its        *)
(* retirement, the relay's tail sync) is an assumption this model states   *)
(* and the host's own rows check (`live-resume.assumptions.test.ts`).      *)
(*                                                                         *)
(* A block's content is a length. Every native delta has length one, has   *)
(* no offset on the wire (`from = NoOffset`) and carries, as a ghost, the  *)
(* position it was produced at (`at`), so the monitors can tell content    *)
(* placed where it was produced from content placed elsewhere. The         *)
(* per-subscriber conflation buffer (#2901) merges consecutive deltas of   *)
(* one block that state no offset, and never merges one that states none  *)
(* with one that states an offset (`live-conflater.ts`), so applying a     *)
(* merged delta equals applying its parts in order: it is not an action    *)
(* here. The holder's broadcast buffer (`bcast`) is modelled, because the  *)
(* relay's `lt` can overtake it.                                           *)
(*                                                                         *)
(* Rule knobs (TRUE is the target; as built at `0d27459b5` is              *)
(* KeepTail = FALSE and Anchored = FALSE, never one without the other):    *)
(*   KeepTail        the writer keeps a tail and a subscribe sends it     *)
(*                   first (the spec plan's `Tail`; `Tail` is taken by    *)
(*                   Sequences)                                            *)
(*   Anchored        the page's filter withholds an offset-less delta of a *)
(*                   block it has not anchored, and resubscribes once per  *)
(*                   block                                                 *)
(*   Sync            a relaying worker asks the holder for its tail (`ls`) *)
(*                   and discards frames until the answer (`lt`)           *)
(*   FlushFirst      the holder posts its broadcast buffer before the `lt` *)
(*   BlockRetire     a block leaves the tail on its own final row; FALSE:  *)
(*                   any durable row of the message retires all its blocks *)
(*   DropOnHandover  a fenced or closed writer takes its tail with it      *)
(*   StartOnly       an entry is created only by its block's start         *)
(*   OneAsk          a relaying worker asks each holder once; FALSE: it    *)
(*                   asks again on every live frame it relays (witness)    *)
(*   FoldSparesAnchored  the page's fold of a checkpoint row never changes *)
(*                   an anchored block (programme control, 2026-12-02):    *)
(*                   it shows a prefix of what was produced, applied in    *)
(*                   order, and needs nothing from the row. An unanchored  *)
(*                   block shows the row's content as a durable view and   *)
(*                   stays unanchored until a tail entry's delta at 0      *)
(*                   replaces it or its end; a live start does not anchor  *)
(*                   it. The fold causes no resubscription. FALSE: the     *)
(*                   fold anchors the block, as the spec plan had it       *)
(*                   (`checkpoint-fold-ShownIsPrefix`)                     *)
(*   DropAtCap       past the cap the writer drops the message's tail;     *)
(*                   FALSE: it keeps growing (`no-cap-TailBounded`)        *)
(*   UnanchorOnLt    on its `lt` the relaying worker un-anchors, for that  *)
(*                   subscriber, every block it relayed a start of that    *)
(*                   the `lt`'s tail does not hold: it relays none of its  *)
(*                   offset-less deltas until its end (charter D7, C15,    *)
(*                   W3); FALSE: `relay-fence-ShownIsPrefix`               *)
(* Environment switches: Relay (the subscriber is on a worker that only    *)
(* relays), AllowHandover (fences and new generations happen), TailCap     *)
(* (below NBlocks * MaxLen the tail overflows), SubBudget (a subscribe on  *)
(* the writer's worker, and the holder's `lt`, send the tail only while it *)
(* fits; past it, none, and those blocks are `withheld`),                  *)
(* FoldCheckpoint (the page folds a block's checkpoint row, as built and   *)
(* as the charter has it; on in every target), Labelled (`act` names each  *)
(* step, for the graph export).                                            *)
(*                                                                         *)
(* Left out: tool parts (a late subscriber sent its tail gets a call's     *)
(* start, no input deltas and the whole input on its end; one sent no tail *)
(* gets the input deltas as before; all idempotent); ACP deltas            *)
(* (they state their offsets and take the rule of a replayed delta);       *)
(* pauses (they retire nothing and publish nothing); the attachment's      *)
(* resubscription after an unknown-run hold overflows (the model's one run *)
(* is known from the start). W2 and W4 cover those with rows.              *)
(*                                                                         *)
(* Bounds: the passing relay configuration (`target`) holds one block,     *)
(* one subscription, one change of holder and fences; `target-relay-drop`  *)
(* holds one block of three units past a cap of one; the configurations    *)
(* passing on the writer's own worker hold up to two blocks and two        *)
(* subscriptions, one to three units of content. In the nightly tier       *)
(* `target-wide` checks the relay at two subscriptions, `target-long` at   *)
(* three units, and `target-direct-wide` and `target-handover-wide` check  *)
(* safety at two blocks (`target-handover-wide-fits` with every tail       *)
(* sent).                                                                  *)
(*                                                                         *)
(* Correspondence:                                                         *)
(*   Start/Produce/EndBlock  `onLiveEvent` -> `createFanOut` `publish`      *)
(*                           (`agent-launcher.ts`)                         *)
(*   tail, TailEvents        `launchers/live-tail.ts` (W2, #3540)           *)
(*   Subscribe               `createFanOut` `subscribe`                     *)
(*   Post, Answer, RelayFrame `browser/live-relay.ts` (W3, #3543) and      *)
(*                           `browser/leadership.ts`                       *)
(*   muted, relayed          `live-relay.ts`'s per-subscriber state         *)
(*   Deliver                 `live-anchor.ts`'s verdict ahead of the       *)
(*                           reducer's `live` event, then                  *)
(*                           `projectAgentHostLiveEvent`                   *)
(*   anchored, DurableView   the projection's blocks (`anchored`,          *)
(*                           `checkpointed`, `isDurableView` in            *)
(*                           `chat-projection.logic.ts`); DoSubscribe's    *)
(*                           `anchored' = None` is `unanchor-live`         *)
(*   Resubscribe, Lost       `host-attachment.ts`                          *)
(*   FoldDurable             the projection's fold of a checkpoint or      *)
(*                           final row (`agent-host-event-projection.ts`)  *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS NBlocks,        \* blocks of the step's one message
          MaxLen,         \* content length a block reaches at most
          MaxSubs,        \* subscriptions the environment makes
          MaxGens,        \* changes of writer generation or holder
          TailCap,        \* the tail's cap, in content units
          SubBudget,      \* the most tail a subscribe sends, in content units; past it, none
          KeepTail, Anchored, Sync, FlushFirst, BlockRetire, DropOnHandover, StartOnly, OneAsk, FoldSparesAnchored,
          DropAtCap, UnanchorOnLt, Relay, AllowHandover, FoldCheckpoint, Labelled

ASSUME /\ NBlocks \in Nat \ {0} /\ MaxLen \in Nat \ {0} /\ MaxSubs \in Nat /\ MaxGens \in Nat /\ TailCap \in Nat
       /\ SubBudget \in Nat
       /\ \A k \in {KeepTail, Anchored, Sync, FlushFirst, BlockRetire, DropOnHandover, StartOnly, OneAsk,
                    FoldSparesAnchored, DropAtCap, UnanchorOnLt, Relay, AllowHandover, FoldCheckpoint, Labelled} :
                k \in BOOLEAN

Blocks == 1..NBlocks
NoOffset == -1

VARIABLES
  \* host
  started,     \* the block's start was published
  produced,    \* content length produced
  ended,       \* the block's end was published
  orphan,      \* the block's writer moved to another worker; nothing more is produced for it
  durable,     \* the block's durable row: "none", "checkpoint" or "final"
  durableLen,  \* the content length the block's checkpoint row holds
  runOver,     \* the run's terminal row
  gen,         \* the writer's generation: "live", or "dead" after a fence or close until a new one
  gens,        \* changes of generation or holder so far
  tail,        \* per block: [st |-> "absent" | "entry" | "dropped" | "retired", base, len]
  msgDropped,  \* the message's tail was dropped at the cap and stays dropped in this generation
  disturbed,   \* a generation ended, the holder changed or the tail overflowed (history)
  \* relay
  holder,      \* with Relay: "other" (another worker writes), "self" (the relaying worker took over) or "none"
  heard,       \* the relaying worker has heard the holder's heartbeat
  await,       \* the subscriber waits for the `lt` with correlation id `cid`
  cid,         \* the last correlation id asked
  askq,        \* the `ls` the holder has not answered, or 0
  bcast,       \* the holder's broadcast buffer: frames not yet posted
  chan,        \* the holder's posted frames to the relaying worker, in order
  asks,        \* `ls` sent for the current subscription
  hseen,       \* holders the current subscription has heard (a heartbeat, a change, or one heard at subscribe)
  relayed,     \* the relaying worker put the block's start on the current subscription's wire (a frame or an `lt`)
  muted,       \* un-anchored by an `lt` that does not hold the block: its offset-less deltas are not relayed
  \* page
  sub,         \* a subscription is open
  subs,        \* subscriptions the environment has made
  wire,        \* events queued to the current subscription
  shown,       \* content length the page presents
  anchored,    \* the block's start, or a delta stating offset 0, was applied on this subscription
  gap,         \* a delta was withheld for want of an anchor and its one resubscription is owed
  waitEnd,     \* the block's one resubscription is spent and it is still unanchored
  resubs,      \* resubscriptions this attachment made for the block (reset only by Lost)
  folded,      \* the page folded the block's final row
  cpFolded,    \* the page folded the block's checkpoint row
  withheld,    \* the block had an entry the current subscription was not sent: its tail was past SubBudget
  misplaced,   \* monitor: content landed at a position other than the one it was produced at
  over,        \* monitor: the page showed more than the host produced
  act          \* the step's label, for the graph export; constant unless Labelled

hostVars == <<started, produced, ended, orphan, durable, durableLen, runOver, gen, gens, tail, msgDropped, disturbed>>
relayVars == <<holder, heard, await, cid, askq, bcast, chan, asks, hseen, relayed, muted>>
pageVars == <<sub, subs, wire, shown, anchored, gap, waitEnd, resubs, folded, cpFolded, withheld, misplaced, over>>
vars == <<hostVars, relayVars, pageVars, act>>

Label(l) == IF Labelled THEN l ELSE "-"
Max(x, y) == IF x >= y THEN x ELSE y

Ev(b, k, f, l, a) == [b |-> b, k |-> k, from |-> f, len |-> l, at |-> a]
NoEv == Ev(1, "none", NoOffset, 0, 0)
\* A posted frame: a live event (`ev`), or an `lt` with its correlation id, its tail and the blocks it withheld.
Frm(k, e, id, evs, wh) == [k |-> k, ev |-> e, id |-> id, evs |-> evs, wh |-> wh]

Absent == [st |-> "absent", base |-> 0, len |-> 0]
Dropped == [st |-> "dropped", base |-> 0, len |-> 0]
Retired == [st |-> "retired", base |-> 0, len |-> 0]

RECURSIVE SumFrom(_, _)
SumFrom(t, i) == IF i > NBlocks THEN 0 ELSE (IF t[i].st = "entry" THEN t[i].len ELSE 0) + SumFrom(t, i + 1)
TailSize(t) == SumFrom(t, 1)

\* What the writer replays to a new subscriber: per block in the tail, its start, one delta stating offset 0 with the
\* content so far, and its end where it ended.
TailOf(b) ==
  IF tail[b].st = "entry"
  THEN <<Ev(b, "start", NoOffset, 0, 0), Ev(b, "delta", 0, tail[b].len, tail[b].base)>>
       \o (IF ended[b] THEN <<Ev(b, "end", NoOffset, produced[b], 0)>> ELSE <<>>)
  ELSE <<>>
RECURSIVE TailFrom(_)
TailFrom(i) == IF i > NBlocks THEN <<>> ELSE TailOf(i) \o TailFrom(i + 1)
TailEvents == IF KeepTail THEN TailFrom(1) ELSE <<>>

RetireAll(t) == [c \in Blocks |-> IF t[c].st = "entry" THEN Retired ELSE t[c]]
DropEntries(t) == [c \in Blocks |-> IF t[c].st = "entry" THEN Absent ELSE t[c]]
FreshTail(t) == [c \in Blocks |-> IF t[c].st = "retired" THEN t[c] ELSE Absent]
OrphanOpen == [c \in Blocks |-> orphan[c] \/ (started[c] /\ ~ended[c])]
None == [c \in Blocks |-> FALSE]

\* A writer exists: on the subscriber's own worker, or a holder the relaying worker listens to.
Writer == ~Relay \/ holder # "none"
Open(b) == started[b] /\ ~ended[b] /\ ~orphan[b]
\* The subscriber is served by the worker that writes the run.
Local == ~Relay \/ holder = "self"

TypeOK ==
  /\ started \in [Blocks -> BOOLEAN] /\ ended \in [Blocks -> BOOLEAN] /\ orphan \in [Blocks -> BOOLEAN]
  /\ produced \in [Blocks -> 0..MaxLen]
  /\ durable \in [Blocks -> {"none", "checkpoint", "final"}] /\ durableLen \in [Blocks -> 0..MaxLen]
  /\ runOver \in BOOLEAN /\ gen \in {"live", "dead"} /\ gens \in 0..MaxGens
  /\ tail \in [Blocks -> [st : {"absent", "entry", "dropped", "retired"}, base : 0..MaxLen, len : 0..MaxLen]]
  /\ msgDropped \in BOOLEAN /\ disturbed \in BOOLEAN
  /\ holder \in {"other", "self", "none"} /\ heard \in BOOLEAN /\ await \in BOOLEAN
  /\ cid \in Nat /\ askq \in Nat /\ asks \in Nat /\ hseen \in Nat
  /\ bcast \in Seq([b : Blocks, k : {"start", "delta", "end"}, from : {NoOffset} \cup 0..MaxLen,
                    len : 0..MaxLen, at : 0..MaxLen])
  /\ chan \in Seq([k : {"ev", "lt"}, ev : [b : Blocks, k : STRING, from : Int, len : Nat, at : Nat],
                   id : Nat, evs : Seq([b : Blocks, k : STRING, from : Int, len : Nat, at : Nat]),
                   wh : [Blocks -> BOOLEAN]])
  /\ relayed \in [Blocks -> BOOLEAN] /\ muted \in [Blocks -> BOOLEAN]
  /\ sub \in BOOLEAN /\ subs \in 0..MaxSubs
  /\ wire \in Seq([b : Blocks, k : {"start", "delta", "end"}, from : {NoOffset} \cup 0..MaxLen,
                   len : 0..MaxLen, at : 0..MaxLen])
  /\ shown \in [Blocks -> Nat]
  /\ anchored \in [Blocks -> BOOLEAN] /\ gap \in [Blocks -> BOOLEAN] /\ waitEnd \in [Blocks -> BOOLEAN]
  /\ resubs \in [Blocks -> Nat] /\ folded \in [Blocks -> BOOLEAN] /\ cpFolded \in [Blocks -> BOOLEAN]
  /\ withheld \in [Blocks -> BOOLEAN]
  /\ misplaced \in BOOLEAN /\ over \in BOOLEAN
  /\ act \in STRING

Init ==
  /\ started = None /\ ended = None /\ orphan = None
  /\ produced = [c \in Blocks |-> 0]
  /\ durable = [c \in Blocks |-> "none"] /\ durableLen = [c \in Blocks |-> 0]
  /\ runOver = FALSE /\ gen = "live" /\ gens = 0
  /\ tail = [c \in Blocks |-> Absent]
  /\ msgDropped = FALSE /\ disturbed = FALSE
  /\ holder = IF Relay THEN "other" ELSE "self"
  /\ heard \in IF Relay THEN BOOLEAN ELSE {FALSE}
  /\ await = FALSE /\ cid = 0 /\ askq = 0 /\ bcast = <<>> /\ chan = <<>> /\ asks = 0 /\ hseen = 0
  /\ relayed = None /\ muted = None
  /\ sub = FALSE /\ subs = 0 /\ wire = <<>>
  /\ shown = [c \in Blocks |-> 0]
  /\ anchored = None /\ gap = None /\ waitEnd = None
  /\ resubs = [c \in Blocks |-> 0]
  /\ folded = None /\ cpFolded = None /\ withheld = None
  /\ misplaced = FALSE /\ over = FALSE
  /\ act = Label("Init")

-----------------------------------------------------------------------------
(* Host *)

\* An event the writer publishes: into the holder's broadcast buffer when another worker holds the chat, otherwise
\* straight to the subscriber of this worker's fan-out. Publishing never depends on the generation: a fenced writer
\* that was not closed keeps publishing.
Publish(e) ==
  IF Relay /\ holder = "other"
  THEN /\ bcast' = Append(bcast, e) /\ UNCHANGED wire
  ELSE /\ wire' = (IF sub THEN Append(wire, e) ELSE wire) /\ UNCHANGED bcast

Start(b) ==
  /\ Writer /\ ~runOver /\ ~started[b] /\ (IF b = 1 THEN TRUE ELSE started[b - 1])
  /\ started' = [started EXCEPT ![b] = TRUE]
  /\ tail' = IF KeepTail /\ gen = "live" /\ ~msgDropped
             THEN [tail EXCEPT ![b] = [st |-> "entry", base |-> 0, len |-> 0]] ELSE tail
  /\ Publish(Ev(b, "start", NoOffset, 0, 0))
  /\ act' = Label("Start")
  /\ UNCHANGED <<produced, ended, orphan, durable, durableLen, runOver, gen, gens, msgDropped, disturbed>>
  /\ UNCHANGED <<holder, heard, await, cid, askq, chan, asks, hseen, relayed, muted>>
  /\ UNCHANGED <<sub, subs, shown, anchored, gap, waitEnd, resubs, folded, cpFolded, withheld, misplaced, over>>

\* One delta. It extends the block's entry while the generation is live; without StartOnly a delta for a block with
\* no entry creates one at its own position (a tail rebuilt from the middle of a block), unless the message's tail was
\* dropped in this generation. Past the cap the message's tail is dropped and stays dropped until a new generation or
\* holder; without DropAtCap it keeps growing.
Produce(b) ==
  /\ Writer /\ Open(b) /\ produced[b] < MaxLen
  /\ LET p == produced[b]
         grown == IF KeepTail /\ gen = "live" /\ tail[b].st = "entry"
                  THEN [tail EXCEPT ![b].len = @ + 1]
                  ELSE IF KeepTail /\ gen = "live" /\ ~StartOnly /\ ~msgDropped /\ tail[b].st \in {"absent", "dropped"}
                  THEN [tail EXCEPT ![b] = [st |-> "entry", base |-> p, len |-> 1]]
                  ELSE tail
         spill == DropAtCap /\ TailSize(grown) > TailCap
     IN /\ tail' = IF spill THEN [c \in Blocks |-> IF grown[c].st = "entry" THEN Dropped ELSE grown[c]] ELSE grown
        /\ msgDropped' = (msgDropped \/ spill)
        /\ disturbed' = (disturbed \/ spill)
        /\ produced' = [produced EXCEPT ![b] = p + 1]
        /\ Publish(Ev(b, "delta", NoOffset, 1, p))
  /\ act' = Label("Produce")
  /\ UNCHANGED <<started, ended, orphan, durable, durableLen, runOver, gen, gens>>
  /\ UNCHANGED <<holder, heard, await, cid, askq, chan, asks, hseen, relayed, muted>>
  /\ UNCHANGED <<sub, subs, shown, anchored, gap, waitEnd, resubs, folded, cpFolded, withheld, misplaced, over>>

\* The block's end carries its whole content; the block stays in the tail until its final row.
EndBlock(b) ==
  /\ Writer /\ Open(b)
  /\ ended' = [ended EXCEPT ![b] = TRUE]
  /\ Publish(Ev(b, "end", NoOffset, produced[b], 0))
  /\ act' = Label("EndBlock")
  /\ UNCHANGED <<started, produced, orphan, durable, durableLen, runOver, gen, gens, tail, msgDropped, disturbed>>
  /\ UNCHANGED <<holder, heard, await, cid, askq, chan, asks, hseen, relayed, muted>>
  /\ UNCHANGED <<sub, subs, shown, anchored, gap, waitEnd, resubs, folded, cpFolded, withheld, misplaced, over>>

\* A durable checkpoint row of an open block: it holds the content so far (`durableLen`, read only by the page's fold,
\* so left at 0 without FoldCheckpoint). With BlockRetire it retires nothing.
Checkpoint(b) ==
  /\ Writer /\ Open(b) /\ durable[b] = "none"
  /\ durable' = [durable EXCEPT ![b] = "checkpoint"]
  /\ durableLen' = IF FoldCheckpoint THEN [durableLen EXCEPT ![b] = produced[b]] ELSE durableLen
  /\ tail' = IF BlockRetire THEN tail ELSE RetireAll(tail)
  /\ act' = Label("Checkpoint")
  /\ UNCHANGED <<started, produced, ended, orphan, runOver, gen, gens, msgDropped, disturbed>>
  /\ UNCHANGED relayVars
  /\ UNCHANGED pageVars

\* The block's final durable row. With BlockRetire it retires that block only.
Finalise(b) ==
  /\ Writer /\ ended[b] /\ durable[b] # "final"
  /\ durable' = [durable EXCEPT ![b] = "final"]
  /\ UNCHANGED durableLen
  /\ tail' = IF ~BlockRetire THEN RetireAll(tail)
             ELSE IF tail[b].st = "entry" THEN [tail EXCEPT ![b] = Retired] ELSE tail
  /\ act' = Label("Finalise")
  /\ UNCHANGED <<started, produced, ended, orphan, runOver, gen, gens, msgDropped, disturbed>>
  /\ UNCHANGED relayVars
  /\ UNCHANGED pageVars

\* The run's terminal row retires everything of the run.
RunEnds ==
  /\ Writer /\ ~runOver /\ started[1]
  /\ \A b \in Blocks : started[b] => durable[b] = "final"
  /\ runOver' = TRUE
  /\ tail' = RetireAll(tail)
  /\ act' = Label("RunEnds")
  /\ UNCHANGED <<started, produced, ended, orphan, durable, durableLen, gen, gens, msgDropped, disturbed>>
  /\ UNCHANGED relayVars
  /\ UNCHANGED pageVars

\* The writer is fenced or closed. With DropOnHandover its tail goes with it.
Handover ==
  /\ AllowHandover /\ Writer /\ gen = "live" /\ gens < MaxGens
  /\ gen' = "dead" /\ gens' = gens + 1 /\ disturbed' = TRUE
  /\ tail' = IF DropOnHandover THEN DropEntries(tail) ELSE tail
  /\ act' = Label("Handover")
  /\ UNCHANGED <<started, produced, ended, orphan, durable, durableLen, runOver, msgDropped>>
  /\ UNCHANGED relayVars
  /\ UNCHANGED pageVars

\* A new generation begins with an empty tail; blocks already open get no entry.
NewGeneration ==
  /\ AllowHandover /\ Writer /\ gen = "dead"
  /\ gen' = "live" /\ tail' = FreshTail(tail) /\ msgDropped' = FALSE
  /\ act' = Label("NewGeneration")
  /\ UNCHANGED <<started, produced, ended, orphan, durable, durableLen, runOver, gens, disturbed>>
  /\ UNCHANGED relayVars
  /\ UNCHANGED pageVars

-----------------------------------------------------------------------------
(* Page *)

\* A new subscription: the superseded wire is discarded, every block is unanchored, what the page shows stays. On
\* the writer's worker the tail is put on the wire in the same step. On a relaying worker that hears a holder, with
\* Sync, the worker asks it and waits for its `lt`; with no holder heard it registers at once.
\* An `ls` under a new correlation id. `asks` counts the asks and `hseen` the holders heard, each on its own events,
\* so NoResyncLoop compares two counts (`OneAsk = FALSE` is its witness).
AskFrom(a, h) ==
  /\ await' = TRUE /\ cid' = cid + 1 /\ askq' = cid + 1 /\ asks' = a + 1 /\ hseen' = h

\* The writer's `createFanOut` sends the whole tail only while it fits the page's early staging (W2, #3540,
\* `liveTailSubscriberBytes`), here SubBudget units of content; past it the subscriber is sent no tail at all, as
\* without KeepTail, and the blocks it was not sent are marked `withheld` for this subscription. The targets set it
\* below their cap, so both branches are explored; their twins `target-direct-fits` and `target-handover-wide-fits` set
\* it at the cap so that every tail, the two-block tail with content in both included, is sent.
Withhold == KeepTail /\ TailSize(tail) > SubBudget

DoSubscribe ==
  /\ sub' = TRUE
  /\ anchored' = None
  /\ gap' = None
  /\ relayed' = None /\ muted' = None
  /\ IF Local
     THEN /\ wire' = IF Withhold THEN <<>> ELSE TailEvents
          /\ withheld' = IF Withhold THEN [c \in Blocks |-> tail[c].st = "entry"] ELSE None
          /\ await' = FALSE /\ asks' = 0 /\ hseen' = 0 /\ UNCHANGED <<cid, askq>>
     ELSE IF holder = "other" /\ Sync /\ heard
     THEN /\ wire' = <<>> /\ withheld' = None /\ AskFrom(0, 1)
     ELSE /\ wire' = <<>> /\ withheld' = None
          /\ await' = FALSE /\ asks' = 0 /\ hseen' = (IF holder = "other" /\ heard THEN 1 ELSE 0)
          /\ UNCHANGED <<cid, askq>>

\* The environment subscribes: a page opens, or the attachment that replaced a lost one subscribes.
Subscribe ==
  /\ ~sub /\ subs < MaxSubs
  /\ subs' = subs + 1
  /\ DoSubscribe
  /\ act' = Label("Subscribe")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, bcast, chan>>
  /\ UNCHANGED <<shown, waitEnd, resubs, folded, cpFolded, misplaced, over>>

\* The attachment's own resubscription, once per block that had a delta withheld.
Resubscribe ==
  /\ Anchored /\ sub /\ \E b \in Blocks : gap[b]
  /\ resubs' = [c \in Blocks |-> IF gap[c] THEN resubs[c] + 1 ELSE resubs[c]]
  /\ DoSubscribe
  /\ act' = Label("Resubscribe")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, bcast, chan>>
  /\ UNCHANGED <<subs, shown, waitEnd, folded, cpFolded, misplaced, over>>

\* The page unsubscribes, or the fan-out drops a subscriber that fell behind: the wire is discarded.
Unsubscribe ==
  /\ sub
  /\ sub' = FALSE /\ wire' = <<>> /\ await' = FALSE /\ gap' = None
  /\ relayed' = None /\ muted' = None
  /\ act' = Label("Unsubscribe")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, cid, askq, bcast, chan, asks, hseen>>
  /\ UNCHANGED <<subs, shown, anchored, waitEnd, resubs, folded, cpFolded, withheld, misplaced, over>>

\* The subscription ends on its own or the client dies: the loss is reported and the overlay cleared (HA2, HA3), down to
\* what the folded durable rows hold; the store replaces the attachment, so its per-block resubscription counts start
\* again.
Lost ==
  /\ sub
  /\ sub' = FALSE /\ wire' = <<>> /\ await' = FALSE
  /\ relayed' = None /\ muted' = None
  /\ shown' = [c \in Blocks |-> IF folded[c] THEN shown[c] ELSE IF cpFolded[c] THEN durableLen[c] ELSE 0]
  /\ anchored' = None /\ gap' = None /\ waitEnd' = None
  /\ resubs' = [c \in Blocks |-> 0]
  /\ act' = Label("Lost")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, cid, askq, bcast, chan, asks, hseen>>
  /\ UNCHANGED <<subs, folded, cpFolded, withheld, misplaced, over>>

Cleared(f, b) == [f EXCEPT ![b] = FALSE]

\* The page rule for one event. A start anchors its block. A delta stating an offset is placed by the projection
\* when the offset is within what the page holds and dropped otherwise; offset 0 anchors. An offset-less delta is
\* appended when its block is anchored, or always without Anchored (as built); with Anchored it is otherwise withheld
\* and owes the block's one resubscription, or, that spent, waits for the block's end. An end sets the whole content.
\* Anything for a block whose final row is folded is ignored. With FoldSparesAnchored a block whose checkpoint row is
\* folded and which is not anchored on this subscription is in the durable view: a start does not anchor it (it may be
\* the live start of a block the row already holds); a tail entry's delta at 0 anchors it and replaces what the page
\* shows with the entry's content, so nothing the row holds is applied again; its end closes it.
DurableView(b) == FoldSparesAnchored /\ cpFolded[b] /\ ~anchored[b]

Apply(e) ==
  LET b == e.b IN
  IF folded[b] THEN UNCHANGED <<shown, anchored, gap, waitEnd, misplaced, over>>
  ELSE IF e.k = "start" /\ DurableView(b)
  THEN UNCHANGED <<shown, anchored, gap, waitEnd, misplaced, over>>
  ELSE IF e.k = "start"
  THEN /\ anchored' = [anchored EXCEPT ![b] = TRUE]
       /\ gap' = Cleared(gap, b) /\ waitEnd' = Cleared(waitEnd, b)
       /\ UNCHANGED <<shown, misplaced, over>>
  ELSE IF e.k = "end"
  THEN /\ shown' = [shown EXCEPT ![b] = e.len]
       /\ gap' = Cleared(gap, b) /\ waitEnd' = Cleared(waitEnd, b)
       /\ over' = (over \/ e.len > produced[b])
       /\ UNCHANGED <<anchored, misplaced>>
  ELSE IF e.from = 0 /\ DurableView(b)
  THEN /\ shown' = [shown EXCEPT ![b] = e.len]
       /\ misplaced' = (misplaced \/ e.at # e.from)
       /\ over' = (over \/ e.len > produced[b])
       /\ anchored' = [anchored EXCEPT ![b] = TRUE]
       /\ gap' = Cleared(gap, b) /\ waitEnd' = Cleared(waitEnd, b)
  ELSE IF e.from # NoOffset
  THEN IF e.from <= shown[b]
       THEN /\ shown' = [shown EXCEPT ![b] = Max(shown[b], e.from + e.len)]
            /\ misplaced' = (misplaced \/ e.at # e.from)
            /\ over' = (over \/ Max(shown[b], e.from + e.len) > produced[b])
            /\ IF e.from = 0
               THEN /\ anchored' = [anchored EXCEPT ![b] = TRUE]
                    /\ gap' = Cleared(gap, b) /\ waitEnd' = Cleared(waitEnd, b)
               ELSE UNCHANGED <<anchored, gap, waitEnd>>
       ELSE UNCHANGED <<shown, anchored, gap, waitEnd, misplaced, over>>
  ELSE IF ~Anchored \/ anchored[b]
  THEN /\ shown' = [shown EXCEPT ![b] = shown[b] + e.len]
       /\ misplaced' = (misplaced \/ e.at # shown[b])
       /\ over' = (over \/ shown[b] + e.len > produced[b])
       /\ UNCHANGED <<anchored, gap, waitEnd>>
  ELSE IF resubs[b] < 1
  THEN /\ gap' = [gap EXCEPT ![b] = TRUE]
       /\ UNCHANGED <<shown, anchored, waitEnd, misplaced, over>>
  ELSE /\ waitEnd' = [waitEnd EXCEPT ![b] = TRUE]
       /\ UNCHANGED <<shown, anchored, gap, misplaced, over>>

Deliver ==
  /\ sub /\ wire # <<>>
  /\ wire' = Tail(wire)
  /\ Apply(Head(wire))
  /\ act' = Label("Deliver")
  /\ UNCHANGED hostVars
  /\ UNCHANGED relayVars
  /\ UNCHANGED <<sub, subs, resubs, folded, cpFolded, withheld>>

\* The page folds a block's durable row, whatever its subscription. Without FoldSparesAnchored a checkpoint row raises
\* what the page shows to at least the row's content and the block then counts as anchored until a subscription
\* replaces the one that fed it (the projection raises the streamed content to the checkpoint's text,
\* `agent-host-event-projection.ts`; the spec plan's section 1 before the ruling). With it (programme control,
\* 2026-12-02) the fold never changes an anchored block: what it shows is a prefix of what was produced, applied in
\* order from the live stream, so it needs nothing from the row and cannot have text applied twice. An unanchored
\* block (never live-seen, gapped, waiting, or held) shows the row's content as a durable view and stays unanchored,
\* with its gap or wait as it was; a tail entry's delta at 0 or its end anchors or closes it. The fold never causes a
\* resubscription. A final row closes the block at its whole content.
FoldDurable(b) ==
  /\ \/ /\ FoldCheckpoint /\ durable[b] = "checkpoint" /\ ~cpFolded[b] /\ ~folded[b]
        /\ cpFolded' = [cpFolded EXCEPT ![b] = TRUE]
        /\ UNCHANGED folded
        /\ IF FoldSparesAnchored
           THEN /\ shown' = IF anchored[b] THEN shown ELSE [shown EXCEPT ![b] = Max(shown[b], durableLen[b])]
                /\ UNCHANGED <<anchored, gap, waitEnd>>
           ELSE /\ shown' = [shown EXCEPT ![b] = Max(shown[b], durableLen[b])]
                /\ anchored' = [anchored EXCEPT ![b] = TRUE]
                /\ gap' = Cleared(gap, b) /\ waitEnd' = Cleared(waitEnd, b)
     \/ /\ durable[b] = "final" /\ ~folded[b]
        /\ folded' = [folded EXCEPT ![b] = TRUE]
        /\ shown' = [shown EXCEPT ![b] = produced[b]]
        /\ UNCHANGED <<anchored, cpFolded>>
        /\ gap' = Cleared(gap, b) /\ waitEnd' = Cleared(waitEnd, b)
  /\ act' = Label("FoldDurable")
  /\ UNCHANGED hostVars
  /\ UNCHANGED relayVars
  /\ UNCHANGED <<sub, subs, wire, resubs, withheld, misplaced, over>>

-----------------------------------------------------------------------------
(* Relay *)

\* The holder's broadcast buffer posts its oldest frame.
Post ==
  /\ Relay /\ bcast # <<>>
  /\ chan' = Append(chan, Frm("ev", Head(bcast), 0, <<>>, None))
  /\ bcast' = Tail(bcast)
  /\ act' = Label("Post")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, await, cid, askq, asks, hseen, relayed, muted>>
  /\ UNCHANGED pageVars

\* The holder answers an `ls`: with FlushFirst it posts its broadcast buffer first, then its tail as one `lt`. The
\* tail is the one a subscribe on its own worker is sent (W3: `live-tail.ts`'s `snapshot`), so the subscriber budget
\* applies: past SubBudget the `lt` holds no tail and names the blocks it withheld, which the subscriber reads as
\* without a tail (`withheld`), as a direct subscribe past the budget does.
Answer ==
  /\ Relay /\ holder = "other" /\ askq # 0
  /\ LET flushed == [i \in 1..Len(bcast) |-> Frm("ev", bcast[i], 0, <<>>, None)]
         lt == Frm("lt", NoEv, askq, IF Withhold THEN <<>> ELSE TailEvents,
                   IF Withhold THEN [c \in Blocks |-> tail[c].st = "entry"] ELSE None)
     IN /\ chan' = (IF FlushFirst THEN chan \o flushed ELSE chan) \o <<lt>>
        /\ bcast' = IF FlushFirst THEN <<>> ELSE bcast
  /\ askq' = 0
  /\ act' = Label("Answer")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, await, cid, asks, hseen, relayed, muted>>
  /\ UNCHANGED pageVars

\* The `lt`'s tail holds the block: it replays the block's start.
Holds(evs, c) == \E i \in 1..Len(evs) : evs[i].b = c /\ evs[i].k = "start"

\* The relaying worker takes the next frame: a live frame is relayed unless its subscriber waits for an `lt`; the
\* `lt` with the awaited id delivers the tail and ends the wait; any other `lt` is discarded. Without OneAsk the
\* worker asks the holder again after every live frame it relays.
\* With UnanchorOnLt (charter D7, programme control's ruling of 2026-12-02, C15) the `lt` un-anchors, for this
\* subscriber, every block whose start the worker relayed to it and which the `lt`'s tail does not hold: frames were
\* discarded while it waited, so the block's next offset-less delta would land past a gap. The worker relays none of
\* that block's offset-less deltas until its end, a delta stating offset 0 or a start; what the page already shows of
\* it is an in-order prefix and stays (no wire change, D16, so the page is told nothing), and the block is shown at its
\* end or by its final row. A block the `lt` holds is anchored again by its start and its delta at 0.
RelayFrame ==
  /\ Relay /\ chan # <<>>
  /\ chan' = Tail(chan)
  /\ LET f == Head(chan) IN
     IF f.k = "ev"
     THEN LET e == f.ev
              open == sub /\ ~await
              silenced == UnanchorOnLt /\ muted[e.b] /\ e.k = "delta" /\ e.from = NoOffset
          IN /\ wire' = (IF open /\ ~silenced THEN Append(wire, e) ELSE wire)
             /\ relayed' = IF open /\ e.k = "start" THEN [relayed EXCEPT ![e.b] = TRUE] ELSE relayed
             /\ muted' = IF open /\ (e.k # "delta" \/ e.from = 0) THEN [muted EXCEPT ![e.b] = FALSE] ELSE muted
             /\ UNCHANGED withheld
             /\ IF ~OneAsk /\ Sync /\ sub /\ ~await /\ holder = "other" /\ heard
                THEN AskFrom(asks, hseen)
                ELSE UNCHANGED <<await, cid, askq, asks, hseen>>
     ELSE IF sub /\ await /\ f.id = cid
     THEN /\ wire' = wire \o f.evs /\ await' = FALSE /\ UNCHANGED <<cid, askq, asks, hseen>>
          /\ withheld' = f.wh
          /\ relayed' = [c \in Blocks |-> relayed[c] \/ Holds(f.evs, c)]
          /\ muted' = IF UnanchorOnLt
                      THEN [c \in Blocks |-> ~Holds(f.evs, c) /\ (muted[c] \/ relayed[c])]
                      ELSE muted
     ELSE UNCHANGED <<wire, await, cid, askq, asks, hseen, relayed, muted, withheld>>
  /\ act' = Label("RelayFrame")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, heard, bcast>>
  /\ UNCHANGED <<sub, subs, shown, anchored, gap, waitEnd, resubs, folded, cpFolded, misplaced, over>>

\* The holder's first heartbeat is heard: the subscription has heard one more holder, and a subscriber registered
\* without a holder asks it now.
Heartbeat ==
  /\ Relay /\ holder = "other" /\ ~heard
  /\ heard' = TRUE
  /\ IF sub /\ Sync THEN AskFrom(asks, hseen + 1)
     ELSE /\ hseen' = (IF sub THEN hseen + 1 ELSE hseen) /\ UNCHANGED <<await, cid, askq, asks>>
  /\ act' = Label("Heartbeat")
  /\ UNCHANGED hostVars
  /\ UNCHANGED <<holder, bcast, chan, relayed, muted>>
  /\ UNCHANGED pageVars

\* Another worker becomes the holder: a new writer with a new generation and an empty tail. The open stream stays
\* open and the subscriber asks the new holder under a new correlation id.
HolderChanges ==
  /\ Relay /\ holder = "other" /\ heard /\ gens < MaxGens
  /\ gens' = gens + 1 /\ disturbed' = TRUE /\ gen' = "live"
  /\ tail' = FreshTail(tail) /\ msgDropped' = FALSE /\ orphan' = OrphanOpen
  /\ bcast' = <<>>
  /\ IF sub /\ Sync THEN AskFrom(asks, hseen + 1)
     ELSE /\ askq' = 0 /\ hseen' = (IF sub THEN hseen + 1 ELSE hseen) /\ UNCHANGED <<await, cid, asks>>
  /\ act' = Label("HolderChanges")
  /\ UNCHANGED <<started, produced, ended, durable, durableLen, runOver>>
  /\ UNCHANGED <<holder, heard, chan, relayed, muted>>
  /\ UNCHANGED pageVars

\* The holder releases and no other is heard: no `lt` can come, so a waiting subscriber is registered at once. The
\* release travels on the chat's channel behind everything the holder posted, so the worker reads it once `chan` is
\* empty; what the holder had not posted is lost with it, a suffix of its blocks, which stay unfinished.
HolderLeaves ==
  /\ Relay /\ holder = "other" /\ gens < MaxGens /\ chan = <<>>
  /\ holder' = "none" /\ heard' = FALSE
  /\ gens' = gens + 1 /\ disturbed' = TRUE /\ gen' = "dead"
  /\ tail' = IF DropOnHandover THEN DropEntries(tail) ELSE tail
  /\ orphan' = OrphanOpen
  /\ bcast' = <<>> /\ askq' = 0 /\ await' = FALSE
  /\ act' = Label("HolderLeaves")
  /\ UNCHANGED <<started, produced, ended, durable, durableLen, runOver, msgDropped>>
  /\ UNCHANGED <<cid, chan, asks, hseen, relayed, muted>>
  /\ UNCHANGED pageVars

\* The relaying worker starts to hold the chat: a waiting subscriber is registered at once and served this worker's
\* own tail, which under the new generation holds nothing yet. The claim follows the previous holder's release, which
\* is ordered behind everything it posted.
BecomeHolder ==
  /\ Relay /\ holder # "self" /\ gens < MaxGens /\ chan = <<>>
  /\ holder' = "self"
  /\ gens' = gens + 1 /\ disturbed' = TRUE /\ gen' = "live"
  /\ tail' = FreshTail(tail) /\ msgDropped' = FALSE /\ orphan' = OrphanOpen
  /\ bcast' = <<>> /\ askq' = 0 /\ await' = FALSE
  /\ act' = Label("BecomeHolder")
  /\ UNCHANGED <<started, produced, ended, durable, durableLen, runOver>>
  /\ UNCHANGED <<heard, cid, chan, asks, hseen, relayed, muted>>
  /\ UNCHANGED pageVars

-----------------------------------------------------------------------------

Next ==
  \/ \E b \in Blocks : Start(b) \/ Produce(b) \/ EndBlock(b) \/ Checkpoint(b) \/ Finalise(b) \/ FoldDurable(b)
  \/ RunEnds \/ Handover \/ NewGeneration
  \/ Subscribe \/ Resubscribe \/ Unsubscribe \/ Lost \/ Deliver
  \/ Post \/ Answer \/ RelayFrame \/ Heartbeat \/ HolderChanges \/ HolderLeaves \/ BecomeHolder

Spec == Init /\ [][Next]_vars

\* The page and the workers keep working; the host and the environment (subscriptions, losses, holders) need not.
FairSpec ==
  /\ Spec
  /\ WF_vars(Deliver) /\ WF_vars(Resubscribe) /\ \A b \in Blocks : WF_vars(FoldDurable(b))
  /\ WF_vars(Post) /\ WF_vars(Answer) /\ WF_vars(RelayFrame) /\ WF_vars(Heartbeat)

-----------------------------------------------------------------------------
(* Properties *)

\* I5: the page shows a prefix of what the host produced, and nothing twice.
ShownIsPrefix == ~misplaced /\ ~over /\ \A b \in Blocks : shown[b] <= produced[b]

\* I7: the tail never exceeds its cap (`no-cap-TailBounded` is its witness).
TailBounded == TailSize(tail) <= TailCap

\* I7 and D5: a tail exists only while its writer's generation is live. The relaying worker has no tail at all.
TailOnlyAtWriter == gen = "dead" => \A b \in Blocks : tail[b].st \in {"absent", "retired", "dropped"}

\* D6 and D7: at most one resubscription per block per attachment, and one `ls` per holder the subscription heard.
\* `asks` and `hseen` count different events (an ask, a holder heard), so the second conjunct can fail:
\* `reask-NoResyncLoop` is its witness.
NoResyncLoop == (\A b \in Blocks : resubs[b] <= 1) /\ asks <= hseen

\* The subscriber's worker can reach the writer's tail: it is the writer's, or it relays a holder it has heard.
Reach == Local \/ (holder = "other" /\ heard)

\* No block gives up waiting for its end while a tail it can reach holds it: once the subscriber waits on no `lt` and
\* its wire is empty, a block the tail holds is not in waitEnd. So Converges is not met vacuously by a block that
\* stopped growing. On a relaying worker a block may wait for its end while no holder is heard, until the first
\* heartbeat's `lt` anchors it; a block the tail lost (a fence, an overflow) may wait for its end for good.
\* A block whose entry the current subscription was not sent (`withheld`, the tail past SubBudget) is read as without a
\* tail, as built before W2: it may wait for its end.
NoGivingUpWithATail ==
  KeepTail =>
    \A b \in Blocks : (sub /\ ~await /\ wire = <<>> /\ Reach /\ tail[b].st = "entry" /\ ~withheld[b]) => ~waitEnd[b]

\* The quiescence predicate of Converges (formal verification policy rule 5): nothing is in flight to the subscriber
\* and no resubscription or `lt` is owed.
Quiescent ==
  /\ wire = <<>> /\ bcast = <<>> /\ chan = <<>> /\ sub
  /\ \A b \in Blocks : ~gap[b]
  /\ ~await

Converged == \A b \in Blocks : ~withheld[b] => shown[b] = produced[b]

\* I6: with a subscriber attached from some point on, one live generation throughout and no overflow, the page's live
\* text of every block its subscription was sent (not `withheld`) reaches the host's. A withheld block is read as
\* without a tail, as in NoGivingUpWithATail. The host takes finitely many steps, so it is idle from some point on in
\* every behaviour.
\* The #2297 lasso as built: one delta, then a subscriber with no tail, then the host idle, Quiescent with
\* shown < produced.
Converges == <>[](sub /\ ~disturbed) => <>[](Quiescent /\ Converged)

=============================================================================
