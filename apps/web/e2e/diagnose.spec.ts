import { expect, test } from "@playwright/test";
import { fromTemplate, members } from "./helpers";

const SEVERITY_RANK: Record<string, number> = { critical: 0, major: 1, minor: 2, info: 3 };

test("sample teams → evidence-backed findings sorted by severity (phase 3 acceptance)", async ({
  page,
}) => {
  const samples = [
    ["チーム1（ユーザー提供）", "メガリザードンY"],
    ["サンプル：トリックルーム", "ブリムオン"],
    ["サンプル：あめ", "ペリッパー"],
  ] as const;
  for (const [sample, firstMember] of samples) {
    await page.goto("/");
    await fromTemplate(page, sample);
    await expect(members(page).first().locator(".mhead b")).toHaveText(firstMember);
    await page.getByRole("tab", { name: /診断/ }).click();
    const findings = page.getByTestId("finding");
    await expect(findings.first()).toBeVisible();
    const severities = await findings.evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-severity") ?? ""),
    );
    expect(severities.length).toBeGreaterThan(0);
    const ranks = severities.map((s) => SEVERITY_RANK[s]!);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    for (const f of await findings.all()) {
      await expect(f.getByText(/根拠（\d+）/)).toBeVisible();
      await expect(f.getByText("✓ 計算結果")).toBeVisible();
    }
  }
});

test("the user's team: weather conflict with evidence, Mega stats on the member card", async ({
  page,
}) => {
  await page.goto("/");
  await fromTemplate(page, "チーム1（ユーザー提供）");
  await expect(page.getByText("メガリザードンY")).toBeVisible();
  await expect(page.getByText("S 184(32)")).toBeVisible();
  await page.getByRole("tab", { name: /診断/ }).click();
  const conflict = page.getByTestId("finding").filter({ hasText: "天気がぶつかる" });
  await expect(conflict).toContainText("カバルドンのすなおこし、リザードンのひでり");
  await conflict.getByText(/根拠/).click();
  await expect(conflict.getByText("[計算] 天気を変える特性・技")).toBeVisible();
  await expect(page.getByText(/レギュレーション M-C/)).toBeVisible();
});

test("name typos are flagged for confirmation; the diagnosis follows edits", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "空から作る" }).click();
  await page.getByRole("button", { name: "やめる" }).click();
  await page.getByText("テキストで編集").click();
  await page
    .getByLabel("パーティのテキスト")
    .fill("マスカーニヤ @ こだわりスカーフ\n特性: へんげんじざい\n- トリックフラワー\n- まもる");
  await page.getByRole("tab", { name: /診断/ }).click();
  await expect(
    page.getByText("「マスカーニヤ」を「マスカーニャ」と読み替えました", { exact: false }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "メンバー" }).click();
  await expect(page.getByText("⚠ 推測を含む")).toBeVisible();
});

test("no horizontal scroll at phone width (list and party)", async ({ page }) => {
  await page.goto("/");
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBeLessThanOrEqual(0);
  await fromTemplate(page, "チーム1（ユーザー提供）");
  await expect(members(page)).toHaveCount(6);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.getByRole("tab", { name: /診断/ }).click();
  await expect(page.getByTestId("finding").first()).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
});
