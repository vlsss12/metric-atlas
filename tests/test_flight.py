import unittest
from unittest.mock import patch
from scripts import collect_flight as flight


class MetadataTests(unittest.TestCase):
    def test_same_address_on_two_chains(self):
        address = "0x" + "a" * 40
        pools = [dict(chain=c, poolAddress=address) for c in ("ethereum", "base")]
        with patch.object(flight, "pool_pass", return_value=(pools, 2)):
            result = flight.pool_universe({}, {})
        self.assertEqual(set(result), {"1:" + address, "8453:" + address})

    def test_reject_partial_and_unknown(self):
        pool = dict(chain="base", poolAddress="0x" + "a" * 40)
        for rows, reason in [([pool, pool], "1 unique of 2"),
                             ([pool, dict(pool, chain="future")], "Unmapped metadata chains: future")]:
            with patch.object(flight, "pool_pass", return_value=(rows, 2)):
                with self.assertRaisesRegex(ValueError, reason):
                    flight.pool_universe({}, {})
