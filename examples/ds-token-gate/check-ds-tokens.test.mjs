import assert from "node:assert/strict";
import test from "node:test";
import { extractAllowedTokens, scanUnifiedDiff } from "./check-ds-tokens.mjs";

const TOKENS_CSS = `
:root {
  --buffit-accent: #e85d22;
  --buffit-surface: #fffefb;
  --buffit-radius-md: 12px;
}
`;
const allowed = extractAllowedTokens(TOKENS_CSS);

test("blocks raw hex, rgb/oklch, and inline style literals on added lines", () => {
  const diff = [
    "+++ b/src/pages/Checkout.tsx",
    "@@ -10,0 +11,3 @@",
    '+<button style={{ background: "#ff6b2c", borderRadius: 14 }}>Upgrade</button>',
    "+const tint = 'oklch(0.7 0.2 30)';",
    "+const box = 'rgba(255, 107, 44, 0.5)';",
  ].join("\n");
  const issues = scanUnifiedDiff(diff, allowed);
  assert.equal(issues.length, 3);
});

test("blocks agent reward-hacking via unregistered var(--orange-tmp) and raw fallback", () => {
  const diff = [
    "+++ b/src/components/UpgradeCard.css",
    "@@ -4,0 +5,2 @@",
    "+  background: var(--orange-tmp);",
    "+  color: var(--buffit-accent, #ff6b2c);",
  ].join("\n");
  const issues = scanUnifiedDiff(diff, allowed);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /unregistered token --orange-tmp/i);
  assert.match(issues[1], /raw color fallback/i);
});

test("passes registered tokens, URL anchors, and untouched legacy code", () => {
  const diff = [
    "+++ b/src/pages/Checkout.tsx",
    "@@ -40,2 +40,3 @@",
    " // Legacy untouched line with #123456 is not prefixed with '+' so it is ignored",
    '+<a href="#pricing" className="btn">Pricing</a>',
    "+  background: var(--buffit-accent);",
  ].join("\n");
  const issues = scanUnifiedDiff(diff, allowed);
  assert.deepEqual(issues, []);
});
