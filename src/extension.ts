import * as path from "node:path";
import * as vscode from "vscode";
import { AiOrchestrator } from "./ai/aiOrchestrator";
import { AuthMethod, ProviderConfig, ProviderId } from "./ai/aiProvider";
import { SecretStorageCredentialSource } from "./ai/credentialSource";
import { PromptBuilder } from "./ai/promptBuilder";
import { isSupportedProviderId, ProviderManager } from "./ai/providerRegistry";
import { AppContext, RuntimeConfig } from "./application/appContext";
import { registerCommands } from "./commands/registerCommands";
import { AcceptancePolicyMode, StorageLocationMode, VerificationProfile } from "./domain/models";
import { ContextSelector } from "./repository/contextSelector";
import { SecretScanner } from "./repository/secretScanner";
import { WorkspaceInspector } from "./repository/workspaceInspector";
import { ApprovalService } from "./security/approvalService";
import { CheckpointManager } from "./sourceControl/checkpointManager";
import { DiffCollector } from "./sourceControl/diffCollector";
import { CliGitAdapter } from "./sourceControl/gitAdapter";
import { ArtifactStore } from "./storage/artifactStore";
import { JsonProjectStore } from "./storage/jsonProjectStore";
import { OperationCancellationManager } from "./util/cancellation";
import { getErrorMessage } from "./util/errors";
import { Logger } from "./util/logging";
import { RegressionDetector } from "./verification/regressionDetector";
import { VerificationRunner } from "./verification/verificationRunner";
import { AssistantPanel } from "./views/assistantPanel";
import { ProjectTreeProvider } from "./views/projectTreeProvider";
import { TaskDetailPanel } from "./views/taskDetailPanel";

