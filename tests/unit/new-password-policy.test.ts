import { afterEach, expect, it, vi } from "vitest";
import { POST as reset } from "../../src/app/api/auth/password-reset/confirm/route.ts";
import { POST as signup } from "../../src/app/api/auth/signup/route.ts";
import { login, PasswordSchema, SignupSchema } from "../../src/lib/accounts.ts";
import { hashPassword } from "../../src/lib/passwords.ts";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../../src/lib/db.ts", () => ({
  transaction: (work: (db: { query: typeof query }) => unknown) => work({ query }),
}));
vi.mock("../../src/lib/rate-limit.ts", () => ({ limitRequest: vi.fn() }));
vi.mock("../../src/lib/mailer.ts", () => ({ sendMail: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  query.mockReset();
});

const email = "test@example.com";
const registration = { name: "테스트", email, agreed: true };
function request(body: unknown) {
  const origin = "https://example.com";
  vi.stubEnv("APP_ORIGIN", origin);
  return new Request(origin, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

it("rejects common new passwords without changing valid values or the length limits", () => {
  for (const password of ["12345678", " PaSsWoRd ", "１１１１１１１１", "11111111", "        "]) {
    expect(SignupSchema.safeParse({ ...registration, password }).success).toBe(false);
  }
  for (const value of ["한글비밀번호예시", " password in a longer phrase ", "aB".repeat(64)]) {
    expect(PasswordSchema.parse(value)).toBe(value);
  }
  expect(PasswordSchema.safeParse(`${"aB".repeat(3)}a`).success).toBe(false);
  expect(PasswordSchema.safeParse(`${"aB".repeat(64)}a`).success).toBe(false);
});

it.each(["12345678", "aB12345", "a".repeat(129)])(
  "returns the same safe guidance for signup and reset before any account lookup, case %#",
  async (password) => {
    const first = await signup(request({ ...registration, password }));
    const second = await reset(request({ token: "a".repeat(43), password }));
    expect(first.status).toBe(422);
    expect(second.status).toBe(422);
    const result = await first.text();
    expect(await second.text()).toBe(result);
    expect(result).toContain("흔한 비밀번호");
    expect(result).not.toContain(password);
    expect(query).not.toHaveBeenCalled();
  },
);

it("preserves generic validation for other signup errors", async () => {
  const response = await signup(
    request({ ...registration, agreed: false, password: "a longer phrase" }),
  );
  expect(response.status).toBe(422);
  expect(await response.text()).not.toContain("흔한 비밀번호");
  expect(query).not.toHaveBeenCalled();
});

it("still verifies a previously stored password during login", async () => {
  const password = "12345678";
  query.mockResolvedValueOnce({
    rows: [{ password_hash: await hashPassword(password), email_verified_at: null }],
  });
  await expect(login(email, password)).rejects.toMatchObject({ code: "unverified" });
});
