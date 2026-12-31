/-!
# A part written in more than one language

A part's datasheet is its contract. Beside the datasheet a part has one or more models of it, each a file in one language, in the
part's order of preference. A device builds with the first one it can read. This file proves that the choice is exactly
that (`choose_ok_iff`), that a part nobody here can read is refused with the list of what it is written in
(`choose_refused_iff`), that a part which gains a model in a new language builds from the same file as before wherever
it built (`choose_gained_language`), and that a device which gains a language still builds everything it built
(`choose_gained_reader`).
-/
namespace Warehouse

/-- One model of a part: the ending of its file, which names its language, and the file. -/
structure Model where
  ending : String
  file : String
deriving DecidableEq, Repr

/-- The model a device builds a part with, or the endings it would have needed to read. -/
def choose (reads : String → Bool) (models : List Model) : Except (List String) Model :=
  match models.find? (fun m => reads m.ending) with
  | some m => .ok m
  | none => .error (models.map (·.ending))

/-- **The model chosen is the first that the device can read.** -/
theorem choose_ok_iff (reads : String → Bool) (models : List Model) (m : Model) :
    choose reads models = .ok m ↔
      reads m.ending = true ∧ ∃ earlier later, models = earlier ++ m :: later ∧ ∀ e ∈ earlier, reads e.ending = false := by
  unfold choose
  cases h : models.find? (fun m => reads m.ending) with
  | none =>
    simp only [reduceCtorEq, false_iff]
    rintro ⟨hr, earlier, later, heq, _⟩
    have := List.find?_eq_none.mp h m (by rw [heq]; simp)
    simp [hr] at this
  | some found =>
    have hf := List.find?_eq_some_iff_append.mp h
    simp only [Except.ok.injEq]
    constructor
    · intro e
      subst e
      obtain ⟨hr, earlier, later, heq, hno⟩ := hf
      exact ⟨hr, earlier, later, heq, fun e he => by simpa using hno e he⟩
    · rintro ⟨hr, earlier, later, heq, hno⟩
      have h2 : models.find? (fun m => reads m.ending) = some m :=
        List.find?_eq_some_iff_append.mpr ⟨hr, earlier, later, heq, fun e he => by simpa using hno e he⟩
      rw [h] at h2
      exact Option.some.inj h2

/-- **A part is refused exactly when the device reads none of its models, and the refusal lists their endings.** -/
theorem choose_refused_iff (reads : String → Bool) (models : List Model) (endings : List String) :
    choose reads models = .error endings ↔
      (∀ m ∈ models, reads m.ending = false) ∧ endings = models.map (·.ending) := by
  unfold choose
  cases h : models.find? (fun m => reads m.ending) with
  | none =>
    simp only [Except.error.injEq]
    exact ⟨fun e => ⟨fun m hm => by simpa using List.find?_eq_none.mp h m hm, e.symm⟩, fun e => e.2.symm⟩
  | some found =>
    simp only [reduceCtorEq, false_iff]
    rintro ⟨hno, _⟩
    have := hno found (List.mem_of_find?_eq_some h)
    have hr : reads found.ending = true := by simpa using List.find?_some h
    rw [this] at hr
    cases hr

/-- **A new language for a part changes nothing where the part already built.** -/
theorem choose_gained_language (reads : String → Bool) (models more : List Model) (m : Model)
    (h : choose reads models = .ok m) : choose reads (models ++ more) = .ok m := by
  obtain ⟨hr, earlier, later, heq, hno⟩ := (choose_ok_iff reads models m).mp h
  exact (choose_ok_iff reads (models ++ more) m).mpr ⟨hr, earlier, later ++ more, by rw [heq]; simp, hno⟩

/-- **A device that learns to read more still builds every part it built.** -/
theorem choose_gained_reader (reads reads' : String → Bool) (hmore : ∀ e, reads e = true → reads' e = true)
    (models : List Model) (m : Model) (h : choose reads models = .ok m) : ∃ m', choose reads' models = .ok m' := by
  obtain ⟨hr, earlier, later, heq, _⟩ := (choose_ok_iff reads models m).mp h
  unfold choose
  cases h2 : models.find? (fun m => reads' m.ending) with
  | some found => exact ⟨found, rfl⟩
  | none =>
    have := List.find?_eq_none.mp h2 m (by rw [heq]; simp)
    simp [hmore _ hr] at this

/-- Today's reader, and a part in two languages. -/
def today (ending : String) : Bool := ending == "ts" || ending == "scad" || ending == "field"

theorem replicad_first : choose today [⟨"ts", "model.ts"⟩, ⟨"scad", "model.scad"⟩] = .ok ⟨"ts", "model.ts"⟩ := by simp [choose, today]
theorem unknown_is_named : choose today [⟨"py", "model.py"⟩, ⟨"kcl", "model.kcl"⟩] = .error ["py", "kcl"] := by simp [choose, today]

#print axioms Warehouse.choose_ok_iff
#print axioms Warehouse.choose_refused_iff
#print axioms Warehouse.choose_gained_language
#print axioms Warehouse.choose_gained_reader
#print axioms Warehouse.replicad_first
#print axioms Warehouse.unknown_is_named

end Warehouse
