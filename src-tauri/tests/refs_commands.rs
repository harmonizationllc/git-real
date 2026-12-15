//! Integration tests for the branch command `*_inner` functions (GR-7).

mod common;

use std::path::{Path, PathBuf};

use git_real_core::{GitError, HeadState, RepoSession};
use git_real_lib::commands::refs::{
    BranchDeleteOutcome, BranchDeleteStatus, checkout_branch_inner, checkout_remote_branch_inner,
    create_branch_inner, delete_branches_inner, delete_remote_branches_inner, list_branches_inner,
    rename_branch_inner, set_branch_upstream_inner,
};
use git_real_lib::commands::remote::NetworkAuth;
use git_real_lib::error::{AppError, AppErrorKind};
use git_real_lib::state::{RepoId, RepoRegistry};
use git2::{BranchType, Repository};
use tempfile::TempDir;

const MISSING_ID: RepoId = 4242;

/// Registered repo with one commit, local identity, signing off.
fn open_fixture() -> (TempDir, PathBuf, RepoRegistry, RepoId, String) {
    let (dir, path) = common::temp_repo_with_commit();
    common::configure_identity(&path);
    let head = common::head_branch_name(&path);
    let reg = RepoRegistry::default();
    let id = reg.register(RepoSession::open(&path).expect("open"));
    (dir, path, reg, id, head)
}

/// Registered repo with a fetched local bare remote `origin` holding `feature`.
fn remote_fixture() -> (TempDir, TempDir, PathBuf, PathBuf, RepoRegistry, RepoId) {
    let (dir, path) = common::temp_repo_with_commit();
    common::configure_identity(&path);
    let (bare_dir, bare) = common::temp_bare_clone(&path);
    common::add_remote_and_fetch(&path, &bare);
    {
        let repo = Repository::open(&path).unwrap();
        let commit = repo.head().unwrap().peel_to_commit().unwrap();
        repo.branch("feature", &commit, false).unwrap();
    }
    common::push_branch(&path, "feature");
    common::fetch_origin(&path);
    let reg = RepoRegistry::default();
    let id = reg.register(RepoSession::open(&path).expect("open"));
    (dir, bare_dir, path, bare, reg, id)
}

fn local_exists(path: &Path, name: &str) -> bool {
    Repository::open(path)
        .unwrap()
        .find_branch(name, BranchType::Local)
        .is_ok()
}

// --- list_branches_inner ---

#[test]
fn list_branches_inner_returns_head_and_local_branches() {
    let (_d, _p, reg, id, head) = open_fixture();
    let list = list_branches_inner(&reg, id).unwrap();
    assert_eq!(list.head, HeadState::Branch { name: head.clone() });
    assert_eq!(list.local.len(), 1);
    assert_eq!(list.local[0].name, head);
}

#[test]
fn list_branches_inner_includes_remote_groups() {
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    let list = list_branches_inner(&reg, id).unwrap();
    assert_eq!(list.remotes[0].remote, "origin");
    assert!(list.remotes[0].branches.iter().any(|b| b.name == "feature"));
}

// --- create_branch_inner ---

#[test]
fn create_branch_inner_without_checkout_keeps_head() {
    let (_d, path, reg, id, head) = open_fixture();
    let created = create_branch_inner(&reg, id, "topic", None, false).unwrap();
    assert_eq!(created.branch.name, "topic");
    assert_eq!(created.auto_stash, None);
    assert_eq!(common::head_branch_name(&path), head);
    assert!(local_exists(&path, "topic"));
}

#[test]
fn create_branch_inner_with_checkout_moves_head() {
    if !common::git_available() {
        return;
    }
    let (_d, path, reg, id, _head) = open_fixture();
    create_branch_inner(&reg, id, "topic", None, true).unwrap();
    assert_eq!(common::head_branch_name(&path), "topic");
}

#[test]
fn create_branch_inner_with_checkout_returns_the_branch_marked_as_head() {
    if !common::git_available() {
        return;
    }
    let (_d, _p, reg, id, _head) = open_fixture();
    let created = create_branch_inner(&reg, id, "topic", None, true).unwrap();
    assert!(created.branch.is_head);
    assert_eq!(created.branch.name, "topic");
    assert_eq!(created.auto_stash, None);
}

