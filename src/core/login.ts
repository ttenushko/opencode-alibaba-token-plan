import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type {
  AliyunOAuthProfile,
  AliyunOAuthSession,
  Settings,
} from "bailian-cli-core";
import { CORE_IDENTITY } from "./bailian-core.ts";
import type { Translate } from "./i18n.ts";

type CoreModule = typeof import("bailian-cli-core");

/** Subset of `bailian-cli-core` used by the in-process OAuth login. */
export type LoginCore = Pick<
  CoreModule,
  | "ALIYUN_CLI_CLIENT_ID"
  | "INTL_ALIYUN_CLI_CLIENT_ID"
  | "ALIYUN_CLI_SCOPE"
  | "ALIYUN_OAUTH_BASE_URL"
  | "INTL_ALIYUN_OAUTH_BASE_URL"
  | "ALIYUN_AUTHORIZATION_URL"
  | "INTL_ALIYUN_AUTHORIZATION_URL"
  | "defaultConsoleRegion"
  | "resolveModelStudioHost"
  | "resolveConsoleGatewayOrigin"
  | "createOAuthProofKey"
  | "aliyunAuthorizationUrl"
  | "parseAliyunCallback"
  | "exchangeAliyunCode"
  | "exchangeAliyunSts"
  | "generateCLIAccessToken"
  | "validateConsoleAccessToken"
  | "consoleCredentialKey"
  | "normalizeOAuthUrl"
  | "buildSources"
  | "buildSettings"
  | "makeAuthStore"
>;

export type LoginSite = "domestic" | "international";

export interface LoginOutcome {
  ok: boolean;
  message: string;
}

export interface LoginFlow {
  authUrl: string;
  expiresAtMs: number;
  cancel(): void;
  completion: Promise<LoginOutcome>;
}

export interface StartLoginOptions {
  consoleSite: string;
  t?: Translate;
  core?: LoginCore;
  timeoutMs?: number;
}

const CALLBACK_PATH = "/oauth/callback";
const DEFAULT_LOGIN_TIMEOUT_MS = 15 * 60 * 1000;
const LOGIN_REQUEST_TIMEOUT_SECONDS = 20;

function parseLoginSite(raw: string): LoginSite {
  if (raw === "international" || raw === "domestic") return raw;
  throw new Error(`invalid console site "${raw}"`);
}

