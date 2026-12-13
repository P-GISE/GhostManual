import { expect, it } from "vitest";
import { fileSize, storagePercent } from "../../src/lib/client.ts";

it("distinguishes empty storage from a small nonempty file", () => {
  expect(fileSize(0)).toBe("0 KB");
  expect(fileSize(1)).toBe("1 KB");
  expect(fileSize(1048576)).toBe("1.0 MB");
});

it("keeps the account progress bar within its declared range after a quota change", () => {
  expect(storagePercent(0, 0)).toBe(0);
  expect(storagePercent(1, 3)).toBe(33);
  expect(storagePercent(300, 200)).toBe(100);
});
