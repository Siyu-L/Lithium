import { SecretFinding } from "../domain/models";
import { applyRedactionSelections, isSensitiveFilePath, RedactionMatch, scanAndRedactText } from "../security/redaction";

export interface ScannedFileContent {
  relativePath: string;
  redactedContent: string;
  findings: SecretFinding[];
  matches: RedactionMatch[];
}

export class SecretScanner {
  isSensitivePath(relativePath: string): boolean {
    return isSensitiveFilePath(relativePath);
  }

  scanText(relativePath: string, content: string): ScannedFileContent {
    const { text, matches } = scanAndRedactText(relativePath, content);
    return {
      relativePath,
      redactedContent: text,
      findings: matches.map((m) => m.finding),
      matches,
    };
  }

  resolveTextWithOverrides(scanned: ScannedFileContent, updatedFindings: SecretFinding[]): string {
    return applyRedactionSelections(scanned.redactedContent, scanned.matches, updatedFindings);
  }
}
