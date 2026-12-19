import { SecretFinding } from "../domain/models";

export interface SecretPattern {
  name: string;
  regex: RegExp;
}

const DEFAULT_SECRET_PATTERNS: SecretPattern[] = [
  { name: "PRIVATE_KEY", regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { name: "ANTHROPIC_KEY", regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: "OPENAI_KEY", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: "GOOGLE_API_KEY", regex: /\bAIza[0-9A-Za-z_-]{20,}/g },
  { name: "GITHUB_TOKEN", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: "GITHUB_PAT", regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "AWS_ACCESS_KEY", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "JWT", regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: "BEARER_TOKEN", regex: /\bBearer\s+[A-Za-z0-9._-]{16,}/gi },
  {
    name: "GENERIC_SECRET_ASSIGNMENT",
    regex: /\b(?:api_key|apikey|secret_key|access_token|auth_token|password|passwd|db_password)\s*[:=]\s*["']([^"'\n]{8,})["']/gi,
  },
];

const SENSITIVE_FILENAME_PATTERNS: RegExp[] = [
  /^\.env(?:\..*)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /^id_rsa(?:\..*)?$/i,
  /^id_ed25519(?:\..*)?$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^\.htpasswd$/i,
  /credentials\.json$/i,
  /secrets?\.(?:json|ya?ml|toml|ini|txt)$/i,
];

export function isSensitiveFilePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  const baseName = segments[segments.length - 1] ?? normalized;
  if (baseName === ".env.example" || baseName === ".env.template" || baseName === ".env.sample") {
    return false;
  }
  return SENSITIVE_FILENAME_PATTERNS.some((re) => re.test(baseName));
}

export interface RedactionMatch {
  finding: SecretFinding;
  originalValue: string;
}

export interface RedactionResult {
  text: string;
  matches: RedactionMatch[];
}

export function scanAndRedactText(
  relativePath: string,
  content: string,
  patterns: SecretPattern[] = DEFAULT_SECRET_PATTERNS
): RedactionResult {
  const matches: RedactionMatch[] = [];
  let redactedText = content;
  let counter = 0;

  // Collect raw matches with offsets first to avoid re-scanning placeholders
  const spans: Array<{ start: number; end: number; patternName: string; originalValue: string }> = [];

  for (const pattern of patterns) {
    const regex = new RegExp(pattern.regex.source, pattern.regex.flags);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      const fullMatch = m[0];
      const capturedSecret = m[1];
      const valueToRedact = capturedSecret ?? fullMatch;
      const valueOffsetInMatch = capturedSecret ? fullMatch.indexOf(capturedSecret) : 0;
      const start = m.index + Math.max(0, valueOffsetInMatch);
      const end = start + valueToRedact.length;

      const overlaps = spans.some((s) => !(end <= s.start || start >= s.end));
      if (!overlaps && valueToRedact.length > 0) {
        spans.push({
          start,
          end,
          patternName: pattern.name,
          originalValue: valueToRedact,
        });
      }
      if (m[0].length === 0) {
        regex.lastIndex++;
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);

  if (spans.length === 0) {
    return { text: content, matches: [] };
  }

  const chunks: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    counter++;
    const line = content.slice(0, span.start).split("\n").length;
    const placeholder = `[REDACTED:${span.patternName}#${counter}]`;
    const id = `${relativePath}#${counter}`;
    chunks.push(content.slice(cursor, span.start));
    chunks.push(placeholder);
    cursor = span.end;

    matches.push({
      finding: {
        id,
        relativePath,
        patternName: span.patternName,
        line,
        placeholder,
        masked: true,
      },
      originalValue: span.originalValue,
    });
  }
  chunks.push(content.slice(cursor));
  redactedText = chunks.join("");

  return { text: redactedText, matches };
}

/**
 * Reverses redaction for any finding the user explicitly marks masked=false.
 */
export function applyRedactionSelections(
  redactedText: string,
  matches: RedactionMatch[],
  findingsState: SecretFinding[]
): string {
  const maskedById = new Map(findingsState.map((f) => [f.id, f.masked]));
  let result = redactedText;
  for (const match of matches) {
    const shouldMask = maskedById.get(match.finding.id) ?? true;
    if (!shouldMask) {
      result = result.replace(match.finding.placeholder, match.originalValue);
    }
  }
  return result;
}
