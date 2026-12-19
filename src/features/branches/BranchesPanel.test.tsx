import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addLinkedWorktree,
  checkoutBranch,
  checkoutRemoteBranch,
  createBranch,
  createTag,
  deleteBranches,
  deleteRemoteBranches,
  listBranches,
  listLinkedWorktrees,
  openRepo,
  rebasePlan,
  removeRemote,
  renameBranch,
  setBranchUpstream,
} from "../../lib/ipc";
import type {
  AppError,
  BranchList,
  FastForwardCheck,
  HeadState,
  LocalBranch,
  OpenedRepo,
  OperationState,
  RebaseCommit,
} from "../../lib/ipc";
import { useMessages } from "../../lib/store/messages";
import { useRepoTabs } from "../../lib/store/repoTabs";
import { useShell } from "../../lib/store/shell";
import type { RepoActions } from "../../lib/store/shell";
import { useToasts } from "../../lib/store/toasts";
import { useWorkspace } from "../../lib/store/workspace";
import { authError, networkError } from "../../test/remoteFixtures";
import { renderWithProviders } from "../../test/renderWithProviders";
import { linkedWorktree } from "../../test/worktreeFixtures";
import { shortOid } from "../graph/model/layout";
import { IN_PROGRESS_TITLE } from "../merge/operationCopy";
import { useCanFastForward } from "../merge/useCanFastForward";
import { useIntegrationActions } from "../merge/useIntegrationActions";
import type { UseIntegrationActions } from "../merge/useIntegrationActions";
import { useOperationState } from "../merge/useOperationState";
import { BranchesPanel } from "./BranchesPanel";

vi.mock("../merge/useOperationState", () => ({ useOperationState: vi.fn() }));
vi.mock("../merge/useIntegrationActions", () => ({ useIntegrationActions: vi.fn() }));
vi.mock("../merge/useCanFastForward", () => ({ useCanFastForward: vi.fn() }));

vi.mock(import("../../lib/ipc"), async (importOriginal) => ({
  ...(await importOriginal()),
  listBranches: vi.fn(),
  createBranch: vi.fn(),
  createTag: vi.fn(),
  renameBranch: vi.fn(),
  setBranchUpstream: vi.fn(),
  deleteBranches: vi.fn(),
  checkoutBranch: vi.fn(),
  checkoutRemoteBranch: vi.fn(),
  deleteRemoteBranches: vi.fn(),
  addLinkedWorktree: vi.fn(),
  listLinkedWorktrees: vi.fn(),
  openRepo: vi.fn(),
  rebasePlan: vi.fn(),
  removeRemote: vi.fn(),
}));

const oid = (c: string) => c.repeat(40);
const localBranch = (
  name: string,
  isHead = false,
  tracking: LocalBranch["tracking"] = null,
  worktree: LocalBranch["worktree"] = null,
): LocalBranch => ({
  name,
  oid: oid("a"),
  isHead,
  tracking,
  worktree,
});
const list = (over: Partial<BranchList> = {}): BranchList => ({
  head: { kind: "branch", name: "main" },
  local: [localBranch("main", true), localBranch("feature")],
  remotes: [
    {
      remote: "origin",
      branches: [
        { remote: "origin", name: "main", oid: oid("a") },
        { remote: "origin", name: "other", oid: oid("b") },
      ],
    },
  ],
  ...over,
});

const checkoutFailed: AppError = {
  kind: "checkoutFailed",
  message: "error: Your local changes would be overwritten",
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<undefined>((r) => {
    resolve = () => r(undefined);
  });
  return { promise, resolve };
}

const integrationRun = vi.fn<UseIntegrationActions["run"]>();
const integrationClear = vi.fn();

/** Drives the three merge hooks; defaults model a clean repository where fast-forward is possible. */
function provideMerge(
  opts: {
    state?: OperationState | undefined;
    check?: FastForwardCheck | undefined;
    checking?: boolean;
    pending?: boolean;
    error?: AppError | null;
  } = {},
) {
  const { check = "possible", checking = false } = opts;
  const state = "state" in opts ? opts.state : ({ kind: "none" } as const);
  vi.mocked(useOperationState).mockReturnValue({ state, error: null, refetch: vi.fn() });
  vi.mocked(useCanFastForward).mockReturnValue({ check, isLoading: checking });
  vi.mocked(useIntegrationActions).mockReturnValue({
    run: integrationRun,
    pending: opts.pending ?? false,
    error: opts.error ?? null,
    clearError: integrationClear,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  useWorkspace.setState({ refsFilter: {} });
  useToasts.setState({ toasts: [] });
  useMessages.setState({ messages: [], unread: false });
  useShell.setState({ repoActions: null });
  useRepoTabs.setState({
    tabs: [{ id: 1 }, { id: 2 }] as unknown as ReturnType<typeof useRepoTabs.getState>["tabs"],
    activeId: 1,
  });
  integrationRun.mockResolvedValue(null);
  provideMerge();
  vi.mocked(listBranches).mockResolvedValue(list());
  vi.mocked(createBranch).mockResolvedValue({ branch: localBranch("topic"), autoStash: null });
  vi.mocked(renameBranch).mockResolvedValue(undefined);
  vi.mocked(createTag).mockResolvedValue(undefined);
  vi.mocked(setBranchUpstream).mockResolvedValue(undefined);
  vi.mocked(deleteBranches).mockImplementation(async (_id, names) =>
    names.map((name) => ({ name, status: { kind: "deleted" } })),
  );
  vi.mocked(checkoutBranch).mockResolvedValue({ autoStash: null });
  vi.mocked(checkoutRemoteBranch).mockResolvedValue({ autoStash: null });
  vi.mocked(deleteRemoteBranches).mockResolvedValue(undefined);
  vi.mocked(rebasePlan).mockResolvedValue([]);
  vi.mocked(removeRemote).mockResolvedValue(undefined);
  vi.mocked(listLinkedWorktrees).mockResolvedValue([linkedWorktree()]);
  vi.mocked(addLinkedWorktree).mockResolvedValue(undefined);
  vi.mocked(openRepo).mockImplementation(async (path) => opened(path));
});

const opened = (path: string): OpenedRepo => ({
  id: 9,
  summary: { path, name: path.split("/").at(-1) as string, headBranch: "main", isBare: false },
});

async function renderPanel(data: BranchList = list()) {
  vi.mocked(listBranches).mockResolvedValue(data);
  const view = renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
  await screen.findByRole("region", { name: "Local branches" });
  await screen.findByRole("button", { name: "New branch…" });
  return view;
}

const localRow = (name: string) => screen.getByTitle(`refs/heads/${name}`);
const remoteRow = (remote: string, name: string) =>
  screen.getByTitle(`refs/remotes/${remote}/${name}`);
const rightClick = (el: HTMLElement) => fireEvent.contextMenu(el, { clientX: 40, clientY: 60 });
const itemLabels = () => screen.getAllByRole("menuitem").map((i) => i.textContent);
const menuItem = (name: string) => screen.getByRole("menuitem", { name });
const dialogNamed = (name: string) => screen.findByRole("dialog", { name });
const toasts = () => useToasts.getState().toasts;
/** Waits for exactly one toast and returns it. */
async function oneToast() {
  await waitFor(() => expect(toasts()).toHaveLength(1));
  return toasts()[0];
}

// Contract: groups, current marker and region.
describe("BranchesPanel rendering", () => {
  it("should render the Branches region", async () => {
    await renderPanel();
    expect(screen.getByRole("region", { name: "Local branches" })).toBeInTheDocument();
  });

  it("should render a Local section, a Remote section and a group per remote", async () => {
    await renderPanel();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Local (2)",
      "Remote (2)",
    ]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "origin",
    ]);
  });

  it("should list the local and remote branches", async () => {
    await renderPanel();
    expect(localRow("feature")).toBeInTheDocument();
    expect(remoteRow("origin", "other")).toBeInTheDocument();
  });

  it("should mark the HEAD branch as current", async () => {
    await renderPanel();
    expect(localRow("main")).toHaveAttribute("aria-current", "true");
  });

  it("should not mark other branches as current", async () => {
    await renderPanel();
    expect(localRow("feature")).not.toHaveAttribute("aria-current");
    expect(remoteRow("origin", "main")).not.toHaveAttribute("aria-current");
  });

  it("should request the branch list for the repo id", async () => {
    await renderPanel();
    expect(listBranches).toHaveBeenCalledWith(1);
  });

  it("should show No branches in an empty remote group", async () => {
    await renderPanel(list({ remotes: [{ remote: "origin", branches: [] }] }));
    expect(screen.getByText("No branches")).toBeInTheDocument();
  });

  it("should not be busy when idle", async () => {
    await renderPanel();
    expect(screen.getByRole("region", { name: "Local branches" })).not.toHaveAttribute("aria-busy");
  });
});

