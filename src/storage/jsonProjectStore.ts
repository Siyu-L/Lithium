import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ProjectState } from "../domain/models";
import { AppError, getErrorMessage } from "../util/errors";
import { atomicWriteFile, ensureDir, fileExists } from "../util/fsUtils";
import { ProjectStore } from "./projectStore";
import { validateAndMigrateState } from "./migrations/migrator";

export class JsonProjectStore implements ProjectStore {
  private readonly stateFilePath: string;

  constructor(
    private readonly baseDir: string,
    private readonly locationLabel = "workspace-storage"
  ) {
    this.stateFilePath = path.join(baseDir, "project-state.json");
  }

  getBaseDirectory(): string {
    return this.baseDir;
  }

  getStorageLocationDescription(): string {
    return `${this.locationLabel} (${this.baseDir})`;
  }

  async exists(): Promise<boolean> {
    return fileExists(this.stateFilePath);
  }

  async load(): Promise<ProjectState | null> {
    if (!(await this.exists())) {
      return null;
    }

    let rawText: string;
    try {
      rawText = await fs.readFile(this.stateFilePath, "utf8");
    } catch (err) {
      throw new AppError("STORAGE_IO_ERROR", `Failed to read project state: ${getErrorMessage(err)}`, {
        cause: err,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      const backupPath = await this.backupFile("corrupt");
      throw new AppError(
        "STORAGE_CORRUPT",
        `Project state JSON is malformed. A backup was saved to ${backupPath}.`,
        { details: { backupPath }, cause: err }
      );
    }

    try {
      return validateAndMigrateState(parsed);
    } catch (err) {
      if (err instanceof AppError && err.code === "STORAGE_CORRUPT") {
        const backupPath = await this.backupFile("invalid");
        throw new AppError(
          "STORAGE_CORRUPT",
          `${err.message} A backup was saved to ${backupPath}.`,
          { details: { ...err.details, backupPath }, cause: err }
        );
      }
      throw err;
    }
  }

  async save(state: ProjectState): Promise<void> {
    try {
      await ensureDir(this.baseDir);
      const serialized = `${JSON.stringify(state, null, 2)}\n`;
      await atomicWriteFile(this.stateFilePath, serialized);
    } catch (err) {
      throw new AppError("STORAGE_IO_ERROR", `Failed to save project state: ${getErrorMessage(err)}`, {
        cause: err,
      });
    }
  }

  private async backupFile(tag: string): Promise<string> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(this.baseDir, `project-state.${tag}.${timestamp}.bak`);
    try {
      await fs.copyFile(this.stateFilePath, backupPath);
    } catch {
      // Best-effort backup; caller still receives the recoverable error
    }
    return backupPath;
  }
}
