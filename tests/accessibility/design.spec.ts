import { expect, test } from "@playwright/test";

for (const path of [
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/sources/new",
  "/ask",
  "/terms",
  "/privacy",
  "/help",
]) {
  test(`reading and form columns have equal outer margins: ${path}`, async ({ page }) => {
    await page.goto(path);
    const column = page.locator("main > .prose");
    await expect(column).toBeVisible();
    const imbalance = await column.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return Math.abs(bounds.left - (window.innerWidth - bounds.right));
    });
    expect(imbalance).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

test("Korean interface uses a successfully loaded local web font", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => {
    const family = getComputedStyle(document.body).fontFamily;
    return [...document.fonts].some(
      (face) => face.status === "loaded" && family.includes(face.family.replaceAll('"', "")),
    );
  });
  expect(loaded).toBe(true);
});

test("header, content and footer share their horizontal baseline", async ({ page }) => {
  await page.goto("/");
  const positions = await page.evaluate(() => {
    const main = document.querySelector("main");
    const brand = document.querySelector(".brand");
    const footer = document.querySelector("footer > span");
    if (!main || !brand || !footer) throw new Error("Missing shell landmarks");
    return {
      content:
        main.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(main).paddingLeft),
      brand: brand.getBoundingClientRect().left,
      footer: footer.getBoundingClientRect().left,
    };
  });
  expect(Math.abs(positions.content - positions.brand)).toBeLessThanOrEqual(2);
  expect(Math.abs(positions.content - positions.footer)).toBeLessThanOrEqual(2);
});

test("workspace and document surfaces remain aligned with synthetic API data", async ({
  page,
}, testInfo) => {
  const { manual, source } = await import("./design-data");
  const { hubOverview } = await import("../fixtures/hub-overview");
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") throw new Error("Visual audit must not mutate data");
    const values: Record<string, unknown> = {
      "/api/manuals": [manual],
      "/api/sources": [source],
      "/api/overview": hubOverview(),
      [`/api/manuals/${manual.id}`]: manual,
      [`/api/sources/${source.id}`]: source,
      [`/api/manuals/${manual.id}/versions`]: [manual.published],
      "/api/shares": [],
      "/api/templates": [],
      "/api/workspaces": [],
      "/api/me": { name: "합성 사용자", email: "synthetic@example.com" },
      "/api/session":
        request.headers()["x-ghost-role"] === "reader"
          ? { role: "reader", manualId: manual.id, expiresAt: "2026-10-25T00:00:00Z" }
          : { role: "owner" },
    };
    if (!(path in values)) throw new Error(`Unexpected audit request: ${path}`);
    await route.fulfill({ json: values[path] });
  });
  for (const [name, path, heading] of [
    ["library", "/library", "내 문서함"],
    ["manual", `/manuals/${manual.id}`, manual.draft.title],
    ["editor", `/manuals/${manual.id}/edit`, "매뉴얼 수정"],
    ["source", `/sources/${source.id}`, source.title],
    ["reader", "/share", manual.draft.title],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, level: 1, exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    if (name === "manual" || name === "reader") {
      await expect(page.locator(".document ol li").first()).toHaveCSS("display", "list-item");
    }
    const split = page.locator(".split");
    if (await split.count()) {
      const widths = await split.evaluate((element) =>
        [...element.children].map((child) => child.getBoundingClientRect().width),
      );
      if (widths[0] === undefined || widths[1] === undefined)
        throw new Error("Expected two columns");
      expect(Math.abs(widths[0] - widths[1])).toBeLessThanOrEqual(2);
    }
    const screenshot = testInfo.outputPath(`${name}-${testInfo.project.name}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach(`${name}-${testInfo.project.name}`, {
      path: screenshot,
      contentType: "image/png",
    });
  }
});

test("public entry and form screens are visually captured", async ({ page }, testInfo) => {
  for (const [name, path] of [
    ["home", "/"],
    ["login", "/login"],
    ["signup", "/signup"],
    ["register", "/sources/new"],
    ["ask", "/ask"],
    ["terms", "/terms"],
    ["privacy", "/privacy"],
  ] as const) {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const screenshot = testInfo.outputPath(`${name}-${testInfo.project.name}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach(`${name}-${testInfo.project.name}`, {
      path: screenshot,
      contentType: "image/png",
    });
  }
});

test("starting is visible without scrolling", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole("link", { name: "팀 문서함 만들기", exact: true })).toBeInViewport({
    ratio: 1,
  });
});

