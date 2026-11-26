import fs from "node:fs";
import path from "node:path";

const SCRIPT_DIR =
  import.meta.dirname ??
  path.dirname(
    decodeURIComponent(
      new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
    ),
  );
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const PER_AGENTS_MAX_BYTES = 24_000;
const TOTAL_AGENTS_MAX_BYTES = 120_000;
const VALID_SCOPE_STATUSES = new Set([
  "done",
  "in-progress",
  "planned",
  "existing",
  "dropped",
]);
const WALK_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".agents",
  ".claude",
  ".gemini",
  "services",
  "how-to-use",
  "coverage",
  "dist",
  "build",
  ".scratch",
]);

function readUtf8(filePath) {
  return fs
    .readFileSync(filePath, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n");
}

function hasExactCaseFile(dirPath, exactName) {
  if (!fs.existsSync(dirPath)) return false;
  try {
    return fs.readdirSync(dirPath).includes(exactName);
  } catch {
    return false;
  }
}

function stripMarkdownCode(markdown) {
  const withoutFences = markdown.replace(
    /^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm,
    (m) => m.replace(/[^\n]/g, ""),
  );
  return withoutFences.replace(/`[^`\n]+`/g, "");
}

function extractRelativeMarkdownLinks(markdown) {
  const cleaned = stripMarkdownCode(markdown);
  const links = [];
  const lines = cleaned.split("\n");

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    let pos = 0;

    while (pos < line.length) {
      const bracketClose = line.indexOf("](", pos);
      if (bracketClose === -1) break;

      const openParen = bracketClose + 1;
      let cursor = openParen + 1;
      let rawTarget = "";

      if (line[cursor] === "<") {
        const angleClose = line.indexOf(">", cursor + 1);
        if (angleClose === -1) {
          pos = bracketClose + 2;
          continue;
        }
        rawTarget = line.slice(cursor + 1, angleClose).trim();
        const closingParen = line.indexOf(")", angleClose + 1);
        pos = closingParen === -1 ? angleClose + 1 : closingParen + 1;
      } else {
        let depth = 1;
        while (cursor < line.length && depth > 0) {
          const ch = line[cursor];
          if (ch === "\\") {
            cursor += 2;
            continue;
          }
          if (ch === "(") depth++;
          else if (ch === ")") depth--;
          if (depth > 0) cursor++;
        }
        if (depth !== 0) {
          pos = bracketClose + 2;
          continue;
        }
        rawTarget = line.slice(openParen + 1, cursor).trim();
        pos = cursor + 1;
      }

      if (!rawTarget) continue;

      const titleMatch = rawTarget.match(/^(\S+?)\s+["'][\s\S]*["']$/);
      const targetNoTitle = (titleMatch ? titleMatch[1] : rawTarget).trim();
      if (!targetNoTitle || targetNoTitle.startsWith("#")) continue;
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetNoTitle)) continue;

      const [beforeHash, hashPart] = targetNoTitle.split("#");
      const noQuery = beforeHash.split("?")[0].trim();
      if (!noQuery) continue;

      let cleanTarget = noQuery;
      try {
        cleanTarget = decodeURIComponent(noQuery);
      } catch {
        cleanTarget = noQuery;
      }

      links.push({
        line: lineIdx + 1,
        rawTarget: targetNoTitle,
        cleanTarget,
        hash: hashPart ? hashPart.trim() : null,
      });
    }
  }

  return links;
}

function collectGovernanceDirs(dirPath, results) {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const hasAgents = entries.some((e) => e.isFile() && e.name === "AGENTS.md");
  const hasClaude = entries.some((e) => e.isFile() && e.name === "CLAUDE.md");
  if (hasAgents || hasClaude) {
    results.push({ dirPath, hasAgents, hasClaude });
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (WALK_SKIP_DIRS.has(entry.name) || entry.name.startsWith("wt-")) continue;
    collectGovernanceDirs(path.join(dirPath, entry.name), results);
  }
}

function relToRepo(absPath) {
  return path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
}

function parseYamlFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  return match ? match[1] : null;
}

// =============================================================================
// CHECK 1: Rules Budget & Link Integrity
// =============================================================================
function checkRulesBudgetAndLinks() {
  const failures = [];
  const dirMap = new Map();

  dirMap.set(REPO_ROOT, {
    dirPath: REPO_ROOT,
    hasAgents: hasExactCaseFile(REPO_ROOT, "AGENTS.md"),
    hasClaude: hasExactCaseFile(REPO_ROOT, "CLAUDE.md"),
  });

  const discovered = [];
  collectGovernanceDirs(REPO_ROOT, discovered);
  for (const item of discovered) {
    dirMap.set(item.dirPath, item);
  }

  let totalBytes = 0;
  let agentsCount = 0;
  let linksChecked = 0;

  for (const { dirPath, hasAgents, hasClaude } of dirMap.values()) {
    const relDir = relToRepo(dirPath) || ".";
    if (!hasAgents) {
      failures.push(`Missing AGENTS.md in ${relDir}`);
      continue;
    }
    if (!hasClaude) {
      failures.push(`Missing paired CLAUDE.md in ${relDir}`);
    }

    const agentsPath = path.join(dirPath, "AGENTS.md");
    const size = fs.statSync(agentsPath).size;
    agentsCount++;
    totalBytes += size;

    if (size >= PER_AGENTS_MAX_BYTES) {
      failures.push(
        `${relToRepo(agentsPath)} exceeds ${PER_AGENTS_MAX_BYTES} byte cap (${size} bytes)`,
      );
    }

    const content = readUtf8(agentsPath);
    const links = extractRelativeMarkdownLinks(content);
    for (const link of links) {
      linksChecked++;
      const resolved = path.resolve(dirPath, link.cleanTarget);
      if (!fs.existsSync(resolved)) {
        failures.push(
          `${relToRepo(agentsPath)}:${link.line} broken link "${link.rawTarget}" -> ${relToRepo(resolved)}`,
        );
      }
    }
  }

  if (totalBytes >= TOTAL_AGENTS_MAX_BYTES) {
    failures.push(
      `Total AGENTS.md size ${totalBytes} bytes exceeds healthy budget (${TOTAL_AGENTS_MAX_BYTES} bytes)`,
    );
  }

  return {
    id: 1,
    name: "Rules Budget & Link Integrity",
    passed: failures.length === 0,
    detail: `${agentsCount} AGENTS.md (${totalBytes}B), ${linksChecked} links`,
    failures,
  };
}

// =============================================================================
// CHECK 2: Skills Registry & Frontmatter
// =============================================================================
function checkSkillsRegistryAndFrontmatter() {
  const failures = [];
  const skillsJsonPath = path.join(REPO_ROOT, ".agents", "skills.json");
  const canonicalSkillsDir = path.join(REPO_ROOT, ".agents", "skills");

  if (!fs.existsSync(skillsJsonPath)) {
    failures.push("Missing .agents/skills.json");
  } else {
    try {
      const parsed = JSON.parse(readUtf8(skillsJsonPath));
      const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
      const resolvesToCanonical = entries.some((entry) => {
        if (!entry || typeof entry.path !== "string") return false;
        const resolved = path.resolve(REPO_ROOT, entry.path);
        return (
          path.normalize(resolved).toLowerCase() ===
          path.normalize(canonicalSkillsDir).toLowerCase()
        );
      });
      if (!resolvesToCanonical) {
        failures.push(".agents/skills.json does not resolve to .agents/skills");
      }
    } catch (err) {
      failures.push(`Invalid JSON in .agents/skills.json: ${err.message}`);
    }
  }

  let skillDirs = [];
  if (!fs.existsSync(canonicalSkillsDir)) {
    failures.push("Missing canonical skills directory .agents/skills");
  } else {
    skillDirs = fs
      .readdirSync(canonicalSkillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();

    if (skillDirs.length < 11) {
      failures.push(
        `Expected at least 11 skill directories in .agents/skills, found ${skillDirs.length}`,
      );
    }

    for (const dirName of skillDirs) {
      const skillDir = path.join(canonicalSkillsDir, dirName);
      if (!hasExactCaseFile(skillDir, "SKILL.md")) {
        failures.push(`Missing SKILL.md in ${relToRepo(skillDir)}`);
        continue;
      }

      const md = readUtf8(path.join(skillDir, "SKILL.md"));
      const fm = parseYamlFrontmatter(md);
      if (!fm) {
        failures.push(`${relToRepo(skillDir)}/SKILL.md missing YAML frontmatter`);
        continue;
      }

      const hasName = /^name:\s*["']?[^"'\n\s>|-]+.*$/m.test(fm);
      const hasInlineDesc = /^description:\s*(?![>|]\s*$)["']?\S+.*$/m.test(fm);
      const hasBlockDesc =
        /^description:\s*[>|][+-]?\s*\n(?:[ \t]+\S.*\n?)+/m.test(fm);

      if (!hasName) {
        failures.push(`${relToRepo(skillDir)}/SKILL.md missing frontmatter "name:"`);
      }
      if (!hasInlineDesc && !hasBlockDesc) {
        failures.push(
          `${relToRepo(skillDir)}/SKILL.md missing frontmatter "description:"`,
        );
      }
    }
  }

  return {
    id: 2,
    name: "Skills Registry & Frontmatter",
    passed: failures.length === 0,
    detail: `${skillDirs.length} skills verified`,
    failures,
  };
}

// =============================================================================
// CHECK 3: Multi-Harness MCP Parity
// =============================================================================
function checkMultiHarnessMcpParity() {
  const failures = [];
  const targets = [
    path.join(REPO_ROOT, ".mcp.json"),
    path.join(REPO_ROOT, ".gemini", "settings.json"),
    path.join(REPO_ROOT, ".agents", "plugins", "saer-workspace", "plugin.json"),
    path.join(REPO_ROOT, ".agents", "plugins", "saer-workspace", "mcp_config.json"),
  ];

  const deadPathPatterns = [
    /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"]+/i,
    /\/Users\/[^/\s"]+/i,
  ];

  const saerFingerprints = [];
  let validCount = 0;

  for (const filePath of targets) {
    const rel = relToRepo(filePath);
    if (!fs.existsSync(filePath)) {
      failures.push(`Missing MCP/plugin config: ${rel}`);
      continue;
    }

    const raw = readUtf8(filePath);
    for (const pattern of deadPathPatterns) {
      if (pattern.test(raw)) {
        failures.push(
          `${rel} contains hardcoded machine-specific path matching ${pattern}`,
        );
      }
    }

    try {
      const parsed = JSON.parse(raw);
      validCount++;
      const saerCfg = parsed?.mcpServers?.saer;
      if (saerCfg) {
        saerFingerprints.push({
          rel,
          command: String(saerCfg.command ?? ""),
          args: JSON.stringify(saerCfg.args ?? []),
        });
      }
    } catch (err) {
      failures.push(`Invalid JSON in ${rel}: ${err.message}`);
    }
  }

  if (saerFingerprints.length < 3) {
    failures.push("Expected saer MCP entry across .mcp.json, .gemini/settings.json, and plugin mcp_config.json");
  } else {
    const first = saerFingerprints[0];
    for (const item of saerFingerprints.slice(1)) {
      if (item.command !== first.command || item.args !== first.args) {
        failures.push(
          `MCP config mismatch: ${item.rel} (${item.command} ${item.args}) !== ${first.rel} (${first.command} ${first.args})`,
        );
      }
    }
  }

  return {
    id: 3,
    name: "Multi-Harness MCP Parity",
    passed: failures.length === 0,
    detail: `${validCount}/${targets.length} configs valid`,
    failures,
  };
}

// =============================================================================
// CHECK 4: Product CDD Integrity (PRODUCT.md)
// =============================================================================
function checkProductCddIntegrity() {
  const failures = [];
  if (!hasExactCaseFile(REPO_ROOT, "PRODUCT.md")) {
    failures.push("Missing exact-case PRODUCT.md");
  } else {
    const content = readUtf8(path.join(REPO_ROOT, "PRODUCT.md"));
    const preamble = content.split("\n").slice(0, 6).join("\n");
    const startsWithMarker =
      content.trimStart().startsWith("<!-- impeccable:product-schema 1 -->") ||
      /^<!-- impeccable:product-schema 1 -->$/m.test(preamble);
    if (!startsWithMarker) {
      failures.push("PRODUCT.md must start with <!-- impeccable:product-schema 1 -->");
    }
    for (const heading of ["Platform", "Users", "Product Purpose", "Hard Constraints"]) {
      if (!new RegExp(`^##\\s+${heading}\\s*$`, "m").test(content)) {
        failures.push(`PRODUCT.md missing required section "## ${heading}"`);
      }
    }
  }

  return {
    id: 4,
    name: "Product CDD Integrity (PRODUCT.md)",
    passed: failures.length === 0,
    detail: failures.length === 0 ? "PRODUCT.md schema verified" : "failed",
    failures,
  };
}

