import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { PromptDialog } from "../../components/PromptDialog";
import { deleteRemoteBranches } from "../../lib/ipc";
import type {
  AppError,
  BranchDeleteOutcome,
  BranchList,
  HeadState,
  LocalBranch,
  RemoteBranch,
  RepoId,
  WorktreeBranch,
} from "../../lib/ipc";
import { useListSelection } from "../../lib/selection/useListSelection";
import { useSettings } from "../../lib/store/settings";
import { useRepoTabs } from "../../lib/store/repoTabs";
import { useShell } from "../../lib/store/shell";
import { useWorkspace } from "../../lib/store/workspace";
import { AddWorktreeDialog } from "../linkedWorktrees/AddWorktreeDialog";
import { folderName } from "../linkedWorktrees/worktreePath";
import { IN_PROGRESS_TITLE, headName } from "../merge/operationCopy";
import { RebaseDialog } from "../merge/rebase/RebaseDialog";
import { useCanFastForward } from "../merge/useCanFastForward";
import { useIntegrationActions, type IntegrationRequest } from "../merge/useIntegrationActions";
import { useOperationState } from "../merge/useOperationState";
import { CredentialDialog } from "../remotes/CredentialDialog";
import type { MessageAction } from "../remotes/networkMessage";
import { removeRemoteCopy } from "../remotes/remoteCopy";
import type { RemotesTarget } from "../remotes/remotesTarget";
import { toastError } from "../remotes/toastError";
import { useLoadFailureToast } from "../remotes/useLoadFailureToast";
import { useNetworkAction } from "../remotes/useNetworkAction";
import { useRemoteActions } from "../remotes/useRemoteActions";
import { useOpenRepo } from "../repo/useOpenRepo";
import { CreateTagDialog } from "../tags/CreateTagDialog";
import { BranchRow, branchId, type BranchDrag, type BranchTarget } from "./BranchRow";
import styles from "./BranchesPanel.module.css";
import { batchTargets, deletableLocal, keyOf } from "./batchTargets";
import { filterBranches, isFiltering } from "./branchFilter";
import {
  deleteMenuLabel,
  failedDeleteToast,
  forceDeleteCopy,
  localDeleteCopy,
  remoteDeleteCopy,
  remoteDeleteMenuLabel,
} from "./deleteCopy";
import { buildBranchTree, visibleBranchKeys, type BranchNode } from "./branchTree";
import { useCollapsedFolders } from "./BranchTreeItems";
import { useBranchActions } from "./useBranchActions";
import { useBranches } from "./useBranches";
import { UpstreamDialog } from "./UpstreamDialog";

export interface BranchesProviderProps {
  repoId: RepoId;
  /** Opens the remotes dialog; without it a remote heading's Edit remote… is disabled. */
  onOpenRemotes?(target: RemotesTarget): void;
  /** Opens the create pull request dialog from the current branch; null or absent hides it. */
  onCreatePullRequest?: (() => void) | null;
  children: ReactNode;
}

/** What the Local and Remote sections read from the shared branch state. */
export interface BranchesContextValue {
  /** The unfiltered list; undefined while loading or after a list error. */
  branches: BranchList | undefined;
  /** The list narrowed by the column filter; the list itself while not filtering. */
  shown: BranchList | undefined;
  filtering: boolean;
  /** True while the list is loading (no list and no list error). */
  loading: boolean;
  /** True when there is no list because it failed to load; the provider toasts it with Retry. */
  loadFailed: boolean;
  pending: boolean;
  /** The Local section's root: the focus fallback of every dialog and menu. */
  rootRef: RefObject<HTMLElement | null>;
  /** The Local tree of `shown`. */
  localTree: BranchNode<LocalBranch>[];
  /** One tree per remote group of `shown`, index-aligned with `shown.remotes`. */
  remoteTrees: BranchNode<RemoteBranch>[][];
  localFolders: FolderState;
  remoteFolders: FolderState;
  /** Escape clears the row selection; the event is only prevented when something was selected. */
  onSectionKeyDown(e: KeyboardEvent<HTMLElement>): void;
  row(target: BranchTarget, key: string, current: boolean): ReactNode;
  openNewBranch(): void;
  openHeadingMenu(remote: string, x: number, y: number): void;
}

