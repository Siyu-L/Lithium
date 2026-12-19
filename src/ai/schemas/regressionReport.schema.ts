import { SuspectedCause } from "../../domain/models";
import { AppError } from "../../util/errors";
import {
  asNonEmptyString,
  asOptionalString,
  asOptionalStringArray,
  isPlainObject,
} from "./schemaUtils";

export const REGRESSION_REPORT_SCHEMA_VERSION = "regression-report-v1";

export interface RegressionReportDto {
  schemaVersion: string;
  summary: string;
  suspectedCauses: SuspectedCause[];
  relevantLocations: Array<{
    filePath: string;
    lineRange?: string;
    note: string;
  }>;
  diagnosticSteps: string[];
  gitBisectGuidance?: string;
  uncertaintyNotes: string;
}

const VALID_CONFIDENCE = new Set<"high" | "medium" | "low">(["high", "medium", "low"]);

export function parseRegressionReportResponse(raw: unknown): RegressionReportDto {
  if (!isPlainObject(raw)) {
    throw new AppError("AI_INVALID_RESPONSE", "Regression report response must be a JSON object.");
  }

  const summary = asNonEmptyString(raw.summary, "summary");
  const rawCauses = Array.isArray(raw.suspectedCauses) ? raw.suspectedCauses : [];
  if (rawCauses.length === 0) {
    throw new AppError("AI_INVALID_RESPONSE", "Regression report must include at least one suspected cause hypothesis.");
  }

  const suspectedCauses: SuspectedCause[] = rawCauses.map((c, idx) => {
    if (!isPlainObject(c)) {
      throw new AppError("AI_INVALID_RESPONSE", `Suspected cause at index ${idx} must be an object.`);
    }
    const confRaw = (asOptionalString(c.confidence) ?? "low") as "high" | "medium" | "low";
    const confidence = VALID_CONFIDENCE.has(confRaw) ? confRaw : "low";
    return {
      hypothesis: asNonEmptyString(c.hypothesis, `suspectedCauses[${idx}].hypothesis`),
      confidence,
      evidence: asOptionalStringArray(c.evidence),
      relatedTaskIds: asOptionalStringArray(c.relatedTaskIds),
      relatedFiles: asOptionalStringArray(c.relatedFiles),
      alternativeExplanation:
        asOptionalString(c.alternativeExplanation) ??
        "Could be an unrelated environment change or latent defect exposed by later changes.",
    };
  });

  const rawLocs = Array.isArray(raw.relevantLocations) ? raw.relevantLocations : [];
  const relevantLocations = rawLocs
    .filter((l): l is Record<string, unknown> => isPlainObject(l))
    .map((l, idx) => ({
      filePath: asNonEmptyString(l.filePath, `relevantLocations[${idx}].filePath`),
      lineRange: asOptionalString(l.lineRange),
      note: asOptionalString(l.note) ?? "",
    }));

  return {
    schemaVersion: asOptionalString(raw.schemaVersion) ?? REGRESSION_REPORT_SCHEMA_VERSION,
    summary,
    suspectedCauses,
    relevantLocations,
    diagnosticSteps: asOptionalStringArray(raw.diagnosticSteps),
    gitBisectGuidance: asOptionalString(raw.gitBisectGuidance),
    uncertaintyNotes:
      asOptionalString(raw.uncertaintyNotes) ??
      "Correlation in timing does not prove causation; verify hypotheses locally.",
  };
}
