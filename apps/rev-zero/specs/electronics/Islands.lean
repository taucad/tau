/-!
# Each island is solved alone

The code is `islands` in `core/src/protocol/wiring.rs`. It sorts the metals of a circuit into those that are held and
islands of those that are not. Here is why each island may be solved without the others, why their answers put together
are an answer of the whole, and why an answer that was kept stands as long as nothing in its island changed.

It is about one state of a circuit: every switch, channel and range at one of its values. What a law says of volts and
currents is left open, so it may be a resistor, a diode or a transistor. Numbers are exact fractions.
-/
namespace Islands

/-- Volts of each metal, and amperes out of each metal into each law. -/
structure State where
  volts : Nat → Rat
  amps : Nat → Nat → Rat

/-- One law in one state. `load` is what it takes out of each metal when that is given, and then its volts say nothing.
Otherwise it `says` something of the volts at its ends and of its own currents, and of nothing else (`near`). -/
structure Law where
  id : Nat
  ends : List Nat
  load : Option (Nat → Rat)
  says : (Nat → Rat) → (Nat → Rat) → Prop
  near : ∀ v w i, (∀ m ∈ ends, v m = w m) → says v i → says w i

def Obeys (l : Law) (s : State) : Prop :=
  match l.load with
  | some amps => ∀ m ∈ l.ends, s.amps l.id m = amps m
  | none => l.says s.volts (s.amps l.id)

/-- What leaves a metal through a law. -/
def leaves (s : State) (m : Nat) (l : Law) : Rat := if m ∈ l.ends then s.amps l.id m else 0

def total : List Law → (Law → Rat) → Rat
  | [], _ => 0
  | l :: rest, f => f l + total rest f

/-- Some laws are solved: their held ends have the volts that are given, each law is obeyed, and at every metal of `inside`
as much comes in as goes out. This is all that a solver is handed. -/
def Solves (laws : List Law) (held : Nat → Bool) (volts : Nat → Rat) (inside : Nat → Bool) (s : State) : Prop :=
  (∀ l ∈ laws, ∀ m ∈ l.ends, held m = true → s.volts m = volts m)
  ∧ (∀ l ∈ laws, Obeys l s)
  ∧ (∀ m, inside m = true → total laws (leaves s m) = 0)

/-- A circuit in one state, with the island of each metal that is not held. -/
structure Circuit where
  laws : List Law
  held : Nat → Bool
  volts : Nat → Rat
  home : Nat → Nat
  /-- No two laws are one. -/
  ids : ∀ a ∈ laws, ∀ b ∈ laws, a.id = b.id → a = b
  /-- What Kani proves of `together`: the ends of a law that are not held are in one island, unless it is a load. -/
  one : ∀ l ∈ laws, l.load = none → ∀ a ∈ l.ends, ∀ b ∈ l.ends, held a = false → held b = false → home a = home b

variable (c : Circuit)

def free (m : Nat) : Bool := !c.held m

/-- The metals of an island. -/
def inside (h m : Nat) : Bool := !c.held m && c.home m == h

/-- The laws of an island: those with an end in it. -/
def own (h : Nat) : List Law := c.laws.filter fun l => l.ends.any (inside c h)

/-- The laws of none: every end is held. -/
def rim : List Law := c.laws.filter fun l => l.ends.all c.held

/-- The whole circuit is solved. -/
def Whole (s : State) : Prop := Solves c.laws c.held c.volts (free c) s

/-- An island is solved: with its own laws, what is held at its edge, and nothing else. -/
def Island (h : Nat) (s : State) : Prop := Solves (own c h) c.held c.volts (inside c h) s

/-- What lies between held metals alone does what its given volts make it do. -/
def Rim (s : State) : Prop := Solves (rim c) c.held c.volts (fun _ => false) s

theorem in_inside {h m : Nat} : inside c h m = true ↔ c.held m = false ∧ c.home m = h := by
  simp [inside]

theorem in_own {h : Nat} {l : Law} : l ∈ own c h ↔ l ∈ c.laws ∧ ∃ m ∈ l.ends, c.held m = false ∧ c.home m = h := by
  simp [own, List.mem_filter, in_inside]

theorem in_rim {l : Law} : l ∈ rim c ↔ l ∈ c.laws ∧ ∀ m ∈ l.ends, c.held m = true := by
  simp [rim, List.mem_filter]

