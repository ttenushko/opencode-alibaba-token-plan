import assert from "node:assert/strict";
import { test } from "node:test";
import * as realCore from "bailian-cli-core";
import { buildLoginProfile, logoutAliyun, startOAuthLogin, type LoginCore } from "../src/core/login.ts";

function makeFakeCore(options: { exchangeError?: Error; exchangeDelayMs?: number } = {}) {
  const calls: {
    exchangeCode: any[][];
    exchangeSts: any[][];
    generateToken: any[];
    validate: any[][];
    login: any[][];
    logout: string[];
  } = {
    exchangeCode: [],
    exchangeSts: [],
    generateToken: [],
    validate: [],
    login: [],
    logout: [],
  };

  const fake = {
    ALIYUN_CLI_CLIENT_ID: "domestic-client",
    INTL_ALIYUN_CLI_CLIENT_ID: "intl-client",
    ALIYUN_CLI_SCOPE: "openid /internal/bailian/cli",
    ALIYUN_OAUTH_BASE_URL: "https://oauth.domestic.example",
    INTL_ALIYUN_OAUTH_BASE_URL: "https://oauth.intl.example",
    ALIYUN_AUTHORIZATION_URL: "https://signin.domestic.example/auth",
    INTL_ALIYUN_AUTHORIZATION_URL: "https://signin.intl.example/auth",
    defaultConsoleRegion(site: string) {
      return site === "international" ? "ap-southeast-1" : "cn-beijing";
    },
    resolveModelStudioHost(region: string) {
      return `modelstudio.${region}.example`;
    },
    resolveConsoleGatewayOrigin(region: string, site: string) {
      return `https://${site}.${region}.gateway.example`;
    },
    createOAuthProofKey() {
      return { state: "state-1", verifier: "verifier-1", challenge: "challenge-1" };
    },
    aliyunAuthorizationUrl(profile: any, redirectUri: string, proof: any) {
      const url = new URL(profile.authorization_url);
      url.searchParams.set("client_id", profile.client_id);
      url.searchParams.set("scope", profile.scope);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", proof.state);
      url.searchParams.set("code_challenge", proof.challenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("response_type", "code");
      return url.toString();
    },
    parseAliyunCallback(url: URL, state: string) {
      if (url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== state) {
        throw new Error("invalid state");
      }
      if (url.searchParams.has("error")) {
        throw new Error(
          url.searchParams.get("error_description") || url.searchParams.get("error") || "denied",
        );
      }
      const code = url.searchParams.get("code");
      if (!code) throw new Error("missing code");
      return code;
    },
    normalizeOAuthUrl(value: string, originOnly?: boolean) {
      const url = new URL(value);
      return originOnly ? url.origin : url.toString();
    },
    async exchangeAliyunCode(...args: any[]) {
      calls.exchangeCode.push(args);
      if (options.exchangeDelayMs) await new Promise((resolve) => setTimeout(resolve, options.exchangeDelayMs));
      if (options.exchangeError) throw options.exchangeError;
      return {
        accessToken: "access-1",
        refreshToken: "refresh-1",
        accessTokenExpiresAt: 2_000_000_000_000,
      };
    },
    async exchangeAliyunSts(...args: any[]) {
      calls.exchangeSts.push(args);
      return {
        accessKeyId: "ak-1",
        accessKeySecret: "sk-1",
        securityToken: "sts-1",
        expiresAt: 2_000_100_000_000,
      };
    },
    async generateCLIAccessToken(opts: any) {
      calls.generateToken.push(opts);
      return { cliAccessToken: "console-token-1" };
    },
    async validateConsoleAccessToken(...args: any[]) {
      calls.validate.push(args);
      return "account-1";
    },
    consoleCredentialKey(target: any) {
      return JSON.stringify([target.region, target.site, null, target.gateway ?? null]);
    },
    buildSources(flags: any) {
      return { flags, env: {}, file: {}, configPath: "/tmp/fake-bailian/config.json" };
    },
    buildSettings() {
      return {
        timeout: 20,
        telemetry: true,
        consoleSite: undefined,
        consoleRegion: undefined,
      };
    },
    makeAuthStore() {
      return {
        async loginAliyun(...args: any[]) {
          calls.login.push(args);
        },
        async logout(scope: string) {
          calls.logout.push(scope);
          return scope === "aliyun";
        },
      };
    },
  };

  return { core: fake as unknown as LoginCore, calls };
}

test("buildLoginProfile uses the same OAuth app and endpoints as Bailian CLI", () => {
  const intl = buildLoginProfile(realCore, "international");
  assert.equal(intl.client_id, "4102369295402391842");
  assert.equal(intl.scope, "openid /internal/bailian/cli");
  assert.equal(intl.authorization_url, "https://signin.alibabacloud.com/oauth2/v1/auth");
  assert.equal(intl.oauth_base_url, "https://oauth.alibabacloud.com");
  assert.equal(intl.modelstudio_host, "modelstudio.ap-southeast-1.aliyuncs.com");
  assert.equal(intl.console_gateway, "https://bailian-singapore-cs.alibabacloud.com");
  assert.equal(intl.console_region, "ap-southeast-1");
  assert.equal(intl.console_site, "international");

  const domestic = buildLoginProfile(realCore, "domestic");
  assert.equal(domestic.client_id, "4001958595402383681");
  assert.equal(domestic.authorization_url, "https://signin.aliyun.com/oauth2/v1/auth");
  assert.equal(domestic.oauth_base_url, "https://oauth.aliyun.com");
  assert.equal(domestic.console_region, "cn-beijing");
  assert.equal(domestic.console_gateway, "https://bailian-cs.console.aliyun.com");
  assert.equal(domestic.console_site, "domestic");
});

test("OAuth login accepts the callback, exchanges credentials, and saves the session", async () => {
  const { core, calls } = makeFakeCore();
  const flow = await startOAuthLogin({
    consoleSite: "international",
    core,
    t: (key) => key,
    timeoutMs: 5000,
  });
  const authUrl = new URL(flow.authUrl);
  assert.equal(`${authUrl.origin}${authUrl.pathname}`, "https://signin.intl.example/auth");
  assert.equal(authUrl.searchParams.get("client_id"), "intl-client");
  assert.equal(authUrl.searchParams.get("state"), "state-1");
  assert.equal(authUrl.searchParams.get("code_challenge"), "challenge-1");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  const redirectUri = authUrl.searchParams.get("redirect_uri")!;
  assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
  assert.ok(flow.expiresAtMs > Date.now());

  // A callback with an invalid state must not consume the pending flow.
  const bad = await fetch(`${redirectUri}?code=evil&state=wrong`);
  assert.equal(bad.status, 400);
  await bad.text();

  const good = await fetch(`${redirectUri}?code=test-code&state=state-1`);
  assert.equal(good.status, 200);
  const html = await good.text();
  assert.match(html, /login\.callback_ok_title/);
  assert.match(html, /login\.callback_ok_body/);

  assert.deepEqual(await flow.completion, { ok: true, message: "" });

  assert.equal(calls.exchangeCode.length, 1);
  assert.equal(calls.exchangeCode[0]![1], "test-code");
  assert.equal(calls.exchangeCode[0]![2], "verifier-1");
  assert.equal(calls.exchangeCode[0]![3], redirectUri);
  assert.equal(calls.exchangeSts.length, 1);
  assert.equal(calls.exchangeSts[0]![1], "access-1");

  assert.equal(calls.generateToken.length, 1);
  const tokenOpts = calls.generateToken[0]!;
  assert.equal(tokenOpts.baseUrl, "https://modelstudio.ap-southeast-1.example");
  assert.equal(tokenOpts.modelStudioHost, "modelstudio.ap-southeast-1.example");
  assert.equal(tokenOpts.settings.consoleSite, "international");
  assert.equal(tokenOpts.settings.consoleRegion, "ap-southeast-1");
  assert.equal(tokenOpts.accessKeyId, "ak-1");

  assert.equal(calls.validate.length, 1);
  assert.equal(calls.validate[0]![0].token, "console-token-1");
  assert.equal(calls.validate[0]![0].region, "ap-southeast-1");
  assert.equal(calls.validate[0]![0].site, "international");

  assert.equal(calls.login.length, 1);
  const [profile, session, accountUid] = calls.login[0]!;
  assert.equal(accountUid, "account-1");
  assert.equal(profile.client_id, "intl-client");
  assert.equal(profile.console_site, "international");
  assert.equal(profile.access_token_expires_at, 2_000_000_000_000);
  assert.equal(profile.sts_expires_at, 2_000_100_000_000);
  assert.equal(session.accessToken, "access-1");
  assert.equal(session.refreshToken, "refresh-1");
  assert.equal(session.sts.accessKeyId, "ak-1");
  const consoleKey = JSON.stringify([
    "ap-southeast-1",
    "international",
    null,
    "https://international.ap-southeast-1.gateway.example",
  ]);
  assert.equal(session.consoleTokens[consoleKey].token, "console-token-1");
});

test("OAuth login reports an authorization denial", async () => {
  const { core, calls } = makeFakeCore();
  const flow = await startOAuthLogin({ consoleSite: "international", core, timeoutMs: 5000 });
  const redirectUri = new URL(flow.authUrl).searchParams.get("redirect_uri")!;
  const denied = await fetch(`${redirectUri}?error=access_denied&error_description=User+denied&state=state-1`);
  assert.equal(denied.status, 400);
  assert.match(await denied.text(), /login\.callback_error_title/);
  const outcome = await flow.completion;
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /User denied/);
  assert.equal(calls.exchangeCode.length, 0);
  assert.equal(calls.login.length, 0);
});

