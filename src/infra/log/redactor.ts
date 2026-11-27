/**
 * Removes secrets from text before it is written anywhere (logs, transcripts, crash reports). Two layers:
 * known secret values registered at runtime (API keys revealed for a spawn, the Labeo MCP token, the Cursor key),
 * and patterns for common key formats in case an unknown one slips into agent output.
 */
export const REDACTED = '«redacted»';

const PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{16,}/g, // Anthropic
  /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, // OpenAI
  /\b(?:key|crsr)_[A-Za-z0-9]{24,}\b/g, // Cursor user API keys
  /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/g, // GitHub tokens
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\b[a-f0-9]{48,}\b/gi, // long hex tokens (the Labeo MCP token is 48 hex chars; git SHAs are 40 and stay)
];

export class Redactor {
  private readonly known = new Set<string>();

  /** Registers a value that must never appear in output. Values shorter than 8 chars are ignored (too many false hits). */
  register(secret: string): void { if (secret.length >= 8) this.known.add(secret); }
  forget(secret: string): void { this.known.delete(secret); }

  redact(text: string): string {
    let out = text;
    // Longest first, so a secret that contains another is removed whole.
    for (const s of [...this.known].sort((a, b) => b.length - a.length)) out = out.split(s).join(REDACTED);
    for (const re of PATTERNS) out = out.replace(re, REDACTED);
    return out;
  }
}
