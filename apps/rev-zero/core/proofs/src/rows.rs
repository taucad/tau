//! Nothing that a message has is lost or shown twice, and what goes on now has one place for each thing.

use crate::protocol::*;

fn stands(facts: MessageFacts, place: TalkPlace) -> bool {
    let order = message_order(facts.voice);
    let mut found = false;
    for one in order {
        if one == Some(place) && message_shows(place, facts) {
            assert!(!found, "a part stands twice");
            found = true;
        }
    }
    found
}

fn at(order: &[Option<TalkPlace>], place: TalkPlace) -> Option<usize> {
    order.iter().position(|one| *one == Some(place))
}

/// Whatever a message has is shown once: its work, its tasks, what passed, and the sessions.
#[kani::proof]
#[kani::unwind(9)]
fn a_message_loses_nothing() {
    let facts: MessageFacts = kani::any();
    let is_answer = facts.voice == TalkVoice::Answer;
    let work = [TalkPlace::WorkBefore, TalkPlace::WorkAfter].map(|place| stands(facts, place));
    assert!((work[0] || work[1]) == facts.has_work && !(work[0] && work[1]));
    assert!(stands(facts, TalkPlace::Tasks) == facts.has_tasks);
    // What passed waits until the words are there.
    assert!(!facts.has_others || facts.is_written || stands(facts, TalkPlace::Messages));
    if is_answer {
        assert!(stands(facts, TalkPlace::Above) == (facts.has_sources || facts.has_started));
        assert!(!stands(facts, TalkPlace::Below) && !stands(facts, TalkPlace::Started));
    } else {
        assert!(stands(facts, TalkPlace::Below) == facts.has_sources && stands(facts, TalkPlace::Started) == facts.has_started);
        assert!(!stands(facts, TalkPlace::Above));
    }
}

/// The words are there, unless the card of a question shows them. What another session said is a line, never words to the
/// person.
#[kani::proof]
#[kani::unwind(9)]
fn who_speaks_is_heard() {
    let facts: MessageFacts = kani::any();
    let words = stands(facts, TalkPlace::Words);
    match facts.voice {
        TalkVoice::Person => {
            assert!(words != facts.is_on_card);
            assert!(stands(facts, TalkPlace::Pictures) == facts.has_pictures && stands(facts, TalkPlace::Origin) == facts.is_forwarded);
        }
        TalkVoice::Answer => assert!(words),
        TalkVoice::Session => assert!(!words && stands(facts, TalkPlace::Messages)),
    }
    assert!(!stands(facts, TalkPlace::Now) && !stands(facts, TalkPlace::Note));
}

/// Only where the person wrote something, or the sessions themselves, can stand between words and their sessions.
#[kani::proof]
#[kani::unwind(9)]
fn sessions_stand_at_the_words() {
    let answer = message_order(TalkVoice::Answer);
    assert!(at(&answer, TalkPlace::Above).unwrap() + 1 == at(&answer, TalkPlace::Words).unwrap());
    let person = message_order(TalkVoice::Person);
    let words = at(&person, TalkPlace::Words).unwrap();
    assert!(person[words + 1] == Some(TalkPlace::Origin) && person[words + 2] == Some(TalkPlace::Below) && person[words + 3] == Some(TalkPlace::Started));
}

/// While someone works, every session that has to do with it is shown, at one place. The sign that work goes on is the
/// last thing.
#[kani::proof]
#[kani::unwind(8)]
fn what_goes_on_is_shown_once() {
    let facts: LiveFacts = kani::any();
    let [above, below, started] = [TalkPlace::Above, TalkPlace::Below, TalkPlace::Started].map(|place| live_shows(place, facts));
    // Over the answer or under what was asked, never both.
    assert!(!above || (!below && !started));
    let has_any = facts.has_sources || facts.has_started;
    assert!((above || below || started) == (has_any && (facts.has_words || facts.is_working || facts.is_asked)));
    // Under what was asked, there is something that was asked.
    assert!(!(below || started) || facts.is_asked);
    // Neither kind is dropped where they hang apart.
    if !above && facts.is_asked {
        assert!(below == facts.has_sources && started == facts.has_started);
    }
    assert!(live_shows(TalkPlace::Words, facts) == facts.has_words);
    let is_written = facts.has_words && facts.is_written;
    assert!(live_shows(TalkPlace::Now, facts) == (facts.is_working && !is_written) && live_order(facts.has_words)[6] == TalkPlace::Now);
    assert!(live_shows(TalkPlace::Tasks, facts) == facts.has_tasks && live_shows(TalkPlace::Messages, facts) == (facts.has_others && !is_written));
}