// Contract: the stored filter narrows rows and keeps empty groups; the input lives in RefsColumn.
describe("BranchesPanel filter", () => {
  const setFilter = (text: string) => act(() => useWorkspace.getState().setRefsFilter(1, text));

  it("should render no filter input of its own", async () => {
    await renderPanel();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("should filter by the stored filter text on mount", async () => {
    useWorkspace.getState().setRefsFilter(1, "feat");
    await renderPanel();
    expect(localRow("feature")).toBeInTheDocument();
    expect(screen.queryByTitle("refs/heads/main")).toBeNull();
  });

  it("should not read the filter text of another repo", async () => {
    useWorkspace.getState().setRefsFilter(2, "feat");
    await renderPanel();
    expect(localRow("main")).toBeInTheDocument();
  });

  it("should narrow the rows to the matches", async () => {
    await renderPanel();
    setFilter("oth");
    expect(remoteRow("origin", "other")).toBeInTheDocument();
    expect(screen.queryByTitle("refs/remotes/origin/main")).toBeNull();
    expect(screen.queryByTitle("refs/heads/main")).toBeNull();
  });

  it("should show No matches in a group with no matches", async () => {
    await renderPanel();
    setFilter("oth");
    const local = screen.getByRole("region", { name: "Local branches" });
    expect(within(local).getByText("No matches")).toBeInTheDocument();
  });

  it("should match remote branches by their remote prefix", async () => {
    await renderPanel();
    setFilter("origin/o");
    expect(remoteRow("origin", "other")).toBeInTheDocument();
    expect(screen.queryByTitle("refs/remotes/origin/main")).toBeNull();
  });

  it("should match case-insensitively", async () => {
    await renderPanel();
    setFilter("FEAT");
    expect(localRow("feature")).toBeInTheDocument();
  });

  it("should show every row again when the filter is cleared", async () => {
    await renderPanel();
    setFilter("oth");
    setFilter("");
    expect(localRow("main")).toBeInTheDocument();
  });

  it("should not refetch while filtering", async () => {
    await renderPanel();
    setFilter("oth");
    expect(listBranches).toHaveBeenCalledTimes(1);
  });
});

// Contract: double-click or Enter checks out; the current branch is ignored.
describe("BranchesPanel activation", () => {
  it("should check out a local branch on double-click", async () => {
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    expect(checkoutBranch).toHaveBeenCalledExactlyOnceWith(1, "feature");
  });

  it("should check out a local branch on Enter", async () => {
    const { user } = await renderPanel();
    localRow("feature").focus();
    await user.keyboard("{Enter}");
    expect(checkoutBranch).toHaveBeenCalledExactlyOnceWith(1, "feature");
  });

  it("should not check out the current branch on double-click", async () => {
    const { user } = await renderPanel();
    await user.dblClick(localRow("main"));
    expect(checkoutBranch).not.toHaveBeenCalled();
  });

  it("should not check out the current branch on Enter", async () => {
    const { user } = await renderPanel();
    localRow("main").focus();
    await user.keyboard("{Enter}");
    expect(checkoutBranch).not.toHaveBeenCalled();
  });

  it("should check out a remote branch on double-click", async () => {
    const { user } = await renderPanel();
    await user.dblClick(remoteRow("origin", "other"));
    expect(checkoutRemoteBranch).toHaveBeenCalledExactlyOnceWith(1, "origin", "other");
  });

  it("should not call checkoutBranch for a remote double-click", async () => {
    const { user } = await renderPanel();
    await user.dblClick(remoteRow("origin", "other"));
    expect(checkoutBranch).not.toHaveBeenCalled();
  });

  it("should not check out on a single click", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    expect(checkoutBranch).not.toHaveBeenCalled();
  });

  it("should toast a checkout failure with its message", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    expect(await oneToast()).toMatchObject({ text: checkoutFailed.message, variant: "error" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should toast a remote checkout failure", async () => {
    vi.mocked(checkoutRemoteBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(remoteRow("origin", "other"));
    expect((await oneToast()).text).toBe(checkoutFailed.message);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should toast a failed Checkout chosen from the menu", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Checkout"));
    expect((await oneToast()).text).toBe(checkoutFailed.message);
  });
});

// Contract: context menu items per row type.
describe("BranchesPanel context menu", () => {
  it("should offer Checkout, Create, Rename and Delete on a local branch", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    expect(itemLabels()).toEqual([
      "Checkout",
      "Merge feature into main",
      "Fast-forward main to feature",
      "Rebase main onto feature",
      "Rebase main onto feature interactively…",
      "Create branch here…",
      "Create tag here…",
      "Create worktree…",
      "Rename…",
      "Set upstream…",
      "Delete…",
    ]);
  });

  it("should enable every item on a non-current local branch", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    for (const item of screen.getAllByRole("menuitem")) expect(item).toBeEnabled();
  });

  it("should disable Checkout on the current branch", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(menuItem("Checkout")).toBeDisabled();
  });

  it("should disable Delete on the current branch", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(menuItem("Delete…")).toBeDisabled();
  });

  it("should keep Create and Rename enabled on the current branch", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(menuItem("Create branch here…")).toBeEnabled();
    expect(menuItem("Rename…")).toBeEnabled();
  });

  it("should give Checkout no title on a local branch", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Checkout")).not.toHaveAttribute("title");
  });

  it("should offer Checkout and Delete on origin… on a remote branch", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(itemLabels()).toEqual([
      "Checkout",
      "Create worktree…",
      "Create tag here…",
      "Merge origin/other into main",
      "Fast-forward main to origin/other",
      "Rebase main onto origin/other",
      "Rebase main onto origin/other interactively…",
      "Delete on origin…",
    ]);
  });

  it("should explain that remote Checkout creates a tracking branch when no local exists", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(menuItem("Checkout")).toHaveAttribute(
      "title",
      "Creates a local branch tracking origin/other",
    );
  });

  it("should give remote Checkout no title when a local branch of that name exists", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "main"));
    expect(menuItem("Checkout")).not.toHaveAttribute("title");
  });

  it("should check out the local branch from the menu", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Checkout"));
    expect(checkoutBranch).toHaveBeenCalledExactlyOnceWith(1, "feature");
  });

  it("should check out the remote branch from the menu", async () => {
    const { user } = await renderPanel();
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Checkout"));
    expect(checkoutRemoteBranch).toHaveBeenCalledExactlyOnceWith(1, "origin", "other");
  });

  it("should close the menu after Checkout", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Checkout"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should open the menu from the keyboard with Shift+F10", async () => {
    await renderPanel();
    fireEvent.keyDown(localRow("feature"), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("should show no menu until a row is right-clicked", async () => {
    await renderPanel();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should focus the Branches region when the menu closes and nothing held focus", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveFocus();
  });
});

// Contract: create dialog from the header button and from the row menu.
describe("BranchesPanel create", () => {
  it("should open the New branch dialog from the New branch… button", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    expect(await dialogNamed("New branch")).toBeInTheDocument();
  });

  it("should label the field Name and default Switch to new branch to checked", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("");
    expect(within(dialog).getByLabelText("Switch to new branch")).toBeChecked();
  });

  it("should create from HEAD and switch when confirmed", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(createBranch).toHaveBeenCalledExactlyOnceWith(1, "topic", null, true);
  });

  it("should close the dialog when creation succeeds", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should open New branch from <name> with that start point from the menu", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Create branch here…"));
    const dialog = await dialogNamed("New branch from feature");
    await user.type(within(dialog).getByLabelText("Name"), "x");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(createBranch).toHaveBeenCalledExactlyOnceWith(1, "x", "feature", true);
  });

  it("should create without switching when the checkbox is unchecked", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Create branch here…"));
    const dialog = await dialogNamed("New branch from feature");
    await user.type(within(dialog).getByLabelText("Name"), "x");
    await user.click(within(dialog).getByLabelText("Switch to new branch"));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(createBranch).toHaveBeenCalledExactlyOnceWith(1, "x", "feature", false);
  });

  it("should keep the dialog open and show the error inline when creation fails", async () => {
    vi.mocked(createBranch).mockRejectedValue({ kind: "branchExists", message: "taken" });
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("taken");
  });

  it("should show the creation error only once, not also in the panel", async () => {
    vi.mocked(createBranch).mockRejectedValue({ kind: "branchExists", message: "taken" });
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await within(dialog).findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("should clear the error and show no alert when the dialog is cancelled", async () => {
    vi.mocked(createBranch).mockRejectedValue({ kind: "branchExists", message: "taken" });
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should not show an earlier action error inside a newly opened dialog", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await oneToast();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    await dialogNamed("New branch");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should disable New branch… with a Make a commit first title on an unborn HEAD", async () => {
    vi.mocked(listBranches).mockResolvedValue(
      list({ head: { kind: "unborn", name: "main" }, local: [] }),
    );
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    const button = await screen.findByRole("button", { name: "New branch…" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("title", "Make a commit first");
  });

  it("should enable New branch… with no title on a born HEAD", async () => {
    await renderPanel();
    const button = screen.getByRole("button", { name: "New branch…" });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("title");
  });
});

// Contract: rename dialog.
describe("BranchesPanel rename", () => {
  it("should open Rename <name> with the current name as the initial value", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    expect(within(dialog).getByLabelText("New name")).toHaveValue("feature");
  });

  it("should keep focus in the Rename dialog when the menu item that opened it is activated", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it("should rename to the typed name when confirmed", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    const input = within(dialog).getByLabelText("New name");
    await user.clear(input);
    await user.type(input, "topic");
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(renameBranch).toHaveBeenCalledExactlyOnceWith(1, "feature", "topic");
  });

  it("should close the dialog when the rename succeeds", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    const input = within(dialog).getByLabelText("New name");
    await user.clear(input);
    await user.type(input, "topic");
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should keep the dialog open with the error inline when the rename fails", async () => {
    vi.mocked(renameBranch).mockRejectedValue({ kind: "branchExists", message: "taken" });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    const input = within(dialog).getByLabelText("New name");
    await user.clear(input);
    await user.type(input, "main");
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("taken");
  });
});

// Contract: local delete, then the force-delete hand-off on branchNotMerged.
describe("BranchesPanel delete", () => {
  async function openDelete(user: Awaited<ReturnType<typeof renderPanel>>["user"]) {
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    return dialogNamed("Delete branch feature?");
  }

  it("should ask for confirmation with the merged copy", async () => {
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    expect(dialog).toHaveTextContent("The branch is merged into the current branch.");
    expect(deleteBranches).not.toHaveBeenCalled();
  });

  it("should delete without force when confirmed", async () => {
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(deleteBranches).toHaveBeenCalledExactlyOnceWith(1, ["feature"], false);
  });

  it("should close the dialog when the delete succeeds", async () => {
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should not delete when cancelled", async () => {
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(deleteBranches).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("should open the force-delete dialog on branchNotMerged", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    expect(force).toHaveTextContent(
      "feature has commits that are not merged into the current branch. Deleting it loses them unless another ref points at them.",
    );
  });

  it("should replace the first dialog and show no alert while the force dialog is open", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await dialogNamed("Force delete feature?");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should delete with force when the force dialog is confirmed", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await user.click(within(force).getByRole("button", { name: "Force delete" }));
    expect(deleteBranches).toHaveBeenLastCalledWith(1, ["feature"], true);
  });

  it("should close the force dialog when the forced delete succeeds", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await user.click(within(force).getByRole("button", { name: "Force delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should clear the error when the force dialog is cancelled", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await user.click(within(force).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should close the dialog and toast the error on another failure", async () => {
    vi.mocked(deleteBranches).mockRejectedValue({ kind: "io", message: "disk exploded" });
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await oneToast()).toMatchObject({ text: "disk exploded", variant: "error" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should close the force dialog and toast the error when the forced delete fails", async () => {
    vi.mocked(deleteBranches)
      .mockResolvedValueOnce([{ name: "feature", status: { kind: "notMerged" } }])
      .mockRejectedValueOnce({ kind: "io", message: "disk exploded" });
    const { user } = await renderPanel();
    const dialog = await openDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await user.click(within(force).getByRole("button", { name: "Force delete" }));
    expect((await oneToast()).text).toBe("disk exploded");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// Contract: remote delete.
describe("BranchesPanel delete on remote", () => {
  async function openRemoteDelete(user: Awaited<ReturnType<typeof renderPanel>>["user"]) {
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Delete on origin…"));
    return dialogNamed("Delete origin/other on origin?");
  }

  it("should warn that the branch is removed for everyone", async () => {
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    expect(dialog).toHaveTextContent("This removes the branch from the remote for everyone.");
    expect(deleteRemoteBranches).not.toHaveBeenCalled();
  });

  it("deleting a remote branch calls deleteRemoteBranches with null credentials", async () => {
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(deleteRemoteBranches).toHaveBeenCalledExactlyOnceWith(1, "origin", ["other"], null);
  });

  it("should close the dialog when the remote delete succeeds", async () => {
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a remote delete network failure closes the confirm and toasts git's output as details", async () => {
    vi.mocked(deleteRemoteBranches).mockRejectedValue(
      networkError("other", {}, "remote: permission denied"),
    );
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(await oneToast()).toMatchObject({
      text: "git push failed",
      details: "remote: permission denied",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a classified remote delete failure toasts its copy", async () => {
    vi.mocked(deleteRemoteBranches).mockRejectedValue(networkError("hostUnreachable"));
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect((await oneToast()).text).toMatch(/^Could not reach the remote/);
  });

  it("another remote delete failure toasts its message", async () => {
    vi.mocked(deleteRemoteBranches).mockRejectedValue({
      kind: "remoteNotFound",
      message: "no remote named origin",
    });
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect((await oneToast()).text).toBe("no remote named origin");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a remote delete that needs sign-in opens the credential dialog and retries with the credentials", async () => {
    vi.mocked(deleteRemoteBranches)
      .mockRejectedValueOnce(authError())
      .mockResolvedValueOnce(undefined);
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    const signIn = await dialogNamed("Sign in to github.com");
    await user.type(within(signIn).getByRole("textbox", { name: "Username" }), "me");
    await user.type(within(signIn).getByLabelText("Token or password"), "tok");
    await user.click(within(signIn).getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteRemoteBranches).toHaveBeenLastCalledWith(1, "origin", ["other"], {
      origin: "https://github.com",
      username: "me",
      token: "tok",
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a cancelled sign-in closes the confirm with no error", async () => {
    vi.mocked(deleteRemoteBranches).mockRejectedValue(authError());
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    const signIn = await dialogNamed("Sign in to github.com");
    await user.click(within(signIn).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(deleteRemoteBranches).toHaveBeenCalledOnce();
  });

  it("the confirm is pending while the network action runs", async () => {
    const d = deferred();
    vi.mocked(deleteRemoteBranches).mockReturnValue(d.promise);
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(await within(dialog).findByRole("button", { name: "Working…" })).toBeDisabled();
    d.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should not delete when cancelled", async () => {
    const { user } = await renderPanel();
    const dialog = await openRemoteDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(deleteRemoteBranches).not.toHaveBeenCalled();
  });
});

// Contract: head states render a non-interactive row; unborn disables creation.
describe("BranchesPanel head states", () => {
  const detached: HeadState = { kind: "detached", oid: "0123abcdef".padEnd(40, "0") };

  it("should show Detached at <7 hex> in the Local group", async () => {
    await renderPanel(list({ head: detached }));
    const local = screen.getByRole("region", { name: "Local branches" });
    expect(within(local).getByText("Detached at 0123abc")).toBeInTheDocument();
  });

  it("should mark the detached row as current", async () => {
    await renderPanel(list({ head: detached }));
    expect(screen.getByText("Detached at 0123abc").closest("[aria-current]")).not.toBeNull();
  });

  it("should render the detached row without an interactive button", async () => {
    await renderPanel(list({ head: detached }));
    expect(screen.queryByRole("button", { name: /Detached at/ })).toBeNull();
  });

  it("should show the detached row before the local branches", async () => {
    await renderPanel(list({ head: detached, local: [localBranch("feature")] }));
    const row = screen.getByText("Detached at 0123abc");
    expect(row.compareDocumentPosition(localRow("feature"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("should show <name> (no commits yet) on an unborn HEAD", async () => {
    await renderPanel(list({ head: { kind: "unborn", name: "main" }, local: [] }));
    expect(screen.getByText("main (no commits yet)")).toBeInTheDocument();
  });

  it("should mark the unborn row as current and non-interactive", async () => {
    await renderPanel(list({ head: { kind: "unborn", name: "main" }, local: [] }));
    expect(screen.getByText("main (no commits yet)").closest("[aria-current]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /no commits yet/ })).toBeNull();
  });

  it("should show no head-state row on a normal branch", async () => {
    await renderPanel();
    expect(screen.queryByText(/Detached at/)).toBeNull();
    expect(screen.queryByText(/no commits yet/)).toBeNull();
  });
});

// Contract: a query error toasts once with Retry and leaves a placeholder in Local.
describe("BranchesPanel query errors", () => {
  it("should not render branch rows while the list is in error", async () => {
    vi.mocked(listBranches).mockRejectedValueOnce({ kind: "io", message: "list exploded" });
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    await screen.findByText("Couldn't load branches");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("should show the placeholder once, in Local, not in Remote", async () => {
    vi.mocked(listBranches).mockRejectedValueOnce({ kind: "io", message: "list exploded" });
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    const placeholder = await screen.findByText("Couldn't load branches");
    expect(screen.getByRole("region", { name: "Local branches" })).toContainElement(placeholder);
    expect(screen.getAllByText("Couldn't load branches")).toHaveLength(1);
  });
});

// Contract: while an action runs the panel is busy, menus are disabled and dialogs cannot close.
describe("BranchesPanel pending", () => {
  it("should set aria-busy on the region while an action is pending", async () => {
    const d = deferred();
    vi.mocked(checkoutBranch).mockReturnValue(d.promise.then(() => ({ autoStash: null })));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    d.resolve();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).not.toHaveAttribute(
        "aria-busy",
      ),
    );
  });

  it("should disable the menu items while an action is pending", async () => {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    rightClick(localRow("feature"));
    for (const item of screen.getAllByRole("menuitem")) expect(item).toBeDisabled();
  });

  async function openPendingCreate() {
    const d = deferred();
    vi.mocked(createBranch).mockReturnValue(
      d.promise.then(() => ({ branch: localBranch("topic"), autoStash: null })),
    );
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled(),
    );
    return { d, dialog, user };
  }

  it("should show Working… on the prompt confirm while the create is pending", async () => {
    const { dialog } = await openPendingCreate();
    expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled();
  });

  it("should keep the prompt dialog open when Cancel is clicked while pending", async () => {
    const { dialog, user } = await openPendingCreate();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "New branch" })).toBeInTheDocument();
  });

  it("should keep the prompt dialog open on Escape while pending", async () => {
    const { dialog } = await openPendingCreate();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "New branch" })).toBeInTheDocument();
  });

  it("should keep the prompt dialog open on a backdrop click while pending", async () => {
    const { dialog } = await openPendingCreate();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole("dialog", { name: "New branch" })).toBeInTheDocument();
  });

  it("should close the prompt dialog once the pending create succeeds", async () => {
    const { d } = await openPendingCreate();
    d.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  async function openPendingDelete() {
    const d = deferred();
    vi.mocked(deleteBranches).mockReturnValue(
      d.promise.then(() => [{ name: "feature", status: { kind: "deleted" } }]),
    );
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    const dialog = await dialogNamed("Delete branch feature?");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled(),
    );
    return { d, dialog, user };
  }

  it("should show Working… on the confirm button while the delete is pending", async () => {
    const { dialog } = await openPendingDelete();
    expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled();
  });

  it("should keep the confirm dialog open when Cancel is clicked while pending", async () => {
    const { dialog, user } = await openPendingDelete();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Delete branch feature?" })).toBeInTheDocument();
  });

  it("should keep the confirm dialog open on Escape while pending", async () => {
    const { dialog } = await openPendingDelete();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Delete branch feature?" })).toBeInTheDocument();
  });

  it("should keep the confirm dialog open on a backdrop click while pending", async () => {
    const { dialog } = await openPendingDelete();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole("dialog", { name: "Delete branch feature?" })).toBeInTheDocument();
  });

  it("should not call deleteBranches twice when the pending confirm is clicked again", async () => {
    const { dialog, user } = await openPendingDelete();
    await user.click(within(dialog).getByRole("button", { name: "Working…" }));
    expect(deleteBranches).toHaveBeenCalledOnce();
  });

  it("should close the confirm dialog once the pending delete succeeds", async () => {
    const { d } = await openPendingDelete();
    d.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should let Escape close an idle confirm dialog", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    await dialogNamed("Delete branch feature?");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// Contract (architect 4): each confirm kind is its own dialog, so the force dialog focuses Cancel.
describe("BranchesPanel force dialog focus", () => {
  it("should focus Cancel in the force dialog after branchNotMerged", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    const dialog = await dialogNamed("Delete branch feature?");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await waitFor(() =>
      expect(within(force).getByRole("button", { name: "Cancel" })).toHaveFocus(),
    );
  });
});

// Contract (architect 5): a dialog's error slot opens clean after an earlier toasted failure.
describe("BranchesPanel error cleared on dialog open", () => {
  it("should show no alert after that dialog is cancelled", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await oneToast();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should not show an earlier error in a rename dialog opened from the menu", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await oneToast();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    await dialogNamed("Rename feature");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// Contract (architect 6): the switch checkbox is checked again on every open.
describe("BranchesPanel switch checkbox reset", () => {
  it("should check Switch to new branch again after uncheck, cancel and reopen", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const first = await dialogNamed("New branch");
    await user.click(within(first).getByLabelText("Switch to new branch"));
    expect(within(first).getByLabelText("Switch to new branch")).not.toBeChecked();
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const second = await dialogNamed("New branch");
    expect(within(second).getByLabelText("Switch to new branch")).toBeChecked();
  });

  it("should check the box again when a different create dialog opens next", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const first = await dialogNamed("New branch");
    await user.click(within(first).getByLabelText("Switch to new branch"));
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    rightClick(localRow("feature"));
    await user.click(menuItem("Create branch here…"));
    const second = await dialogNamed("New branch from feature");
    expect(within(second).getByLabelText("Switch to new branch")).toBeChecked();
  });
});

// Contract (architect 7): activation does nothing while an action is pending.
describe("BranchesPanel activation while pending", () => {
  async function startPendingCheckout() {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const view = await renderPanel();
    await view.user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    return view;
  }

  it("should ignore Enter on a branch while an action is pending", async () => {
    const { user } = await startPendingCheckout();
    localRow("feature").focus();
    await user.keyboard("{Enter}{Enter}");
    expect(checkoutBranch).toHaveBeenCalledOnce();
  });

  it("should ignore a second double-click while an action is pending", async () => {
    const { user } = await startPendingCheckout();
    await user.dblClick(localRow("feature"));
    expect(checkoutBranch).toHaveBeenCalledOnce();
  });

  it("should ignore a remote double-click while an action is pending", async () => {
    const { user } = await startPendingCheckout();
    await user.dblClick(remoteRow("origin", "other"));
    expect(checkoutRemoteBranch).not.toHaveBeenCalled();
  });
});

// Contract (architect 8): the remote Checkout title uses the unfiltered local list.
describe("BranchesPanel remote checkout title with a filter", () => {
  it("should give remote Checkout no title when its local twin is filtered out", async () => {
    const data = list({
      remotes: [
        { remote: "origin", branches: [{ remote: "origin", name: "feature", oid: oid("b") }] },
      ],
    });
    await renderPanel(data);
    act(() => useWorkspace.getState().setRefsFilter(1, "origin/f"));
    expect(screen.queryByTitle("refs/heads/feature")).toBeNull();
    rightClick(remoteRow("origin", "feature"));
    expect(menuItem("Checkout")).not.toHaveAttribute("title");
  });
});

// Contract (architect 9): body states follow ChangesPanel.
describe("BranchesPanel body states", () => {
  it("should show a Loading branches… status while the list is pending", () => {
    vi.mocked(listBranches).mockReturnValue(new Promise(() => {}));
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading branches…");
  });

  it("should show no status once the list has loaded", async () => {
    await renderPanel();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("should label the lists Local branches and <remote> branches", async () => {
    await renderPanel();
    expect(screen.getByRole("list", { name: "Local branches" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "origin branches" })).toBeInTheDocument();
  });

  it("should show the placeholder with bare headers, without filter, New branch… or lists, when the list fails", async () => {
    vi.mocked(listBranches).mockRejectedValueOnce({ kind: "io", message: "list exploded" });
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    await screen.findByText("Couldn't load branches");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "New branch…" })).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Local", "Remote"]);
  });

  it("should show no empty copy under the unborn row", async () => {
    await renderPanel(list({ head: { kind: "unborn", name: "main" }, local: [] }));
    expect(screen.getByText("main (no commits yet)")).toBeInTheDocument();
    expect(screen.queryByText("No branches")).toBeNull();
  });
});

// Contract: the detached/unborn leading row is informational only.
describe("BranchesPanel leading row", () => {
  it("should open no context menu on a right-click of the detached row", async () => {
    await renderPanel(list({ head: { kind: "detached", oid: "0123abcdef".padEnd(40, "0") } }));
    rightClick(screen.getByText("Detached at 0123abc"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should open no context menu on a right-click of the unborn row", async () => {
    await renderPanel(list({ head: { kind: "unborn", name: "main" }, local: [] }));
    rightClick(screen.getByText("main (no commits yet)"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

// Contract: names are passed to the backend verbatim; its validation errors stay in the dialog.
describe("BranchesPanel dialog name handling", () => {
  it("should create a branch whose name contains a slash with the name unchanged", async () => {
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "feature/login");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(createBranch).toHaveBeenCalledExactlyOnceWith(1, "feature/login", null, true);
  });

  it("should keep the create dialog open with the invalid-name message and the typed value", async () => {
    vi.mocked(createBranch).mockRejectedValue({
      kind: "invalidBranchName",
      message: "'a..b' is not a valid branch name",
    });
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "a..b");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "'a..b' is not a valid branch name",
    );
    expect(screen.getByRole("dialog", { name: "New branch" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Name")).toHaveValue("a..b");
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeEnabled();
  });

  it("should keep the rename dialog open with the invalid-name message", async () => {
    vi.mocked(renameBranch).mockRejectedValue({
      kind: "invalidBranchName",
      message: "'bad name' is not a valid branch name",
    });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    const input = within(dialog).getByLabelText("New name");
    await user.clear(input);
    await user.type(input, "bad name");
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("not a valid branch name");
    expect(input).toHaveValue("bad name");
  });

  it("should send the unchanged name to the backend and surface its refusal inline", async () => {
    vi.mocked(renameBranch).mockRejectedValue({ kind: "branchExists", message: "already exists" });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const dialog = await dialogNamed("Rename feature");
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(renameBranch).toHaveBeenCalledExactlyOnceWith(1, "feature", "feature");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("already exists");
  });
});

// Contract: cancelling the force dialog changes nothing.
describe("BranchesPanel cancelled force delete", () => {
  it("should leave the branch listed and not retry the delete", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    const first = await dialogNamed("Delete branch feature?");
    await user.click(within(first).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await user.click(within(force).getByRole("button", { name: "Cancel" }));
    expect(localRow("feature")).toBeInTheDocument();
    expect(deleteBranches).toHaveBeenCalledExactlyOnceWith(1, ["feature"], false);
  });
});

// Contract: the filter is local view state and survives a list refetch.
describe("BranchesPanel filter across refetch", () => {
  it("should keep the query and the narrowed rows after the list is refetched", async () => {
    const { user } = await renderPanel();
    act(() => useWorkspace.getState().setRefsFilter(1, "feat"));
    await user.dblClick(localRow("feature"));
    await waitFor(() => expect(listBranches).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).not.toHaveAttribute(
        "aria-busy",
      ),
    );
    expect(useWorkspace.getState().refsFilter[1]).toBe("feat");
    expect(localRow("feature")).toBeInTheDocument();
    expect(screen.queryByTitle("refs/heads/main")).toBeNull();
  });
});

// Contract: busy state follows the action, including a failed one.
describe("BranchesPanel busy state after failure", () => {
  it("should clear aria-busy once a failed action has settled", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await oneToast();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).not.toHaveAttribute(
        "aria-busy",
      ),
    );
  });

  it("should disable every item of a remote branch's menu while an action is pending", async () => {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    rightClick(remoteRow("origin", "other"));
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "Checkout",
      "Create worktree…",
      "Create tag here…",
      "Merge origin/other into main",
      "Fast-forward main to origin/other",
      "Rebase main onto origin/other",
      "Rebase main onto origin/other interactively…",
      "Delete on origin…",
    ]);
    for (const item of items) expect(item).toBeDisabled();
  });
});

// Contract: New branch… is unavailable while any action is pending, and on an unborn HEAD.
describe("BranchesPanel New branch… while pending", () => {
  const busy = () => screen.getByRole("region", { name: "Local branches" });

  it("should disable New branch… while an action is pending and enable it once it settles", async () => {
    const d = deferred();
    vi.mocked(checkoutBranch).mockReturnValue(d.promise.then(() => ({ autoStash: null })));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() => expect(busy()).toHaveAttribute("aria-busy", "true"));
    expect(screen.getByRole("button", { name: "New branch…" })).toBeDisabled();
    d.resolve();
    await waitFor(() => expect(busy()).not.toHaveAttribute("aria-busy"));
    expect(screen.getByRole("button", { name: "New branch…" })).toBeEnabled();
  });

  it("should keep New branch… disabled with its title on an unborn HEAD", async () => {
    vi.mocked(listBranches).mockResolvedValue(
      list({ head: { kind: "unborn", name: "main" }, local: [] }),
    );
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    const button = await screen.findByRole("button", { name: "New branch…" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("title", "Make a commit first");
  });
});

// Contract (spec 5.4): merge, fast-forward and rebase items on non-HEAD local and remote rows.
describe("BranchesPanel integration menu items", () => {
  const INTEGRATION = [
    "Merge feature into main",
    "Fast-forward main to feature",
    "Rebase main onto feature",
  ];
  const mergeState: OperationState = {
    kind: "merge",
    head: oid("a"),
    branch: "feature",
    message: { subject: "Merge branch 'feature'", body: "" },
  };
  const detachedList = () =>
    list({ head: { kind: "detached", oid: oid("a") }, local: [localBranch("feature")] });

  it("should offer Merge, Fast-forward and Rebase after Checkout on a non-HEAD local row", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    expect(itemLabels().slice(0, 4)).toEqual(["Checkout", ...INTEGRATION]);
  });

  it("should offer no integration items on the HEAD row", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(itemLabels().filter((l) => /^(Merge|Fast-forward|Rebase) /.test(l ?? ""))).toEqual([]);
  });

  it("should name the remote branch with its remote on a remote row", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(itemLabels().slice(3, 6)).toEqual([
      "Merge origin/other into main",
      "Fast-forward main to origin/other",
      "Rebase main onto origin/other",
    ]);
  });

  it("should enable all three items when the repository is idle and fast-forward is possible", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    for (const label of INTEGRATION) expect(menuItem(label)).toBeEnabled();
  });

  it("should give the enabled integration items no title", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Merge feature into main")).not.toHaveAttribute("title");
  });

  // Contract: fast-forward is driven by useCanFastForward for the menu's target.
  it("should disable Fast-forward with title Checking… while the check loads", async () => {
    provideMerge({ check: undefined, checking: true });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Fast-forward main to feature")).toBeDisabled();
    expect(menuItem("Fast-forward main to feature")).toHaveAttribute("title", "Checking…");
  });

  it("should keep Merge enabled while the fast-forward check loads", async () => {
    provideMerge({ check: undefined, checking: true });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Merge feature into main")).toBeEnabled();
  });

  it("should disable Fast-forward with title Already up to date when the branch is merged", async () => {
    provideMerge({ check: "upToDate" });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Fast-forward main to feature")).toBeDisabled();
    expect(menuItem("Fast-forward main to feature")).toHaveAttribute("title", "Already up to date");
  });

  it("should disable Fast-forward with a diverged title when the histories have diverged", async () => {
    provideMerge({ check: "diverged" });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Fast-forward main to feature")).toBeDisabled();
    expect(menuItem("Fast-forward main to feature")).toHaveAttribute(
      "title",
      "main and feature have diverged",
    );
  });

  it("should keep Merge and Rebase enabled when fast-forward is not possible", async () => {
    provideMerge({ check: "diverged" });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Merge feature into main")).toBeEnabled();
    expect(menuItem("Rebase main onto feature")).toBeEnabled();
  });

  it("should ask the fast-forward check about the menu target branch", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    expect(useCanFastForward).toHaveBeenLastCalledWith(1, "feature");
  });

  it("should ask the fast-forward check about remote/name for a remote row", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(useCanFastForward).toHaveBeenLastCalledWith(1, "origin/other");
  });

  it("should ask the fast-forward check about nothing while no menu is open", async () => {
    await renderPanel();
    expect(useCanFastForward).toHaveBeenLastCalledWith(1, null);
  });

  it("should ask the fast-forward check about nothing for the HEAD row", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(useCanFastForward).toHaveBeenLastCalledWith(1, null);
  });

  // Contract: an operation in progress disables all three with the shared title.
  it("should disable all three items with the in-progress title during a merge", async () => {
    provideMerge({ state: mergeState });
    await renderPanel();
    rightClick(localRow("feature"));
    for (const label of INTEGRATION) {
      expect(menuItem(label)).toBeDisabled();
      expect(menuItem(label)).toHaveAttribute("title", IN_PROGRESS_TITLE);
    }
  });

  it("should prefer the in-progress title over the fast-forward reason", async () => {
    provideMerge({ state: mergeState, check: "upToDate" });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Fast-forward main to feature")).toHaveAttribute("title", IN_PROGRESS_TITLE);
  });

  it("should disable the items on a remote row during an operation", async () => {
    provideMerge({ state: mergeState });
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(menuItem("Merge origin/other into main")).toBeDisabled();
  });

  it("should disable the items while the operation state is still unknown", async () => {
    provideMerge({ state: undefined });
    await renderPanel();
    rightClick(localRow("feature"));
    for (const label of INTEGRATION) expect(menuItem(label)).toBeDisabled();
  });

  // Contract: a HEAD that is not on a branch cannot merge, fast-forward or rebase.
  it("should disable the items with Check out a branch first on a detached HEAD", async () => {
    await renderPanel(detachedList());
    rightClick(localRow("feature"));
    const items = screen
      .getAllByRole("menuitem")
      .filter((i) => /Merge|Fast-forward|Rebase/.test(i.textContent ?? ""));
    expect(items.map((i) => i.getAttribute("title"))).toEqual([
      "Check out a branch first",
      "Check out a branch first",
      "Check out a branch first",
      "Check out a branch first",
    ]);
  });

  it("should disable the items on a detached HEAD", async () => {
    await renderPanel(detachedList());
    rightClick(localRow("feature"));
    const items = screen
      .getAllByRole("menuitem")
      .filter((i) => /Merge|Fast-forward|Rebase/.test(i.textContent ?? ""));
    expect(items.map((i) => (i as HTMLButtonElement).disabled)).toEqual([true, true, true, true]);
  });

  // Contract: a pending action (branch or integration) disables the items.
  it("should disable the items while an integration action is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    rightClick(localRow("feature"));
    for (const label of INTEGRATION) expect(menuItem(label)).toBeDisabled();
  });

  it("should disable the items while a branch action is pending", async () => {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    rightClick(localRow("feature"));
    for (const label of INTEGRATION) expect(menuItem(label)).toBeDisabled();
  });

  // Contract: selecting an item runs the matching integration request and closes the menu.
  it("should run a merge of the branch when Merge is selected", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Merge feature into main"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({ action: "merge", branch: "feature" });
  });

  it("should run a fast-forward of the branch when Fast-forward is selected", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Fast-forward main to feature"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({
      action: "fastForward",
      branch: "feature",
    });
  });

  it("should run a rebase onto the branch when Rebase is selected", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rebase main onto feature"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({ action: "rebase", onto: "feature" });
  });

  it("should merge origin/other by its remote-qualified name", async () => {
    const { user } = await renderPanel();
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Merge origin/other into main"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({
      action: "merge",
      branch: "origin/other",
    });
  });

  it("should rebase onto origin/other by its remote-qualified name", async () => {
    const { user } = await renderPanel();
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Rebase main onto origin/other"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({
      action: "rebase",
      onto: "origin/other",
    });
  });

  it("should close the menu after Merge", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Merge feature into main"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should disable Checkout while only the integration action is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem("Checkout")).toBeDisabled();
  });

  it("should disable New branch… while only the integration action is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    expect(screen.getByRole("button", { name: "New branch…" })).toBeDisabled();
  });

  it("should not run anything when a disabled item is clicked", async () => {
    provideMerge({ state: mergeState });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Merge feature into main"));
    expect(integrationRun).not.toHaveBeenCalled();
  });
});

