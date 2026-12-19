import * as path from "node:path";
import * as vscode from "vscode";
import { AuthMethod, ProviderId, validateEndpointUrl } from "../ai/aiProvider";
import { getAllProviderDescriptors, ProviderManager } from "../ai/providerRegistry";
import { AppContext } from "../application/appContext";
import { acceptTask } from "../application/acceptTask";
import { approveProjectPlan } from "../application/approveProjectPlan";
import { createProjectPlan, createSampleProject } from "../application/createProjectPlan";
import { investigateRegression } from "../application/investigateRegression";
import { reviewSelection } from "../application/reviewSelection";
import { runTaskVerification } from "../application/runTaskVerification";
import { blockTask, reopenTask, startTask } from "../application/startTask";
import { AppError, getErrorMessage } from "../util/errors";
import { toPosixPath } from "../util/fsUtils";
import { AssistantPanel } from "../views/assistantPanel";
import { DetailTab } from "../views/messageProtocol";
import { ProjectTreeNode, ProjectTreeProvider } from "../views/projectTreeProvider";
import { TaskDetailPanel } from "../views/taskDetailPanel";

function extractTaskId(arg: unknown, ctx: AppContext): string | undefined {
  if (typeof arg === "string") {
    return arg;
  }
  const node = arg as ProjectTreeNode | undefined;
  if (node && node.kind === "task") {
    return node.task.id;
  }
  return ctx.getState()?.project.activeTaskId;
}

async function pickTaskIfNeeded(ctx: AppContext, arg: unknown): Promise<string | undefined> {
  const direct = extractTaskId(arg, ctx);
  if (direct) {
    return direct;
  }
  const state = ctx.getState();
  if (!state || state.tasks.length === 0) {
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    state.tasks.map((t) => ({
      label: t.title,
      description: t.status,
      taskId: t.id,
    })),
    { placeHolder: "Select a task" }
  );
  return picked?.taskId;
}

