import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import Module = require("node:module");
import { parseWebviewMessage } from "../../src/views/messageProtocol";
import { createSampleProjectState } from "../../src/domain/services/samplePlan";

function createVscodeMock(workspaceRoot: string, storageRoot: string) {
  const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
  const createdPanels: Array<{
    webview: {
      html: string;
      cspSource: string;
      postedMessages: unknown[];
      triggerReceive: (msg: unknown) => void;
    };
    dispose: () => void;
    revealed: boolean;
  }> = [];

  class EventEmitter<T> {
    private listeners = new Set<(e: T) => void>();
    event = (listener: (e: T) => void) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire(data?: T) {
      for (const l of this.listeners) l(data as T);
    }
    dispose() {
      this.listeners.clear();
    }
  }

  class ThemeIcon {
    constructor(public readonly id: string) {}
  }

  class TreeItem {
    description?: string;
    tooltip?: string;
    iconPath?: unknown;
    contextValue?: string;
    command?: unknown;
    constructor(public label: string, public collapsibleState?: number) {}
  }

  const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
  const ViewColumn = { One: 1, Beside: 2 };
  const StatusBarAlignment = { Left: 1, Right: 2 };
  const ConfigurationTarget = { Global: 1 };
  const ProgressLocation = { Notification: 15 };

  const configValues = new Map<string, unknown>([
    ["learningAssistant.ai.provider", "openai"],
    ["learningAssistant.ai.authMethod", "api-key"],
    ["learningAssistant.ai.model", ""],
    ["learningAssistant.ai.baseUrl", ""],
    ["learningAssistant.ai.supportsJsonResponse", true],
    ["learningAssistant.ai.supportsStreaming", true],
    ["learningAssistant.acceptancePolicy", "guided"],
    ["learningAssistant.storageLocation", "workspace-storage"],
    ["learningAssistant.context.maxFiles", 25],
    ["learningAssistant.context.maxFileBytes", 65536],
    ["learningAssistant.context.maxTotalBytes", 262144],
    ["learningAssistant.context.excludeGlobs", []],
    ["learningAssistant.verification.defaultTimeoutMs", 60000],
  ]);

  const secrets = new Map<string, string>();
  const subscriptions: Array<{ dispose(): void }> = [];

  const mockVscode = {
    EventEmitter,
    ThemeIcon,
    TreeItem,
    TreeItemCollapsibleState,
    ViewColumn,
    StatusBarAlignment,
    ConfigurationTarget,
    ProgressLocation,
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    Position: class {
      constructor(public line: number, public character: number) {}
    },
    Selection: class {
      constructor(public anchor: unknown, public active: unknown) {}
    },
    Range: class {
      constructor(public start: unknown, public end: unknown) {}
    },
    window: {
      activeTextEditor: undefined,
      createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
      createTreeView: (_id: string, opts: { treeDataProvider: unknown }) => ({
        provider: opts.treeDataProvider,
        dispose: () => undefined,
      }),
      createStatusBarItem: () => ({
        text: "",
        tooltip: "",
        command: "",
        show: () => undefined,
        dispose: () => undefined,
      }),
      createWebviewPanel: () => {
        const receiveListeners = new Set<(m: unknown) => void>();
        const disposeListeners = new Set<() => void>();
        const postedMessages: unknown[] = [];
        const panel = {
          revealed: false,
          webview: {
            html: "",
            cspSource: "vscode-webview://mock",
            postedMessages,
            postMessage: async (m: unknown) => {
              postedMessages.push(m);
              return true;
            },
            onDidReceiveMessage: (cb: (m: unknown) => void) => {
              receiveListeners.add(cb);
              return { dispose: () => receiveListeners.delete(cb) };
            },
            triggerReceive: (m: unknown) => {
              for (const cb of receiveListeners) cb(m);
            },
          },
          reveal: () => {
            panel.revealed = true;
          },
          onDidDispose: (cb: () => void) => {
            disposeListeners.add(cb);
            return { dispose: () => disposeListeners.delete(cb) };
          },
          dispose: () => {
            for (const cb of disposeListeners) cb();
            disposeListeners.clear();
            receiveListeners.clear();
          },
        };
        createdPanels.push(panel);
        return panel;
      },
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
      showInputBox: async () => undefined,
      showQuickPick: async () => undefined,
      withProgress: async (_opts: unknown, task: () => Promise<unknown>) => task(),
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: workspaceRoot }, name: "mock-workspace" }],
      getConfiguration: (section: string) => ({
        get: <T>(key: string, def: T): T => {
          const full = `${section}.${key}`;
          return configValues.has(full) ? (configValues.get(full) as T) : def;
        },
        update: async (key: string, val: unknown) => {
          configValues.set(`${section}.${key}`, val);
        },
      }),
      onDidChangeConfiguration: () => ({ dispose: () => undefined }),
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
    },
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        registeredCommands.set(id, handler);
        return { dispose: () => registeredCommands.delete(id) };
      },
      executeCommand: async (id: string, ...args: unknown[]) => {
        const fn = registeredCommands.get(id);
        return fn ? fn(...args) : undefined;
      },
    },
  };

  const extensionContext = {
    subscriptions,
    storageUri: { fsPath: storageRoot },
    globalStorageUri: { fsPath: storageRoot },
    secrets: {
      get: async (k: string) => secrets.get(k),
      store: async (k: string, v: string) => {
        secrets.set(k, v);
      },
      delete: async (k: string) => {
        secrets.delete(k);
      },
    },
  };

  return { mockVscode, extensionContext, registeredCommands, createdPanels, subscriptions };
}

