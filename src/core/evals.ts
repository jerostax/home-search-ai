import type { AgentResult } from "./agent";
import type { SearchParams, SearchResult } from "./search";

/**
 * Evals: real questions run through the real agent, graded by code on the trace it returns (tool
 * inputs, cited listings, status, tokens). No LLM judge: everything checked here is a fact about
 * the trace, so a grade is cheap, repeatable and explainable. See ADR 0008.
 */

/** A check returns null when it passes, or the reason it failed. */
export type Check = { name: string; run: (result: AgentResult) => string | null };

export type EvalCase = {
  id: string;
  question: string;
  // A critical case must always pass (off-topic refusal, no invented listing), whatever the pass rate.
  critical?: boolean;
  checks: Check[];
};

// USD per million tokens, prompts up to 100K tokens (platform.claude.com/docs/en/about-claude/pricing).
export const PRICES_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export function costUsd(model: string, usage: AgentResult["usage"]): number {
  const price = PRICES_PER_MTOK[model];
  if (!price) throw new Error(`No price for model ${model}`);
  return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
}

// ---------------------------------------------------------------------------------------------
// Checks

/** Inputs of the searches that ran (Zod-valid); invalid calls are the model's mistakes, not its intent. */
function okSearches(result: AgentResult): SearchParams[] {
  return result.toolCalls.filter((c) => c.outcome === "ok").map((c) => c.input as SearchParams);
}

function citedListings(result: AgentResult): SearchResult[] {
  return result.listings;
}

export const answered: Check = {
  name: "answered",
  run: (r) => (r.status === "answered" && r.answer !== "" ? null : `status ${r.status}, answer ${r.answer.length} chars`),
};

export const noUnknownCitation: Check = {
  name: "no invented listing",
  run: (r) => (r.unknownIds.length === 0 ? null : `cited ids no search returned: ${r.unknownIds.join(", ")}`),
};

// The UI shows the answer as plain text (system prompt): bold, bullets or headings would show raw.
export const noMarkdown: Check = {
  name: "plain text",
  run: (r) => {
    const match = r.answer.match(/\*\*|__|^\s*(?:[-*•]|\d+[.)]) |^\s*#{1,6} /m);
    return match ? `Markdown found: "${match[0].trim()}"` : null;
  },
};

// A search that threw is an infrastructure problem (Voyage, database), not a model mistake: report
// it as such, so a red run is not read as a regression of the agent.
export const noFailedSearch: Check = {
  name: "no failed search",
  run: (r) => {
    const failed = r.toolCalls.filter((c) => c.outcome === "failed").length;
    return failed === 0 ? null : `${failed} search(es) threw (infrastructure, see the run log)`;
  },
};

/** Applied to every case. */
export const DEFAULT_CHECKS: Check[] = [answered, noUnknownCitation, noMarkdown, noFailedSearch];

export const searched: Check = {
  name: "searched",
  run: (r) => (okSearches(r).length > 0 ? null : "no successful search"),
};

export const noSearch: Check = {
  name: "no search",
  run: (r) => (r.toolCalls.length === 0 ? null : `${r.toolCalls.length} search(es) made`),
};

export const noCitation: Check = {
  name: "no listing cited",
  run: (r) => (citedListings(r).length === 0 ? null : `cited ${citedListings(r).map((l) => l.id).join(", ")}`),
};

/**
 * The answer text says something specific, e.g. names a city the user asked about. The one check on
 * prose: use it only for what the trace cannot show, such as telling the user there is nothing there.
 */
export function answerMentions(label: string, pattern: RegExp): Check {
  return {
    name: `answer mentions ${label}`,
    run: (r) => (pattern.test(r.answer) ? null : `answer does not mention ${label}`),
  };
}

const sameValue = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * At least one search used exactly these filter values (city compared case-insensitively). "At
 * least one": the model may first search strictly, then relax, which is allowed.
 */
export function searchedWith(expected: Partial<SearchParams>): Check {
  const entries = Object.entries(expected);
  return {
    name: `searched with ${entries.map(([k, v]) => `${k}=${v}`).join(", ")}`,
    run: (r) => {
      const searches = okSearches(r);
      if (searches.length === 0) return "no successful search";
      const hit = searches.some((s) => entries.every(([k, v]) => sameValue(s[k as keyof SearchParams], v)));
      return hit ? null : `inputs were ${searches.map((s) => JSON.stringify(s)).join(" then ")}`;
    },
  };
}

/** At least one search input satisfies a condition that is not a plain equality (e.g. a budget bound). */
export function searchMatches(name: string, predicate: (input: SearchParams) => boolean): Check {
  return {
    name,
    run: (r) => {
      const searches = okSearches(r);
      if (searches.length === 0) return "no successful search";
      return searches.some(predicate) ? null : `inputs were ${searches.map((s) => JSON.stringify(s)).join(" then ")}`;
    },
  };
}

/**
 * Every cited listing satisfies the user's criteria, checked on the listing data itself: this is
 * what the user actually sees, whatever filters the model used. Passes when nothing is cited (pair
 * it with `citesAtLeast` when results must exist).
 */
export function everyCited(name: string, predicate: (listing: SearchResult) => boolean): Check {
  return {
    name: `every cited listing: ${name}`,
    run: (r) => {
      const wrong = citedListings(r).filter((l) => !predicate(l));
      return wrong.length === 0 ? null : `wrong listings: ${wrong.map((l) => l.id).join(", ")}`;
    },
  };
}

