//! Proofs of `../gate.rs`: LC-I14, LC-I15, LC-I16, LC-I19, LC-I20 and LC-I38, and of LC-I17 and LC-I18 what one step
//! shows.
//!
//! One step from any state that is `valid`, with any event at any time, so the promises hold over runs of any length.
//! Bounds: 3 requests, 2 offers that are on, 2 devices. Every rule speaks of one request, the one that holds its grant,
//! and a place for a new one. That is 3 requests. More places are more turns of loops that look at each place alone.
//! Times, numbers, hashes and bounds are any.

use crate::gate::{
    Act, Answer, Effect, End, Event, Gate, Grant, Guard, Kind, Length, Line, On, Party, Question, Request, State, TAKEN,
};
use crate::ids::{Device, Time};
use core::sync::atomic::Ordering::Relaxed;

type Small = Gate<3, 2, 2>;

fn any_state() -> Small {
    Gate {
        clock: kani::any(),
        newest: kani::any(),
        ceiling: [kani::any(), kani::any()],
        listed: [kani::any(), kani::any()],
        requests: [kani::any(), kani::any(), kani::any()],
    }
}

fn any_valid() -> Small {
    let gate = any_state();
    kani::assume(gate.valid());
    gate
}

/// The time that the step goes by: the shell's, unless that is behind what was seen before.
fn time_of(before: &Small, now: Time) -> Time {
    if now > before.clock { now } else { before.clock }
}

fn find(gate: &Small, number: u64) -> Option<Request> {
    let [one, two, three] = gate.requests;
    let named = |place: Option<Request>| place.filter(|request| request.number == number);
    named(one).or(named(two)).or(named(three))
}

fn any_place(gate: &Small) -> Option<Request> {
    let at: usize = kani::any();
    kani::assume(at < 3);
    gate.requests[at]
}

fn on_list(gate: &Small, device: Device) -> bool {
    gate.listed[0] == Some(device) || gate.listed[1] == Some(device)
}

fn may_speak(gate: &Small, who: Party) -> bool {
    match who {
        Party::Computer => true,
        Party::Device(device) => on_list(gate, device),
    }
}

/// Whether an offer that is on allows all that the request reaches, in words of its own.
fn allows(on: Option<On>, request: &Request) -> bool {
    let wanted = request.shape.bounds;
    on.is_some_and(|on| {
        on.offer == request.shape.offer
            && on.project == request.shape.project
            && on.bounds.folders | wanted.folders == on.bounds.folders
            && on.bounds.hosts | wanted.hosts == on.bounds.hosts
            && wanted.bytes <= on.bounds.bytes
    })
}

fn inside_ceiling(gate: &Small, request: &Request) -> bool {
    allows(gate.ceiling[0], request) || allows(gate.ceiling[1], request)
}

fn held(request: &Request) -> Option<Grant> {
    request.grant.filter(|grant| grant.state != State::Revoked)
}

#[kani::proof]
#[kani::unwind(4)]
fn a_new_gate_is_valid() {
    let gate = Small::new(kani::any());
    assert!(gate.valid() && gate.ceiling == [None; 2]);
}

fn stays_valid(event: Event) {
    let (after, act) = any_valid().step(event, kani::any());
    kani::cover!(
        matches!(act, Act::Covered(_) | Act::Begin(_)),
        "a grant covers a request, or an effect begins"
    );
    assert!(after.valid());
}

/// The induction that the other proofs rest on, for a new request. With the next two proofs it is every event.
#[kani::proof]
#[kani::unwind(4)]
fn a_new_request_keeps_a_gate_valid() {
    stays_valid(any_ask());
}

/// Whether the event is one of a request that is there already.
fn is_of_a_request(event: &Event) -> bool {
    matches!(
        event,
        Event::Answer { .. }
            | Event::Permit(_)
            | Event::WriteLine(_)
            | Event::Start(_)
            | Event::Drop(_)
            | Event::SeeGone(_)
            | Event::NotEnded(_)
            | Event::Stop { .. }
    )
}

/// The same for every event of a request that is there already.
#[kani::proof]
#[kani::unwind(4)]
fn a_request_on_its_way_keeps_a_gate_valid() {
    let event = kani::any();
    kani::assume(is_of_a_request(&event));
    stays_valid(event);
}

