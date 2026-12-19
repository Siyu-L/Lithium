import * as crypto from "node:crypto";
import { ProposedEdit } from "../../domain/models";
import { AppError } from "../../util/errors";
import {
  asNonEmptyString,
  asOptionalString,
  asOptionalStringArray,
  isPlainObject,
} from "./schemaUtils";

export const TASK_HELP_SCHEMA_VERSION = "task-help-v1";

export interface TaskHelpDto {
  schemaVersion: string;
  explanation: string;
  concepts: string[];
  hints: string[];
  nextQuestions: string[];
  proposedEdits: ProposedEdit[];
}

export function parseTaskHelpResponse(raw: unknown): TaskHelpDto {
  if (!isPlainObject(raw)) {
    throw new AppError("AI_INVALID_RESPONSE", "Task help response must be a JSON object.");
  }

  const explanation = asNonEmptyString(raw.explanation ?? raw.response, "explanation");
  const concepts = asOptionalStringArray(raw.concepts);
  const hints = asOptionalStringArray(raw.hints);
  const nextQuestions = asOptionalStringArray(raw.nextQuestions);

  const rawEdits = Array.isArray(raw.proposedEdits) ? raw.proposedEdits : [];
  const proposedEdits: ProposedEdit[] = rawEdits
    .filter((e): e is Record<string, unknown> => isPlainObject(e))
    .map((e, idx) => ({
      id: asOptionalString(e.id) ?? `edit-${crypto.randomUUID().slice(0, 8)}-${idx}`,
      relativePath: asNonEmptyString(e.relativePath, `proposedEdits[${idx}].relativePath`),
      description: asOptionalString(e.description) ?? "Proposed edit",
      originalSnippet: asOptionalString(e.originalSnippet),
      proposedContent: asNonEmptyString(e.proposedContent, `proposedEdits[${idx}].proposedContent`),
      status: "pending" as const,
    }));

  return {
    schemaVersion: asOptionalString(raw.schemaVersion) ?? TASK_HELP_SCHEMA_VERSION,
    explanation,
    concepts,
    hints,
    nextQuestions,
    proposedEdits,
  };
}
