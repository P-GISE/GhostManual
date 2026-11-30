import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, expect, type Page } from "@playwright/test";

const e2eMailDir = process.env["E2E_MAIL_DIR"] ?? "";

export const password = "correct horse 9";
export function uniqueEmail() {
  return `e2e-${crypto.randomUUID()}@example.com`;
}
// Each signup looks like a new visitor so per-IP signup limits do not span tests.
export async function asNewVisitor(page: Page) {
  const octet = () => Math.floor(Math.random() * 250) + 1;
  await page.setExtraHTTPHeaders({ "CF-Connecting-IP": `10.${octet()}.${octet()}.${octet()}` });
}
export async function resetLink(email: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(() => {
      const name = readdirSync(e2eMailDir)
        .filter((file) => file.endsWith(`-${email}.txt`))
        .sort()
        .at(-1);
      link = name
        ? readFileSync(join(e2eMailDir, name), "utf8").match(
            /https?:\/\/\S+\/reset-password#\S+/,
          )?.[0]
        : undefined;
      return Boolean(link);
    })
    .toBe(true);
  return link ?? "";
}
export async function verificationLink(email: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(() => {
      const name = readdirSync(e2eMailDir)
        .filter((file) => file.endsWith(`-${email}.txt`))
        .sort()
        .at(-1);
      link = name
        ? readFileSync(join(e2eMailDir, name), "utf8").match(
            /https?:\/\/\S+\/api\/auth\/verify\?token=\S+/,
          )?.[0]
        : undefined;
      return Boolean(link);
    })
    .toBe(true);
  return link ?? "";
}
export async function signUp(page: Page, email = uniqueEmail(), name = "테스트 사용자") {
  await asNewVisitor(page);
  await page.goto("/signup");
  // Typing before hydration is reset by React, so wait until the form is live.
  await expect(page.getByRole("button", { name: "가입하기" })).toBeEnabled();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("이메일").fill(email);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByLabel("비밀번호 확인", { exact: true }).fill(password);
  await page.getByLabel("이용약관과 개인정보 안내에 동의합니다.").check();
  await page.getByRole("button", { name: "가입하기" }).click();
  await expect(page.getByText("인증 메일을 보냈습니다.")).toBeVisible();
  return email;
}
// 팀 문서함을 만들고 세션을 그 팀에 맞춘 뒤 내 문서함을 연다. 새 업무는 팀에만 올릴 수 있다.
export async function createTeam(page: Page, name = "테스트 팀") {
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post("/api/workspaces", { headers, data: { name } });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;
  const switched = await page.request.post("/api/session/workspace", {
    headers,
    data: { workspaceId: id },
  });
  expect(switched.ok()).toBe(true);
  await openLibrary(page);
  return id;
}
// 업무 목록은 내 문서함 한 곳에 있다.
export async function openLibrary(page: Page) {
  await page.goto("/library");
  await expect(page.getByRole("heading", { name: "내 문서함", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "팀 만들기" })).toBeVisible();
}
// 팀 관리 화면(팀원·초대, 진행 현황, 양식, 팀 설정).
export async function openTeam(page: Page, id: string) {
  await page.goto(`/teams/${id}`);
  await expect(page.getByRole("tab", { name: "팀원·초대" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}
// 세션을 개인 문서함으로 돌린다. 화면에는 그 길이 없어서 API로 한다.
export async function usePersonalSession(page: Page) {
  const switched = await page.request.post("/api/session/workspace", {
    headers: { Origin: new URL(page.url()).origin },
    data: { workspaceId: null },
  });
  expect(switched.ok()).toBe(true);
}
// 지금 세션이 묶인 팀의 팀 관리 화면을 연다.
export async function openCurrentTeam(page: Page) {
  const workspaces = (await (await page.request.get("/api/workspaces")).json()) as {
    id: string;
    current: boolean;
  }[];
  await openTeam(page, workspaces.find((workspace) => workspace.current)?.id ?? "");
}
// 가입을 마치면 내 문서함이 열린다. team이 참이면 팀을 하나 만들어 그 업무 탭에서 테스트를 이어 간다.
export async function signUpAndVerify(
  page: Page,
  email = uniqueEmail(),
  name = "테스트 사용자",
  team = true,
) {
  await signUp(page, email, name);
  await page.goto(await verificationLink(email));
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByRole("heading", { name: "내 문서함", level: 1 })).toBeVisible();
  if (team) await createTeam(page);
  return email;
}
export async function loadExample(page: Page) {
  await openLibrary(page);
  await page.getByRole("button", { name: "예제 불러오기" }).click();
  await expect(
    page.getByRole("link", { name: "신입 구성원 업무 계정 발급" }).first(),
  ).toBeVisible();
}
export async function logIn(page: Page, email: string) {
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeEnabled();
  await page.getByLabel("이메일").fill(email);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
}
export async function turnOnLinkSharing(page: Page) {
  await page.getByLabel("링크가 있는 사용자 볼 수 있음").check();
  await expect(page.getByLabel("읽기 전용 링크")).toBeVisible();
  return page.getByLabel("읽기 전용 링크").inputValue();
}
// A separate signed-in account opens the shared link, as a successor would.
export async function openAsNewReader(
  browser: Browser,
  url: string,
  viewport: ReturnType<Page["viewportSize"]>,
) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await signUpAndVerify(page, undefined, "후임자");
  await page.goto(url);
  return { context, page };
}
