import { expect, it } from "vitest";
import { summarizeOverviewPlan } from "../performance/overview-plan.ts";

it("keeps node visits and root buffers separate while stripping SQL conditions", () => {
  const result = summarizeOverviewPlan([
    {
      "Planning Time": 1,
      "Execution Time": 2,
      Plan: {
        "Node Type": "Aggregate",
        "Actual Rows": 1,
        "Actual Loops": 1,
        "Shared Hit Blocks": 7,
        Filter: "private parameters must not enter the report",
        Plans: [
          {
            "Node Type": "Index Scan",
            "Relation Name": "sources",
            "Index Name": "sources_pkey",
            "Actual Rows": 3,
            "Actual Loops": 4,
            "Rows Removed by Filter": 2,
            "Shared Hit Blocks": 7,
            "Index Cond": "private source key",
          },
        ],
      },
    },
  ]);
  expect(result.sharedHitBlocks).toBe(7);
  expect(result.nodes[1]).toMatchObject({ rowVisits: 12, filteredVisits: 8, depth: 1 });
  expect(result.nodes[0]?.rowVisits).toBe(1);
  expect(JSON.stringify(result)).not.toMatch(/private|Filter|Index Cond/);
  expect(() => summarizeOverviewPlan([{ Plan: { "Actual Rows": -1 } }])).toThrow();
});
