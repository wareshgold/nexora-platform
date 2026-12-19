/**
 * Scheduled public-channel content campaign for member growth.
 *
 * Posts one short value post (FA and EN) every other day to the public
 * channels. Each post ends with the Stars subscription link. Every post is
 * sent once per channel; the table `public_content_posts` records it.
 */
const TEHRAN_OFFSET_MS = (3 * 60 + 30) * 60 * 1000;
const LINKS = Object.freeze({
  PUBLIC_FA: Object.freeze({ env: "TELEGRAM_PUBLIC_FA_CHAT_ID", vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
  PUBLIC_EN: Object.freeze({ env: "TELEGRAM_PUBLIC_EN_CHAT_ID", vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
});
const TABLE_SQL = `CREATE TABLE IF NOT EXISTS public_content_posts (
  campaign_id TEXT NOT NULL,
  channel_key TEXT NOT NULL,
  message_id TEXT NOT NULL,
  posted_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, channel_key)
)`;

function fa(lines, link) {
  return [...lines, "", "🔗 عضویت VIP: " + link.vip, "📢 کانال عمومی: " + link.channel].join("\n");
}
function en(lines, link) {
  return [...lines, "", "🔗 Join VIP: " + link.vip, "📢 Public channel: " + link.channel].join("\n");
}

export const PUBLIC_CONTENT_CAMPAIGN = Object.freeze([
  Object.freeze({
    id: "transparent-results", date: "2026-12-19", hour: 12,
    fa: fa([
      "🔍 نتیجه هر سیگنال را خودتان ببینید",
      "━━━━━━━━━━━━━━",
      "در NEXORA نتیجه هر سیگنال به‌صورت ریپلای زیر همان سیگنال ثبت می‌شود؛ بدون حذف و بدون ادعا.",
      "📊 گزارش روزانه، هفتگی و ماهانه هم پین می‌شود.",
      "نمونه واقعی ۱۶ تا ۱۸ دسامبر:",
      "✅ 54 معامله بسته‌شده",
      "🥇 TP1: 4  |  🥈 TP2: 1  |  🛡️ ریسک‌فری: 35  |  🛑 حد ضرر: 14",
      "💰 سود خالص با لات 0.01: +22.85 دلار",
      "━━━━━━━━━━━━━━",
      "⚡️ سیگنال لحظه‌ای طلا در VIP",
      "⚠️ ریسک معاملات بر عهده خودتان است.",
    ], { vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
    en: en([
      "🔍 See every signal result for yourself",
      "━━━━━━━━━━━━━━",
      "At NEXORA the result of every signal is posted as a reply under that signal; nothing is hidden and nothing is claimed.",
      "📊 Daily, weekly and monthly reports are pinned too.",
      "Real sample, 16-18 December:",
      "✅ 54 closed trades",
      "🥇 TP1: 4  |  🥈 TP2: 1  |  🛡️ Risk free: 35  |  🛑 Stop loss: 14",
      "💰 Net profit with 0.01 lot: +$22.85",
      "━━━━━━━━━━━━━━",
      "⚡️ Real-time gold signals inside VIP",
      "⚠️ Trading risk is your own responsibility.",
    ], { vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
  }),

  Object.freeze({
    id: "risk-management", date: "2026-12-21", hour: 13,
    fa: fa([
      "🛡️ راز بقا در معامله طلا: مدیریت ریسک",
      "━━━━━━━━━━━━━━",
      "📌 حد ضرر را قبل از ورود مشخص کن، نه بعد از ضرر.",
      "📌 با لات کوچک شروع کن تا یک معامله بد، حساب را نبرد.",
      "📌 به‌جای دنبال‌کردن سود بزرگ، اول از سرمایه محافظت کن.",
      "📌 نتیجه یک معامله مهم نیست؛ نتیجه ۵۰ معامله مهم است.",
      "━━━━━━━━━━━━━━",
      "📡 سیگنال لحظه‌ای طلا و ثبت شفاف نتیجه‌ها در VIP",
      "⚠️ ریسک معاملات بر عهده خودتان است.",
    ], { vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
    en: en([
      "🛡️ The survival rule in gold trading: risk management",
      "━━━━━━━━━━━━━━",
      "📌 Set your stop loss before entry, not after a loss.",
      "📌 Start with a small lot so one bad trade cannot wipe your account.",
      "📌 Protect your capital first instead of chasing big profit.",
      "📌 One trade does not matter; the result of 50 trades does.",
      "━━━━━━━━━━━━━━",
      "📡 Real-time gold signals and transparent results inside VIP",
      "⚠️ Trading risk is your own responsibility.",
    ], { vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
  }),

  Object.freeze({
    id: "public-vs-vip", date: "2026-12-23", hour: 13,
    fa: fa([
      "📡 کانال عمومی و VIP چه تفاوتی دارند؟",
      "━━━━━━━━━━━━━━",
      "📢 کانال عمومی:",
      "• گزارش‌های واقعی روزانه، هفتگی و ماهانه",
      "• اعلام نتایج بدون ادعا",
      "━━━━━━━━━━━━━━",
      "💎 VIP:",
      "⚡️ سیگنال لحظه‌ای طلا (XAUUSD)",
      "🎯 نتیجه هر سیگنال به‌صورت ریپلای",
      "📈 گزارش‌های کامل عملکرد",
      "━━━━━━━━━━━━━━",
      "💎 اشتراک ماهانه: 1000 Stars (حدود ۱۳ دلار)",
      "⚠️ ریسک معاملات بر عهده خودتان است.",
    ], { vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
    en: en([
      "📡 What is the difference between the public channel and VIP?",
      "━━━━━━━━━━━━━━",
      "📢 Public channel:",
      "• Real daily, weekly and monthly reports",
      "• Honest results, no hype",
      "━━━━━━━━━━━━━━",
      "💎 VIP:",
      "⚡️ Real-time gold (XAUUSD) signals",
      "🎯 Every signal result posted as a reply",
      "📈 Full performance reports",
      "━━━━━━━━━━━━━━",
      "💎 Monthly plan: 1000 Stars (about $13)",
      "⚠️ Trading risk is your own responsibility.",
    ], { vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
  }),

  Object.freeze({
    id: "trailing-stop", date: "2026-12-25", hour: 13,
    fa: fa([
      "📈 تریلینگ استاپ چیست؟",
      "━━━━━━━━━━━━━━",
      "تریلینگ استاپ حد ضرر را همراه قیمت جابه‌جا می‌کند تا سود قفل شود.",
      "🎯 اگر قیمت به سمت سود برود، حد ضرر هم بالا می‌آید.",
      "🛡️ اگر قیمت برگردد، معامله در نقطه سربه‌سر یا سود بسته می‌شود.",
      "⚠️ تریلینگ تضمین سود نیست؛ فقط ریسک را مدیریت می‌کند.",
      "━━━━━━━━━━━━━━",
      "📡 اجرای تریلینگ روی سیگنال‌های VIP",
    ], { vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
    en: en([
      "📈 What is a trailing stop?",
      "━━━━━━━━━━━━━━",
      "A trailing stop moves the stop loss with the price to lock in profit.",
      "🎯 As the price moves in your favor, the stop loss moves too.",
      "🛡️ If the price turns back, the trade closes at break-even or better.",
      "⚠️ A trailing stop does not guarantee profit; it only manages risk.",
      "━━━━━━━━━━━━━━",
      "📡 Trailing management on VIP signals",
    ], { vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
  }),

  Object.freeze({
    id: "pre-trade-checklist", date: "2026-12-27", hour: 13,
    fa: fa([
      "✅ چک‌لیست قبل از هر معامله طلا",
      "━━━━━━━━━━━━━━",
      "۱. جهت روند را مشخص کن (خرید یا فروش).",
      "۲. نقطه ورود، حد ضرر و هدف را از قبل بنویس.",
      "۳. حجم معامله را طوری انتخاب کن که ضرر ممکن قابل تحمل باشد.",
      "۴. بعد از ورود، احساسات را از تصمیم جدا کن.",
      "۵. نتیجه هر معامله را ثبت کن تا الگوها را ببینی.",
      "━━━━━━━━━━━━━━",
      "📊 ثبت شفاف نتایج در کانال NEXORA",
      "⚠️ این محتوا آموزش عمومی است، توصیه سرمایه‌گذاری نیست.",
    ], { vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
    en: en([
      "✅ Checklist before every gold trade",
      "━━━━━━━━━━━━━━",
      "1. Define the trend direction (buy or sell).",
      "2. Write the entry, stop loss and target before you enter.",
      "3. Choose a lot size so the possible loss is acceptable.",
      "4. Keep emotions out of the decision after entry.",
      "5. Record every result so you can see your patterns.",
      "━━━━━━━━━━━━━━",
      "📊 Transparent results at NEXORA",
      "⚠️ This is general education, not investment advice.",
    ], { vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
  }),

  Object.freeze({
    id: "how-to-join", date: "2026-12-29", hour: 13,
    fa: fa([
      "🚀 چطور عضو VIP شویم؟",
      "━━━━━━━━━━━━━━",
      "۱. روی لینک زیر بزن.",
      "۲. 1000 Stars برای ۳۰ روز پرداخت کن.",
      "۳. تلگرام خودکار عضویتت را فعال می‌کند.",
      "۴. اگر ماه بعد پرداخت نکنی، عضویت خودکار قطع می‌شود.",
      "━━━━━━━━━━━━━━",
      "💎 پرداخت فقط با Telegram Stars، بدون احراز هویت دستی",
      "⚠️ ریسک معاملات بر عهده خودتان است.",
    ], { vip: "https://t.me/+f31O2yA4R8AxMzBk", channel: "@nexora_fa_official" }),
    en: en([
      "🚀 How to join VIP?",
      "━━━━━━━━━━━━━━",
      "1. Tap the link below.",
      "2. Pay 1000 Stars for 30 days.",
      "3. Telegram activates your membership automatically.",
      "4. If you do not renew next month, access ends automatically.",
      "━━━━━━━━━━━━━━",
      "💎 Pay with Telegram Stars only, no manual approval",
      "⚠️ Trading risk is your own responsibility.",
    ], { vip: "https://t.me/+qABbLxNDqUsyZDE0", channel: "@nexora_en_official" }),
  }),

]);

function tehranParts(now) {
  const shifted = new Date(now.getTime() + TEHRAN_OFFSET_MS);
  return { date: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() };
}

async function sendMessage(fetchImpl, token, chatId, text) {
  if (typeof token !== "string" || !token) return { ok: false, error: "TELEGRAM_BOT_TOKEN_MISSING" };
  try {
    const res = await fetchImpl("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) return { ok: false, error: json?.description ?? ("HTTP_" + res.status) };
    return { ok: true, messageId: String(json.result.message_id) };
  } catch (error) {
    return { ok: false, error: error?.message ?? "FETCH_FAILED" };
  }
}

/** Post today's campaign item (if any) to both public channels, once each. */
export async function runScheduledPublicContent(env, options = {}) {
  if (!env?.DB) return Object.freeze({ status: "DATABASE_NOT_CONFIGURED" });
  const now = options.now ? new Date(options.now) : new Date();
  const parts = tehranParts(now);
  const due = PUBLIC_CONTENT_CAMPAIGN.filter((item) => item.date === parts.date && item.hour === parts.hour);
  if (due.length === 0) return Object.freeze({ status: "NOT_DUE" });
  await env.DB.prepare(TABLE_SQL).run();
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const posted = [];
  const errors = [];
  for (const item of due) {
    for (const channelKey of ["PUBLIC_FA", "PUBLIC_EN"]) {
      const link = LINKS[channelKey];
      const already = await env.DB.prepare(
        "SELECT message_id FROM public_content_posts WHERE campaign_id=? AND channel_key=?",
      ).bind(item.id, channelKey).first();
      if (already) continue;
      const chatId = env[link.env];
      if (!chatId) {
        errors.push({ campaignId: item.id, channelKey, error: "CHAT_ID_MISSING" });
        continue;
      }
      const text = channelKey === "PUBLIC_FA" ? item.fa : item.en;
      const sent = await sendMessage(fetchImpl, env.TELEGRAM_BOT_TOKEN, chatId, text);
      if (!sent.ok) {
        errors.push({ campaignId: item.id, channelKey, error: sent.error });
        continue;
      }
      await env.DB.prepare(
        "INSERT OR REPLACE INTO public_content_posts (campaign_id, channel_key, message_id, posted_at) VALUES (?,?,?,?)",
      ).bind(item.id, channelKey, sent.messageId, now.toISOString()).run();
      posted.push(Object.freeze({
        campaignId: item.id, channelKey, messageId: sent.messageId,
        sentAt: now.toISOString(),
      }));
    }
  }
  return Object.freeze({
    status: "DONE", date: parts.date, hour: parts.hour,
    posted: Object.freeze(posted), errors: Object.freeze(errors),
  });
}
