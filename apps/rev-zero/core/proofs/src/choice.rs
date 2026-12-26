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
