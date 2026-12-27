import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from scripts import collect_flight as flight


class MetadataTests(unittest.TestCase):
    def test_same_address_on_two_chains(self):
        address = "0x" + "a" * 40
        pools = [dict(chain=c, poolAddress=address) for c in ("ethereum", "base")]
        with patch.object(flight, "pool_pass", return_value=(pools, 2)):
            result = flight.verified_pass({})
        self.assertEqual(set(result), {"1:" + address, "8453:" + address})

    def test_reject_partial_and_unknown(self):
        pool = dict(chain="base", poolAddress="0x" + "a" * 40)
        for rows, reason in [([pool, pool], "1 unique of 2"),
                             ([pool, dict(pool, chain="future")], "Unmapped metadata chains: future")]:
            with patch.object(flight, "pool_pass", return_value=(rows, 2)):
                with self.assertRaisesRegex(ValueError, reason):
                    flight.verified_pass({})

    def test_chain_pages_and_global_count(self):
        def fetch(url):
            endpoint = urlsplit(url)
            params = parse_qs(endpoint.query)
            self.assertEqual(params["minTvlFiat"], ["0"])
            if endpoint.path.endswith("/evm/metadata"):
                self.assertEqual(params["count"], ["1"])
                self.assertNotIn("sortBy", params)
                return {"total": 3}
            self.assertEqual(params["sortBy"], ["created"])
            self.assertEqual(params["sortOrder"], ["asc"])
            chain = "base" if endpoint.path.endswith("/8453/metadata") else "ethereum"
            first = params["offset"] == ["0"]
            row = dict(chain=chain, poolAddress="0x" + ("a" if first else "b") * 40)
            return {"total": 2 if chain == "base" else 1, "data": [row],
                    "nextOffset": 1 if chain == "base" and first else None}

        with patch.object(flight, "CHAIN_IDS", {"ethereum": 1, "base": 8453}), \
                patch.object(flight, "request_json", side_effect=fetch) as requests:
            result = flight.pool_universe({"minTvlFiat": 0})
        self.assertEqual(requests.call_count, 4)
        self.assertEqual(len(result), 3)

    def test_retry_discards_rows_from_overlapping_pages(self):
        a, b, c = [dict(chain="base", poolAddress="0x" + digit * 40) for digit in "abc"]
        pages = [{"total": 2, "data": [a], "nextOffset": 1},
                 {"total": 2, "data": [a], "nextOffset": None},
                 {"total": 2, "data": [b, c], "nextOffset": None},
                 {"total": 2}]
        with patch.object(flight, "CHAIN_IDS", {"base": 8453}), \
                patch.object(flight, "request_json", side_effect=pages) as requests, \
                redirect_stderr(StringIO()) as log:
            result = flight.pool_universe({"blacklistedOnly": "true"})
        self.assertIn("1 unique of 2", log.getvalue())
        self.assertTrue(all("blacklistedOnly=true" in call.args[0] for call in requests.call_args_list))
        self.assertEqual(set(result), {flight.pool_key(b), flight.pool_key(c)})

    def test_mismatched_chain_totals_require_complete_fallback(self):
        a, b = [dict(chain="base", poolAddress="0x" + digit * 40) for digit in "ab"]
        with patch.object(flight, "CHAIN_IDS", {"base": 8453}), \
                patch.object(flight, "request_json", return_value={"total": 2}), \
                patch.object(flight, "pool_pass", side_effect=[([a], 1), ([b], 1), ([a, b], 2)]) as fetch, \
                redirect_stderr(StringIO()):
            result = flight.pool_universe({"minTvlFiat": 0})
        self.assertEqual(len(result), 2)
        self.assertEqual(fetch.call_count, 3)
        self.assertIsNone(fetch.call_args.args[1])

    def test_repeated_incomplete_pass_preserves_previous_files(self):
        a = dict(chain="base", poolAddress="0x" + "a" * 40)
        with TemporaryDirectory() as tmp:
            archive, daily = Path(tmp) / "archive.json", Path(tmp) / "day.json"
            for file in (archive, daily):
                file.write_text("{}")
            argv = ["collect", "--previous", str(archive), "--output", str(archive), "--daily-output", str(daily)]
            with patch("sys.argv", argv), patch.object(flight, "CHAIN_IDS", {"base": 8453}), \
                    patch.object(flight, "pool_pass", return_value=([a, a], 2)), redirect_stderr(StringIO()):
                with self.assertRaisesRegex(ValueError, "archive state was not advanced"):
                    flight.main()
            self.assertEqual([archive.read_text(), daily.read_text()], ["{}", "{}"])

    def test_reject_changing_counts_and_skipped_offsets(self):
        first = {"total": 3, "data": [{}], "nextOffset": 1}
        with patch.object(flight, "request_json", side_effect=[first, {"total": 4, "data": []}]):
            with self.assertRaisesRegex(ValueError, "count changed"):
                flight.pool_pass({})
        with patch.object(flight, "request_json", return_value=dict(first, nextOffset=2)):
            with self.assertRaisesRegex(ValueError, "cursor"):
                flight.pool_pass({})