describe("Extension surface: commands, TreeView, Webview protocol & disposal", () => {
  it("validates Webview messages strictly", () => {
    assert.deepEqual(parseWebviewMessage({ type: "ready" }), { type: "ready" });
    assert.deepEqual(parseWebviewMessage({ type: "selectTab", tab: "review" }), {
      type: "selectTab",
      tab: "review",
    });
    assert.equal(parseWebviewMessage({ type: "selectTab", tab: "evil" }), null);
    assert.equal(parseWebviewMessage({ type: "askHelp", taskId: "t1", level: 99, question: "x" }), null);
    assert.equal(parseWebviewMessage("not-an-object"), null);
  });

  it("activates extension, registers every package.json command, updates TreeView & Webview, and disposes cleanly", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "la-ext-"));
    const workspaceRoot = path.join(tmp, "ws");
    const storageRoot = path.join(tmp, "st");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(storageRoot, { recursive: true });

    const mock = createVscodeMock(workspaceRoot, storageRoot);
    type LoaderFn = (request: string, parent: unknown, isMain: boolean) => unknown;
    const modWithLoad = Module as unknown as { _load: LoaderFn };
    const originalLoad = modWithLoad._load;
    modWithLoad._load = function (
      request: string,
      parent: unknown,
      isMain: boolean
    ) {
      if (request === "vscode") {
        return mock.mockVscode;
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const ext = await import("../../src/extension");
      await ext.activate(mock.extensionContext as never);

      // Verify package.json main entrypoint exists and every contributed command is registered
      const pkgPath = path.resolve(__dirname, "../../../package.json");
      const pkgText = await fs.readFile(pkgPath, "utf8");
      const pkg = JSON.parse(pkgText) as {
        main: string;
        contributes: { commands: Array<{ command: string }> };
      };
      const mainEntryPath = path.resolve(path.dirname(pkgPath), pkg.main);
      await fs.access(mainEntryPath);
      for (const cmd of pkg.contributes.commands) {
        assert.ok(
          mock.registeredCommands.has(cmd.command),
          `Expected command '${cmd.command}' to be registered`
        );
      }

      // Exercise ProjectTreeProvider directly
      const { ProjectTreeProvider } = await import("../../src/views/projectTreeProvider");
      const tree = new ProjectTreeProvider();
      assert.equal(tree.getChildren().length, 3); // Welcome actions

      const sample = createSampleProjectState(workspaceRoot, "ws");
      tree.setState(sample);
      const roots = tree.getChildren();
      assert.ok(roots.some((n) => n.kind === "milestone"));
      assert.ok(roots.some((n) => n.kind === "section" && n.section === "verification"));

      // Exercise sample plan command & opening Webview panel
      await mock.registeredCommands.get("learningAssistant.createSamplePlan")!();
      await mock.registeredCommands.get("learningAssistant.openTaskDetail")!("task-1");

      assert.equal(mock.createdPanels.length, 1);
      const panel = mock.createdPanels[0];
      assert.ok(panel.webview.html.includes("Content-Security-Policy"));
      assert.ok(!panel.webview.html.includes("apiKey"));
      panel.webview.triggerReceive({ type: "ready" });
      assert.ok(panel.webview.postedMessages.length >= 1);

      // Dispose all subscriptions
      for (const sub of mock.subscriptions) {
        sub.dispose();
      }
      ext.deactivate();
      assert.equal(mock.registeredCommands.size, 0);
    } finally {
      modWithLoad._load = originalLoad;
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