#[test]
fn create_branch_inner_with_checkout_auto_stashes_a_tracked_collision() {
    if !common::git_available() {
        return;
    }
    let (_d, path, reg, id, _head) = open_fixture();
    common::branch_with_commit(&path, "b2", "README.md", "# on b2\n");
    std::fs::write(path.join("README.md"), "# dirty\n").unwrap();
    let created = create_branch_inner(&reg, id, "new", Some("b2"), true).unwrap();
    assert_eq!(created.auto_stash.as_ref().map(|s| s.files), Some(1));
    assert!(local_exists(&path, "new"));
    assert_eq!(common::head_branch_name(&path), "new");
}

#[test]
fn create_branch_inner_honours_the_start_point() {
    let (_d, path, reg, id, _head) = open_fixture();
    let first = Repository::open(&path)
        .unwrap()
        .head()
        .unwrap()
        .target()
        .unwrap();
    common::commit_file(&path, "more.txt", "m\n", "second");
    let branch =
        create_branch_inner(&reg, id, "topic", Some(&first.to_string()[..7]), false).unwrap();
    assert_eq!(branch.branch.oid, first.to_string());
}

#[test]
fn create_branch_inner_maps_invalid_name() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let err = create_branch_inner(&reg, id, "-x", None, false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::InvalidBranchName);
}

#[test]
fn create_branch_inner_maps_taken_name() {
    let (_d, _p, reg, id, head) = open_fixture();
    let err = create_branch_inner(&reg, id, &head, None, false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchExists);
}

#[test]
fn create_branch_inner_maps_unknown_revision() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let err = create_branch_inner(&reg, id, "topic", Some("nope"), false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::RevisionNotFound);
}

#[test]
fn create_branch_inner_maps_unborn_head() {
    let dir = tempfile::tempdir().unwrap();
    common::init_repo(dir.path());
    let reg = RepoRegistry::default();
    let id = reg.register(RepoSession::open(dir.path()).unwrap());
    let err = create_branch_inner(&reg, id, "topic", None, false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnbornHead);
}

#[test]
fn create_branch_inner_with_checkout_and_taken_name_does_not_move_head() {
    let (_d, path, reg, id, head) = open_fixture();
    let _ = create_branch_inner(&reg, id, &head, None, true);
    assert_eq!(common::head_branch_name(&path), head);
}

// --- rename_branch_inner ---

#[test]
fn rename_branch_inner_renames_the_branch() {
    let (_d, path, reg, id, _head) = open_fixture();
    create_branch_inner(&reg, id, "old", None, false).unwrap();
    rename_branch_inner(&reg, id, "old", "new").unwrap();
    assert!(local_exists(&path, "new"));
    assert!(!local_exists(&path, "old"));
}

#[test]
fn rename_branch_inner_maps_missing_branch() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let err = rename_branch_inner(&reg, id, "ghost", "new").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchNotFound);
}

#[test]
fn rename_branch_inner_maps_taken_name() {
    let (_d, _p, reg, id, head) = open_fixture();
    create_branch_inner(&reg, id, "old", None, false).unwrap();
    let err = rename_branch_inner(&reg, id, "old", &head).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchExists);
}

// --- delete_branches_inner ---

#[test]
fn delete_branches_inner_reports_deleted_not_merged_and_failed() {
    let (_d, path, reg, id, head) = open_fixture();
    create_branch_inner(&reg, id, "topic", None, false).unwrap();
    common::branch_with_commit(&path, "wip", "wip.txt", "w\n");
    let out = delete_branches_inner(
        &reg,
        id,
        &["topic".into(), "wip".into(), head.clone()],
        false,
    )
    .unwrap();
    assert_eq!(out.len(), 3);
    assert_eq!(
        out[0],
        BranchDeleteOutcome {
            name: "topic".into(),
            status: BranchDeleteStatus::Deleted
        }
    );
    assert_eq!(out[1].name, "wip");
    assert_eq!(out[1].status, BranchDeleteStatus::NotMerged);
    assert_eq!(out[2].name, head);
    assert!(
        matches!(&out[2].status, BranchDeleteStatus::Failed { error } if error.kind == AppErrorKind::CannotDeleteCurrent)
    );
    assert!(!local_exists(&path, "topic"));
    assert!(local_exists(&path, "wip"));
}

