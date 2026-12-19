import { ProjectState } from "../domain/models";
import { AiOrchestrator } from "../ai/aiOrchestrator";
import { PromptBuilder } from "../ai/promptBuilder";
import { ContextBudget, ContextSelector } from "../repository/contextSelector";
import { SecretScanner } from "../repository/secretScanner";
import { WorkspaceInspector } from "../repository/workspaceInspector";
import { ApprovalService } from "../security/approvalService";
import { CheckpointManager } from "../sourceControl/checkpointManager";
import { DiffCollector } from "../sourceControl/diffCollector";
import { GitAdapter } from "../sourceControl/gitAdapter";
import { ArtifactStore } from "../storage/artifactStore";
import { ProjectStore } from "../storage/projectStore";
import { OperationCancellationManager } from "../util/cancellation";
import { AppError } from "../util/errors";
import { Logger } from "../util/logging";
import { RegressionDetector } from "../verification/regressionDetector";
import { VerificationRunner } from "../verification/verificationRunner";

export interface RuntimeConfig {
  getWorkspaceRoot(): string | undefined;
  getWorkspaceName(): string;
  getContextBudget(): ContextBudget;
  getDefaultTimeoutMs(): number;
  getAcceptancePolicy(): "guided" | "auto-advance";
}

export type StateListener = (state: ProjectState | null) => void;

export class AppContext {
  private state: ProjectState | null = null;
  private readonly listeners = new Set<StateListener>();

  constructor(
    public readonly config: RuntimeConfig,
    public readonly projectStore: ProjectStore,
    public readonly artifactStore: ArtifactStore,
    public readonly inspector: WorkspaceInspector,
    public readonly secretScanner: SecretScanner,
    public readonly contextSelector: ContextSelector,
    public readonly gitAdapter: GitAdapter,
    public readonly diffCollector: DiffCollector,
    public readonly checkpointManager: CheckpointManager,
    public readonly approvalService: ApprovalService,
    public readonly verificationRunner: VerificationRunner,
    public readonly regressionDetector: RegressionDetector,
    public readonly aiOrchestrator: AiOrchestrator,
    public readonly promptBuilder: PromptBuilder,
    public readonly cancellation: OperationCancellationManager,
    public readonly logger: Logger
  ) {}

  onDidChangeState(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitStateChange(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // Listener errors must not break application state updates
      }
    }
  }

  getState(): ProjectState | null {
    return this.state;
  }

  requireWorkspaceRoot(): string {
    const root = this.config.getWorkspaceRoot();
    if (!root) {
      throw new AppError("NO_WORKSPACE", "Open a folder or workspace in VS Code before using Learning Assistant.");
    }
    return root;
  }

  requireState(): ProjectState {
    if (!this.state) {
      throw new AppError(
        "NOT_FOUND",
        "No learning project is initialized for this workspace yet. Run 'Initialize Project Plan' or 'Create Sample Task Plan'."
      );
    }
    return this.state;
  }

  async loadState(): Promise<ProjectState | null> {
    this.state = await this.projectStore.load();
    this.emitStateChange();
    return this.state;
  }

  async saveState(nextState: ProjectState): Promise<ProjectState> {
    await this.projectStore.save(nextState);
    this.state = nextState;
    this.emitStateChange();
    return nextState;
  }
}