/// The same for every event that is left: the ceiling, the list, a revoke, time and a restart.
#[kani::proof]
#[kani::unwind(4)]
fn every_other_step_keeps_a_gate_valid() {
    let event = kani::any();
    kani::assume(!matches!(event, Event::Ask { .. }) && !is_of_a_request(&event));
    let (after, _) = any_valid().step(event, kani::any());
    kani::cover!(event == Event::Restart, "a restart");
    assert!(after.valid());
}

/// Without `valid` there is no promise, but there is no panic either.
#[kani::proof]
#[kani::unwind(4)]
fn no_state_makes_a_step_panic() {
    let (after, _) = any_state().step(kani::any(), kani::any());
    let _ = after.valid();
}

fn live_grant_for_each_effect(event: Event) {
    let before = any_valid();
    let now: Time = kani::any();
    let (_, act) = before.step(event, now);
    let now = time_of(&before, now);
    if let Act::Permitted(number) | Act::LineWritten(number) | Act::Begin(number) = act {
        let request = find(&before, number).unwrap();
        let holder = find(&before, request.by).unwrap();
        let grant = holder.grant.unwrap();
        let own = holder.number == number;
        kani::cover!(
            !own && act == Act::Begin(number),
            "an effect under the grant of another request"
        );
        kani::cover!(own && act == Act::Begin(number), "an effect under its own grant");
        assert!(grant.state == State::Live || (own && grant.state == State::Used));
        assert!(now < grant.ends);
        assert!(on_list(&before, request.shape.device) && may_speak(&before, grant.giver));
        assert!(inside_ceiling(&before, &request));
        if !own {
            let (given, asked) = (holder.shape, request.shape);
            assert!(given.device == asked.device && given.project == asked.project);
            assert!(
                grant.length == Length::Standing || (grant.length == Length::Thread && given.thread == asked.thread)
            );
            assert!(given.offer == asked.offer && given.effect == asked.effect);
            assert!(given.bounds.folders | asked.bounds.folders == given.bounds.folders);
            assert!(given.bounds.hosts | asked.bounds.hosts == given.bounds.hosts);
            assert!(asked.bounds.bytes <= given.bounds.bytes);
        }
        if act == Act::Begin(number) {
            assert!(event == Event::Start(number) && request.line == Line::Written && request.end == End::None);
        }
    }
}

/// LC-I14. The gate, the line and the start each need a grant that is live in that very step, covers the request's device,
/// project, thread, offer, effect and bounds, and lies inside the ceiling. An effect begins only after its line.
#[kani::proof]
#[kani::unwind(4)]
fn no_effect_without_a_live_grant() {
    live_grant_for_each_effect(kani::any());
}

fn grants_inside_ceiling(event: Event) {
    let (after, _) = any_valid().step(event, kani::any());
    if let Some(request) = any_place(&after)
        && (held(&request).is_some() || request.question == Question::Open)
    {
        kani::cover!(request.question == Question::Open, "an open question");
        kani::cover!(held(&request).is_some(), "a grant");
        assert!(inside_ceiling(&after, &request) && on_list(&after, request.shape.device));
    }
}

/// LC-I15. After any step each grant and each open question lies inside the ceiling, for a device on the list.
#[kani::proof]
#[kani::unwind(4)]
fn every_grant_lies_inside_the_ceiling() {
    grants_inside_ceiling(kani::any());
}

fn lowering_cuts_all() {
    let before = any_valid();
    let (who, offer, project, to) = (kani::any(), kani::any(), kani::any(), kani::any());
    let (after, act) = before.step(
        Event::Lower {
            who,
            offer,
            project,
            to,
        },
        kani::any(),
    );
    if act == Act::Nothing {
        kani::cover!(to.is_some(), "an offer is narrowed");
        if let Some(request) = any_place(&after)
            && request.shape.offer == offer
            && request.shape.project == project
        {
            kani::cover!(request.end == End::Asked, "work is asked to stop");
            assert!(held(&request).is_none());
            assert!(request.question != Question::Open);
            assert!(!request.may_run());
        }
    }
}

/// LC-I15. Lowering an offer for a project, by any amount, ends each grant under it, answers each open question under it
/// with no, and asks all its work to stop, in one step.
#[kani::proof]
#[kani::unwind(4)]
fn lowering_ends_grants_questions_and_work() {
    lowering_cuts_all();
}

