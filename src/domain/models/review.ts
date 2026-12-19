export type ReviewDecision = "accepted" | "needs_revision" | "needs_human_review";
export type CriterionStatus = "pass" | "fail" | "uncertain";
export type FindingSeverity = "error" | "warning" | "info";

export interface CriterionResult {
  criterionId: string;
  description: string;
  status: CriterionStatus;
  explanation: string;
}

export interface ReviewFinding {
  severity: FindingSeverity;
  explanation: string;
  filePath?: string;
  startLine?: number;
  endLine?: number;
  suggestedNextStep: string;
}

export interface CodeReview {
  id: string;
  submissionId: string;
  taskId?: string;
  submissionType: "selection" | "task-diff" | "file-set";
  decision: ReviewDecision;
  summary: string;
  criteriaResults: CriterionResult[];
  findings: ReviewFinding[];
  verificationSummary: string;
  learningFeedback: string[];
  nextActions: string[];
  confidenceNotes?: string;
  modelId: string;
  promptVersion: string;
  createdAt: string;
  userAcceptedAt?: string;
}
