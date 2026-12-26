import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { cpus, platform, release } from "node:os";
import type { TimelineFixture } from "./fixtures/timeline";

declare global {
  interface Window {
    timelineFixture: TimelineFixture;
  }
}
type BenchmarkSample = {
  mode: string;
  count: number;
  trial: number;
  initialRenderMs: number;
  rafFps: number;
  frameP95Ms: number;
  framesOver50ms: number;
  renderedMessages: number;
  jsHeapMiB: number;
  domNodesAfterGc: number;
};
const timeline = (page: Page) => page.getByTestId("message-timeline");
const pageErrors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  pageErrors.set(page, []);
  page.on("pageerror", (error) => pageErrors.get(page)!.push(error.message));
});
test.afterEach(({ page }, info) => {
  if (info.status === info.expectedStatus)
    expect(pageErrors.get(page)).toEqual([]);
});
async function open(page: Page, query = "") {
  await page.goto("/?" + query);
  await expect(timeline(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.timelineFixture.readyMs))
    .toBeGreaterThan(0);
  await page.waitForTimeout(200);
}
async function anchor(page: Page) {
  return timeline(page).evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-message-id]"),
    ].find((item) => item.getBoundingClientRect().bottom > top + 1)!;
    return {
      id: row.dataset.messageId!,
      offset: row.getBoundingClientRect().top - top,
    };
  });
}

test("10,000 loaded messages render only a bounded viewport", async ({
  page,
}) => {
  await open(page, "count=10000");
  expect(await page.locator("[data-message-id]").count()).toBeLessThan(80);
  // Neighbour lookup must use the virtual index offset, not repeat the time divider on every row.
  await expect(page.locator('[data-message-id] > span')).toHaveCount(0);
  await expect(
    page.getByText("Message 10000.", { exact: false }),
  ).toBeVisible();
  await timeline(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
  });
  await page.waitForTimeout(150);
  expect(await page.locator("[data-message-id]").count()).toBeLessThan(80);
});

test("prepend keeps the reading anchor and incoming messages do not steal scroll", async ({
  page,
}) => {
  await open(page);
  await timeline(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
  });
  await page.waitForTimeout(200);
  const before = await anchor(page);
  await page.evaluate(() => window.timelineFixture.prepend());
  await page.waitForTimeout(250);
  const after = await anchor(page);
  expect(after.id).toBe(before.id);
  expect(Math.abs(after.offset - before.offset)).toBeLessThan(3);
  await page.evaluate(() => window.timelineFixture.append());
  await page.waitForTimeout(200);
  expect((await anchor(page)).id).toBe(before.id);
  await page.getByRole("button", { name: "Jump to latest messages" }).click();
  await expect(page.getByText("Message 1001.", { exact: false })).toBeVisible();
});

test("follows new messages at bottom and restores an anchor after remount", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => window.timelineFixture.append());
  await expect(page.getByText("Message 1001.", { exact: false })).toBeVisible();
  await timeline(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
  });
  await page.waitForTimeout(200);
  const before = await anchor(page);
  await page.getByRole("button", { name: "Toggle timeline" }).click();
  await page.getByRole("button", { name: "Toggle timeline" }).click();
  await page.waitForTimeout(300);
  const restored = await anchor(page);
  expect(restored.id).toBe(before.id);
  expect(Math.abs(restored.offset - before.offset)).toBeLessThan(3);
});

test("reserves image geometry before a delayed image response", async ({
  page,
}) => {
  await page.route("**/slow-image.svg", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="768"><rect width="1024" height="768" fill="teal"/></svg>',
    });
  });
  await open(page, "count=100&image=1");
  await page.getByRole("button", { name: "View image", exact: true }).click();
  const image = page.getByRole("img", { name: "slow-image.svg" });
  await expect(image).toBeAttached();
  const before = await image.boundingBox();
  await expect
    .poll(() =>
      image.evaluate(
        (element: HTMLImageElement) =>
          element.complete && element.naturalWidth > 0,
      ),
    )
    .toBe(true);
  const after = await image.boundingBox();
  expect(after?.height).toBe(before?.height);
  expect(after?.width).toBe(before?.width);
  expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(3);
});

test("bounded store windows load both ways, retry and recover latest without gaps", async ({
  page,
}) => {
  await open(page, "mode=chat&count=2000");
  await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) await window.timelineFixture.load("older");
  });
  const older = await page.evaluate(() => window.timelineFixture.window());
  expect(older.count).toBe(500);
  expect(older.newer).toBeTruthy();
  await page.evaluate(() => window.timelineFixture.load("newer"));
  const forward = await page.evaluate(() => window.timelineFixture.window());
  expect(forward.count).toBe(500);
  expect(forward.older).not.toBe(older.older);
  await page.evaluate(() => {
    window.timelineFixture.block(true);
    return window.timelineFixture.load("older");
  });
  await expect(
    page.getByRole("button", { name: "Retry older messages" }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.timelineFixture.block(false);
    return window.timelineFixture.load("latest");
  });
  expect(
    (await page.evaluate(() => window.timelineFixture.window())).newer,
  ).toBeNull();
  await expect(page.getByText("Message 2000.", { exact: false })).toBeVisible();
});

test("context view centers the result and loads older and newer pages", async ({
  page,
}) => {
  await open(page, "mode=context&count=1000");
  await expect(
    page.getByLabel("Selected message", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Load older messages", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => window.timelineFixture.requests.includes("older")),
    )
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "Load newer messages", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Load newer messages", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => window.timelineFixture.requests.includes("newer")),
    )
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "Jump to latest messages" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Jump to latest messages" }).click();
  await expect(page.getByText("Message 1000.", { exact: false })).toBeVisible();
});

