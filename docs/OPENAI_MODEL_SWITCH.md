# Move off the old OpenAI models: by 12 January 2027

Every Marshmallow AI feature uses `gpt-4o-mini`. **All of them stop on 14 January 2027 if this is not done.** Status: not started.

| Model in use                     | Shuts down      | Move to      |
| -------------------------------- | --------------- | ------------ |
| `gpt-4o-mini`                    | 14 January 2027 | `gpt-6-luna` |
| `gpt-4.1`, `gpt-4.1-mini`        | 14 January 2027 | `gpt-6-luna` |
| `gpt-5.4-nano`                   | 1 April 2027    | `gpt-6-luna` |
| `gpt-5.4-mini`                   | No date yet     | Keep for now |

Source: https://developers.openai.com/api/docs/deprecations (read 2 January 2027; check it again before the switch).

**Deadline:** be live on `gpt-6-luna` by 12 January 2027. After 14 January the old models refuse every request.

### Request settings that must change too

- Set `reasoning_effort` yourself. Luna reasons at `medium` by default, and reasoning counts towards the answer limit, so a small limit can cut the answer off. Start with `none`; try `low` if quality drops.
- Use `max_completion_tokens` instead of `max_tokens`, and check that `temperature` is accepted.
- Compare old and new answers on the same real past cases before the switch. This is only possible while the old models still answer. Luna's quality on our data is not tested yet. If it is worse, try `gpt-5.6-luna`.

### Free daily tokens

From 2 January 2027 the OpenAI organization shares inputs and outputs with OpenAI in return for free tokens: 2.5 million a day for the small models, 250,000 for the large ones, shared by both CRMs. The data can be used for training and includes customer chats, names, addresses and call transcripts. `gpt-6-luna` is not on the free list. To stop: OpenAI > Data controls > Sharing > "Share inputs and outputs with OpenAI" > Disabled. This only stops new sharing.

### What to change here

All in `supabase/functions`:

- `_shared/`: `customer-mood.ts`, `job-start.ts`, `schedule-confirmation.ts`, `technician-delay.ts`, `urgent-status-handler.ts`, `processor-board-handler.ts` (paused), `copilot-provider.ts` (paused)
- `check-urgent-lead`, `lead-tech-status`, `suggest-cancellation-reason`, `technician-chat-assessment`
- Smallest answer limits, so the first to break: urgent status (20 tokens) and cancellation reason (80).
- Copilot is the only feature without the AI usage log; add it.
- `src/lib/urgent-verification.ts` and the help pages also name `gpt-4o-mini`; update the text.

Redeploy every changed function, then check `public.ai_usage_daily` the next day: no `gpt-4o-mini` rows and no new failed calls.
