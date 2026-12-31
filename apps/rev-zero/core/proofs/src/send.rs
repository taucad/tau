use crate::protocol::*;

fn any_branch() -> BranchFacts {
    BranchFacts {
        is_there: kani::any(),
        is_shared: kani::any(),
        is_known: kani::any(),
        is_unmoved: kani::any(),
        is_attempt: kani::any(),
    }
}

/// A branch moves only from a version the project's own work contains, so nobody's work is lost.
#[kani::proof]
fn a_branch_moves_only_from_what_is_known() {
    let branch = any_branch();
    if send_step(branch) == SendStep::Move {
        assert!(branch.is_there && branch.is_known && branch.is_unmoved);
    }
}

/// A branch is made only where there is none, and never one that was the person's own before Rev0.
#[kani::proof]
fn only_a_missing_branch_of_its_own_is_made() {
    let branch = any_branch();
    if send_step(branch) == SendStep::Create {
        assert!(!branch.is_there && !branch.is_shared);
    }
}

/// A shared branch is never passed over in silence: the person hears that it changed or is gone.
#[kani::proof]
fn a_shared_branch_never_gets_another_name() {
    let branch = any_branch();
    kani::assume(branch.is_shared);
    let step = send_step(branch);
    assert!(step != SendStep::Rename && step != SendStep::Create);
    assert!((step == SendStep::Gone) == !branch.is_there);
}

/// A branch that others changed is brought in wherever it is known what they changed, and only then.
#[kani::proof]
fn what_others_changed_is_brought_in() {
    let branch = any_branch();
    let is_changed = branch.is_there && branch.is_known && !branch.is_unmoved && !branch.is_attempt;
    assert_eq!(send_step(branch) == SendStep::Bring, is_changed);
    if send_step(branch) == SendStep::Changed {
        assert!(branch.is_shared && !branch.is_known);
    }
}

/// Once it is brought in, and nobody changed it again, the changes can go.
#[kani::proof]
fn after_bringing_it_can_be_sent() {
    let mut branch = any_branch();
    kani::assume(send_step(branch) == SendStep::Bring);
    branch.is_unmoved = true;
    assert!(send_step(branch) == SendStep::Move);
}

/// A version is the set of the pieces of work in its history, so a version contains another when its set does.
type Version = u8;

/// The version is the last known one of a branch, and holds that of the other too, unless `also` is just that.
fn is_sound(ground: WorkGround<Version>, stands: [Version; 2]) -> bool {
    stands.contains(&ground.version) && stands.iter().all(|stand| stand & !ground.version == 0 || ground.also == Some(*stand))
}

/// Whatever is opened, brought in and sent in any order, a branch only moves to a version that contains the last known one of
/// it. So it goes forward and drops nobody's work, unless somebody took work out of a branch.
#[kani::proof]
fn no_branch_ever_goes_back() {
    let opened: Version = kani::any();
    assert!(is_sound(WorkGround { version: opened, also: None }, [opened, opened]));

    let ground = WorkGround { version: kani::any(), also: kani::any() };
    let mut stands: [Version; 2] = kani::any();
    kani::assume(is_sound(ground, stands));
    let at: usize = kani::any();
    kani::assume(at < 2);
    let next = if kani::any() {
        // Others only added to it.
        let news = stands[at] | kani::any::<Version>();
        let next = after_bringing(ground, &stands[at], news);
        stands[at] = news;
        next
    } else if kani::any() || ground.also == Some(stands[at]) {
        // The change names both.
        let change = ground.version | ground.also.unwrap_or(0) | kani::any::<Version>();
        assert!(stands[at] & !change == 0);
        stands[at] = change;
        after_sending(ground, change, true)
    } else {
        // Nothing was changed, and the branch moves on to what is in the other one.
        assert!(stands[at] & !ground.version == 0);
        stands[at] = ground.version;
        after_sending(ground, ground.version, false)
    };
    assert!(is_sound(next, stands));
}

/// Work that a branch took in from the project's own is never asked about, and what others did besides is never passed over.
#[kani::proof]
fn work_taken_in_is_not_news() {
    let (before, sent, now, mine): (u8, u8, u8, u8) = kani::any();
    let base = common(before, sent, now);
    let settled = settle(now != base, mine != base, now == mine);
    if now == sent {
        assert!(settled != Settled::Clash);
        assert!(mine == now || settled == Settled::Mine);
    } else if now != before {
        assert!(settled == Settled::Cloud || settled == Settled::Clash);
    }
}

/// After a lost answer nothing is sent twice.
#[kani::proof]
fn what_arrived_is_not_sent_again() {
    let branch = any_branch();
    if branch.is_there && branch.is_attempt {
        assert!(send_step(branch) == SendStep::Arrived);
    }
}

/// With no one else at work, changes can always be sent.
#[kani::proof]
fn alone_one_can_always_send() {
    let branch = any_branch();
    kani::assume(!branch.is_attempt);
    kani::assume(if branch.is_there { branch.is_known && branch.is_unmoved } else { !branch.is_shared });
    assert!(matches!(send_step(branch), SendStep::Create | SendStep::Move));
}

/// A folder without a model and without a word about one is not offered.
#[kani::proof]
fn only_models_are_offered() {
    let folder = FolderFacts { is_project: kani::any(), has_main: kani::any(), models: kani::any() };
    let is_nothing = !folder.is_project && !folder.has_main && folder.models == 0;
    assert!((folder_offer(folder, false) == FolderOffer::Nothing) == is_nothing);
    // Inside a project only another project is one of its own.
    assert!((folder_offer(folder, true) == FolderOffer::Project) == (folder.is_project || folder.has_main));
    assert!(folder_offer(folder, true) != FolderOffer::EachModel);
}