// =============================================================================
// CHECK 5: SDD Artifacts Presence & INDEX Links
// =============================================================================
function checkSddArtifactsPresence() {
  const failures = [];
  const required = [
    path.join(REPO_ROOT, "docs", "CONSTITUTION.md"),
    path.join(REPO_ROOT, "docs", "OWNER_DECISIONS.md"),
    path.join(REPO_ROOT, "docs", "INDEX.md"),
    path.join(REPO_ROOT, "docs", "specs", "_TEMPLATE.md"),
    path.join(REPO_ROOT, "test-preferences.json"),
  ];

  let present = 0;
  for (const filePath of required) {
    if (!fs.existsSync(filePath)) {
      failures.push(`Missing SDD artifact: ${relToRepo(filePath)}`);
    } else {
      present++;
    }
  }

  const prefsPath = path.join(REPO_ROOT, "test-preferences.json");
  if (fs.existsSync(prefsPath)) {
    try {
      const prefs = JSON.parse(readUtf8(prefsPath));
      if (!prefs.tool && !prefs.gate) {
        failures.push("test-preferences.json must define 'tool' or 'gate'");
      }
      if (!prefs.packageManager || !prefs.testDir || !prefs.runCommand) {
        failures.push(
          "test-preferences.json missing packageManager, testDir, or runCommand",
        );
      }
    } catch (err) {
      failures.push(`Invalid JSON in test-preferences.json: ${err.message}`);
    }
  }

  const indexPath = path.join(REPO_ROOT, "docs", "INDEX.md");
  let linkCount = 0;
  if (fs.existsSync(indexPath)) {
    const indexDir = path.dirname(indexPath);
    const links = extractRelativeMarkdownLinks(readUtf8(indexPath));
    linkCount = links.length;
    for (const link of links) {
      const resolved = path.resolve(indexDir, link.cleanTarget);
      if (!fs.existsSync(resolved)) {
        failures.push(
          `docs/INDEX.md:${link.line} broken link "${link.rawTarget}" -> ${relToRepo(resolved)}`,
        );
      }
    }
  }

  return {
    id: 5,
    name: "SDD Artifacts Presence & INDEX Links",
    passed: failures.length === 0,
    detail: `${present}/${required.length} artifacts, ${linkCount} INDEX links`,
    failures,
  };
}