fn ceiling_by_person(event: Event) {
    let before = any_valid();
    let (after, _) = before.step(event, kani::any());
    let at: usize = kani::any();
    kani::assume(at < 2);
    if let Some(on) = after.ceiling[at] {
        let was = |old: Option<On>| {
            old.is_some_and(|old| {
                old.offer == on.offer
                    && old.project == on.project
                    && old.bounds.folders | on.bounds.folders == old.bounds.folders
                    && old.bounds.hosts | on.bounds.hosts == old.bounds.hosts
                    && on.bounds.bytes <= old.bounds.bytes
            })
        };
        if !was(before.ceiling[0]) && !was(before.ceiling[1]) {
            kani::cover!(true, "an offer is turned on");
            assert!(
                event
                    == Event::TurnOn {
                        who: Party::Computer,
                        on
                    }
            );
        }
    }
}

/// LC-I16. No event but the person at the computer turning on exactly that offer makes the ceiling reach further.
#[kani::proof]
#[kani::unwind(4)]
fn only_the_person_at_the_computer_raises_the_ceiling() {
    ceiling_by_person(kani::any());
}

fn answer_settles_its_question(event: Event) {
    let before = any_valid();
    let now: Time = kani::any();
    let (after, _) = before.step(event, now);
    let now = time_of(&before, now);
    let number = kani::any();
    let (Some(old), Some(new)) = (find(&before, number), find(&after, number)) else {
        return;
    };
    assert!(new.shape == old.shape && new.shown == old.shown);
    if old.question != Question::Open {
        assert!(new.question == old.question && new.grant.is_some() == old.grant.is_some());
    } else if new.question != Question::No {
        assert!(now < old.until);
        if new.question != Question::Open {
            kani::cover!(true, "a yes counts");
            let grant = new.grant.unwrap();
            let Event::Answer {
                who,
                number: named,
                shown,
                answer,
            } = event
            else {
                panic!("a yes without an answer")
            };
            assert!(named == number && shown == old.shown);
            assert!(new.question == Question::Yes && answer == Answer::Yes(grant.length));
            assert!(may_speak(&before, who) && grant.giver == who && grant.state == State::Live);
        }
    }
}

/// LC-I19. A question gets a yes only by an answer with its number and its hash, from a party that may speak, before its
/// end. Once settled nothing changes it. After its end it is a no, whatever comes.
#[kani::proof]
#[kani::unwind(4)]
fn an_answer_counts_for_its_own_question_once() {
    answer_settles_its_question(kani::any());
}

/// LC-I19. A grant appears only with such a yes: a new request has none, and a grant that was revoked stays revoked.
#[kani::proof]
#[kani::unwind(4)]
fn no_grant_comes_from_anything_else() {
    grants_only_by_yes(kani::any());
}

fn grants_only_by_yes(event: Event) {
    let before = any_valid();
    let (after, _) = before.step(event, kani::any());
    let number = kani::any();
    let Some(new) = find(&after, number) else { return };
    match find(&before, number) {
        None => assert!(new.grant.is_none() && number > before.newest),
        Some(old) => {
            kani::cover!(old.grant != new.grant && old.grant.is_some(), "a grant changes");
            if old.question != Question::Open
                && let Some(grant) = new.grant
            {
                let was = old.grant.unwrap();
                assert!(grant.length == was.length && grant.giver == was.giver && grant.ends == was.ends);
                assert!(grant.state == was.state || was.state == State::Live || grant.state == State::Revoked);
                assert!(was.state != State::Revoked || grant.state == State::Revoked);
            }
        }
    }
}

/// LC-I19. What was refused, or got no answer, never runs: no step permits it, and it stays refused.
#[kani::proof]
#[kani::unwind(4)]
fn what_was_denied_never_runs() {
    let before = any_valid();
    let number = kani::any();
    let (after, act) = before.step(kani::any(), kani::any());
    if find(&before, number).is_some_and(|request| request.question == Question::No) {
        assert!(act != Act::Permitted(number) && act != Act::LineWritten(number) && act != Act::Begin(number));
        if let Some(request) = find(&after, number) {
            kani::cover!(true, "a denied request is still there");
            assert!(request.question == Question::No && request.line == Line::None && request.grant.is_none());
        }
    }
}

fn answers_touch_nothing(event: Event) {
    let before = any_state();
    let (_, act) = before.step(event, kani::any());
    if let Act::Permitted(number) | Act::LineWritten(number) | Act::Begin(number) = act {
        let shape = find(&before, number).unwrap().shape;
        if shape.offer.kind == Kind::Answers {
            kani::cover!(true, "an agent that answers gets its prompt");
            assert!(shape.effect == Effect::Answer);
            assert!(shape.bounds.folders == 0 && shape.bounds.hosts == 0 && shape.bounds.bytes == 0);
        }
    }
}

