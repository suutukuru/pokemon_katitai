import type { Page } from "@playwright/test";

/** New party copied from a bundled team (my-teams, samples, tournament teams); opens it. */
export async function fromTemplate(page: Page, label: string | RegExp): Promise<void> {
  await page.getByRole("button", { name: "見本・大会の構築から" }).click();
  const select = page.getByLabel("元にする構築");
  const value = await select
    .locator("option")
    .evaluateAll(
      (os, l) =>
        (os as HTMLOptionElement[]).find((o) =>
          typeof l === "string" ? o.text === l : new RegExp(l).test(o.text),
        )?.value ?? "",
      typeof label === "string" ? label : label.source,
    );
  await select.selectOption(value);
}

export const members = (page: Page) => page.getByTestId("member");
