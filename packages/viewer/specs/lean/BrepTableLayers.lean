/-!
BrepTableLayers — what is drawn over the committed words of a BRep table
(`packages/viewer/src/graphics/three/materials/brep-table-layers.ts`).

A table's words are on screen once. The pose of its joints and the steps of a parameter drag write over them, each only
words of its own, and some words are both's: the instances' transforms. Clearing a layer writes the committed values back
into that layer's words and no others.

Proved, for any words, any layers and any order of events:
- `one_layer`: the screen is the committed words with the shown layer's words over them. Nothing of an earlier layer is left.
- `step_first`: while a step is shown, a pose changes nothing on screen.
- `back_to_committed`: once the drag has ended and the joints are back, the screen is the committed table.
- `pose_returns`: when a drag ends, or its first step is refused, the joints' pose at that time is on screen.

Assumed of the code around the rule, and true of `createBrepTablePreview`: a drawn layer writes all of its words, a cleared
one the committed values of them, and a refused step writes nothing. The layers of the rule are compared with the
TypeScript through the goldens `BrepTableLayersOracle.lean` writes (`brep-table-layers.differential.test.ts`).
-/
namespace BrepTableLayers

/-- `none` for nothing, `some 0` for the pose, `some (n + 1)` for the words of a set of steps. -/
abbrev Layer := Option Nat

structure Layers where
  shown : Layer
  isNew : Bool
  isPosed : Bool
deriving DecidableEq, Repr

def committedLayers : Layers := ⟨none, false, false⟩

inductive Event where
  | pose | rest | refused | ended | replaced
  | step (n : Nat)
deriving DecidableEq, Repr

structure Change where
  layers : Layers
  clear : Layer := none
  draw : Layer := none
deriving DecidableEq, Repr

def stepShown : Layer → Bool
  | some (_ + 1) => true
  | _ => false

def withoutStep (l : Layers) : Change :=
  if l.isPosed then { layers := ⟨some 0, false, true⟩, draw := some 0 } else { layers := committedLayers }

def next (l : Layers) : Event → Change
  | .pose =>
    if stepShown l.shown then { layers := { l with isPosed := true } }
    else { layers := ⟨some 0, false, true⟩, draw := some 0 }
  | .rest =>
    if stepShown l.shown then { layers := { l with isPosed := false } }
    else { layers := committedLayers, clear := l.shown }
  | .step n =>
    if l.shown = some (n + 1) then { layers := { l with isNew := false }, draw := some (n + 1) }
    else { layers := ⟨some (n + 1), true, l.isPosed⟩, clear := l.shown, draw := some (n + 1) }
  | .refused => if stepShown l.shown && l.isNew then withoutStep l else { layers := l }
  | .ended => if stepShown l.shown then { withoutStep l with clear := l.shown } else { layers := l }
  | .replaced => withoutStep l

/-! ## The screen -/

abbrev Words := Nat → Int

/-- Which words each layer writes: never changed while its layer lives. -/
abbrev Domain := Nat → Nat → Bool

def over (dom : Nat → Bool) (value base : Words) : Words := fun w => if dom w then value w else base w

structure Screen where
  committed : Words
  words : Words
  /-- What each layer's words hold: the last pose, and the last step that was drawn. -/
  value : Nat → Words

def clear (dom : Domain) (layer : Layer) (s : Screen) : Screen :=
  match layer with
  | none => s
  | some n => { s with words := over (dom n) s.committed s.words }

def draw (dom : Domain) (layer : Layer) (s : Screen) : Screen :=
  match layer with
  | none => s
  | some n => { s with words := over (dom n) (s.value n) s.words }

structure State where
  layers : Layers
  screen : Screen

/-- What happens: the joints move, a step comes and is drawn or refused, the drag ends, another table comes. -/
inductive Input where
  | pose (value : Words)
  | rest
  | step (n : Nat) (value : Words) (isDrawn : Bool)
  | ended
  | replaced (committed : Words)

def setValue (s : Screen) (n : Nat) (value : Words) : Screen :=
  { s with value := fun m => if m = n then value else s.value m }

def act (dom : Domain) (st : State) (c : Change) : State :=
  ⟨c.layers, draw dom c.draw (clear dom c.clear st.screen)⟩

def run (dom : Domain) (st : State) : Input → State
  | .pose value => act dom { st with screen := setValue st.screen 0 value } (next st.layers .pose)
  | .rest => act dom st (next st.layers .rest)
  | .step n value isDrawn =>
    let c := next st.layers (.step n)
    if isDrawn then act dom { st with screen := setValue st.screen (n + 1) value } c
    else
      -- The layer before it is cleared; the step writes nothing, and the rule hears so.
      let st := act dom st { c with draw := none }
      act dom st (next st.layers .refused)
  | .ended => act dom st (next st.layers .ended)
  | .replaced committed =>
    act dom { st with screen := { st.screen with committed, words := committed } } (next st.layers .replaced)

/-- The committed words with the shown layer's over them. -/
def expected (dom : Domain) (st : State) : Words :=
  match st.layers.shown with
  | none => st.screen.committed
  | some n => over (dom n) (st.screen.value n) st.screen.committed

/-- The screen is as expected, the joints' pose is shown only when they have one, and behind a step or not at all. -/
structure Sound (dom : Domain) (st : State) : Prop where
  words : st.screen.words = expected dom st
  posed : st.layers.shown = some 0 → st.layers.isPosed = true
  behind : st.layers.isPosed = true → st.layers.shown ≠ none

