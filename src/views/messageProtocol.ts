import {
  AcceptancePolicyMode,
  CodeReview,
  HelpLevel,
  ProjectState,
  RegressionStatus,
} from "../domain/models";
import { SubmissionPreview } from "../sourceControl/diffCollector";

export type DetailTab = "overview" | "task" | "review" | "verification" | "regressions";

export interface TaskDetailViewModel {
  state: ProjectState | null;
  selectedTaskId?: string;
  selectedRegressionId?: string;
  activeTab: DetailTab;
  submissionPreview?: SubmissionPreview;
  latestReview?: CodeReview;
  storageDescription: string;
  providerConfigured: boolean;
  providerSummary: string;
  busyMessage?: string;
  errorMessage?: string;
}

export type ExtensionToWebviewMessage =
  | { type: "stateUpdate"; payload: TaskDetailViewModel }
  | { type: "assistantUpdate"; payload: AssistantViewModel };

export interface AssistantViewModel {
  state: ProjectState | null;
  taskId?: string;
  selectedLevel: HelpLevel;
  busy: boolean;
  errorMessage?: string;
}

export type WebviewToExtensionMessage =
  | { type: "ready" }
  | { type: "selectTab"; tab: DetailTab }
  | { type: "selectTask"; taskId: string }
  | { type: "selectRegression"; regressionId: string }
  | { type: "createSamplePlan" }
  | { type: "createPlan"; goal: string; constraints: string[] }
  | { type: "approvePlan"; version?: number }
  | {
      type: "updateTask";
      taskId: string;
      title: string;
      description: string;
      rationale: string;
    }
  | { type: "startTask"; taskId: string; overridePrerequisites?: boolean }
  | { type: "blockTask"; taskId: string; reason: string }
  | { type: "reopenTask"; taskId: string }
  | { type: "prepareSubmissionPreview"; taskId: string }
  | {
      type: "submitTaskReview";
      taskId: string;
      includedPaths: string[];
      unmaskedFindingIds: string[];
      userIntent: string;
    }
  | { type: "acceptTask"; taskId: string; allowManualWithoutReview?: boolean; rerunChecks?: boolean }
  | { type: "runVerification"; profileIds?: string[] }
  | { type: "addVerificationProfile"; label: string; command: string; requiredForAcceptance: boolean }
  | { type: "investigateRegression"; regressionEventId: string }
  | { type: "updateRegressionStatus"; regressionEventId: string; status: RegressionStatus }
  | { type: "setAcceptancePolicy"; policy: AcceptancePolicyMode }
  | { type: "openFile"; filePath: string; line?: number }
  | { type: "openAssistant"; taskId?: string }
  | { type: "configureProvider" }
  | { type: "testProviderConnection" }
  | { type: "clearProviderCredentials" }
  | { type: "askHelp"; taskId: string; level: HelpLevel; question: string }
  | { type: "approveProposedEdit"; sessionId: string; messageId: string; editId: string }
  | { type: "rejectProposedEdit"; sessionId: string; messageId: string; editId: string }
  | { type: "cancelOperation"; scopeKey: string };

const VALID_TABS = new Set<DetailTab>(["overview", "task", "review", "verification", "regressions"]);

