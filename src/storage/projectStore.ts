import { ProjectState } from "../domain/models";

export interface ProjectStore {
  exists(): Promise<boolean>;
  load(): Promise<ProjectState | null>;
  save(state: ProjectState): Promise<void>;
  getStorageLocationDescription(): string;
  getBaseDirectory(): string;
}
