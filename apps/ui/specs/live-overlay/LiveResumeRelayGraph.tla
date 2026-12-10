------------------------- MODULE LiveResumeRelayGraph -------------------------
(***************************************************************************)
(* The second graph export of `LiveResume` (graphs.LiveResumeRelayGraph):  *)
(* the same state and actions under another module name, so `formal       *)
(* update` writes `LiveResumeRelayGraph/{graph,suite}.json` beside         *)
(* `LiveResume/`'s. It adds no behaviour. Its configuration puts the       *)
(* subscriber on a relaying worker with the checkpoint fold on, the scope  *)
(* W3's relay rows and W4's filter rows replay. To keep the graph under    *)
(* 1 MB, `GraphNext` is `LiveResume!Next` without the steps the first      *)
(* export already takes on the writer's own worker: `Lost`, `Unsubscribe`, *)
(* `Finalise` and `RunEnds`. A behaviour of `GraphNext` is a behaviour of  *)
(* `LiveResume`.                                                           *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS NBlocks, MaxLen, MaxSubs, MaxGens, TailCap, SubBudget,
          KeepTail, Anchored, Sync, FlushFirst, BlockRetire, DropOnHandover, StartOnly, OneAsk, FoldSparesAnchored,
          DropAtCap, UnanchorOnLt, Relay, AllowHandover, FoldCheckpoint, Labelled

VARIABLES
  started, produced, ended, orphan, durable, durableLen, runOver, gen, gens, tail, msgDropped, disturbed,
  holder, heard, await, cid, askq, bcast, chan, asks, hseen, relayed, muted,
  sub, subs, wire, shown, anchored, gap, waitEnd, resubs, folded, cpFolded, withheld, misplaced, over,
  act

ASSUME Labelled

L == INSTANCE LiveResume

GraphNext == L!Next /\ act' \notin {"Lost", "Unsubscribe", "Finalise", "RunEnds"}
Spec == L!Init /\ [][GraphNext]_L!vars
TypeOK == L!TypeOK
ShownIsPrefix == L!ShownIsPrefix
Quiescent == L!Quiescent

=============================================================================
