import Scene

/-!
# SceneSaved: keeping the scene up to date one event at a time

`Scene.lean` defines the scene as a function of the whole set of events. A device does not read the whole set
each time: it keeps a *saved scene* (each change's undo length and each register's winner) and works one event
into it. This file gives that step as a function and proves that it never differs from the definition, for sets
of any size and any order of arrival that respects what each event follows.

* S1 `winner_step_change`  a new change takes a register it writes exactly when its stamp is later than the
  winner's, and leaves every other register alone;
* S2 `winner_step_mark`    after a mark, a register whose winner is still counted goes to the later of that winner
  and the changes the mark shows again; nothing else has to be read;
* S3 `winner_frame`        an event changes only registers that it writes or that a change it marks writes, so
  everything else on the device can be left as it is;
* S4 `applyEvent_saves`    the step as the app runs it gives the saved scene of the larger set;
* S5 `catch_up`            working in any number of events, in any order in which each comes after what it
  follows, and with any event coming more than once, gives the saved scene of all of them. Starting the app
  again and receiving events are this;
* S6 `applyEvent_again`    an event that was worked in already changes nothing.
-/
namespace Scene

section
variable (U : Id → Event)

/-! ## One step, stated on the definition -/

/-- The later of the present winner and a newcomer. -/
def later (w : Option Id) (e : Id) : Option Id :=
  match w with
  | none => some e
  | some w => some (better U w e)

/-- A new change is counted, and the other changes count as they did. -/
theorem visible_step_change {S : List Id} {e : Id} (hC : Closed U S) (he : e ∉ S) (hch : isChange U e = true)
    (c : Id) : visible U (e :: S) c = if c = e then true else visible U S c := by
  by_cases hce : c = e
  · subst hce
    simp only [↓reduceIte]
    rw [visible_iff]
    refine ⟨by simp, hch, ?_⟩
    rw [undoLen_cons_change U hch, undoLen_fresh U hC he]
  · simp only [hce, ↓reduceIte]
    exact visible_congr U (by simp [hce]) (undoLen_cons_change U hch S c)

