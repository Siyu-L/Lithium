import * as crypto from "node:crypto";
import { CURRENT_SCHEMA_VERSION, ProjectState } from "../domain/models";
import { createSampleProjectState } from "../domain/services/samplePlan";
import { PROMPT_VERSIONS } from "../ai/promptBuilder";
import { materializePlanDto, parseGeneratedPlan } from "../ai/schemas/projectPlan.schema";
import { AppError } from "../util/errors";
import { mergeDiscoveredProfiles } from "../verification/verificationProfileStore";
import { AppContext } from "./appContext";

export async function createSampleProject(ctx: AppContext): Promise<ProjectState> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const sample = createSampleProjectState(workspaceRoot, ctx.config.getWorkspaceName());
  sample.project.acceptancePolicy = ctx.config.getAcceptancePolicy();

  const inventory = await ctx.inspector.inspect(workspaceRoot, {
    excludeGlobs: ctx.config.getContextBudget().excludeGlobs,
    defaultTimeoutMs: ctx.config.getDefaultTimeoutMs(),
  });
  sample.verificationProfiles = mergeDiscoveredProfiles([], inventory.suggestedVerificationProfiles);
  sample.project.verificationProfileIds = sample.verificationProfiles.map((p) => p.id);

  const baselineCheckpoint = await ctx.checkpointManager.createCheckpoint({
    projectId: sample.project.id,
    workspaceRoot,
    status: "baseline",
    excludeGlobs: ctx.config.getContextBudget().excludeGlobs,
  });
  sample.checkpoints.push(baselineCheckpoint);

  return ctx.saveState(sample);
}

export async function createProjectPlan(
  ctx: AppContext,
  params: {
    goal: string;
    constraints?: string[];
    selectedContextPaths?: string[];
  }
): Promise<ProjectState> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const trimmedGoal = params.goal.trim();
  if (!trimmedGoal) {
    throw new AppError("INVALID_PLAN", "Project goal cannot be empty.");
  }

  const existingState = ctx.getState();
  const budget = ctx.config.getContextBudget();
  const inventory = await ctx.inspector.inspect(workspaceRoot, {
    excludeGlobs: budget.excludeGlobs,
    defaultTimeoutMs: ctx.config.getDefaultTimeoutMs(),
  });

  const meta = ctx.aiOrchestrator.getCurrentProviderMetadata();
  const now = new Date().toISOString();
  const projectId = existingState?.project.id ?? crypto.randomUUID();
  const candidateProject = existingState?.project ?? {
    id: projectId,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    workspaceUri: workspaceRoot,
    name: ctx.config.getWorkspaceName(),
    goal: trimmedGoal,
    constraints: params.constraints ?? [],
    createdAt: now,
    updatedAt: now,
    activePlanVersion: 1,
    acceptancePolicy: ctx.config.getAcceptancePolicy(),
    verificationProfileIds: [],
    dataSharingConsented: false,
  };

  const consented = await ctx.approvalService.ensureDataSharingConsent(
    candidateProject,
    meta.providerName,
    meta.modelId || "(configured model)"
  );
  if (!consented) {
    throw new AppError("SECURITY_BLOCKED", "Project context sharing was declined by the user.");
  }

  const contextBundle =
    params.selectedContextPaths && params.selectedContextPaths.length > 0
      ? await ctx.contextSelector.selectFiles(workspaceRoot, params.selectedContextPaths, budget)
      : undefined;

  const existingCompleted = existingState
    ? existingState.tasks.filter((t) => t.status === "completed")
    : [];
  const existingTasksSummary =
    existingCompleted.length > 0
      ? existingCompleted.map((t) => `- [${t.id}] ${t.title} (completed)`).join("\n")
      : undefined;

  const controller = ctx.cancellation.start("plan");
  try {
    const messages = ctx.promptBuilder.buildPlanPrompt({
      goal: trimmedGoal,
      constraints: params.constraints ?? candidateProject.constraints,
      inventory,
      contextFiles: contextBundle,
      existingTasksSummary,
    });

    const { result: dto } = await ctx.aiOrchestrator.generateStructured(
      {
        operationName: `createProjectPlan:${PROMPT_VERSIONS.plan}`,
        messages,
        signal: controller.signal,
      },
      parseGeneratedPlan
    );

    const nextVersion = existingState
      ? Math.max(...existingState.plans.map((p) => p.version), 0) + 1
      : 1;
    const planId = crypto.randomUUID();
    const { plan, tasks: newTasks } = materializePlanDto({
      dto,
      planId,
      projectId,
      version: nextVersion,
      nowIso: now,
    });

    // Preserve completed tasks if regenerating an existing project plan
    const completedIds = new Set(existingCompleted.map((t) => t.id));
    const mergedTasks = [
      ...existingCompleted,
      ...newTasks.filter((t) => !completedIds.has(t.id)),
    ];

    const profiles = mergeDiscoveredProfiles(
      existingState?.verificationProfiles ?? [],
      inventory.suggestedVerificationProfiles
    );

    const baselineCheckpoint =
      existingState && existingState.checkpoints.length > 0
        ? undefined
        : await ctx.checkpointManager.createCheckpoint({
            projectId,
            workspaceRoot,
            status: "baseline",
            excludeGlobs: budget.excludeGlobs,
            signal: controller.signal,
          });

    const nextState: ProjectState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      project: {
        ...candidateProject,
        goal: trimmedGoal,
        constraints: params.constraints ?? candidateProject.constraints,
        summary: dto.projectSummary,
        updatedAt: now,
        activePlanVersion: existingState ? existingState.project.activePlanVersion : nextVersion,
        verificationProfileIds: profiles.map((p) => p.id),
        dataSharingConsented: true,
      },
      plans: [...(existingState?.plans ?? []), plan],
      tasks: mergedTasks,
      assistanceSessions: existingState?.assistanceSessions ?? [],
      submissions: existingState?.submissions ?? [],
      reviews: existingState?.reviews ?? [],
      verificationProfiles: profiles,
      verificationRuns: existingState?.verificationRuns ?? [],
      checkpoints: baselineCheckpoint
        ? [...(existingState?.checkpoints ?? []), baselineCheckpoint]
        : existingState?.checkpoints ?? [],
      regressionEvents: existingState?.regressionEvents ?? [],
      regressionInvestigations: existingState?.regressionInvestigations ?? [],
    };

    return await ctx.saveState(nextState);
  } finally {
    ctx.cancellation.complete("plan", controller);
  }
}