/// LC-I20. Under "an agent that answers" nothing is permitted for a file, a command or a machine, with any grant, and in
/// any state at all, also one that is not `valid`.
#[kani::proof]
#[kani::unwind(4)]
fn an_agent_that_answers_touches_nothing() {
    answers_touch_nothing(kani::any());
}

fn stop_always_works() {
    let before = any_valid();
    let (who, number) = (kani::any(), kani::any());
    kani::assume(may_speak(&before, who));
    let Some(old) = find(&before, number) else { return };
    let (after, act) = before.step(Event::Stop { who, number }, kani::any());
    let new = find(&after, number).unwrap();
    kani::cover!(
        old.may_run() && old.by != number,
        "work under the grant of another request"
    );
    kani::cover!(
        old.may_run() && old.grant.is_some_and(|grant| grant.state == State::Used),
        "a used \"once\""
    );
    kani::cover!(
        old.permit && old.line == Line::None,
        "a request between its permit and its line"
    );
    assert!(act == Act::Nothing);
    assert!(!old.may_run() || new.end == End::Asked);
    assert!(is_over(&new));
}

/// Whether the request is refused, void, done or asked to stop. So nothing of it is still to begin or runs unasked.
fn is_over(request: &Request) -> bool {
    match request.question {
        Question::Open => false,
        Question::No => true,
        Question::Yes | Question::Covered => {
            request.end != End::None || matches!(request.line, Line::Done | Line::Void)
        }
    }
}

/// LC-I38. Each device on the list, and the person at the computer, can stop any request in one step, whatever became of
/// its grant and whatever else is open. What has not begun then never begins.
#[kani::proof]
#[kani::unwind(4)]
fn a_stop_needs_no_grant_and_never_waits() {
    stop_always_works();
}

fn stopped_never_begins(event: Event) {
    let before = any_valid();
    let number = kani::any();
    let (after, act) = before.step(event, kani::any());
    if let Some(old) = find(&before, number)
        && is_over(&old)
    {
        kani::cover!(old.permit, "a stop came between the line and the start");
        assert!(act != Act::Begin(number));
        assert!(find(&after, number).is_none_or(|new| is_over(&new)));
    }
}

/// LC-I38, LC-I28. What was stopped or ended stays so, and never begins.
#[kani::proof]
#[kani::unwind(4)]
fn what_was_stopped_never_begins() {
    stopped_never_begins(kani::any());
}

fn physical_has_its_own_yes(event: Event) {
    let before = any_valid();
    let (after, act) = before.step(event, kani::any());
    if let Some(request) = any_place(&after)
        && request.shape.effect == Effect::Machine
    {
        kani::cover!(request.grant.is_some(), "a yes for a machine");
        assert!(request.question != Question::Covered);
        assert!(request.grant.is_none_or(|grant| grant.length == Length::Once));
    }
    if let Act::Begin(number) = act {
        let request = find(&before, number).unwrap();
        if request.shape.effect == Effect::Machine {
            kani::cover!(true, "a machine starts");
            assert!(request.question == Question::Yes && request.by == number);
        }
    }
}

/// LC-I38. A physical start is never covered by another grant and takes only "once". It begins under the yes to its own
/// question.
#[kani::proof]
#[kani::unwind(4)]
fn a_physical_start_has_its_own_yes() {
    physical_has_its_own_yes(kani::any());
}

fn removed_has_nothing(event: Event) {
    let before = any_valid();
    let device: Device = kani::any();
    let (after, _) = before.step(event, kani::any());
    if event == Event::Remove(device) {
        kani::cover!(on_list(&before, device), "a listed device is removed");
        assert!(!on_list(&after, device));
    }
    if !on_list(&after, device)
        && let Some(request) = any_place(&after)
    {
        assert!(request.question != Question::Open || request.shape.device != device);
        if let Some(grant) = held(&request) {
            assert!(request.shape.device != device && grant.giver != Party::Device(device));
        }
        assert!(!request.may_run() || request.shape.device != device);
    }
}

/// LC-I17. A device that is not on the list has no grant, gave none that still counts, has no open question, and no work
/// of it runs that was not asked to stop.
#[kani::proof]
#[kani::unwind(4)]
fn a_removed_device_leaves_nothing() {
    removed_has_nothing(kani::any());
}