/// While words come, nothing stands under them: no sign that work goes on, no tasks, no line about what passed. That is so in
/// the answer that is being given and in one that is over and still comes on the screen.
#[kani::proof]
#[kani::unwind(9)]
fn nothing_stands_under_words_that_come() {
    let facts: LiveFacts = kani::any();
    if facts.has_words && facts.is_written {
        let order = live_order(true);
        let words = order.iter().position(|place| *place == TalkPlace::Words).unwrap();
        assert!(live_shows(TalkPlace::Words, facts));
        for place in &order[words + 1..] {
            assert!(!live_shows(*place, facts));
        }
        kani::cover!(facts.is_working && facts.has_others && facts.has_tasks);
    }
    let facts: MessageFacts = kani::any();
    if facts.voice == TalkVoice::Answer && facts.is_written {
        let order = message_order(TalkVoice::Answer);
        let words = at(&order, TalkPlace::Words).unwrap();
        for place in order[words + 1..].iter().flatten() {
            assert!(!message_shows(*place, facts));
        }
    }
}

/// When an answer is over, what it has in common with the message that it becomes stands in the same order.
#[kani::proof]
#[kani::unwind(9)]
fn an_answer_that_ends_keeps_its_order() {
    let (one, other): (TalkPlace, TalkPlace) = (kani::any(), kani::any());
    let live = live_order(true).map(Some);
    let over = message_order(TalkVoice::Answer);
    if let (Some(a), Some(b), Some(c), Some(d)) = (at(&live, one), at(&live, other), at(&over, one), at(&over, other)) {
        assert!((a < b) == (c < d));
    }
}

/// Sessions that were started do not move when the first words of the answer come.
#[kani::proof]
fn started_sessions_keep_their_place() {
    let facts: LiveFacts = kani::any();
    kani::assume(facts.is_working && facts.has_started);
    let spoken = LiveFacts { has_words: true, ..facts };
    assert!(live_shows(TalkPlace::Above, facts) && live_shows(TalkPlace::Above, spoken));
}

/// What came in never hangs on a message as if it had been sent, and nothing hangs on a line or on another arc, or on a
/// message that it has nothing to do with.
#[kani::proof]
fn only_what_was_sent_hangs() {
    let (all_sent, above, same, live, persons): (bool, TalkPiece, bool, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any(), kani::any());
    let hangs = sent_hangs(all_sent, above, same, live, persons);
    assert!(!hangs || (all_sent && (same || (live && persons))));
    assert!(!hangs || (above != TalkPiece::Line && above != TalkPiece::Sessions));
    if all_sent && same && above == TalkPiece::Answer {
        assert!(hangs);
    }
}

/// Only a problem is left out, and only when the next message says the same. So the last message always stays.
#[kani::proof]
fn only_a_repeated_problem_is_left_out() {
    let (problem, next, same): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    assert!(is_said_again(problem, next, same) == (problem && next && same));
    assert!(!is_said_again(problem, false, same));
}

/// What came in is told by the next answer, by no other, and never by the card of a question. Four messages, each more
/// repeats the step.
#[kani::proof]
#[kani::unwind(6)]
fn the_next_answer_rests_on_it() {
    let turns: [TalkTurn; 4] = kani::any();
    let (place, probe): (usize, usize) = (kani::any(), kani::any());
    kani::assume(place < 4 && probe < 4);
    let is_between = place < probe && turns[probe] == TalkTurn::Answers;
    match heard_by(&turns, place) {
        Some(at) => assert!(turns[place] == TalkTurn::Asks && at > place && turns[at] == TalkTurn::Answers && (!is_between || probe >= at)),
        None => assert!(turns[place] != TalkTurn::Asks || !is_between),
    }
}

/// Every session is told of where anything was said, and one whose request is here at the end of that request. Four messages,
/// each more repeats the step.
#[kani::proof]
#[kani::unwind(6)]
fn every_session_is_told_of() {
    let turns: [TalkTurn; 4] = kani::any();
    let started_for: StartedFor = kani::any();
    let probe: usize = kani::any();
    kani::assume(probe < 4);
    let at = told_at(&turns, started_for).unwrap();
    assert!(at == 3 || turns[at + 1] == TalkTurn::Asks);
    match started_for {
        StartedFor::Message { place } if (place as usize) < 4 && turns[place as usize] == TalkTurn::Asks => {
            let place = place as usize;
            assert!(at >= place && (probe <= place || probe > at || turns[probe] != TalkTurn::Asks));
        }
        StartedFor::Unknown => assert!(probe >= at || turns[probe + 1] != TalkTurn::Asks),
        _ => assert!(at == 3),
    }
    assert!(told_at(&[], started_for).is_none());
}
