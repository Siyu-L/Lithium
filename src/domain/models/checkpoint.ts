import { AcceptancePolicyMode } from "./project";

export type CheckpointStatus = "baseline" | "accepted" | "diagnostic";

export interface Checkpoint {
  id: string;
  projectId: string;
  taskId?: string;
  parentCheckpointId?: string;
  createdAt: string;
  gitHeadSha?: string;
  workingTreeFingerprint: string;
  changedPaths: string[];
  snapshotArtifactRef?: string;
  incompleteArtifactReason?: string;
  submissionId?: string;
  reviewId?: string;
  verificationRunIds: string[];
  acceptancePolicy?: AcceptancePolicyMode;
  status: CheckpointStatus;
}
