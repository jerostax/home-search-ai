// Runs the eval cases (evals/cases.ts) through the real agent: Claude, Voyage and the Neon `dev`
// branch. Prints a Markdown report and exits with 1 when the gate fails (ADR 0008).
//   npx tsx scripts/eval.ts                 all cases
//   npx tsx scripts/eval.ts lille-fuzzy …   only these cases
// Cost: about $0.001 of Claude Haiku per case, plus one Voyage embedding per search.
import "./load-env";
import { appendFileSync } from "node:fs";
import { AGENT_MODEL, runAgent } from "../src/core/agent";
import { type CaseRun, costUsd, formatReport, gradeCase, summarize } from "../src/core/evals";
import { prisma } from "../src/db/client";
import { createAgentDeps } from "../src/server/agent-deps";
import { EVAL_CASES } from "../evals/cases";

// One flaky case out of 15 still passes (14/15 = 93%); two do not.
const PASS_THRESHOLD = 0.9;

async function runCase(evalCase: (typeof EVAL_CASES)[number]): Promise<CaseRun> {
  const start = performance.now();
  let firstTextMs: number | null = null;
  const base = { id: evalCase.id, critical: evalCase.critical ?? false };
  try {
    const deps = createAgentDeps();
    const search = deps.search;
    // The agent hides search errors from the model on purpose; print them here to tell an outage
    // from a model mistake. Voyage and Postgres errors carry no credentials.
    deps.search = (params) =>
      search(params).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`  search error in ${evalCase.id}: ${message.slice(0, 300)}`);
        throw error;
      });
    const result = await runAgent(deps, evalCase.question, {
      onEvent: (event) => {
        if (event.type === "text" && firstTextMs === null) firstTextMs = performance.now() - start;
      },
    });
    return {
      ...base,
      failures: gradeCase(evalCase, result),
      latencyMs: performance.now() - start,
      firstTextMs,
      turns: result.turns,
      searches: result.toolCalls.length,
      usage: result.usage,
      costUsd: costUsd(AGENT_MODEL, result.usage),
    };
  } catch (error) {
    return {
      ...base,
      failures: [],
      error: error instanceof Error ? error.message : String(error),
      latencyMs: performance.now() - start,
      firstTextMs,
      turns: 0,
      searches: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
    };
  }
}

async function main() {
  const only = process.argv.slice(2);
  const unknown = only.filter((id) => !EVAL_CASES.some((c) => c.id === id));
  if (unknown.length > 0) throw new Error(`Unknown case(s): ${unknown.join(", ")}`);
  const cases = only.length > 0 ? EVAL_CASES.filter((c) => only.includes(c.id)) : EVAL_CASES;

  // Sequential: latencies stay comparable from run to run, and no rate limit is hit.
  const runs: CaseRun[] = [];
  for (const evalCase of cases) {
    const run = await runCase(evalCase);
    const ok = run.error === undefined && run.failures.length === 0;
    console.error(`${ok ? "✓" : "✗"} ${run.id} (${(run.latencyMs / 1000).toFixed(1)} s)`);
    runs.push(run);
  }

  const summary = summarize(runs, PASS_THRESHOLD);
  const report = formatReport(runs, summary, { model: AGENT_MODEL, threshold: PASS_THRESHOLD });
  console.log(`\n${report}`);
  // In GitHub Actions, the report also shows on the run's summary page.
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (!summary.ok) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