// Contract: an integration item toasts its own resolved failure; the hook's error is never rendered.
describe("BranchesPanel integration errors", () => {
  const dirty: AppError = {
    kind: "operationFailed",
    message: "error: Your local changes would be overwritten by merge",
  };

  it("should toast a failed integration item with its message", async () => {
    integrationRun.mockResolvedValue(dirty);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Merge feature into main"));
    expect(await oneToast()).toMatchObject({ text: dirty.message, variant: "error" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should not toast a successful integration item", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Merge feature into main"));
    await waitFor(() => expect(integrationRun).toHaveBeenCalledOnce());
    expect(toasts()).toEqual([]);
  });

  it("should neither render nor toast the integration hook's held error", async () => {
    provideMerge({ error: dirty });
    await renderPanel();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toasts()).toEqual([]);
  });
});

// Contract: the region is busy while an integration action is pending.
describe("BranchesPanel integration pending", () => {
  it("should set aria-busy on the region while an integration action is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  });

  it("should not be busy when the integration is idle", async () => {
    await renderPanel();
    expect(screen.getByRole("region", { name: "Local branches" })).not.toHaveAttribute("aria-busy");
  });
});

// Coverage audit: states the first pass left unpinned (HEAD kinds, shared pending, error hygiene).
describe("BranchesPanel integration gaps", () => {
  const integrationItems = () =>
    screen
      .getAllByRole("menuitem")
      .filter((i) => /^(Merge|Fast-forward|Rebase) /.test(i.textContent ?? ""));
  const unbornList = () => list({ head: { kind: "unborn", name: "main" }, local: [] });
  const detached = () =>
    list({ head: { kind: "detached", oid: oid("a") }, local: [localBranch("feature")] });

  it("should name the current branch HEAD in the labels when HEAD is detached", async () => {
    await renderPanel(detached());
    rightClick(localRow("feature"));
    expect(integrationItems().map((i) => i.textContent)).toEqual([
      "Merge feature into HEAD",
      "Fast-forward HEAD to feature",
      "Rebase HEAD onto feature",
      "Rebase HEAD onto feature interactively…",
    ]);
  });

  it("should disable the items of a remote row on a detached HEAD with the checkout-first title", async () => {
    await renderPanel(detached());
    rightClick(remoteRow("origin", "other"));
    for (const item of integrationItems()) {
      expect(item).toBeDisabled();
      expect(item).toHaveAttribute("title", "Check out a branch first");
    }
    expect(integrationItems()).toHaveLength(4);
  });

  it("should disable the items of a remote row on an unborn HEAD with the checkout-first title", async () => {
    await renderPanel(unbornList());
    rightClick(remoteRow("origin", "other"));
    expect(integrationItems().map((i) => i.textContent)).toEqual([
      "Merge origin/other into HEAD",
      "Fast-forward HEAD to origin/other",
      "Rebase HEAD onto origin/other",
      "Rebase HEAD onto origin/other interactively…",
    ]);
    for (const item of integrationItems()) {
      expect(item).toBeDisabled();
      expect(item).toHaveAttribute("title", "Check out a branch first");
    }
  });

  it("should prefer the checkout-first title over the fast-forward reason on a detached HEAD", async () => {
    provideMerge({ check: "upToDate" });
    await renderPanel(detached());
    rightClick(localRow("feature"));
    expect(menuItem("Fast-forward HEAD to feature")).toHaveAttribute(
      "title",
      "Check out a branch first",
    );
  });

  it("should prefer the checkout-first title over Checking… on a detached HEAD", async () => {
    provideMerge({ check: undefined, checking: true });
    await renderPanel(detached());
    rightClick(localRow("feature"));
    expect(menuItem("Fast-forward HEAD to feature")).toHaveAttribute(
      "title",
      "Check out a branch first",
    );
  });

  it("should prefer the in-progress title over the checkout-first title on a detached HEAD", async () => {
    provideMerge({
      state: { kind: "merge", head: oid("a"), branch: "x", message: { subject: "s", body: "" } },
    });
    await renderPanel(detached());
    rightClick(localRow("feature"));
    for (const item of integrationItems()) {
      expect(item).toHaveAttribute("title", IN_PROGRESS_TITLE);
    }
  });

  it("should use the remote-qualified name in the diverged title of a remote row", async () => {
    provideMerge({ check: "diverged" });
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(menuItem("Fast-forward main to origin/other")).toHaveAttribute(
      "title",
      "main and origin/other have diverged",
    );
  });

  it("should disable Fast-forward on a remote row that is already merged", async () => {
    provideMerge({ check: "upToDate" });
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(menuItem("Fast-forward main to origin/other")).toHaveAttribute(
      "title",
      "Already up to date",
    );
  });

  it("should leave the remote-row items enabled when fast-forward is possible", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    for (const item of integrationItems()) expect(item).toBeEnabled();
  });

  // Contract: `pending` is shared, so an integration run locks every other control too.
  it("should disable every item of a remote row's menu while only the integration is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(8);
    for (const item of items) expect(item).toBeDisabled();
  });

  it("should disable the local row's create, rename and delete items while only the integration is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    rightClick(localRow("feature"));
    for (const item of screen.getAllByRole("menuitem")) expect(item).toBeDisabled();
  });

  it("should ignore a local double-click while only the integration is pending", async () => {
    provideMerge({ pending: true });
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    expect(checkoutBranch).not.toHaveBeenCalled();
  });

  it("should ignore Enter on a branch while only the integration is pending", async () => {
    provideMerge({ pending: true });
    const { user } = await renderPanel();
    localRow("feature").focus();
    await user.keyboard("{Enter}");
    expect(checkoutBranch).not.toHaveBeenCalled();
  });

  it("should ignore a remote double-click while only the integration is pending", async () => {
    provideMerge({ pending: true });
    const { user } = await renderPanel();
    await user.dblClick(remoteRow("origin", "other"));
    expect(checkoutRemoteBranch).not.toHaveBeenCalled();
  });

  it("should not run an item that is disabled by a pending integration", async () => {
    provideMerge({ pending: true });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Merge feature into main"));
    expect(integrationRun).not.toHaveBeenCalled();
  });
});

