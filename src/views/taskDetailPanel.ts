import * as vscode from "vscode";
import { AppContext } from "../application/appContext";
import { acceptTask } from "../application/acceptTask";
import { approveProjectPlan, updateTaskInPlan } from "../application/approveProjectPlan";
import { createProjectPlan, createSampleProject } from "../application/createProjectPlan";
import { investigateRegression, updateRegressionStatus } from "../application/investigateRegression";
import { addVerificationProfile, runTaskVerification } from "../application/runTaskVerification";
import { blockTask, reopenTask, startTask } from "../application/startTask";
import { prepareTaskSubmissionPreview, submitTaskForReview } from "../application/submitTaskForReview";
import { SubmissionPreview } from "../sourceControl/diffCollector";
import { AppError, getErrorMessage } from "../util/errors";
import { resolveWithinRoot } from "../util/fsUtils";
import { DetailTab, parseWebviewMessage, TaskDetailViewModel } from "./messageProtocol";
import { buildTaskDetailHtml, createNonce } from "./webviewHtml";

export class TaskDetailPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private activeTab: DetailTab = "overview";
  private selectedTaskId: string | undefined;
  private selectedRegressionId: string | undefined;
  private currentPreview: SubmissionPreview | undefined;
  private busyMessage: string | undefined;
  private errorMessage: string | undefined;

  constructor(
    private readonly ctx: AppContext,
    private readonly onOpenAssistant: (taskId?: string) => void
  ) {
    const unsub = this.ctx.onDidChangeState(() => {
      this.postUpdate();
    });
    this.disposables.push({ dispose: unsub });
  }

  show(options?: { taskId?: string; tab?: DetailTab; regressionId?: string }): void {
    if (options?.taskId) {
      this.selectedTaskId = options.taskId;
    }
    if (options?.regressionId) {
      this.selectedRegressionId = options.regressionId;
    }
    if (options?.tab) {
      this.activeTab = options.tab;
    } else if (options?.taskId) {
      this.activeTab = "task";
    }

    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      this.postUpdate();
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      "learningAssistant.taskDetail",
      "Learning Assistant",
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    const nonce = createNonce();
    this.panel.webview.html = buildTaskDetailHtml(this.panel.webview.cspSource, nonce);

    const msgListener = this.panel.webview.onDidReceiveMessage((raw) => {
      void this.handleMessage(raw);
    });
    const disposeListener = this.panel.onDidDispose(() => {
      msgListener.dispose();
      disposeListener.dispose();
      this.panel = undefined;
    });
  }

  async openSubmissionPreviewForTask(taskId: string): Promise<void> {
    this.selectedTaskId = taskId;
    this.activeTab = "review";
    this.show({ taskId, tab: "review" });
    await this.runWithStatus("Collecting submission diff preview...", async () => {
      this.currentPreview = await prepareTaskSubmissionPreview(this.ctx, taskId);
    });
  }

  postUpdate(): void {
    if (!this.panel) {
      return;
    }
    const state = this.ctx.getState();
    const meta = this.ctx.aiOrchestrator.getCurrentProviderMetadata();
    const providerConfigured = Boolean(meta.modelId);
    const providerSummary = providerConfigured
      ? `${meta.providerId}: ${meta.modelId}`
      : "AI not configured";

    const taskReviews = state
      ? state.reviews
          .filter((r) => !this.selectedTaskId || r.taskId === this.selectedTaskId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      : [];

    const payload: TaskDetailViewModel = {
      state,
      selectedTaskId: this.selectedTaskId,
      selectedRegressionId: this.selectedRegressionId,
      activeTab: this.activeTab,
      submissionPreview: this.currentPreview,
      latestReview: taskReviews[0],
      storageDescription: this.ctx.projectStore.getStorageLocationDescription(),
      providerConfigured,
      providerSummary,
      busyMessage: this.busyMessage,
      errorMessage: this.errorMessage,
    };

    void this.panel.webview.postMessage({ type: "stateUpdate", payload });
  }

  private async runWithStatus(busyLabel: string, work: () => Promise<void>): Promise<void> {
    this.busyMessage = busyLabel;
    this.errorMessage = undefined;
    this.postUpdate();
    try {
      await work();
    } catch (err) {
      this.errorMessage = getErrorMessage(err);
      void vscode.window.showErrorMessage(this.errorMessage);
    } finally {
      this.busyMessage = undefined;
      this.postUpdate();
    }
  }

  private async handleMessage(raw: unknown): Promise<void> {
    const msg = parseWebviewMessage(raw);
    if (!msg) {
      this.ctx.logger.warn("Ignored invalid Webview message in TaskDetailPanel");
      return;
    }

    switch (msg.type) {
      case "ready":
        this.postUpdate();
        return;
      case "selectTab":
        this.activeTab = msg.tab;
        this.errorMessage = undefined;
        this.postUpdate();
        return;
      case "selectTask":
        this.selectedTaskId = msg.taskId;
        this.activeTab = "task";
        this.currentPreview = undefined;
        this.postUpdate();
        return;
      case "selectRegression":
        this.selectedRegressionId = msg.regressionId;
        this.activeTab = "regressions";
        this.postUpdate();
        return;
      case "configureProvider":
        await vscode.commands.executeCommand("learningAssistant.configureProvider");
        this.postUpdate();
        return;
      case "testProviderConnection":
        await vscode.commands.executeCommand("learningAssistant.testProviderConnection");
        this.postUpdate();
        return;
      case "clearProviderCredentials":
        await vscode.commands.executeCommand("learningAssistant.clearProviderCredentials");
        this.postUpdate();
        return;
      case "openAssistant":
        this.onOpenAssistant(msg.taskId ?? this.selectedTaskId);
        return;
      case "openFile": {
        const root = this.ctx.config.getWorkspaceRoot();
        if (!root) return;
        try {
          const full = resolveWithinRoot(root, msg.filePath);
          const doc = await vscode.workspace.openTextDocument(full);
          const editor = await vscode.window.showTextDocument(doc);
          if (msg.line && msg.line > 0) {
            const pos = new vscode.Position(msg.line - 1, 0);
            editor.selection = new vscode.Selection(pos, pos);
            editor.revealRange(new vscode.Range(pos, pos));
          }
        } catch (err) {
          void vscode.window.showErrorMessage(`Unable to open file: ${getErrorMessage(err)}`);
        }
        return;
      }
      case "createSamplePlan":
        await this.runWithStatus("Creating sample project plan...", async () => {
          await createSampleProject(this.ctx);
          this.activeTab = "overview";
        });
        return;
      case "createPlan":
        await this.runWithStatus("Generating AI project plan...", async () => {
          await createProjectPlan(this.ctx, { goal: msg.goal, constraints: msg.constraints });
          this.activeTab = "overview";
        });
        return;
      case "approvePlan":
        await this.runWithStatus("Approving project plan...", async () => {
          await approveProjectPlan(this.ctx, msg.version);
        });
        return;
      case "updateTask":
        await this.runWithStatus("Updating task...", async () => {
          await updateTaskInPlan(this.ctx, msg.taskId, {
            title: msg.title,
            description: msg.description,
            rationale: msg.rationale,
          });
        });
        return;
      case "startTask":
        await this.runWithStatus("Starting task...", async () => {
          try {
            await startTask(this.ctx, msg.taskId, {
              overridePrerequisites: msg.overridePrerequisites,
            });
          } catch (err) {
            if (err instanceof AppError && err.code === "CONFLICT" && err.details?.missingPrerequisites) {
              const choice = await vscode.window.showWarningMessage(
                `${err.message} Start anyway (override prerequisites)?`,
                { modal: true },
                "Override & Start"
              );
              if (choice === "Override & Start") {
                await startTask(this.ctx, msg.taskId, { overridePrerequisites: true });
                return;
              }
            }
            throw err;
          }
        });
        return;
      case "blockTask": {
        let reason = msg.reason.trim();
        if (!reason) {
          const input = await vscode.window.showInputBox({
            prompt: "Why is this task blocked?",
            placeHolder: "Describe what is blocking progress",
          });
          if (!input?.trim()) return;
          reason = input.trim();
        }
        await this.runWithStatus("Marking task blocked...", async () => {
          await blockTask(this.ctx, msg.taskId, reason);
        });
        return;
      }
      case "reopenTask":
        await this.runWithStatus("Reopening task...", async () => {
          await reopenTask(this.ctx, msg.taskId);
        });
        return;
      case "prepareSubmissionPreview":
        await this.openSubmissionPreviewForTask(msg.taskId);
        return;
      case "submitTaskReview":
        if (!this.currentPreview) {
          this.errorMessage = "Please prepare a submission preview first.";
          this.postUpdate();
          return;
        }
        await this.runWithStatus("Submitting task for AI review...", async () => {
          const res = await submitTaskForReview(this.ctx, {
            taskId: msg.taskId,
            preview: this.currentPreview!,
            includedPaths: msg.includedPaths,
            unmaskedFindingIds: msg.unmaskedFindingIds,
            userIntent: msg.userIntent,
          });
          this.currentPreview = undefined;
          if (res.autoAccepted) {
            void vscode.window.showInformationMessage("Task review accepted and auto-advanced!");
          }
        });
        return;
      case "acceptTask":
        await this.runWithStatus("Accepting task & recording checkpoint...", async () => {
          try {
            const res = await acceptTask(this.ctx, {
              taskId: msg.taskId,
              allowManualAcceptWithoutReview: msg.allowManualWithoutReview,
              rerunApprovedChecks: msg.rerunChecks ?? true,
            });
            if (res.newRegressions.length > 0) {
              void vscode.window.showWarningMessage(
                `${res.newRegressions.length} regression(s) detected at checkpoint! Inspect the Regressions tab.`
              );
            }
          } catch (err) {
            if (err instanceof AppError && err.code === "VERIFICATION_FAILED" && !msg.allowManualWithoutReview) {
              const state = this.ctx.getState();
              const requiredFailed = err.details?.reasons;
              void requiredFailed;
              const hasReview = state?.reviews.some(
                (r) => r.taskId === msg.taskId && r.submissionType !== "selection"
              );
              if (!hasReview) {
                const choice = await vscode.window.showWarningMessage(
                  `${err.message} Confirm manual acceptance without AI review?`,
                  { modal: true },
                  "Accept Manually"
                );
                if (choice === "Accept Manually") {
                  await acceptTask(this.ctx, {
                    taskId: msg.taskId,
                    allowManualAcceptWithoutReview: true,
                    rerunApprovedChecks: false,
                  });
                  return;
                }
              }
            }
            throw err;
          }
        });
        return;
      case "runVerification":
        await this.runWithStatus("Running verification commands...", async () => {
          const res = await runTaskVerification(this.ctx, { profileIds: msg.profileIds });
          if (res.newRegressions.length > 0) {
            void vscode.window.showWarningMessage(
              `${res.newRegressions.length} regression(s) detected!`
            );
          }
        });
        return;
      case "addVerificationProfile":
        await this.runWithStatus("Adding verification profile...", async () => {
          await addVerificationProfile(this.ctx, {
            label: msg.label,
            command: msg.command,
            requiredForAcceptance: msg.requiredForAcceptance,
          });
        });
        return;
      case "investigateRegression":
        await this.runWithStatus("Investigating regression...", async () => {
          await investigateRegression(this.ctx, msg.regressionEventId);
        });
        return;
      case "updateRegressionStatus":
        await this.runWithStatus("Updating regression status...", async () => {
          await updateRegressionStatus(this.ctx, msg.regressionEventId, msg.status);
        });
        return;
      case "setAcceptancePolicy": {
        const state = this.ctx.getState();
        if (!state) return;
        await this.ctx.saveState({
          ...state,
          project: {
            ...state.project,
            acceptancePolicy: msg.policy,
            updatedAt: new Date().toISOString(),
          },
        });
        return;
      }
      case "cancelOperation":
        this.ctx.cancellation.cancel(msg.scopeKey);
        return;
      default:
        return;
    }
  }

  dispose(): void {
    this.panel?.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