export function parseWebviewMessage(raw: unknown): WebviewToExtensionMessage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const msg = raw as Record<string, unknown>;
  if (typeof msg.type !== "string") {
    return null;
  }

  switch (msg.type) {
    case "ready":
    case "createSamplePlan":
    case "configureProvider":
    case "testProviderConnection":
    case "clearProviderCredentials":
      return { type: msg.type };
    case "selectTab":
      return typeof msg.tab === "string" && VALID_TABS.has(msg.tab as DetailTab)
        ? { type: "selectTab", tab: msg.tab as DetailTab }
        : null;
    case "selectTask":
      return typeof msg.taskId === "string" ? { type: "selectTask", taskId: msg.taskId } : null;
    case "selectRegression":
      return typeof msg.regressionId === "string"
        ? { type: "selectRegression", regressionId: msg.regressionId }
        : null;
    case "createPlan":
      return typeof msg.goal === "string"
        ? {
            type: "createPlan",
            goal: msg.goal,
            constraints: Array.isArray(msg.constraints)
              ? msg.constraints.filter((c): c is string => typeof c === "string")
              : [],
          }
        : null;
    case "approvePlan":
      return {
        type: "approvePlan",
        version: typeof msg.version === "number" ? msg.version : undefined,
      };
    case "updateTask":
      if (
        typeof msg.taskId === "string" &&
        typeof msg.title === "string" &&
        typeof msg.description === "string" &&
        typeof msg.rationale === "string"
      ) {
        return {
          type: "updateTask",
          taskId: msg.taskId,
          title: msg.title,
          description: msg.description,
          rationale: msg.rationale,
        };
      }
      return null;
    case "startTask":
      return typeof msg.taskId === "string"
        ? {
            type: "startTask",
            taskId: msg.taskId,
            overridePrerequisites:
              typeof msg.overridePrerequisites === "boolean" ? msg.overridePrerequisites : undefined,
          }
        : null;
    case "blockTask":
      return typeof msg.taskId === "string" && typeof msg.reason === "string"
        ? { type: "blockTask", taskId: msg.taskId, reason: msg.reason }
        : null;
    case "reopenTask":
    case "prepareSubmissionPreview":
      return typeof msg.taskId === "string" ? { type: msg.type, taskId: msg.taskId } : null;
    case "submitTaskReview":
      if (
        typeof msg.taskId === "string" &&
        Array.isArray(msg.includedPaths) &&
        Array.isArray(msg.unmaskedFindingIds) &&
        typeof msg.userIntent === "string"
      ) {
        return {
          type: "submitTaskReview",
          taskId: msg.taskId,
          includedPaths: msg.includedPaths.filter((p): p is string => typeof p === "string"),
          unmaskedFindingIds: msg.unmaskedFindingIds.filter((p): p is string => typeof p === "string"),
          userIntent: msg.userIntent,
        };
      }
      return null;
    case "acceptTask":
      return typeof msg.taskId === "string"
        ? {
            type: "acceptTask",
            taskId: msg.taskId,
            allowManualWithoutReview:
              typeof msg.allowManualWithoutReview === "boolean"
                ? msg.allowManualWithoutReview
                : undefined,
            rerunChecks: typeof msg.rerunChecks === "boolean" ? msg.rerunChecks : undefined,
          }
        : null;
    case "runVerification":
      return {
        type: "runVerification",
        profileIds: Array.isArray(msg.profileIds)
          ? msg.profileIds.filter((id): id is string => typeof id === "string")
          : undefined,
      };
    case "addVerificationProfile":
      if (typeof msg.label === "string" && typeof msg.command === "string") {
        return {
          type: "addVerificationProfile",
          label: msg.label,
          command: msg.command,
          requiredForAcceptance: Boolean(msg.requiredForAcceptance),
        };
      }
      return null;
    case "investigateRegression":
      return typeof msg.regressionEventId === "string"
        ? { type: "investigateRegression", regressionEventId: msg.regressionEventId }
        : null;
    case "updateRegressionStatus":
      if (
        typeof msg.regressionEventId === "string" &&
        (msg.status === "new" ||
          msg.status === "investigating" ||
          msg.status === "resolved" ||
          msg.status === "not-a-regression")
      ) {
        return {
          type: "updateRegressionStatus",
          regressionEventId: msg.regressionEventId,
          status: msg.status,
        };
      }
      return null;
    case "setAcceptancePolicy":
      return msg.policy === "guided" || msg.policy === "auto-advance"
        ? { type: "setAcceptancePolicy", policy: msg.policy }
        : null;
    case "openFile":
      return typeof msg.filePath === "string"
        ? {
            type: "openFile",
            filePath: msg.filePath,
            line: typeof msg.line === "number" ? msg.line : undefined,
          }
        : null;
    case "openAssistant":
      return {
        type: "openAssistant",
        taskId: typeof msg.taskId === "string" ? msg.taskId : undefined,
      };
    case "askHelp":
      if (
        typeof msg.taskId === "string" &&
        typeof msg.question === "string" &&
        (msg.level === 1 || msg.level === 2 || msg.level === 3 || msg.level === 4)
      ) {
        return { type: "askHelp", taskId: msg.taskId, level: msg.level, question: msg.question };
      }
      return null;
    case "approveProposedEdit":
    case "rejectProposedEdit":
      if (
        typeof msg.sessionId === "string" &&
        typeof msg.messageId === "string" &&
        typeof msg.editId === "string"
      ) {
        return {
          type: msg.type,
          sessionId: msg.sessionId,
          messageId: msg.messageId,
          editId: msg.editId,
        };
      }
      return null;
    case "cancelOperation":
      return typeof msg.scopeKey === "string"
        ? { type: "cancelOperation", scopeKey: msg.scopeKey }
        : null;
    default:
      return null;
  }
}
