use crate::protocol::*;

/// Facts that can be true together. `has_model` and the rest are about the project that is open.
fn any_facts() -> ActFacts {
    let facts: ActFacts = kani::any();
    kani::assume(facts.has_project || !(facts.has_model || facts.can_undo || facts.can_redo || facts.has_parameters || facts.has_circuit || facts.is_apart || facts.is_in_room || facts.is_fixed || facts.is_falling || facts.has_studies || facts.is_checking));
    kani::assume(facts.has_model || !(facts.is_apart || facts.is_falling || facts.is_checking));
    kani::assume(facts.device.sees_room || !facts.is_in_room);
    facts
}

/// The list that menus are drawn from has every entry, and each once.
#[kani::proof]
#[kani::unwind(37)]
fn every_entry_is_in_the_menus_once() {
    let act: Act = kani::any();
    assert!(ACTS.iter().filter(|other| **other == act).count() == 1);
    // And each belongs to a menu.
    let _ = act_menu(act);
}

/// A key does one thing, and never one that the system or a text field has.
#[kani::proof]
fn a_key_does_one_thing() {
    let (one, other): (Act, Act) = (kani::any(), kani::any());
    if let Some(key) = act_shortcut(one) {
        assert!(!is_taken(key));
        assert!(!key.key.is_ascii_uppercase());
        assert!(one == other || act_shortcut(other) != Some(key));
    }
}

/// Only the device decides whether an entry is there, so a menu keeps its shape while the app runs.
#[kani::proof]
fn a_menu_keeps_its_shape() {
    let act: Act = kani::any();
    let (now, later) = (any_facts(), any_facts());
    kani::assume(now.device == later.device);
    assert!((act_stands(act, now) == ActStands::Absent) == (act_stands(act, later) == ActStands::Absent));
}

/// What is offered can be done: everything that it acts on is there.
#[kani::proof]
fn what_is_offered_can_be_done() {
    let (act, facts): (Act, ActFacts) = (kani::any(), any_facts());
    if act_stands(act, facts) != ActStands::Offered {
        return;
    }
    match act {
        Act::Undo => assert!(facts.has_project && facts.can_undo),
        Act::Redo => assert!(facts.has_project && facts.can_redo),
        Act::Parameters => assert!(facts.has_parameters),
        Act::Bench => assert!(facts.has_project && facts.has_circuit),
        Act::ResetParameters => assert!(facts.has_parameters && facts.has_changed_parameters),
        Act::Share => assert!(facts.has_model && !facts.is_building && !facts.is_sharing),
        Act::Room => assert!(facts.device.sees_room && (facts.has_model || facts.is_in_room)),
        Act::Checks => assert!(facts.device.checks && facts.has_model && !facts.is_in_room),
        Act::Fit | Act::Lines | Act::Grid => assert!(facts.has_model && !facts.is_in_room),
        Act::Catalogue => assert!(facts.has_model && !facts.is_in_room && !facts.is_fixed),
        Act::Whole => assert!(facts.is_apart),
        Act::Gravity => assert!(facts.has_model && !facts.is_in_room && !facts.is_apart && !facts.is_fixed && !facts.is_falling),
        // Only one of the two is on the model at a time.
        Act::Check => {
            assert!(!facts.device.checks && facts.has_model && facts.has_studies && !facts.is_in_room && !facts.is_apart && !facts.is_fixed && !facts.is_falling && !facts.is_checking)
        }
        Act::Rename | Act::ProjectSettings | Act::Conversation | Act::History | Act::Parts => assert!(facts.has_project),
        Act::Photos | Act::Files => assert!(facts.pictures_left > 0),
        Act::Dictate => assert!(facts.device.hears && !facts.is_hearing),
        Act::Talk => assert!(facts.device.hears && facts.has_voice && !facts.is_hearing),
        Act::Stop => assert!(facts.is_working),
        Act::Projects | Act::FindProject => assert!(facts.has_projects),
        Act::List => assert!(facts.fits_list),
        Act::NewProject | Act::Examples | Act::Artifacts | Act::Settings | Act::Write | Act::Model | Act::Kernel | Act::Team => {}
    }
}

/// The reason that is given is true, so putting it right is a step towards the entry.
#[kani::proof]
fn a_reason_is_true() {
    let (act, facts): (Act, ActFacts) = (kani::any(), any_facts());
    if let ActStands::Off { why } = act_stands(act, facts) {
        assert!(match why {
            WhyOff::NoProjects => !facts.has_projects,
            WhyOff::NoProject => !facts.has_project,
            WhyOff::NoModel => !facts.has_model,
            WhyOff::Building => facts.is_building,
            WhyOff::Sharing => facts.is_sharing,
            WhyOff::NothingToUndo => !facts.can_undo,
            WhyOff::NothingToRedo => !facts.can_redo,
            WhyOff::NoParameters => !facts.has_parameters,
            WhyOff::NothingChanged => !facts.has_changed_parameters,
            WhyOff::NoCircuit => !facts.has_circuit,
            WhyOff::AllShown => !facts.is_apart,
            WhyOff::InRoom => facts.is_in_room,
            WhyOff::Apart => facts.is_apart,
            WhyOff::Fixed => facts.is_fixed,
            WhyOff::Falling => facts.is_falling,
            WhyOff::NoStudies => !facts.has_studies,
            WhyOff::Checking => facts.is_checking,
            WhyOff::NoRoomForList => !facts.fits_list,
            WhyOff::EnoughPictures => facts.pictures_left == 0,
            WhyOff::NothingRuns => !facts.is_working,
            WhyOff::Hearing => facts.is_hearing,
            WhyOff::NoVoice => !facts.has_voice,
        });
    }
}

/// Nobody is caught: work can be stopped, the room can be left, and something new can be begun, whatever else is so.
#[kani::proof]
fn there_is_always_a_way_out() {
    let facts = any_facts();
    assert!(!facts.is_working || act_stands(Act::Stop, facts) == ActStands::Offered);
    assert!(!facts.is_in_room || act_stands(Act::Room, facts) == ActStands::Offered);
    assert!(act_stands(Act::NewProject, facts) == ActStands::Offered);
}
