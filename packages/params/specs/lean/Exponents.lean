/-!
How `@taucad/params` finds the unit of a parameter that has none: `src/exponents.ts` in fractions.

Every number of a model is a product of powers of units. What a model does with its numbers gives linear equations over
those powers: two things that are added have the same power, what goes into `extrude` has power 1 of a length. The
solver keeps the equations it could take in as rows, each solved for one unknown. One system is kept for each base unit.
-/
namespace Params

/-! ## Forms: `Σ factor · unknown + constant` -/

structure Form where
  parts : List (Nat × Rat) := []
  constant : Rat := 0
deriving DecidableEq, Repr

/-- The powers of the unknowns, by number. -/
abbrev Powers := Nat → Rat

def total (v : Powers) : List (Nat × Rat) → Rat
  | [] => 0
  | (i, q) :: r => q * v i + total v r

def Form.at (f : Form) (v : Powers) : Rat := total v f.parts + f.constant

def factorOf (i : Nat) : List (Nat × Rat) → Rat
  | [] => 0
  | (j, q) :: r => if j = i then q else factorOf i r

/-- `a + k · b`, both in the order of the unknowns; what cancels is dropped. -/
def join (k : Rat) : List (Nat × Rat) → List (Nat × Rat) → List (Nat × Rat)
  | [], [] => []
  | [], (j, q) :: b => if k * q = 0 then join k [] b else (j, k * q) :: join k [] b
  | (i, p) :: a, [] => (i, p) :: join k a []
  | (i, p) :: a, (j, q) :: b =>
    if i < j then (i, p) :: join k a ((j, q) :: b)
    else if j < i then
      if k * q = 0 then join k ((i, p) :: a) b else (j, k * q) :: join k ((i, p) :: a) b
    else if p + k * q = 0 then join k a b
    else (i, p + k * q) :: join k a b
termination_by a b => a.length + b.length

theorem total_join (v : Powers) (k : Rat) (a b : List (Nat × Rat)) :
    total v (join k a b) = total v a + k * total v b := by
  fun_induction join k a b <;> simp only [total] at * <;> grind

def Form.plus (a : Form) (k : Rat) (b : Form) : Form := ⟨join k a.parts b.parts, a.constant + k * b.constant⟩

theorem at_plus (a b : Form) (k : Rat) (v : Powers) : (a.plus k b).at v = a.at v + k * b.at v := by
  simp only [Form.plus, Form.at, total_join]; grind

def unknown (i : Nat) : Form := ⟨[(i, 1)], 0⟩
theorem at_unknown (i : Nat) (v : Powers) : (unknown i).at v = v i := by simp only [unknown, Form.at, total]; grind

/-! ## The solver -/

/-- `form = 0`, in which `pivot` has the factor 1. -/
structure Row where
  pivot : Nat
  form : Form
deriving Repr

/-- Takes every solved unknown out of a form. -/
def reduce (rows : List Row) (f : Form) : Form :=
  rows.foldl (fun f r => f.plus (-factorOf r.pivot f.parts) r.form) f

/-- What became of one equation. -/
inductive Taken
  | new (rows : List Row)
  | known
  | clash
deriving Repr

/-- Takes in `f = 0`. An equation that cannot hold beside the others is left out. -/
def take (rows : List Row) (f : Form) : Taken :=
  let g := reduce rows f
  match g.parts with
  | [] => if g.constant = 0 then .known else .clash
  | (i, q) :: _ =>
    let r : Form := ⟨[], 0⟩
    let r := r.plus q⁻¹ g
    .new (rows.map (fun s => { s with form := s.form.plus (-factorOf i s.form.parts) r }) ++ [⟨i, r⟩])

/-- All equations in order: the rows, and for each equation whether it clashed with those taken in before it. -/
def solve (equations : List Form) : List Row × List Bool :=
  equations.foldl (fun (rows, clashes) f =>
    match take rows f with
    | .new rows => (rows, clashes ++ [false])
    | .known => (rows, clashes ++ [false])
    | .clash => (rows, clashes ++ [true])) ([], [])

/-- The power of a form, when the equations settle it. -/
def powerOf (rows : List Row) (f : Form) : Option Rat :=
  let g := reduce rows f
  if g.parts = [] then some g.constant else none

/-! ## What it says is so -/

def Hold (v : Powers) (rows : List Row) : Prop := ∀ r ∈ rows, r.form.at v = 0

theorem at_reduce (v : Powers) (rows : List Row) (h : Hold v rows) (f : Form) : (reduce rows f).at v = f.at v := by
  unfold reduce
  induction rows generalizing f with
  | nil => rfl
  | cons r rs ih =>
    rw [List.foldl_cons, ih (fun s m => h s (List.mem_cons_of_mem _ m)), at_plus, h r List.mem_cons_self]; grind

/-- **Whatever fits the equations fits the rows made of them.** -/
theorem take_sound (v : Powers) (rows : List Row) (f : Form) (h : Hold v rows) (e : f.at v = 0) :
    match take rows f with
    | .new rows' => Hold v rows'
    | .known => True
    | .clash => False := by
  have z : (reduce rows f).at v = 0 := by rw [at_reduce v rows h f, e]
  unfold take
  generalize reduce rows f = g at z
  obtain ⟨parts, constant⟩ := g
  cases parts with
  | nil => simp only [Form.at, total] at z; have : constant = 0 := by grind
           simp [this]
  | cons p rest =>
    intro r m
    have own : ((⟨[], 0⟩ : Form).plus p.2⁻¹ ⟨p :: rest, constant⟩).at v = 0 := by
      rw [at_plus, z]; simp only [Form.at, total]; grind
    simp only [List.mem_append, List.mem_map, List.mem_singleton] at m
    rcases m with ⟨s, n, rfl⟩ | rfl
    · simp only [at_plus, own, h s n]; grind
    · exact own

