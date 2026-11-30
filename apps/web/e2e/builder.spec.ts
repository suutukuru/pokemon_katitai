import { expect, test } from "@playwright/test";

test("パーティ作成: pick Pokémon by name, the common set is filled in, edit, add, save", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "期待勝率" }).click();
  await page.getByLabel("パーティを読み込む").selectOption("__new");
  await page.locator("#ed-species").fill("ガオガ");
  await page.getByRole("option", { name: "ガオガエン", exact: true }).click();
  // most common set from usage data
  await expect(page.locator("#ed-ability")).toHaveValue("intimidate");
  await expect(page.locator("#ed-move-0")).not.toHaveValue("");
  await expect(page.locator(".edsp legend")).toContainText("残り 0 / 66");
  await expect(page.locator(".sprow .stat").first()).toHaveText(/^\d+$/);
  // only learnable moves are offered; change one
  await page.locator("#ed-move-3").selectOption("knockoff");
  // SP rules: over the total disables 決定
  await page.locator("#ed-sp-spe").fill("32");
  await expect(page.getByRole("button", { name: "決定" })).toBeDisabled();
  await page.locator("#ed-sp-spe").fill("0");
  await page.getByRole("button", { name: "決定" }).click();
  await expect(page.locator(".swaplist .who")).toHaveText([/ガオガエン/]);

  // second member; the item already held is not offered (item clause)
  await page.getByRole("button", { name: /ポケモンを追加/ }).click();
  await page.locator("#ed-species").fill("ゴリ");
  await page.getByRole("option", { name: "ゴリランダー", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator('#ed-item option[value="sitrusberry"]')
        .evaluate((o) => (o as HTMLOptionElement).disabled),
    )
    .toBe(true);
  await page.getByRole("button", { name: "決定" }).click();
  await expect(page.locator(".swaplist .who")).toHaveCount(2);
  await expect(page.getByLabel("パーティのテキスト")).toHaveValue(/Knock Off/);

  await page.locator("#save-name").fill("テスト案");
  await page.getByRole("button", { name: "このパーティを保存" }).click();
  await expect(page.getByRole("alert")).toContainText("テスト案");
  await expect(
    page.getByLabel("パーティを読み込む").locator("option", { hasText: "テスト案" }),
  ).toHaveCount(1);
});