#[test]
fn delete_branches_inner_force_deletes_an_unmerged_branch() {
    let (_d, path, reg, id, _head) = open_fixture();
    common::branch_with_commit(&path, "wip", "wip.txt", "w\n");
    let out = delete_branches_inner(&reg, id, &["wip".into()], true).unwrap();
    assert_eq!(out[0].status, BranchDeleteStatus::Deleted);
    assert!(!local_exists(&path, "wip"));
}

#[test]
fn delete_branches_inner_maps_missing_branch_to_failed_branch_not_found() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let out = delete_branches_inner(&reg, id, &["ghost".into()], false).unwrap();
    assert!(
        matches!(&out[0].status, BranchDeleteStatus::Failed { error } if error.kind == AppErrorKind::BranchNotFound)
    );
}

#[test]
fn delete_branches_inner_force_still_fails_on_the_current_branch() {
    let (_d, _p, reg, id, head) = open_fixture();
    let out = delete_branches_inner(&reg, id, std::slice::from_ref(&head), true).unwrap();
    assert!(
        matches!(&out[0].status, BranchDeleteStatus::Failed { error } if error.kind == AppErrorKind::CannotDeleteCurrent)
    );
}

#[test]
fn delete_branch_outcome_serialises_with_a_tagged_status() {
    let v = serde_json::to_value(BranchDeleteOutcome {
        name: "a".into(),
        status: BranchDeleteStatus::NotMerged,
    })
    .unwrap();
    assert_eq!(
        v,
        serde_json::json!({ "name": "a", "status": { "kind": "notMerged" } })
    );
    let v = serde_json::to_value(BranchDeleteOutcome {
        name: "b".into(),
        status: BranchDeleteStatus::Deleted,
    })
    .unwrap();
    assert_eq!(
        v,
        serde_json::json!({ "name": "b", "status": { "kind": "deleted" } })
    );
    let error = AppError::from(GitError::BranchNotFound("a".into()));
    let expected_error = serde_json::to_value(&error).unwrap();
    let v = serde_json::to_value(BranchDeleteOutcome {
        name: "a".into(),
        status: BranchDeleteStatus::Failed { error },
    })
    .unwrap();
    assert_eq!(v["status"]["kind"], "failed");
    assert_eq!(v["status"]["error"], expected_error);
    assert_eq!(v["status"]["error"]["kind"], "branchNotFound");
    assert_eq!(v["status"]["error"]["message"], "no branch named a");
}

#[test]
fn delete_branches_inner_with_no_names_returns_no_outcomes() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let out = delete_branches_inner(&reg, id, &[], false).unwrap();
    assert!(out.is_empty());
}

// --- checkout_branch_inner / checkout_remote_branch_inner ---

#[test]
fn checkout_branch_inner_moves_head() {
    if !common::git_available() {
        return;
    }
    let (_d, path, reg, id, _head) = open_fixture();
    create_branch_inner(&reg, id, "topic", None, false).unwrap();
    checkout_branch_inner(&reg, id, "topic").unwrap();
    assert_eq!(common::head_branch_name(&path), "topic");
}

#[test]
fn checkout_branch_inner_maps_missing_branch() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let err = checkout_branch_inner(&reg, id, "ghost").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchNotFound);
}

#[test]
fn checkout_branch_inner_auto_stashes_a_tracked_collision() {
    if !common::git_available() {
        return;
    }
    let (_d, path, reg, id, _head) = open_fixture();
    common::branch_with_commit(&path, "b", "README.md", "# on b\n");
    std::fs::write(path.join("README.md"), "# dirty\n").unwrap();
    let out = checkout_branch_inner(&reg, id, "b").unwrap();
    assert_eq!(out.auto_stash.as_ref().map(|s| s.files), Some(1));
    assert_eq!(common::head_branch_name(&path), "b");
}