function resolveStorageDir(
  context: vscode.ExtensionContext,
  workspaceRoot: string | undefined,
  mode: StorageLocationMode
): { dir: string; label: string } {
  if (mode === "repository-local" && workspaceRoot) {
    return {
      dir: path.join(workspaceRoot, ".learning-assistant"),
      label: "repository-local",
    };
  }
  const base = context.storageUri?.fsPath ?? context.globalStorageUri.fsPath;
  return {
    dir: path.join(base, "learning-assistant"),
    label: "workspace-storage",
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel("Learning AI Assistant");
  const logger = new Logger(outputChannel);
  context.subscriptions.push(outputChannel);

  const runtimeConfig: RuntimeConfig = {
    getWorkspaceRoot: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    getWorkspaceName: () => vscode.workspace.workspaceFolders?.[0]?.name ?? "Workspace",
    getContextBudget: () => {
      const cfg = vscode.workspace.getConfiguration("learningAssistant.context");
      return {
        maxFiles: cfg.get<number>("maxFiles", 25),
        maxFileBytes: cfg.get<number>("maxFileBytes", 65536),
        maxTotalBytes: cfg.get<number>("maxTotalBytes", 262144),
        excludeGlobs: cfg.get<string[]>("excludeGlobs", []),
      };
    },
    getDefaultTimeoutMs: () =>
      vscode.workspace
        .getConfiguration("learningAssistant.verification")
        .get<number>("defaultTimeoutMs", 60000),
    getAcceptancePolicy: () =>
      vscode.workspace
        .getConfiguration("learningAssistant")
        .get<AcceptancePolicyMode>("acceptancePolicy", "guided"),
  };

  const storageMode = vscode.workspace
    .getConfiguration("learningAssistant")
    .get<StorageLocationMode>("storageLocation", "workspace-storage");
  const storageLoc = resolveStorageDir(
    context,
    runtimeConfig.getWorkspaceRoot(),
    storageMode
  );

  const projectStore = new JsonProjectStore(storageLoc.dir, storageLoc.label);
  const artifactStore = new ArtifactStore(storageLoc.dir);
  const inspector = new WorkspaceInspector();
  const secretScanner = new SecretScanner();
  const contextSelector = new ContextSelector(inspector, secretScanner);
  const gitAdapter = new CliGitAdapter();
  const diffCollector = new DiffCollector(gitAdapter, inspector, secretScanner, contextSelector);
  const checkpointManager = new CheckpointManager(gitAdapter, inspector, artifactStore);

  const approvalService = new ApprovalService(
    { isTrusted: () => vscode.workspace.isTrusted },
    {
      confirmDataSharing: async (providerName, modelId) => {
        const answer = await vscode.window.showInformationMessage(
          `Learning Assistant will send selected project context (never credentials or excluded files) to ${providerName} (${modelId}). Allow for this workspace?`,
          { modal: true },
          "Allow"
        );
        return answer === "Allow";
      },
      confirmVerificationCommand: async (profile: VerificationProfile) => {
        const answer = await vscode.window.showWarningMessage(
          `Approve verification command?\nLabel: ${profile.label}\nCommand: ${profile.command}\nWorking dir: ${profile.cwd ?? "(workspace root)"}`,
          { modal: true },
          "Approve & Run"
        );
        return answer === "Approve & Run";
      },
    }
  );

  const getAiConfig = (): ProviderConfig => {
    const cfg = vscode.workspace.getConfiguration("learningAssistant.ai");
    const rawProvider = cfg.get<string>("provider", "openai");
    const provider: ProviderId = isSupportedProviderId(rawProvider) ? rawProvider : "openai";
    return {
      provider,
      authMethod: cfg.get<AuthMethod>("authMethod", "api-key"),
      modelId: cfg.get<string>("model", ""),
      baseUrl: cfg.get<string>("baseUrl", ""),
      options: {
        supportsJsonResponse: cfg.get<boolean>("supportsJsonResponse", true),
        supportsStreaming: cfg.get<boolean>("supportsStreaming", true),
      },
    };
  };

  const credentialSources: Record<ProviderId, SecretStorageCredentialSource> = {
    openai: new SecretStorageCredentialSource("openai", context.secrets),
    anthropic: new SecretStorageCredentialSource("anthropic", context.secrets),
    gemini: new SecretStorageCredentialSource("gemini", context.secrets),
    "openai-compatible": new SecretStorageCredentialSource("openai-compatible", context.secrets),
  };

  const providerManager = new ProviderManager(getAiConfig, credentialSources);

  const cancellation = new OperationCancellationManager();
  const aiOrchestrator = new AiOrchestrator(() => providerManager.getActiveProvider(), logger);
  const promptBuilder = new PromptBuilder();
  const verificationRunner = new VerificationRunner(approvalService, artifactStore, logger);
  const regressionDetector = new RegressionDetector();

  const appContext = new AppContext(
    runtimeConfig,
    projectStore,
    artifactStore,
    inspector,
    secretScanner,
    contextSelector,
    gitAdapter,
    diffCollector,
    checkpointManager,
    approvalService,
    verificationRunner,
    regressionDetector,
    aiOrchestrator,
    promptBuilder,
    cancellation,
    logger
  );

  const treeProvider = new ProjectTreeProvider();
  const treeView = vscode.window.createTreeView("learningAssistant.projectView", {
    treeDataProvider: treeProvider,
  });

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBarItem.command = "learningAssistant.openTaskDetail";

  const updateStatusBar = () => {
    const state = appContext.getState();
    if (!state) {
      statusBarItem.text = "$(book) Learning Assistant";
      statusBarItem.tooltip = "No active learning project";
      statusBarItem.show();
      return;
    }
    const activeTask = state.project.activeTaskId
      ? state.tasks.find((t) => t.id === state.project.activeTaskId)
      : undefined;
    const completed = state.tasks.filter((t) => t.status === "completed").length;
    statusBarItem.text = activeTask
      ? `$(play) ${activeTask.title} (${completed}/${state.tasks.length})`
      : `$(book) ${state.project.name} (${completed}/${state.tasks.length})`;
    statusBarItem.tooltip = state.project.goal;
    statusBarItem.show();
  };

  const assistantPanel = new AssistantPanel(appContext);
  const taskDetailPanel = new TaskDetailPanel(appContext, (taskId) => {
    assistantPanel.show(taskId);
  });

  const unsubState = appContext.onDidChangeState((state) => {
    treeProvider.setState(state);
    updateStatusBar();
  });

  const commandDisposables = registerCommands({
    appContext,
    providerManager,
    treeProvider,
    taskDetailPanel,
    assistantPanel,
  });

  const configWatcher = vscode.workspace.onDidChangeConfiguration((ev) => {
    if (ev.affectsConfiguration("learningAssistant.ai")) {
      taskDetailPanel.postUpdate();
    }
  });

  const workspaceWatcher = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    cancellation.cancelAll();
    void appContext.loadState().catch((err) => {
      logger.error("Failed reloading state after workspace folder change", { error: getErrorMessage(err) });
    });
  });

  context.subscriptions.push(
    treeProvider,
    treeView,
    statusBarItem,
    taskDetailPanel,
    assistantPanel,
    configWatcher,
    workspaceWatcher,
    { dispose: unsubState },
    { dispose: () => cancellation.cancelAll() },
    ...commandDisposables
  );

  try {
    await appContext.loadState();
  } catch (err) {
    logger.error("Failed to load project state on activation", { error: getErrorMessage(err) });
    void vscode.window.showErrorMessage(getErrorMessage(err));
  }
  updateStatusBar();
}

export function deactivate(): void {
  // Disposables registered on ExtensionContext are cleaned up by VS Code.
}
