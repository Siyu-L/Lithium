import { CURRENT_SCHEMA_VERSION, ProjectState } from "../../domain/models";
import { AppError } from "../../util/errors";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates and migrates raw parsed JSON into a current-version ProjectState.
 */
export function validateAndMigrateState(raw: unknown): ProjectState {
  if (!isRecord(raw)) {
    throw new AppError("STORAGE_CORRUPT", "Project state file must contain a JSON object.");
  }

  const version = raw.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new AppError("STORAGE_CORRUPT", "Project state is missing a valid numeric schemaVersion.");
  }

  if (version > CURRENT_SCHEMA_VERSION) {
    throw new AppError(
      "STORAGE_INCOMPATIBLE_VERSION",
      `Project state uses schemaVersion ${version}, which is newer than supported version ${CURRENT_SCHEMA_VERSION}. Please update the extension.`,
      { details: { foundVersion: version, supportedVersion: CURRENT_SCHEMA_VERSION } }
    );
  }

  // Migrate older versions here in future releases.
  const migrated: Record<string, unknown> = { ...raw };

  if (!isRecord(migrated.project) || typeof migrated.project.id !== "string" || typeof migrated.project.goal !== "string") {
    throw new AppError("STORAGE_CORRUPT", "Project state is missing a valid 'project' record.");
  }

  const requiredArrayFields = [
    "plans",
    "tasks",
    "assistanceSessions",
    "submissions",
    "reviews",
    "verificationProfiles",
    "verificationRuns",
    "checkpoints",
    "regressionEvents",
    "regressionInvestigations",
  ] as const;

  for (const field of requiredArrayFields) {
    if (migrated[field] === undefined) {
      migrated[field] = [];
    } else if (!Array.isArray(migrated[field])) {
      throw new AppError("STORAGE_CORRUPT", `Project state field '${field}' must be an array.`);
    }
  }

  migrated.schemaVersion = CURRENT_SCHEMA_VERSION;
  return migrated as unknown as ProjectState;
}