export function registerCommands(params: {
  appContext: AppContext;
  providerManager: ProviderManager;
  treeProvider: ProjectTreeProvider;
  taskDetailPanel: TaskDetailPanel;
  assistantPanel: AssistantPanel;
}): vscode.Disposable[] {
  const { appContext, providerManager, treeProvider, taskDetailPanel, assistantPanel } = params;

  const withErrorHandling = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      const msg = getErrorMessage(err);
      void vscode.window.showErrorMessage(msg);
    }
  };

  const runConnectionTestWithProgress = async (): Promise<void> => {
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Testing AI provider connection..." },
      async () => providerManager.testConnection()
    );
    if (result.ok) {
      void vscode.window.showInformationMessage(
        `Connection succeeded: ${result.providerId} (${result.modelId}) responded in ${result.latencyMs}ms.`
      );
    } else {
      void vscode.window.showErrorMessage(
        `Connection test failed for ${result.providerId}: ${result.errorMessage ?? "Unknown error"}`
      );
    }
  };

  return [
    vscode.commands.registerCommand("learningAssistant.refreshView", () =>
      withErrorHandling(async () => {
        await appContext.loadState();
        treeProvider.refresh();
      })
    ),

    vscode.commands.registerCommand(
      "learningAssistant.openTaskDetail",
      (arg?: unknown, tab?: DetailTab, regressionId?: string) => {
        const taskId = typeof arg === "string" ? arg : extractTaskId(arg, appContext);
        taskDetailPanel.show({ taskId, tab, regressionId });
      }
    ),

    vscode.commands.registerCommand("learningAssistant.initializeProject", () =>
      withErrorHandling(async () => {
        appContext.requireWorkspaceRoot();
        const goal = await vscode.window.showInputBox({
          prompt: "Describe your project goal",
          placeHolder: "e.g., Build a REST API for a bookmark manager with tests",
          ignoreFocusOut: true,
        });
        if (!goal?.trim()) {
          return;
        }
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: "Generating project plan..." },
          async () => {
            await createProjectPlan(appContext, { goal: goal.trim() });
          }
        );
        taskDetailPanel.show({ tab: "overview" });
      })
    ),

    vscode.commands.registerCommand("learningAssistant.createSamplePlan", () =>
      withErrorHandling(async () => {
        await createSampleProject(appContext);
        taskDetailPanel.show({ tab: "overview" });
        void vscode.window.showInformationMessage("Sample task plan created.");
      })
    ),

    vscode.commands.registerCommand("learningAssistant.configureProvider", () =>
      withErrorHandling(async () => {
        const cfg = vscode.workspace.getConfiguration("learningAssistant.ai");
        const currentProvider = cfg.get<string>("provider", "openai");
        const currentModel = cfg.get<string>("model", "");
        const currentBaseUrl = cfg.get<string>("baseUrl", "");

        const descriptors = getAllProviderDescriptors();
        const providerPick = await vscode.window.showQuickPick(
          descriptors.map((d) => ({
            label: d.id,
            description: d.displayName,
            detail: d.supportsCustomBaseUrl
              ? "Custom endpoint (API key optional depending on server)"
              : "API key (billed by provider)",
            descriptor: d,
          })),
          { placeHolder: `Select AI provider (current: ${currentProvider})` }
        );
        if (!providerPick) {
          return;
        }

        const descriptor = providerPick.descriptor;
        const authPick = await vscode.window.showQuickPick(
          descriptor.supportedAuthMethods.map((method) => ({
            label: method,
            description: "API key (billed by provider)",
          })),
          { placeHolder: `Select authentication method for ${descriptor.displayName}` }
        );
        if (!authPick) {
          return;
        }

        const examples = descriptor.modelExamples.join(", ");
        const modelId = await vscode.window.showInputBox({
          prompt: `Enter explicit model ID for ${descriptor.displayName} (examples: ${examples})`,
          value: currentProvider === descriptor.id ? currentModel : "",
          placeHolder: descriptor.modelExamples[0],
          ignoreFocusOut: true,
        });
        if (modelId === undefined || !modelId.trim()) {
          return;
        }

        let validatedBaseUrl = "";
        let boundOrigin: string | undefined;
        if (descriptor.supportsCustomBaseUrl) {
          const baseUrlInput = await vscode.window.showInputBox({
            prompt:
              "Enter custom OpenAI-compatible base URL (note: selected repository context will be sent to this server)",
            value: currentBaseUrl,
            placeHolder: "https://api.example.com/v1 or http://localhost:11434/v1",
            ignoreFocusOut: true,
          });
          if (baseUrlInput === undefined || !baseUrlInput.trim()) {
            return;
          }
          const validated = validateEndpointUrl(baseUrlInput);
          validatedBaseUrl = validated.normalizedBaseUrl;
          boundOrigin = validated.origin;
        }

        const credSource = providerManager.getCredentialSource(descriptor.id);
        const alreadyHasKey = await credSource.hasCredential();
        const keyPrompt = descriptor.requiresApiKey
          ? `Enter API key for ${descriptor.displayName} (stored in VS Code SecretStorage; ${alreadyHasKey ? "leave blank to keep existing key" : "required"})`
          : `Enter API key for ${descriptor.displayName} if your endpoint requires one (stored in VS Code SecretStorage${alreadyHasKey ? "; leave blank to keep existing" : "; optional"})`;

        const apiKey = await vscode.window.showInputBox({
          prompt: keyPrompt,
          password: true,
          ignoreFocusOut: true,
        });
        if (apiKey === undefined) {
          return;
        }
        if (descriptor.requiresApiKey && !apiKey.trim() && !alreadyHasKey) {
          void vscode.window.showWarningMessage(
            `No API key entered for ${descriptor.displayName}. Configuration was not saved.`
          );
          return;
        }

        await cfg.update("provider", descriptor.id, vscode.ConfigurationTarget.Global);
        await cfg.update(
          "authMethod",
          authPick.label as AuthMethod,
          vscode.ConfigurationTarget.Global
        );
        await cfg.update("model", modelId.trim(), vscode.ConfigurationTarget.Global);
        await cfg.update("baseUrl", validatedBaseUrl, vscode.ConfigurationTarget.Global);

        if (apiKey.trim()) {
          await credSource.setCredential({
            kind: "api-key",
            value: apiKey.trim(),
            boundOrigin,
          });
        } else if (boundOrigin && alreadyHasKey) {
          // If the user kept an existing key on openai-compatible while changing baseUrl, check origin match
          const existing = await credSource.getCredential();
          if (existing?.kind === "api-key" && existing.boundOrigin && existing.boundOrigin !== boundOrigin) {
            await credSource.clearCredential();
            void vscode.window.showWarningMessage(
              `Endpoint host changed to ${boundOrigin}; cleared the previous host's API key for safety.`
            );
          }
        }

        taskDetailPanel.postUpdate();
        const keyStatus = (await credSource.hasCredential())
          ? "API key configured"
          : "No API key stored";

        const action = await vscode.window.showInformationMessage(
          `Configured ${descriptor.displayName} (${modelId.trim()}, ${keyStatus}).`,
          "Test Connection"
        );
        if (action === "Test Connection") {
          await runConnectionTestWithProgress();
        }
      })
    ),

    vscode.commands.registerCommand("learningAssistant.testProviderConnection", () =>
      withErrorHandling(runConnectionTestWithProgress)
    ),

    vscode.commands.registerCommand("learningAssistant.clearProviderCredentials", () =>
      withErrorHandling(async () => {
        const descriptors = getAllProviderDescriptors();
        const items = await Promise.all(
          descriptors.map(async (d) => ({
            label: d.id as string,
            description: d.displayName,
            detail: (await providerManager.hasCredential(d.id))
              ? "API key configured"
              : "No API key stored",
          }))
        );
        items.push({
          label: "all",
          description: "Clear credentials for all providers",
          detail: "Project plans, tasks, and history are preserved",
        });

        const picked = await vscode.window.showQuickPick(items, {
          placeHolder: "Select provider credentials to clear from SecretStorage",
        });
        if (!picked) {
          return;
        }

        if (picked.label === "all") {
          for (const d of descriptors) {
            await providerManager.clearCredential(d.id);
          }
          void vscode.window.showInformationMessage(
            "Cleared stored AI credentials for all providers."
          );
        } else {
          await providerManager.clearCredential(picked.label as ProviderId);
          void vscode.window.showInformationMessage(
            `Cleared stored API key for '${picked.label}'.`
          );
        }
        taskDetailPanel.postUpdate();
      })
    ),

    vscode.commands.registerCommand("learningAssistant.approvePlan", () =>
      withErrorHandling(async () => {
        await approveProjectPlan(appContext);
        void vscode.window.showInformationMessage("Project plan approved.");
      })
    ),

    vscode.commands.registerCommand("learningAssistant.startTask", (arg?: unknown) =>
      withErrorHandling(async () => {
        const taskId = await pickTaskIfNeeded(appContext, arg);
        if (!taskId) return;
        try {
          await startTask(appContext, taskId);
        } catch (err) {
          if (err instanceof AppError && err.code === "CONFLICT" && err.details?.missingPrerequisites) {
            const choice = await vscode.window.showWarningMessage(
              `${err.message} Start anyway?`,
              { modal: true },
              "Override & Start"
            );
            if (choice === "Override & Start") {
              await startTask(appContext, taskId, { overridePrerequisites: true });
            } else {
              return;
            }
          } else {
            throw err;
          }
        }
        taskDetailPanel.show({ taskId, tab: "task" });
      })
    ),

    vscode.commands.registerCommand("learningAssistant.blockTask", (arg?: unknown) =>
      withErrorHandling(async () => {
        const taskId = await pickTaskIfNeeded(appContext, arg);
        if (!taskId) return;
        const reason = await vscode.window.showInputBox({
          prompt: "What is blocking this task?",
          placeHolder: "Describe the blocker",
        });
        if (!reason?.trim()) return;
        await blockTask(appContext, taskId, reason);
      })
    ),

    vscode.commands.registerCommand("learningAssistant.reopenTask", (arg?: unknown) =>
      withErrorHandling(async () => {
        const taskId = await pickTaskIfNeeded(appContext, arg);
        if (!taskId) return;
        await reopenTask(appContext, taskId);
        taskDetailPanel.show({ taskId, tab: "task" });
      })
    ),

    vscode.commands.registerCommand("learningAssistant.requestHelp", (arg?: unknown) =>
      withErrorHandling(async () => {
        const taskId = await pickTaskIfNeeded(appContext, arg);
        assistantPanel.show(taskId);
      })
    ),

    vscode.commands.registerCommand("learningAssistant.reviewSelection", () =>
      withErrorHandling(async () => {
        const root = appContext.requireWorkspaceRoot();
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.selection.isEmpty) {
          void vscode.window.showWarningMessage("Select code in an active editor first.");
          return;
        }
        const selectedText = editor.document.getText(editor.selection);
        const relPath = toPosixPath(path.relative(root, editor.document.uri.fsPath));
        if (relPath.startsWith("..")) {
          void vscode.window.showWarningMessage("Selected file is outside the active workspace.");
          return;
        }
        const userIntent = await vscode.window.showInputBox({
          prompt: "Optional question or focus for this selection review",
          placeHolder: "e.g., Does this handle empty inputs correctly?",
        });

        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: "Reviewing selection..." },
          async () => {
            await reviewSelection(appContext, {
              relativePath: relPath,
              languageId: editor.document.languageId,
              selectedText,
              startLine: editor.selection.start.line + 1,
              startColumn: editor.selection.start.character + 1,
              endLine: editor.selection.end.line + 1,
              endColumn: editor.selection.end.character + 1,
              userIntent: userIntent?.trim() || undefined,
            });
          }
        );

        taskDetailPanel.show({
          taskId: appContext.getState()?.project.activeTaskId,
          tab: "review",
        });
      })
    ),

    vscode.commands.registerCommand("learningAssistant.submitTaskForReview", (arg?: unknown) =>
      withErrorHandling(async () => {
        const taskId = await pickTaskIfNeeded(appContext, arg);
        if (!taskId) {
          void vscode.window.showWarningMessage("No active task selected to submit.");
          return;
        }
        await taskDetailPanel.openSubmissionPreviewForTask(taskId);
      })
    ),

    vscode.commands.registerCommand("learningAssistant.runVerification", (arg?: unknown) =>
      withErrorHandling(async () => {
        const node = arg as ProjectTreeNode | undefined;
        const profileIds = node && node.kind === "profile" ? [node.profile.id] : undefined;
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: "Running verification..." },
          async () => {
            const res = await runTaskVerification(appContext, { profileIds });
            const summary = res.runs.map((r) => `${r.profileLabel}: ${r.status}`).join(", ");
            if (res.newRegressions.length > 0) {
              void vscode.window.showWarningMessage(
                `Verification finished (${summary}). Detected ${res.newRegressions.length} regression(s)!`
              );
              taskDetailPanel.show({ tab: "regressions" });
            } else {
              void vscode.window.showInformationMessage(`Verification finished: ${summary}`);
            }
          }
        );
      })
    ),

    vscode.commands.registerCommand("learningAssistant.acceptTask", (arg?: unknown) =>
      withErrorHandling(async () => {
        const taskId = await pickTaskIfNeeded(appContext, arg);
        if (!taskId) return;
        const confirm = await vscode.window.showInformationMessage(
          "Confirm task acceptance and record a project checkpoint?",
          { modal: true },
          "Accept Task"
        );
        if (confirm !== "Accept Task") return;
        const res = await acceptTask(appContext, { taskId, rerunApprovedChecks: true });
        if (res.newRegressions.length > 0) {
          void vscode.window.showWarningMessage(
            `Task accepted, but ${res.newRegressions.length} regression(s) were detected!`
          );
          taskDetailPanel.show({ tab: "regressions" });
        } else {
          void vscode.window.showInformationMessage("Task accepted and checkpoint saved.");
        }
      })
    ),

    vscode.commands.registerCommand("learningAssistant.investigateRegression", (arg?: unknown) =>
      withErrorHandling(async () => {
        const node = arg as ProjectTreeNode | undefined;
        const state = appContext.requireState();
        const eventId =
          node && node.kind === "regression"
            ? node.event.id
            : typeof arg === "string"
              ? arg
              : state.regressionEvents[state.regressionEvents.length - 1]?.id;

        if (!eventId) {
          void vscode.window.showInformationMessage("No regression events recorded.");
          return;
        }
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: "Investigating regression..." },
          async () => {
            await investigateRegression(appContext, eventId);
          }
        );
        taskDetailPanel.show({ tab: "regressions", regressionId: eventId });
      })
    ),
  ];
}
