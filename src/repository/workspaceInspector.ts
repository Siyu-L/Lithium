import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { VerificationProfile } from "../domain/models";
import { fileExists, resolveWithinRoot, toPosixPath, truncateWithMarker } from "../util/fsUtils";
import { isSensitiveFilePath } from "../security/redaction";

export interface WorkspaceInventory {
  workspaceRoot: string;
  workspaceName: string;
  isEmpty: boolean;
  fileCount: number;
  truncatedTree: boolean;
  files: string[];
  detectedLanguages: string[];
  buildAndConfigFiles: string[];
  testFiles: string[];
  readmeExcerpts: Array<{ path: string; content: string; truncated: boolean }>;
  configExcerpts: Array<{ path: string; content: string; truncated: boolean }>;
  suggestedVerificationProfiles: VerificationProfile[];
}

export interface InspectOptions {
  maxTreeEntries?: number;
  maxExcerptBytes?: number;
  excludeGlobs?: string[];
  defaultTimeoutMs?: number;
}

const DEFAULT_EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  "build",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  "target",
  ".learning-assistant",
]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svgz",
  ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".wasm",
  ".mp3", ".mp4", ".wav", ".avi", ".mov",
  ".ttf", ".woff", ".woff2", ".eot",
  ".db", ".sqlite", ".sqlite3",
  ".pyc", ".class", ".o", ".a",
]);

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".py": "Python",
  ".rs": "Rust",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".cs": "C#",
  ".cpp": "C++",
  ".cc": "C++",
  ".c": "C",
  ".rb": "Ruby",
  ".php": "PHP",
  ".swift": "Swift",
  ".sh": "Shell",
  ".sql": "SQL",
};

const CONFIG_FILENAMES = new Set([
  "package.json",
  "tsconfig.json",
  "pyproject.toml",
  "requirements.txt",
  "setup.py",
  "cargo.toml",
  "go.mod",
  "makefile",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
]);

export function globToRegExp(glob: string): RegExp {
  let normalized = glob.trim().replace(/\\/g, "/");
  if (normalized.startsWith("/")) {
    normalized = normalized.slice(1);
  }
  const hasSlash = normalized.includes("/");
  let pattern = "^";
  if (!hasSlash) {
    pattern += "(?:.*/)?";
  }
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          pattern += "(?:.*/)?";
          i += 3;
          continue;
        }
        pattern += ".*";
        i += 2;
        continue;
      }
      pattern += "[^/]*";
    } else if (ch === "?") {
      pattern += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      pattern += `\\${ch}`;
    } else {
      pattern += ch;
    }
    i++;
  }
  pattern += "(?:/.*)?$";
  return new RegExp(pattern);
}

export class IgnoreMatcher {
  private readonly rules: Array<{ negated: boolean; regex: RegExp }> = [];

