export type RegressionStatus = "new" | "investigating" | "resolved" | "not-a-regression";

export interface SuspectedCause {
  hypothesis: string;
  confidence: "high" | "medium" | "low";
  evidence: string[];
  relatedTaskIds: string[];
  relatedFiles: string[];
  alternativeExplanation: string;
}

export interface RegressionInvestigation {
  id: string;
  regressionEventId: string;
  summary: string;
  suspectedCauses: SuspectedCause[];
  relevantLocations: Array<{
    filePath: string;
    lineRange?: string;
    note: string;
  }>;
  diagnosticSteps: string[];
  gitBisectGuidance?: string;
  uncertaintyNotes: string;
  modelId: string;
  promptVersion: string;
  createdAt: string;
}

export interface RegressionEvent {
  id: string;
  projectId: string;
  profileId: string;
  profileLabel: string;
  failingCheckpointId: string;
  lastPassingCheckpointId?: string;
  verificationRunId: string;
  affectedPaths: string[];
  interveningTaskIds: string[];
  status: RegressionStatus;
  investigationRef?: string;
  createdAt: string;
  resolvedAt?: string;
}
