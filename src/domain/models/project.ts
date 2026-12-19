export type AcceptancePolicyMode = "guided" | "auto-advance";
export type StorageLocationMode = "workspace-storage" | "repository-local";

export interface Project {
  id: string;
  schemaVersion: number;
  workspaceUri: string;
  name: string;
  goal: string;
  constraints: string[];
  createdAt: string;
  updatedAt: string;
  activePlanVersion: number;
  activeTaskId?: string;
  acceptancePolicy: AcceptancePolicyMode;
  verificationProfileIds: string[];
  dataSharingConsented?: boolean;
  storageMode?: StorageLocationMode;
  summary?: string;
}