theorem total_filter (laws : List Law) (p : Law → Bool) (f : Law → Rat) (h : ∀ l ∈ laws, p l = false → f l = 0) :
    total (laws.filter p) f = total laws f := by
  induction laws with
  | nil => rfl
  | cons l rest ih =>
    have hr := ih (fun x hx => h x (List.mem_cons_of_mem _ hx))
    cases hp : p l with
    | true => simp only [List.filter_cons, hp, ite_true, total, hr]
    | false =>
      have h0 := h l List.mem_cons_self hp
      simp only [List.filter_cons, hp, total, h0]
      grind

theorem total_same (laws : List Law) (f g : Law → Rat) (h : ∀ l ∈ laws, f l = g l) : total laws f = total laws g := by
  induction laws with
  | nil => rfl
  | cons l rest ih => simp only [total]; rw [h l List.mem_cons_self, ih (fun x hx => h x (List.mem_cons_of_mem _ hx))]

theorem total_perm {a b : List Law} (p : a.Perm b) (f : Law → Rat) : total a f = total b f := by
  induction p with
  | nil => rfl
  | cons _ _ ih => simp only [total, ih]
  | swap _ _ _ => simp only [total]; grind
  | trans _ _ h1 h2 => rw [h1, h2]

/-- At a metal of an island the island's own laws are all that there are. -/
theorem own_total (s : State) {h m : Nat} (hm : inside c h m = true) :
    total (own c h) (leaves s m) = total c.laws (leaves s m) := by
  apply total_filter
  intro l _ hp
  simp only [leaves]
  split
  · next hin =>
    have := List.any_eq_false.1 hp m hin
    exact absurd hm this
  · rfl

