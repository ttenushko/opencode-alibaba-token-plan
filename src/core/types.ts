export type TokenPlanState = "ok" | "no-auth" | "unavailable";

export interface ScheduleWindow {
  /** 0 = Sunday, 6 = Saturday */
  days: number[];
  /** Minutes from local midnight, inclusive. */
  startMin: number;
  /** Minutes from local midnight, exclusive. */
  endMin: number;
}

export interface DiscountSchedule {
  /** Offset from UTC in minutes, e.g. 480 for UTC+8. */
  utcOffsetMin: number;
  /** When true, Chinese public holidays are active all day (off-peak rule). */
  holidayAware: boolean;
  windows: ScheduleWindow[];
}

export interface DiscountPromo {
  promo: string;
  percent: number;
  models: string[];
  window: string;
  schedule: DiscountSchedule;
}

/** Precomputed ON/OFF state for clients that cannot run the holiday calendar (GUI). */
export interface PromoState {
  promo: string;
  percent: number;
  models: string[];
  active: boolean;
  nextChangeAtMs: number;
}

export interface TokenPlanStatus {
  state: TokenPlanState;
  message: string;
  /** Fraction of the monthly plan quota already used (0..1). */
  usedFraction: number;
  /** Reset time of the current monthly quota window, epoch milliseconds. */
  resetMs: number;
  monthlyCredits: number;
  usedCredits: number;
  remainingCredits: number;
  fetchedAtMs: number;
  /** True while a quota/discount refresh is in flight; previous values stay visible. */
  refreshing: boolean;
  discounts: DiscountPromo[];
  discountsError: string;
  promos: PromoState[];
}
