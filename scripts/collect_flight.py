#!/usr/bin/env python3
"""Collect a compact, auditable Metric pool history for the Flight Recorder.

No credentials are used. A complete metadata pass is required before state is
advanced. Quote probes are optional and are compared only when both samples
exist, so a temporary API failure never masquerades as a pool recovery.
"""

import argparse
import datetime as dt
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.metric.xyz/public/v1/evm"
CHAIN_IDS = {"ethereum": 1, "BSC": 56, "base": 8453, "Robinhood": 4663}
FIELDS = {
    "newPool": ("Pool first observed", "Complete metadata response"),
    "tier": ("Risk tier", "classificationSummary.tierQualification"),
    "admin": ("Pool admin", "admin"),
    "provider": ("Price Provider", "priceProviderAddress"),
    "providerStatus": ("Price Provider status", "priceProviderStatus"),
    "pause": ("Pause level", "pauseLevel"),
    "locked": ("Pricing lock", "lockedPricing"),
    "stopLoss": ("StopLoss configuration", "extensionDetails.stopLoss"),
    "excluded": ("Metric Pools listing", "blacklistedOnly=true response"),
    "quoteStatus": ("Quote status", "bid_ask/batch.priceProviderStatus"),
    "bidAvailable": ("Bid quote availability", "bid_ask/batch.bidAdj"),
    "askAvailable": ("Ask quote availability", "bid_ask/batch.askAdj"),
    "token0Depth": ("Token0 depth availability", "bid_ask/batch.totalToken0Available"),
    "token1Depth": ("Token1 depth availability", "bid_ask/batch.totalToken1Available"),
}
DOC_METADATA = "https://docs.metric.xyz/reference/api/metadata"
DOC_QUOTES = "https://docs.metric.xyz/reference/api/retrieve-batch-bid-and-ask"


def utc_now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def request_json(url, payload=None):
    body = None if payload is None else json.dumps(payload, separators=(",", ":")).encode()
    headers = {"Accept": "application/json", "User-Agent": "MetricAtlasFlightRecorder/1.0"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=body, headers=headers)
            with urllib.request.urlopen(req, timeout=22) as response:
                return json.load(response)
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError) as exc:
            if isinstance(exc, urllib.error.HTTPError) and exc.code not in (429, 500, 502, 503, 504):
                raise
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def pool_pass(query, chain_id=None):
    endpoint = API + (f"/{chain_id}" if chain_id is not None else "") + "/metadata"
    results = []
    offset = 0
    expected = None
    for _ in range(100):
        params = {**query, "count": 500, "offset": offset, "include24h": "true"}
        url = endpoint + "?" + urllib.parse.urlencode(params)
        page = request_json(url)
        if not isinstance(page, dict) or not isinstance(page.get("data"), list):
            raise ValueError("Invalid metadata page")
        results.extend(page["data"])
        page_total = page.get("total")
        if type(page_total) is not int or page_total < 0 or (expected is not None and page_total != expected):
            raise ValueError("Metadata pool count changed during pagination")
        expected = page_total
        nxt = page.get("nextOffset")
        if nxt is None:
            return results, expected
        if type(nxt) is not int or nxt != len(results) or not page["data"]:
            raise ValueError("Invalid metadata cursor")
        offset = nxt
    raise ValueError("Metadata page limit reached")


def verified_pass(query, chain_id=None):
    rows, expected = pool_pass(query, chain_id)
    found = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("chain"), str):
            raise ValueError("Invalid metadata row")
        chain = row["chain"]
        if chain not in CHAIN_IDS:
            raise ValueError(f"Unmapped metadata chains: {chain}")
        if chain_id is not None and CHAIN_IDS[chain] != chain_id:
            raise ValueError(f"Unexpected chain {chain} in chain {chain_id} response")
        key = pool_key(row)
        if not key:
            raise ValueError(f"Invalid pool address on {chain}")
        found[key] = row
    if len(rows) != expected or len(found) != expected:
        raise ValueError(f"Incomplete metadata pass: {len(found)} unique of {expected} ({len(rows)} rows)")
    return found


def by_creation(query, order):
    # Only per-chain endpoints support created. New pools append to an
    # ascending scan instead of displacing existing rows between offsets.
    pools = {}
    for chain_id in CHAIN_IDS.values():
        pools.update(verified_pass({**query, "sortBy": "created", "sortOrder": order}, chain_id))

    # A new unconfigured chain must not silently disappear from the archive.
    params = urllib.parse.urlencode({**query, "count": 1, "offset": 0})
    page = request_json(API + "/metadata?" + params)
    total = page.get("total") if isinstance(page, dict) else None
    if type(total) is not int or len(pools) != total:
        raise ValueError(f"Chain totals disagree: {len(pools)} unique vs {total} across all chains")
    return pools