// =============================================================================
// CHECK 6: Scope Table vs. Heading Status Parity
// =============================================================================
function parseScopeFeatureStatuses(scopeText) {
  const tableRows = new Map();
  const atGlanceMatch = scopeText.match(/## At a glance\n([\s\S]*?)(?:\n## |\n$)/);
  if (atGlanceMatch) {
    for (const line of atGlanceMatch[1].split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("|")) continue;
      const cells = trimmed
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length < 4) continue;
      if (!/^\d+$/.test(cells[0])) continue;
      const id = Number(cells[0]);
      const status = cells[3].toLowerCase();
      tableRows.set(id, { id, feature: cells[1], phase: cells[2], status });
    }
  }

  const headingRows = new Map();
  const lines = scopeText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^###\s+(\d+)\.\s+(.+)$/);
    if (!m) continue;
    const id = Number(m[1]);
    const parts = m[2]
      .split("·")
      .slice(1)
      .map((p) => p.trim().toLowerCase());
    const matchedStatuses = parts.filter((p) => VALID_SCOPE_STATUSES.has(p));
    headingRows.set(id, {
      id,
      line: i + 1,
      raw: lines[i],
      status: matchedStatuses.length === 1 ? matchedStatuses[0] : null,
      matchedStatuses,
    });
  }

  return { tableRows, headingRows };
}

