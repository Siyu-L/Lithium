import { AssistanceSession } from "./assistance";
import { Checkpoint } from "./checkpoint";
import { ProjectPlan } from "./plan";
import { Project } from "./project";
import { RegressionEvent, RegressionInvestigation } from "./regression";
import { CodeReview } from "./review";
import { CodeSubmission } from "./submission";
import { Task } from "./task";
import { VerificationProfile, VerificationRun } from "./verification";

export const CURRENT_SCHEMA_VERSION = 1;

export interface ProjectState {
  schemaVersion: number;
  project: Project;
  plans: ProjectPlan[];
  tasks: Task[];
  assistanceSessions: AssistanceSession[];
  submissions: CodeSubmission[];
  reviews: CodeReview[];
  verificationProfiles: VerificationProfile[];
  verificationRuns: VerificationRun[];
  checkpoints: Checkpoint[];
  regressionEvents: RegressionEvent[];
  regressionInvestigations: RegressionInvestigation[];
}
