import { expect, test } from "@playwright/test";

test("パーティ作成: pick Pokémon by name, the common set is filled in, search moves/items by typing, save", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "期待勝率" }).click();
  await page.getByLabel("パーティを読み込む").selectOption("__new");
  await page.locator("#ed-species").fill("がおが"); // hiragana finds ガオガエン
  await page.getByRole("option", { name: "ガオガエン", exact: true }).click();
  // most common set from usage data, in Japanese
  await expect(page.locator("#ed-ability")).toHaveValue("いかく");
  await expect(page.locator("#ed-move-0")).not.toHaveValue("");
  await expect(page.locator(".edsp legend")).toContainText("残り 0 / 66");
  await expect(page.locator(".sprow .stat").first()).toHaveText(/^\d+$/);
  // a move by typing part of its name (only learnable moves are listed)
  await page.locator("#ed-move-3").click();
  await page.locator("#ed-move-3").fill("はたき");
  await page
    .getByRole("listbox", { name: "技4" })
    .getByRole("option", { name: /^はたきおとす/ })
    .click();
  await expect(page.locator("#ed-move-3")).toHaveValue("はたきおとす");
  // nature by stat
  await page.locator("#ed-nature").click();
  await page.locator("#ed-nature").fill("すばやさ↑");
  const natures = page.getByRole("listbox", { name: "性格" });
  await expect(natures.getByRole("option", { name: /^ようき/ })).toBeVisible();
  await natures.getByRole("option", { name: /^ようき/ }).click();
  await expect(page.locator("#ed-nature")).toHaveValue("ようき");
  // SP rules: over the total disables 決定
  await page.locator("#ed-sp-spe").fill("32");
  await expect(page.getByRole("button", { name: "決定" })).toBeDisabled();
  await page.locator("#ed-sp-spe").fill("0");
  await page.getByRole("button", { name: "決定" }).click();
  await expect(page.locator(".swaplist .who")).toHaveText([/ガオガエン/]);
  await expect(page.getByLabel("パーティのテキスト")).toHaveValue(/特性: いかく/);
  await expect(page.getByLabel("パーティのテキスト")).toHaveValue(/はたきおとす/);

  // second member; the item already held cannot be picked (item clause)
  await page.getByRole("button", { name: /ポケモンを追加/ }).click();
  await page.locator("#ed-species").fill("ゴリ");
  await page.getByRole("option", { name: "ゴリランダー", exact: true }).click();
  await page.locator("#ed-item").click();
  await page.locator("#ed-item").fill("おぼん");
  await expect(
    page.getByRole("listbox", { name: "持ち物" }).getByRole("option", { name: /オボンのみ/ }),
  ).toBeDisabled();
  await page.locator("#ed-item").press("Escape");
  await page.getByRole("button", { name: "決定" }).click();
  await expect(page.locator(".swaplist .who")).toHaveCount(2);

  await page.locator("#save-name").fill("テスト案");
  await page.getByRole("button", { name: "このパーティを保存" }).click();
  await expect(page.getByRole("alert")).toContainText("テスト案");
  await expect(
    page.getByLabel("パーティを読み込む").locator("option", { hasText: "テスト案" }),
  ).toHaveCount(1);
});