/** Build the OAuth application profile the same way `bl auth login` does. */
export function buildLoginProfile(
  core: LoginCore,
  site: LoginSite,
): Omit<AliyunOAuthProfile, "session_ref"> {
  const international = site === "international";
  const region = core.defaultConsoleRegion(site);
  const modelStudioHost = core.resolveModelStudioHost(region);
  if (!modelStudioHost) throw new Error(`unsupported console region "${region}"`);
  return {
    client_id: international ? core.INTL_ALIYUN_CLI_CLIENT_ID : core.ALIYUN_CLI_CLIENT_ID,
    scope: core.ALIYUN_CLI_SCOPE,
    authorization_url: international ? core.INTL_ALIYUN_AUTHORIZATION_URL : core.ALIYUN_AUTHORIZATION_URL,
    oauth_base_url: international ? core.INTL_ALIYUN_OAUTH_BASE_URL : core.ALIYUN_OAUTH_BASE_URL,
    modelstudio_host: modelStudioHost,
    console_gateway: core.resolveConsoleGatewayOrigin(region, site),
    console_region: region,
    console_site: site,
    console_enabled: true,
    openapi_enabled: true,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="font-family:system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;line-height:1.5;color:#1f2937">
<h1 style="font-size:1.25rem">${escapeHtml(title)}</h1>
<p>${escapeHtml(body)}</p>
</body>
</html>`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return String(error);
}

function openLoginBrowser(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (process.platform === "win32") {
      // Pass the URL through the environment so PowerShell needs no quoting of
      // query strings (&, %, etc.). `cmd /c start` proved unreliable when spawned
      // from the long-lived OpenCode server.
      const powershell = join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      execFile(
        powershell,
        ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:ALIBABA_TOKEN_PLAN_LOGIN_URL"],
        { env: { ...process.env, ALIBABA_TOKEN_PLAN_LOGIN_URL: url }, windowsHide: true },
        () => {},
      );
    } else if (process.platform === "darwin") {
      execFile("open", [url], () => {});
    } else {
      execFile("xdg-open", [url], () => {});
    }
  } catch {
    // Best-effort: callers also return the auth URL so the UI can open/copy it.
  }
}

/** Open a login URL in the system browser (used by the TUI command). */
export function openLoginUrl(url: string): void {
  openLoginBrowser(url);
}

/**
 * Sign out of Alibaba Cloud: revoke/remove the OAuth session and clear the
 * legacy console token, leaving model API keys and OpenAPI credentials intact.
 */
export async function logoutAliyun(options: { consoleSite?: string; core?: LoginCore } = {}): Promise<LoginOutcome> {
  let core: LoginCore;
  try {
    core = options.core ?? (await import("bailian-cli-core"));
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
  try {
    const flags: { consoleSite?: LoginSite; timeout: number } = { timeout: LOGIN_REQUEST_TIMEOUT_SECONDS };
    if (options.consoleSite === "international" || options.consoleSite === "domestic") {
      flags.consoleSite = options.consoleSite;
    }
    const sources = core.buildSources(flags);
    const settings = core.buildSettings(sources);
    const store = core.makeAuthStore(sources, { identity: CORE_IDENTITY, timeout: settings.timeout });
    const changedOAuth = await store.logout("aliyun");
    const changedConsole = await store.logout("console");
    return { ok: true, message: changedOAuth || changedConsole ? "" : "already signed out" };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

/**
 * Start the Alibaba Cloud OAuth PKCE flow in-process: bind a random loopback
 * callback server, exchange the authorization code for tokens + STS, mint the
 * Console token and save everything into `~/.bailian` via `bailian-cli-core`.
 */
export async function startOAuthLogin(options: StartLoginOptions): Promise<LoginFlow> {
  const site = parseLoginSite(options.consoleSite);
  const core: LoginCore = options.core ?? (await import("bailian-cli-core"));
  const t: Translate = options.t ?? ((key) => key);
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const profile = buildLoginProfile(core, site);
  const sources = core.buildSources({ consoleSite: site, timeout: LOGIN_REQUEST_TIMEOUT_SECONDS });
  const settings = core.buildSettings(sources);
  const proof = core.createOAuthProofKey();

  let settleWait!: (result: { code?: string; error?: Error }) => void;
  const waitPromise = new Promise<{ code?: string; error?: Error }>((resolve) => {
    settleWait = resolve;
  });
  let waitSettled = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const finishWait = (result: { code?: string; error?: Error }) => {
    if (waitSettled) return;
    waitSettled = true;
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
    }
    settleWait(result);
  };

  const server: Server = createServer((request, response) => {
    const headers = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    };
    if (request.method !== "GET") {
      response.writeHead(405, { ...headers, Allow: "GET" });
      response.end(htmlPage("Method not allowed", "Only GET is allowed."));
      return;
    }
    let callback: URL;
    try {
      callback = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      response.writeHead(400, headers);
      response.end(htmlPage("Invalid callback", "The sign-in callback is malformed."));
      return;
    }
    if (callback.pathname !== CALLBACK_PATH) {
      response.writeHead(404, headers);
      response.end(htmlPage("Not found", "This is not the OAuth callback endpoint."));
      return;
    }
    if (waitSettled) {
      response.writeHead(409, headers);
      response.end(htmlPage("Sign-in is no longer waiting", "You can close this page."));
      return;
    }

    try {
      const code = core.parseAliyunCallback(callback, proof.state);
      const settle = () => finishWait({ code });
      response.once("finish", settle);
      response.once("close", settle);
      response.writeHead(200, headers);
      response.end(htmlPage(t("login.callback_ok_title"), t("login.callback_ok_body")));
    } catch (error) {
      const denied =
        callback.searchParams.getAll("state").length === 1 &&
        callback.searchParams.get("state") === proof.state &&
        callback.searchParams.has("error");
      response.writeHead(400, headers);
      if (denied) {
        const message =
          callback.searchParams.get("error_description") ||
          callback.searchParams.get("error") ||
          "Authorization was denied.";
        const settle = () => finishWait({ error: new Error(message) });
        response.once("finish", settle);
        response.once("close", settle);
        response.end(htmlPage(t("login.callback_error_title"), t("login.callback_error_body")));
      } else {
        // Invalid state/code must not consume the pending login.
        response.end(
          htmlPage(
            t("login.callback_error_title"),
            errorMessage(error) || t("login.callback_error_body"),
          ),
        );
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("failed to bind the OAuth callback server");
  }
  const redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`;
  const authUrl = core.normalizeOAuthUrl(core.aliyunAuthorizationUrl(profile, redirectUri, proof));
  const expiresAtMs = Date.now() + timeoutMs;
  const abortController = new AbortController();

  timeoutHandle = setTimeout(() => {
    finishWait({ error: new Error("sign-in timed out; try again") });
  }, timeoutMs);
  timeoutHandle.unref?.();

  const closeServer = () => {
    try {
      server.close();
    } catch {
      // ignore close errors
    }
    try {
      server.closeAllConnections?.();
    } catch {
      // not available in every runtime
    }
  };

  const completion: Promise<LoginOutcome> = (async () => {
    try {
      const result = await waitPromise;
      closeServer();
      if (result.error || !result.code) {
        return { ok: false, message: result.error ? errorMessage(result.error) : "sign-in was cancelled" };
      }

      const deps = {
        identity: CORE_IDENTITY,
        timeout: settings.timeout,
        signal: abortController.signal,
      };
      const tokens = await core.exchangeAliyunCode(profile, result.code, proof.verifier, redirectUri, deps);
      const sts = await core.exchangeAliyunSts(profile, tokens.accessToken, deps);
      const loginSettings: Settings = {
        ...settings,
        consoleRegion: profile.console_region,
        consoleSite: site,
        consoleSwitchAgent: undefined,
      };
      const baseUrl = core.normalizeOAuthUrl(`https://${profile.modelstudio_host}`, true);
      const { cliAccessToken } = await core.generateCLIAccessToken({
        identity: CORE_IDENTITY,
        settings: loginSettings,
        baseUrl,
        modelStudioHost: profile.modelstudio_host,
        accessKeyId: sts.accessKeyId,
        accessKeySecret: sts.accessKeySecret,
        securityToken: sts.securityToken,
        signal: abortController.signal,
      });
      const target = {
        region: profile.console_region,
        site,
        gateway: profile.console_gateway,
      };
      const accountUid = await core.validateConsoleAccessToken(
        { ...target, token: cliAccessToken },
        loginSettings,
        { identity: CORE_IDENTITY, signal: abortController.signal },
      );
      const session: AliyunOAuthSession = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        sts,
        consoleTokens: { [core.consoleCredentialKey(target)]: { token: cliAccessToken } },
      };
      const store = core.makeAuthStore(sources, {
        identity: CORE_IDENTITY,
        timeout: settings.timeout,
      });
      await store.loginAliyun(
        {
          ...profile,
          access_token_expires_at: tokens.accessTokenExpiresAt,
          sts_expires_at: sts.expiresAt,
        },
        session,
        settings.telemetry ? accountUid : undefined,
      );
      return { ok: true, message: "" };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      closeServer();
    }
  })();

  return {
    authUrl,
    expiresAtMs,
    cancel() {
      finishWait({ error: new Error("sign-in was cancelled") });
      abortController.abort();
      closeServer();
    },
    completion,
  };
}
