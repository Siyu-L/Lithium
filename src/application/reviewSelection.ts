import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { CodeReview, CodeSubmission, ProjectState } from "../domain/models";
import { PROMPT_VERSIONS } from "../ai/promptBuilder";
import { parseCodeReviewResponse } from "../ai/schemas/codeReview.schema";
import { AppError } from "../util/errors";
import { resolveWithinRoot, truncateWithMarker } from "../util/fsUtils";
import { AppContext } from "./appContext";

export async function reviewSelection(
  ctx: AppContext,
  params: {
    relativePath: string;
    languageId: string;
    selectedText: string;
    startLine: number;
    startColumn: number;
    endLine: number;
    endColumn: number;
    userIntent?: string;
    taskId?: string;
  }
): Promise<{ state: ProjectState; submission: CodeSubmission; review: CodeReview }> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const state = ctx.requireState();

  if (!params.selectedText.trim()) {
    throw new AppError("INVALID_STATE_TRANSITION", "Selected text is empty.");
  }

  if (ctx.secretScanner.isSensitivePath(params.relativePath)) {
    throw new AppError(
      "SECURITY_BLOCKED",
      `Refusing to submit selection from sensitive file '${params.relativePath}'.`
    );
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

  const taskId = params.taskId ?? state.project.activeTaskId;
  const task = taskId ? state.tasks.find((t) => t.id === taskId) : undefined;

  // Gather bounded surrounding context from the file
  const fullPath = resolveWithinRoot(workspaceRoot, params.relativePath);
  const fullFileText = await fs.readFile(fullPath, "utf8").catch(() => "");
  const lines = fullFileText ? fullFileText.split(/\r?\n/) : [];
  const contextStart = Math.max(0, params.startLine - 1 - 25);
  const contextEnd = Math.min(lines.length, params.endLine + 25);
  const surroundingExcerpt = lines
    .slice(contextStart, contextEnd)
    .map((line, i) => `${contextStart + i + 1}: ${line}`)
    .join("\n");

  const budget = ctx.config.getContextBudget();
  const combinedRaw = [
    `--- SELECTED CODE (${params.relativePath}:${params.startLine}-${params.endLine}) ---`,
    params.selectedText,
    surroundingExcerpt ? `\n--- SURROUNDING FILE CONTEXT (lines ${contextStart + 1}-${contextEnd}) ---\n${surroundingExcerpt}` : "",
  ].join("\n");

  const bounded = truncateWithMarker(combinedRaw, budget.maxFileBytes, params.relativePath);
  const scanned = ctx.secretScanner.scanText(params.relativePath, bounded.text);

  const submissionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const artifact = await ctx.artifactStore.writeTextArtifact("submissions", submissionId, scanned.redactedContent);

  const submission: CodeSubmission = {
    id: submissionId,
    projectId: state.project.id,
    taskId: task?.id,
    type: "selection",
    createdAt: now,
    files: [
      {
        relativePath: params.relativePath,
        changeType: "selection",
        diffOrContentRef: artifact.ref,
        byteSize: artifact.byteSize,
        truncated: bounded.truncated,
      },
    ],
    artifactUri: artifact.ref,
    selection: {
      relativePath: params.relativePath,
      languageId: params.languageId,
      startLine: params.startLine,
      startColumn: params.startColumn,
      endLine: params.endLine,
      endColumn: params.endColumn,
    },
    userIntent: params.userIntent,
    verificationRunIds: [],
    secretFindings: scanned.findings,
    gitAvailable: await ctx.gitAdapter.isGitRepo(workspaceRoot).catch(() => false),
  };

  const controller = ctx.cancellation.start("review-selection");
  try {
    const messages = ctx.promptBuilder.buildReviewPrompt({
      project: state.project,
      task,
      submission,
      fileContents: [
        {
          relativePath: params.relativePath,
          changeType: "selection",
          content: scanned.redactedContent,
        },
      ],
      verificationRuns: [],
      verificationOutputs: new Map(),
    });

    const { result: dto, modelId } = await ctx.aiOrchestrator.generateStructured(
      {
        operationName: `reviewSelection:${PROMPT_VERSIONS.review}`,
        messages,
        signal: controller.signal,
      },
      parseCodeReviewResponse
    );

    const reviewNow = new Date().toISOString();
    const review: CodeReview = {
      id: crypto.randomUUID(),
      submissionId: submission.id,
      taskId: task?.id,
      submissionType: "selection",
      decision: dto.decision,
      summary: dto.summary,
      criteriaResults: dto.criteria,
      findings: dto.findings,
      verificationSummary: dto.verification,
      learningFeedback: dto.learning_feedback,
      nextActions: dto.next_actions,
      confidenceNotes: dto.confidenceNotes,
      modelId,
      promptVersion: PROMPT_VERSIONS.review,
      createdAt: reviewNow,
    };

    // Advisory selection review MUST NOT complete the task
    const nextState = await ctx.saveState({
      ...state,
      project: { ...state.project, dataSharingConsented: true, updatedAt: reviewNow },
      submissions: [...state.submissions, submission],
      reviews: [...state.reviews, review],
    });

    return { state: nextState, submission, review };
  } finally {
    ctx.cancellation.complete("review-selection", controller);
  }
}
