// Browser tests for the Split section in demo mode (sample "Goa trip" and "Flat 4B"). Run: npm run test:e2e
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { openPage, serve, until } from "./helpers.ts";

let browser: Browser;
let site: Awaited<ReturnType<typeof serve>>;

before(async () => {
  site = await serve(new URL("./.out-demo", import.meta.url).pathname);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await site?.close();
});

async function open(path: string, colorScheme: "light" | "dark" = "light") {
  const { page, errors } = await openPage(browser, { colorScheme });
  await page.goto(site.url + path);
  await page.waitForSelector("h1");
  return { page, errors };
}

/** Opens the sample trip. In it, "you" paid the villa, so you start out owed ₹12,800. */
async function goa() {
  const o = await open("/split");
  await o.page.getByRole("link", { name: /Goa trip/ }).click();
  await o.page.getByRole("heading", { name: "Goa trip" }).waitFor();
  return o;
}
const header = (page: Awaited<ReturnType<typeof goa>>["page"]) => page.locator("header").innerText();

test("split pages render without errors, in light and dark mode", async () => {
  for (const scheme of ["light", "dark"] as const) {
    const { page, errors } = await open("/split", scheme);
    await page.getByRole("link", { name: /Goa trip/ }).click();
    for (const tab of ["Balances", "People", "Activity", "Expenses"]) await page.getByRole("tab", { name: new RegExp(tab) }).click();
    await page.waitForTimeout(200);
    assert.deepEqual(errors, [], scheme);
    await page.context().close();
  }
});

test("sample trip: balance and a new equal split", async () => {
  const { page } = await goa();
  assert.match(await header(page), /You are owed ₹12,800\.00/);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Add expense" }).click();
  await page.getByPlaceholder("e.g. Dinner").fill("Airport taxi");
  await page.getByPlaceholder("0.00").first().fill("400");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Expense added").waitFor();
  const row = page.getByRole("button", { name: /Airport taxi/ });
  assert.match(await row.innerText(), /you lent\s+₹300\.00/);
  await until(async () => /₹13,100\.00/.test(await header(page)), "balance goes up by the ₹300 the others owe");
  await page.context().close();
});

test("exact split: save stays off until the amounts add up", async () => {
  const { page } = await goa();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Add expense" }).click();
  await page.getByPlaceholder("e.g. Dinner").fill("Tickets");
  await page.getByPlaceholder("0.00").first().fill("1000");
  await page.getByRole("button", { name: "Exact amounts" }).click();
  const label = page.getByRole("dialog").locator("span", { hasText: /^Aditi$/ });
  assert.ok(((await label.boundingBox())?.width ?? 0) > 20, "names stay visible beside the amount boxes");
  await page.getByLabel("Amount for You").fill("600");
  await page.getByLabel("Amount for Aditi").fill("300");
  await page.getByText("₹100.00 left to assign").waitFor();
  assert.equal(await page.getByRole("button", { name: "Save" }).isDisabled(), true);
  await page.getByLabel("Amount for Rahul").fill("100");
  assert.equal(await page.getByRole("button", { name: "Save" }).isDisabled(), false);
  await page.getByRole("button", { name: "Percentages" }).click();
  for (const [who, v] of [["You", "50"], ["Aditi", "30"], ["Rahul", "19.99"]]) await page.getByLabel(`Percentage for ${who}`).fill(v);
  await page.getByText(/add up to 99\.99%/).waitFor();
  await page.context().close();
});

test("settle up from a suggested payment clears that debt", async () => {
  const { page } = await goa();
  await page.getByRole("tab", { name: /Balances/ }).click();
  const debts = page.getByRole("button", { name: "Record payment" });
  await debts.first().waitFor();
  const before = await debts.count();
  assert.ok(before > 0);
  await debts.first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Record payment" }).click();
  await page.getByText("Payment recorded").waitFor();
  await until(async () => (await debts.count()) === before - 1, "one fewer suggested payment");
  await page.context().close();
});

test("a deleted expense comes back from Activity", async () => {
  const { page } = await goa();
  await page.getByRole("button", { name: /Dinner at the beach shack/ }).click();
  await page.getByRole("button", { name: "Delete expense" }).click();
  await page.getByText(/Expense deleted/).waitFor();
  assert.equal(await page.getByRole("button", { name: /Dinner at the beach shack/ }).count(), 0);
  await page.getByRole("tab", { name: /Activity/ }).click();
  await page.getByRole("button", { name: "Restore" }).click();
  await page.getByText("Restored").waitFor();
  await page.getByRole("tab", { name: /Expenses/ }).click();
  await page.getByRole("button", { name: /Dinner at the beach shack/ }).waitFor();
  await page.context().close();
});

test("people: someone who still owes cannot be removed; a new person can be added", async () => {
  const { page } = await goa();
  await page.getByRole("tab", { name: /People/ }).click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Remove Rahul" }).click();
  await page.getByText(/Rahul still has a balance/).waitFor();
  await page.getByRole("button", { name: "Add person" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Zoya");
  await page.getByRole("button", { name: "Add", exact: true }).last().click();
  await page.getByText("Zoya added").waitFor();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Remove Zoya" }).click();
  await page.getByText("Zoya removed").waitFor();
  await page.context().close();
});

test("a new group opens on People; demo mode explains invite links", async () => {
  const { page } = await open("/split");
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByPlaceholder("e.g. Goa trip").fill("Study group");
  await page.getByPlaceholder("e.g. Priya").fill("Me");
  await page.getByLabel("Person 1").fill("Asha");
  await page.getByRole("button", { name: "Create group" }).click();
  await page.getByRole("heading", { name: "Study group" }).waitFor();
  await page.getByText("Not joined yet", { exact: false }).first().waitFor();
  await page.getByText("Invite links work once the site is connected to Supabase.").first().waitFor();
  await page.goto(site.url + "/split?join=00000000-0000-0000-0000-000000000000");
  await page.getByText(/In the demo there are no other accounts/).waitFor();
  await page.context().close();
});