function checkScopeParity() {
  const failures = [];
  const scopePath = path.join(REPO_ROOT, "docs", "scope", "scope.md");
  if (!fs.existsSync(scopePath)) {
    return {
      id: 6,
      name: "Scope Table vs. Heading Status Parity",
      passed: false,
      detail: "scope.md missing",
      failures: ["Missing docs/scope/scope.md"],
    };
  }

  const scopeText = readUtf8(scopePath);
  const { tableRows, headingRows } = parseScopeFeatureStatuses(scopeText);

  if (tableRows.size === 0) {
    failures.push("No rows parsed under ## At a glance in docs/scope/scope.md");
  }

  for (const [id, row] of tableRows) {
    if (!VALID_SCOPE_STATUSES.has(row.status)) {
      failures.push(`scope.md table #${id} has invalid status "${row.status}"`);
    }
    const heading = headingRows.get(id);
    if (!heading) {
      failures.push(`scope.md table #${id} has no matching ### ${id}. heading`);
      continue;
    }
    if (!heading.status) {
      failures.push(
        `scope.md:${heading.line} heading #${id} lacks unambiguous status`,
      );
      continue;
    }
    if (row.status !== heading.status) {
      failures.push(
        `scope.md #${id} status mismatch: table="${row.status}" vs heading="${heading.status}" (line ${heading.line})`,
      );
    }
  }

  for (const [id, heading] of headingRows) {
    if (!tableRows.has(id)) {
      failures.push(
        `scope.md:${heading.line} heading #${id} missing from ## At a glance table`,
      );
    }
  }

  return {
    id: 6,
    name: "Scope Table vs. Heading Status Parity",
    passed: failures.length === 0,
    detail: `${tableRows.size} table rows vs ${headingRows.size} headings`,
    failures,
  };
}

