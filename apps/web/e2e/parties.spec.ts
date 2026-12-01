import { expect, test } from "@playwright/test";
import { fromTemplate, members } from "./helpers";

test("parties: the repository's teams on first visit; rename, duplicate, delete, back", async ({
  page,
}) => {
  await page.goto("/");
  // first visit: my-teams are there, the search result on top
  await expect(page.locator(".plist li").first()).toContainText("search-laic");
  const count = await page.locator(".plist li").count();
  expect(count).toBeGreaterThan(1);

  await page.getByRole("button", { name: "search-laic を開く" }).click();
  await expect(members(page)).toHaveCount(6);
  await page.getByLabel("パーティの名前").fill("本命");
  // the phone's back gesture returns to the list; the name was saved
  await page.goBack();
  await expect(page.getByRole("button", { name: "本命 を開く" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "本命 を開く" })).toBeVisible();
  await expect(page.locator(".plist li")).toHaveCount(count); // no re-seeding

  await page.getByRole("button", { name: "本命 を複製" }).click();
  await expect(page.getByRole("button", { name: "本命 のコピー を開く" })).toBeVisible();
  await page.getByRole("button", { name: "本命 のコピー を開く" }).click();
  await page.getByRole("button", { name: "パーティのメニュー" }).click();
  await page.getByRole("button", { name: "このパーティを削除" }).click();
  await page.getByRole("button", { name: "本当に削除する" }).click();
  await expect(page.getByRole("button", { name: "本命 のコピー を開く" })).toHaveCount(0);
  await expect(page.locator(".plist li")).toHaveCount(count);
});

test("copy for Showdown gives English text; backup export and import", async ({ page }) => {
  await page.goto("/");
  await fromTemplate(page, "チーム1（ユーザー提供）");
  await page.getByRole("button", { name: "パーティのメニュー" }).click();
  await page.getByRole("button", { name: "ショーダウン用にコピー" }).click();
  await expect(page.getByLabel("ショーダウン用のテキスト")).toHaveValue(/Ability: /);
  await expect(page.getByLabel("ショーダウン用のテキスト")).toHaveValue(/Charizard/);
  await page.getByRole("button", { name: "パーティ一覧に戻る" }).click();

  await page.getByText("バックアップ（書き出し・読み込み）").click();
  await page.getByRole("button", { name: "書き出し（JSONをコピー）" }).click();
  const json = await page.getByLabel("書き出したJSON").inputValue();
  expect(json).toContain("チーム1（ユーザー提供）");
  const before = await page.locator(".plist li").count();
  await page.getByLabel("読み込むJSON").fill(json);
  await page.getByRole("button", { name: "読み込んで追加" }).click();
  await expect(page.locator(".plist li")).toHaveCount(before * 2);
  await page.getByLabel("読み込むJSON").fill("{}");
  await page.getByRole("button", { name: "読み込んで追加" }).click();
  await expect(page.getByText("このアプリで書き出したバックアップではありません")).toBeVisible();
});
