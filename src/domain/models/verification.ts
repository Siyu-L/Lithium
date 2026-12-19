export type VerificationRunStatus = "passed" | "failed" | "skipped" | "error" | "cancelled";

export interface VerificationProfile {
  id: string;
  label: string;
  command: string;
  cwd?: string;
  timeoutMs: number;
  approved: boolean;
  approvedCommandHash?: string;
  requiredForAcceptance: boolean;
  source: "discovered" | "user";
}

export interface VerificationRun {
  id: string;
  profileId: string;
  profileLabel: string;
  command: string;
  checkpointId?: string;
  submissionId?: string;
  taskId?: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  exitCode?: number;
  status: VerificationRunStatus;
  outputRef?: string;
  outputSummary?: string;
  environmentFingerprint?: string;
}