#[test]
fn checkout_remote_branch_inner_creates_a_tracking_branch() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, path, _bare, reg, id) = remote_fixture();
    Repository::open(&path)
        .unwrap()
        .find_branch("feature", BranchType::Local)
        .unwrap()
        .delete()
        .unwrap();
    checkout_remote_branch_inner(&reg, id, "origin", "feature").unwrap();
    assert_eq!(common::head_branch_name(&path), "feature");
}

#[test]
fn checkout_remote_branch_inner_maps_unknown_remote() {
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    let err = checkout_remote_branch_inner(&reg, id, "nope", "feature").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::RemoteNotFound);
}

// --- delete_remote_branches_inner ---

#[test]
fn delete_remote_branches_inner_deletes_on_the_bare_remote() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, _p, bare, reg, id) = remote_fixture();
    delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["feature".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap();
    let still_there = Repository::open_bare(&bare)
        .unwrap()
        .find_branch("feature", BranchType::Local)
        .is_ok();
    assert!(!still_there);
}

#[test]
fn delete_remote_branches_inner_deletes_every_name_on_the_bare_remote() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, path, bare, reg, id) = remote_fixture();
    common::branch_with_commit(&path, "feature2", "f2.txt", "f\n");
    common::push_branch(&path, "feature2");
    delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["feature".into(), "feature2".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap();
    let bare = Repository::open_bare(&bare).unwrap();
    assert!(bare.find_branch("feature", BranchType::Local).is_err());
    assert!(bare.find_branch("feature2", BranchType::Local).is_err());
}

#[test]
fn delete_remote_branches_inner_rejects_an_unknown_name_before_pushing() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, _p, bare, reg, id) = remote_fixture();
    let err = delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["feature".into(), "nope".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchNotFound);
    assert!(
        Repository::open_bare(&bare)
            .unwrap()
            .find_branch("feature", BranchType::Local)
            .is_ok()
    );
}

#[test]
fn delete_remote_branches_inner_removes_the_branch_from_the_listing() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["feature".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap();
    let list = list_branches_inner(&reg, id).unwrap();
    assert!(
        list.remotes
            .iter()
            .flat_map(|g| &g.branches)
            .all(|b| b.name != "feature")
    );
}

#[test]
fn delete_remote_branches_inner_maps_unknown_remote() {
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    let err = delete_remote_branches_inner(
        &reg,
        id,
        "nope",
        &["feature".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::RemoteNotFound);
}

#[test]
fn delete_remote_branches_inner_maps_unknown_remote_branch() {
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    let err = delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["nope".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchNotFound);
}

#[test]
fn delete_remote_branches_inner_maps_push_rejection_to_network_failed() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, _p, bare, reg, id) = remote_fixture();
    Repository::open_bare(&bare)
        .unwrap()
        .find_branch("feature", BranchType::Local)
        .unwrap()
        .delete()
        .unwrap();
    let err = delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["feature".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::NetworkFailed);
    assert_eq!(err.network.unwrap().verb, "push");
    assert!(!err.message.is_empty());
}