test("a full 500-message window stays pinned to incoming messages at the bottom", async ({
  page,
}) => {
  await open(page, "mode=chat&count=1000&window=500");
  await page.evaluate(() => window.timelineFixture.append());
  await expect(page.getByText("Message 1001.", { exact: false })).toBeVisible();
  expect(
    (await page.evaluate(() => window.timelineFixture.window())).count,
  ).toBe(500);
});

test("reconnect delta does not bridge a history gap and snapshot invalidates the old window", async ({
  page,
}) => {
  await open(page, "mode=chat&count=2000");
  await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) await window.timelineFixture.load("older");
  });
  const old = await page.evaluate(() => window.timelineFixture.window());
  await page.evaluate(async () => {
    window.timelineFixture.append();
    await window.timelineFixture.sync("delta");
  });
  const delta = await page.evaluate(() => window.timelineFixture.window());
  expect(delta.last).toBe(old.last);
  expect(delta.newer).toBe(old.newer);
  expect(delta.consecutive).toBe(true);
  await page.evaluate(() => window.timelineFixture.sync("snapshot"));
  const snapshot = await page.evaluate(() => window.timelineFixture.window());
  expect(snapshot.newer).toBeNull();
  expect(snapshot.consecutive).toBe(true);
  expect(snapshot.last).toBe(2001);
});

test("keyboard scrolling and a narrow viewport keep the virtualizer usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await timeline(page).focus();
  await page.keyboard.press("Home");
  await page.waitForTimeout(250);
  await expect(page.getByText('Message 1.', { exact: false })).toBeVisible();
  expect(await page.locator("[data-message-id]").count()).toBeLessThan(80);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("@benchmark render, scroll cadence and JavaScript heap on identical datasets", async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const results: BenchmarkSample[] = [];
  const trials = 3;
  for (const count of [1000, 5000])
    for (let trial = 1; trial <= trials; trial++)
      for (const mode of ["baseline", "virtual"]) {
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        await open(page, `mode=${mode}&count=${count}`);
        const client = await context.newCDPSession(page);
        await client.send("Performance.enable");
        await client.send("HeapProfiler.collectGarbage");
        const metrics = await client.send("Performance.getMetrics");
        const dom = await client.send("Memory.getDOMCounters");
        const timing = await page.evaluate(async () => {
          const element = document.querySelector<HTMLElement>(
            '[data-testid="message-timeline"]',
          )!;
        element.scrollTop = 0;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          const intervals: number[] = [];
          let first = 0,
            previous = 0;
          await new Promise<void>((resolve) => {
            const step = (now: number) => {
              first ||= now;
              if (previous) intervals.push(now - previous);
              previous = now;
              element.scrollTop = (now - first) * 4;
              if (now - first < 3000) requestAnimationFrame(step);
              else resolve();
            };
            requestAnimationFrame(step);
          });
          const sorted = [...intervals].sort((a, b) => a - b);
          return {
            initialRenderMs: window.timelineFixture.readyMs,
            rafFps:
              1000 / (intervals.reduce((a, b) => a + b, 0) / intervals.length),
            frameP95Ms: sorted[Math.floor(sorted.length * 0.95)],
            framesOver50ms: intervals.filter((duration) => duration > 50)
              .length,
            renderedMessages:
              document.querySelectorAll("[data-message-id]").length,
          };
        });
        results.push({
          mode,
          count,
          trial,
          ...timing,
          jsHeapMiB:
            (metrics.metrics.find(({ name }) => name === "JSHeapUsedSize")
              ?.value ?? 0) /
            1024 ** 2,
          domNodesAfterGc: dom.nodes,
        });
        if (mode === "virtual")
          expect(timing.renderedMessages).toBeLessThan(80);
        await context.close();
      }
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const summary = [1000, 5000].flatMap((count) =>
    ["baseline", "virtual"].map((mode) => {
      const samples = results.filter(
        (result) => result.count === count && result.mode === mode,
      );
      return {
        count,
        mode,
        trials,
        initialRenderMedianMs: median(
          samples.map((item) => item.initialRenderMs),
        ),
        jsHeapMedianMiB: median(samples.map((item) => item.jsHeapMiB)),
        rafFpsMedian: median(samples.map((item) => item.rafFps)),
        frameP95MedianMs: median(samples.map((item) => item.frameP95Ms)),
        renderedMessagesMedian: median(
          samples.map((item) => item.renderedMessages),
        ),
      };
    }),
  );
  const report = {
    measuredAt: new Date().toISOString(),
    browser: browser.version(),
    os: `${platform()} ${release()}`,
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    viewport: { width: 1280, height: 800 },
    productionFixture: true,
    scrollMs: 3000,
    results,
    summary,
    limitations:
      "Synthetic local fixture, three trials per case. rAF cadence is a proxy, not compositor FPS. JS heap after initial-render GC excludes browser/GPU/process memory. Initial render excludes dataset generation and network. No production load claim.",
  };
  const path = testInfo.outputPath("timeline-metrics.json");
  await writeFile(path, JSON.stringify(report, null, 2));
  await testInfo.attach("timeline-metrics", {
    path,
    contentType: "application/json",
  });
  console.log(JSON.stringify(report, null, 2));
});
