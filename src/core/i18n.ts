export type Locale = "en" | "ru";
export type Translate = (key: string, args?: Record<string, string | number>) => string;

const EN: Record<string, string> = {
  "app.title": "Token Plan",
  "state.loading": "loading…",
  "state.not_signed_in": "not signed in",
  "state.login_hint": "run: bl auth login --console",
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
  "state.login_hint": "выполните: bl auth login --console",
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
