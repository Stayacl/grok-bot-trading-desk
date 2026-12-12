# Strategy

The desk was paying more in fees than it made. Closed trades were a 44% hit rate with losers larger than winners, an average hold of about 12 minutes, and eight time-stops that were just the clock running out. The same handful of symbols were bought again after a short cooldown. A merely clean coin could score 100 and pass the gate. This note is the rule set the bot now trades, and the replay that checked it.

## Expectancy

A system is worth running only when the average trade, after costs, is positive.

`E = W × avgWin − L × avgLoss`

Van Tharp’s form of the same idea is the mean R-multiple: each trade’s profit divided by the cash that was at risk when the stop was set. R is that initial risk. A stop-out is −1R. Expectancy is the average R across the sample. He treats 30 trades as a minimum and 100–200 as a real picture. A 40% win rate with +2R winners and −1R losers is positive. A 44% win rate with losers bigger than winners is not, which is what the live book was doing.

Sources: [A short lesson on R and R-multiples](https://vantharp.com/wp-content/uploads/2018/06/A_Short_Lesson_on_R_and_R-multiple.pdf), [Tharp Think](https://vantharpinstitute.com/tharp-think-trading-concepts/).

The entry rule that follows: the planned reward must be at least 2R (partial at +1.5R, the rest aimed at +2R and then trailed). The expected move also has to clear three times the round-trip cost, or the trade is skipped. Costs were the whole loss on the live book.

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
- Sell half at +1.5R.
- The remainder is trailed by 1R from the peak, so a winner is not cut at a fixed percent.
- The 15-minute time stop is gone. If the trade is still below the entry after 45 minutes, it is closed as “no progress”. A trade that is ahead of the entry is left alone.

## Entries

Flow points are no longer large enough, by themselves, to drag a quiet coin over the line. The score tops out at 84, and the buy line is 80, so the coin needs a clean deployer, locked liquidity, spread-out holders, and volume that confirms the move. An m5 jump above 18%, or an hour where sells outrun buys, fails the flow check.

On top of the score:

- SOL regime must be risk-on.
- The recent move must be at least 3× the round trip (pool fee both ways plus the slippage budget).
- After a losing exit, that mint is blocked for 6 hours.
- At most two buys of the same mint in 24 hours (the first entry, plus one re-entry).
- Heat and the daily loss limit can veto the order even when the score passes.

The scan rotates through more GeckoTerminal new-pool pages and the existing DexScreener sources, one source per tick, so the book is not stuck rebuying the same eight names. RugCheck still blocks mint authority, freeze authority, unlocked liquidity, and crowded holders. Those checks are facts about accounts. They do not prove what the deployer will do next ([filter limits](https://www.solanasniperbot.info/filters/)).

What production Solana bots actually filter, from public writeups: revoked mint and freeze, LP that cannot be pulled, top-holder caps, enough depth that one wallet cannot empty the pool, and a refusal to buy the first print of a brand-new launch. Blind sniping is described as negative expectancy. See [DEV Community, safety filters](https://dev.to/fxmbrand/building-a-memecoin-sniper-bot-on-solana-with-python-2ccl), [Parasol on why launch snipers lose](https://parasol.so/blog/pumpfun-trading-bot-automation), and [RugLens’s Solana weights](https://github.com/flint-research/RugLens/tree/main). Wallet-flow and honeypot simulation need an RPC this paper bot does not have, so they are not invented here. RugCheck’s report is the stand-in.

## Reset

Nothing in this change rewrites cash or open positions. `book_version` stays where it is. Settings include `reset_book`, default off. Turning it on in Réglages closes open paper positions, sets cash and starting equity back to $10,000, stamps `reset_at`, and sets `book_version` to 3. Performance figures after that stamp ignore the earlier trades.

## Replay

`npx tsx scripts/backtest.ts` pulls recent Solana pools from GeckoTerminal, takes 5-minute candles, and replays the old rules and these rules on the same bars with the same 0.6% per-side cost. The cut is chronological: the first 60% of bar timestamps are the train window, the last 40% are the test window. Parameters were not refit on the train window. Rug and holder checks are not in the candles, so both sides are too willing to buy unsafe coins. The comparison is about timing, costs, and payoff, not about safety.

GeckoTerminal rate-limited the candle pulls, so the sample is 19 Solana pools with at least $20k of liquidity and 40 or more 5-minute bars, not the 100–300 that was asked for. The window is about two days. The first 60% of bar times is train. The last 40% is test. Nothing was refit.

| window | rules | trades | win rate | avg win | avg loss | payoff | E $ | E R | profit factor | max DD | return |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| train | old | 158 | 13.3% | $24.65 | $6.51 | 3.79 | −$2.37 | −0.16R | 0.58 | 7.8% | −3.7% |
| train | new | 29 | 37.9% | $49.41 | $49.19 | 1.00 | −$11.79 | −0.04R | 0.61 | 5.9% | −3.4% |
| test | old | 116 | 11.2% | $16.45 | $6.25 | 2.63 | −$3.70 | −0.27R | 0.33 | 4.7% | −4.3% |
| test | new | 22 | 54.5% | $33.84 | $24.61 | 1.38 | +$7.27 | +0.45R | 1.65 | 1.8% | +1.6% |

The old rules lose on both windows. They trade constantly and the winners do not pay for the losers once the 0.6% per side is taken. The new rules also lose on the train window. On the test window they are positive, with a payoff above 1 and a profit factor of 1.65, but that is 22 closes. Tharp’s own floor for reading expectancy is 30 trades, and a two-day, 19-pool candle set does not include rugs. The test result is encouraging and it is not evidence the live book will make money. The train loss is why size stays at 1% of equity.
