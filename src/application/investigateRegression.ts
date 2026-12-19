import * as crypto from "node:crypto";
import { ProjectState, RegressionInvestigation, RegressionStatus } from "../domain/models";
import { PROMPT_VERSIONS } from "../ai/promptBuilder";
import { parseRegressionReportResponse } from "../ai/schemas/regressionReport.schema";
import { AppError } from "../util/errors";
import { AppContext } from "./appContext";

export async function investigateRegression(
  ctx: AppContext,
  regressionEventId: string
): Promise<{ state: ProjectState; investigation: RegressionInvestigation }> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const state = ctx.requireState();
  const event = state.regressionEvents.find((e) => e.id === regressionEventId);
  if (!event) {
    throw new AppError("NOT_FOUND", `Regression event '${regressionEventId}' not found.`);
  }

  const meta = ctx.aiOrchestrator.getCurrentProviderMetadata();
  const consented = await ctx.approvalService.ensureDataSharingConsent(
    state.project,
    meta.providerName,
    meta.modelId || "(configured model)"
  );
  if (!consented) {
    throw new AppError("SECURITY_BLOCKED", "Project context sharing was declined by the user.");
  }

  const pkg = await ctx.regressionDetector.buildInvestigationPackage(state, event, ctx.artifactStore);

  let intervalDiff: string | undefined;
  const isGit = await ctx.gitAdapter.isGitRepo(workspaceRoot).catch(() => false);
  if (isGit && pkg.lastPassingCheckpoint?.gitHeadSha) {
    const diffRes = await ctx.gitAdapter
      .getDiffSinceCommit(workspaceRoot, pkg.lastPassingCheckpoint.gitHeadSha)
      .catch(() => undefined);
    if (diffRes?.diff) {
      intervalDiff = ctx.secretScanner.scanText("interval.diff", diffRes.diff).redactedContent;
    }
  }

  const controller = ctx.cancellation.start(`regression:${event.id}`);
  try {
    const messages = ctx.promptBuilder.buildRegressionPrompt({
      project: state.project,
      pkg,
      intervalDiff,
    });

    const { result: dto, modelId } = await ctx.aiOrchestrator.generateStructured(
      {
        operationName: `investigateRegression:${PROMPT_VERSIONS.regression}`,
        messages,
        signal: controller.signal,
      },
      parseRegressionReportResponse
    );

    const now = new Date().toISOString();
    const investigation: RegressionInvestigation = {
      id: crypto.randomUUID(),
      regressionEventId: event.id,
      summary: dto.summary,
      suspectedCauses: dto.suspectedCauses,
      relevantLocations: dto.relevantLocations,
      diagnosticSteps: dto.diagnosticSteps,
      gitBisectGuidance: dto.gitBisectGuidance,
      uncertaintyNotes: dto.uncertaintyNotes,
      modelId,
      promptVersion: PROMPT_VERSIONS.regression,
      createdAt: now,
    };

    const artifact = await ctx.artifactStore.writeTextArtifact(
      "investigations",
      investigation.id,
      JSON.stringify(investigation, null, 2)
    );

    const updatedEvents = state.regressionEvents.map((e) =>
      e.id === event.id
        ? { ...e, status: "investigating" as const, investigationRef: artifact.ref }
        : e
    );

    const nextState = await ctx.saveState({
      ...state,
      project: { ...state.project, dataSharingConsented: true, updatedAt: now },
      regressionEvents: updatedEvents,
      regressionInvestigations: [...state.regressionInvestigations, investigation],
    });

    return { state: nextState, investigation };
  } finally {
    ctx.cancellation.complete(`regression:${event.id}`, controller);
  }
}

export async function updateRegressionStatus(
  ctx: AppContext,
  regressionEventId: string,
  status: RegressionStatus
): Promise<ProjectState> {
  const state = ctx.requireState();
  const event = state.regressionEvents.find((e) => e.id === regressionEventId);
  if (!event) {
    throw new AppError("NOT_FOUND", `Regression event '${regressionEventId}' not found.`);
  }

  const now = new Date().toISOString();
  const updatedEvents = state.regressionEvents.map((e) =>
    e.id === regressionEventId
      ? {
          ...e,
          status,
          resolvedAt: status === "resolved" || status === "not-a-regression" ? now : undefined,
        }
      : e
  );

  return ctx.saveState({
    ...state,
    project: { ...state.project, updatedAt: now },
    regressionEvents: updatedEvents,
  });
}