/-- **An answer of the whole is an answer of every island, and an answer of every island at once is one of the whole.** -/
theorem whole_is_islands (s : State) : Whole c s ↔ (∀ h, Island c h s) ∧ Rim c s := by
  constructor
  · rintro ⟨hv, ho, hb⟩
    refine ⟨fun h => ⟨?_, ?_, ?_⟩, ?_, ?_, ?_⟩
    · exact fun l hl => hv l ((in_own c).1 hl).1
    · exact fun l hl => ho l ((in_own c).1 hl).1
    · intro m hm
      rw [own_total c s hm]
      exact hb m (by simp [free, ((in_inside c).1 hm).1])
    · exact fun l hl => hv l ((in_rim c).1 hl).1
    · exact fun l hl => ho l ((in_rim c).1 hl).1
    · intro m hm; cases hm
  · rintro ⟨hi, hr⟩
    have cases_of : ∀ l ∈ c.laws, l ∈ rim c ∨ ∃ h, l ∈ own c h := by
      intro l hl
      by_cases h : ∀ m ∈ l.ends, c.held m = true
      · exact Or.inl ((in_rim c).2 ⟨hl, h⟩)
      · obtain ⟨m, hm⟩ := Classical.not_forall.1 h
        obtain ⟨hin, hh⟩ := Classical.not_imp.1 hm
        exact Or.inr ⟨c.home m, (in_own c).2 ⟨hl, m, hin, by simpa using hh, rfl⟩⟩
    refine ⟨?_, ?_, ?_⟩
    · intro l hl
      rcases cases_of l hl with h | ⟨h, ho⟩
      · exact hr.1 l h
      · exact (hi h).1 l ho
    · intro l hl
      rcases cases_of l hl with h | ⟨h, ho⟩
      · exact hr.2.1 l h
      · exact (hi h).2.1 l ho
    · intro m hm
      have hm' : inside c (c.home m) m = true := (in_inside c).2 ⟨by simpa [free] using hm, rfl⟩
      rw [← own_total c s hm']
      exact (hi (c.home m)).2.2 m hm'

/-- The island of a law that is no load and has an end that is not held. -/
def lawHome (id : Nat) : Option Nat :=
  (c.laws.find? fun l => l.id == id).bind fun l => (l.ends.find? (free c)).map c.home

/-- One state out of one for each island and one for the rim, each of which may have been worked out in any order. -/
def glued (alone : Nat → State) (edge : State) : State where
  volts m := if c.held m then c.volts m else (alone (c.home m)).volts m
  amps id m :=
    match (c.laws.find? fun l => l.id == id).bind (·.load) with
    | some amps => amps m
    | none => match lawHome c id with
      | some h => (alone h).amps id m
      | none => edge.amps id m

theorem found {l : Law} (hl : l ∈ c.laws) : (c.laws.find? fun x => x.id == l.id) = some l := by
  cases h : c.laws.find? fun x => x.id == l.id with
  | none =>
    have := List.find?_eq_none.1 h l hl
    simp at this
  | some x =>
    have hx := List.mem_of_find?_eq_some h
    have hid := List.find?_some h
    rw [c.ids x hx l hl (by simpa using hid)]

theorem obeys_glued (alone : Nat → State) (edge : State) (hi : ∀ h, Island c h (alone h)) (hr : Rim c edge)
    {l : Law} (hl : l ∈ c.laws) : Obeys l (glued c alone edge) := by
  unfold Obeys
  cases hload : l.load with
  | some amps =>
    intro m _
    simp [glued, found c hl, hload]
  | none =>
    simp only
    cases hf : l.ends.find? (free c) with
    | some a =>
      -- It is a law of the island of `a`, and all its other ends are held or there too.
      have ha := List.mem_of_find?_eq_some hf
      have hah : c.held a = false := by simpa [free] using List.find?_some hf
      have hown : l ∈ own c (c.home a) := (in_own c).2 ⟨hl, a, ha, hah, rfl⟩
      have hsolved := hi (c.home a)
      have hs := hsolved.2.1 l hown
      simp only [Obeys, hload] at hs
      have hamps : (glued c alone edge).amps l.id = (alone (c.home a)).amps l.id := by
        funext m; simp [glued, found c hl, hload, lawHome, hf]
      rw [hamps]
      refine l.near _ _ _ (fun m hm => ?_) hs
      cases hh : c.held m with
      | true => simp only [glued, hh, ite_true]; exact hsolved.1 l hown m hm hh
      | false => simp [glued, hh, c.one l hl hload m hm a ha hh hah]
    | none =>
      have hheld : ∀ m ∈ l.ends, c.held m = true := by
        intro m hm
        have := List.find?_eq_none.1 hf m hm
        simpa [free] using this
      have hrim : l ∈ rim c := (in_rim c).2 ⟨hl, hheld⟩
      have hs := hr.2.1 l hrim
      simp only [Obeys, hload] at hs
      have hamps : (glued c alone edge).amps l.id = edge.amps l.id := by
        funext m; simp [glued, found c hl, hload, lawHome, hf]
      rw [hamps]
      refine l.near _ _ _ (fun m hm => ?_) hs
      simp only [glued, hheld m hm, ite_true]
      exact hr.1 l hrim m hm (hheld m hm)

/-- **Each island is solved alone.** Take any answer of each, worked out without a look at another, and what the parts
between held metals do. Put together they are an answer of the whole. -/
theorem solved_alone (alone : Nat → State) (edge : State) (hi : ∀ h, Island c h (alone h)) (hr : Rim c edge) :
    Whole c (glued c alone edge) := by
  refine ⟨fun l _ m _ hh => by simp [glued, hh], fun l hl => obeys_glued c alone edge hi hr hl, ?_⟩
  intro m hm
  have hh : c.held m = false := by simpa [free] using hm
  have hin : inside c (c.home m) m = true := (in_inside c).2 ⟨hh, rfl⟩
  have hb := (hi (c.home m)).2.2 m hin
  rw [own_total c _ hin] at hb
  rw [← hb]
  apply total_same
  intro l hl
  simp only [leaves]
  split
  · next hmem =>
    have hown : l ∈ own c (c.home m) := (in_own c).2 ⟨hl, m, hmem, hh, rfl⟩
    cases hload : l.load with
    | some amps =>
      have hs := (hi (c.home m)).2.1 l hown
      simp only [Obeys, hload] at hs
      simp [glued, found c hl, hload, hs m hmem]
    | none =>
      cases hf : l.ends.find? (free c) with
      | none =>
        have := List.find?_eq_none.1 hf m hmem
        simp [free, hh] at this
      | some a =>
        have ha := List.mem_of_find?_eq_some hf
        have hah : c.held a = false := by simpa [free] using List.find?_some hf
        simp [glued, found c hl, hload, lawHome, hf, c.one l hl hload a ha m hmem hah hh]
  · rfl

/-- And its volts there are those of the island's own answer, so a check that reads one island reads that answer alone. -/
theorem volts_are_its_own (alone : Nat → State) (edge : State) {h m : Nat} (hm : inside c h m = true) :
    (glued c alone edge).volts m = (alone h).volts m := by
  obtain ⟨hh, rfl⟩ := (in_inside c).1 hm
  simp [glued, hh]

/-- **What an answer depends on.** Two versions of a circuit that have the same laws in an island, in whatever order, with
the same ends held at the same volts, have the same answers there. Nothing else of either is read: so a change outside an
island's name leaves its kept answer right. -/
theorem same_name_same_answer (d : Circuit) (h k : Nat) (laws : (own c h).Perm (own d k))
    (held : ∀ l ∈ own c h, ∀ m ∈ l.ends, c.held m = d.held m)
    (volts : ∀ l ∈ own c h, ∀ m ∈ l.ends, c.held m = true → c.volts m = d.volts m)
    (homes : ∀ l ∈ own c h, ∀ m ∈ l.ends, inside c h m = inside d k m) (s : State) :
    Island c h s ↔ Island d k s := by
  -- A metal that none of these laws reaches has nothing coming in or going out.
  have empty : ∀ m, (∀ l ∈ own c h, m ∉ l.ends) → total (own c h) (leaves s m) = 0 := by
    intro m hm
    have : ∀ laws : List Law, (∀ l ∈ laws, m ∉ l.ends) → total laws (leaves s m) = 0 := by
      intro laws
      induction laws with
      | nil => intro _; rfl
      | cons l rest ih =>
        intro hn
        simp only [total, leaves, hn l List.mem_cons_self, ite_false]
        rw [ih (fun x hx => hn x (List.mem_cons_of_mem _ hx))]
        grind
    exact this _ hm
  constructor
  · rintro ⟨hv, ho, hb⟩
    refine ⟨fun l hl m hm hh => ?_, fun l hl => ho l (laws.mem_iff.2 hl), fun m hm => ?_⟩
    · have hl' := laws.mem_iff.2 hl
      have hc : c.held m = true := by rw [held l hl' m hm]; exact hh
      rw [hv l hl' m hm hc, volts l hl' m hm hc]
    · rw [← total_perm laws]
      by_cases hx : ∃ l ∈ own c h, m ∈ l.ends
      · obtain ⟨l, hl, hin⟩ := hx
        exact hb m (by rw [homes l hl m hin]; exact hm)
      · exact empty m (fun l hl hin => hx ⟨l, hl, hin⟩)
  · rintro ⟨hv, ho, hb⟩
    refine ⟨fun l hl m hm hh => ?_, fun l hl => ho l (laws.mem_iff.1 hl), fun m hm => ?_⟩
    · have hd : d.held m = true := by rw [← held l hl m hm]; exact hh
      rw [hv l (laws.mem_iff.1 hl) m hm hd, volts l hl m hm hh]
    · by_cases hx : ∃ l ∈ own c h, m ∈ l.ends
      · obtain ⟨l, hl, hin⟩ := hx
        rw [total_perm laws]
        exact hb m (by rw [← homes l hl m hin]; exact hm)
      · exact empty m (fun l hl hin => hx ⟨l, hl, hin⟩)

/-! ## That there is such a circuit

Two metals on one ohm each to the ground, and a part that takes one ampere from the first and gives it to the second. The
part is a load, so the two are islands. -/

def ohm (id a b : Nat) : Law where
  id := id
  ends := [a, b]
  load := none
  says v i := i a = v a - v b ∧ i b = v b - v a
  near v w i h h' := by
    have ha := h a (by simp)
    have hb := h b (by simp)
    simpa only [ha, hb] using h'

def takes (id a b : Nat) : Law where
  id := id
  ends := [a, b]
  load := some fun m => if m = a then 1 else -1
  says _ _ := True
  near _ _ _ _ _ := trivial

def bench : Circuit where
  laws := [ohm 0 1 0, ohm 1 2 0, takes 2 1 2]
  held m := m == 0
  volts _ := 0
  home m := m
  ids := by simp [ohm, takes]
  one := by simp [ohm, takes]

def settled : State where
  volts m := if m = 1 then -1 else if m = 2 then 1 else 0
  amps id m := if id = 0 then (if m = 1 then -1 else 1) else if id = 1 then (if m = 2 then 1 else -1) else if m = 1 then 1 else -1

theorem bench_holds : Whole bench settled := by
  refine ⟨?_, ?_, ?_⟩
  · simp [bench, ohm, takes, settled]
  · simp [bench, ohm, takes, settled, Obeys]; grind
  · intro m hm
    have h : m ≠ 0 := by simpa [free, bench] using hm
    by_cases h1 : m = 1
    · subst h1; simp [bench, total, leaves, ohm, takes, settled]; grind
    · by_cases h2 : m = 2
      · subst h2; simp [bench, total, leaves, ohm, takes, settled]; grind
      · simp [bench, total, leaves, ohm, takes, h, h1, h2]; grind

end Islands

#print axioms Islands.in_inside
#print axioms Islands.in_own
#print axioms Islands.in_rim
#print axioms Islands.total_filter
#print axioms Islands.total_same
#print axioms Islands.total_perm
#print axioms Islands.own_total
#print axioms Islands.found
#print axioms Islands.obeys_glued
#print axioms Islands.whole_is_islands
#print axioms Islands.solved_alone
#print axioms Islands.volts_are_its_own
#print axioms Islands.same_name_same_answer
#print axioms Islands.bench_holds
