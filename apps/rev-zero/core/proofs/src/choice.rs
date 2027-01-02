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

/// A setting as it is read. Each of the five is read this way: the model, its effort, the design, the team and the variants.
fn read(project: Option<Option<u32>>, before: u32, default: u32) -> u32 {
    match setting_from(project.is_some(), project.flatten().is_some()) {
        SettingFrom::Project => project.flatten().unwrap(),
        SettingFrom::Before => before,
        SettingFrom::Default => default,
    }
}

/// The app's defaults reach a project once: when it is made with them. Whatever anybody makes of them afterwards, every
/// setting of every project reads as it did, also in a project from an older app that lacks some. What the person chose in
/// a project holds over both, and a choice of one setting changes no other. Only where there is no project are they read.
#[kani::proof]
fn the_apps_defaults_reach_no_project_that_there_is() {
    const SETTINGS: usize = 5;
    let (before, now, later): ([u32; SETTINGS], [u32; SETTINGS], [u32; SETTINGS]) = kani::any();
    let kept: [Option<u32>; SETTINGS] = kani::any();
    let (one, chosen): (usize, u32) = (kani::any(), kani::any());
    kani::assume(one < SETTINGS);
    let setting: usize = kani::any();
    kani::assume(setting < SETTINGS);
    // A project that is made now begins with every default, and keeps them.
    let made = now.map(Some);
    assert!(read(Some(made[setting]), before[setting], now[setting]) == now[setting]);
    assert!(read(Some(made[setting]), before[setting], later[setting]) == now[setting]);
    // Any project, with or without a choice of its own.
    let was = read(Some(kept[setting]), before[setting], now[setting]);
    assert!(was == read(Some(kept[setting]), before[setting], later[setting]));
    assert!(was == kept[setting].unwrap_or(before[setting]));
    // The person chooses one of them in the project.
    let mut next = kept;
    next[one] = Some(chosen);
    let is = read(Some(next[setting]), before[setting], later[setting]);
    assert!(is == if setting == one { chosen } else { was });
    assert!(read(None, before[setting], now[setting]) == now[setting]);
}

/// No agent takes the work of another off the device, or to a company that was not allowed.
#[kani::proof]
fn a_named_model_goes_nowhere_new() {
    let (is_private, is_on_device, is_allowed, can_answer): (bool, bool, bool, bool) = kani::any();
    let may = may_be_named(is_private, is_on_device, is_allowed, can_answer);
    assert!(!may || !is_private && is_allowed && can_answer && !is_on_device);
    assert!(may || is_private || is_on_device || !is_allowed || !can_answer);
}

/// What the person said is what is wanted, and the kind of work counts only where they leave it to that.
#[kani::proof]
fn the_persons_effort_comes_first() {
    let (route, usual): (Option<u8>, u8) = kani::any();
    let step: u8 = kani::any();
    assert!(wanted_effort(SaidEffort::Level { step }, route, usual) == step);
    assert!(wanted_effort(SaidEffort::Usual, route, usual) == route.unwrap_or(usual));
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

/// While the switch is off, the only model on this device in a list is the one that is chosen. That one is always there.
#[kani::proof]
fn only_a_chosen_model_is_listed_while_they_are_hidden() {
    let (is_shown, is_chosen): (bool, bool) = kani::any();
    let listed = is_listed_here(is_shown, is_chosen);
    assert!(is_shown || listed == is_chosen);
    assert!(listed || !is_shown && !is_chosen);
}
