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