test("form placeholder remains readable against its input background", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { name: "합성 팀원", admin: false } }),
  );
  await page.route("**/api/workspaces", async (route) => {
    expect(route.request().method()).toBe("GET");
    await route.fulfill({
      json: [
        {
          id: "30000000-0000-4000-8000-000000000001",
          name: "합성 준비된 팀",
          role: "member",
          current: true,
        },
      ],
    });
  });
  await page.goto("/sources/new");
  const colors = await page.getByLabel("업무 제목").evaluate((input) => ({
    text: getComputedStyle(input, "::placeholder").color,
    background: getComputedStyle(input).backgroundColor,
  }));
  function luminance(color: string) {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (channels?.length !== 3) throw new Error("Expected opaque RGB color");
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const [red = 0, green = 0, blue = 0] = linear;
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }
  const text = luminance(colors.text);
  const background = luminance(colors.background);
  expect(
    (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05),
  ).toBeGreaterThanOrEqual(4.5);
});

test("home shows four features, four steps and marked examples, then a way to start", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  const features = page.getByRole("list", { name: "핵심 기능" }).locator(":scope > li");
  await expect(features).toHaveCount(4);
  const steps = page.getByRole("list", { name: "GhostManual을 쓰는 순서" }).locator(":scope > li");
  await expect(steps).toHaveCount(4);
  for (const item of [...(await features.all()), ...(await steps.all())])
    await expect(item.getByRole("heading", { level: 3 })).toHaveCount(1);
  // 화면을 본뜬 조각은 모두 "예시"로 표시한다.
  const figures = page.getByRole("figure");
  await expect(figures).toHaveCount(3);
  for (const figure of await figures.all())
    await expect(figure.getByText("예시", { exact: true })).toBeVisible();
  // 재지 않은 수치는 싣지 않는다.
  await expect(page.getByText(/\d+[개칸] 중 \d+[개칸]/)).toHaveCount(0);
  await expect(page.getByText("준비 중")).toHaveCount(0);
  // 시작하는 길과 자세한 설명으로 가는 길.
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "팀 문서함 만들기", exact: true })).toHaveAttribute(
    "href",
    "/signup",
  );
  await expect(main.getByRole("link", { name: "가입하고 시작하기", exact: true })).toHaveAttribute(
    "href",
    "/signup",
  );
  await expect(main.getByRole("link", { name: "로그인", exact: true })).toHaveAttribute(
    "href",
    "/login",
  );
  await expect(main.getByRole("link", { name: "도움말 보기", exact: true })).toHaveAttribute(
    "href",
    "/help",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const path of ["/login", "/signup"]) {
  test(`Google sign-in leads the form at full width: ${path}`, async ({ page }) => {
    await page.goto(path);
    const google = page.getByRole("link", { name: "Google 계정으로 계속하기", exact: true });
    await expect(google).toBeVisible();
    await expect(google.locator("svg")).toHaveCount(1);
    const [button, form] = await Promise.all([
      google.boundingBox(),
      page.locator("main form").boundingBox(),
    ]);
    if (!button || !form) throw new Error("Missing Google button or form");
    expect(button.y + button.height).toBeLessThanOrEqual(form.y);
    expect(button.width).toBeGreaterThanOrEqual(form.width - 2);
    expect(button.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByText(/^또는 이메일로 (로그인|가입)$/)).toBeVisible();
  });
}

test("a first Google sign-in must agree before starting", async ({ page }) => {
  const calls = { agreed: 0, deleted: 0 };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me" && route.request().method() === "GET")
      await route.fulfill({
        json: { name: "구글 사용자", email: "new@example.com", newAccount: true },
      });
    else if (path === "/api/auth/terms") {
      calls.agreed++;
      await route.fulfill({ json: { agreed: true } });
    } else if (path === "/api/manuals" || path === "/api/sources")
      await route.fulfill({ json: [] });
    else await route.fulfill({ json: {} });
  });
  await page.goto("/welcome");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("이용약관을 확인해 주세요");
  await expect(page.getByText("new@example.com")).toBeVisible();
  const start = page.getByRole("button", { name: "동의하고 시작하기" });
  await expect(start).toBeDisabled();
  await page.getByLabel("이용약관과 개인정보 안내에 동의합니다.").check();
  await start.click();
  await expect(page).toHaveURL(/\/library$/);
  expect(calls.agreed).toBe(1);
});

test("an existing account asked to agree can log out without deleting it", async ({ page }) => {
  const calls = { deleted: 0, loggedOut: 0 };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me" && route.request().method() === "GET")
      await route.fulfill({
        json: { name: "기존 사용자", email: "old@example.com", newAccount: false },
      });
    else if (path === "/api/me") {
      calls.deleted++;
      await route.fulfill({ json: { deleted: true } });
    } else if (path === "/api/auth/logout") {
      calls.loggedOut++;
      await route.fulfill({ json: { loggedOut: true } });
    } else await route.fulfill({ json: {} });
  });
  await page.goto("/welcome?next=%2Fmanuals");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("이용약관을 확인해 주세요");
  await expect(page.getByText("새 계정을 만들었습니다")).toHaveCount(0);
  await page.getByRole("main").getByRole("button", { name: "동의하지 않고 나가기" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(calls).toEqual({ deleted: 0, loggedOut: 1 });
});