def pool_universe(query):
    # Every retry starts a new pass. Never fill gaps with older observations.
    errors = []
    for order in ("asc", "desc", None):
        try:
            if order:
                pools = by_creation(query, order)
            else:
                pools = verified_pass({**query, "sortBy": "tvl"})
            if not pools and not query.get("blacklistedOnly"):
                raise ValueError("Empty regular pool list")
            return pools
        except (ValueError, urllib.error.URLError, TimeoutError) as exc:
            reason = f"{order or 'cross-chain'}: {exc}"
            errors.append(reason)
            print(f"Rejected metadata pass {query} ({reason})", file=sys.stderr)
    raise ValueError(f"No complete metadata pass for {query}: {' / '.join(errors)}; archive state was not advanced")


def pool_key(pool):
    address = str(pool.get("poolAddress") or "").lower()
    chain_id = CHAIN_IDS.get(pool.get("chain"))
    if not chain_id or len(address) != 42 or not address.startswith("0x") or any(c not in "0123456789abcdef" for c in address[2:]):
        return None
    return f"{chain_id}:{address}"


def normalize(pool, excluded):
    stop = (pool.get("extensionDetails") or {}).get("stopLoss")
    return {
        "pair": str(pool.get("pair") or "Unknown pair")[:100],
        "chain": pool.get("chain"),
        "address": pool.get("poolAddress"),
        "tier": (pool.get("classificationSummary") or {}).get("tierQualification") or "unknown",
        "admin": str(pool.get("admin") or "").lower(),
        "provider": str(pool.get("priceProviderAddress") or "").lower(),
        "providerStatus": str(pool.get("priceProviderStatus") or "unknown").lower(),
        "pause": pool.get("pauseLevel"),
        "locked": pool.get("lockedPricing"),
        "stopLoss": json.dumps(stop, sort_keys=True, separators=(",", ":")) if stop is not None else None,
        "excluded": excluded,
    }


def quote_states(pools):
    by_chain = {}
    for key, pool in pools.items():
        if pool.get("excluded"):
            continue
        by_chain.setdefault(pool["chain"], []).append((key, pool))
    states = {}
    failures = []
    for chain, rows in by_chain.items():
        chain_id = CHAIN_IDS.get(chain)
        if not chain_id:
            continue
        # Bound public API usage: at most 25 high-volume pools per chain.
        rows.sort(key=lambda row: float(row[1].get("_volume24h") or 0), reverse=True)
        selected = rows[:25]
        if not selected:
            continue
        try:
            result = request_json(API + f"/{chain_id}/bid_ask/batch", {"pools": [p["address"] for _, p in selected], "depth": False})
            entries = result.get("results") if isinstance(result, dict) else None
            if not isinstance(entries, list):
                raise ValueError("Invalid quote batch")
            by_address = {str(item.get("poolAddress") or "").lower(): item for item in entries if isinstance(item, dict)}
            for key, pool in selected:
                item = by_address.get(pool["address"].lower())
                quote = item.get("quote") if item else None
                if not isinstance(quote, dict):
                    continue
                bid = str(quote.get("bidAdj") or "0")
                ask = str(quote.get("askAdj") or "0")
                states[key] = {
                    "quoteStatus": str(quote.get("priceProviderStatus") or "unknown").lower(),
                    "bidAvailable": bid.isdigit() and int(bid) > 0,
                    "askAvailable": ask.isdigit() and 0 < int(ask) < 2 ** 128 - 1,
                    "token0Depth": int(quote.get("totalToken0Available") or 0) > 0,
                    "token1Depth": int(quote.get("totalToken1Available") or 0) > 0,
                }
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError) as exc:
            failures.append({"chain": chain, "reason": type(exc).__name__})
    return states, failures


def compact(value):
    if value is None:
        return "not reported"
    if isinstance(value, bool):
        return "yes" if value else "no"
    return str(value)[:180]


def make_event(key, pool, field, before, after, observed_at):
    label, source_field = FIELDS[field]
    raw = f"{key}|{field}|{compact(before)}|{compact(after)}|{observed_at}"
    event_id = hashlib.sha256(raw.encode()).hexdigest()[:20]
    attention = ((field in ("providerStatus", "quoteStatus") and after not in ("healthy", "ok"))
                 or (field in ("bidAvailable", "askAvailable", "token0Depth", "token1Depth") and after is False)
                 or (field == "pause" and after not in (0, None))
                 or (field == "excluded" and after is True))
    return {
        "id": event_id,
        "observedAt": observed_at,
        "poolKey": key,
        "pair": pool["pair"],
        "chain": pool["chain"],
        "address": pool["address"],
        "category": field,
        "title": label + " changed",
        "before": compact(before),
        "after": compact(after),
        "sourceField": source_field,
        "sourceUrl": DOC_QUOTES if field in {"quoteStatus", "bidAvailable", "askAvailable", "token0Depth", "token1Depth"} else DOC_METADATA,
        "severity": "attention" if attention else "change",
    }


