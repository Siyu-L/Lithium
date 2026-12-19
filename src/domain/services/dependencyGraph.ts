import { ProjectPlan, Task } from "../models";
import { AppError } from "../../util/errors";

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
}

export function validatePlanStructure(plan: ProjectPlan, tasks: Task[]): PlanValidationResult {
  const errors: string[] = [];
  if (!plan.id || !plan.summary.trim()) {
    errors.push("Plan must have a non-empty id and summary.");
  }
  if (plan.milestones.length === 0) {
    errors.push("Plan must contain at least one milestone.");
  }

  const milestoneIds = new Set<string>();
  for (const milestone of plan.milestones) {
    if (!milestone.id || !milestone.title.trim()) {
      errors.push(`Milestone '${milestone.id || "(missing)"}' must have an id and title.`);
    }
    if (milestoneIds.has(milestone.id)) {
      errors.push(`Duplicate milestone id '${milestone.id}'.`);
    }
    milestoneIds.add(milestone.id);
  }

  const taskMap = new Map<string, Task>();
  for (const task of tasks) {
    if (!task.id || !task.title.trim()) {
      errors.push(`Task '${task.id || "(missing)"}' must have an id and title.`);
    }
    if (taskMap.has(task.id)) {
      errors.push(`Duplicate task id '${task.id}'.`);
    }
    taskMap.set(task.id, task);

    if (!milestoneIds.has(task.milestoneId)) {
      errors.push(`Task '${task.id}' references unknown milestone '${task.milestoneId}'.`);
    }
    if (!task.acceptanceCriteria || task.acceptanceCriteria.length === 0) {
      errors.push(`Task '${task.id}' must define at least one acceptance criterion.`);
    }
  }

  for (const milestone of plan.milestones) {
    for (const taskId of milestone.taskIds) {
      const task = taskMap.get(taskId);
      if (!task) {
        errors.push(`Milestone '${milestone.id}' references unknown task '${taskId}'.`);
      } else if (task.milestoneId !== milestone.id) {
        errors.push(`Task '${taskId}' milestoneId '${task.milestoneId}' disagrees with milestone '${milestone.id}'.`);
      }
    }
  }

  for (const task of tasks) {
    for (const prereqId of task.prerequisites) {
      if (prereqId === task.id) {
        errors.push(`Task '${task.id}' cannot depend on itself.`);
      } else if (!taskMap.has(prereqId)) {
        errors.push(`Task '${task.id}' references missing prerequisite '${prereqId}'.`);
      }
    }
  }

  const cycle = detectDependencyCycle(tasks);
  if (cycle) {
    errors.push(`Cyclic task dependency detected: ${cycle.join(" -> ")}.`);
  }

  return { valid: errors.length === 0, errors };
}

export function assertValidPlan(plan: ProjectPlan, tasks: Task[]): void {
  const result = validatePlanStructure(plan, tasks);
  if (!result.valid) {
    throw new AppError("INVALID_PLAN", `Invalid project plan: ${result.errors.join("; ")}`, {
      details: { errors: result.errors },
    });
  }
}

/**
 * Returns the cycle path if a dependency cycle exists, otherwise null.
 */
export function detectDependencyCycle(tasks: Task[]): string[] | null {
  const taskMap = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];

  function dfs(taskId: string): string[] | null {
    const currentState = state.get(taskId);
    if (currentState === "visiting") {
      const idx = stack.indexOf(taskId);
      return [...stack.slice(idx), taskId];
    }
    if (currentState === "visited") {
      return null;
    }

    state.set(taskId, "visiting");
    stack.push(taskId);
    const task = taskMap.get(taskId);
    if (task) {
      for (const prereqId of task.prerequisites) {
        if (taskMap.has(prereqId)) {
          const found = dfs(prereqId);
          if (found) {
            return found;
          }
        }
      }
    }
    stack.pop();
    state.set(taskId, "visited");
    return null;
  }

  for (const task of tasks) {
    if (!state.has(task.id)) {
      const found = dfs(task.id);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

export function arePrerequisitesMet(task: Task, allTasks: Task[]): boolean {
  const taskMap = new Map(allTasks.map((t) => [t.id, t]));
  return task.prerequisites.every((id) => taskMap.get(id)?.status === "completed");
}

export function getMissingPrerequisites(task: Task, allTasks: Task[]): Task[] {
  const taskMap = new Map(allTasks.map((t) => [t.id, t]));
  const missing: Task[] = [];
  for (const id of task.prerequisites) {
    const prereq = taskMap.get(id);
    if (prereq && prereq.status !== "completed") {
      missing.push(prereq);
    }
  }
  return missing;
}

/**
 * Updates `pending` <-> `ready` status across tasks based on completed prerequisites.
 */
export function reconcileTaskReadiness(tasks: Task[], nowIso: string): Task[] {
  return tasks.map((task) => {
    if (task.status !== "pending" && task.status !== "ready") {
      return task;
    }
    const met = arePrerequisitesMet(task, tasks);
    const nextStatus = met ? "ready" : "pending";
    if (nextStatus === task.status) {
      return task;
    }
    return {
      ...task,
      status: nextStatus,
      updatedAt: nowIso,
    };
  });
}

export function getNextEligibleTasks(tasks: Task[], plan?: ProjectPlan): Task[] {
  const orderedIds = plan ? plan.milestones.flatMap((m) => m.taskIds) : tasks.map((t) => t.id);
  const rank = new Map(orderedIds.map((id, i) => [id, i]));
  return tasks
    .filter((t) => (t.status === "ready" || t.status === "pending") && arePrerequisitesMet(t, tasks))
    .sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
}
