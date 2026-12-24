#!/usr/bin/env node
/**
 * Diff-hunk Design System Token Gate (Brownfield-Safe CI / Pre-Merge Check)
 *
 * Scans ONLY newly added lines (`+` lines from `git diff -U0`) in touched UI files
 * so you can drop this into a messy 200-file legacy repo without breaking old code.
 *
 * Blocks:
 *  1. Raw color literals (#hex, rgb/rgba, hsl/hsla, oklch) outside tokens.css
 *  2. Inline style literals (style={{ ... }} with raw px/colors)
 *  3. Unregistered CSS variables (e.g. agent reward-hacking `var(--orange-tmp)`)
 *     not present in the canonical tokens.css whitelist.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const RAW_COLOR_RE = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\s*\(/i;
const INLINE_STYLE_LITERAL_RE = /style=\{\{[^}]*(?:#[0-9a-f]{3,8}|borderRadius\s*:\s*\d|padding\s*:\s*["'\d])/i;
const CSS_VAR_USE_RE = /var\(\s*(--[a-z0-9-]+)\s*(?:,([^)]+))?\)/gi;
const UI_EXT_RE = /\.(?:tsx|jsx|css|scss|vue|svelte|astro)$/i;
const ALLOWLIST_PATH_RE = /(?:tokens\.css$|\.test\.|\.spec\.|\.stories\.|\/charts\/|\/svg-icons\/)/i;

export function extractAllowedTokens(tokensCss) {
  return new Set([...String(tokensCss || "").matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
}

export function checkAddedLine(line, lineNo, file, allowedTokens) {
  const issues = [];
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
    return issues;
  }
  // Ignore URL hashes like href="#contact" or url(#grad)
  const sanitized = line.replace(/(?:href|to|url)\s*=\s*["']#[^"']*["']/gi, "").replace(/url\(#[^)]+\)/gi, "");

  // Strip var(...) fallbacks before raw color check so fallback violations are reported cleanly once
  const withoutVarFallbacks = sanitized.replace(CSS_VAR_USE_RE, "var($1)");

  if (INLINE_STYLE_LITERAL_RE.test(sanitized)) {
    issues.push(`${file}:${lineNo} — inline style literal bypasses design tokens`);
  } else if (RAW_COLOR_RE.test(withoutVarFallbacks)) {
    issues.push(`${file}:${lineNo} — raw color literal outside tokens.css`);
  }

  for (const m of sanitized.matchAll(CSS_VAR_USE_RE)) {
    const tokenName = m[1];
    const fallback = (m[2] || "").trim();
    if (!allowedTokens.has(tokenName)) {
      issues.push(`${file}:${lineNo} — unregistered token ${tokenName} (not in tokens.css whitelist)`);
    }
    if (fallback && RAW_COLOR_RE.test(fallback)) {
      issues.push(`${file}:${lineNo} — raw color fallback (${fallback}) inside var(${tokenName})`);
    }
  }
  return issues;
}

export function scanUnifiedDiff(diffText, allowedTokens) {
  const issues = [];
  let curFile = "";
  let curLine = 0;

  for (const raw of String(diffText || "").split(/\r?\n/)) {
    if (raw.startsWith("+++ b/")) {
      curFile = raw.slice(6).trim();
      continue;
    }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      curLine = Number(hunk[1]) - 1;
      continue;
    }
    if (!curFile || !UI_EXT_RE.test(curFile) || ALLOWLIST_PATH_RE.test(curFile)) continue;
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      curLine += 1;
      issues.push(...checkAddedLine(raw.slice(1), curLine, curFile, allowedTokens));
    }
  }
  return issues;
}

// CLI entrypoint: node check-ds-tokens.mjs --tokens src/tokens.css [--base origin/main]
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const args = process.argv.slice(2);
  const tokIdx = args.indexOf("--tokens");
  const baseIdx = args.indexOf("--base");
  const tokensPath = tokIdx >= 0 ? args[tokIdx + 1] : "src/tokens.css";
  const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : "origin/main";

  const allowed = extractAllowedTokens(fs.readFileSync(tokensPath, "utf8"));
  const diff = execFileSync("git", ["diff", "-U0", `${baseRef}...HEAD`], { encoding: "utf8" });
  const issues = scanUnifiedDiff(diff, allowed);
  if (issues.length > 0) {
    console.error(`[FAIL] DS Token Gate blocked ${issues.length} violation(s):\n` + issues.map((i) => `  - ${i}`).join("\n"));
    process.exit(1);
  }
  console.log(`[PASS] DS Token Gate: 0 violations on added diff hunks (${allowed.size} tokens whitelisted).`);
}
