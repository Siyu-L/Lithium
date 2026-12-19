import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  AssistanceMessage,
  AssistanceSession,
  HelpLevel,
  ProjectState,
} from "../domain/models";
import { PROMPT_VERSIONS } from "../ai/promptBuilder";
import { parseTaskHelpResponse } from "../ai/schemas/taskHelp.schema";
import { AppError } from "../util/errors";
import { atomicWriteFile, ensureDir, resolveWithinRoot } from "../util/fsUtils";
import { AppContext } from "./appContext";

export async function requestTaskHelp(
  ctx: AppContext,
  params: {
    taskId: string;
    question: string;
    level: HelpLevel;
    extraContextPaths?: string[];
  }
): Promise<{ state: ProjectState; session: AssistanceSession; reply: AssistanceMessage }> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const state = ctx.requireState();
  const task = state.tasks.find((t) => t.id === params.taskId);
  if (!task) {
    throw new AppError("NOT_FOUND", `Task '${params.taskId}' not found.`);
  }
  const question = params.question.trim();
  if (!question) {
    throw new AppError("INVALID_STATE_TRANSITION", "Question cannot be empty.");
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

  const budget = ctx.config.getContextBudget();
  const candidateFiles = Array.from(
    new Set([...task.relevantFiles, ...(params.extraContextPaths ?? [])])
  );
  const contextBundle =
    candidateFiles.length > 0
      ? await ctx.contextSelector.selectFiles(workspaceRoot, candidateFiles, budget)
      : undefined;

  const existingSession = state.assistanceSessions.find((s) => s.taskId === task.id);
  const now = new Date().toISOString();
  const session: AssistanceSession = existingSession ?? {
    id: crypto.randomUUID(),
    taskId: task.id,
    level: params.level,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };

  const userMsg: AssistanceMessage = {
    id: crypto.randomUUID(),
    role: "user",
    content: question,
    level: params.level,
    createdAt: now,
    contextRefs: contextBundle?.files.map((f) => f.relativePath),
  };

  const controller = ctx.cancellation.start(`help:${task.id}`);
  try {
    const { messages } = ctx.promptBuilder.buildTaskHelpPrompt({
      project: state.project,
      task,
      level: params.level,
      userQuestion: question,
      history: session.messages,
      contextBundle,
    });

    const { result: dto } = await ctx.aiOrchestrator.generateStructured(
      {
        operationName: `requestTaskHelp:${PROMPT_VERSIONS.help}`,
        messages,
        signal: controller.signal,
      },
      parseTaskHelpResponse
    );

    const replyNow = new Date().toISOString();
    const reply: AssistanceMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      content: dto.explanation,
      level: params.level,
      createdAt: replyNow,
      contextRefs: contextBundle?.files.map((f) => f.relativePath),
      concepts: dto.concepts,
      hints: dto.hints,
      proposedEdits: dto.proposedEdits.length > 0 ? dto.proposedEdits : undefined,
    };

    const updatedSession: AssistanceSession = {
      ...session,
      level: params.level,
      messages: [...session.messages, userMsg, reply],
      updatedAt: replyNow,
    };

    const nextSessions = existingSession
      ? state.assistanceSessions.map((s) => (s.id === session.id ? updatedSession : s))
      : [...state.assistanceSessions, updatedSession];

    const nextState = await ctx.saveState({
      ...state,
      project: { ...state.project, dataSharingConsented: true, updatedAt: replyNow },
      assistanceSessions: nextSessions,
    });

    return { state: nextState, session: updatedSession, reply };
  } finally {
    ctx.cancellation.complete(`help:${task.id}`, controller);
  }
}

export async function applyProposedEdit(
  ctx: AppContext,
  params: { sessionId: string; messageId: string; editId: string; approvedByUser: boolean }
): Promise<ProjectState> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const state = ctx.requireState();
  const session = state.assistanceSessions.find((s) => s.id === params.sessionId);
  if (!session) {
    throw new AppError("NOT_FOUND", "Assistance session not found.");
  }
  const msg = session.messages.find((m) => m.id === params.messageId);
  const edit = msg?.proposedEdits?.find((e) => e.id === params.editId);
  if (!msg || !edit) {
    throw new AppError("NOT_FOUND", "Proposed edit not found.");
  }
  if (!params.approvedByUser) {
    throw new AppError("SECURITY_BLOCKED", "Applying AI-proposed file edits requires explicit user approval.");
  }

  ctx.approvalService.assertWorkspaceTrusted("apply proposed file edits");
  const targetPath = resolveWithinRoot(workspaceRoot, edit.relativePath);
  await ensureDir(path.dirname(targetPath));
  await atomicWriteFile(targetPath, edit.proposedContent);

  const now = new Date().toISOString();
  const nextSessions = state.assistanceSessions.map((s) => {
    if (s.id !== session.id) {
      return s;
    }
    return {
      ...s,
      updatedAt: now,
      messages: s.messages.map((m) => {
        if (m.id !== msg.id || !m.proposedEdits) {
          return m;
        }
        return {
          ...m,
          proposedEdits: m.proposedEdits.map((e) =>
            e.id === edit.id ? { ...e, status: "applied" as const } : e
          ),
        };
      }),
    };
  });

  return ctx.saveState({
    ...state,
    project: { ...state.project, updatedAt: now },
    assistanceSessions: nextSessions,
  });
}

export async function rejectProposedEdit(
  ctx: AppContext,
  params: { sessionId: string; messageId: string; editId: string }
): Promise<ProjectState> {
  const state = ctx.requireState();
  const now = new Date().toISOString();
  const nextSessions = state.assistanceSessions.map((s) => {
    if (s.id !== params.sessionId) {
      return s;
    }
    return {
      ...s,
      updatedAt: now,
      messages: s.messages.map((m) => {
        if (m.id !== params.messageId || !m.proposedEdits) {
          return m;
        }
        return {
          ...m,
          proposedEdits: m.proposedEdits.map((e) =>
            e.id === params.editId ? { ...e, status: "rejected" as const } : e
          ),
        };
      }),
    };
  });

  return ctx.saveState({
    ...state,
    project: { ...state.project, updatedAt: now },
    assistanceSessions: nextSessions,
  });
}

export async function readFilePreviewForEdit(
  workspaceRoot: string,
  relativePath: string
): Promise<string | null> {
  const full = resolveWithinRoot(workspaceRoot, relativePath);
  return fs.readFile(full, "utf8").catch(() => null);
}
