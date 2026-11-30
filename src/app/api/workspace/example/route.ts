import { z } from "zod";
import { AppError } from "../../../../lib/errors.ts";
import { endpoint, json, readJson, requestSession } from "../../../../lib/http.ts";
import { seedExample } from "../../../../lib/seed.ts";
import { WorkspaceIdSchema } from "../../../../lib/types.ts";

const targetSchema = z.object({ workspaceId: WorkspaceIdSchema });

export async function POST(request: Request) {
  return endpoint(request, async () => {
    const ctx = await requestSession(request);
    // Requests without Content-Type retain the legacy current-workspace contract.
    if (request.headers.has("content-type")) {
      const target = targetSchema.parse(await readJson(request));
      if (target.workspaceId !== ctx.workspaceId)
        throw new AppError(
          "workspace_changed",
          409,
          "문서함이 바뀌었습니다. 선택한 팀을 확인하고 다시 시도하세요.",
        );
    }
    return json(await seedExample(ctx), 201);
  });
}
