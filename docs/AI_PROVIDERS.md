# AI provider switch — ShweShop AI

One env switch chooses the model provider for chat replies and slip vision.
Rules/templates always run first (greetings, matched product price/stock,
matched township delivery, opening hours when `SHOP_HOURS_MM` is set), so
common questions cost nothing. Only ambiguous chat reaches a model, every
AI reply is logged to `ai_usage_events` (provider, model, input/output
tokens, estimated `cost_mmk`, `source` = ai/rule/slip_vision), and a
per-shop daily cap stops AI replies for the day (holding template instead).
AI is never unlimited.

## Configure (server env only — never NEXT_PUBLIC_, never in the UI)

| Provider | Env | Default model | Notes |
|---|---|---|---|
| `AI_PROVIDER=gemini` (default) | `GEMINI_API_KEY`, `GEMINI_MODEL` | `gemini-2.5-flash` | Existing integration. Try Flash-Lite model id here for the cost test. |
| `AI_PROVIDER=qwen` | `QWEN_API_KEY` (or `DASHSCOPE_API_KEY`), `QWEN_MODEL`, `QWEN_BASE_URL` | `qwen-flash` | Alibaba DashScope OpenAI-compatible endpoint, default Singapore/intl: `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`. |
| `AI_PROVIDER=openai` | `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL` | `gpt-5-luna` | **Verify the exact Luna model id in your OpenAI account** and set `OPENAI_MODEL`; the default is Bo's plan name, not a verified catalogue id. |

Unconfigured or failing provider = automatic fallback to the rule engine /
manual slip entry. Nothing breaks.

## Daily cap

`shops.ai_daily_reply_cap` per shop, else `AI_DAILY_CAP_DEFAULT` (default
100). Cap counts today's `source='ai'` events (UTC day). At cap, customers
get a polite Burmese holding reply and the conversation is flagged unread
for staff. Set cap 0 to disable AI replies for a shop entirely.

## Cost logging

Tokens always logged. `cost_mmk` is estimated only when
`AI_COST_INPUT_USD_PER_1M`, `AI_COST_OUTPUT_USD_PER_1M` and `USD_MMK_RATE`
are set (per selected provider — update when switching). Unset = 0; we do
not hard-code provider prices that go stale.

## Picking the provider (Bo's test)

Run the same Burmese chat set on qwen-flash (Singapore) vs Gemini
Flash-Lite vs GPT Luna/Haiku, then compare from `ai_usage_events`:
cost per correct order, not cost per reply. Switch by env only; no code
change, no redeploy of data.