  constructor(gitignoreLines: string[], extraExcludeGlobs: string[] = []) {
    for (const raw of gitignoreLines) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) {
        continue;
      }
      const negated = line.startsWith("!");
      const body = (negated ? line.slice(1) : line).replace(/\/$/, "");
      if (!body) {
        continue;
      }
      this.rules.push({ negated, regex: globToRegExp(body) });
    }
    for (const glob of extraExcludeGlobs) {
      if (glob.trim()) {
        this.rules.push({ negated: false, regex: globToRegExp(glob) });
      }
    }
  }

  isIgnored(relativePosixPath: string): boolean {
    const segments = relativePosixPath.split("/");
    if (segments.some((s) => DEFAULT_EXCLUDED_DIRS.has(s))) {
      return true;
    }
    let ignored = false;
    for (const rule of this.rules) {
      if (rule.regex.test(relativePosixPath)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  }
}

export function isLikelyBinaryPath(relativePath: string): boolean {
  const ext = path.extname(relativePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export async function isBinaryFile(fullPath: string): Promise<boolean> {
  if (isLikelyBinaryPath(fullPath)) {
    return true;
  }
  try {
    const handle = await fs.open(fullPath, "r");
    try {
      const buf = Buffer.alloc(1024);
      const { bytesRead } = await handle.read(buf, 0, 1024, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (buf[i] === 0) {
          return true;
        }
      }
      return false;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

export class WorkspaceInspector {
  async buildIgnoreMatcher(workspaceRoot: string, extraExcludeGlobs: string[] = []): Promise<IgnoreMatcher> {
    const gitignorePath = path.join(workspaceRoot, ".gitignore");
    let lines: string[] = [];
    if (await fileExists(gitignorePath)) {
      const content = await fs.readFile(gitignorePath, "utf8").catch(() => "");
      lines = content.split(/\r?\n/);
    }
    return new IgnoreMatcher(lines, extraExcludeGlobs);
  }

  async inspect(workspaceRoot: string, options: InspectOptions = {}): Promise<WorkspaceInventory> {
    const maxTreeEntries = options.maxTreeEntries ?? 300;
    const maxExcerptBytes = options.maxExcerptBytes ?? 16 * 1024;
    const defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;

    const matcher = await this.buildIgnoreMatcher(workspaceRoot, options.excludeGlobs ?? []);
    const files: string[] = [];
    let truncatedTree = false;

    const walk = async (dir: string): Promise<void> => {
      if (files.length >= maxTreeEntries) {
        truncatedTree = true;
        return;
      }
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (files.length >= maxTreeEntries) {
          truncatedTree = true;
          return;
        }
        const full = path.join(dir, entry.name);
        const rel = toPosixPath(path.relative(workspaceRoot, full));
        if (!rel || matcher.isIgnored(rel)) {
          continue;
        }
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          files.push(rel);
        }
      }
    };

    await walk(workspaceRoot);

    const detectedLanguages = new Set<string>();
    const buildAndConfigFiles: string[] = [];
    const testFiles: string[] = [];
    const readmeCandidates: string[] = [];

    for (const rel of files) {
      const ext = path.extname(rel).toLowerCase();
      const lang = EXTENSION_LANGUAGE_MAP[ext];
      if (lang) {
        detectedLanguages.add(lang);
      }

      const lowerBase = path.basename(rel).toLowerCase();
      if (CONFIG_FILENAMES.has(lowerBase)) {
        buildAndConfigFiles.push(rel);
      }
      if (/^readme(?:\..+)?$/i.test(lowerBase)) {
        readmeCandidates.push(rel);
      }
      if (/(?:^|\/)(?:tests?|__tests__|spec)\//i.test(rel) || /\.(?:test|spec)\.[a-z0-9]+$/i.test(lowerBase) || /^test_/.test(lowerBase)) {
        testFiles.push(rel);
      }
    }

    const readExcerpt = async (rel: string): Promise<{ path: string; content: string; truncated: boolean } | null> => {
      if (isSensitiveFilePath(rel)) {
        return null;
      }
      const full = resolveWithinRoot(workspaceRoot, rel);
      if (await isBinaryFile(full)) {
        return null;
      }
      const raw = await fs.readFile(full, "utf8").catch(() => null);
      if (raw === null) {
        return null;
      }
      const res = truncateWithMarker(raw, maxExcerptBytes, rel);
      return { path: rel, content: res.text, truncated: res.truncated };
    };

    const readmeExcerpts: Array<{ path: string; content: string; truncated: boolean }> = [];
    for (const rel of readmeCandidates.slice(0, 3)) {
      const excerpt = await readExcerpt(rel);
      if (excerpt) {
        readmeExcerpts.push(excerpt);
      }
    }

    const configExcerpts: Array<{ path: string; content: string; truncated: boolean }> = [];
    for (const rel of buildAndConfigFiles.slice(0, 6)) {
      const excerpt = await readExcerpt(rel);
      if (excerpt) {
        configExcerpts.push(excerpt);
      }
    }

    const suggestedVerificationProfiles = await this.discoverVerificationProfiles(
      workspaceRoot,
      files,
      defaultTimeoutMs
    );

    return {
      workspaceRoot,
      workspaceName: path.basename(workspaceRoot) || "workspace",
      isEmpty: files.length === 0,
      fileCount: files.length,
      truncatedTree,
      files,
      detectedLanguages: Array.from(detectedLanguages).sort(),
      buildAndConfigFiles,
      testFiles,
      readmeExcerpts,
      configExcerpts,
      suggestedVerificationProfiles,
    };
  }

  private async discoverVerificationProfiles(
    workspaceRoot: string,
    files: string[],
    defaultTimeoutMs: number
  ): Promise<VerificationProfile[]> {
    const suggestions: VerificationProfile[] = [];
    const seenCommands = new Set<string>();

    const addSuggestion = (label: string, command: string, required = false): void => {
      if (seenCommands.has(command)) {
        return;
      }
      seenCommands.add(command);
      suggestions.push({
        id: `profile-${crypto.createHash("sha256").update(command).digest("hex").slice(0, 10)}`,
        label,
        command,
        timeoutMs: defaultTimeoutMs,
        approved: false,
        requiredForAcceptance: required,
        source: "discovered",
      });
    };

    if (files.includes("package.json")) {
      const pkgText = await fs.readFile(path.join(workspaceRoot, "package.json"), "utf8").catch(() => "");
      try {
        const pkg = JSON.parse(pkgText) as { scripts?: Record<string, string> };
        const scripts = pkg.scripts ?? {};
        if (scripts.test && !scripts.test.includes("no test specified")) {
          addSuggestion("npm test", "npm test", true);
        }
        if (scripts.build) {
          addSuggestion("npm run build", "npm run build", false);
        }
        if (scripts.typecheck) {
          addSuggestion("npm run typecheck", "npm run typecheck", false);
        }
        if (scripts.lint) {
          addSuggestion("npm run lint", "npm run lint", false);
        }
      } catch {
        // Ignore malformed package.json
      }
    }

    if (files.includes("tsconfig.json") && !seenCommands.has("npm run build")) {
      addSuggestion("TypeScript check", "npx tsc --noEmit", false);
    }
    if (files.includes("pyproject.toml") || files.includes("pytest.ini")) {
      addSuggestion("pytest", "pytest", true);
    }
    if (files.includes("Cargo.toml")) {
      addSuggestion("cargo test", "cargo test", true);
    }
    if (files.includes("go.mod")) {
      addSuggestion("go test", "go test ./...", true);
    }

    return suggestions;
  }
}
