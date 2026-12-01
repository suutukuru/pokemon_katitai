import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// A Showdown team-builder Export as copied (trailing double spaces, Level and EVs lines).
const exported = readFileSync(new URL("./fixtures/showdown-export.txt", import.meta.url), "utf8");

test("ショーダウンから貼り付け: an Export loads as is and is shown in Japanese", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "貼り付けて作る" }).click();
  // something unreadable: the problem is shown and no party is made
  await page.getByLabel("貼り付けるテキスト").fill("Notapokemon @ Leftovers\n- Protect");
  await page.getByRole("button", { name: "読み込んでパーティを作る" }).click();
  await expect(page.getByRole("status")).toContainText("見つかりません");

  await page.getByLabel("貼り付けるテキスト").fill(exported);
  await page.getByRole("button", { name: "読み込んでパーティを作る" }).click();
  const members = page.getByTestId("member");
  await expect(members).toHaveCount(6);
  await expect(members.first()).toContainText("ドリュウズ");
  await expect(members.first()).toContainText("ドリュウズナイト");
  await expect(page.getByLabel("パーティの名前")).toHaveValue(
    "ドリュウズ・チルタリス・マスカーニャ",
  );
  await page.getByText("テキストで編集").click();
  const text = page.getByLabel("パーティのテキスト");
  await expect(text).toHaveValue(/特性: かたやぶり/);
  await expect(text).toHaveValue(/SPs: 32 こうげき \/ 2 とくぼう \/ 32 すばやさ/);
  await expect(text).toHaveValue(/性格: ようき/);
});