/// LC-I17. A revoke ends the grant at once, and all work under it is asked to stop, also work left from before a crash.
#[kani::proof]
#[kani::unwind(4)]
fn a_revoke_ends_the_grant_and_its_work() {
    let before = any_valid();
    let (who, number) = (kani::any(), kani::any());
    let (after, act) = before.step(Event::Revoke { who, number }, kani::any());
    if act == Act::Nothing {
        assert!(find(&after, number).is_some_and(|request| held(&request).is_none()));
        if let Some(request) = any_place(&after)
            && request.by == number
        {
            kani::cover!(
                request.line == Line::Unknown && request.end == End::Asked,
                "work from before a crash"
            );
            assert!(!request.may_run());
        }
    }
}

/// LC-D14. Work that is seen to be gone is over, also when it was left from before a crash and nobody asked it to stop.
#[kani::proof]
#[kani::unwind(4)]
fn work_that_is_gone_is_over() {
    gone_is_over();
}

fn gone_is_over() {
    let before = any_valid();
    let number = kani::any();
    let (after, _) = before.step(Event::SeeGone(number), kani::any());
    if let (Some(old), Some(new)) = (find(&before, number), find(&after, number))
        && matches!(old.line, Line::Written | Line::Unknown)
        && !old.permit
    {
        kani::cover!(
            old.line == Line::Unknown && old.end == End::None,
            "work from before a crash that ended by itself"
        );
        assert!(is_over(&new) && !new.may_run());
        assert!(new.end != End::Asked && new.end != End::NotEnded);
    }
}

/// Whether the effect of this request has begun, or can never begin.
fn has_begun(gate: &Small, number: u64) -> bool {
    number <= gate.newest && find(gate, number).is_none_or(|request| request.line != Line::None && !request.permit)
}

fn one_effect(event: Event) {
    let before = any_valid();
    let number = kani::any();
    let (after, act) = before.step(event, kani::any());
    if act == Act::Begin(number) {
        kani::cover!(true, "an effect begins");
        assert!(!has_begun(&before, number) && has_begun(&after, number));
    }
    if has_begun(&before, number) {
        kani::cover!(
            find(&before, number).is_some_and(|request| request.line == Line::Written),
            "work that runs"
        );
        assert!(has_begun(&after, number));
    }
}

/// LC-I18. An effect begins at most once for a request, also after a restart, and a number is never used again.
#[kani::proof]
#[kani::unwind(4)]
fn one_effect_for_each_request() {
    one_effect(kani::any());
}

/// LC-D31. A computer that was restored has nothing on, no grant, no open question, and no work that was not asked to
/// stop.
#[kani::proof]
#[kani::unwind(4)]
fn a_restored_computer_has_nothing_on() {
    let (after, _) = any_valid().step(Event::Restored, kani::any());
    assert!(after.ceiling == [None; 2]);
    if let Some(request) = any_place(&after) {
        kani::cover!(request.end == End::Asked, "work that was under a grant");
        assert!(held(&request).is_none() && request.question != Question::Open && !request.may_run());
    }
}

/// The way of an effect from a new gate, for any shape that is offered: each step does what it says, so `valid` does not
/// hold only for states that lead nowhere.
#[kani::proof]
#[kani::unwind(4)]
fn a_yes_leads_to_the_effect() {
    let on: On = kani::any();
    let mut shape: crate::gate::Shape = kani::any();
    shape.offer = on.offer;
    shape.project = on.project;
    kani::assume(shape.is_offered() && shape.bounds.within(on.bounds) && shape.lasts > 0);
    let (now, shown, who) = (Time(1), kani::any(), Party::Device(shape.device));
    let (gate, _) = Small::new(now).step(
        Event::TurnOn {
            who: Party::Computer,
            on,
        },
        now,
    );
    let (gate, _) = gate.step(Event::List(shape.device), now);
    let (gate, asked) = gate.step(Event::Ask { shape, shown, wait: 60 }, now);
    assert!(asked == Act::Question(1));
    let (gate, _) = gate.step(
        Event::Answer {
            who,
            number: 1,
            shown,
            answer: Answer::Yes(Length::Once),
        },
        now,
    );
    let (gate, permitted) = gate.step(Event::Permit(1), now);
    let (gate, written) = gate.step(Event::WriteLine(1), now);
    let (gate, begun) = gate.step(Event::Start(1), now);
    assert!(permitted == Act::Permitted(1) && written == Act::LineWritten(1) && begun == Act::Begin(1));
    assert!(gate.valid());
}

fn take(guard: Guard) {
    TAKEN.store(guard as u8, Relaxed);
}

