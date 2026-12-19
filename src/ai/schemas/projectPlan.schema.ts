import { Milestone, ProjectPlan, Task } from "../../domain/models";
import { validatePlanStructure } from "../../domain/services/dependencyGraph";
import { AppError } from "../../util/errors";
import {
  asNonEmptyString,
  asOptionalString,
  asOptionalStringArray,
  isPlainObject,
} from "./schemaUtils";

export const PLAN_SCHEMA_VERSION = "project-plan-v1";

export interface GeneratedPlanDto {
  schemaVersion: string;
  projectSummary: string;
  milestones: Array<{
    id: string;
    title: string;
    description: string;
    taskIds: string[];
  }>;
  tasks: Array<{
    id: string;
    milestoneId: string;
    title: string;
    description: string;
    rationale: string;
    learningObjectives: string[];
    prerequisites: string[];
    expectedOutcome?: string;
    estimatedScope?: "small" | "medium" | "large";
    relevantFiles: string[];
    acceptanceCriteria: Array<{
      id: string;
      description: string;
      required: boolean;
    }>;
    suggestedVerification: Array<{
      label: string;
      command?: string;
      manualSteps?: string;
    }>;
  }>;
}

export function parseGeneratedPlan(raw: unknown): GeneratedPlanDto {
  if (!isPlainObject(raw)) {
    throw new AppError("AI_INVALID_RESPONSE", "Project plan output must be a JSON object.");
  }

  const projectSummary = asNonEmptyString(raw.projectSummary ?? raw.summary, "projectSummary");
  if (!Array.isArray(raw.milestones) || raw.milestones.length === 0) {
    throw new AppError("AI_INVALID_RESPONSE", "Project plan must contain a non-empty 'milestones' array.");
  }
  if (!Array.isArray(raw.tasks) || raw.tasks.length === 0) {
    throw new AppError("AI_INVALID_RESPONSE", "Project plan must contain a non-empty 'tasks' array.");
  }

  const milestones = raw.milestones.map((m, idx) => {
    if (!isPlainObject(m)) {
      throw new AppError("AI_INVALID_RESPONSE", `Milestone at index ${idx} must be an object.`);
    }
    return {
      id: asNonEmptyString(m.id, `milestones[${idx}].id`),
      title: asNonEmptyString(m.title, `milestones[${idx}].title`),
      description: asOptionalString(m.description) ?? "",
      taskIds: asOptionalStringArray(m.taskIds),
    };
  });

  const tasks = raw.tasks.map((t, idx) => {
    if (!isPlainObject(t)) {
      throw new AppError("AI_INVALID_RESPONSE", `Task at index ${idx} must be an object.`);
    }
    const rawCriteria = Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria : [];
    if (rawCriteria.length === 0) {
      throw new AppError(
        "AI_INVALID_RESPONSE",
        `Task '${String(t.id ?? idx)}' must include at least one acceptanceCriterion.`
      );
    }

    const acceptanceCriteria = rawCriteria.map((c, cIdx) => {
      if (typeof c === "string" && c.trim()) {
        return {
          id: `${String(t.id ?? idx)}-ac-${cIdx + 1}`,
          description: c.trim(),
          required: true,
        };
      }
      if (!isPlainObject(c)) {
        throw new AppError("AI_INVALID_RESPONSE", `Invalid acceptance criterion in task ${idx}.`);
      }
      return {
        id: asOptionalString(c.id) ?? `${String(t.id ?? idx)}-ac-${cIdx + 1}`,
        description: asNonEmptyString(c.description, `tasks[${idx}].acceptanceCriteria[${cIdx}].description`),
        required: typeof c.required === "boolean" ? c.required : true,
      };
    });

    const rawVerify = Array.isArray(t.suggestedVerification) ? t.suggestedVerification : [];
    const suggestedVerification = rawVerify
      .filter((v): v is Record<string, unknown> => isPlainObject(v))
      .map((v, vIdx) => ({
        label: asOptionalString(v.label) ?? `Verification step ${vIdx + 1}`,
        command: asOptionalString(v.command),
        manualSteps: asOptionalString(v.manualSteps),
      }));

    const scopeRaw = asOptionalString(t.estimatedScope);
    const estimatedScope: "small" | "medium" | "large" | undefined =
      scopeRaw === "small" || scopeRaw === "medium" || scopeRaw === "large" ? scopeRaw : undefined;

    return {
      id: asNonEmptyString(t.id, `tasks[${idx}].id`),
      milestoneId: asNonEmptyString(t.milestoneId, `tasks[${idx}].milestoneId`),
      title: asNonEmptyString(t.title, `tasks[${idx}].title`),
      description: asNonEmptyString(t.description, `tasks[${idx}].description`),
      rationale: asOptionalString(t.rationale) ?? "Supports the milestone objective.",
      learningObjectives: asOptionalStringArray(t.learningObjectives),
      prerequisites: asOptionalStringArray(t.prerequisites),
      expectedOutcome: asOptionalString(t.expectedOutcome),
      estimatedScope,
      relevantFiles: asOptionalStringArray(t.relevantFiles),
      acceptanceCriteria,
      suggestedVerification,
    };
  });

  // Backfill milestone.taskIds if omitted by model while task.milestoneId is populated
  for (const m of milestones) {
    if (m.taskIds.length === 0) {
      m.taskIds = tasks.filter((t) => t.milestoneId === m.id).map((t) => t.id);
    }
  }

  return {
    schemaVersion: asOptionalString(raw.schemaVersion) ?? PLAN_SCHEMA_VERSION,
    projectSummary,
    milestones,
    tasks,
  };
}

export function materializePlanDto(params: {
  dto: GeneratedPlanDto;
  planId: string;
  projectId: string;
  version: number;
  nowIso?: string;
}): { plan: ProjectPlan; tasks: Task[] } {
  const now = params.nowIso ?? new Date().toISOString();
  const milestones: Milestone[] = params.dto.milestones.map((m) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    taskIds: [...m.taskIds],
  }));

  const tasks: Task[] = params.dto.tasks.map((t) => ({
    id: t.id,
    milestoneId: t.milestoneId,
    title: t.title,
    description: t.description,
    rationale: t.rationale,
    learningObjectives: t.learningObjectives,
    prerequisites: t.prerequisites,
    acceptanceCriteria: t.acceptanceCriteria,
    suggestedVerification: t.suggestedVerification,
    relevantFiles: t.relevantFiles,
    expectedOutcome: t.expectedOutcome,
    estimatedScope: t.estimatedScope,
    status: t.prerequisites.length === 0 ? "ready" : "pending",
    createdAt: now,
    updatedAt: now,
  }));

  const plan: ProjectPlan = {
    id: params.planId,
    projectId: params.projectId,
    version: params.version,
    summary: params.dto.projectSummary,
    milestones,
    createdAt: now,
    status: "draft",
  };

  const validation = validatePlanStructure(plan, tasks);
  if (!validation.valid) {
    throw new AppError(
      "AI_INVALID_RESPONSE",
      `Generated plan failed structural validation: ${validation.errors.join("; ")}`,
      { details: { errors: validation.errors } }
    );
  }

  return { plan, tasks };
}
