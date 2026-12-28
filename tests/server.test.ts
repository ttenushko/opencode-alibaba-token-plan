import assert from "node:assert/strict";
import { after, test } from "node:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../src/index.ts";

const PAGE = `
<ul>
  <li><strong>Limited-time night discount</strong>: Between 22:00 and 08:00 (UTC+8), qwen3.8-max and qwen3.8-flash enjoy 60% off.</li>
  <li><strong>Limited-time off-peak discount</strong>: 9:00-12:00 and 14:00-18:00, Monday to Friday (UTC+8), are peak hours; all other times are off-peak hours. Weekends (including makeup workdays) and Chinese public holidays are off-peak all day. Calls to deepseek-v4.1-flash and deepseek-v4-pro enjoy 50% off during off-peak hours.</li>
</ul>
`;

const workDir = mkdtempSync(join(tmpdir(), "atp-server-test-"));
const debugFile = join(workDir, "server.log");
const previous = {
  bl: process.env.ALIBABA_TOKEN_PLAN_BL_BIN,
  debug: process.env.ALIBABA_TOKEN_PLAN_DEBUG_LOG,
  fetch: globalThis.fetch,
};
process.env.ALIBABA_TOKEN_PLAN_DEBUG_LOG = debugFile;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(10);
  }
  throw new Error(`condition not met within ${timeoutMs} ms`);
}