// A mistake is shown with the one event that it spoils. The proof it breaks takes any event.

fn any_ask() -> Event {
    Event::Ask {
        shape: kani::any(),
        shown: kani::any(),
        wait: kani::any(),
    }
}

fn any_turn_on() -> Event {
    Event::TurnOn {
        who: kani::any(),
        on: kani::any(),
    }
}

fn any_answer() -> Event {
    Event::Answer {
        who: kani::any(),
        number: kani::any(),
        shown: kani::any(),
        answer: kani::any(),
    }
}

macro_rules! mistakes {
    ($($(#[$doc:meta])* $name:ident: $guard:ident breaks $proof:ident($($event:expr)?);)*) => {$(
        $(#[$doc])*
        #[kani::proof]
        #[kani::unwind(4)]
        #[kani::should_panic]
        fn $name() {
            take(Guard::$guard);
            $proof($($event)?);
        }
    )*};
}

mistakes! {
    /// The grant is looked at when the permit is given and not when the effect starts.
    a_mistake_check_only_at_gate: CheckAtStart breaks live_grant_for_each_effect(Event::Start(kani::any()));
    /// A grant counts in every thread, for every device.
    a_mistake_grant_in_other_thread: ScopeChecked breaks live_grant_for_each_effect(Event::Start(kani::any()));
    /// A yes to a file covers a command of the same offer.
    a_mistake_yes_to_a_file_runs_a_command: EffectShown breaks live_grant_for_each_effect(Event::Start(kani::any()));
    /// A grant for one folder covers a request for another.
    a_mistake_grant_without_bounds: BoundsChecked breaks live_grant_for_each_effect(Event::Start(kani::any()));
    /// A grant counts after its end.
    a_mistake_grant_never_ends: GrantEnds breaks live_grant_for_each_effect(Event::Start(kani::any()));
    /// The gate does not ask whether the offer is on.
    a_mistake_gate_ignores_ceiling: CeilingChecked breaks grants_inside_ceiling(any_ask());
    /// An offer is turned off and its grants stay.
    a_mistake_lowering_keeps_grants: LoweringCuts breaks lowering_cuts_all();
    /// An offer is turned off and its questions stay open.
    a_mistake_question_outlives_cut: LoweringEndsQuestions breaks lowering_cuts_all();
    /// A device's message turns an offer on.
    a_mistake_device_widens: OnlyComputerWidens breaks ceiling_by_person(any_turn_on());
    /// An answer counts for any question with the same content.
    a_mistake_answer_names_hash_only: AnswerNamesNumber breaks answer_settles_its_question(any_answer());
    /// An answer counts for its number, whatever was shown.
    a_mistake_answer_names_number_only: AnswerNamesHash breaks answer_settles_its_question(any_answer());
    /// A settled question takes another answer.
    a_mistake_answer_twice: AnswerOnce breaks answer_settles_its_question(any_answer());
    /// The same answer, late, brings a revoked grant back.
    a_mistake_late_answer_revives: AnswerOnce breaks grants_only_by_yes(any_answer());
    /// A question waits for ever.
    a_mistake_question_waits_forever: QuestionEnds breaks answer_settles_its_question(any_answer());
    /// An agent that answers is given whatever it asks for.
    a_mistake_answering_agent_gets_files: OffersEffects breaks answers_touch_nothing(Event::Permit(kani::any()));
    /// Work under a grant that is used up or ended cannot be stopped.
    a_mistake_stop_needs_grant: StopNeedsNoGrant breaks stop_always_works();
    /// A stop that comes before the line is lost, as in the model.
    a_mistake_stop_before_line_is_lost: StopBeforeLine breaks stop_always_works();
    /// Work starts although it was stopped after its line.
    a_mistake_stopped_work_starts: StoppedStaysSo breaks stopped_never_begins(Event::Start(kani::any()));
    /// A standing yes starts a machine.
    a_mistake_standing_starts_machine: PhysicalEachTime breaks physical_has_its_own_yes(any_answer());
    /// The grants that a removed device gave stay.
    a_mistake_removed_device_approval_stays: RemovalEndsApproved breaks removed_has_nothing(Event::Remove(kani::any()));
    /// After a restart a written line is run again.
    a_mistake_once_again_after_crash: OnceSurvivesRestart breaks one_effect(Event::Restart);
    /// Work from before a crash is seen to be gone only after a stop, as in the model.
    a_mistake_leftover_never_over: LeftoversAreSeen breaks gone_is_over();
}
