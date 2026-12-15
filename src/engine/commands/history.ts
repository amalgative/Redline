/**
 * Command History (undo/redo) — the Command pattern (spec §undo). Every scene
 * mutation goes through here so it can be reversed. Built BEFORE any tool
 * (plan.md Phase 1). Stores deltas via command objects, not full snapshots.
 */
export interface Command {
  readonly label: string;
  /** Optional extra context for an Undo History row (e.g. the markup type). */
  readonly detail?: string;
  /**
   * The document this command edits, when it knows. (Not `docId`: many commands keep a
   * PRIVATE `docId`, which an optional public one on this interface would collide with.) ⚠ What {@link History.guard} judges:
   * without it the guard falls back to the ACTIVE document — which refused a carry-back
   * into the user's own copy because the frozen Huddle copy happened to be focused.
   */
  readonly targetDocId?: string;
  do(): void;
  undo(): void;
}

/** One undo-stack entry: the command + when it ran (for the History panel). */
interface Entry {
  command: Command;
  time: number;
}

export interface HistoryEntry {
  label: string;
  detail?: string;
  /** Epoch ms the command was executed. */
  time: number;
}

/**
 * Several commands that undo and redo as one (`spec_hard.md` §H1.3).
 *
 * ⚠ `undo` walks them in REVERSE. Forward order would try to remove a layer
 * before unassigning the markups on it.
 */
export class CompositeCommand implements Command {
  constructor(
    readonly label: string,
    private readonly commands: readonly Command[],
    readonly detail?: string,
  ) {}

  do(): void {
    for (const c of this.commands) c.do();
  }

  undo(): void {
    for (let i = this.commands.length - 1; i >= 0; i--) this.commands[i].undo();
  }

  /** How many commands this collapsed — the agent transcript reports it. */
  get size(): number {
    return this.commands.length;
  }
}

