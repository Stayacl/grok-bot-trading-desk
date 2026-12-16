# Strategy

The desk was paying more in fees than it made. Closed trades were a 44% hit rate with losers larger than winners, an average hold of about 12 minutes, and eight time-stops that were just the clock running out. The same handful of symbols were bought again after a short cooldown. A merely clean coin could score 100 and pass the gate. This note is the rule set the bot now trades, and the replay that checked it.

## Expectancy

A system is worth running only when the average trade, after costs, is positive.

`E = W × avgWin − L × avgLoss`

Van Tharp’s form of the same idea is the mean R-multiple: each trade’s profit divided by the cash that was at risk when the stop was set. R is that initial risk. A stop-out is −1R. Expectancy is the average R across the sample. He treats 30 trades as a minimum and 100–200 as a real picture. A 40% win rate with +2R winners and −1R losers is positive. A 44% win rate with losers bigger than winners is not, which is what the live book was doing.

Sources: [A short lesson on R and R-multiples](https://vantharp.com/wp-content/uploads/2018/06/A_Short_Lesson_on_R_and_R-multiple.pdf), [Tharp Think](https://vantharpinstitute.com/tharp-think-trading-concepts/).

The stop sits under the fill, never under the mid, and at least twice the round trip away, so the entry spread is not a stop-out. The position is sized so an exit at that stop, after fees and impact on both sides, loses the risk budget. A quote that gaps through the stop fills at the quote, and the log records the gap. A 5-minute wick larger than the stop skips the entry. Open positions are priced on their own pair about every four seconds, ahead of the wider scan. The entry rule that follows: the planned reward is a +1.5R partial, then a trail. That +1.5R distance, not the last hour’s price change, is the expected move. It has to clear twice the round-trip cost (pool fee both ways plus about 20 bps). A 3× test against the last hour was rejecting names whose planned target was already several times the fee. A score of 80 is a full 1% risk. A score of 70–79 is a probe at 0.25%, tagged in the log, so the paper book can measure that band. RISK-SOFT halves either size. A rug veto is never a probe. SOL, stables, and liquid-staking tokens are not candidates.

## Size

Risk a fixed fraction of equity, not a fixed pile of dollars.

`size = (equity × risk%) / stop distance`

The stop is set first, from volatility, and the size falls out of it. Default risk is 1% of equity. The position is also capped at 5% of equity, so a very tight stop cannot become a huge coin bet. Open risk across all coins (portfolio heat) is capped at 6% of equity. Memecoins move together with SOL, so five “different” coins are not five independent bets.

Kelly’s fraction `f* = W − (1 − W) / payoff` is the growth-optimal bet if the edge is known exactly. It is not. Ed Thorp’s note on fractional Kelly is that half Kelly cuts the chance of a deep drawdown sharply when the edge is overestimated. The bot therefore never risks more than half-Kelly, and it does not consult Kelly at all until 30 closed trades exist under this rule set. Until then the size is the flat 1%. A negative Kelly on the old trades is not allowed to shut the new system off.

Sources: [Thorp, The Kelly Criterion](https://gwern.net/doc/statistics/decision/2006-thorp.pdf), [ATR sizing](https://www.t7wealth.com/risk-management-and-position-sizing).

## When the market is off

New buys are allowed only when SOL’s last hour is up, or the six-hour change is up and the hour is not already down more than 1%. That is the regime switch (`RISK-ON` / `RISK-OFF`). A down SOL tape pauses entries. It does not force-exit coins already held.

A day that loses 3% of starting equity pauses new entries until the next UTC day.

## Exits

The stop is two times the 14-bar ATR (5-minute bars), clamped between 3% and 18%. If candles are missing, the configured stop percent is used (the strategy pass sets that to 6%).

- Stop-out: about −1R after fees.
- Sell half at +1.5R. There is no second profit target.
- On that fill the stop on the remainder moves to break-even, the price where the net P&L is zero after the round trip. The trail can only sit above that.
- Nothing closes because a timer expired. A trade that is still open stays open until the stop or the trail.

## Entries

Flow points are no longer large enough, by themselves, to drag a quiet coin over the line. The score tops out at 84, and the buy line is 80, so the coin needs a clean deployer, locked liquidity, spread-out holders, and volume that confirms the move. An m5 jump above 18%, or an hour where sells outrun buys, fails the flow check.

On top of the score:

- SOL regime must be risk-on.
- The recent move must be at least 3× the round trip (pool fee both ways plus the slippage budget).
- After a losing exit, that mint is blocked for 24 hours.
- A buy also needs at least $40k of liquidity, an hourly tape with at least 20 trades on both sides, and no 5-minute bar in the last hour whose range is more than 75% of the stop. If impact at the full planned size is above 1.5%, the pool is skipped. Between 0.6% and 1.5% the size is cut until impact is 0.6%. A cut that lands under $25 is skipped: that is about the point where a +1.5R target on a 6% stop is only a couple of dollars, smaller than the noise in a paper fill. A quote that gaps through the stop still fills at that quote.
- At most two buys of the same mint on the same UTC day, and only buys taken after this rule set went live. Yesterday’s fills do not use up today’s entries.
- Heat and the daily loss limit can veto the order even when the score passes.

The scan rotates through more GeckoTerminal new-pool pages and the existing DexScreener sources, one source per tick, so the book is not stuck rebuying the same eight names. RugCheck still blocks mint authority, freeze authority, unlocked liquidity, and crowded holders. Those checks are facts about accounts. They do not prove what the deployer will do next ([filter limits](https://www.solanasniperbot.info/filters/)).

What production Solana bots actually filter, from public writeups: revoked mint and freeze, LP that cannot be pulled, top-holder caps, enough depth that one wallet cannot empty the pool, and a refusal to buy the first print of a brand-new launch. Blind sniping is described as negative expectancy. See [DEV Community, safety filters](https://dev.to/fxmbrand/building-a-memecoin-sniper-bot-on-solana-with-python-2ccl), [Parasol on why launch snipers lose](https://parasol.so/blog/pumpfun-trading-bot-automation), and [RugLens’s Solana weights](https://github.com/flint-research/RugLens/tree/main). Wallet-flow and honeypot simulation need an RPC this paper bot does not have, so they are not invented here. RugCheck’s report is the stand-in.

## Reset

The first boot of strategy version 3 closes open paper positions, sets cash and starting equity back to $10,000, stamps `reset_at`, and raises the liquidity floor to $40k. It runs once. Settings still include `reset_book`, default off, for a later manual reset from Réglages. Performance figures after `reset_at` ignore the earlier trades.

## Replay

`npx tsx scripts/backtest.ts` pulls recent Solana pools from GeckoTerminal, takes 5-minute candles, and replays the old rules and these rules on the same bars with the same 0.6% per-side cost. The cut is chronological: the first 60% of bar timestamps are the train window, the last 40% are the test window. Parameters were not refit on the train window. Rug and holder checks are not in the candles, so both sides are too willing to buy unsafe coins. The comparison is about timing, costs, and payoff, not about safety.

A later pass checked whether a quieter SOL tape and slightly weaker entries would produce more trades without giving the edge away. Same 19-pool candle set, no time exits, parameters not refit. “Current” still refuses every entry unless SOL is above its short average. “Wider” blocks only when the SOL hour is under −3%, halves size otherwise, and lets a slightly weaker bar through as a stand-in for buying a score of 70. Trades per day are not a live forecast: the test slice is only part of a day, and the sim can enter many pools on the same bar.

| window | rules | trades | trades/day | win rate | profit factor | max DD | return | exits |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| train | hard regime | 29 | 14.6 | 37.9% | 0.57 | 6.5% | −4.0% | stop 19, partial 5, trail 5 |
| train | soft regime, weaker bars | 47 | 23.7 | 51.1% | 0.56 | 3.5% | −3.1% | stop 23, partial 12, trail 12 |
| test | hard regime | 24 | 69 | 66.7% | 1.53 | 1.9% | +1.8% | partial 8, trail 8, stop 8 |
| test | soft regime, weaker bars | 26 | 75 | 38.5% | 0.42 | 4.5% | −3.3% | stop 16, partial 5, trail 5 |

More trades did not help. The train window is still a loss either way. The test window goes from a small gain to a loss, and the profit factor falls from 1.53 to 0.42, because the extra entries are mostly stop-outs. A score of 70 is therefore not a buy. What did change in production is the universe and the hard off-switch: a flat SOL hour no longer blocks an 80, it only halves size, and a block requires an hourly SOL drop of 3% or more.

The same 19-pool test slice, still with fills near the stop rather than through it, is too small to price gap slippage. Refusing pools under $40k and any of the last 12 five-minute bars whose range exceeds 75% of the stop, and blocking a mint for 24h after a loss, cuts that slice from 26 trades (profit factor 0.42, −3.3%) to 4 trades (profit factor 1.52, +0.3%). Raising the floor to $60k and the range cap to 60% of the stop leaves one losing trade. Four trades are not a proof. They are why the live rule is the $40k / 75% version and not the tighter one. The candle sim still cannot see a 14% gap through a stop.

Live source counts, not this replay, are why the age window moved. On 14 Dec 2026, DexScreener’s latest profiles were mostly under an hour old (14 of 19 under 1h, median 0.7h) and almost all under $2k of liquidity. GeckoTerminal trending pools were liquid (20 of 20 at or above $20k) but old (11 of 20 older than 7 days, median about 47 days). The scan kept the deepest pools first, so a full pass could be 36 names and 0 inside 1 hour–7 days. The window is now 30 minutes to 14 days and $20k, which is where TWO-like names and the liquid half of that trending page actually sit. Timestamps below 1e12 are treated as seconds. A missing creation time no longer overwrites a known one.

The comparison that matches the clock removal uses the same 19-pool sample. “Current” still force-closes a position that is below the entry after 45 minutes. “No timer” never does.

| window | rules | trades | win rate | profit factor | max DD | return | exits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| train | current, 45m exit | 29 | 37.9% | 0.61 | 5.9% | −3.4% | stop 17, partial 5, trail 5, time 2 |
| train | no timer + break-even | 29 | 37.9% | 0.57 | 6.5% | −4.0% | stop 19, partial 5, trail 5 |
| test | current, 45m exit | 22 | 54.5% | 1.65 | 1.8% | +1.6% | partial 6, trail 6, time 7, stop 3 |
| test | no timer + break-even | 24 | 66.7% | 1.53 | 1.9% | +1.8% | partial 8, trail 8, stop 8 |

Dropping the clock did not create an edge. On the train window the book loses a bit more, because a trade that used to die small at 45 minutes can now run into the full stop (average loss rises). On the test window return is slightly higher and seven time exits disappear, but profit factor falls from 1.65 to 1.53 and the sample is still under 30 closes. Break-even did not show up as its own bucket: after +1.5R the trail already sits above the entry, so the remainder left by the trail. The floor is still in the live code for the case where the trail would be below the entry. Neither window is large enough to claim the live book will make money.
