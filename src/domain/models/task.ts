export type TaskStatus =
  | "pending"
  | "ready"
  | "in_progress"
  | "blocked"
  | "under_review"
  | "needs_revision"
  | "completed";

export interface AcceptanceCriterion {
  id: string;
  description: string;
  required: boolean;
}

export interface VerificationSuggestion {
  label: string;
  command?: string;
  manualSteps?: string;
}

export interface Task {
  id: string;
  milestoneId: string;
  title: string;
  description: string;
  rationale: string;
  learningObjectives: string[];
  prerequisites: string[];
  acceptanceCriteria: AcceptanceCriterion[];
  suggestedVerification: VerificationSuggestion[];
  relevantFiles: string[];
  expectedOutcome?: string;
  estimatedScope?: "small" | "medium" | "large";
  status: TaskStatus;
  blockedReason?: string;
  dependencyOverridden?: boolean;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  startingCheckpointId?: string;
  acceptedCheckpointId?: string;
}