/-- An equation that adds nothing new follows from those before it. -/
theorem known_follows (v : Powers) (rows : List Row) (f : Form) (h : Hold v rows) (k : take rows f = .known) :
    f.at v = 0 := by
  rw [← at_reduce v rows h f]
  unfold take at k
  generalize reduce rows f = g at k ⊢
  obtain ⟨parts, constant⟩ := g
  cases parts with
  | nil => simp only at k; split at k
           · rename_i c; simp only [Form.at, total, c]; grind
           · cases k
  | cons => simp at k

/-- The equations that did not clash. -/
def kept (equations : List Form) (clashes : List Bool) : List Form :=
  ((equations.zip clashes).filter fun e => !e.2).map (·.1)

private abbrev step (st : List Row × List Bool) (f : Form) : List Row × List Bool :=
  match take st.1 f with
  | .new rows => (rows, st.2 ++ [false])
  | .known => (st.1, st.2 ++ [false])
  | .clash => (st.1, st.2 ++ [true])

private theorem solve_eq (equations : List Form) : solve equations = equations.foldl step ([], []) := rfl

private theorem step_length (st : List Row × List Bool) (f : Form) : (step st f).2.length = st.2.length + 1 := by
  simp only [step]; split <;> simp

private theorem fold_sound (v : Powers) : ∀ equations before st, st.2.length = before.length →
    ((∀ f ∈ kept before st.2, f.at v = 0) → Hold v st.1) →
    (∀ f ∈ kept (before ++ equations) (equations.foldl step st).2, f.at v = 0) →
    Hold v (equations.foldl step st).1 := by
  intro equations
  induction equations with
  | nil => intro before st _ h k; simpa using h (by simpa using k)
  | cons f rest ih =>
    intro before st len h k
    rw [List.foldl_cons] at k ⊢
    have e : before ++ f :: rest = (before ++ [f]) ++ rest := by simp
    rw [e] at k
    refine ih (before ++ [f]) (step st f) (by simp [step_length, len]) ?_ k
    intro m
    have zip : ∀ b, kept (before ++ [f]) (st.2 ++ [b]) = kept before st.2 ++ (if b then [] else [f]) := by
      intro b; cases b <;> simp [kept, List.zip_append len.symm]
    simp only [step] at m ⊢
    cases t : take st.1 f with
    | new rows =>
      simp only [t, zip] at m
      have old := h fun g n => m g (by simp [n])
      have := take_sound v st.1 f old (m f (by simp))
      simpa only [t] using this
    | known => simp only [t, zip] at m; exact h fun g n => m g (by simp [n])
    | clash => simp only [t, zip] at m; exact h fun g n => m g (by simpa using n)

/-- **A power that is found is the only one there can be**: every way to give the unknowns powers that fits the equations
taken in gives this form this power. -/
theorem power_sound (equations : List Form) (f : Form) (q : Rat) (v : Powers)
    (h : ∀ e ∈ kept equations (solve equations).2, e.at v = 0) (s : powerOf (solve equations).1 f = some q) :
    f.at v = q := by
  have rows : Hold v (solve equations).1 := by
    rw [solve_eq] at h ⊢
    exact fold_sound v equations [] ([], []) rfl (fun _ r m => by simp at m) (by simpa using h)
  rw [← at_reduce v _ rows f]
  unfold powerOf at s
  generalize reduce (solve equations).1 f = g at s ⊢
  simp only at s
  split at s
  · rename_i e; cases s; simp only [Form.at, e, total]; grind
  · cases s

/-- **A clash is a clash**: no powers fit the equations taken in before together with this one. -/
theorem clash_sound (equations : List Form) (f : Form) (v : Powers)
    (h : ∀ e ∈ kept equations (solve equations).2, e.at v = 0) (c : take (solve equations).1 f = .clash) :
    f.at v ≠ 0 := by
  have rows : Hold v (solve equations).1 := by
    rw [solve_eq] at h ⊢
    exact fold_sound v equations [] ([], []) rfl (fun _ r m => by simp at m) (by simpa using h)
  intro e
  have := take_sound v _ f rows e
  rw [c] at this
  exact this

/-! ## The solver answers -/

/-- `extrude(width + 2 * wall)`: both are lengths. -/
def box : List Form := [(unknown 0).plus (-1) (unknown 1), (unknown 0).plus 1 ⟨[], -1⟩]
theorem box_lengths : (powerOf (solve box).1 (unknown 0), powerOf (solve box).1 (unknown 1)) = (some 1, some 1) := by
  decide +kernel
/-- `extrude(area / width)`: nothing says which of the two is the length. -/
theorem open_question : powerOf (solve [((unknown 0).plus (-1) (unknown 1)).plus 1 ⟨[], -1⟩]).1 (unknown 0) = none := by
  decide +kernel
/-- One number is an angle in one place and a length in another. -/
theorem angle_for_length : (solve (box ++ [unknown 1])).2 = [false, false, true] := by decide +kernel

end Params

#print axioms Params.total_join
#print axioms Params.at_plus
#print axioms Params.at_unknown
#print axioms Params.at_reduce
#print axioms Params.take_sound
#print axioms Params.known_follows
#print axioms Params.power_sound
#print axioms Params.clash_sound
#print axioms Params.box_lengths
#print axioms Params.open_question
#print axioms Params.angle_for_length
