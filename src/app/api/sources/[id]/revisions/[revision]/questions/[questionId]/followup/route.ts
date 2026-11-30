import { z } from "zod";
import { answerFollowup, judgeFollowup } from "../../../../../../../../../lib/followup.ts";
import { endpoint, json, readJson, requestSession } from "../../../../../../../../../lib/http.ts";

type Context = { params: Promise<{ id: string; revision: string; questionId: string }> };
async function target(context: Context) {
  const params = await context.params;
  return [
    z.uuid().parse(params.id),
    z.coerce.number().int().positive().parse(params.revision),
    z.uuid().parse(params.questionId),
  ] as const;
}
// 답을 판단해 필요하면 후속 질문을 만든다. 판단할 수 없어도 200으로 지금 상태를 돌려준다.
export async function POST(request: Request, context: Context) {
  return endpoint(request, async () =>
    json(await judgeFollowup(await requestSession(request), ...(await target(context)))),
  );
}
export async function PUT(request: Request, context: Context) {
  return endpoint(request, async () =>
    json(
      await answerFollowup(
        await requestSession(request),
        ...(await target(context)),
        await readJson(request),
      ),
    ),
  );
}
