import { randomUUID } from "node:crypto";

export interface TrackedTask {
  task_id: string;
  tool: string;
  started: string;
  status: "running" | "done" | "failed";
  result?: unknown;
  error?: string;
}

export class TaskTracker {
  private readonly tasks = new Map<string, TrackedTask>();

  constructor(private readonly patienceMs: number = 45_000) {}

  listSummaries(): Omit<TrackedTask, "result">[] {
    return [...this.tasks.values()].map(({ result: _result, ...rest }) => rest);
  }

  async runPatient<T>(tool: string, work: Promise<T>): Promise<T | {
    still_working: true;
    task_id: string;
    note: string;
  }> {
    const task: TrackedTask = {
      task_id: `task-${randomUUID().slice(0, 8)}`,
      tool,
      started: new Date().toISOString(),
      status: "running",
    };

    const settled = work.then(
      (result) => {
        task.status = "done";
        task.result = result;
      },
      (err: unknown) => {
        task.status = "failed";
        task.error = err instanceof Error ? err.message : String(err);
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

    this.tasks.set(task.task_id, task);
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
    const ids =
      taskIds && taskIds.length > 0
        ? taskIds
        : [...this.tasks.keys()];

    const deadline = Date.now() + Math.min(timeoutSeconds * 1_000, maxWaitMs);
    while (
      Date.now() < deadline &&
      ids.some((id) => this.tasks.get(id)?.status === "running")
    ) {
      await new Promise((r) => setTimeout(r, 200));
    }

    const resolved = ids.map(
      (id) =>
        this.tasks.get(id) ?? {
          task_id: id,
          status: "unknown" as const,
          note: "This saer-mcp process restarted since that task_id was issued.",
        },
    );
    const finished = resolved.every((t) => t.status !== "running");
    return { finished, tasks: resolved };
  }
}
