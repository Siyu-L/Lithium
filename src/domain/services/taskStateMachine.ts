import { Task, TaskStatus } from "../models";
import { AppError } from "../../util/errors";
import { arePrerequisitesMet, getMissingPrerequisites, reconcileTaskReadiness } from "./dependencyGraph";

const ALLOWED_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  pending: ["ready", "in_progress", "blocked"],
  ready: ["pending", "in_progress", "blocked"],
  in_progress: ["blocked", "under_review", "needs_revision", "completed"],
  blocked: ["ready", "pending", "in_progress"],
  under_review: ["in_progress", "needs_revision", "completed"],
  needs_revision: ["in_progress", "under_review", "blocked", "completed"],
  completed: ["in_progress", "ready"],
};

export function assertValidTransition(from: TaskStatus, to: TaskStatus): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new AppError(
      "INVALID_STATE_TRANSITION",
      `Cannot transition task from '${from}' to '${to}'.`
    );
  }
}

export interface StartTaskOptions {
  overridePrerequisites?: boolean;
  startingCheckpointId?: string;
  nowIso?: string;
}

export function startTaskTransition(
  tasks: Task[],
  taskId: string,
  activeTaskId: string | undefined,
  options: StartTaskOptions = {}
): { tasks: Task[]; startedTask: Task } {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const target = tasks.find((t) => t.id === taskId);
  if (!target) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }

  if (activeTaskId && activeTaskId !== taskId) {
    const active = tasks.find((t) => t.id === activeTaskId);
    if (active && (active.status === "in_progress" || active.status === "under_review" || active.status === "needs_revision")) {
      throw new AppError(
        "CONFLICT",
        `Task '${active.title}' is currently active (${active.status}). Complete, block, or pause it before starting another task.`
      );
    }
  }

  if (target.status === "completed") {
    throw new AppError("INVALID_STATE_TRANSITION", `Task '${target.title}' is already completed. Reopen it first if you need to revisit it.`);
  }

  if (target.status !== "in_progress") {
    assertValidTransition(target.status, "in_progress");
  }

  const prereqsMet = arePrerequisitesMet(target, tasks);
  if (!prereqsMet && !options.overridePrerequisites) {
    const missing = getMissingPrerequisites(target, tasks).map((t) => t.title);
    throw new AppError(
      "CONFLICT",
      `Task '${target.title}' has incomplete prerequisites: ${missing.join(", ")}.`,
      { details: { missingPrerequisites: missing } }
    );
  }

  const updatedTask: Task = {
    ...target,
    status: "in_progress",
    blockedReason: undefined,
    dependencyOverridden: !prereqsMet ? true : target.dependencyOverridden,
    startedAt: target.startedAt ?? nowIso,
    startingCheckpointId: target.startingCheckpointId ?? options.startingCheckpointId,
    updatedAt: nowIso,
  };

  const nextTasks = tasks.map((t) => (t.id === taskId ? updatedTask : t));
  return { tasks: nextTasks, startedTask: updatedTask };
}

export function blockTaskTransition(
  tasks: Task[],
  taskId: string,
  reason: string,
  nowIso = new Date().toISOString()
): { tasks: Task[]; blockedTask: Task } {
  const target = tasks.find((t) => t.id === taskId);
  if (!target) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }
  assertValidTransition(target.status, "blocked");
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new AppError("INVALID_STATE_TRANSITION", "Please provide a reason when marking a task blocked.");
  }

  const blockedTask: Task = {
    ...target,
    status: "blocked",
    blockedReason: trimmed,
    updatedAt: nowIso,
  };

  return {
    tasks: tasks.map((t) => (t.id === taskId ? blockedTask : t)),
    blockedTask,
  };
}

export function setTaskReviewStatus(
  tasks: Task[],
  taskId: string,
  status: "under_review" | "needs_revision" | "in_progress",
  nowIso = new Date().toISOString()
): { tasks: Task[]; updatedTask: Task } {
  const target = tasks.find((t) => t.id === taskId);
  if (!target) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }
  if (target.status !== status) {
    assertValidTransition(target.status, status);
  }

  const updatedTask: Task = {
    ...target,
    status,
    updatedAt: nowIso,
  };

  return {
    tasks: tasks.map((t) => (t.id === taskId ? updatedTask : t)),
    updatedTask,
  };
}

export function completeTaskTransition(
  tasks: Task[],
  taskId: string,
  acceptedCheckpointId: string,
  nowIso = new Date().toISOString()
): { tasks: Task[]; completedTask: Task } {
  const target = tasks.find((t) => t.id === taskId);
  if (!target) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }
  assertValidTransition(target.status, "completed");

  const completedTask: Task = {
    ...target,
    status: "completed",
    completedAt: nowIso,
    acceptedCheckpointId,
    updatedAt: nowIso,
  };

  const replaced = tasks.map((t) => (t.id === taskId ? completedTask : t));
  const reconciled = reconcileTaskReadiness(replaced, nowIso);
  return {
    tasks: reconciled,
    completedTask: reconciled.find((t) => t.id === taskId) ?? completedTask,
  };
}

export function reopenTaskTransition(
  tasks: Task[],
  taskId: string,
  nowIso = new Date().toISOString()
): { tasks: Task[]; reopenedTask: Task } {
  const target = tasks.find((t) => t.id === taskId);
  if (!target) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }
  assertValidTransition(target.status, "in_progress");

  const reopenedTask: Task = {
    ...target,
    status: "in_progress",
    completedAt: undefined,
    updatedAt: nowIso,
  };

  const replaced = tasks.map((t) => (t.id === taskId ? reopenedTask : t));
  const reconciled = reconcileTaskReadiness(replaced, nowIso);
  return {
    tasks: reconciled,
    reopenedTask: reconciled.find((t) => t.id === taskId) ?? reopenedTask,
  };
}
