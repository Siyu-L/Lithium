export type PlanStatus = "draft" | "approved" | "superseded";

export interface Milestone {
  id: string;
  title: string;
  description: string;
  taskIds: string[];
}

export interface ProjectPlan {
  id: string;
  projectId: string;
  version: number;
  summary: string;
  milestones: Milestone[];
  createdAt: string;
  approvedAt?: string;
  status: PlanStatus;
  changeNote?: string;
}
