export type Locale = "en" | "ru";
export type Translate = (key: string, args?: Record<string, string | number>) => string;

const EN: Record<string, string> = {
  "app.title": "Token Plan",
  "state.loading": "loading…",
  "state.not_signed_in": "not signed in",
  "state.login_hint": "Sign in to Alibaba Cloud to load quota.",
  "login.callback_ok_title": "Alibaba Cloud sign-in complete",
  "login.callback_ok_body": "Authorization received. You can close this page and return to OpenCode.",
  "login.callback_error_title": "Alibaba Cloud sign-in failed",
  "login.callback_error_body": "Return to OpenCode and try signing in again.",
  "tui.login_command": "Alibaba Token Plan: Sign in",
  "tui.login_hint": "sign in: command palette → Alibaba Token Plan: Sign in",
  "tui.login_pending": "waiting for browser sign-in…",
  "tui.login_failed": "sign-in failed: {{message}}",
  "tui.logout_command": "Alibaba Token Plan: Sign out",
  "tui.logout_confirm": "Sign out of Alibaba Cloud? Quota will be unavailable until you sign in again.",
  "tui.logout_failed": "sign-out failed: {{message}}",
  "tui.signed_out": "Signed out of Alibaba Cloud.",
  "action.sign_out": "Sign out",
  "action.cancel": "Cancel",
  "state.unavailable": "unavailable",
  "state.no_details": "no details",
  "health.ok": "ok",
  "health.high": "high",
  "health.near": "near limit",
  "promo.night": "night",
  "promo.off-peak": "off-peak",
  "discounts.on": "ON",
  "discounts.off": "OFF",
  "tui.used": "used",
  "tui.resets": "resets {{time}}",
  "tui.discounts_error": "discounts: {{error}}",
  "tui.discounts_none": "discounts: none",
  "tui.until": "until {{time}}",
  "tui.in": "from {{time}}",
  "weekday.0": "Sun",
  "weekday.1": "Mon",
  "weekday.2": "Tue",
  "weekday.3": "Wed",
  "weekday.4": "Thu",
  "weekday.5": "Fri",
  "weekday.6": "Sat",
  "tui.sign_in_short": "Token: sign in",
  "tui.unavailable_short": "Token: unavailable",
  "tui.in_short": "in {{left}}",
  "duration.dh": "{{d}}d {{h}}h",
  "duration.hm": "{{h}}h {{m}}m",
  "duration.ms": "{{m}}m {{s}}s",
  "duration.s": "{{s}}s",
};

const RU: Record<string, string> = {
  "app.title": "Token Plan",
  "state.loading": "загрузка…",
  "state.not_signed_in": "нет входа",
  "state.login_hint": "Войдите в Alibaba Cloud, чтобы загрузить квоту.",
  "login.callback_ok_title": "Вход в Alibaba Cloud выполнен",
  "login.callback_ok_body": "Авторизация получена. Можете закрыть эту страницу и вернуться в OpenCode.",
  "login.callback_error_title": "Не удалось войти в Alibaba Cloud",
  "login.callback_error_body": "Вернитесь в OpenCode и попробуйте войти снова.",
  "tui.login_command": "Alibaba Token Plan: Войти",
  "tui.login_hint": "вход: палитра команд → Alibaba Token Plan: Войти",
  "tui.login_pending": "ожидание входа в браузере…",
  "tui.login_failed": "не удалось войти: {{message}}",
  "tui.logout_command": "Alibaba Token Plan: Выйти",
  "tui.logout_confirm": "Выйти из Alibaba Cloud? Квота будет недоступна до повторного входа.",
  "tui.logout_failed": "не удалось выйти: {{message}}",
  "tui.signed_out": "Выход из Alibaba Cloud выполнен.",
  "action.sign_out": "Выйти",
  "action.cancel": "Отмена",
  "state.unavailable": "недоступно",
  "state.no_details": "нет подробностей",
  "health.ok": "норма",
  "health.high": "высокий расход",
  "health.near": "почти лимит",
  "promo.night": "ночной",
  "promo.off-peak": "вне пика",
  "discounts.on": "ON",
  "discounts.off": "OFF",
  "tui.used": "использовано",
  "tui.resets": "сброс {{time}}",
  "tui.discounts_error": "скидки: {{error}}",
  "tui.discounts_none": "скидки: нет",
  "tui.until": "до {{time}}",
  "tui.in": "с {{time}}",
  "weekday.0": "вс",
  "weekday.1": "пн",
  "weekday.2": "вт",
  "weekday.3": "ср",
  "weekday.4": "чт",
  "weekday.5": "пт",
  "weekday.6": "сб",
  "tui.sign_in_short": "Токен: войти",
  "tui.unavailable_short": "Токен: недоступен",
  "tui.in_short": "через {{left}}",
  "duration.dh": "{{d}}д {{h}}ч",
  "duration.hm": "{{h}}ч {{m}}м",
  "duration.ms": "{{m}}м {{s}}с",
  "duration.s": "{{s}}с",
};

export function resolveLocale(explicit?: unknown): Locale {
  const raw =
    (typeof explicit === "string" && explicit.trim()) ||
    process.env.ALIBABA_TOKEN_PLAN_LOCALE?.trim() ||
    process.env.LC_ALL?.trim() ||
    process.env.LANG?.trim() ||
    "";
  return raw.toLowerCase().startsWith("ru") ? "ru" : "en";
}

export function makeTranslate(locale: Locale): Translate {
  const primary = locale === "ru" ? RU : EN;
  return (key, args) => {
    let text = primary[key] ?? EN[key] ?? key;
    if (args) {
      for (const [name, value] of Object.entries(args)) {
        text = text.replaceAll(`{{${name}}}`, String(value));
      }
    }
    return text;
  };
}