/** A section's collapsed folder keys and the toggle for one of them. */
export interface FolderState {
  collapsed: ReadonlySet<string>;
  toggle(key: string): void;
}

const BranchesContext = createContext<BranchesContextValue | null>(null);

/** The shared branch state; only a descendant of BranchesProvider may call it. */
export function useBranchesContext(): BranchesContextValue {
  const value = useContext(BranchesContext);
  if (value === null) throw new Error("useBranchesContext needs a BranchesProvider");
  return value;
}

interface MenuState {
  x: number;
  y: number;
  target: BranchTarget;
  /** Opened by a drop on the current branch: the integration items alone. */
  dropMenu?: boolean;
}

/** The context menu of a remote group's heading. */
interface HeadingMenuState {
  x: number;
  y: number;
  remote: string;
}

type Dialog =
  | { kind: "create"; title: string; startPoint: string | null; checkout: boolean }
  | { kind: "rename"; name: string }
  | { kind: "upstream"; name: string; current: string | null }
  | { kind: "deleteLocal"; names: string[] }
  | { kind: "forceDelete"; names: string[] }
  | { kind: "deleteRemote"; remote: string; names: string[] }
  | { kind: "removeRemote"; name: string }
  | { kind: "rebase"; base: string }
  | { kind: "worktree"; initial: WorktreeBranch }
  | { kind: "createTag"; oid: string };

type CreateDialog = Extract<Dialog, { kind: "create" }>;

const createDialog = (title: string, startPoint: string | null): CreateDialog => ({
  kind: "create",
  title,
  startPoint,
  checkout: true,
});

/** A forced delete cannot be unmerged, so a `notMerged` outcome there is reported as a failure. */
const unmergedAsFailed = (outcomes: BranchDeleteOutcome[]): BranchDeleteOutcome[] =>
  outcomes.map((o) =>
    o.status.kind === "notMerged"
      ? {
          name: o.name,
          status: {
            kind: "failed",
            error: { kind: "branchNotMerged", message: `${o.name} is not fully merged` },
          },
        }
      : o,
  );

/** Every remote-tracking short name (`origin/main`), in the list's remote then branch order. */
const remoteBranchNames = (list: BranchList | undefined): string[] =>
  list?.remotes.flatMap((g) => g.branches.map((b) => `${g.remote}/${b.name}`)) ?? [];

/**
 * The branch state shared by the Local and Remote sections (spec: Local and Remote sections): the
 * list query, actions, drag-to-merge, both context menus and every dialog. It renders its host
 * block (menus and dialogs) once, then its children. Each failure is a toast raised by the call
 * site that ran the action, so none hides inside a collapsed section; a dialog with an error slot
 * shows its own failure instead.
 */