theorem over_over (d : Nat → Bool) (v u b : Words) : over d v (over d u b) = over d v b := by
  funext w; simp only [over]; split <;> rfl

theorem over_self (d : Nat → Bool) (b : Words) : over d b b = b := by
  funext w; simp only [over]; split <;> rfl

theorem start_sound (dom : Domain) (words : Words) (value : Nat → Words) :
    Sound dom ⟨committedLayers, ⟨words, words, value⟩⟩ :=
  ⟨rfl, by simp [committedLayers], by simp [committedLayers]⟩

set_option linter.unusedSimpArgs false in
theorem run_sound (dom : Domain) (st : State) (h : Sound dom st) (i : Input) : Sound dom (run dom st i) := by
  obtain ⟨⟨shown, isNew, isPosed⟩, ⟨committed, words, value⟩⟩ := st
  obtain ⟨hw, hp, hb⟩ := h
  simp only [expected] at hw hp hb
  subst hw
  cases i with
  | step n v isDrawn =>
    by_cases same : shown = some (n + 1)
    · subst same
      cases isDrawn <;> cases isNew <;> cases isPosed <;> constructor <;>
        simp_all [run, next, act, withoutStep, stepShown, clear, draw, setValue, committedLayers, expected, over_over,
          over_self]
    · rcases shown with _ | _ | k <;> cases isDrawn <;> cases isNew <;> cases isPosed <;> constructor <;>
        simp_all [run, next, act, withoutStep, stepShown, clear, draw, setValue, committedLayers, expected, over_over,
          over_self]
  | _ =>
    rcases shown with _ | _ | k <;> cases isNew <;> cases isPosed <;> constructor <;>
      simp_all [run, next, act, withoutStep, stepShown, clear, draw, setValue, committedLayers, expected, over_over,
        over_self]

def runs (dom : Domain) : State → List Input → State := List.foldl (run dom)

theorem runs_sound (dom : Domain) (is : List Input) : ∀ st, Sound dom st → Sound dom (runs dom st is) := by
  induction is with
  | nil => exact fun _ h => h
  | cons i is ih => exact fun st h => ih _ (run_sound dom st h i)

def start (words : Words) (value : Nat → Words) : State := ⟨committedLayers, ⟨words, words, value⟩⟩

/-- After any events the screen is the committed words with the shown layer's over them. -/
theorem one_layer (dom : Domain) (words : Words) (value : Nat → Words) (is : List Input) :
    let st := runs dom (start words value) is
    st.screen.words = expected dom st :=
  (runs_sound dom is _ (start_sound dom words value)).words

/-- While a step is shown, the joints move nothing on screen. -/
theorem step_first (dom : Domain) (st : State) (h : stepShown st.layers.shown = true) (value : Words) :
    (run dom st (.pose value)).screen.words = st.screen.words ∧ (run dom st .rest).screen.words = st.screen.words := by
  simp [run, next, act, h, clear, draw, setValue]

/-- Once the drag has ended and the joints are back, nothing is over the committed words. -/
theorem back_to_committed (dom : Domain) (words : Words) (value : Nat → Words) (is : List Input) :
    let st := runs dom (start words value) (is ++ [.ended, .rest])
    st.screen.words = st.screen.committed := by
  intro st
  have shown : st.layers.shown = none := by
    simp only [st, runs, List.foldl_append, List.foldl_cons, List.foldl_nil]
    generalize List.foldl (run dom) (start words value) is = before
    obtain ⟨⟨shown, isNew, isPosed⟩, screen⟩ := before
    rcases shown with _ | _ | k <;> cases isPosed <;>
      simp [run, next, act, withoutStep, stepShown, committedLayers]
  have := (one_layer dom words value (is ++ [.ended, .rest]))
  simp only [expected] at this
  rw [show (runs dom (start words value) (is ++ [.ended, .rest])).layers.shown = none from shown] at this
  exact this

/-- The end of a drag shows the pose the joints have, as does the refusal of a step that had just cleared it. -/
theorem pose_returns (dom : Domain) (st : State) (posed : st.layers.isPosed = true)
    (sound : Sound dom st) :
    (run dom st .ended).layers.shown = some 0 ∧
      ∀ n value, st.layers.shown = some 0 → (run dom st (.step n value false)).layers.shown = some 0 := by
  obtain ⟨⟨shown, isNew, isPosed⟩, screen⟩ := st
  have behind := sound.behind posed
  simp only at posed behind
  subst posed
  constructor
  · rcases shown with _ | _ | k <;> simp_all [run, next, act, withoutStep, stepShown]
  · intro n value h
    simp only at h
    subst h
    simp [run, next, act, withoutStep, stepShown]

/-- The rule is not empty: a step drawn over a pose would leave the pose's words, were the pose not cleared first. -/
theorem clearing_matters :
    over (fun w => w == 1) (fun _ => 7) (over (fun w => w == 0) (fun _ => 5) (fun _ => 0)) 0 = 5 := by decide

end BrepTableLayers

#print axioms BrepTableLayers.over_over
#print axioms BrepTableLayers.over_self
#print axioms BrepTableLayers.start_sound
#print axioms BrepTableLayers.run_sound
#print axioms BrepTableLayers.runs_sound
#print axioms BrepTableLayers.one_layer
#print axioms BrepTableLayers.step_first
#print axioms BrepTableLayers.back_to_committed
#print axioms BrepTableLayers.pose_returns
#print axioms BrepTableLayers.clearing_matters
