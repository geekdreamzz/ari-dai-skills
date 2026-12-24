---
name: weekly-sky
description: Use whenever someone mentions horoscopes, astrology, zodiac signs, birth or natal charts, rising signs, planetary transits, synastry, tarot or oracle cards, spreads, card designs, or Weekly Sky, including quick questions and work in other formats.
---

# Weekly Sky

Use this skill on a topic mention without requiring a special command or workspace. Keep the person's actual goal. If they ask for a definition, answer it. If they ask for a newsletter, use this skill alongside the newsletter workflow. A product named Gemini, a friend named Leo, a bank card or a sales chart alone gives no astrology context.

Start with `get_weekly_sky_guide` on Dataspheres MCP or `GET /api/v2/weekly-sky/guide`. Choose the applicable `topic` and optional `format`. Pass only those labels. Keep private questions, birth details and chart images out of searches and shared job prompts. Ask one short question only when the next decision needs it.

- **horoscope** covers forecasts, signs and transits. Get the sign and period only if needed. For a dated week use `plan_weekly_sky` with format `reading` and its Monday as YYYY-MM-DD. Anchor the interpretation to the returned sky events. Use the person's time zone when explaining timing.
- **birth-chart** covers natal charts, ascendants and compatibility. Start with the chart or placements already supplied. Ask privately for missing birth information only for a requested calculation. Use verified placements. Leave the rising sign and houses open when time or place is unknown. Never invent degrees.
- **tarot** covers spreads, named cards and deck artwork. For a draw call `draw_tarot_reading` once and keep its drawKey and style for follow-ups. Use the supplied cards for an existing spread. For a redesign browse `get_weekly_sky_assets` first and preserve the draw. Explain possibilities without promising outcomes.
- **astrology** covers other questions and mixed requests. Answer the actual question. Add a draw only when asked. Offer the existing host, voice and art or the person's own preset for a creation.

For example, for “Turn this week's Virgo horoscope into my newsletter,” get the horoscope guide with format `newsletter`, check the week's events, then show the subject and draft. Keep it a draft until the person approves recipients and delivery. For a requested video, preview the individual prompts with `plan_weekly_sky`. Confirm cost, visibility and destination before `stage_compute_graph`, track the returned id with `get_weekly_sky_run`, and revise only the selected items. Use the workspace database ID from `list_dataspheres` for presets and plans. Save settings with `save_weekly_sky_preset` only after approval and a revision check.

If disconnected, offer to reconnect Dataspheres MCP in the app's developer settings. Never claim a live draw, calculation, save or job took place without its result.