def collect(previous, regular, excluded, quote_sample, quote_failures, observed_at):
    pools = {**regular, **excluded}
    current = {}
    for key, pool in pools.items():
        item = normalize(pool, key in excluded)
        item["_volume24h"] = (pool.get("analytics24h") or {}).get("volumeFiat") or 0
        current[key] = item
    events = []
    before_pools = previous.get("state", {}).get("pools", {})
    before_quotes = previous.get("state", {}).get("quotes", {})
    for key, pool in current.items():
        old = before_pools.get(key)
        if old:
            for field in ("tier", "admin", "provider", "providerStatus", "pause", "locked", "stopLoss", "excluded"):
                if old.get(field) != pool.get(field):
                    events.append(make_event(key, pool, field, old.get(field), pool.get(field), observed_at))
        elif previous.get("generatedAt"):
            events.append(make_event(key, pool, "newPool", "not in previous complete pass", "excluded" if pool["excluded"] else "listed", observed_at))
    for key, quote in quote_sample.items():
        old = before_quotes.get(key)
        if old and key in current:
            for field in quote:
                if old.get(field) != quote[field]:
                    events.append(make_event(key, current[key], field, old.get(field), quote[field], observed_at))
    for key, old in before_pools.items():
        if key not in current:
            events.append(make_event(key, old, "tier", old.get("tier"), "not returned in metadata", observed_at))
            events[-1]["title"] = "Pool not returned in latest complete metadata pass"
            events[-1]["severity"] = "unconfirmed"
            events[-1]["sourceField"] = "Complete metadata response"
    state_pools = {key: {k: v for k, v in pool.items() if not k.startswith("_")} for key, pool in current.items()}
    prior_events = previous.get("events", []) if isinstance(previous.get("events"), list) else []
    all_events = (events + prior_events)[:1000]
    archive = {
        "schemaVersion": 1,
        "generatedAt": observed_at,
        "cadenceMinutes": 5,
        "source": "Metric public metadata and sampled public bid/ask API",
        "coverage": {"pools": len(current), "quoteSampled": len(quote_sample), "quoteErrors": quote_failures},
        "events": all_events,
        "state": {"pools": state_pools, "quotes": quote_sample},
    }
    return archive, events


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--daily-output", type=Path)
    parser.add_argument("--regular-fixture", type=Path)
    parser.add_argument("--excluded-fixture", type=Path)
    parser.add_argument("--no-quotes", action="store_true")
    args = parser.parse_args()
    previous = json.loads(args.previous.read_text()) if args.previous and args.previous.exists() else {}
    observed_at = utc_now()
    if args.regular_fixture:
        regular_rows = json.loads(args.regular_fixture.read_text())["data"]
        excluded_rows = json.loads(args.excluded_fixture.read_text())["data"] if args.excluded_fixture else []
        regular = {pool_key(p): p for p in regular_rows if pool_key(p)}
        excluded = {pool_key(p): p for p in excluded_rows if pool_key(p)}
    else:
        regular = pool_universe({"minTvlFiat": 0})
        excluded = pool_universe({"blacklistedOnly": "true"})
        if regular.keys() & excluded.keys():
            raise ValueError("Listing changed during collection: pool in both regular and excluded lists")
    pool_rows = {**regular, **excluded}
    probe_rows = {key: {**normalize(pool, key in excluded), "_volume24h": (pool.get("analytics24h") or {}).get("volumeFiat") or 0} for key, pool in pool_rows.items()}
    quotes, failures = ({}, []) if args.no_quotes else quote_states(probe_rows)
    archive, new_events = collect(previous, regular, excluded, quotes, failures, observed_at)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(archive, separators=(",", ":"), ensure_ascii=False) + "\n")
    if args.daily_output:
        daily = json.loads(args.daily_output.read_text()) if args.daily_output.exists() else {"date": observed_at[:10], "events": []}
        known = {item.get("id") for item in daily.get("events", [])}
        daily["events"] = [event for event in new_events if event["id"] not in known] + daily.get("events", [])
        args.daily_output.parent.mkdir(parents=True, exist_ok=True)
        args.daily_output.write_text(json.dumps(daily, separators=(",", ":"), ensure_ascii=False) + "\n")
    print(json.dumps({"generatedAt": observed_at, "pools": len(archive["state"]["pools"]), "quotes": len(quotes), "newEvents": len(new_events), "quoteErrors": failures}))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Flight collection failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