test("OAuth login can be cancelled and times out", async () => {
  const { core } = makeFakeCore();
  const cancelled = await startOAuthLogin({ consoleSite: "international", core, timeoutMs: 5000 });
  cancelled.cancel();
  assert.deepEqual(await cancelled.completion, { ok: false, message: "sign-in was cancelled" });

  const timedOut = await startOAuthLogin({ consoleSite: "international", core, timeoutMs: 30 });
  const outcome = await timedOut.completion;
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /timed out/);
});

test("OAuth login surfaces token exchange errors without saving", async () => {
  const { core, calls } = makeFakeCore({ exchangeError: new Error("token endpoint exploded") });
  const flow = await startOAuthLogin({ consoleSite: "international", core, timeoutMs: 5000 });
  const redirectUri = new URL(flow.authUrl).searchParams.get("redirect_uri")!;
  const response = await fetch(`${redirectUri}?code=test-code&state=state-1`);
  await response.text();
  const outcome = await flow.completion;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.message, "token endpoint exploded");
  assert.equal(calls.login.length, 0);
});

test("logoutAliyun clears OAuth and legacy console tokens without touching API keys", async () => {
  const { core, calls } = makeFakeCore();
  const outcome = await logoutAliyun({ consoleSite: "international", core });
  assert.deepEqual(outcome, { ok: true, message: "" });
  assert.deepEqual(calls.logout, ["aliyun", "console"]);
});

test("logoutAliyun reports when there was nothing to sign out of", async () => {
  const { core } = makeFakeCore();
  const original = (core as any).makeAuthStore;
  (core as any).makeAuthStore = () => ({
    async logout() {
      return false;
    },
  });
  try {
    const outcome = await logoutAliyun({ consoleSite: "international", core });
    assert.deepEqual(outcome, { ok: true, message: "already signed out" });
  } finally {
    (core as any).makeAuthStore = original;
  }
});

test("OAuth login rejects unsupported console sites", async () => {
  const { core } = makeFakeCore();
  await assert.rejects(
    () => startOAuthLogin({ consoleSite: "moon", core }),
    /invalid console site/,
  );
});
