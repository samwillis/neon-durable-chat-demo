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
  await expect(page.getByText("Built with", { exact: false })).toContainText(
    "Durable Streams",
  );
  await page.getByRole("button", { name: "Learn more", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "About Durable Chat", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Durable Streams documentation" }),
  ).toHaveAttribute("href", "https://durablestreams.com/");
  await page.getByRole("button", { name: "Close about dialog" }).click();
  await expect(
    page.getByRole("heading", { name: "About Durable Chat", exact: true }),
  ).toBeHidden();
  await page.screenshot({
    path: ".deployment/qa/landing-desktop.png",
    fullPage: true,
  });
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
  expect(receipt.status()).toBe(201);
  await expect(page).toHaveURL(/#\/chat\/[A-Za-z0-9_-]{43}$/);
  const chatUrl = page.url(),
    capability = new URL(chatUrl).hash.split("/")[2];
  expect(new URL(chatUrl).pathname).toBe("/");
  expect(new URL(chatUrl).search).toBe("");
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
  expect(retry.status()).toBe(201);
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
  await page.getByRole("link", { name: "Durable Chat home" }).click();
  await expect(
    page.getByRole("heading", { name: "Start a chat", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(chatUrl);
  await expect(
    page.locator("[data-message-role=assistant][data-status=complete]"),
  ).toHaveCount(2);
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Start a chat", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: /Explain how a seed/ }).click();
  await expect(page).toHaveURL(chatUrl);
  await expect(page.locator("[data-message-role=user]")).toHaveCount(2);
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
  await page
    .getByRole("button", { name: "New chat", exact: true })
    .first()
    .click();
  await expect(page).not.toHaveURL(chatUrl);
  await expect(page).toHaveURL(/#\/chat\/[A-Za-z0-9_-]{43}$/);
  await expect(page.locator("[data-message-role=user]")).toHaveCount(0);
  const recentLinks = page
    .getByRole("navigation", { name: "Recent conversations" })
    .getByRole("link");
  await expect(recentLinks).toHaveCount(2);
  const newestChat = new URL(page.url()).hash;
  await expect(recentLinks.first()).toHaveAttribute("href", "/" + newestChat);
  await page.goBack();
  await expect(page).toHaveURL(chatUrl);
  await expect(page.locator("[data-message-role=user]")).toHaveCount(2);
  await expect(page.locator("header")).toContainText("Live");
  await expect(recentLinks.first()).toHaveAttribute("href", "/" + newestChat);
  // Existing browsers cached last-visit timestamps; recover the actual creation order.
  await page.evaluate(
    ({ older, newer }) =>
      localStorage.setItem(
        "durable-chat:recents:v1",
        JSON.stringify([
          { capability: older, title: "Older chat", at: Date.now() + 1000 },
          { capability: newer, title: "Newer chat", at: Date.now() },
        ]),
      ),
    { older: capability, newer: newestChat.split("/")[2] },
  );
  await page.reload();
  await expect(page.locator("[data-message-role=user]")).toHaveCount(2);
  await expect(page.locator("header")).toContainText("Live");
  await expect(recentLinks.first()).toHaveAttribute("href", "/" + newestChat);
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

test("invalid chat keys and unknown routes show a recoverable not-found page", async ({
  page,
}) => {
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") || path.startsWith("/v1/"))
      apiRequests.push(path);
  });
  for (const hash of ["/chat/not-a-valid-chat-key", "/unknown-page"]) {
    await page.goto("/#" + hash);
    await expect(
      page.getByRole("heading", { name: "Page not found", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await page.getByRole("link", { name: "Start a chat", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Start a chat", exact: true }),
    ).toBeVisible();
  }
  expect(apiRequests).toEqual([]);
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

test("retries an initial metadata failure against Neon", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/chats");
  expect(created.status()).toBe(201);
  const { capability } = await created.json();
  let attempts = 0;
  await page.route("**/api/chat", async (route) => {
    attempts++;
    if (attempts === 1) await route.abort("internetdisconnected");
    else await route.continue();
  });
  await page.goto("/#/chat/" + capability);
  await expect(page.locator("header")).toContainText("Live");
  await page.getByRole("textbox", { name: "Your message" }).fill("A draft");
  await expect(
    page.getByRole("button", { name: "Send message", exact: true }),
  ).toBeEnabled();
  expect(attempts).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("ignores delayed metadata after navigating to another chat", async ({
  page,
  request,
}) => {
  const a = await (await request.post("/api/chats")).json();
  const b = await (await request.post("/api/chats")).json();
  let release: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let seen: () => void;
  const started = new Promise<void>((resolve) => (seen = resolve));
  await page.route("**/api/chat", async (route) => {
    if (route.request().headers().authorization !== `Bearer ${a.capability}`) {
      await route.continue();
      return;
    }
    seen();
    await held;
    await route
      .fulfill({
        json: {
          id: "fixture",
          title: "Stale chat",
          model: "fixture",
          expiresAt: "2027-01-01T00:00:00Z",
          messages: [],
          activeRun: { id: "stale", state: "running" },
        },
      })
      .catch(() => {});
  });
  await page.goto("/");
  await page.evaluate((key) => {
    location.hash = "/chat/" + key;
  }, a.capability);
  await started;
  await page.evaluate((key) => {
    location.hash = "/chat/" + key;
  }, b.capability);
  await expect(page.locator("header")).toContainText("Live");
  release!();
  await page.getByRole("textbox", { name: "Your message" }).fill("A draft");
  await expect(
    page.getByRole("button", { name: "Send message", exact: true }),
  ).toBeEnabled();
  await expect(page.locator("header")).not.toContainText("Stale chat");
});

test("serves assets retained from an earlier deployment", async ({
  request,
}) => {
  const response = await request.get("/assets/prior-abcdefgh.js");
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe("export const prior = true;");
  expect(response.headers()["cache-control"]).toContain("immutable");
  expect(response.headers()["content-type"]).toContain("javascript");
});
