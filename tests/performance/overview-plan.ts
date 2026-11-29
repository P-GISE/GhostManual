import { z } from "zod";

type Node = {
  "Node Type": string;
  "Relation Name"?: string | undefined;
  "Index Name"?: string | undefined;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number | undefined;
  "Shared Hit Blocks"?: number | undefined;
  "Shared Read Blocks"?: number | undefined;
  "Temp Read Blocks"?: number | undefined;
  "Temp Written Blocks"?: number | undefined;
  Plans?: Node[] | undefined;
};
const number = z.number().finite().nonnegative();
const node: z.ZodType<Node> = z.lazy(() =>
  z.object({
    "Node Type": z.string(),
    "Relation Name": z.string().optional(),
    "Index Name": z.string().optional(),
    "Actual Rows": number,
    "Actual Loops": number,
    "Rows Removed by Filter": number.optional(),
    "Shared Hit Blocks": number.optional(),
    "Shared Read Blocks": number.optional(),
    "Temp Read Blocks": number.optional(),
    "Temp Written Blocks": number.optional(),
    Plans: z.array(node).optional(),
  }),
);
export function summarizeOverviewPlan(input: unknown) {
  const [plan] = z
    .array(
      z.object({
        Plan: node,
        "Planning Time": number,
        "Execution Time": number,
      }),
    )
    .length(1)
    .parse(input);
  if (!plan) throw new Error("Expected one plan");
  const nodes: {
    depth: number;
    type: string;
    relation: string | null;
    index: string | null;
    rows: number;
    loops: number;
    rowVisits: number;
    filteredVisits: number;
  }[] = [];
  function visit(current: Node, depth: number) {
    nodes.push({
      depth,
      type: current["Node Type"],
      relation: current["Relation Name"] ?? null,
      index: current["Index Name"] ?? null,
      rows: current["Actual Rows"],
      loops: current["Actual Loops"],
      rowVisits: current["Actual Rows"] * current["Actual Loops"],
      filteredVisits: (current["Rows Removed by Filter"] ?? 0) * current["Actual Loops"],
    });
    for (const child of current.Plans ?? []) visit(child, depth + 1);
  }
  visit(plan.Plan, 0);
  return {
    planningMs: plan["Planning Time"],
    executionMs: plan["Execution Time"],
    sharedHitBlocks: plan.Plan["Shared Hit Blocks"] ?? 0,
    sharedReadBlocks: plan.Plan["Shared Read Blocks"] ?? 0,
    tempReadBlocks: plan.Plan["Temp Read Blocks"] ?? 0,
    tempWrittenBlocks: plan.Plan["Temp Written Blocks"] ?? 0,
    nodes,
  };
}
