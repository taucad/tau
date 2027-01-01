use crate::protocol::*;

fn any_demand() -> Demand {
    match kani::any::<u8>() % 3 {
        0 => Demand::Quick,
        1 => Demand::Standard,
        _ => Demand::Demanding,
    }
}

const OFFERS: usize = 5;

fn any_offers() -> [ModelOffer; OFFERS] {
    core::array::from_fn(|_| ModelOffer { suits: any_demand(), can_answer: kani::any() })
}

/// The model asked can answer, one is found whenever there is one, a weaker one than the work
/// needs is asked only when nothing as strong can answer, and the order of preference holds.
#[kani::proof]
#[kani::unwind(7)]
fn the_model_asked_can_answer() {
    let (offers, wanted) = (any_offers(), any_demand());
    let picked = pick_model(&offers, wanted);
    assert_eq!(picked.is_some(), offers.iter().any(|o| o.can_answer));
    if let Some(at) = picked {
        assert!(offers[at].can_answer);
        for (place, other) in offers.iter().enumerate().filter(|(_, o)| o.can_answer) {
            assert!(offers[at].suits >= wanted || other.suits < wanted);
            assert!(offers[at].suits == wanted || other.suits != wanted);
            assert!(other.suits != offers[at].suits || at <= place);
        }
    }
}

/// When every model asked fails and is then taken off the list, asking ends: no model is asked twice.
#[kani::proof]
#[kani::unwind(7)]
fn asking_other_models_ends() {
    let (mut offers, wanted) = (any_offers(), any_demand());
    for _ in 0..OFFERS {
        let Some(at) = pick_model(&offers, wanted) else { return };
        assert!(offers[at].can_answer);
        offers[at].can_answer = false;
    }
    assert!(pick_model(&offers, wanted).is_none());
}

/// More likely to be demanding never gives a weaker model, and more likely to be quick never a stronger one.
#[kani::proof]
fn demand_follows_the_likelihoods() {
    let (quick, demanding): (u32, u32) = (kani::any(), kani::any());
    let (less, more): (u32, u32) = (kani::any(), kani::any());
    kani::assume(less <= quick && more >= demanding);
    assert!(demand(less, more) >= demand(quick, demanding));
}

/// No lighter work gets a team that heavier work does not.
#[kani::proof]
fn a_team_is_for_the_heaviest_work() {
    let (one, other) = (any_demand(), any_demand());
    assert!(one > other || !wants_team(one) || wants_team(other));
    assert!(!wants_team(Demand::Quick) && wants_team(Demand::Demanding));
}

#[kani::proof]
fn a_chosen_device_model_never_leaves() {
    let ready = kani::any();
    let answer = route(true, kani::any(), ready);
    assert!(answer != Route::Tau && (answer == Route::Device) == ready);
}

#[kani::proof]
fn auto_always_has_somewhere() {
    let (named, ready) = (kani::any(), kani::any());
    let answer = route(false, named, ready);
    assert!(answer != Route::Nowhere && (answer == Route::Device) == (named && ready));
}

fn any_choice() -> MadeChoice {
    match kani::any::<u8>() {
        0 => MadeChoice::Nothing,
        1 => MadeChoice::Auto,
        _ => MadeChoice::Model { is_on_device: kani::any(), can_answer: kani::any() },
    }
}

/// A model on the device that was chosen is never replaced behind the person's back: only the project's own choice goes
/// before the one in the settings. A choice that cannot answer holds only when it is on the device.
#[kani::proof]
fn a_chosen_model_holds() {
    let (project, settings) = (any_choice(), any_choice());
    let whose = whose_choice(project, settings);
    let on_device = |choice| matches!(choice, MadeChoice::Model { is_on_device: true, .. });
    let answers = |choice| matches!(choice, MadeChoice::Model { can_answer: true, .. });
    assert!(!on_device(project) || whose == WhoseChoice::Project);
    assert!(!on_device(settings) || whose == WhoseChoice::Settings || project == MadeChoice::Auto || answers(project) || on_device(project));
    match whose {
        WhoseChoice::Project => assert!(answers(project) || on_device(project)),
        WhoseChoice::Settings => assert!((answers(settings) || on_device(settings)) && !answers(project) && project != MadeChoice::Auto),
        // Auto takes over only when it was chosen, or when nothing that was chosen can answer.
        WhoseChoice::Auto => assert!(project == MadeChoice::Auto || !answers(project) && !answers(settings)),
    }
}

/// No agent takes the work of another off the device, or to a company that was not allowed.
#[kani::proof]
fn a_named_model_goes_nowhere_new() {
    let (is_private, is_on_device, is_allowed, can_answer): (bool, bool, bool, bool) = kani::any();
    let may = may_be_named(is_private, is_on_device, is_allowed, can_answer);
    assert!(!may || !is_private && is_allowed && can_answer && !is_on_device);
    assert!(may || is_private || is_on_device || !is_allowed || !can_answer);
}

/// What the person said for the project is what is wanted, and the settings count only where the project says nothing.
#[kani::proof]
fn the_persons_effort_comes_first() {
    let (settings, route, usual): (Option<u8>, Option<u8>, u8) = kani::any();
    let step: u8 = kani::any();
    assert!(wanted_effort(SaidEffort::Level { step }, settings, route, usual) == step);
    assert!(wanted_effort(SaidEffort::Usual, settings, route, usual) == route.unwrap_or(usual));
    assert!(wanted_effort(SaidEffort::Nothing, settings, route, usual) == settings.or(route).unwrap_or(usual));
}

/// A model is asked only for what it takes, never for more than is wanted while it takes that little, and for as much as it
/// can. For up to five steps, and the app knows no more.
#[kani::proof]
#[kani::unwind(7)]
fn a_model_gets_an_effort_that_it_takes() {
    let steps: [u8; 5] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 5);
    let takes = &steps[..count];
    let (wanted, usual): (u8, u8) = kani::any();
    let accepted = accepted_effort(wanted, takes, usual);
    if takes.is_empty() {
        assert!(accepted <= wanted && accepted <= usual);
        return;
    }
    assert!(takes.contains(&accepted));
    for step in takes {
        assert!(accepted <= wanted || accepted <= *step && *step > wanted);
        assert!(*step > wanted || *step <= accepted);
    }
}