/-- **S1 A new change.** It takes each register it writes exactly when its stamp is later than the winner's. -/
theorem winner_step_change {S : List Id} {e : Id} (hC : Closed U S) (he : e ∉ S) (hch : isChange U e = true)
    (k : Key) :
    winner U (e :: S) k = if (writeAt U e k).isSome then later U (winner U S k) e else winner U S k := by
  have hvis := visible_step_change U hC he hch
  by_cases hw : (writeAt U e k).isSome = true
  · simp only [hw, ↓reduceIte]
    have hein : e ∈ cands U (e :: S) k := by
      rw [mem_cands]; exact ⟨by rw [hvis e]; simp, hw⟩
    have hold : ∀ x ∈ cands U (e :: S) k, x ≠ e → x ∈ cands U S k := by
      intro x hx hxe
      rw [mem_cands] at hx ⊢
      refine ⟨?_, hx.2⟩
      have := hvis x
      simp only [hxe, ↓reduceIte] at this
      rw [← this]; exact hx.1
    have hnew : ∀ x ∈ cands U S k, x ∈ cands U (e :: S) k ∧ x ≠ e := by
      intro x hx
      have hxS : x ∈ S := ((visible_iff U).mp ((mem_cands U).mp hx).1).1
      have hxe : x ≠ e := fun h => he (h ▸ hxS)
      refine ⟨?_, hxe⟩
      rw [mem_cands] at hx ⊢
      refine ⟨?_, hx.2⟩
      have := hvis x
      simp only [hxe, ↓reduceIte] at this
      rw [this]; exact hx.1
    unfold winner
    cases hold' : top U (cands U S k) with
    | none =>
      have hnil := top_none U hold'
      simp only [later]
      apply top_eq_of_isTop
      refine ⟨hein, ?_⟩
      intro x hx
      by_cases hxe : x = e
      · exact Or.inl hxe
      · have := hold x hx hxe
        rw [hnil] at this
        simp at this
    | some w =>
      have hw' := top_isTop U hold'
      simp only [later]
      apply top_eq_of_isTop
      have hwe : w ≠ e := (hnew w hw'.1).2
      unfold better
      by_cases hb : before U w e
      · simp only [hb, ↓reduceIte]
        refine ⟨hein, ?_⟩
        intro x hx
        by_cases hxe : x = e
        · exact Or.inl hxe
        · rcases hw'.2 x (hold x hx hxe) with h | h
          · subst h; exact Or.inr hb
          · exact Or.inr (before_trans U h hb)
      · simp only [hb, ↓reduceIte]
        have hew : before U e w := by
          rcases before_total U hwe with h | h
          · exact absurd h hb
          · exact h
        refine ⟨(hnew w hw'.1).1, ?_⟩
        intro x hx
        by_cases hxe : x = e
        · subst hxe; exact Or.inr hew
        · exact hw'.2 x (hold x hx hxe)
  · simp only [hw]
    apply winner_congr
    intro c hc
    have hce : c ≠ e := by intro h; subst h; exact hw hc
    have := hvis c
    simp only [hce, ↓reduceIte] at this
    exact this

/-- The changes of `S` that write `k` and that mark `e` shows again: not counted in `S`, counted with `e`. -/
def back (S : List Id) (e : Id) (k : Key) : List Id :=
  S.filter (fun c => !visible U S c && visible U (e :: S) c && (writeAt U c k).isSome)

theorem mem_back {S : List Id} {e : Id} {k : Key} {c : Id} :
    c ∈ back U S e k ↔
      c ∈ S ∧ visible U S c = false ∧ visible U (e :: S) c = true ∧ (writeAt U c k).isSome = true := by
  simp [back, and_assoc]

/-- A mark is never counted itself, so what is counted after it was already held. -/
theorem visible_mark_mem {S : List Id} {e : Id} (hm : isChange U e = false) {x : Id}
    (hx : visible U (e :: S) x = true) : x ∈ S := by
  have h := (visible_iff U).mp hx
  rcases List.mem_cons.mp h.1 with hxe | hxS
  · subst hxe; rw [hm] at h; exact absurd h.2.1 (by simp)
  · exact hxS

/-- **S2 A mark.** When the present winner of a register is still counted after the mark, the new winner is the
later of it and the changes the mark shows again. When there was no winner, it is the latest of those. -/
theorem winner_step_mark {S : List Id} {e : Id} (hm : isChange U e = false) (k : Key)
    (hkeep : ∀ w, winner U S k = some w → visible U (e :: S) w = true) :
    winner U (e :: S) k = top U ((winner U S k).toList ++ back U S e k) := by
  have hin : ∀ x ∈ (winner U S k).toList ++ back U S e k, x ∈ cands U (e :: S) k := by
    intro x hx
    rcases List.mem_append.mp hx with h | h
    · have hw : winner U S k = some x := by simpa [Option.mem_toList] using h
      have hc := (top_isTop U hw).1
      rw [mem_cands]
      exact ⟨hkeep x hw, ((mem_cands U).mp hc).2⟩
    · have hb := (mem_back U).mp h
      rw [mem_cands]
      exact ⟨hb.2.2.1, hb.2.2.2⟩
  cases hL : top U ((winner U S k).toList ++ back U S e k) with
  | none =>
    have hnil := top_none U hL
    have hwn : winner U S k = none := by
      cases hw : winner U S k with
      | none => rfl
      | some w => rw [hw] at hnil; simp at hnil
    have hbn : back U S e k = [] := by
      rw [hwn] at hnil; simpa using hnil
    unfold winner
    cases hc : top U (cands U (e :: S) k) with
    | none => rfl
    | some x =>
      exfalso
      have hx := (top_isTop U hc).1
      have hxv := (mem_cands U).mp hx
      have hxS := visible_mark_mem U hm hxv.1
      by_cases hvs : visible U S x = true
      · have : x ∈ cands U S k := (mem_cands U).mpr ⟨hvs, hxv.2⟩
        obtain ⟨w, hw⟩ := top_some_of_mem U this
        have hw2 : winner U S k = some w := hw
        rw [hwn] at hw2
        exact absurd hw2 (by simp)
      · have hvf : visible U S x = false := by simpa using hvs
        have : x ∈ back U S e k := (mem_back U).mpr ⟨hxS, hvf, hxv.1, hxv.2⟩
        rw [hbn] at this
        simp at this
  | some m =>
    have hm' := top_isTop U hL
    unfold winner
    apply top_eq_of_isTop
    refine ⟨hin m hm'.1, ?_⟩
    intro x hx
    have hxv := (mem_cands U).mp hx
    have hxS := visible_mark_mem U hm hxv.1
    by_cases hvs : visible U S x = true
    · have hxc : x ∈ cands U S k := (mem_cands U).mpr ⟨hvs, hxv.2⟩
      obtain ⟨w, hw⟩ := top_some_of_mem U hxc
      have hw2 : winner U S k = some w := hw
      have hwt := top_isTop U hw
      have hwL : w ∈ (winner U S k).toList ++ back U S e k := by
        apply List.mem_append.mpr; left; simp [hw2]
      rcases hwt.2 x hxc with hxw | hxw
      · subst hxw; exact hm'.2 x hwL
      · rcases hm'.2 w hwL with hwm | hwm
        · subst hwm; exact Or.inr hxw
        · exact Or.inr (before_trans U hxw hwm)
    · have hvf : visible U S x = false := by simpa using hvs
      have hxb : x ∈ back U S e k := (mem_back U).mpr ⟨hxS, hvf, hxv.1, hxv.2⟩
      exact hm'.2 x (List.mem_append.mpr (Or.inr hxb))

/-- **S3 An event changes only what it touches.** A register that the event does not write, and that no change
it marks writes, keeps its winner. So after an event only those registers need to be looked at again. -/
theorem winner_frame {S : List Id} {e : Id} {k : Key} (hk : writeAt U e k = none)
    (ht : ∀ t ∈ targets U e, writeAt U t k = none) : winner U (e :: S) k = winner U S k := by
  apply winner_congr
  intro c hc
  have hce : c ≠ e := by intro h; subst h; simp [hk] at hc
  have h0 : markLen U c e = 0 := by
    apply markLen_not_target
    intro hct
    simp [ht c hct] at hc
  exact visible_congr U (by simp [hce]) (undoLen_cons_zero U S h0)

/-! ## The step as the app runs it -/

/-- A saved scene: the events worked in, each change's undo length and each register's winner. On disk `of` is
no list of its own. It is the log up to the last record that the saved scene names, and the index the blueprint
speaks of (for each register, the changes that wrote it) is `of` read by register, which is how `applyNew` reads
it. So the index is saved with the winners, of the same records and under the same checksum. -/
structure Saved where
  of : List Id
  len : Id → Nat
  win : Key → Option Id

/-- `m` is the saved scene of the set `S`. -/
structure Saves (m : Saved) (S : List Id) : Prop where
  of : ∀ i, i ∈ m.of ↔ i ∈ S
  len : ∀ c, m.len c = undoLen U S c
  win : ∀ k, m.win k = winner U S k

/-- Work one new event into a saved scene. For a change, only `m` and the change are read. For a mark, each
register written by a change it hides or shows again is worked out from the changes already worked in that write
that register. -/
def applyNew (m : Saved) (e : Id) : Saved :=
  let len' : Id → Nat := fun c => max (markLen U c e) (m.len c)
  let shows : Id → Bool := fun c => isChange U c && (len' c % 2 == 0)
  { of := e :: m.of,
    len := len',
    win := fun k =>
      if isChange U e then
        if (writeAt U e k).isSome then later U (m.win k) e else m.win k
      else
        let again := m.of.filter (fun c => isChange U c && (m.len c % 2 == 1) && shows c && (writeAt U c k).isSome)
        match m.win k with
        | none => top U again
        | some w =>
          if shows w then top U (w :: again)
          else top U (m.of.filter (fun c => shows c && (writeAt U c k).isSome)) }

/-- Work one event into a saved scene. An event that was worked in already changes nothing: the same event may
arrive any number of times. -/
def applyEvent (m : Saved) (e : Id) : Saved := if m.of.contains e then m else applyNew U m e

/-- The empty saved scene. -/
def emptySaved : Saved := { of := [], len := fun _ => 0, win := fun _ => none }

theorem emptySaved_saves : Saves U emptySaved [] :=
  ⟨by simp [emptySaved], by simp [emptySaved, undoLen], by simp [emptySaved, winner, cands, top]⟩

/-- After a mark, a change that was held counts exactly when it is a change with an even new length. -/
theorem visible_after_mark {S : List Id} {e : Id} {c : Id} (hc : c ∈ S) :
    visible U (e :: S) c = (isChange U c && (max (markLen U c e) (undoLen U S c) % 2 == 0)) := by
  simp [visible, undoLen, hc]

theorem applyNew_saves {m : Saved} {S : List Id} {e : Id} (h : Saves U m S) (hC : Closed U S) (he : e ∉ S) :
    Saves U (applyNew U m e) (e :: S) := by
  refine ⟨?_, ?_, ?_⟩
  · intro i
    simp [applyNew, h.of i]
  · intro c
    simp [applyNew, undoLen, h.len c]
  · intro k
    by_cases hch : isChange U e = true
    · simp only [applyNew, hch, ↓reduceIte]
      rw [winner_step_change U hC he hch k, h.win k]
    · have hm : isChange U e = false := by simpa using hch
      have hmem : ∀ c, c ∈ m.of ↔ c ∈ S := h.of
      have hshow : ∀ c, c ∈ S →
          (isChange U c && (max (markLen U c e) (m.len c) % 2 == 0)) = visible U (e :: S) c := by
        intro c hc
        rw [visible_after_mark U hc, h.len c]
      have hagain : ∀ x, x ∈ m.of.filter (fun c => isChange U c && (m.len c % 2 == 1) &&
            (isChange U c && (max (markLen U c e) (m.len c) % 2 == 0)) && (writeAt U c k).isSome) ↔
          x ∈ back U S e k := by
        intro x
        rw [mem_back, List.mem_filter]
        constructor
        · intro hx
          have hxS := (hmem x).mp hx.1
          have hb := hx.2
          simp only [Bool.and_eq_true] at hb
          refine ⟨hxS, ?_, ?_, hb.2⟩
          · have hodd : m.len x % 2 = 1 := by simpa using hb.1.1.2
            rw [h.len x] at hodd
            simp [visible, hodd]
          · rw [← hshow x hxS]
            simpa using hb.1.2
        · intro hx
          refine ⟨(hmem x).mpr hx.1, ?_⟩
          have hv2 := hx.2.2.1
          rw [← hshow x hx.1] at hv2
          have hchx : isChange U x = true := by
            simp only [Bool.and_eq_true] at hv2; exact hv2.1
          have hodd : m.len x % 2 = 1 := by
            have hv1 := hx.2.1
            rw [h.len x]
            simp only [visible, hx.1, hchx, decide_true, Bool.true_and] at hv1
            have : ¬ (undoLen U S x % 2 = 0) := by simpa using hv1
            omega
          have hv2' : isChange U x = true ∧ (max (markLen U x e) (m.len x) % 2 == 0) = true := by
            simpa [Bool.and_eq_true] using hv2
          simp only [Bool.and_eq_true]
          exact ⟨⟨⟨hchx, by simpa using hodd⟩, hv2'⟩, hx.2.2.2⟩
      simp only [applyNew, hm, Bool.false_eq_true, ↓reduceIte]
      cases hw : m.win k with
      | none =>
        have hwS : winner U S k = none := by rw [← h.win k]; exact hw
        have hkeep : ∀ w, winner U S k = some w → visible U (e :: S) w = true := by
          intro w hw'; rw [hwS] at hw'; exact absurd hw' (by simp)
        rw [winner_step_mark U hm k hkeep, hwS]
        simp only [Option.toList_none, List.nil_append]
        exact top_ext U hagain
      | some w =>
        have hwS : winner U S k = some w := by rw [← h.win k]; exact hw
        have hwc := (top_isTop U hwS).1
        have hwmem : w ∈ S := ((visible_iff U).mp ((mem_cands U).mp hwc).1).1
        simp only []
        by_cases hsw : (isChange U w && (max (markLen U w e) (m.len w) % 2 == 0)) = true
        · simp only [hsw, ↓reduceIte]
          have hkeep : ∀ w', winner U S k = some w' → visible U (e :: S) w' = true := by
            intro w' hw'
            rw [hwS] at hw'
            cases hw'
            rw [← hshow w hwmem]; exact hsw
          rw [winner_step_mark U hm k hkeep, hwS]
          apply top_ext
          intro x
          simp only [Option.toList_some, List.cons_append, List.nil_append, List.mem_cons]
          rw [hagain x]
        · simp only [hsw, Bool.false_eq_true, ↓reduceIte]
          unfold winner
          apply top_ext
          intro x
          rw [mem_cands, List.mem_filter]
          constructor
          · intro hx
            have hxS := (hmem x).mp hx.1
            have hb := hx.2
            simp only [Bool.and_eq_true] at hb
            refine ⟨?_, hb.2⟩
            rw [← hshow x hxS]
            simpa using hb.1
          · intro hx
            have hxS := visible_mark_mem U hm hx.1
            refine ⟨(hmem x).mpr hxS, ?_⟩
            simp only [Bool.and_eq_true]
            refine ⟨?_, hx.2⟩
            have := hx.1
            rw [← hshow x hxS] at this
            simpa using this

/-- **S4 The step is exact.** Working a new event into the saved scene of a closed set gives the saved scene of
the larger set. -/
theorem applyEvent_saves {m : Saved} {S : List Id} {e : Id} (h : Saves U m S) (hC : Closed U S) (he : e ∉ S) :
    Saves U (applyEvent U m e) (e :: S) := by
  have hn : m.of.contains e = false := by
    cases hc : m.of.contains e with
    | false => rfl
    | true => exact absurd ((h.of e).mp (List.contains_iff_mem.mp hc)) he
  simp only [applyEvent, hn, Bool.false_eq_true, ↓reduceIte]
  exact applyNew_saves U h hC he

/-- **S6 An event worked in twice counts once.** An event that the saved scene already holds changes nothing. -/
theorem applyEvent_again {m : Saved} {S : List Id} {e : Id} (h : Saves U m S) (he : e ∈ S) :
    applyEvent U m e = m := by
  have hc : m.of.contains e = true := List.contains_iff_mem.mpr ((h.of e).mpr he)
  unfold applyEvent
  rw [hc]
  rfl

/-- A saved scene belongs to a set of events, however the set is listed. -/
theorem saves_ext {m : Saved} {S S' : List Id} (h : Saves U m S) (hS : ∀ i, i ∈ S ↔ i ∈ S') : Saves U m S' := by
  refine ⟨fun i => (h.of i).trans (hS i), ?_, ?_⟩
  · intro c
    rw [h.len c]
    exact undoLen_congr U (fun i hi _ => (hS i).mp hi) (fun i hi _ => (hS i).mpr hi)
  · intro k
    rw [h.win k]
    exact winner_congr U (fun c _ => visible_ext U hS c)

/-! ## Any order that respects what each event follows -/

theorem closed_cons {S : List Id} {e : Id} (hC : Closed U S) (hd : ∀ p ∈ deps U e, p ∈ S) :
    Closed U (e :: S) := by
  intro j hj p hp
  rcases List.mem_cons.mp hj with h | h
  · subst h; exact List.mem_cons_of_mem _ (hd p hp)
  · exact List.mem_cons_of_mem _ (hC j h p hp)

/-- `es` can be worked in on top of `S` in this order: what each event follows is already there. An event may be
one that is there already, or come more than once. -/
def InOrder : List Id → List Id → Prop
  | _, [] => True
  | S, e :: es => (∀ p ∈ deps U e, p ∈ S) ∧ InOrder (e :: S) es

/-- **S5 Catching up is exact.** Working in events one at a time, in any order in which each comes after what it
follows, and with repeats, gives the saved scene of all of them. With H1 this is why two devices, or one device
before and after it is started again, show the same scene for the same events. -/
theorem catch_up : ∀ (es : List Id) {m : Saved} {S : List Id}, Saves U m S → Closed U S → InOrder U S es →
    Saves U (es.foldl (applyEvent U) m) (es.reverse ++ S) := by
  intro es
  induction es with
  | nil => intro m S h _ _; simpa using h
  | cons e es ih =>
    intro m S h hC ho
    obtain ⟨hd, hrest⟩ := ho
    have hC1 := closed_cons U hC hd
    have h1 : Saves U (applyEvent U m e) (e :: S) := by
      by_cases he : e ∈ S
      · rw [applyEvent_again U h he]
        exact saves_ext U h (fun i => by simp only [List.mem_cons]; exact ⟨Or.inr, fun hi => hi.elim (fun e' => e' ▸ he) id⟩)
      · exact applyEvent_saves U h hC he
    have := ih h1 hC1 hrest
    simpa [List.foldl_cons, List.reverse_cons, List.append_assoc] using this

/-- The saved scene gives the value of every register. -/
theorem saves_value {m : Saved} {S : List Id} (h : Saves U m S) (k : Key) :
    (m.win k).bind (fun c => writeAt U c k) = value U S k := by
  rw [h.win k]; rfl

end
end Scene

/-! ## Axiom audit (generated by audit.py) -/
#print axioms Scene.visible_step_change
#print axioms Scene.winner_step_change
#print axioms Scene.mem_back
#print axioms Scene.visible_mark_mem
#print axioms Scene.winner_step_mark
#print axioms Scene.winner_frame
#print axioms Scene.emptySaved_saves
#print axioms Scene.visible_after_mark
#print axioms Scene.applyNew_saves
#print axioms Scene.applyEvent_saves
#print axioms Scene.applyEvent_again
#print axioms Scene.saves_ext
#print axioms Scene.closed_cons
#print axioms Scene.catch_up
#print axioms Scene.saves_value
