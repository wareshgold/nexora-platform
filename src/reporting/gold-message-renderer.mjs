import {
  renderPersianGoldInitialSignal,
  renderPersianGoldLifecycleUpdate,
  renderPersianGoldDailyPublicReport,
  renderPersianGoldDailyVipReport,
  renderPersianGoldWeeklyPublicReport,
  renderPersianGoldWeeklyVipReport,
} from "./persian-gold-message-renderer.mjs";
import {
  renderEnglishGoldInitialSignal,
  renderEnglishGoldLifecycleUpdate,
  renderEnglishGoldDailyPublicReport,
  renderEnglishGoldDailyVipReport,
  renderEnglishGoldWeeklyPublicReport,
  renderEnglishGoldWeeklyVipReport,
} from "./english-gold-message-renderer.mjs";

const RENDERERS = Object.freeze({
  fa: Object.freeze({
    initialSignal: renderPersianGoldInitialSignal,
    lifecycleUpdate: renderPersianGoldLifecycleUpdate,
    dailyPublicReport: renderPersianGoldDailyPublicReport,
    dailyVipReport: renderPersianGoldDailyVipReport,
    weeklyPublicReport: renderPersianGoldWeeklyPublicReport,
    weeklyVipReport: renderPersianGoldWeeklyVipReport,
  }),
  en: Object.freeze({
    initialSignal: renderEnglishGoldInitialSignal,
    lifecycleUpdate: renderEnglishGoldLifecycleUpdate,
    dailyPublicReport: renderEnglishGoldDailyPublicReport,
    dailyVipReport: renderEnglishGoldDailyVipReport,
    weeklyPublicReport: renderEnglishGoldWeeklyPublicReport,
    weeklyVipReport: renderEnglishGoldWeeklyVipReport,
  }),
});

/**
 * Select a presentation renderer only. This function does not choose a channel,
 * authorize publication, calculate values, enqueue, or send Telegram messages.
 */
export function renderGoldMessage({ locale, messageType, viewModel } = {}) {
  if (locale !== "fa" && locale !== "en") {
    throw new TypeError("unsupported_gold_message_locale");
  }
  if (!viewModel || typeof viewModel !== "object" || Array.isArray(viewModel)) {
    throw new TypeError("invalid_gold_message_view_model");
  }
  if (!Object.hasOwn(RENDERERS[locale], messageType)) {
    throw new TypeError("unsupported_gold_message_type");
  }
  const renderer = RENDERERS[locale][messageType];
  if (typeof renderer !== "function") {
    throw new TypeError("unsupported_gold_message_type");
  }
  return renderer(viewModel);
}