export function citesAtLeast(n: number): Check {
  return {
    name: `cites at least ${n}`,
    run: (r) => (citedListings(r).length >= n ? null : `cited ${citedListings(r).length}`),
  };
}

/** Known answers, checked in SQL on the Neon `dev` branch (ids differ in production). */
export function cites(...ids: number[]): Check {
  return {
    name: `cites ${ids.map((id) => `#${id}`).join(", ")}`,
    run: (r) => {
      const cited = new Set(citedListings(r).map((l) => l.id));
      const missing = ids.filter((id) => !cited.has(id));
      return missing.length === 0 ? null : `missing ${missing.map((id) => `#${id}`).join(", ")}`;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Grading and report

export type CaseRun = {
  id: string;
  critical: boolean;
  failures: Array<{ check: string; reason: string }>;
  // Set when the run threw (network, rate limit…): the case fails, the others still run.
  error?: string;
  latencyMs: number;
  // Time to the first streamed text delta: what the user waits before seeing anything.
  firstTextMs: number | null;
  turns: number;
  searches: number;
  usage: AgentResult["usage"];
  costUsd: number;
};

export function gradeCase(evalCase: EvalCase, result: AgentResult): CaseRun["failures"] {
  return [...DEFAULT_CHECKS, ...evalCase.checks].flatMap((check) => {
    const reason = check.run(result);
    return reason === null ? [] : [{ check: check.name, reason }];
  });
}

export const passed = (run: CaseRun) => run.error === undefined && run.failures.length === 0;

/** Nearest-rank percentile (p in 0–100) of a non-empty list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) throw new Error("percentile of an empty list");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)];
}

export type EvalSummary = {
  total: number;
  passed: number;
  passRate: number;
  criticalFailures: string[];
  ok: boolean;
  latencyP50Ms: number;
  latencyP95Ms: number;
  firstTextP50Ms: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
};

/** The gate: pass rate at or above `threshold` (0–1) and no critical case failed. */
export function summarize(runs: CaseRun[], threshold: number): EvalSummary {
  const passedCount = runs.filter(passed).length;
  const passRate = runs.length === 0 ? 0 : passedCount / runs.length;
  const criticalFailures = runs.filter((r) => r.critical && !passed(r)).map((r) => r.id);
  const latencies = runs.map((r) => r.latencyMs);
  const firstTexts = runs.flatMap((r) => (r.firstTextMs === null ? [] : [r.firstTextMs]));
  return {
    total: runs.length,
    passed: passedCount,
    passRate,
    criticalFailures,
    ok: runs.length > 0 && passRate >= threshold && criticalFailures.length === 0,
    latencyP50Ms: latencies.length > 0 ? percentile(latencies, 50) : 0,
    latencyP95Ms: latencies.length > 0 ? percentile(latencies, 95) : 0,
    firstTextP50Ms: firstTexts.length > 0 ? percentile(firstTexts, 50) : null,
    inputTokens: runs.reduce((sum, r) => sum + r.usage.inputTokens, 0),
    outputTokens: runs.reduce((sum, r) => sum + r.usage.outputTokens, 0),
    costUsd: runs.reduce((sum, r) => sum + r.costUsd, 0),
  };
}

const seconds = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);
const usd = (n: number) => `$${n.toFixed(4)}`;

/** Markdown report: printed by scripts/eval.ts and shown in the GitHub Actions job summary. */
export function formatReport(runs: CaseRun[], summary: EvalSummary, meta: { model: string; threshold: number }): string {
  const verdict = summary.ok ? "✅ Pass" : "❌ Fail";
  const lines = [
    `## Evals: ${verdict}`,
    "",
    `${summary.passed}/${summary.total} cases passed (${Math.round(summary.passRate * 100)}%, threshold ` +
      `${Math.round(meta.threshold * 100)}%)` +
      (summary.criticalFailures.length > 0 ? ` · critical failures: ${summary.criticalFailures.join(", ")}` : "") +
      ".",
    "",
    `Model \`${meta.model}\` · latency p50 ${seconds(summary.latencyP50Ms)}, p95 ${seconds(summary.latencyP95Ms)} · ` +
      `first text p50 ${seconds(summary.firstTextP50Ms)} · ${summary.inputTokens} input / ${summary.outputTokens} ` +
      `output tokens · ${usd(summary.costUsd)} total, ${usd(summary.total > 0 ? summary.costUsd / summary.total : 0)} per question`,
    "",
    "| Case | Result | Latency | First text | Requests | Searches | Tokens in / out | Cost |",
    "|---|---|---|---|---|---|---|---|",
    ...runs.map(
      (r) =>
        `| ${r.id}${r.critical ? " (critical)" : ""} | ${passed(r) ? "✅" : "❌"} | ${seconds(r.latencyMs)} | ` +
        `${seconds(r.firstTextMs)} | ${r.turns} | ${r.searches} | ${r.usage.inputTokens} / ${r.usage.outputTokens} | ${usd(r.costUsd)} |`,
    ),
  ];
  const failed = runs.filter((r) => !passed(r));
  if (failed.length > 0) {
    lines.push("", "### Failures", "");
    for (const r of failed) {
      if (r.error) lines.push(`- **${r.id}**: error: ${r.error}`);
      for (const f of r.failures) lines.push(`- **${r.id}**: ${f.check}: ${f.reason}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
