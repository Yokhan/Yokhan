#!/usr/bin/env node
/**
 * Diff-hunk Design System Token Gate (Brownfield-Safe 80/20 CI Ratchet)
 *
 * Scans ONLY newly added lines (`+` lines from `git diff -U0`) in touched UI files
 * so you can drop this into a messy legacy repo without breaking untouched code.
 * Complements (does not replace) full AST linters like Stylelint / ESLint.
 *
 * Blocks on added lines:
 *  1. Raw color literals (#hex, rgb/rgba, hsl/hsla, oklch) outside tokens.css
 *  2. Tailwind arbitrary color/radius/spacing escapes (bg-[#...], rounded-[14px], p-[12px])
 *  3. Inline style blocks (both single-line and multiline `style={{`)
 *  4. Unregistered CSS variables (`var(--orange-tmp)`) & raw color fallbacks (`var(--ok, #ff6b2c)`)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const RAW_COLOR_RE = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color-mix)\s*\(/i;
const TAILWIND_ARBITRARY_RE = /\b(?:bg|text|border|ring|fill|stroke|rounded|p|px|py|m|mx|my|gap)-\[(?:#[0-9a-f]{3,8}|[0-9.]+(?:px|rem)|(?:rgb|hsl|oklch)[^\]]+)\]/i;
const INLINE_STYLE_OPEN_RE = /\bstyle\s*=\s*\{\{/;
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
  const sanitized = line.replace(/(?:href|to|url)\s*=\s*["']#[^"']*["']/gi, "").replace(/url\(#[^)]+\)/gi, "");
  const withoutVarFallbacks = sanitized.replace(CSS_VAR_USE_RE, "var($1)");

  if (INLINE_STYLE_OPEN_RE.test(sanitized)) {
    issues.push(`${file}:${lineNo} — inline style={{...}} bypasses design tokens (single or multiline)`);
  }
  if (TAILWIND_ARBITRARY_RE.test(sanitized)) {
    issues.push(`${file}:${lineNo} — Tailwind arbitrary value bypasses design tokens`);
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
