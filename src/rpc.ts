import { Rpc } from "@opencode/plugin/rpc";

const windowSchema = {
  type: "object",
  properties: {
    days: { type: "array", items: { type: "integer" } },
    startMin: { type: "number" },
    endMin: { type: "number" },
  },
  required: ["days", "startMin", "endMin"],
  additionalProperties: false,
} as const;

const scheduleSchema = {
  type: "object",
  properties: {
    utcOffsetMin: { type: "number" },
    holidayAware: { type: "boolean" },
    windows: { type: "array", items: windowSchema },
  },
  required: ["utcOffsetMin", "holidayAware", "windows"],
  additionalProperties: false,
} as const;

const discountSchema = {
  type: "object",
  properties: {
    promo: { type: "string" },
    percent: { type: "number" },
    models: { type: "array", items: { type: "string" } },
    window: { type: "string" },
    schedule: scheduleSchema,
  },
  required: ["promo", "percent", "models", "window", "schedule"],
  additionalProperties: false,
} as const;

const promoStateSchema = {
  type: "object",
  properties: {
    promo: { type: "string" },
    percent: { type: "number" },
    models: { type: "array", items: { type: "string" } },
    active: { type: "boolean" },
    nextChangeAtMs: { type: "number" },
  },
  required: ["promo", "percent", "models", "active", "nextChangeAtMs"],
  additionalProperties: false,
} as const;

export const statusSchema = {
  type: "object",
  properties: {
    state: { type: "string", enum: ["ok", "no-auth", "unavailable"] },
    message: { type: "string" },
    usedFraction: { type: "number" },
    resetMs: { type: "number" },
    monthlyCredits: { type: "number" },
    usedCredits: { type: "number" },
    remainingCredits: { type: "number" },
    fetchedAtMs: { type: "number" },
    refreshing: { type: "boolean" },
    discounts: { type: "array", items: discountSchema },
    discountsError: { type: "string" },
    promos: { type: "array", items: promoStateSchema },
  },
  required: [
    "state",
    "message",
    "usedFraction",
    "resetMs",
    "monthlyCredits",
    "usedCredits",
    "remainingCredits",
    "fetchedAtMs",
    "refreshing",
    "discounts",
    "discountsError",
    "promos",
  ],
  additionalProperties: false,
} as const;

export const TokenPlanRpc = Rpc.define({
  id: "alibaba-token-plan",
  methods: {
    status: {
      input: { type: "object", additionalProperties: false },
      output: statusSchema,
    },
    refresh: {
      input: { type: "object", additionalProperties: false },
      output: statusSchema,
    },
    activity: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {
    updated: { schema: statusSchema },
  },
});
