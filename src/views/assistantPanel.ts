import * as vscode from "vscode";
import { HelpLevel } from "../domain/models";
import { AppContext } from "../application/appContext";
import {
  applyProposedEdit,
  rejectProposedEdit,
  requestTaskHelp,
} from "../application/requestTaskHelp";
import { getErrorMessage } from "../util/errors";
import { AssistantViewModel, parseWebviewMessage } from "./messageProtocol";
import { buildAssistantHtml, createNonce } from "./webviewHtml";

export class AssistantPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private taskId: string | undefined;
  private selectedLevel: HelpLevel = 1;
  private busy = false;
  private errorMessage: string | undefined;

  constructor(private readonly ctx: AppContext) {
    const unsub = this.ctx.onDidChangeState(() => {
      this.postUpdate();
    });
    this.disposables.push({ dispose: unsub });
  }

  show(taskId?: string): void {
    if (taskId) {
      this.taskId = taskId;
    }
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.postUpdate();
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      "learningAssistant.assistantPanel",
      "Learning Assistant — Help",
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    const nonce = createNonce();
    this.panel.webview.html = buildAssistantHtml(this.panel.webview.cspSource, nonce);

    const msgListener = this.panel.webview.onDidReceiveMessage((raw) => {
      void this.handleMessage(raw);
    });
    const disposeListener = this.panel.onDidDispose(() => {
      if (this.taskId) {
        this.ctx.cancellation.cancel(`help:${this.taskId}`);
      }
      msgListener.dispose();
      disposeListener.dispose();
      this.panel = undefined;
    });
  }

  postUpdate(): void {
    if (!this.panel) {
      return;
    }
    const payload: AssistantViewModel = {
      state: this.ctx.getState(),
      taskId: this.taskId,
      selectedLevel: this.selectedLevel,
      busy: this.busy,
      errorMessage: this.errorMessage,
    };
    void this.panel.webview.postMessage({ type: "assistantUpdate", payload });
  }

  private async handleMessage(raw: unknown): Promise<void> {
    const msg = parseWebviewMessage(raw);
    if (!msg) {
      return;
    }

    switch (msg.type) {
      case "ready":
        this.postUpdate();
        return;

      case "askHelp":
        this.taskId = msg.taskId;
        this.selectedLevel = msg.level;
        this.busy = true;
        this.errorMessage = undefined;
        this.postUpdate();
        try {
          await requestTaskHelp(this.ctx, {
            taskId: msg.taskId,
            level: msg.level,
            question: msg.question,
          });
        } catch (err) {
          this.errorMessage = getErrorMessage(err);
        } finally {
          this.busy = false;
          this.postUpdate();
        }
        return;

      case "approveProposedEdit": {
        const confirm = await vscode.window.showWarningMessage(
          "Apply this AI-proposed file edit to your workspace?",
          { modal: true },
          "Apply Edit"
        );
        if (confirm !== "Apply Edit") {
          return;
        }
        try {
          await applyProposedEdit(this.ctx, {
            sessionId: msg.sessionId,
            messageId: msg.messageId,
            editId: msg.editId,
            approvedByUser: true,
          });
          void vscode.window.showInformationMessage("Proposed edit applied.");
        } catch (err) {
          this.errorMessage = getErrorMessage(err);
          this.postUpdate();
        }
        return;
      }

      case "rejectProposedEdit":
        await rejectProposedEdit(this.ctx, {
          sessionId: msg.sessionId,
          messageId: msg.messageId,
          editId: msg.editId,
        });
        return;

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
