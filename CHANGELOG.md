# Changelog

Release notes for Git Real, newest first. Each `## X.Y.Z` section is the body of the GitHub release with the same tag; the Release workflow refuses a tag whose section is missing or empty. Keep each paragraph and bullet on one line: GitHub renders a newline inside a release body as a line break.

## 0.3.2

- **Discard all**: the Unstaged header has a Discard all… button beside Stage all. After a confirmation it restores every unstaged file and deletes untracked ones; staged changes and conflicts are left alone.

## 0.3.1

- **Create tag from a branch**: right-click a local or remote branch and choose Create tag here… to tag its latest commit. The item is hidden while several branches are selected.

## 0.3.0

Find in diff, multi-select branches, automatic fetch and auto-stash on checkout, with notices moved into toasts and a round of conflict, layout and Windows fixes.

- **Find in diff**: Ctrl/Cmd+F in the diff pane opens a find bar with a hit counter, previous/next, whole-word and match-case toggles; it searches every line of the diff, both sides in split view; a selection on one line seeds the query.
- **Word highlighting**: two changed words with a single space between them are highlighted as one change, space included, instead of two.
- **Multi-select branches**: click, Ctrl/Cmd-click and Shift-click select rows in Local and Remote; right-click a selected row and Delete acts on the whole selection with one confirmation. Local deletes run as one operation (unmerged ones are offered a single force-delete), remote deletes as one push with at most one sign-in.
- **Auto-stash on checkout**: checking out a branch, commit or pull request while edited files would be overwritten no longer fails; the edits are stashed, the switch runs, and the stash is popped on the new branch, with a toast saying how many files came along. If the pop conflicts or fails, the stash is kept and the toast says so. Untracked-file collisions still show git's error.
- **Auto-fetch**: the focused repo is fetched automatically on open, tab switch, checkout, window focus and every 5 minutes (Settings → Fetch). A failure shows one error toast with a Fetch button that dismisses after 12 s and stays in Messages; the automatic path never asks for credentials.
- **Left-column toasts**: notices from Branches, Tags, Stashes and Worktrees are toasts; nothing is rendered inline in the left column any more. All toasts dismiss on their own (errors after 12 s) and are held while hovered or focused.
- **Toast details**: a toast that carries git's output has a Details link that opens a dialog with the full text and a Copy button.
- **Messages**: a bell button left of Settings opens the session's message history, newest first, with an unread dot when an error arrives.
- **Tag folders**: tags are grouped into collapsible folders by their slash path, every folder open by default, the same as branches.
- **Fixed**: a left-column section's header stays in place while its list scrolls beneath it.
- **Change ruler**: a strip beside the diff's scrollbar marks every change block (green added, red removed, amber modified) across the diff; click a mark to jump to it.
- **Modify/delete conflicts**: a file deleted on one side and modified on the other opens with a notice saying which side did what and two buttons, Keep file and Delete file, instead of an empty "All conflicts resolved" editor. Rename/delete conflicts get the same view.
- **Left-column resizing**: a section dragged to a height stays there instead of handing most of the drag back to another remembered section; a remembered height no longer clips a neighbour to show blank space; any open section can be pulled open past its content.
- **Fixed**: dragging the diff's scrollbar thumb on Windows scrolls as far as the thumb is moved; the scroll range no longer shifts under the drag.
- **Fixed (Windows)**: drag and drop works: reordering repository tabs, dragging a branch onto another to merge, and reordering interactive-rebase steps.
- **Fixed**: linked worktrees no longer appear in the Recent repositories list, and ones already stored are removed.
- **Fixed**: a word highlight that crosses a syntax-colour boundary is drawn as one block instead of notched pieces.
- **Fixed**: checking out a branch by double-click, Enter or from its menu clears the row selection, so the new current branch shows the checked-out highlight instead of the selection colour.

## 0.2.0

Layout and workflow improvements across the left column, the Changes panel and the diff pane, plus Windows and corporate-network fixes.

- **Whole-file diff**: the diff pane shows the entire file with changes in place, with previous and next change buttons (F7 / Shift+F7) (GR-51).
- **Right-click staging**: stage, unstage and revert the line under the pointer or the highlighted text, down to the word (GR-52).
- **Changes panel**: Unstaged sits above Staged and both panes are always visible, separated by a draggable divider whose position is remembered (GR-50).
- **Left column**: branches are split into Local and Remote sections, one filter box covers branches, stashes, worktrees, pull requests and issues, and section headers carry an accent-tinted band (GR-57, GR-58).
- **Branch folders**: Local and Remote branches are grouped into collapsible folders by their slash path, every folder open by default (GR-54).
- **Set upstream**: a Set upstream… item in the branch context menu picks the remote branch a local branch tracks, or clears a gone upstream (GR-45).
- **Repository tabs**: drag a tab to reorder the open repositories (GR-43).
- **Tracking badge**: the ahead/behind badge shows only non-zero counts and an in-sync branch shows a clean row (GR-44).
- **Keyboard shortcuts dialog**: the Keyboard shortcuts dialog (Ctrl+/ or ⌘/) is now where shortcuts are changed, and the Settings dialog no longer lists them (GR-56).
- **Removed**: hunk headers and line-number selection in the diff pane.
- **Fixed**: right-click no longer opens the browser's own menu, whose Reload item closed every repository (GR-53).
- **Fixed**: Close on commit details, stash details and the error panel also closes the diff that was opened from them (GR-47).
- **Fixed**: hosting accounts (GitHub, GitLab, Bitbucket, Azure DevOps) verify TLS against the operating system's certificate store, so they work behind TLS-inspecting corporate proxies.
- **Fixed**: a very long branch list no longer scrolls the whole window; section header labels and buttons are vertically centred.
- **Fixed (Windows)**: git and ssh run without flashing a console window, ssh never waits on a hidden prompt, and whole-file diffs no longer fail on xdiff's hunk-merge distance (GR-48, GR-55).

## 0.1.0

The first release of Git Real, a free, lightweight desktop Git client for Linux, Windows and macOS.

- **Repositories**: open, clone and initialize repositories, with a recent list.
- **Working tree**: stage, unstage and discard changes by file, hunk or line, with a syntax-highlighted diff viewer.
- **Commits**: subject and body, amend, and issue links from the message editor.
- **Branches**: create, check out, rename and delete branches; track upstreams.
- **History**: a commit graph with lanes, merges and ref labels; commit detail with per-file diffs; file history and blame.
- **Merge and rebase**: merge, rebase and interactive rebase with an inline conflict editor and drag-to-merge.
- **Stashes and tags**: create, apply, pop and drop stashes; create and delete tags.
- **Remotes**: fetch, pull and push over SSH and HTTPS with credential prompts; manage remotes.
- **Hosting**: GitHub, GitLab, Bitbucket and Azure DevOps accounts with tokens in the OS keychain; list, check out and create pull requests; browse issues and work items; insert issue references while committing.

Downloads: `.deb`, `.rpm` and AppImage for Linux, an NSIS setup `.exe` and an MSI for Windows, and a universal `.dmg` for macOS. The installers are not yet signed with a Developer ID or Authenticode certificate, so Windows SmartScreen and macOS Gatekeeper stop the first launch until you allow it; the [README's Install section](https://github.com/harmonizationllc/git-real#install) explains each step. Linux (Wayland, COSMIC) is the first-class platform.