export class History {
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];
  private readonly listeners = new Set<() => void>();
  /** Non-null while a {@link batch} is open — commands land here, not on the stack. */
  private collecting: Command[] | null = null;

  /**
   * Called after a command lands on the undo stack — never on undo or redo.
   *
   * ⚠ There are two histories now (the document's and
   * `engine/settings/settingsHistory.ts`), and `commands/undoRouting.ts` uses
   * this to point `Ctrl+Z` at whichever one was just added to. It is a hook
   * rather than an import because this class must not know that either store
   * exists — the settings history is an instance of it.
   */
  onPush?: (h: History) => void;

  /**
   * Asked before a command runs, and before an undo or redo: a reason to REFUSE, or null.
   * ⚠ A hook for the same reason as `onPush` — this class must not know which document is
   * active or why it is read-only. `state/readOnlyStore.ts` sets it for a Huddle document
   * that is locked or frozen (§63.6): the server would refuse the ops anyway, and an edit
   * made locally and refused remotely leaves this copy silently different from everyone's.
   */
  guard?: (cmd: Command | undefined) => string | null;
  /** Told why a command, undo or redo was refused by {@link guard}. */
  onRefused?: (reason: string) => void;

  constructor(private readonly maxDepth = 100) {}

  private refused(cmd: Command | undefined): boolean {
    const why = this.guard?.(cmd) ?? null;
    if (why === null) return false;
    this.onRefused?.(why);
    return true;
  }

  /**
   * Execute a fresh command, push to undo, clear the redo future. ⚠ Returns FALSE when
   * {@link guard} refused it and nothing ran — a caller reporting what it did must ask.
   */
  execute(cmd: Command): boolean {
    if (this.refused(cmd)) return false;
    cmd.do();
    // ⚠ Inside a batch the command still RUNS immediately — the agent needs to
    // see each result before choosing the next call — it just does not get its
    // own undo entry. Collected here and collapsed when the batch closes.
    if (this.collecting) {
      this.collecting.push(cmd);
      this.notify();
      return true;
    }
    this.push(cmd);
    return true;
  }

  /** Push an already-executed command onto the undo stack. */
  private push(cmd: Command): void {
    this.undoStack.push({ command: cmd, time: Date.now() });
    if (this.undoStack.length > this.maxDepth) this.undoStack.shift();
    this.redoStack.length = 0;
    this.onPush?.(this);
    this.notify();
  }

  /**
   * Run `fn`, then collapse everything it executed into ONE undo entry.
   *
   * ⚠⚠ **`spec_hard.md` §H1.3 requires this**: *"the agent's turn is committed
   * as a single batched history entry so it reverses atomically."* An agent
   * turn that drew four markups and moved two would otherwise leave six
   * entries, and §H1.6's gate 3 — *"one ⌘Z reverses an entire multi-tool agent
   * turn"* — would need six presses. Worse, stopping halfway leaves the
   * document in a state the model reached and the user never approved.
   *
   * ⚠ Commands are undone in REVERSE order, which is not decoration: a turn
   * that adds a layer and then assigns markups to it must unassign before the
   * layer disappears, or the undo leaves markups pointing at a layer that is
   * gone.
   *
   * ⚠ A batch that executed NOTHING pushes no entry. An empty "Agent turn" row
   * that undoes nothing is worse than no row — it invites a ⌘Z that silently
   * reverses the user's own previous edit instead.
   *
   * ⚠ Nested batches flatten into the outermost one; the inner label is
   * dropped. Two competing labels for one reversible step is a worse outcome
   * than one slightly coarse label.
   */
  batch<T>(label: string, fn: () => T, detail?: string): T {
    if (this.collecting) return fn(); // nested — the outer batch owns it
    const collected: Command[] = [];
    this.collecting = collected;
    let result: T;
    try {
      result = fn();
    } finally {
      this.collecting = null;
    }
    if (collected.length === 1) {
      // One command needs no wrapper — keep its own label, which is more
      // specific than the batch's.
      this.push(collected[0]);
    } else if (collected.length > 1) {
      this.push(new CompositeCommand(label, collected, detail));
    }
    return result;
  }

  /** Same as {@link batch} for an async body. */
  async batchAsync<T>(label: string, fn: () => Promise<T>, detail?: string): Promise<T> {
    if (this.collecting) return fn();
    const collected: Command[] = [];
    this.collecting = collected;
    let result: T;
    try {
      result = await fn();
    } finally {
      this.collecting = null;
    }
    if (collected.length === 1) this.push(collected[0]);
    else if (collected.length > 1) this.push(new CompositeCommand(label, collected, detail));
    return result;
  }

  /**
   * Run `fn` with every command it executes DISCARDED from the undo stack.
   *
   * ⚠⚠ **This is not "undo off" — the commands still RUN.** `execute` calls
   * `cmd.do()` before it decides where the command lands, so the document is
   * genuinely changed and a caller that bakes it afterwards bakes the change.
   * What is dropped is the *entry*.
   *
   * ⚠⚠ **It exists for work against documents that will be CLOSED before the
   * run ends** — `engine/batch/batchMacro.ts` opens each file of a batch,
   * replays a macro into it, bakes the bytes and closes it. Its commands hold a
   * `docId` whose scene is destroyed by the time anybody could press ⌘Z, so an
   * entry for them is worse than no entry in two distinct ways, and the second
   * one is the expensive one:
   *
   *  1. The press is SPENT. Undo pops the newest entry, so a ⌘Z aimed at the
   *     user's own last edit reverses forty files' worth of nothing instead.
   *  2. `maxDepth` is 100 and `push` SHIFTS. A forty-file batch left to push one
   *     entry per file would evict forty of the user's own undo steps — silently,
   *     and in the one direction nobody checks.
   *
   * ⚠ It SAVES and RESTORES `collecting` rather than bailing out when a batch is
   * already open, which is the opposite of what {@link batch} and
   * {@link batchAsync} do. Nesting a batch inside a batch is a labelling
   * question and the outer one wins; nesting an isolation inside a batch is a
   * question about whether those commands may be undone AT ALL, and the answer
   * does not change because somebody further out wanted one entry.
   *
   * ⚠ The restore is in a `finally`: a throw from `fn` must not leave the
   * history collecting into an array nobody will ever push, which would silently
   * swallow every subsequent edit in the session.
   */
  async isolateAsync<T>(fn: () => Promise<T>): Promise<T> {
    const outer = this.collecting;
    this.collecting = [];
    try {
      return await fn();
    } finally {
      this.collecting = outer;
    }
  }

  undo(): void {
    if (this.undoStack.length && this.refused(this.undoStack[this.undoStack.length - 1]!.command)) return;
    const e = this.undoStack.pop();
    if (!e) return;
    e.command.undo();
    this.redoStack.push(e);
    this.notify();
  }

  redo(): void {
    if (this.redoStack.length && this.refused(this.redoStack[this.redoStack.length - 1]!.command)) return;
    const e = this.redoStack.pop();
    if (!e) return;
    e.command.do();
    this.undoStack.push(e);
    this.notify();
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Undo-stack entries (label + detail + timestamp), oldest→newest. */
  entries(): HistoryEntry[] {
    return this.undoStack.map((e) => ({
      label: e.command.label,
      detail: e.command.detail,
      time: e.time,
    }));
  }

  /** Undo back down to `index` in the undo stack — undoes the command AT index and
   *  every command after it (Bluebeam Undo History behavior). No-op if already at
   *  or below index. */
  undoTo(index: number): void {
    while (this.undoStack.length > index) this.undo();
  }

  /** Redo-stack entries (nearest redo at index 0 → furthest at end). */
  redoEntries(): HistoryEntry[] {
    return [...this.redoStack].reverse().map((e) => ({
      label: e.command.label,
      detail: e.command.detail,
      time: e.time,
    }));
  }

  /** Redo `steps` commands from the top of the redo stack. */
  redoTo(steps: number): void {
    for (let i = 0; i < steps && this.canRedo(); i++) this.redo();
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.notify();
  }

  /** Subscribe to stack changes (for enabling/disabling UI). */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    this.listeners.forEach((l) => l());
  }
}

/** App-wide singleton history. */
export const history = new History();