/// The session lock must not be held while the push runs: a `pre-receive`
/// hook in the bare remote blocks until the test has listed branches on the
/// same repo. If the lock were held the listing would wait for the push, the
/// hook would hit its own timeout and reject the push, and the result below
/// would be an error instead of `Ok`.
#[cfg(unix)]
#[test]
fn delete_remote_branches_inner_does_not_hold_the_session_lock_during_the_push() {
    use std::time::{Duration, Instant};

    if !common::git_available() {
        return;
    }
    let (_d, _b, _p, bare, reg, id) = remote_fixture();
    let markers = tempfile::tempdir().unwrap();
    let started = markers.path().join("started");
    let release = markers.path().join("release");

    let hooks = bare.join("hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    Repository::open_bare(&bare)
        .unwrap()
        .config()
        .unwrap()
        .set_str("core.hooksPath", hooks.to_str().unwrap())
        .unwrap();
    let script = format!(
        "#!/bin/sh\ntouch '{}'\ni=0\nwhile [ ! -f '{}' ]; do\n  i=$((i+1))\n  [ $i -gt 200 ] && exit 1\n  sleep 0.05\ndone\nexit 0\n",
        started.display(),
        release.display()
    );
    let hook = hooks.join("pre-receive");
    std::fs::write(&hook, script).unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let result = std::thread::scope(|scope| {
        let push = scope.spawn(|| {
            delete_remote_branches_inner(
                &reg,
                id,
                "origin",
                &["feature".into()],
                NetworkAuth::Accounts(common::empty_store()),
            )
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        while !started.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        // Blocks forever-ish (until the hook times out) if the lock is held.
        let _ = list_branches_inner(&reg, id);
        std::fs::write(&release, "go").unwrap();
        push.join().unwrap()
    });
    assert!(result.is_ok(), "push result: {result:?}");
}

// --- unknown repo id: every command maps to unknownRepo ---

#[test]
fn list_branches_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = list_branches_inner(&reg, MISSING_ID).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

#[test]
fn create_branch_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = create_branch_inner(&reg, MISSING_ID, "x", None, false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

#[test]
fn rename_branch_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = rename_branch_inner(&reg, MISSING_ID, "a", "b").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

#[test]
fn checkout_branch_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = checkout_branch_inner(&reg, MISSING_ID, "a").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

#[test]
fn checkout_remote_branch_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = checkout_remote_branch_inner(&reg, MISSING_ID, "origin", "a").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

#[test]
fn delete_branches_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = delete_branches_inner(&reg, MISSING_ID, &["a".into()], false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

#[test]
fn delete_remote_branches_inner_maps_unknown_repo() {
    let reg = RepoRegistry::default();
    let err = delete_remote_branches_inner(
        &reg,
        MISSING_ID,
        "origin",
        &["a".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnknownRepo);
}

// --- GR-7 cycle 1 coverage ---

#[test]
fn create_branch_inner_maps_an_unexpected_libgit2_error_to_git() {
    let (_d, path, reg, id, _head) = open_fixture();
    let err = create_branch_inner(&reg, id, "topic", Some("HEAD^{tree}"), false).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::Git);
    assert!(!local_exists(&path, "topic"));
}

#[test]
fn create_branch_inner_without_checkout_does_not_need_the_git_cli() {
    // Plain creation stays on git2: it must work with no git on PATH at all.
    let (_d, path, reg, id, head) = open_fixture();
    let branch = create_branch_inner(&reg, id, "topic", None, false).unwrap();
    assert!(!branch.branch.is_head);
    assert_eq!(common::head_branch_name(&path), head);
}

#[test]
fn create_branch_inner_with_checkout_maps_unborn_head() {
    let dir = tempfile::tempdir().unwrap();
    common::init_repo(dir.path());
    let reg = RepoRegistry::default();
    let id = reg.register(RepoSession::open(dir.path()).expect("open"));
    let err = create_branch_inner(&reg, id, "topic", None, true).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::UnbornHead);
}

#[test]
fn rename_branch_inner_renames_the_current_branch_and_head_follows() {
    let (_d, path, reg, id, head) = open_fixture();
    rename_branch_inner(&reg, id, &head, "renamed").unwrap();
    assert_eq!(common::head_branch_name(&path), "renamed");
    assert!(!local_exists(&path, &head));
}

#[test]
fn rename_branch_inner_maps_an_invalid_new_name() {
    let (_d, path, reg, id, head) = open_fixture();
    let err = rename_branch_inner(&reg, id, &head, "bad name").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::InvalidBranchName);
    assert!(local_exists(&path, &head));
}

#[test]
fn checkout_branch_inner_maps_a_leading_dash_name_to_invalid_branch_name() {
    let (_d, _p, reg, id, _head) = open_fixture();
    let err = checkout_branch_inner(&reg, id, "--detach").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::InvalidBranchName);
}

#[test]
fn checkout_remote_branch_inner_maps_unknown_remote_branch() {
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    let err = checkout_remote_branch_inner(&reg, id, "origin", "ghost").unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchNotFound);
}

#[test]
fn checkout_remote_branch_inner_switches_to_an_existing_local_branch() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, path, _bare, reg, id) = remote_fixture();
    // `feature` still exists locally from the fixture.
    checkout_remote_branch_inner(&reg, id, "origin", "feature").unwrap();
    assert_eq!(common::head_branch_name(&path), "feature");
}

