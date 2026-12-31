use crate::protocol::*;

fn any_account() -> ProjectAccount {
    match kani::any::<u8>() {
        0 => ProjectAccount::Nobody,
        1 => ProjectAccount::Owner,
        _ => ProjectAccount::Other,
    }
}

fn any_deletion() -> Deletion {
    match kani::any::<u8>() {
        0 => Deletion::Gone,
        1 => Deletion::Everywhere,
        2 => Deletion::CloudKeeps,
        _ => Deletion::GitHubKeeps,
    }
}

/// Nothing that was made under one account is sent to another or deleted there.
#[kani::proof]
fn no_account_gets_anothers_projects() {
    let has_owner = kani::any();
    assert!(!goes_to_cloud(has_owner, ProjectAccount::Other, kani::any()));
    assert!(!goes_to_cloud(false, any_account(), kani::any()));
    assert!(!is_deleted_in_cloud(ProjectAccount::Other, kani::any()));
}

/// What Tau made is not sent back as if it were Rev0's, and once the cloud has said so, asking again changes nothing.
#[kani::proof]
fn it_is_told_once_where_a_project_was_made() {
    let (is_ours, came, is_hidden): (bool, bool, bool) = kani::any();
    let (ours_now, hidden_now) = match made_where(is_ours, came, is_hidden) {
        MadeWhere::Known => return,
        MadeWhere::Claim => {
            // Only one that did not come from there.
            assert!(!came && !is_ours);
            (true, is_hidden)
        }
        MadeWhere::Hide => (is_ours, true),
        MadeWhere::Show => (is_ours, false),
    };
    let again = made_where(ours_now, came, hidden_now);
    assert!(again == MadeWhere::Known || again == MadeWhere::Show && hidden_now);
}

/// The person hears that it cannot be undone whenever that is so for any of the projects, however many there are. This is
/// one step of going through them: what is told so far is right, and stays right with one more.
#[kani::proof]
fn nothing_is_lost_without_a_word() {
    let so_far = match kani::any::<u8>() {
        0 => None,
        1 => Some(DeletionTold::Mixed),
        _ => Some(DeletionTold::Same { deletion: any_deletion() }),
    };
    let next = any_deletion();
    let told = deletion_told(so_far, next);
    let is_final = next != Deletion::CloudKeeps || so_far.is_some_and(says_final);
    assert!(says_final(told) == is_final);
    // "The same becomes of all" is only said when it does.
    if let DeletionTold::Same { deletion } = told {
        assert!(deletion == next && so_far.is_none_or(|before| before == told));
    }
}

/// It is said that a project goes from all devices exactly when the cloud is asked to delete it.
#[kani::proof]
fn what_is_told_is_what_is_done() {
    let (account, can_delete, has_source) = (any_account(), kani::any(), kani::any());
    let what = deletion(account, can_delete, has_source);
    assert!((what == Deletion::Everywhere) == is_deleted_in_cloud(account, can_delete));
    assert!((what == Deletion::Gone) == (account == ProjectAccount::Nobody && !has_source));
}