const rowItem = (el: HTMLElement) => el.closest("li") as HTMLElement;
const dataTransfer = () => ({ setData: vi.fn(), effectAllowed: "", dropEffect: "" });
const draggableRows = () => document.querySelectorAll('li[draggable="true"]');
const pickUp = (el: HTMLElement) =>
  fireEvent.dragStart(rowItem(el), { dataTransfer: dataTransfer() });
const hover = (el: HTMLElement) => fireEvent.dragEnter(rowItem(el));
const dropOn = (el: HTMLElement, x = 5, y = 6) =>
  fireEvent.drop(rowItem(el), { clientX: x, clientY: y, dataTransfer: dataTransfer() });
const rebaseCommit = (c: string): RebaseCommit => ({
  oid: c.repeat(40),
  subject: `commit ${c}`,
  author: { name: "Ann", email: "ann@example.com", time: 1 },
});

// Contract (spec 4.6): an interactive rebase item follows the Rebase item and opens the plan dialog.
describe("BranchesPanel interactive rebase item", () => {
  const mergeState: OperationState = {
    kind: "merge",
    head: oid("a"),
    branch: "feature",
    message: { subject: "Merge branch 'feature'", body: "" },
  };
  const detachedList = () =>
    list({ head: { kind: "detached", oid: oid("a") }, local: [localBranch("feature")] });
  const ITEM = "Rebase main onto feature interactively…";

  it("should enable the item with no title when the repository is idle", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem(ITEM)).toBeEnabled();
    expect(menuItem(ITEM)).not.toHaveAttribute("title");
  });

  it("should offer no interactive item on the current branch row", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(itemLabels().filter((l) => /interactively/.test(l ?? ""))).toEqual([]);
  });

  it("should stay enabled when fast-forward is not possible", async () => {
    provideMerge({ check: "diverged" });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem(ITEM)).toBeEnabled();
  });

  it("should disable the item with the in-progress title during an operation", async () => {
    provideMerge({ state: mergeState });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem(ITEM)).toBeDisabled();
    expect(menuItem(ITEM)).toHaveAttribute("title", IN_PROGRESS_TITLE);
  });

  it("should disable the item with the checkout-first title on a detached HEAD", async () => {
    await renderPanel(detachedList());
    rightClick(localRow("feature"));
    expect(menuItem("Rebase HEAD onto feature interactively…")).toBeDisabled();
    expect(menuItem("Rebase HEAD onto feature interactively…")).toHaveAttribute(
      "title",
      "Check out a branch first",
    );
  });

  it("should disable the item while an integration is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    rightClick(localRow("feature"));
    expect(menuItem(ITEM)).toBeDisabled();
  });

  it("should not open a dialog when the disabled item is clicked", async () => {
    provideMerge({ state: mergeState });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rebasePlan).not.toHaveBeenCalled();
  });

  it("should open the rebase dialog for the branch when selected", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    expect(await dialogNamed("Rebase main onto feature interactively")).toBeInTheDocument();
    expect(rebasePlan).toHaveBeenCalledExactlyOnceWith(1, "feature");
  });

  it("should close the menu when the item is selected", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should not run an integration action when the item is selected", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    await dialogNamed("Rebase main onto feature interactively");
    expect(integrationRun).not.toHaveBeenCalled();
  });

  it("should open the dialog for a remote branch by its qualified name", async () => {
    const { user } = await renderPanel();
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Rebase main onto origin/other interactively…"));
    expect(await dialogNamed("Rebase main onto origin/other interactively")).toBeInTheDocument();
    expect(rebasePlan).toHaveBeenCalledExactlyOnceWith(1, "origin/other");
  });

  it("should close the dialog when Cancel is clicked", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    await dialogNamed("Rebase main onto feature interactively");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("should start the rebase through the panel's integration run with the plan", async () => {
    vi.mocked(rebasePlan).mockResolvedValue([rebaseCommit("a"), rebaseCommit("b")]);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    await user.click(await screen.findByRole("button", { name: "Start rebase" }));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({
      action: "rebaseInteractive",
      base: "feature",
      steps: [
        { action: "pick", oid: oid("a") },
        { action: "pick", oid: oid("b") },
      ],
    });
  });

  it("should close the dialog once the run succeeds", async () => {
    vi.mocked(rebasePlan).mockResolvedValue([rebaseCommit("a")]);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    await user.click(await screen.findByRole("button", { name: "Start rebase" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should open the dialog clean despite an earlier integration error", async () => {
    provideMerge({ error: { kind: "operationFailed", message: "earlier failure" } });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    const dialog = await dialogNamed("Rebase main onto feature interactively");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(screen.queryByText("earlier failure")).toBeNull();
  });

  it("should show a failed run in the dialog and not toast it", async () => {
    vi.mocked(rebasePlan).mockResolvedValue([rebaseCommit("a")]);
    integrationRun.mockResolvedValue({ kind: "operationFailed", message: "rebase exploded" });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem(ITEM));
    const dialog = await dialogNamed("Rebase main onto feature interactively");
    await user.click(await within(dialog).findByRole("button", { name: "Start rebase" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("rebase exploded");
    expect(toasts()).toEqual([]);
  });
});

// Contract (spec 4.7): drag a branch onto the current branch to open the integration menu.
describe("BranchesPanel drag-to-merge", () => {
  const mergeState: OperationState = {
    kind: "merge",
    head: oid("a"),
    branch: "feature",
    message: { subject: "Merge branch 'feature'", body: "" },
  };
  const DROP_ITEMS = [
    "Merge feature into main",
    "Fast-forward main to feature",
    "Rebase main onto feature",
  ];

  // Draggable flags.
  it("should make every non-current branch draggable and the current one not", async () => {
    await renderPanel();
    expect(rowItem(localRow("feature"))).toHaveAttribute("draggable", "true");
    expect(rowItem(remoteRow("origin", "other"))).toHaveAttribute("draggable", "true");
    expect(rowItem(remoteRow("origin", "main"))).toHaveAttribute("draggable", "true");
    expect(rowItem(localRow("main"))).not.toHaveAttribute("draggable", "true");
    expect(draggableRows()).toHaveLength(3);
  });

  // Highlight.
  it("should highlight the current branch while a branch is dragged over it", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    expect(rowItem(localRow("main"))).toHaveAttribute("data-drop-over", "true");
  });

  it("should not highlight the current branch before any drag", async () => {
    await renderPanel();
    hover(localRow("main"));
    expect(rowItem(localRow("main"))).not.toHaveAttribute("data-drop-over");
  });

  it("should keep the highlight while the pointer moves between the row's children", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    hover(localRow("main"));
    fireEvent.dragLeave(rowItem(localRow("main")));
    expect(rowItem(localRow("main"))).toHaveAttribute("data-drop-over", "true");
  });

  it("should keep the highlight while the pointer moves from the row onto its button", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(rowItem(localRow("main")));
    fireEvent.dragEnter(localRow("main"));
    fireEvent.dragLeave(rowItem(localRow("main")));
    expect(rowItem(localRow("main"))).toHaveAttribute("data-drop-over", "true");
    fireEvent.dragLeave(localRow("main"));
    expect(rowItem(localRow("main"))).not.toHaveAttribute("data-drop-over");
  });

  it("should not start a drag from the current branch row", async () => {
    await renderPanel();
    pickUp(localRow("main"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should remove the highlight once the pointer has left the row", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    fireEvent.dragLeave(rowItem(localRow("main")));
    expect(rowItem(localRow("main"))).not.toHaveAttribute("data-drop-over");
  });

  it("should not highlight any row other than the current branch", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(remoteRow("origin", "other"));
    hover(localRow("feature"));
    expect(document.querySelectorAll("[data-drop-over]")).toHaveLength(0);
  });

  // Drop opens the menu.
  it("should open a menu with exactly Merge, Fast-forward and Rebase on drop", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(itemLabels()).toEqual(DROP_ITEMS);
  });

  it("should offer no checkout, rename, delete or interactive item in the drop menu", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
  });

  it("should merge the dragged branch when Merge is chosen", async () => {
    const { user } = await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    await user.click(menuItem("Merge feature into main"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({ action: "merge", branch: "feature" });
  });

  it("should rebase onto the dragged branch when Rebase is chosen", async () => {
    const { user } = await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    await user.click(menuItem("Rebase main onto feature"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({ action: "rebase", onto: "feature" });
  });

  it("should drive the Fast-forward gate from the dragged branch", async () => {
    provideMerge({ check: "diverged" });
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(menuItem("Fast-forward main to feature")).toBeDisabled();
    expect(menuItem("Fast-forward main to feature")).toHaveAttribute(
      "title",
      "main and feature have diverged",
    );
  });

  it("should clear the highlight after the drop", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(rowItem(localRow("main"))).not.toHaveAttribute("data-drop-over");
  });

  it("should open no menu on a drop that follows no drag start", async () => {
    await renderPanel();
    dropOn(localRow("main"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  // Remote branches.
  it("should make a remote branch draggable and name it with its remote in the drop menu", async () => {
    await renderPanel();
    pickUp(remoteRow("origin", "other"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(itemLabels()).toEqual([
      "Merge origin/other into main",
      "Fast-forward main to origin/other",
      "Rebase main onto origin/other",
    ]);
  });

  it("should merge the dragged remote branch by its qualified name", async () => {
    const { user } = await renderPanel();
    pickUp(remoteRow("origin", "other"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    await user.click(menuItem("Merge origin/other into main"));
    expect(integrationRun).toHaveBeenCalledExactlyOnceWith({
      action: "merge",
      branch: "origin/other",
    });
  });

  // Cancelling.
  it("should clear the highlight and open no menu when the drag ends without a drop", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(localRow("main"));
    fireEvent.dragEnd(rowItem(localRow("feature")));
    expect(rowItem(localRow("main"))).not.toHaveAttribute("data-drop-over");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should accept no drop on the current branch after the drag ended", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    fireEvent.dragEnd(rowItem(localRow("feature")));
    expect(fireEvent.dragOver(rowItem(localRow("main")), { dataTransfer: dataTransfer() })).toBe(
      true,
    );
    dropOn(localRow("main"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  // Review Focus: only the current branch is a drop target.
  it("ignores a drop on a non-current row", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    hover(remoteRow("origin", "other"));
    const notPrevented = fireEvent.dragOver(rowItem(remoteRow("origin", "other")), {
      dataTransfer: dataTransfer(),
    });
    dropOn(remoteRow("origin", "other"));
    expect(notPrevented).toBe(true);
    expect(rowItem(remoteRow("origin", "other"))).not.toHaveAttribute("data-drop-over");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(integrationRun).not.toHaveBeenCalled();
  });

  it("should ignore a drop of a branch onto itself", async () => {
    await renderPanel();
    pickUp(localRow("feature"));
    dropOn(localRow("feature"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should accept a dragover on the current branch only while dragging", async () => {
    await renderPanel();
    expect(fireEvent.dragOver(rowItem(localRow("main")), { dataTransfer: dataTransfer() })).toBe(
      true,
    );
    pickUp(localRow("feature"));
    expect(fireEvent.dragOver(rowItem(localRow("main")), { dataTransfer: dataTransfer() })).toBe(
      false,
    );
  });

  // Review Focus: no dragging while an operation is in progress, HEAD is not a branch, or pending.
  it("disables dragging during an operation", async () => {
    provideMerge({ state: mergeState });
    await renderPanel();
    expect(draggableRows()).toHaveLength(0);
  });

  it("should disable dragging on a detached HEAD", async () => {
    await renderPanel(
      list({ head: { kind: "detached", oid: oid("a") }, local: [localBranch("feature")] }),
    );
    expect(draggableRows()).toHaveLength(0);
  });

  it("should disable dragging on an unborn HEAD", async () => {
    await renderPanel(list({ head: { kind: "unborn", name: "main" }, local: [] }));
    expect(draggableRows()).toHaveLength(0);
  });

  it("should disable dragging while an integration is pending", async () => {
    provideMerge({ pending: true });
    await renderPanel();
    expect(draggableRows()).toHaveLength(0);
  });

  it("should disable dragging while a branch action is pending", async () => {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    expect(draggableRows()).toHaveLength(0);
  });

  it("should disable dragging while the operation state is still unknown", async () => {
    provideMerge({ state: undefined });
    await renderPanel();
    expect(draggableRows()).toHaveLength(0);
  });
});

// Contract: when a dialog closes and its opener cannot take focus, the Branches region does.
describe("BranchesPanel focus fallback", () => {
  it("should focus the Branches region when New branch is cancelled and its opener never had focus", async () => {
    const { user } = await renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "New branch…" }));
    await user.click(
      within(await dialogNamed("New branch")).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveFocus();
  });

  it("should focus the Branches region when a dialog opened from the menu is cancelled", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Rename…"));
    const rename = await dialogNamed("Rename feature");
    expect(within(rename).getByRole("textbox")).toHaveFocus();
    await user.click(within(rename).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveFocus();
  });

  it("should focus the Branches region when the create-tag dialog is cancelled", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Create tag here…"));
    const dialog = await dialogNamed(`Create tag on ${shortOid(oid("a"))}`);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveFocus();
  });

  it("should mark the Branches region as a programmatic focus target", async () => {
    await renderPanel();
    const target = screen.getByRole("region", { name: "Local branches" });
    expect(target).toHaveAttribute("data-focus-target");
    expect(target).toHaveAttribute("tabindex", "-1");
  });
});

// Contract: a remote group's heading has its own menu (Edit remote…, Remove remote…); Local has none.
describe("BranchesPanel remote heading menu", () => {
  const originHeading = () => screen.getByRole("heading", { level: 3, name: "origin" });

  async function renderWithOpen() {
    const onOpenRemotes = vi.fn();
    vi.mocked(listBranches).mockResolvedValue(list());
    const view = renderWithProviders(
      <BranchesPanel repoId={1} onOpenRemotes={onOpenRemotes} onCreatePullRequest={null} />,
    );
    await screen.findByRole("button", { name: "New branch…" });
    return { ...view, onOpenRemotes };
  }

  it("a remote heading's context menu lists Edit remote… and Remove remote…", async () => {
    await renderPanel();
    rightClick(originHeading());
    expect(itemLabels()).toEqual(["Edit remote…", "Remove remote…"]);
  });

  it("opens the heading menu with Shift+F10 on the focused heading", async () => {
    await renderPanel();
    fireEvent.keyDown(originHeading(), { key: "F10", shiftKey: true });
    expect(itemLabels()).toEqual(["Edit remote…", "Remove remote…"]);
  });

  it("opens the heading menu with the ContextMenu key", async () => {
    await renderPanel();
    fireEvent.keyDown(originHeading(), { key: "ContextMenu" });
    expect(itemLabels()).toEqual(["Edit remote…", "Remove remote…"]);
  });

  it("the Local heading has no context menu", async () => {
    await renderPanel();
    rightClick(screen.getByRole("heading", { level: 2, name: "Local (2)" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Edit remote… asks to open the remotes dialog in edit mode for that remote", async () => {
    const { user, onOpenRemotes } = await renderWithOpen();
    rightClick(originHeading());
    await user.click(menuItem("Edit remote…"));
    expect(onOpenRemotes).toHaveBeenCalledExactlyOnceWith({ mode: "edit", name: "origin" });
  });

  it("Edit remote… names the remote of the heading that was clicked", async () => {
    const onOpenRemotes = vi.fn();
    vi.mocked(listBranches).mockResolvedValue(
      list({
        remotes: [
          { remote: "origin", branches: [{ remote: "origin", name: "main", oid: oid("a") }] },
          { remote: "up", branches: [{ remote: "up", name: "main", oid: oid("b") }] },
        ],
      }),
    );
    const { user } = renderWithProviders(
      <BranchesPanel repoId={1} onOpenRemotes={onOpenRemotes} onCreatePullRequest={null} />,
    );
    rightClick(await screen.findByRole("heading", { level: 3, name: "up" }));
    await user.click(menuItem("Edit remote…"));
    expect(onOpenRemotes).toHaveBeenCalledExactlyOnceWith({ mode: "edit", name: "up" });
  });

  it("Edit remote… is disabled without onOpenRemotes", async () => {
    await renderPanel();
    rightClick(originHeading());
    expect(menuItem("Edit remote…")).toBeDisabled();
  });

  it("Remove remote… asks Remove remote origin? with the body and does not remove yet", async () => {
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.click(menuItem("Remove remote…"));
    const dialog = await dialogNamed("Remove remote origin?");
    expect(dialog).toHaveTextContent(
      "Its remote-tracking branches are deleted locally. Nothing changes on the server.",
    );
    expect(removeRemote).not.toHaveBeenCalled();
  });

  it("removes the remote on confirm and closes the dialog", async () => {
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.click(menuItem("Remove remote…"));
    const dialog = await dialogNamed("Remove remote origin?");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeRemote).toHaveBeenCalledExactlyOnceWith(1, "origin"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Cancel does not remove the remote", async () => {
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.click(menuItem("Remove remote…"));
    const dialog = await dialogNamed("Remove remote origin?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(removeRemote).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a failed remove closes the confirm and toasts its error", async () => {
    vi.mocked(removeRemote).mockRejectedValue({ kind: "remoteNotFound", message: "already gone" });
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.click(menuItem("Remove remote…"));
    const dialog = await dialogNamed("Remove remote origin?");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect((await oneToast()).text).toBe("already gone");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refreshes the branch list after a remove", async () => {
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.click(menuItem("Remove remote…"));
    const dialog = await dialogNamed("Remove remote origin?");
    const before = vi.mocked(listBranches).mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(vi.mocked(listBranches).mock.calls.length).toBeGreaterThan(before));
  });

  // Architect R8: mutating items are disabled while anything is pending.
  it("Remove remote… is disabled while a network action runs", async () => {
    const d = deferred();
    vi.mocked(deleteRemoteBranches).mockReturnValue(d.promise);
    const { user } = await renderPanel();
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Delete on origin…"));
    const dialog = await dialogNamed("Delete origin/other on origin?");
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    rightClick(originHeading());
    expect(menuItem("Remove remote…")).toBeDisabled();
    d.resolve();
  });

  it("the heading menu returns focus to the Branches region when it closes", async () => {
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveFocus();
  });

  it("cancelling Remove remote… returns focus to the Branches region", async () => {
    const { user } = await renderPanel();
    rightClick(originHeading());
    await user.click(menuItem("Remove remote…"));
    const dialog = await dialogNamed("Remove remote origin?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("region", { name: "Local branches" })).toHaveFocus();
  });
});

// Contract: only the HEAD local branch offers Create pull request…, right after Checkout.
describe("BranchesPanel Create pull request menu item", () => {
  async function renderWithCreate(onCreatePullRequest: (() => void) | null) {
    vi.mocked(listBranches).mockResolvedValue(list());
    const view = renderWithProviders(
      <BranchesPanel repoId={1} onCreatePullRequest={onCreatePullRequest} />,
    );
    await screen.findByRole("button", { name: "New branch…" });
    return view;
  }

  it("should list Create pull request… right after Checkout on the HEAD branch", async () => {
    await renderWithCreate(vi.fn());
    rightClick(localRow("main"));
    expect(itemLabels().slice(0, 2)).toEqual(["Checkout", "Create pull request…"]);
  });

  it("should call the prop once when Create pull request… is selected", async () => {
    const onCreatePullRequest = vi.fn();
    const { user } = await renderWithCreate(onCreatePullRequest);
    rightClick(localRow("main"));
    await user.click(menuItem("Create pull request…"));
    expect(onCreatePullRequest).toHaveBeenCalledOnce();
  });

  it("should not list it on another local branch", async () => {
    await renderWithCreate(vi.fn());
    rightClick(localRow("feature"));
    expect(itemLabels()).not.toContain("Create pull request…");
  });

  it("should not list it on a remote branch, even one named like HEAD", async () => {
    await renderWithCreate(vi.fn());
    rightClick(remoteRow("origin", "main"));
    expect(itemLabels()).not.toContain("Create pull request…");
  });

  it("should not list it when the prop is null", async () => {
    await renderWithCreate(null);
    rightClick(localRow("main"));
    expect(itemLabels()).not.toContain("Create pull request…");
  });
});

describe("BranchesPanel Create pull request menu item edge cases", () => {
  it("should not list it when the prop is absent", async () => {
    vi.mocked(listBranches).mockResolvedValue(list());
    renderWithProviders(<BranchesPanel repoId={1} />);
    await screen.findByRole("button", { name: "New branch…" });
    rightClick(localRow("main"));
    expect(itemLabels()).not.toContain("Create pull request…");
  });

  it("should not add it to the menu opened by dropping a branch on the current branch", async () => {
    vi.mocked(listBranches).mockResolvedValue(list());
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={vi.fn()} />);
    await screen.findByRole("button", { name: "New branch…" });
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(itemLabels()).toHaveLength(3);
    expect(itemLabels()).not.toContain("Create pull request…");
  });
});

// Contract: a branch checked out in another worktree is locked, and branches can start a worktree.
describe("BranchesPanel linked worktrees", () => {
  const elsewhere = "/repos/app-feat-a";
  const withWorktree = () =>
    list({
      local: [
        localBranch("main", true),
        { ...localBranch("feat/a"), worktree: elsewhere },
        localBranch("free"),
      ],
      remotes: [
        { remote: "origin", branches: [{ remote: "origin", name: "topic", oid: oid("c") }] },
      ],
    });

  it("should disable Checkout and Delete… for a branch checked out elsewhere with the worktree title", async () => {
    await renderPanel(withWorktree());
    rightClick(localRow("feat/a"));
    for (const name of ["Checkout", "Delete…"]) {
      expect(menuItem(name)).toBeDisabled();
      expect(menuItem(name)).toHaveAttribute("title", "Checked out in worktree app-feat-a");
    }
  });

  it("should disable Create worktree… for a branch checked out elsewhere", async () => {
    await renderPanel(withWorktree());
    rightClick(localRow("feat/a"));
    expect(menuItem("Create worktree…")).toBeDisabled();
    expect(menuItem("Create worktree…")).toHaveAttribute(
      "title",
      "Checked out in worktree app-feat-a",
    );
  });

  it("should open the add dialog in Existing mode from a local branch", async () => {
    await renderPanel(withWorktree());
    rightClick(localRow("free"));
    fireEvent.click(menuItem("Create worktree…"));
    const dialog = await dialogNamed("Add worktree");
    expect(within(dialog).getByRole("radio", { name: "Existing branch" })).toBeChecked();
    expect(within(dialog).getByRole("combobox", { name: "Branch" })).toHaveValue("free");
  });

  it("should open the add dialog in New mode from a remote branch", async () => {
    await renderPanel(withWorktree());
    rightClick(remoteRow("origin", "topic"));
    fireEvent.click(menuItem("Create worktree…"));
    const dialog = await dialogNamed("Add worktree");
    expect(within(dialog).getByRole("radio", { name: "New branch" })).toBeChecked();
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("topic");
    expect(within(dialog).getByRole("textbox", { name: "Commit" })).toHaveValue("origin/topic");
  });

  // Remote rows whose name matches a local twin: free, held elsewhere, and the current branch.
  const withTwins = () =>
    list({
      local: [
        localBranch("main", true),
        { ...localBranch("feat/a"), worktree: elsewhere },
        localBranch("free"),
      ],
      remotes: [
        {
          remote: "origin",
          branches: ["main", "feat/a", "free"].map((name) => ({
            remote: "origin",
            name,
            oid: oid("c"),
          })),
        },
      ],
    });

  it("should disable remote Checkout when the local twin is checked out elsewhere", async () => {
    await renderPanel(withTwins());
    rightClick(remoteRow("origin", "feat/a"));
    expect(menuItem("Checkout")).toBeDisabled();
    expect(menuItem("Checkout")).toHaveAttribute("title", "Checked out in worktree app-feat-a");
  });

  it("should open Existing mode with the free local twin from a remote branch", async () => {
    await renderPanel(withTwins());
    rightClick(remoteRow("origin", "free"));
    expect(menuItem("Create worktree…")).toBeEnabled();
    fireEvent.click(menuItem("Create worktree…"));
    const dialog = await dialogNamed("Add worktree");
    expect(within(dialog).getByRole("radio", { name: "Existing branch" })).toBeChecked();
    expect(within(dialog).getByRole("combobox", { name: "Branch" })).toHaveValue("free");
  });

  it("should disable remote Create worktree… when the local twin is checked out elsewhere", async () => {
    await renderPanel(withTwins());
    rightClick(remoteRow("origin", "feat/a"));
    expect(menuItem("Create worktree…")).toBeDisabled();
    expect(menuItem("Create worktree…")).toHaveAttribute(
      "title",
      "Checked out in worktree app-feat-a",
    );
  });

  it("should disable remote Create worktree… when the local twin is the current branch", async () => {
    await renderPanel(withTwins());
    rightClick(remoteRow("origin", "main"));
    expect(menuItem("Create worktree…")).toBeDisabled();
    expect(menuItem("Create worktree…")).toHaveAttribute(
      "title",
      "Already checked out in this worktree",
    );
  });

  async function addFromFree() {
    await renderPanel(withWorktree());
    rightClick(localRow("free"));
    fireEvent.click(menuItem("Create worktree…"));
    const dialog = await dialogNamed("Add worktree");
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "Folder" })).toHaveValue(
        "/repos/app-free",
      ),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
  }

  it("should open the new worktree after the dialog adds it", async () => {
    await addFromFree();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(openRepo).toHaveBeenCalledExactlyOnceWith("/repos/app-free"));
  });

  it("should toast an open failure", async () => {
    vi.mocked(openRepo).mockRejectedValue({ kind: "notARepository", message: "not a repo" });
    await addFromFree();
    expect((await oneToast()).text).toBe("not a repo");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should toast branchCheckedOut after a double-click checkout", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue({
      kind: "branchCheckedOut",
      message: "feat/a is checked out in worktree app-feat-a",
    });
    await renderPanel(withWorktree());
    fireEvent.doubleClick(localRow("feat/a"));
    expect((await oneToast()).text).toBe("feat/a is checked out in worktree app-feat-a");
  });
});

// Contract: every local row offers Set upstream…, after Rename… and before Delete…; it opens the
// upstream dialog preselected to the row's upstream, and saving calls setBranchUpstream.
describe("BranchesPanel set upstream", () => {
  it("should place Set upstream… between Rename… and Delete… on a local row", async () => {
    await renderPanel();
    rightClick(localRow("feature"));
    const labels = itemLabels();
    expect(labels.indexOf("Set upstream…")).toBe(labels.indexOf("Rename…") + 1);
    expect(labels.indexOf("Delete…")).toBe(labels.indexOf("Set upstream…") + 1);
  });

  it("should offer Set upstream… on the current branch too", async () => {
    await renderPanel();
    rightClick(localRow("main"));
    expect(menuItem("Set upstream…")).toBeEnabled();
  });

  it("should open the dialog preselected to the row's upstream", async () => {
    const { user } = await renderPanel(
      list({
        local: [
          localBranch("main", true),
          localBranch("feature", false, { upstream: "origin/other", ahead: 0, behind: 0 }),
        ],
      }),
    );
    rightClick(localRow("feature"));
    await user.click(menuItem("Set upstream…"));
    await dialogNamed("Upstream for feature");
    expect(screen.getByRole("combobox", { name: "Upstream" })).toHaveValue("origin/other");
  });

  it("should list the remote-tracking branches as candidates", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Set upstream…"));
    await dialogNamed("Upstream for feature");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "None",
      "origin/main",
      "origin/other",
    ]);
  });

  it("should save the chosen upstream and close the dialog", async () => {
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Set upstream…"));
    await dialogNamed("Upstream for feature");
    await user.selectOptions(screen.getByRole("combobox", { name: "Upstream" }), "origin/main");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(setBranchUpstream).toHaveBeenCalledWith(1, "feature", "origin/main"),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should keep the dialog open and show a backend error", async () => {
    vi.mocked(setBranchUpstream).mockRejectedValue({
      kind: "branchNotFound",
      message: "no branch named origin/main",
    });
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Set upstream…"));
    await dialogNamed("Upstream for feature");
    await user.selectOptions(screen.getByRole("combobox", { name: "Upstream" }), "origin/main");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no branch named origin/main");
    expect(screen.getByRole("dialog", { name: "Upstream for feature" })).toBeInTheDocument();
  });

  it("should disable Set upstream… when there are no remote branches and no upstream", async () => {
    await renderPanel(list({ remotes: [] }));
    rightClick(localRow("feature"));
    expect(menuItem("Set upstream…")).toBeDisabled();
    expect(menuItem("Set upstream…")).toHaveAttribute("title", "No remote branches to track");
  });

  it("should keep Set upstream… enabled for a gone upstream with no remote branches", async () => {
    await renderPanel(
      list({
        remotes: [],
        local: [
          localBranch("main", true),
          localBranch("feature", false, { upstream: "origin/gone", ahead: null, behind: null }),
        ],
      }),
    );
    rightClick(localRow("feature"));
    expect(menuItem("Set upstream…")).toBeEnabled();
  });

  it("should not offer Set upstream… on a remote row", async () => {
    await renderPanel();
    rightClick(remoteRow("origin", "other"));
    expect(itemLabels()).not.toContain("Set upstream…");
  });
});

// Contract: every left-column notice is a toast raised by the call site that ran the action.
describe("BranchesPanel toasts", () => {
  it("does not toast a create failure shown in the dialog", async () => {
    vi.mocked(createBranch).mockRejectedValue({ kind: "branchExists", message: "taken" });
    const { user } = await renderPanel();
    await user.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = await dialogNamed("New branch");
    await user.type(within(dialog).getByLabelText("Name"), "topic");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("taken");
    expect(toasts()).toEqual([]);
  });

  it("does not toast the unmerged hand-off", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel();
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    const dialog = await dialogNamed("Delete branch feature?");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await dialogNamed("Force delete feature?");
    expect(toasts()).toEqual([]);
  });

  it("toasts a network failure with a Details button and its hint", async () => {
    vi.mocked(deleteRemoteBranches).mockRejectedValue(
      networkError("hostUnreachable", {}, "ssh: connect to host example.com: timed out"),
    );
    const { user } = await renderPanel();
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Delete on origin…"));
    const dialog = await dialogNamed("Delete origin/other on origin?");
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    await waitFor(() => expect(toasts()).toHaveLength(1));
    expect(toasts()[0]).toMatchObject({
      text: "Could not reach the remote. Check your network connection and the remote URL.",
      variant: "error",
      details: "ssh: connect to host example.com: timed out",
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  async function failRemoteDelete(error: AppError, onOpenRemotes = vi.fn()) {
    vi.mocked(deleteRemoteBranches).mockRejectedValue(error);
    vi.mocked(listBranches).mockResolvedValue(list());
    const { user } = renderWithProviders(
      <BranchesPanel repoId={1} onOpenRemotes={onOpenRemotes} onCreatePullRequest={null} />,
    );
    rightClick(await screen.findByTitle("refs/remotes/origin/other"));
    await user.click(menuItem("Delete on origin…"));
    const dialog = await dialogNamed("Delete origin/other on origin?");
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    return { toast: await oneToast(), onOpenRemotes };
  }

  it("runs the focused pane's pull from a network toast's Pull action", async () => {
    const pull = vi.fn();
    useShell.setState({
      repoActions: { repoId: 1, pull, fetch: vi.fn() } as unknown as RepoActions,
    });
    const { toast } = await failRemoteDelete(networkError("pushRejectedNonFastForward"));
    expect(toast.action?.label).toBe("Pull");
    act(() => toast.action?.run());
    expect(pull).toHaveBeenCalledOnce();
  });

  it("runs the focused pane's fetch from a network toast's Fetch action", async () => {
    const fetch = vi.fn();
    useShell.setState({
      repoActions: { repoId: 1, pull: vi.fn(), fetch } as unknown as RepoActions,
    });
    const { toast } = await failRemoteDelete(networkError("leaseStale"));
    expect(toast.action?.label).toBe("Fetch");
    act(() => toast.action?.run());
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("opens the failed remote's editor from a network toast's Edit remote… action", async () => {
    const { toast, onOpenRemotes } = await failRemoteDelete(networkError("repoNotFound"));
    expect(toast.action?.label).toBe("Edit remote…");
    act(() => toast.action?.run());
    expect(onOpenRemotes).toHaveBeenCalledExactlyOnceWith({ mode: "edit", name: "origin" });
  });

  it("opens the remotes list from Edit remote… when the failure names no remote", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(networkError("repoNotFound"));
    const onOpenRemotes = vi.fn();
    const { user } = renderWithProviders(
      <BranchesPanel repoId={1} onOpenRemotes={onOpenRemotes} onCreatePullRequest={null} />,
    );
    await user.dblClick(await screen.findByTitle("refs/heads/feature"));
    const toast = await oneToast();
    act(() => toast.action?.run());
    expect(onOpenRemotes).toHaveBeenCalledExactlyOnceWith({ mode: "list" });
  });

  it("brings the repo's tab forward when a toast action runs after a tab switch", async () => {
    const pull = vi.fn();
    const { toast, onOpenRemotes } = await failRemoteDelete(
      networkError("pushRejectedNonFastForward"),
    );
    // The user moved to another tab: this pane unmounted in the app, its toast lives on.
    useRepoTabs.setState({ activeId: 2 });
    useShell.setState({ repoActions: { repoId: 2, pull } as unknown as RepoActions });
    act(() => toast.action?.run());
    expect(useRepoTabs.getState().activeId).toBe(1);
    // The other repo's actions must never run for this repo's toast.
    expect(pull).not.toHaveBeenCalled();
    expect(onOpenRemotes).not.toHaveBeenCalled();
  });

  it("runs the repo's own pull once its tab is active again", async () => {
    const pull = vi.fn();
    const { toast } = await failRemoteDelete(networkError("pushRejectedNonFastForward"));
    useRepoTabs.setState({ activeId: 2 });
    useShell.setState({ repoActions: { repoId: 1, pull } as unknown as RepoActions });
    act(() => toast.action?.run());
    expect(useRepoTabs.getState().activeId).toBe(1);
    expect(pull).toHaveBeenCalledOnce();
  });

  it("shows the placeholder and one Retry toast when the list fails to load", async () => {
    vi.mocked(listBranches).mockRejectedValueOnce({ kind: "io", message: "list exploded" });
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    expect(await screen.findByText("Couldn't load branches")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatchObject({
      text: "Couldn't load branches: list exploded",
      variant: "error",
    });
    expect(toasts()[0].action?.label).toBe("Retry");
    vi.mocked(listBranches).mockResolvedValue(list());
    act(() => toasts()[0].action?.run());
    expect(await screen.findByRole("button", { name: "New branch…" })).toBeInTheDocument();
    expect(listBranches).toHaveBeenCalledTimes(2);
    expect(toasts()).toHaveLength(1);
  });

  it("neither toasts nor replaces the list when a background refetch fails", async () => {
    const { user } = await renderPanel();
    vi.mocked(listBranches).mockRejectedValue({ kind: "io", message: "list exploded" });
    // A successful checkout invalidates the repo's queries, refetching the list.
    await user.dblClick(localRow("feature"));
    await waitFor(() => expect(listBranches).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(toasts()).toEqual([]);
    expect(localRow("feature")).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load branches")).toBeNull();
  });

  it("toasts again when a retry fails", async () => {
    vi.mocked(listBranches)
      .mockRejectedValueOnce({ kind: "io", message: "list exploded" })
      .mockRejectedValueOnce({ kind: "io", message: "still exploded" });
    renderWithProviders(<BranchesPanel repoId={1} onCreatePullRequest={null} />);
    await waitFor(() => expect(toasts()).toHaveLength(1));
    act(() => toasts()[0].action?.run());
    await waitFor(() => expect(toasts()).toHaveLength(2));
    expect(toasts()[1].text).toBe("Couldn't load branches: still exploded");
    expect(screen.getByText("Couldn't load branches")).toBeInTheDocument();
  });
});

// Contract: click, ctrl/meta-click and shift-click select rows across Local and Remote.
describe("BranchesPanel selection", () => {
  const withFeature2 = () =>
    list({
      local: [localBranch("main", true), localBranch("feature"), localBranch("feature2")],
    });
  const pressed = (el: HTMLElement) => el.getAttribute("aria-pressed");

  it("should select a row on click", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    expect(pressed(localRow("feature"))).toBe("true");
  });

  it("should replace the selection on a plain click elsewhere", async () => {
    const { user } = await renderPanel(withFeature2());
    await user.click(localRow("feature"));
    await user.click(localRow("feature2"));
    expect(pressed(localRow("feature"))).toBe("false");
    expect(pressed(localRow("feature2"))).toBe("true");
  });

  it("should toggle with ctrl-click and keep the rest", async () => {
    const { user } = await renderPanel(withFeature2());
    await user.click(localRow("feature"));
    await user.keyboard("{Control>}");
    await user.click(localRow("feature2"));
    expect(pressed(localRow("feature"))).toBe("true");
    expect(pressed(localRow("feature2"))).toBe("true");
    await user.click(localRow("feature"));
    await user.keyboard("{/Control}");
    expect(pressed(localRow("feature"))).toBe("false");
    expect(pressed(localRow("feature2"))).toBe("true");
  });

  it("should toggle with meta-click", async () => {
    const { user } = await renderPanel(withFeature2());
    await user.click(localRow("feature"));
    fireEvent.click(localRow("feature2"), { metaKey: true });
    expect(pressed(localRow("feature"))).toBe("true");
    expect(pressed(localRow("feature2"))).toBe("true");
  });

  it("should select the range on shift-click", async () => {
    const { user } = await renderPanel(withFeature2());
    await user.click(localRow("main"));
    fireEvent.click(localRow("feature2"), { shiftKey: true });
    expect(pressed(localRow("main"))).toBe("true");
    expect(pressed(localRow("feature"))).toBe("true");
    expect(pressed(localRow("feature2"))).toBe("true");
  });

  it("should range across Local and a remote group in display order", async () => {
    const { user } = await renderPanel(withFeature2());
    await user.click(localRow("feature"));
    fireEvent.click(remoteRow("origin", "main"), { shiftKey: true });
    expect(pressed(localRow("main"))).toBe("false");
    expect(pressed(localRow("feature"))).toBe("true");
    expect(pressed(localRow("feature2"))).toBe("true");
    expect(pressed(remoteRow("origin", "main"))).toBe("true");
    expect(pressed(remoteRow("origin", "other"))).toBe("false");
  });

  it("should not select rows inside a collapsed folder in a shift-range", async () => {
    const data = list({
      local: [
        localBranch("e/x"),
        localBranch("f/a"),
        localBranch("f/b"),
        localBranch("g/y"),
        localBranch("main", true),
      ],
    });
    const { user } = await renderPanel(data);
    await user.click(screen.getByRole("button", { name: "f" }));
    await user.click(localRow("e/x"));
    fireEvent.click(localRow("g/y"), { shiftKey: true });
    await user.click(screen.getByRole("button", { name: "f" }));
    expect(pressed(localRow("e/x"))).toBe("true");
    expect(pressed(localRow("g/y"))).toBe("true");
    expect(pressed(localRow("f/a"))).toBe("false");
    expect(pressed(localRow("f/b"))).toBe("false");
  });

  it("should drop a selected row that the filter hides", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    act(() => useWorkspace.setState({ refsFilter: { 1: "main" } }));
    await waitFor(() => expect(screen.queryByTitle("refs/heads/feature")).toBeNull());
    act(() => useWorkspace.setState({ refsFilter: {} }));
    expect(pressed(await screen.findByTitle("refs/heads/feature"))).toBe("false");
  });

  it("should clear the selection on Escape inside the section", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    fireEvent.keyDown(localRow("feature"), { key: "Escape" });
    expect(pressed(localRow("feature"))).toBe("false");
  });

  it("should not clear the selection on Escape with nothing selected and not prevent default", async () => {
    await renderPanel();
    const notPrevented = fireEvent.keyDown(localRow("feature"), { key: "Escape" });
    expect(notPrevented).toBe(true);
  });

  it("should prevent default on Escape when something is selected", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    expect(fireEvent.keyDown(localRow("feature"), { key: "Escape" })).toBe(false);
  });

  it("should keep the current branch's accent class when it is selected", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("main"));
    expect(pressed(localRow("main"))).toBe("true");
    expect(localRow("main").className).toContain("current");
  });

  it("should not change the selection on right-click", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    rightClick(localRow("main"));
    expect(pressed(localRow("feature"))).toBe("true");
    expect(pressed(localRow("main"))).toBe("false");
  });

  it("should still check out on double-click", async () => {
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() => expect(checkoutBranch).toHaveBeenCalledWith(1, "feature"));
  });
});

// Contract: starting a checkout drops the row selection so the new current branch shows its own tint.
describe("BranchesPanel checkout clears the selection", () => {
  const pressedRows = () => document.querySelectorAll('[aria-pressed="true"]');

  it("should clear the selection when a local branch is double-clicked", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("main"));
    await user.dblClick(localRow("feature"));
    expect(checkoutBranch).toHaveBeenCalledExactlyOnceWith(1, "feature");
    expect(pressedRows()).toHaveLength(0);
  });

  it("should clear the selection when a remote branch is double-clicked", async () => {
    const { user } = await renderPanel();
    await user.dblClick(remoteRow("origin", "other"));
    expect(checkoutRemoteBranch).toHaveBeenCalledExactlyOnceWith(1, "origin", "other");
    expect(pressedRows()).toHaveLength(0);
  });

  it("should clear the selection when Checkout is chosen from the menu", async () => {
    const { user } = await renderPanel();
    await user.click(localRow("feature"));
    rightClick(localRow("feature"));
    await user.click(menuItem("Checkout"));
    expect(checkoutBranch).toHaveBeenCalledExactlyOnceWith(1, "feature");
    expect(pressedRows()).toHaveLength(0);
  });

  it("should keep the selection when the current branch is double-clicked", async () => {
    const { user } = await renderPanel();
    await user.dblClick(localRow("main"));
    expect(checkoutBranch).not.toHaveBeenCalled();
    expect(localRow("main")).toHaveAttribute("aria-pressed", "true");
  });

  it("should clear the selection when the checkout fails", async () => {
    vi.mocked(checkoutBranch).mockRejectedValue(checkoutFailed);
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    expect(await oneToast()).toMatchObject({ text: checkoutFailed.message, variant: "error" });
    expect(pressedRows()).toHaveLength(0);
  });

  it("should keep the selection when a checkout is attempted while an action is pending", async () => {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const { user } = await renderPanel();
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    await user.click(remoteRow("origin", "other"));
    expect(remoteRow("origin", "other")).toHaveAttribute("aria-pressed", "true");
    await user.dblClick(remoteRow("origin", "other"));
    expect(checkoutRemoteBranch).not.toHaveBeenCalled();
    expect(checkoutBranch).toHaveBeenCalledOnce();
    expect(remoteRow("origin", "other")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("BranchesPanel batch delete", () => {
  const three = () =>
    list({
      local: [localBranch("main", true), localBranch("feature"), localBranch("feature2")],
    });
  type User = Awaited<ReturnType<typeof renderPanel>>["user"];

  /** Plain-clicks the first row and ctrl-clicks the rest. */
  async function selectRows(user: User, rows: HTMLElement[]) {
    await user.click(rows[0]);
    await user.keyboard("{Control>}");
    for (const r of rows.slice(1)) await user.click(r);
    await user.keyboard("{/Control}");
  }

  async function openBatchDelete(user: User) {
    await selectRows(user, [localRow("feature"), localRow("feature2")]);
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete 2 branches…"));
    return dialogNamed("Delete 2 branches?");
  }

  it("should label Delete with the count of selected deletable local rows", async () => {
    const { user } = await renderPanel(three());
    await selectRows(user, [localRow("feature"), localRow("feature2"), localRow("main")]);
    rightClick(localRow("feature2"));
    expect(menuItem("Delete 2 branches…")).toBeEnabled();
  });

  it("should disable Delete when every selected local row is HEAD or locked", async () => {
    const data = list({
      local: [
        localBranch("main", true),
        localBranch("wt", false, null, "/work/wt-folder"),
        localBranch("feature"),
      ],
    });
    const { user } = await renderPanel(data);
    await selectRows(user, [localRow("main"), localRow("wt")]);
    rightClick(localRow("wt"));
    expect(menuItem("Delete…")).toBeDisabled();
    expect(menuItem("Delete…")).toHaveAttribute("title", "Checked out in worktree wt-folder");
  });

  it("should act on the right-clicked row alone when it is not selected", async () => {
    const { user } = await renderPanel(three());
    await selectRows(user, [localRow("feature"), localRow("main")]);
    rightClick(localRow("feature2"));
    await user.click(menuItem("Delete…"));
    await dialogNamed("Delete branch feature2?");
  });

  it("should confirm with the names listed and delete them in one call", async () => {
    const { user } = await renderPanel(three());
    const dialog = await openBatchDelete(user);
    const items = within(within(dialog).getByRole("list", { name: "Branches" })).getAllByRole(
      "listitem",
    );
    expect(items.map((i) => i.textContent)).toEqual(["feature", "feature2"]);
    expect(dialog).toHaveTextContent("The branches are merged into the current branch.");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(deleteBranches).toHaveBeenCalledExactlyOnceWith(1, ["feature", "feature2"], false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should hand only the unmerged names to the force dialog", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "deleted" } },
      { name: "feature2", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel(three());
    const dialog = await openBatchDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature2?");
    await user.click(within(force).getByRole("button", { name: "Force delete" }));
    expect(deleteBranches).toHaveBeenLastCalledWith(1, ["feature2"], true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should use the plural force copy for several unmerged names", async () => {
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "notMerged" } },
      { name: "feature2", status: { kind: "notMerged" } },
    ]);
    const { user } = await renderPanel(three());
    const dialog = await openBatchDelete(user);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete 2 branches?");
    expect(force).toHaveTextContent(
      "These branches have commits that are not merged into the current branch.",
    );
    expect(
      within(force)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["feature", "feature2"]);
  });

  it("should toast the failed names and still hand off the unmerged ones", async () => {
    const data = list({
      local: [localBranch("main", true), localBranch("a"), localBranch("b"), localBranch("c")],
    });
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "a", status: { kind: "failed", error: { kind: "io", message: "disk exploded" } } },
      { name: "b", status: { kind: "notMerged" } },
      { name: "c", status: { kind: "failed", error: { kind: "io", message: "other" } } },
    ]);
    const { user } = await renderPanel(data);
    await selectRows(user, [localRow("a"), localRow("b"), localRow("c")]);
    rightClick(localRow("a"));
    await user.click(menuItem("Delete 3 branches…"));
    const dialog = await dialogNamed("Delete 3 branches?");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await dialogNamed("Force delete b?");
    expect((await oneToast()).text).toBe("Couldn't delete a, c: disk exploded");
  });

  it("should keep only the surviving rows selected after the refetch", async () => {
    const { user } = await renderPanel(three());
    const dialog = await openBatchDelete(user);
    vi.mocked(listBranches).mockResolvedValue(
      list({ local: [localBranch("main", true), localBranch("feature2")] }),
    );
    vi.mocked(deleteBranches).mockResolvedValueOnce([
      { name: "feature", status: { kind: "deleted" } },
      { name: "feature2", status: { kind: "failed", error: { kind: "io", message: "no" } } },
    ]);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByTitle("refs/heads/feature")).toBeNull());
    expect(localRow("feature2").getAttribute("aria-pressed")).toBe("true");
  });

  it("should label and confirm a remote batch", async () => {
    const { user } = await renderPanel();
    await selectRows(user, [remoteRow("origin", "main"), remoteRow("origin", "other")]);
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Delete 2 on origin…"));
    const dialog = await dialogNamed("Delete 2 branches on origin?");
    expect(dialog).toHaveTextContent("This removes the branches from the remote for everyone.");
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(deleteRemoteBranches).toHaveBeenCalledExactlyOnceWith(
      1,
      "origin",
      ["main", "other"],
      null,
    );
  });

  it("should scope a mixed selection to the right-clicked row's group", async () => {
    const { user } = await renderPanel();
    await selectRows(user, [
      localRow("feature"),
      remoteRow("origin", "main"),
      remoteRow("origin", "other"),
    ]);
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Delete 2 on origin…"));
    const dialog = await dialogNamed("Delete 2 branches on origin?");
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(deleteRemoteBranches).toHaveBeenCalledExactlyOnceWith(
      1,
      "origin",
      ["main", "other"],
      null,
    );
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    await dialogNamed("Delete branch feature?");
  });

  it("should open the batch menu from the keyboard on a selected row", async () => {
    const { user } = await renderPanel(three());
    await selectRows(user, [localRow("feature"), localRow("feature2")]);
    fireEvent.keyDown(localRow("feature"), { key: "F10", shiftKey: true });
    expect(menuItem("Delete 2 branches…")).toBeEnabled();
  });

  it("should disable Delete without a title when only the current branch is selected", async () => {
    const { user } = await renderPanel(three());
    await user.click(localRow("main"));
    rightClick(localRow("main"));
    expect(menuItem("Delete…")).toBeDisabled();
    expect(menuItem("Delete…")).not.toHaveAttribute("title");
  });

  it("should toast that a branch is not fully merged when the forced delete still reports it", async () => {
    vi.mocked(deleteBranches)
      .mockResolvedValueOnce([{ name: "feature", status: { kind: "notMerged" } }])
      .mockResolvedValueOnce([{ name: "feature", status: { kind: "notMerged" } }]);
    const { user } = await renderPanel(three());
    await user.click(localRow("feature"));
    rightClick(localRow("feature"));
    await user.click(menuItem("Delete…"));
    const dialog = await dialogNamed("Delete branch feature?");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const force = await dialogNamed("Force delete feature?");
    await user.click(within(force).getByRole("button", { name: "Force delete" }));
    expect((await oneToast()).text).toBe("feature is not fully merged");
  });

  it("should toast git's output when a remote batch fails", async () => {
    vi.mocked(deleteRemoteBranches).mockRejectedValue(
      networkError("other", {}, "remote: permission denied"),
    );
    const { user } = await renderPanel();
    await selectRows(user, [remoteRow("origin", "main"), remoteRow("origin", "other")]);
    rightClick(remoteRow("origin", "other"));
    await user.click(menuItem("Delete 2 on origin…"));
    const dialog = await dialogNamed("Delete 2 branches on origin?");
    await user.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(await oneToast()).toMatchObject({
      text: "git push failed",
      details: "remote: permission denied",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("create tag from a branch", () => {
  const FEATURE = oid("c");
  const FEATURE2 = oid("d");
  const MAIN = oid("a");
  const ORIGIN_MAIN = oid("e");
  const TAG_ITEM = "Create tag here…";
  const tagList = () =>
    list({
      local: [
        { ...localBranch("main", true), oid: MAIN },
        { ...localBranch("feature"), oid: FEATURE },
        { ...localBranch("feature2"), oid: FEATURE2 },
      ],
      remotes: [
        {
          remote: "origin",
          branches: [
            { remote: "origin", name: "main", oid: ORIGIN_MAIN },
            { remote: "origin", name: "other", oid: oid("b") },
          ],
        },
      ],
    });
  const tagItem = () => screen.queryByRole("menuitem", { name: TAG_ITEM });
  const titleOf = (full: string) => `Create tag on ${shortOid(full)}`;
  const nameField = (dialog: HTMLElement) => within(dialog).getByRole("textbox", { name: "Name" });

  it("should open the create-tag dialog on a local branch's tip", async () => {
    const { user } = await renderPanel(tagList());
    rightClick(localRow("feature"));
    await user.click(menuItem(TAG_ITEM));
    expect(await dialogNamed(titleOf(FEATURE))).toBeInTheDocument();
  });

  it("should open the create-tag dialog on a remote branch's tip", async () => {
    const { user } = await renderPanel(tagList());
    rightClick(remoteRow("origin", "main"));
    await user.click(menuItem(TAG_ITEM));
    expect(await dialogNamed(titleOf(ORIGIN_MAIN))).toBeInTheDocument();
  });

  it("should create the tag on the branch's tip", async () => {
    const { user } = await renderPanel(tagList());
    rightClick(localRow("feature"));
    await user.click(menuItem(TAG_ITEM));
    const dialog = await dialogNamed(titleOf(FEATURE));
    await user.type(nameField(dialog), "v1");
    await user.click(within(dialog).getByRole("checkbox", { name: "Annotated" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(createTag).toHaveBeenCalledExactlyOnceWith(1, "v1", FEATURE, null));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("should offer Create tag here… enabled on the current branch", async () => {
    await renderPanel(tagList());
    rightClick(localRow("main"));
    expect(menuItem(TAG_ITEM)).toBeEnabled();
  });

  it("should disable Create tag here… while a branch action is pending", async () => {
    vi.mocked(checkoutBranch).mockReturnValue(new Promise(() => {}));
    const { user } = await renderPanel(tagList());
    await user.dblClick(localRow("feature"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Local branches" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    rightClick(localRow("feature"));
    expect(menuItem(TAG_ITEM)).toBeDisabled();
  });

  it("should hide Create tag here… when the right-clicked row is one of several selected", async () => {
    const { user } = await renderPanel(tagList());
    await user.click(localRow("feature"));
    await user.keyboard("{Control>}");
    await user.click(localRow("feature2"));
    await user.keyboard("{/Control}");
    rightClick(localRow("feature"));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(tagItem()).toBeNull();
  });

  it("should hide Create tag here… when the selection spans Local and a remote", async () => {
    const { user } = await renderPanel(tagList());
    await user.click(localRow("feature"));
    await user.keyboard("{Control>}");
    await user.click(remoteRow("origin", "main"));
    await user.keyboard("{/Control}");
    rightClick(localRow("feature"));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(tagItem()).toBeNull();
    rightClick(remoteRow("origin", "main"));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(tagItem()).toBeNull();
  });

  it("should offer Create tag here… when only the right-clicked row is selected", async () => {
    const { user } = await renderPanel(tagList());
    await user.click(localRow("feature"));
    rightClick(localRow("feature"));
    expect(menuItem(TAG_ITEM)).toBeInTheDocument();
  });

  // Right-clicking never changes the selection, so main stays outside the two-row selection.
  it("should offer Create tag here… on an unselected row while others are selected", async () => {
    const { user } = await renderPanel(tagList());
    await user.click(localRow("feature"));
    await user.keyboard("{Control>}");
    await user.click(localRow("feature2"));
    await user.keyboard("{/Control}");
    rightClick(localRow("main"));
    await user.click(menuItem(TAG_ITEM));
    expect(await dialogNamed(titleOf(MAIN))).toBeInTheDocument();
  });

  it("should not offer Create tag here… in the drop menu", async () => {
    await renderPanel(tagList());
    pickUp(localRow("feature"));
    hover(localRow("main"));
    dropOn(localRow("main"));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(tagItem()).toBeNull();
  });

  it("should close the create-tag dialog on cancel without creating a tag", async () => {
    const { user } = await renderPanel(tagList());
    rightClick(localRow("feature"));
    await user.click(menuItem(TAG_ITEM));
    const dialog = await dialogNamed(titleOf(FEATURE));
    await user.type(nameField(dialog), "v1");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createTag).not.toHaveBeenCalled();
    rightClick(localRow("feature"));
    await user.click(menuItem(TAG_ITEM));
    expect(nameField(await dialogNamed(titleOf(FEATURE)))).toHaveValue("");
  });
});
