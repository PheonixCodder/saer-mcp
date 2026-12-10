import { randomUUID } from "node:crypto";

export const DEFAULT_MAX_COMPLETED_TASKS = 50;
export const DEFAULT_COMPLETED_TTL_MS = 15 * 60 * 1000;

export interface TrackedTask {
  task_id: string;
  tool: string;
  started: string;
  status: "running" | "done" | "failed";
  result?: unknown;
  error?: string;
}

interface InternalTrackedTask {
  task: TrackedTask;
  completedAtMs?: number;
}

export class TaskTracker {
  private readonly tasks = new Map<string, InternalTrackedTask>();
  private readonly maxCompleted: number;
  private readonly completedTtlMs: number;
  private readonly nowFn: () => number;

  constructor(
    private readonly patienceMs: number = 45_000,
    options?: {
      maxCompleted?: number;
      completedTtlMs?: number;
      nowFn?: () => number;
    },
  ) {
    this.maxCompleted = Math.max(1, options?.maxCompleted ?? DEFAULT_MAX_COMPLETED_TASKS);
    this.completedTtlMs = Math.max(1, options?.completedTtlMs ?? DEFAULT_COMPLETED_TTL_MS);
    this.nowFn = options?.nowFn ?? Date.now;
  }

  private pruneCompletedTasks(): void {
    const nowMs = this.nowFn();
    const completedEntries: Array<{ id: string; completedAtMs: number }> = [];

    for (const [id, entry] of this.tasks) {
      if (entry.task.status === "running") continue;
      const doneAt = entry.completedAtMs ?? nowMs;
      if (nowMs - doneAt > this.completedTtlMs) {
        this.tasks.delete(id);
      } else {
        completedEntries.push({ id, completedAtMs: doneAt });
      }
    }

    if (completedEntries.length > this.maxCompleted) {
      completedEntries.sort((a, b) => a.completedAtMs - b.completedAtMs);
      const excess = completedEntries.length - this.maxCompleted;
      for (let i = 0; i < excess; i++) {
        const oldest = completedEntries[i];
        if (oldest) this.tasks.delete(oldest.id);
      }
    }
  }

  listSummaries(): Omit<TrackedTask, "result">[] {
    this.pruneCompletedTasks();
    return [...this.tasks.values()].map(({ task }) => {
      const { result: _result, ...rest } = task;
      return rest;
    });
  }

  async runPatient<T>(tool: string, work: Promise<T>): Promise<T | {
    still_working: true;
    task_id: string;
    note: string;
  }> {
    this.pruneCompletedTasks();
    const task: TrackedTask = {
      task_id: `task-${randomUUID().slice(0, 8)}`,
      tool,
      started: new Date(this.nowFn()).toISOString(),
      status: "running",
    };
    const entry: InternalTrackedTask = { task };

    const settled = work.then(
      (result) => {
        task.status = "done";
        task.result = result;
        entry.completedAtMs = this.nowFn();
        this.pruneCompletedTasks();
      },
      (err: unknown) => {
        task.status = "failed";
        task.error = err instanceof Error ? err.message : String(err);
        entry.completedAtMs = this.nowFn();
        this.pruneCompletedTasks();
      },
    );

    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), this.patienceMs);
    });

    const winner = await Promise.race([
      settled.then(() => "settled" as const),
      late,
    ]);
    if (timer) clearTimeout(timer);

    if (winner === "settled") {
      return work;
    }

    this.tasks.set(task.task_id, entry);
    return {
      still_working: true,
      task_id: task.task_id,
      note: `SAER.PK portal call is still working. Call saer_wait with task_ids ["${task.task_id}"] to collect the result; do not repeat ${tool}.`,
    };
  }

  async waitForTasks(
    taskIds: string[] | undefined,
    timeoutSeconds: number,
    maxWaitMs: number = Math.max(1_000, this.patienceMs - 5_000),
  ): Promise<{
    finished: boolean;
    tasks: (TrackedTask | { task_id: string; status: "unknown"; note: string })[];
  }> {
    this.pruneCompletedTasks();
    const ids =
      taskIds && taskIds.length > 0
        ? taskIds
        : [...this.tasks.keys()];

    const deadline = Date.now() + Math.min(timeoutSeconds * 1_000, maxWaitMs);
    while (
      Date.now() < deadline &&
      ids.some((id) => this.tasks.get(id)?.task.status === "running")
    ) {
      await new Promise((r) => setTimeout(r, 200));
    }

    const resolved = ids.map(
      (id) =>
        this.tasks.get(id)?.task ?? {
          task_id: id,
          status: "unknown" as const,
          note: "This saer-mcp process restarted since that task_id was issued.",
        },
    );
    const finished = resolved.every((t) => t.status !== "running");
    this.pruneCompletedTasks();
    return { finished, tasks: resolved };
  }
}
