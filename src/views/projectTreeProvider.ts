import * as vscode from "vscode";
import {
  Checkpoint,
  Milestone,
  ProjectPlan,
  ProjectState,
  RegressionEvent,
  Task,
  TaskStatus,
  VerificationProfile,
} from "../domain/models";

export type ProjectTreeNode =
  | { kind: "welcomeAction"; label: string; commandId: string; icon: string; description?: string }
  | { kind: "projectHeader"; state: ProjectState; plan?: ProjectPlan }
  | { kind: "milestone"; milestone: Milestone; tasks: Task[] }
  | { kind: "task"; task: Task; isActive: boolean }
  | { kind: "section"; section: "verification" | "checkpoints" | "regressions"; count: number }
  | { kind: "profile"; profile: VerificationProfile }
  | { kind: "checkpoint"; checkpoint: Checkpoint }
  | { kind: "regression"; event: RegressionEvent };

const TASK_ICON_MAP: Record<TaskStatus, string> = {
  pending: "circle-outline",
  ready: "circle-large-outline",
  in_progress: "play-circle",
  blocked: "error",
  under_review: "eye",
  needs_revision: "warning",
  completed: "pass-filled",
};

export class ProjectTreeProvider implements vscode.TreeDataProvider<ProjectTreeNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    ProjectTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private state: ProjectState | null = null;

  setState(state: ProjectState | null): void {
    this.state = state;
    this.refresh();
  }

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire();
  }

  dispose(): void {
    this.onDidChangeTreeDataEmitter.dispose();
  }

  getTreeItem(element: ProjectTreeNode): vscode.TreeItem {
    switch (element.kind) {
      case "welcomeAction": {
        const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
        item.description = element.description;
        item.iconPath = new vscode.ThemeIcon(element.icon);
        item.command = { command: element.commandId, title: element.label };
        return item;
      }

      case "projectHeader": {
        const plan = element.plan;
        const completed = element.state.tasks.filter((t) => t.status === "completed").length;
        const total = element.state.tasks.length;
        const item = new vscode.TreeItem(
          element.state.project.name,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = plan
          ? `v${plan.version} (${plan.status}) · ${completed}/${total} tasks`
          : `${completed}/${total} tasks`;
        item.tooltip = element.state.project.goal;
        item.iconPath = new vscode.ThemeIcon("project");
        item.contextValue = plan?.status === "draft" ? "planDraft" : "planApproved";
        item.command = {
          command: "learningAssistant.openTaskDetail",
          title: "Open Project Overview",
        };
        return item;
      }

      case "milestone": {
        const done = element.tasks.filter((t) => t.status === "completed").length;
        const item = new vscode.TreeItem(
          element.milestone.title,
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.description = `${done}/${element.tasks.length}`;
        item.tooltip = element.milestone.description;
        item.iconPath = new vscode.ThemeIcon("milestone");
        item.contextValue = "milestone";
        return item;
      }

      case "task": {
        const item = new vscode.TreeItem(
          element.task.title,
          vscode.TreeItemCollapsibleState.None
        );
        const tags: string[] = [element.task.status];
        if (element.isActive) {
          tags.unshift("ACTIVE");
        }
        item.description = tags.join(" · ");
        item.tooltip = `${element.task.title}\nStatus: ${element.task.status}\n${element.task.description}`;
        item.iconPath = new vscode.ThemeIcon(TASK_ICON_MAP[element.task.status]);
        item.contextValue = `task:${element.task.status}`;
        item.command = {
          command: "learningAssistant.openTaskDetail",
          title: "Open Task Detail",
          arguments: [element.task.id],
        };
        return item;
      }

      case "section": {
        const titles = {
          verification: "Verification Commands",
          checkpoints: "Checkpoints",
          regressions: "Regressions",
        };
        const icons = {
          verification: "beaker",
          checkpoints: "bookmark",
          regressions: "bug",
        };
        const item = new vscode.TreeItem(
          titles[element.section],
          element.count > 0
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None
        );
        item.description = `${element.count}`;
        item.iconPath = new vscode.ThemeIcon(icons[element.section]);
        item.contextValue = `${element.section}Section`;
        return item;
      }

      case "profile": {
        const item = new vscode.TreeItem(
          element.profile.label,
          vscode.TreeItemCollapsibleState.None
        );
        const flags = [
          element.profile.approved ? "approved" : "needs approval",
          element.profile.requiredForAcceptance ? "required" : "optional",
        ];
        item.description = flags.join(" · ");
        item.tooltip = element.profile.command;
        item.iconPath = new vscode.ThemeIcon(element.profile.approved ? "check" : "shield");
        item.contextValue = `profile:${element.profile.id}`;
        item.command = {
          command: "learningAssistant.openTaskDetail",
          title: "Open Verification Tab",
          arguments: [undefined, "verification"],
        };
        return item;
      }

      case "checkpoint": {
        const item = new vscode.TreeItem(
          `${element.checkpoint.status.toUpperCase()} (${element.checkpoint.id.slice(0, 8)})`,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = element.checkpoint.createdAt.slice(0, 19).replace("T", " ");
        item.tooltip = `Changed paths: ${element.checkpoint.changedPaths.length}\nGit HEAD: ${element.checkpoint.gitHeadSha ?? "n/a"}`;
        item.iconPath = new vscode.ThemeIcon(
          element.checkpoint.status === "accepted" ? "pass" : "bookmark"
        );
        item.contextValue = `checkpoint:${element.checkpoint.status}`;
        return item;
      }

      case "regression": {
        const item = new vscode.TreeItem(
          `${element.event.profileLabel} (${element.event.status})`,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = `${element.event.affectedPaths.length} changed paths`;
        item.iconPath = new vscode.ThemeIcon(
          element.event.status === "resolved" || element.event.status === "not-a-regression"
            ? "check"
            : "flame"
        );
        item.contextValue = `regression:${element.event.status}`;
        item.command = {
          command: "learningAssistant.openTaskDetail",
          title: "Open Regression",
          arguments: [undefined, "regressions", element.event.id],
        };
        return item;
      }
    }
  }

  getChildren(element?: ProjectTreeNode): ProjectTreeNode[] {
    if (!this.state) {
      if (element) {
        return [];
      }
      return [
        {
          kind: "welcomeAction",
          label: "Initialize AI Project Plan",
          description: "Enter a goal",
          commandId: "learningAssistant.initializeProject",
          icon: "sparkle",
        },
        {
          kind: "welcomeAction",
          label: "Create Sample Task Plan",
          description: "Offline starter",
          commandId: "learningAssistant.createSamplePlan",
          icon: "book",
        },
        {
          kind: "welcomeAction",
          label: "Configure AI Provider & Key",
          description: "SecretStorage",
          commandId: "learningAssistant.configureProvider",
          icon: "key",
        },
      ];
    }

    const state = this.state;
    const latestPlan =
      state.plans.find((p) => p.version === state.project.activePlanVersion) ??
      [...state.plans].sort((a, b) => b.version - a.version)[0];

    if (!element) {
      const nodes: ProjectTreeNode[] = [{ kind: "projectHeader", state, plan: latestPlan }];
      if (latestPlan) {
        const taskById = new Map(state.tasks.map((t) => [t.id, t]));
        for (const milestone of latestPlan.milestones) {
          const milestoneTasks = milestone.taskIds
            .map((id) => taskById.get(id))
            .filter((t): t is Task => Boolean(t));
          nodes.push({ kind: "milestone", milestone, tasks: milestoneTasks });
        }
      }
      nodes.push({
        kind: "section",
        section: "verification",
        count: state.verificationProfiles.length,
      });
      nodes.push({
        kind: "section",
        section: "checkpoints",
        count: state.checkpoints.length,
      });
      nodes.push({
        kind: "section",
        section: "regressions",
        count: state.regressionEvents.length,
      });
      return nodes;
    }

    if (element.kind === "milestone") {
      return element.tasks.map((task) => ({
        kind: "task",
        task,
        isActive: state.project.activeTaskId === task.id,
      }));
    }

    if (element.kind === "section") {
      if (element.section === "verification") {
        return state.verificationProfiles.map((profile) => ({ kind: "profile", profile }));
      }
      if (element.section === "checkpoints") {
        return [...state.checkpoints]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((checkpoint) => ({ kind: "checkpoint", checkpoint }));
      }
      if (element.section === "regressions") {
        return [...state.regressionEvents]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((event) => ({ kind: "regression", event }));
      }
    }

    return [];
  }
}
