import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const root = fileURLToPath(new URL("../../../", import.meta.url));

test("期待勝率: swap a member and compare runs (per party); the browser engine matches Node exactly", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto("/");
  await page.getByRole("button", { name: "search-laic を開く" }).click();
  await expect(page.getByTestId("member")).toHaveCount(6);
  await page.getByRole("tab", { name: "対戦シミュ" }).click();
  // one opponent only (1st place) to keep the test short
  await page.getByRole("button", { name: "全部外す" }).click();
  await page.getByLabel("1位 Masahiro Taoka").check();
  await page.getByRole("button", { name: "1構築と対戦させる" }).click();
  await expect(page.getByRole("button", { name: "1構築と対戦させる" })).toBeEnabled({
    timeout: 120_000,
  });
  await expect(page.locator(".results li")).toHaveCount(1);
  await expect(page.locator(".uselist li")).toHaveCount(6); // bring rate of every member
  await page.getByRole("tab", { name: "メンバー" }).click();
  await expect(page.locator(".mcard .use")).toHaveCount(6);

  // the exact number equals the Node engine's (same seed and budget)
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("ca.sim.history.v1")!));
  const reference = JSON.parse(
    execFileSync(
      "npx",
      [
        "tsx",
        "apps/web/e2e/sim-reference.ts",
        "my-teams/search-laic.txt",
        "opponents/laic-2026-27/01-masahiro-taoka.txt",
      ],
      { cwd: root, encoding: "utf8" },
    ),
  ) as { value: number };
  expect(stored[0].results[0].value).toBe(reference.value);

  // swap the first member for a candidate, run again: the history shows the change
  const first = page.locator(".mcard select").first();
  const value = await first
    .locator("option")
    .evaluateAll((os) => (os as HTMLOptionElement[]).find((o) => o.value)!.value);
  await first.selectOption(value);
  await expect(page.locator(".mcard .mhead").first()).not.toContainText("イダイトウ");
  await page.getByRole("tab", { name: "対戦シミュ" }).click();
  await page.getByRole("button", { name: "1構築と対戦させる" }).click();
  await expect(page.locator(".history li")).toHaveCount(2, { timeout: 120_000 });
  await expect(page.locator(".history li").first()).toContainText("イダイトウ");
  await expect(page.locator(".history li").first()).toContainText("→");
});
