import { z } from "zod";
import { AppError } from "../../../../lib/errors.ts";
import { endpoint, json, readJson, requestSession } from "../../../../lib/http.ts";
import { SourceInputSchema } from "../../../../lib/schemas.ts";
import { findSourceTeam, getSource, updateSource } from "../../../../lib/sources.ts";

type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  return endpoint(request, async () => {
    const ctx = await requestSession(request);
    const id = z.uuid().parse((await context.params).id);
    try {
      return json(await getSource(ctx, id));
    } catch (error) {
      if (
        !(error instanceof AppError) ||
        error.code !== "not_found" ||
        ctx.role !== "owner" ||
        !ctx.userId ||
        request.headers.get("x-ghost-team-hint") !== "1"
      )
        throw error;
      const team = await findSourceTeam(ctx, id);
      if (!team) throw error;
      return json(
        {
          error: {
            code: "source_in_team",
            message: "다른 팀 문서함에 있는 업무입니다.",
            retryable: false,
            team,
          },
        },
        409,
      );
    }
  });
}
export async function PATCH(request: Request, context: Context) {
  return endpoint(request, async () => {
    const input = SourceInputSchema.extend({ expectedRevision: z.number().int().positive() }).parse(
      await readJson(request),
    );
    return json(
      await updateSource(
        await requestSession(request),
        z.uuid().parse((await context.params).id),
        { title: input.title, text: input.text },
        input.expectedRevision,
      ),
    );
  });
}

import { deleteSource } from "../../../../lib/retention.ts";
export async function DELETE(request: Request, context: Context) {
  return endpoint(request, async () => {
    await deleteSource(await requestSession(request), z.uuid().parse((await context.params).id));
    return json({ deleted: true });
  });
}
