import {
  CriterionResult,
  CriterionStatus,
  FindingSeverity,
  ReviewDecision,
  ReviewFinding,
} from "../../domain/models";
import { AppError } from "../../util/errors";
import {
  asNonEmptyString,
  asOptionalString,
  asOptionalStringArray,
  isPlainObject,
} from "./schemaUtils";

export const CODE_REVIEW_SCHEMA_VERSION = "code-review-v1";

export interface CodeReviewDto {
  schemaVersion: string;
  decision: ReviewDecision;
  summary: string;
  criteria: CriterionResult[];
  findings: ReviewFinding[];
  verification: string;
  learning_feedback: string[];
  next_actions: string[];
  confidenceNotes?: string;
}

const VALID_DECISIONS = new Set<ReviewDecision>(["accepted", "needs_revision", "needs_human_review"]);
const VALID_CRITERION_STATUS = new Set<CriterionStatus>(["pass", "fail", "uncertain"]);
const VALID_SEVERITIES = new Set<FindingSeverity>(["error", "warning", "info"]);

export function parseCodeReviewResponse(raw: unknown): CodeReviewDto {
  if (!isPlainObject(raw)) {
    throw new AppError("AI_INVALID_RESPONSE", "Code review response must be a JSON object.");
  }

  const decisionRaw = asNonEmptyString(raw.decision, "decision") as ReviewDecision;
  if (!VALID_DECISIONS.has(decisionRaw)) {
    throw new AppError(
      "AI_INVALID_RESPONSE",
      `Code review 'decision' must be one of accepted, needs_revision, needs_human_review (got '${decisionRaw}').`
    );
  }

  const summary = asNonEmptyString(raw.summary, "summary");
  const rawCriteria = Array.isArray(raw.criteria) ? raw.criteria : [];
  const criteria: CriterionResult[] = rawCriteria.map((c, idx) => {
    if (!isPlainObject(c)) {
      throw new AppError("AI_INVALID_RESPONSE", `Review criterion at index ${idx} must be an object.`);
    }
    const statusRaw = asNonEmptyString(c.status, `criteria[${idx}].status`) as CriterionStatus;
    if (!VALID_CRITERION_STATUS.has(statusRaw)) {
      throw new AppError(
        "AI_INVALID_RESPONSE",
        `Criterion status must be pass, fail, or uncertain (got '${statusRaw}').`
      );
    }
    return {
      criterionId: asOptionalString(c.criterionId ?? c.id) ?? `criterion-${idx + 1}`,
      description: asOptionalString(c.description) ?? "",
      status: statusRaw,
      explanation: asNonEmptyString(c.explanation, `criteria[${idx}].explanation`),
    };
  });

  const rawFindings = Array.isArray(raw.findings) ? raw.findings : [];
  const findings: ReviewFinding[] = rawFindings
    .filter((f): f is Record<string, unknown> => isPlainObject(f))
    .map((f, idx) => {
      const sevRaw = (asOptionalString(f.severity) ?? "info") as FindingSeverity;
      const severity = VALID_SEVERITIES.has(sevRaw) ? sevRaw : "info";
      return {
        severity,
        explanation: asNonEmptyString(f.explanation, `findings[${idx}].explanation`),
        filePath: asOptionalString(f.filePath),
        startLine: typeof f.startLine === "number" && Number.isFinite(f.startLine) ? f.startLine : undefined,
        endLine: typeof f.endLine === "number" && Number.isFinite(f.endLine) ? f.endLine : undefined,
        suggestedNextStep: asOptionalString(f.suggestedNextStep) ?? "Inspect and address this finding.",
      };
    });

  return {
    schemaVersion: asOptionalString(raw.schemaVersion) ?? CODE_REVIEW_SCHEMA_VERSION,
    decision: decisionRaw,
    summary,
    criteria,
    findings,
    verification: asOptionalString(raw.verification) ?? "No verification evidence supplied.",
    learning_feedback: asOptionalStringArray(raw.learning_feedback ?? raw.learningFeedback),
    next_actions: asOptionalStringArray(raw.next_actions ?? raw.nextActions),
    confidenceNotes: asOptionalString(raw.confidenceNotes ?? raw.confidence),
  };
}