// =============================================================================
// CHECK 7: Spec Lifecycle & Contract Gate
// =============================================================================
function checkSpecLifecycleAndContract() {
  const failures = [];
  const specsDir = path.join(REPO_ROOT, "docs", "specs");
  if (!fs.existsSync(specsDir)) {
    return {
      id: 7,
      name: "Spec Lifecycle & Contract Gate",
      passed: false,
      detail: "docs/specs missing",
      failures: ["Missing docs/specs directory"],
    };
  }

  const scopePath = path.join(REPO_ROOT, "docs", "scope", "scope.md");
  const doneSpecsInScope = new Set();
  if (fs.existsSync(scopePath)) {
    const scopeText = readUtf8(scopePath);
    const { headingRows } = parseScopeFeatureStatuses(scopeText);
    const lines = scopeText.split("\n");
    let currentFeatureId = null;
    for (const line of lines) {
      const h = line.match(/^###\s+(\d+)\.\s+/);
      if (h) currentFeatureId = Number(h[1]);
      if (currentFeatureId !== null) {
        const specLink = line.match(
          /docs\/specs\/(\d{4}-[^)\s]+(?:\.md|\/index\.md))/,
        );
        if (specLink && headingRows.get(currentFeatureId)?.status === "done") {
          doneSpecsInScope.add(specLink[1]);
        }
      }
    }
  }

  const specEntries = [];
  for (const entry of fs.readdirSync(specsDir, { withFileTypes: true })) {
    if (entry.isFile() && /^\d{4}-.*\.md$/.test(entry.name)) {
      specEntries.push({
        relName: entry.name,
        absPath: path.join(specsDir, entry.name),
      });
    } else if (entry.isDirectory() && /^\d{4}-/.test(entry.name)) {
      const indexFile = path.join(specsDir, entry.name, "index.md");
      if (fs.existsSync(indexFile)) {
        specEntries.push({
          relName: `${entry.name}/index.md`,
          absPath: indexFile,
        });
      } else {
        failures.push(
          `docs/specs/${entry.name}/ directory spec is missing index.md`,
        );
      }
    }
  }
  specEntries.sort((a, b) => a.relName.localeCompare(b.relName));

  if (specEntries.length === 0) {
    failures.push("Expected at least one numbered spec in docs/specs/");
  }

  for (const { relName: file, absPath } of specEntries) {
    const content = readUtf8(absPath);
    const header = content.split("\n").slice(0, 25).join("\n");
    const statusMatch = header.match(/^\s*(?:[-*]\s*)?\*\*Status\*\*:\s*(.+)$/m);

    if (!statusMatch || !statusMatch[1].trim()) {
      failures.push(`docs/specs/${file} missing **Status**: metadata line`);
      continue;
    }

    const statusValue = statusMatch[1].trim();
    if (
      !/^(Proposed|In Progress|Accepted|Assumed|Superseded)\b/i.test(statusValue)
    ) {
      failures.push(`docs/specs/${file} invalid status "${statusValue}"`);
    }
    if (doneSpecsInScope.has(file) && /^(Proposed|In Progress)\b/i.test(statusValue)) {
      failures.push(
        `docs/specs/${file} is linked to a "done" feature in scope.md but status is "${statusValue}"`,
      );
    }
    if (!/\bAC-1\b/.test(content)) {
      failures.push(`docs/specs/${file} missing required AC-1 acceptance criterion`);
    }
    if (!/Owned Paths/i.test(content)) {
      failures.push(`docs/specs/${file} missing required Owned Paths boundary`);
    }
    if (!/Value Sourcing/i.test(content)) {
      failures.push(`docs/specs/${file} missing required Value Sourcing section`);
    }
    if (!/Constitutional Invariants/i.test(content)) {
      failures.push(
        `docs/specs/${file} missing required Constitutional Invariants header`,
      );
    }
  }

  return {
    id: 7,
    name: "Spec Lifecycle & Contract Gate",
    passed: failures.length === 0,
    detail: `${specEntries.length} specs verified`,
    failures,
  };
}

