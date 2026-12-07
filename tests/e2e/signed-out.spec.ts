import { expect, test } from "@playwright/test";

test("a signed-out visitor gets a login button that returns to the page", async ({ page }) => {
  for (const path of [
    "/manuals/00000000-0000-4000-8000-000000000000",
    "/teams/00000000-0000-4000-8000-000000000000",
  ]) {
    await page.goto(path);
    await expect(page.getByRole("link", { name: "로그인 화면으로" })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(path)}`,
    );
  }
});
