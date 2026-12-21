# Community guide

This guide explains how to use Metric Atlas and what each result means. Start with the [live site](https://metric-atlas-xyz.vercel.app/). No wallet connection or account is required.

## 1. Explore pools in Overview

Open **Overview** to see the indexed pool count and sums of available reported USD TVL, 24-hour volume, and swaps. These figures update after a successful API request; they are not independently audited totals.

The **All indexed pools** table loads every page returned by the public metadata endpoint and the separate excluded-pool list. Each row shows pair, chain, creation date, TVL, 24-hour volume, historical 7-day markout APR (when available), and status.

To find a pool:

1. Search by pair, token symbol, pool address, curator name, or admin address.
2. Filter by Ethereum, BNB Chain, or Robinhood Chain and by reported risk tier.
3. Sort by creation date, TVL, 24-hour volume, or 7-day markout APR.
4. Use **Next** and **Previous** to move through the 25-pool pages.
5. Select **Details** for metadata and the full API record, or **Watch** to send the pool to Sentinel.

**Removed from Metric Pools** means the pool appears in Metric's separate excluded-pool response. It means removal from the public pool listing; it does **not** imply the smart contract was deleted. If a pool is absent from both API responses, its listing status is unconfirmed.

Metric's green, yellow, and red tiers describe safeguard configuration and permissions. They do not guarantee safety or returns. Historical markout does not include every factor affecting an LP position; review [Metric's returns guide](https://docs.metric.xyz/use-metric/provide-and-manage-liquidity/understanding-your-returns).

## Compare swap routes in Route Lab

1. Open [Route Lab](https://metric-atlas-xyz.vercel.app/#route-lab). Choose a chain, a pair and the amount you want to send. Use the arrows to reverse the direction. Verify the token addresses under **How to read these results** if symbols repeat.
2. Select **Run analysis**. **Smart routing** lets Metric split the input across up to four paths. Sometimes a single path wins. **Best single** limits the quote to one path, which can still pass through another token. **Direct pool** restricts the quote to the selected pool. Select a quote to see its map and open pool contracts in an explorer.
3. Read the map from input to output. If a 1,000 unit trade splits 60% and 40%, the paths receive 600 and 400 input units. Compare the output amounts before gas. Quotes can change between requests.
4. Under **Price impact by size**, select a size to rerun the full comparison. Each bar shows the largest price impact reported for one leg in that quote. A dash means the impact was unavailable. Smaller inputs may support fewer test sizes because tokens have a minimum unit.
5. In **Market resilience**, start with the pool with the highest reported TVL or choose another. Compare the share of sampled input capacity with the share of the smart quote that uses that pool. For example, a pool can hold half of the measured depth and carry none of this specific trade.
6. Check coverage before interpreting the estimate. Expand the pool list to see which pools supplied usable depth and why others were skipped. The two estimates use the same direct liquidity sample. When depth is insufficient, Atlas shows the shortfall. If the chosen pool has no usable measurement, its removal cannot be estimated.

The selected trade refreshes with the site's one-minute check while Route Lab is visible. Editing the amount pauses quotes until you run the new input. If the market list fails to load, use **Refresh markets**. The robot guide includes **Route Lab** and **Market resilience**.

The removal scenario runs locally and omits intermediate tokens. It cannot predict how a router would respond to an outage. No trade is submitted.

## 2. Monitor a pool in Sentinel

Open **Sentinel**, then paste a valid `0x` pool address and choose a chain, or select **Watch** from Overview. A watch card displays the latest reported metrics and key controls.

Sentinel compares snapshots after successful refreshes. Its **Observed changes** log can show changes in:

- Risk tier and listing state
- Pool admin and Price Provider address or status
- Pricing lock and pause state
- StopLoss configuration
- Curator and protocol spread shares and notional fee

The history starts when you add a watch. It is stored locally in the current browser and can be cleared. It does not run in the background after the tab closes, sync to another device, or independently inspect the chain. Confirm important changes through Metric and the relevant block explorer before acting.

## 3. Investigate conditions in Mission Control

Open **Mission Control** for an evidence feed across pools returned by a complete Metric API refresh. It currently identifies three reported conditions: a non-healthy Price Provider status, a positive `pauseLevel` (or `pool_paused` when the level is unavailable), and a pool in Metric's separate excluded-pool list. The cards show the pool, chain, first and last observation time, source evidence, raw value, and a suggested verification step.

Search by pair or address and filter active, resolved, provider, pause, or removed observations. **Acknowledge locally** changes the card only in your browser; it does not notify Metric or a curator. A condition is marked resolved only when that pool returns in a later successful refresh without that condition. If the pool disappears from the response, its status stays unconfirmed.

The feed is active while this page is open. It is not a 24/7 alert service, does not independently test an oracle or price-feed freshness, and does not claim that an unknown provider status is healthy. For a consequential decision, confirm the latest state with Metric and onchain.

## 4. Review history in Flight Recorder

Open **Flight Recorder** to inspect live observations and a separate public archive. While the tab is open, successful full-pool metadata checks run every 60 seconds; changes appear in the timeline immediately and are marked **Live**. These live observations disappear when the tab closes. A GitHub Actions workflow independently targets an archive collection every five minutes: it requests the complete public pool metadata set and samples quotes for up to 25 high-volume pools on each supported chain. The archive records changes in listing, tier, admin, Price Provider, pause and safeguards, and sampled quote availability or depth.

The first collection establishes a baseline. Later passes create time-stamped observations. Search by pair or address, filter by category, or select a UTC date for an older daily file. Choose an observation to see its previous and observed value, source field, nearby changes, and a JSON export.

Compare **Live API check** with **Archive collection** before interpreting an event. GitHub's scheduled runs are best effort and may be delayed or skipped; a live tab check cannot replace a missing background archive pass. Quote sampling is intentionally bounded and does not cover every pool. An event reports what the public API returned, not why it changed or whether an onchain swap succeeded. A pool missing from a complete pass is **unconfirmed**, not automatically removed. See [Metric's operating guide](https://docs.metric.xyz/run-a-pool/price-updates-and-monitoring) for the checks an operator should make.

## 5. Test an idea in Market OS

Open **Market OS** and enter a proposed pair, chain, pricing model, initial liquidity, target half-spread, quote staleness, bin width, StopLoss drawdown, and price shock. Choose the price reference source. Set whether Price Provider and StopLoss are immutable and whether a withdrawal extension is enabled. Then select **Run preflight**.

The report evaluates six conditions derived from Metric's published public-pool guidance: a typical aggregator liquidity threshold, immutable Price Provider and StopLoss settings, bin width of at most 1%, StopLoss drawdown of at most 15%, no withdrawal extension, and anchored pricing with quote freshness of at most 15 seconds. See [pool tier rules](https://docs.metric.xyz/use-metric/pool-tiers) and [operator setup](https://docs.metric.xyz/run-a-pool/getting-started) for the full requirements. The seventh check reflects Metric’s new price-reference policy and uses the source you select; it cannot verify the real feed dependency.

A **7/7** result means this simplified baseline passed. It does not assign an official tier. Curator verification, feed mapping, initialized safeguards, and live execution still need separate review.

The **stale-quote exposure** card is an illustration: it uses the entered adverse price jump minus half-spread and assumes 50% of entered initial liquidity fills at a stale quote. It is not an exact Metric swap simulation, a prediction of loss, or financial advice.

## 6. Use the robot guide

Select the robot in the hero to open the built-in help panel. Choose a topic to see what a feature does, how to use it, and its limits. The moving orbit indicators cycle through live indexed pool count, reported TVL, and 24-hour volume. Visitors who prefer reduced motion get a calmer experience.

## 7. Understand live data

While the page is open, Metric Atlas requests fresh public metadata **every 60 seconds**. Returning to a stale tab triggers another request; **Refresh now** requests one immediately. New pools appear once Metric's public API includes them and a successful refresh completes. The LIVE indicator reflects the last successful update; an API failure is shown visibly.

No wallet, API key, or personal account is required. The site is read-only. Sentinel and Mission Control observations remain in your browser's local storage; Flight Recorder uses a separate public archive.

## 8. Share feedback or contribute

The most useful feedback includes the page or feature, a pool address and chain when relevant, what you expected, what you observed, and a screenshot. Avoid sharing wallet secrets or private keys. You can open a GitHub issue or share feedback in Metric's Discord **builders-chat** channel. This is an independent community project, not an official Metric support channel.

For a visual introduction, [download the team brief](docs/Metric-Atlas-Team-Brief.pdf). The [community post on X](https://x.com/vlsss12/status/2121527705283826013) provides a short public overview.

## Metric pool price-reference policy

Metric announced a policy effective 26 November 2026 at 17:00; its Discord announcement did not specify a time zone. Pool operators must not reference other Metric pools or another operator’s custom price feed. Standard public oracles such as Pyth and Chainlink remain allowed. A violating pool can be delisted from Metric’s API and routing, while withdrawals are unaffected. In Market OS, choose the proposed **Price reference source** to run a self-reported policy check. Atlas cannot inspect the full dependency graph from the public metadata API. If a watched pool disappears from both API responses, Atlas shows its status and cause as unconfirmed, rather than assuming a policy violation.

## Pool Lifecycle Observatory

Open **Lifecycle** to compare Metric v1 factory registration with the latest complete public API response on Ethereum, BNB Chain, and Robinhood Chain. The first visit reads all factory indexes in bounded batches and may take longer; later open-page checks run about once a minute and read new indexes incrementally. Search, filter, and select a pool to inspect its factory index, API status, API-reported creation time, and a read-only quote probe if it is normally listed. The evidence panel gives each source its own observation time.

**Not returned by API** means the pool was found in the factory registry but absent from both successful metadata responses. It does not establish why the pool is absent, that it violated Metric’s policy, or that withdrawals stopped. **Excluded response** is based on Metric’s separate excluded list. **Factory not verified** means the current v1 factory registry did not verify an API pool, or that its RPC read failed; it is not an invalid-pool verdict. A quote probe reports only the selected pool’s sampled bid/ask availability, not routing or onchain execution. Public RPC errors and stale data remain visible. No wallet or transaction is used.