// =============================================================================
// CHECK 8: Verbatim Prompt & Task Ledger Integrity (CONST-CDD-01)
// =============================================================================
function checkPromptLedgerIntegrity() {
  const failures = [];
  const ledgerPath = path.join(REPO_ROOT, "docs", "journal", "PROMPT_LEDGER.md");
  if (!fs.existsSync(ledgerPath)) {
    return {
      id: 8,
      name: "Prompt & Task Ledger Integrity (CONST-CDD-01)",
      passed: false,
      detail: "PROMPT_LEDGER.md missing",
      failures: ["Missing docs/journal/PROMPT_LEDGER.md"],
    };
  }

  const ledgerDir = path.dirname(ledgerPath);
  const content = readUtf8(ledgerPath);
  const promptIds = [];

  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 6) continue;
    const idMatch = cells[0].match(/^`?(P-(\d{3}))`?$/);
    if (!idMatch) continue;
    promptIds.push({
      id: idMatch[1],
      num: Number(idMatch[2]),
      linkCell: cells[2],
      status: cells[5].replace(/`/g, "").toLowerCase(),
    });
  }

  if (promptIds.length === 0) {
    failures.push("No P-NNN prompt rows found in docs/journal/PROMPT_LEDGER.md");
  }

  for (let i = 0; i < promptIds.length; i++) {
    const expectedNum = i + 1;
    const row = promptIds[i];
    if (row.num !== expectedNum) {
      failures.push(
        `PROMPT_LEDGER.md non-sequential ID ${row.id} (expected P-${String(expectedNum).padStart(3, "0")})`,
      );
    }
    if (!["done", "in-progress"].includes(row.status)) {
      failures.push(
        `PROMPT_LEDGER.md ${row.id} invalid status "${row.status}" (expected done or in-progress)`,
      );
    }
  }

  const links = extractRelativeMarkdownLinks(content);
  for (const link of links) {
    const resolved = path.resolve(ledgerDir, link.cleanTarget);
    if (!fs.existsSync(resolved)) {
      failures.push(
        `PROMPT_LEDGER.md:${link.line} broken session link "${link.rawTarget}" -> ${relToRepo(resolved)}`,
      );
      continue;
    }
    if (link.hash) {
      const sessionContent = readUtf8(resolved);
      const expectedHeading = new RegExp(
        `^###\\s+${link.hash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
        "im",
      );
      if (!expectedHeading.test(sessionContent)) {
        failures.push(
          `PROMPT_LEDGER.md:${link.line} anchor "#${link.hash}" missing heading in ${relToRepo(resolved)}`,
        );
      }
    }
  }

  return {
    id: 8,
    name: "Prompt & Task Ledger Integrity (CONST-CDD-01)",
    passed: failures.length === 0,
    detail: `${promptIds.length} prompts logged & linked`,
    failures,
  };
}

function main() {
  const results = [
    checkRulesBudgetAndLinks(),
    checkSkillsRegistryAndFrontmatter(),
    checkMultiHarnessMcpParity(),
    checkProductCddIntegrity(),
    checkSddArtifactsPresence(),
    checkScopeParity(),
    checkSpecLifecycleAndContract(),
    checkPromptLedgerIntegrity(),
  ];

  console.log("\nsaer-mcp — CDD, SDD & Prompt Ledger Governance Verification");
  console.log("=".repeat(86));
  console.log(
    `${"#".padEnd(3)} ${"Check".padEnd(47)} ${"Status".padEnd(8)} Details`,
  );
  console.log("-".repeat(86));
  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    console.log(
      `${String(r.id).padEnd(3)} ${r.name.padEnd(47)} ${status.padEnd(8)} ${r.detail}`,
    );
  }
  console.log("=".repeat(86));

  const failedChecks = results.filter((r) => !r.passed);
  if (failedChecks.length > 0) {
    console.error("\nFailures:");
    for (const r of failedChecks) {
      console.error(`\n[${r.id}] ${r.name}:`);
      for (const f of r.failures) {
        console.error(`  - ${f}`);
      }
    }
    process.exit(1);
  }
}

main();