export function BranchesProvider({
  repoId,
  onOpenRemotes,
  onCreatePullRequest,
  children,
}: BranchesProviderProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  const { branches, error: listError, refetch } = useBranches(repoId);
  const actions = useBranchActions(repoId);
  const { state } = useOperationState(repoId);
  const integration = useIntegrationActions(repoId);
  const network = useNetworkAction(repoId);
  const remoteActions = useRemoteActions(repoId);
  const pending =
    actions.pending || integration.pending || network.pending || remoteActions.pending;
  const opener = useOpenRepo();
  const query = useWorkspace((s) => s.refsFilter[repoId] ?? "");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // Drag-to-merge: the branch being dragged, and how deep the pointer is inside the current
  // branch's row (dragenter and dragleave also fire for its children).
  const [dragging, setDragging] = useState<BranchTarget | null>(null);
  const [overDepth, setOverDepth] = useState(0);
  const [headingMenu, setHeadingMenu] = useState<HeadingMenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeHeadingMenu = useCallback(() => setHeadingMenu(null), []);
  const menuBranch =
    menu === null || (menu.target.kind === "local" && menu.target.branch.isHead)
      ? null
      : branchId(menu.target);
  const ff = useCanFastForward(repoId, menuBranch);

  const loadFailed = useLoadFailureToast("branches", branches !== undefined, listError, refetch);

  const shown = useMemo(() => branches && filterBranches(branches, query), [branches, query]);
  const filtering = isFiltering(query);
  const localTree = useMemo(() => buildBranchTree(shown?.local ?? []), [shown]);
  const remoteTrees = useMemo(
    () => shown?.remotes.map((g) => buildBranchTree(g.branches)) ?? [],
    [shown],
  );
  const localFolders = useCollapsedFolders();
  const remoteFolders = useCollapsedFolders();
  const localCollapsed = useSettings((s) => s.settings.layout.localCollapsed);
  const remoteCollapsed = useSettings((s) => s.settings.layout.remoteCollapsed);
  // Rows of a collapsed section or folder are not on screen, so they cannot be selected or ranged over.
  const orderedKeys = useMemo(() => {
    const keys: string[] = [];
    if (filtering || !localCollapsed) {
      keys.push(
        ...visibleBranchKeys(localTree, localFolders.collapsed, "", (b) => `local:${b.name}`),
      );
    }
    if (filtering || !remoteCollapsed) {
      shown?.remotes.forEach((g, i) => {
        keys.push(
          ...visibleBranchKeys(
            remoteTrees[i],
            remoteFolders.collapsed,
            `${g.remote}:`,
            (b) => `${g.remote}/${b.name}`,
          ),
        );
      });
    }
    return keys;
  }, [
    filtering,
    localCollapsed,
    remoteCollapsed,
    localTree,
    remoteTrees,
    shown,
    localFolders.collapsed,
    remoteFolders.collapsed,
  ]);
  const selection = useListSelection(orderedKeys);

  /**
   * Runs a network failure's suggested action. The toast outlives this pane (only the active
   * tab's pane is mounted), so the repo's tab is brought forward first; pull and fetch then run
   * only if that tab's pane has published its actions, and the remotes dialog opens only when
   * the repo is the active one. `remote` is the remote the failure names, when known.
   */
  const onAction = (kind: MessageAction, remote?: string) => {
    useRepoTabs.getState().activate(repoId);
    const actions = useShell.getState().repoActions;
    const own = actions?.repoId === repoId ? actions : undefined;
    switch (kind) {
      case "pull":
        own?.pull();
        break;
      case "fetch":
        own?.fetch();
        break;
      case "editRemote":
        if (useRepoTabs.getState().activeId !== repoId) break;
        onOpenRemotes?.(remote === undefined ? { mode: "list" } : { mode: "edit", name: remote });
        break;
      case "addRemote":
        if (useRepoTabs.getState().activeId !== repoId) break;
        onOpenRemotes?.({ mode: "add" });
        break;
    }
  };

  /** Toasts an action's resolved failure; null (success) shows nothing. */
  const report = (error: AppError | null, remote?: string) => {
    if (error !== null) toastError(error, { onAction: (kind) => onAction(kind, remote) });
  };

  const runIntegration = (req: IntegrationRequest) => {
    void integration.run(req).then(report);
  };

  // Every dialog opens clean: an earlier failure must not reappear in its error slot.
  const openDialog = (d: Dialog) => {
    actions.clearError();
    setDialog(d);
  };

  const closeDialog = () => {
    setDialog(null);
    actions.clearError();
  };

  const activate = (t: BranchTarget) => {
    if (pending) return;
    if (t.kind === "local" && t.branch.isHead) return;
    // Clear first so the new current branch shows its checked-out tint, not the selection colour.
    selection.clear();
    if (t.kind === "local") {
      void actions.run({ action: "checkout", name: t.branch.name }).then(report);
    } else {
      const { remote, name } = t.branch;
      void actions.run({ action: "checkoutRemote", remote, name }).then(report);
    }
  };

  const confirmCreate = async (d: CreateDialog, name: string) => {
    const err = await actions.run({
      action: "create",
      name,
      startPoint: d.startPoint,
      checkout: d.checkout,
    });
    if (err === null) closeDialog();
  };

  const confirmRename = async (oldName: string, newName: string) => {
    const err = await actions.run({ action: "rename", oldName, newName });
    if (err === null) closeDialog();
  };

  const confirmUpstream = async (name: string, upstream: string | null) => {
    const err = await actions.run({ action: "setUpstream", name, upstream });
    if (err === null) closeDialog();
  };

  /** Toasts the branches a delete outcome list says failed; returns the names git called unmerged. */
  const settleDelete = (outcomes: BranchDeleteOutcome[]): string[] => {
    const failed: { name: string; error: AppError }[] = [];
    const unmerged: string[] = [];
    for (const o of outcomes) {
      if (o.status.kind === "failed") failed.push({ name: o.name, error: o.status.error });
      else if (o.status.kind === "notMerged") unmerged.push(o.name);
    }
    if (failed.length > 0) report(failedDeleteToast(failed));
    return unmerged;
  };

  // A confirm dialog has no error slot: other than the force-delete hand-off, a failure closes
  // the dialog and toasts.
  const confirmDeleteLocal = async (names: string[]) => {
    const result = await actions.deleteBranches(names, false);
    if (!Array.isArray(result)) {
      setDialog(null);
      report(result);
      return;
    }
    const unmerged = settleDelete(result);
    if (unmerged.length > 0) {
      actions.clearError();
      setDialog({ kind: "forceDelete", names: unmerged });
    } else {
      setDialog(null);
    }
  };

  // A forced delete cannot be unmerged, so any such outcome is only reported as a failure.
  const confirmForceDelete = async (names: string[]) => {
    const result = await actions.deleteBranches(names, true);
    setDialog(null);
    if (!Array.isArray(result)) {
      report(result);
      return;
    }
    settleDelete(unmergedAsFailed(result));
  };

  // Through the network gate: the confirm stays open (pending) during a sign-in and its retry.
  const confirmDeleteRemote = async (remote: string, names: string[]) => {
    const result = await network.run((c) => deleteRemoteBranches(repoId, remote, names, c));
    setDialog(null);
    if (result.status === "failed") report(result.error, remote);
  };

  const confirmRemoveRemote = async (name: string) => {
    const error = await remoteActions.remove(name);
    setDialog(null);
    report(error);
  };

  const headingItems = (remote: string): MenuItem[] => [
    {
      id: "editRemote",
      label: "Edit remote…",
      disabled: onOpenRemotes === undefined,
      // A disabled item cannot be selected, so onOpenRemotes is set here.
      onSelect: () => (onOpenRemotes as (t: RemotesTarget) => void)({ mode: "edit", name: remote }),
    },
    {
      id: "removeRemote",
      label: "Remove remote…",
      danger: true,
      disabled: pending,
      onSelect: () => openDialog({ kind: "removeRemote", name: remote }),
    },
  ];

  /** Why the current branch cannot integrate another one right now, if it cannot. */
  const integrationGate = (head: HeadState): string | undefined =>
    state?.kind !== "none"
      ? IN_PROGRESS_TITLE
      : head.kind !== "branch"
        ? "Check out a branch first"
        : undefined;

  /** Merge, fast-forward and rebase of the current branch with the row's branch. */
  const integrationItems = (target: BranchTarget, head: HeadState): MenuItem[] => {
    const b = branchId(target);
    const cur = headName(head);
    const gateTitle = integrationGate(head);
    const ffTitle = ff.isLoading
      ? "Checking…"
      : ff.check === "upToDate"
        ? "Already up to date"
        : ff.check === "diverged"
          ? `${cur} and ${b} have diverged`
          : undefined;
    const fastForwardTitle = gateTitle ?? ffTitle;
    return [
      {
        id: "merge",
        label: `Merge ${b} into ${cur}`,
        disabled: pending || gateTitle !== undefined,
        title: gateTitle,
        onSelect: () => runIntegration({ action: "merge", branch: b }),
      },
      {
        id: "fastForward",
        label: `Fast-forward ${cur} to ${b}`,
        disabled: pending || fastForwardTitle !== undefined,
        title: fastForwardTitle,
        onSelect: () => runIntegration({ action: "fastForward", branch: b }),
      },
      {
        id: "rebase",
        label: `Rebase ${cur} onto ${b}`,
        disabled: pending || gateTitle !== undefined,
        title: gateTitle,
        onSelect: () => runIntegration({ action: "rebase", onto: b }),
      },
    ];
  };

  /** The integration items plus the interactive rebase onto the row's branch. */
  const rebaseItems = (target: BranchTarget, head: HeadState): MenuItem[] => {
    const b = branchId(target);
    const gateTitle = integrationGate(head);
    return [
      ...integrationItems(target, head),
      {
        id: "rebaseInteractive",
        label: `Rebase ${headName(head)} onto ${b} interactively…`,
        disabled: pending || gateTitle !== undefined,
        title: gateTitle,
        onSelect: () => openDialog({ kind: "rebase", base: b }),
      },
    ];
  };

  /** `list` is unfiltered, so a filtered-out twin still counts as existing. */
  const menuItems = ({ target, dropMenu }: MenuState, list: BranchList): MenuItem[] => {
    if (dropMenu) return integrationItems(target, list.head);
    // A remote row acts on its local twin when one exists, so the twin's worktree locks it too.
    const twin =
      target.kind === "remote" ? list.local.find((b) => b.name === target.branch.name) : undefined;
    const elsewhere = target.kind === "local" ? target.branch.worktree : (twin?.worktree ?? null);
    const lockedTitle =
      elsewhere === null ? undefined : `Checked out in worktree ${folderName(elsewhere)}`;
    // A tag targets one commit: with several rows selected, "here" would be ambiguous.
    const multi = selection.selected.size > 1 && selection.selected.has(keyOf(target));
    const createTag: MenuItem[] = multi
      ? []
      : [
          {
            id: "createTag",
            label: "Create tag here…",
            disabled: pending,
            onSelect: () => openDialog({ kind: "createTag", oid: target.branch.oid }),
          },
        ];
    const checkout: MenuItem = {
      id: "checkout",
      label: "Checkout",
      disabled: pending || elsewhere !== null,
      title: lockedTitle,
      onSelect: () => activate(target),
    };
    if (target.kind === "remote") {
      const { remote, name } = target.branch;
      const names = batchTargets(target, selection.selected, orderedKeys, list).map(
        (t) => t.branch.name,
      );
      const worktreeTitle = twin?.isHead ? "Already checked out in this worktree" : lockedTitle;
      return [
        {
          ...checkout,
          title:
            twin === undefined ? `Creates a local branch tracking ${remote}/${name}` : lockedTitle,
        },
        {
          id: "worktree",
          label: "Create worktree…",
          disabled: pending || worktreeTitle !== undefined,
          title: worktreeTitle,
          onSelect: () =>
            openDialog({
              kind: "worktree",
              initial:
                twin === undefined
                  ? { kind: "new", name, start: `${remote}/${name}` }
                  : { kind: "existing", name },
            }),
        },
        ...createTag,
        ...rebaseItems(target, list.head),
        {
          id: "deleteRemote",
          label: remoteDeleteMenuLabel(remote, names.length),
          danger: true,
          disabled: pending,
          onSelect: () => openDialog({ kind: "deleteRemote", remote, names }),
        },
      ];
    }
    const { name, isHead } = target.branch;
    const current = target.branch.tracking?.upstream ?? null;
    const noRemotes = remoteBranchNames(list).length === 0 && current === null;
    const deletable = deletableLocal(batchTargets(target, selection.selected, orderedKeys, list));
    return [
      { ...checkout, disabled: pending || isHead || elsewhere !== null },
      ...(isHead && onCreatePullRequest
        ? [{ id: "createPr", label: "Create pull request…", onSelect: onCreatePullRequest }]
        : []),
      ...(isHead ? [] : rebaseItems(target, list.head)),
      {
        id: "create",
        label: "Create branch here…",
        disabled: pending,
        onSelect: () => openDialog(createDialog(`New branch from ${name}`, name)),
      },
      ...createTag,
      {
        id: "worktree",
        label: "Create worktree…",
        disabled: pending || elsewhere !== null,
        title: lockedTitle,
        onSelect: () => openDialog({ kind: "worktree", initial: { kind: "existing", name } }),
      },
      {
        id: "rename",
        label: "Rename…",
        disabled: pending,
        onSelect: () => openDialog({ kind: "rename", name }),
      },
      {
        id: "setUpstream",
        label: "Set upstream…",
        disabled: pending || noRemotes,
        title: noRemotes ? "No remote branches to track" : undefined,
        onSelect: () => openDialog({ kind: "upstream", name, current }),
      },
      {
        id: "delete",
        label: deleteMenuLabel(deletable.length),
        danger: true,
        disabled: pending || deletable.length === 0,
        title: deletable.length === 0 ? lockedTitle : undefined,
        onSelect: () => openDialog({ kind: "deleteLocal", names: deletable.map((b) => b.name) }),
      },
    ];
  };

  const endDrag = () => {
    setDragging(null);
    setOverDepth(0);
  };

  /** Any other branch can be dragged onto the current one while the repository is idle. */
  const branchDrag = (target: BranchTarget, current: boolean, canDrag: boolean): BranchDrag => ({
    draggable: canDrag && !current,
    target: current && dragging !== null,
    over: current && overDepth > 0,
    onDragStart: () => setDragging(target),
    onDragEnd: endDrag,
    onDragEnter: () => setOverDepth((d) => d + 1),
    onDragLeave: () => setOverDepth((d) => Math.max(0, d - 1)),
    onDrop: (x, y) => {
      // The row reports a drop only while it is a target, which requires a dragged branch.
      setMenu({ x, y, target: dragging as BranchTarget, dropMenu: true });
      endDrag();
    },
  });

  const canDrag = state?.kind === "none" && branches?.head.kind === "branch" && !pending;
  const onSectionKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || selection.selected.size === 0) return;
    e.preventDefault();
    selection.clear();
  };

  const row = (target: BranchTarget, key: string, current: boolean) => (
    <BranchRow
      key={key}
      target={target}
      current={current}
      selected={selection.isSelected(key)}
      onClick={(m) => selection.click(key, { ctrl: m.ctrlKey || m.metaKey, shift: m.shiftKey })}
      drag={branchDrag(target, current, canDrag)}
      onActivate={() => activate(target)}
      onContextMenu={(x, y) => setMenu({ x, y, target })}
    />
  );

  const value: BranchesContextValue = {
    branches,
    shown,
    filtering,
    localTree,
    remoteTrees,
    localFolders,
    remoteFolders,
    onSectionKeyDown,
    loading: branches === undefined && listError === null,
    // A failed background refetch keeps the cached list; only a missing list shows the placeholder.
    loadFailed,
    pending,
    rootRef,
    row,
    openNewBranch: () => openDialog(createDialog("New branch", null)),
    openHeadingMenu: (remote, x, y) => setHeadingMenu({ x, y, remote }),
  };

  return (
    <BranchesContext.Provider value={value}>
      <div className={styles.host}>
        <ContextMenu
          open={menu !== null && branches !== undefined}
          x={menu?.x ?? 0}
          y={menu?.y ?? 0}
          items={menu === null || branches === undefined ? [] : menuItems(menu, branches)}
          onClose={closeMenu}
          fallbackFocus={rootRef}
        />
        <ContextMenu
          open={headingMenu !== null}
          x={headingMenu?.x ?? 0}
          y={headingMenu?.y ?? 0}
          items={headingMenu === null ? [] : headingItems(headingMenu.remote)}
          onClose={closeHeadingMenu}
          fallbackFocus={rootRef}
        />
        {dialog?.kind === "rebase" && (
          <RebaseDialog
            repoId={repoId}
            base={dialog.base}
            label={dialog.base}
            head={headName(branches?.head)}
            run={integration.run}
            pending={integration.pending}
            onClose={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "create" && (
          <PromptDialog
            open
            title={dialog.title}
            label="Name"
            confirmLabel="Create"
            checkbox={{
              label: "Switch to new branch",
              checked: dialog.checkout,
              onChange: (checkout) => setDialog({ ...dialog, checkout }),
            }}
            error={actions.error}
            pending={actions.pending}
            onConfirm={(name) => void confirmCreate(dialog, name)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "createTag" && (
          <CreateTagDialog
            repoId={repoId}
            oid={dialog.oid}
            open
            onClose={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "rename" && (
          <PromptDialog
            open
            title={`Rename ${dialog.name}`}
            label="New name"
            initialValue={dialog.name}
            confirmLabel="Rename"
            error={actions.error}
            pending={actions.pending}
            onConfirm={(newName) => void confirmRename(dialog.name, newName)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "upstream" && (
          <UpstreamDialog
            branch={dialog.name}
            current={dialog.current}
            candidates={remoteBranchNames(branches)}
            error={actions.error}
            pending={actions.pending}
            onConfirm={(upstream) => void confirmUpstream(dialog.name, upstream)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {/* One element per confirm kind, so the delete to force-delete hand-off remounts the body
            and focus lands on the new dialog's Cancel. */}
        {dialog?.kind === "deleteLocal" && (
          <ConfirmDialog
            key="deleteLocal"
            open
            {...localDeleteCopy(dialog.names)}
            danger
            pending={actions.pending}
            onConfirm={() => void confirmDeleteLocal(dialog.names)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "forceDelete" && (
          <ConfirmDialog
            key="forceDelete"
            open
            {...forceDeleteCopy(dialog.names)}
            danger
            pending={actions.pending}
            onConfirm={() => void confirmForceDelete(dialog.names)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "deleteRemote" && (
          <ConfirmDialog
            key="deleteRemote"
            open
            {...remoteDeleteCopy(dialog.remote, dialog.names)}
            danger
            pending={network.pending}
            onConfirm={() => void confirmDeleteRemote(dialog.remote, dialog.names)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "removeRemote" && (
          <ConfirmDialog
            key="removeRemote"
            open
            {...removeRemoteCopy(dialog.name)}
            confirmLabel="Remove"
            danger
            pending={remoteActions.pending}
            onConfirm={() => void confirmRemoveRemote(dialog.name)}
            onCancel={closeDialog}
            fallbackFocus={rootRef}
          />
        )}
        {dialog?.kind === "worktree" && (
          <AddWorktreeDialog
            repoId={repoId}
            open
            initial={dialog.initial}
            onClose={closeDialog}
            onAdded={(path) => void opener.open(path).then(report)}
            fallbackFocus={rootRef}
          />
        )}
        {/* Last, so a sign-in asked for during the remote delete paints above its confirm. */}
        <CredentialDialog prompt={network.prompt} fallbackFocus={rootRef} />
      </div>
      {children}
    </BranchesContext.Provider>
  );
}
