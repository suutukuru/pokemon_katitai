import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// A Showdown team-builder Export as copied (trailing double spaces, Level and EVs lines).
const exported = readFileSync(new URL("./fixtures/showdown-export.txt", import.meta.url), "utf8");

test("ショーダウンから貼り付け: an Export loads as is and is shown in Japanese", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "期待勝率" }).click();
  await page.getByText("ショーダウンから貼り付け").click();
  await page.getByLabel("貼り付けるテキスト").fill(exported);
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("6匹を読み込みました");
  await expect(page.locator(".swaplist .who")).toHaveCount(6);
  await expect(page.locator(".swaplist .who").first()).toContainText("ドリュウズ");
  await expect(page.locator(".swaplist .who").first()).toContainText("ドリュウズナイト");
  const text = page.getByLabel("パーティのテキスト");
  await expect(text).toHaveValue(/特性: かたやぶり/);
  await expect(text).toHaveValue(/SPs: 32 こうげき \/ 2 とくぼう \/ 32 すばやさ/);
  await expect(text).toHaveValue(/性格: ようき/);

  // something unreadable: the team is kept and the problem is shown (the box stays open)
  await page.getByLabel("貼り付けるテキスト").fill("Notapokemon @ Leftovers\n- Protect");
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("見つかりません");
  await expect(page.locator(".swaplist .who")).toHaveCount(6);
});
