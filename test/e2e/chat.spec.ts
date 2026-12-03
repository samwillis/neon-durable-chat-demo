import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("refreshes, shares and reconnects one durable conversation", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Start a chat" }),
  ).toBeVisible();
  await page.screenshot({
    path: ".deployment/qa/landing-desktop.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "New chat", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/#\/chat\/[A-Za-z0-9_-]{43}$/);
  const chatUrl = page.url(),
    capability = new URL(chatUrl).hash.split("/")[2];
  const accepted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/messages") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("textbox", { name: "Your message" })
    .fill(
      "Explain how a seed becomes a tree in about 500 words, with five short sections.",
    );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const receipt = await accepted;
  expect(receipt.status()).toBe(202);
  const originalBody = receipt.request().postDataJSON();
  const originalRun = await receipt.json();
  await expect(page.locator("[data-message-role=assistant]")).toHaveCount(1);
  await expect(page.locator("[data-message-role=assistant]")).toContainText(
    /\w+/,
  );
  const competing = await page.request.post("/api/messages", {
    headers: { Authorization: `Bearer ${capability}` },
    data: {
      requestId: randomUUID(),
      text: "This concurrent turn should be rejected",
    },
  });
  expect(competing.status()).toBe(409);
  await page.reload();
  await expect(page.locator("[data-message-role=user]")).toHaveCount(1);
  const second = await browser.newContext();
  const other = await second.newPage();
  await other.goto(chatUrl);
  await expect(other.locator("[data-message-role=user]")).toHaveCount(1);
  await expect(
    page.locator("[data-message-role=assistant][data-status=complete]"),
  ).toHaveCount(1, { timeout: 100_000 });
  await expect(
    other.locator("[data-message-role=assistant][data-status=complete]"),
  ).toHaveCount(1);
  expect(
    await other.locator("[data-message-role=assistant]").innerText(),
  ).toEqual(await page.locator("[data-message-role=assistant]").innerText());
  const retry = await page.request.post("/api/messages", {
    headers: { Authorization: `Bearer ${capability}` },
    data: originalBody,
  });
  expect(retry.status()).toBe(202);
  expect((await retry.json()).runId).toBe(originalRun.runId);
  const forbidden = await page.request.post("/v1/stream/events", {
    headers: {
      Authorization: `Bearer ${capability}`,
      "Content-Type": "application/json",
    },
    data: [{ type: "fake-assistant" }],
  });
  expect(forbidden.status()).toBe(403);
  const unknown = await page.request.get("/api/chat", {
    headers: { Authorization: `Bearer ${"a".repeat(43)}` },
  });
  expect(unknown.status()).toBe(404);
  await page.context().setOffline(true);
  await other
    .getByRole("textbox", { name: "Your message" })
    .fill("Summarize that in exactly three short bullet points.");
  await other
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await expect(
    other.locator("[data-message-role=assistant][data-status=complete]"),
  ).toHaveCount(2, { timeout: 90_000 });
  await page.context().setOffline(false);
  await expect(
    page.locator("[data-message-role=assistant][data-status=complete]"),
  ).toHaveCount(2, { timeout: 45_000 });
  await expect(page.locator("[data-message-role=user]")).toHaveCount(2);
  expect(
    await page.locator("[data-message-role=assistant]").allTextContents(),
  ).toEqual(
    await other.locator("[data-message-role=assistant]").allTextContents(),
  );
  await page.screenshot({
    path: ".deployment/qa/chat-desktop.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Share chat" }).click();
  await expect(page.getByLabel("Chat link", { exact: true })).toHaveValue(
    chatUrl,
  );
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Copied", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Anyone with this link can read and send messages."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close sharing dialog" }).click();
  expect(errors).toEqual([]);
  await second.close();
  await testInfo.attach("source", {
    body: JSON.stringify({
      baseURL,
      refresh: true,
      sharedReaders: 2,
      offlineCatchup: true,
      idempotentRetry: true,
      untrustedAppendDenied: true,
    }),
    contentType: "application/json",
  });
});

test("mobile layout has accessible controls and no horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(
    page.getByRole("textbox", { name: "Your message" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "About Durable Chat" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: ".deployment/qa/landing-mobile.png",
    fullPage: true,
  });
});