#[test]
fn checkout_remote_branch_inner_auto_stashes_a_tracked_collision() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, path, _bare, reg, id) = remote_fixture();
    Repository::open(&path)
        .unwrap()
        .find_branch("feature", BranchType::Local)
        .unwrap()
        .delete()
        .unwrap();
    // HEAD moves on, so switching to `feature` must rewrite README.md, which
    // has an uncommitted edit.
    common::commit_file(&path, "README.md", "# v2\n", "v2");
    std::fs::write(path.join("README.md"), "# dirty\n").unwrap();
    let out = checkout_remote_branch_inner(&reg, id, "origin", "feature").unwrap();
    assert_eq!(out.auto_stash.as_ref().map(|s| s.files), Some(1));
    assert_eq!(common::head_branch_name(&path), "feature");
}

#[test]
fn delete_remote_branches_inner_maps_an_invalid_name() {
    let (_d, _b, _p, _bare, reg, id) = remote_fixture();
    let err = delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["--all".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::InvalidBranchName);
}

#[test]
fn delete_remote_branches_inner_keeps_the_local_branch_of_the_same_name() {
    if !common::git_available() {
        return;
    }
    let (_d, _b, path, bare, reg, id) = remote_fixture();
    delete_remote_branches_inner(
        &reg,
        id,
        "origin",
        &["feature".into()],
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap();
    assert!(local_exists(&path, "feature"));
    assert!(
        Repository::open_bare(&bare)
            .unwrap()
            .find_branch("feature", BranchType::Local)
            .is_err()
    );
}

#[test]
fn remote_branch_commands_reject_a_remote_whose_name_starts_with_a_dash() {
    let (_d, _b, path, bare, reg, id) = remote_fixture();
    let head = common::head_branch_name(&path);
    Repository::open(&path)
        .unwrap()
        .remote("-x", bare.to_str().unwrap())
        .unwrap();
    {
        let repo = Repository::open(&path).unwrap();
        let mut remote = repo.find_remote("-x").unwrap();
        remote
            .fetch(&["+refs/heads/*:refs/remotes/-x/*"], None, None)
            .unwrap();
    }
    let err = delete_remote_branches_inner(
        &reg,
        id,
        "-x",
        std::slice::from_ref(&head),
        NetworkAuth::Accounts(common::empty_store()),
    )
    .unwrap_err();
    assert_eq!(err.kind, AppErrorKind::RemoteNotFound);
    let err = checkout_remote_branch_inner(&reg, id, "-x", &head).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::RemoteNotFound);
}

// --- set_branch_upstream_inner ---

/// `open_fixture()` plus a fetched bare `origin` holding the head branch.
fn upstream_fixture() -> (TempDir, TempDir, PathBuf, RepoRegistry, RepoId, String) {
    let (dir, path, reg, id, head) = open_fixture();
    let (bare_dir, bare) = common::temp_bare_clone(&path);
    common::add_remote_and_fetch(&path, &bare);
    (dir, bare_dir, path, reg, id, head)
}

#[test]
fn set_branch_upstream_inner_sets_then_clears_the_upstream() {
    let (_d, _b, _p, reg, id, head) = upstream_fixture();
    let upstream = format!("origin/{head}");
    set_branch_upstream_inner(&reg, id, &head, Some(&upstream)).unwrap();
    let list = list_branches_inner(&reg, id).unwrap();
    let branch = list.local.iter().find(|b| b.name == head).unwrap();
    assert_eq!(
        branch.tracking.as_ref().map(|t| t.upstream.clone()),
        Some(upstream)
    );
    set_branch_upstream_inner(&reg, id, &head, None).unwrap();
    let list = list_branches_inner(&reg, id).unwrap();
    let branch = list.local.iter().find(|b| b.name == head).unwrap();
    assert_eq!(branch.tracking, None);
}

#[test]
fn set_branch_upstream_inner_maps_unknown_remote_branch() {
    let (_d, _b, _p, reg, id, head) = upstream_fixture();
    let err = set_branch_upstream_inner(&reg, id, &head, Some("origin/nope")).unwrap_err();
    assert_eq!(err.kind, AppErrorKind::BranchNotFound);
}