function restoreEnv(name: "ALIBABA_TOKEN_PLAN_BL_BIN" | "ALIBABA_TOKEN_PLAN_DEBUG_LOG", value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function fakeBl(kind: "ok" | "no-auth"): string {
  const path = join(workDir, `bl-${kind}${process.platform === "win32" ? ".cmd" : ""}`);
  const okJson = '{"per1MonthPercentage":0.0342,"per1MonthResetTime":1800460800000}';
  const authJson = '{"error":{"message":"not authenticated"}}';
  const script =
    process.platform === "win32"
      ? kind === "ok"
        ? `@echo off\r\necho ${okJson}\r\n`
        : `@echo off\r\necho ${authJson} 1>&2\r\nexit /b 1\r\n`
      : kind === "ok"
        ? `#!/bin/sh\nprintf '%s\\n' '${okJson}'\n`
        : `#!/bin/sh\nprintf '%s\\n' '${authJson}' >&2\nexit 1\n`;
  writeFileSync(path, script, "utf8");
  if (process.platform !== "win32") chmodSync(path, 0o755);
  return path;
}

function htmlFetch(counter?: { calls: number }): typeof fetch {
  return (async () => {
    if (counter) counter.calls++;
    return new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
}

async function withEnv<T>(kind: "ok" | "no-auth", fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ALIBABA_TOKEN_PLAN_BL_BIN;
  process.env.ALIBABA_TOKEN_PLAN_BL_BIN = fakeBl(kind);
  try {
    return await fn();
  } finally {
    restoreEnv("ALIBABA_TOKEN_PLAN_BL_BIN", prev);
  }
}

async function withFetch<T>(mock: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const prev = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

interface Harness {
  handlers: {
    status(input: unknown): Promise<any>;
    refresh(input: unknown): Promise<any>;
    activity(input: unknown): Promise<any>;
    login(input: unknown): Promise<any>;
    loginCancel(input: unknown): Promise<any>;
    logout(input: unknown): Promise<any>;
  };
  events: { name: string; data: any }[];
  hook: ((event: any) => void) | null;
  cleanup: () => Promise<void>;
}

async function setup(options: Record<string, unknown> = {}): Promise<Harness> {
  let handlers: Harness["handlers"] | null = null;
  const events: { name: string; data: any }[] = [];
  let hook: ((event: any) => void) | null = null;
  const ctx = {
    location: { directory: join(workDir, "location") },
    options: { monthlyCredits: 80_000, quotaBackend: "bl", ...options },
    rpc: {
      register: async (_definition: unknown, implementation: Harness["handlers"]) => {
        handlers = implementation;
        return {
          events: {
            emit: async (name: string, data: any) => {
              events.push({ name, data });
            },
          },
          dispose: async () => {},
        };
      },
    },
    session: {
      hook: async (name: string, callback: (event: any) => void) => {
        if (name === "http.response") hook = callback;
        return { dispose: async () => {} };
      },
    },
  };
  const cleanup = await (plugin as any).setup(ctx);
  assert.ok(handlers, "plugin must register RPC handlers");
  return { handlers, events, hook, cleanup: async () => await cleanup?.() };
}

after(() => {
  restoreEnv("ALIBABA_TOKEN_PLAN_BL_BIN", previous.bl);
  restoreEnv("ALIBABA_TOKEN_PLAN_DEBUG_LOG", previous.debug);
  globalThis.fetch = previous.fetch;
  rmSync(workDir, { recursive: true, force: true });
});

test("refresh loads quota and discounts, and keeps previous values visible while refreshing", async () => {
  await withEnv("ok", () =>
    withFetch(htmlFetch(), async () => {
      const h = await setup();
      try {
        const first = await h.handlers.refresh({});
        assert.equal(first.state, "ok");
        assert.ok(Math.abs(first.usedFraction - 0.0342) < 1e-9);
        assert.equal(first.usedCredits, 2736);
        assert.equal(first.monthlyCredits, 80_000);
        assert.equal(first.resetMs, 1800460800000);
        assert.equal(first.refreshing, false);
        assert.equal(first.discountsError, "");
        assert.equal(first.discounts.length, 2);
        assert.deepEqual(first.promos.map((p: any) => p.promo), ["night", "off-peak"]);
        assert.ok(first.fetchedAtMs > 0);

        const pending = h.handlers.refresh({});
        const mid = await h.handlers.status({});
        assert.equal(mid.refreshing, true);
        assert.equal(mid.state, "ok");
        assert.equal(mid.fetchedAtMs, first.fetchedAtMs);
        assert.equal(mid.usedCredits, first.usedCredits);
        assert.equal(mid.promos.length, 2);

        const second = await pending;
        assert.equal(second.refreshing, false);
        assert.equal(second.state, "ok");
        assert.ok(second.fetchedAtMs >= first.fetchedAtMs);

        assert.ok(h.events.length >= 4, "should emit initial, start/finish refresh events");
        assert.ok(h.events.some((e) => e.name === "updated" && e.data.refreshing === true));
        assert.ok(h.events.some((e) => e.name === "updated" && e.data.refreshing === false && e.data.state === "ok"));
        assert.ok(
          h.events.some((e) => e.data.refreshing === true && e.data.state === "ok" && e.data.fetchedAtMs === first.fetchedAtMs),
          "start-of-refresh event must carry the previous values",
        );
      } finally {
        await h.cleanup();
      }
    }),
  );
});

test("activity loads data initially, then does not query while the cache is fresh", async () => {
  await withEnv("ok", async () => {
    const counter = { calls: 0 };
    await withFetch(htmlFetch(counter), async () => {
      const h = await setup();
      try {
        const ack = await h.handlers.activity({});
        assert.deepEqual(ack, { ok: true });

        let loaded: any;
        await waitFor(async () => {
          loaded = await h.handlers.status({});
          return loaded.state === "ok" && loaded.discounts.length === 2;
        });
        assert.equal(counter.calls, 1);
        assert.equal(loaded.refreshing, false);

        await h.handlers.activity({});
        await sleep(150);
        const again = await h.handlers.status({});
        assert.equal(again.fetchedAtMs, loaded.fetchedAtMs);
        assert.equal(counter.calls, 1);
      } finally {
        await h.cleanup();
      }
    });
  });
});

test("http.response hook uses a trailing debounce and resets on every response", async () => {
  await withEnv("ok", () =>
    withFetch(htmlFetch(), async () => {
      const h = await setup({ responseDebounceSeconds: 0.25 });
      try {
        const first = await h.handlers.refresh({});
        assert.equal(first.state, "ok");
        assert.equal(typeof h.hook, "function");

        h.hook!({ kind: "primary" });
        await sleep(130);
        h.hook!({ kind: "primary" }); // resets the 250 ms timer; the first one would fire at 250 ms
        await sleep(170); // t=300 ms: passed the first deadline, before the reset deadline (380 ms)

        const beforeSecondDeadline = await h.handlers.status({});
        assert.equal(beforeSecondDeadline.fetchedAtMs, first.fetchedAtMs);
        const log = readFileSync(debugFile, "utf8");
        assert.equal((log.match(/"quotaDue":true,"discountsDue":false/g) ?? []).length, 0);

        await waitFor(async () => {
          const s = await h.handlers.status({});
          return s.fetchedAtMs > first.fetchedAtMs && s.refreshing === false;
        });
        const after = await h.handlers.status({});
        assert.equal(after.state, "ok");
        assert.equal(after.discounts.length, 2);
        assert.ok(h.events.some((e) => e.data.refreshing === true && e.data.state === "ok"));
        assert.ok(h.events.some((e) => e.data.refreshing === false && e.data.fetchedAtMs === after.fetchedAtMs));
      } finally {
        await h.cleanup();
      }
    }),
  );
});

test("missing authentication fails closed: state no-auth and no discounts", async () => {
  await withEnv("no-auth", () =>
    withFetch(htmlFetch(), async () => {
      const h = await setup();
      try {
        const s = await h.handlers.refresh({});
        assert.equal(s.state, "no-auth");
        assert.match(s.message, /authenticated/i);
        assert.equal(s.discounts.length, 0);
        assert.equal(s.promos.length, 0);
        assert.equal(s.discountsError, "quota unavailable");
      } finally {
        await h.cleanup();
      }
    }),
  );
});

test("login RPC starts a pending OAuth flow and can be cancelled", async () => {
  const bailianDir = mkdtempSync(join(tmpdir(), "atp-bailian-empty-"));
  const prevBailianDir = process.env.BAILIAN_CONFIG_DIR;
  process.env.BAILIAN_CONFIG_DIR = bailianDir;
  let h: Harness | null = null;
  try {
    h = await setup({ quotaBackend: "bl" });
    const started = await h.handlers.login({ openBrowser: false });
    assert.equal(started.state, "pending");
    assert.match(started.authUrl, /^https:\/\/signin\.alibabacloud\.com\/oauth2\/v1\/auth\?/);
    assert.match(started.authUrl, /client_id=4102369295402391842/);
    assert.match(started.authUrl, /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Foauth%2Fcallback/);
    assert.ok(started.expiresAtMs > Date.now());
    assert.ok(
      h.events.some(
        (e) => e.name === "login" && e.data.state === "pending" && e.data.authUrl === started.authUrl,
      ),
    );

    const pendingAgain = await h.handlers.login({ openBrowser: false });
    assert.equal(pendingAgain.state, "pending");
    assert.equal(pendingAgain.authUrl, started.authUrl);

    const cancelled = await h.handlers.loginCancel({});
    assert.deepEqual(cancelled, { ok: true });
    assert.ok(
      h.events.some(
        (e) => e.name === "login" && e.data.state === "error" && /cancelled/.test(e.data.message),
      ),
    );
    assert.deepEqual(await h.handlers.loginCancel({}), { ok: false });
  } finally {
    if (h) await h.cleanup();
    if (prevBailianDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
    else process.env.BAILIAN_CONFIG_DIR = prevBailianDir;
    rmSync(bailianDir, { recursive: true, force: true });
  }
});

test("logout RPC clears auth state and refreshes quota to no-auth", async () => {
  const bailianDir = mkdtempSync(join(tmpdir(), "atp-bailian-empty-"));
  const prevBailianDir = process.env.BAILIAN_CONFIG_DIR;
  process.env.BAILIAN_CONFIG_DIR = bailianDir;
  try {
    await withEnv("no-auth", async () => {
      const h = await setup({ quotaBackend: "bl" });
      try {
        const result = await h.handlers.logout({});
        assert.equal(result.ok, true);
        assert.equal(result.message, "already signed out");
        const s = await h.handlers.status({});
        assert.equal(s.state, "no-auth");
        assert.equal(s.discounts.length, 0);
        assert.ok(
          h.events.some(
            (e) => e.name === "updated" && e.data.state === "no-auth" && e.data.message === "not authenticated",
          ),
        );
      } finally {
        await h.cleanup();
      }
    });
  } finally {
    if (prevBailianDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
    else process.env.BAILIAN_CONFIG_DIR = prevBailianDir;
    rmSync(bailianDir, { recursive: true, force: true });
  }
});

test("a failing discount page keeps quota ok but marks discounts unavailable", async () => {
  await withEnv("ok", async () => {
    const failFetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    await withFetch(failFetch, async () => {
      const h = await setup();
      try {
        const s = await h.handlers.refresh({});
        assert.equal(s.state, "ok");
        assert.ok(Math.abs(s.usedFraction - 0.0342) < 1e-9);
        assert.match(s.discountsError, /HTTP 500/);
        assert.equal(s.discounts.length, 0);
        assert.equal(s.promos.length, 0);
        assert.equal(s.refreshing, false);
      } finally {
        await h.cleanup();
      }
    });
  });
});
