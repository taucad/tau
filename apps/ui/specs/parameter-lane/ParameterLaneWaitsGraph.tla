---------------------- MODULE ParameterLaneWaitsGraph ----------------------
(***************************************************************************)
(* The third labelled export of `ParameterLane`: a drag of a parameter     *)
(* that a program could draw, while the second request is never answered.  *)
(* It reaches the third wait in vain, which the other two exports do not.  *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
  Panes, Params, Values, Base, Guard, Breaks, Flag, Warm, Kept, VainLimit, SameBytes, MaxDrags, MaxMoves, MaxBuilds,
  MaxFails, MaxRefusals, MaxNoProgram, MaxUnchecked, MaxLeaves, ProgramComes, AskAnyTime, Endless, Fault, Labelled

VARIABLES
  act, rec, rend, run, evals, ev, sup, st, preview, shown, prog, ans, known, step, vain, checks, unchecked, anchors,
  drag, used

L == INSTANCE ParameterLane

Spec == L!Spec
TypeOK == L!TypeOK
AnchorsAreAnswers == L!AnchorsAreAnswers
EstimateOverAnAnswer == L!EstimateOverAnAnswer
NewerAnswerEndsEstimate == L!NewerAnswerEndsEstimate
CommittedTableEndsEstimate == L!CommittedTableEndsEstimate
FailureEndsEstimate == L!FailureEndsEstimate
CancelledEstimateIsRecord == L!CancelledEstimateIsRecord
RefusalEndsEstimates == L!RefusalEndsEstimates
NoEstimateCaptured == L!NoEstimateCaptured
NewerTableIsNotLate == L!NewerTableIsNotLate
FlagOffHasNoEstimate == L!FlagOffHasNoEstimate
WaitsAreBounded == L!WaitsAreBounded
EstimatesAskNothing == L!EstimatesAskNothing
CommitForgetsEarlierDrag == L!CommitForgetsEarlierDrag
ProgramNotOverrun == L!ProgramNotOverrun
RefusedStepEnds == L!RefusedStepEnds
ReadyProgramDraws == L!ReadyProgramDraws
ProgramKeepsDrag == L!ProgramKeepsDrag
KernelKeepsDrag == L!KernelKeepsDrag
PaneBesideKeepsEstimate == L!PaneBesideKeepsEstimate

=============================================================================
