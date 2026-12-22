// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {Base} from "./Base.t.sol";

/// @notice Random trading in two markets that share one contract: after every batch the collateral held covers every
///         share and every unit of fund cash, and at the end everybody is paid in full.
contract SolvencyTest is Base {
    uint256 internal seed;
    uint256[2] internal ids;
    Account[3] internal traders;

    function _rand(uint256 max) internal returns (uint256) {
        seed = uint256(keccak256(abi.encode(seed)));
        return seed % max;
    }

    /// @dev Collateral that market `id` must hold: the larger of YES and NO shares outstanding, plus the fund's cash.
    function _liabilities(uint256 id) internal returns (uint256 owes, uint256 yes, uint256 no) {
        VeiledMarkets.Market memory k = markets.getMarket(id);
        yes = k.reserveYes + uint256(_yes(id, address(markets))) + _yes(id, creator.addr);
        no = k.reserveNo + uint256(_no(id, address(markets))) + _no(id, creator.addr);
        for (uint256 i; i < traders.length; ++i) {
            yes += _yes(id, traders[i].addr);
            no += _no(id, traders[i].addr);
        }
        owes = (yes > no ? yes : no) + _plain(markets.fundCashOf(id));
    }

    function _assertSolvent(uint256 batches) internal {
        uint256 owes;
        for (uint256 m; m < ids.length; ++m) {
            markets.settleFund(ids[m]);
            (uint256 o, uint256 yes, uint256 no) = _liabilities(ids[m]);
            // every complete set is one YES and one NO; rounding leaves at most about 2,000 units (0.002 USDC) of
            // difference per batch, and that only at prices near 0.1%
            assertApproxEqAbs(yes, no, 2500 * batches, "YES and NO outstanding");
            owes += o;
        }
        uint256 held = _cash(address(markets));
        assertGe(held, owes, "collateral covers every claim");
        assertLe(held - owes, 5000 * batches, "and nothing material is stranded");
    }

    function _act(Account memory who, uint256 id) internal {
        uint256 kind = _rand(10);
        uint64 yes = _yes(id, who.addr);
        uint64 no = _no(id, who.addr);
        if (kind < 3) {
            _order(who, id, uint64(_rand(300 * ONE)), 0, 0, 0);
        } else if (kind < 6) {
            _order(who, id, 0, uint64(_rand(300 * ONE)), 0, 0);
        } else if (kind == 6) {
            _order(who, id, 0, 0, uint64(_rand(uint256(yes) + 1)), uint64(_rand(uint256(no) + 1)));
        } else if (kind == 7) {
            // switch sides in one order
            _order(who, id, 0, uint64(_rand(100 * ONE)), yes, 0);
        } else if (kind == 8) {
            // a buy that cannot be paid and a sale of shares that are not held: both become zero
            _order(who, id, type(uint64).max / 2, 0, 0, no + 1);
        } else {
            _order(who, id, uint64(_rand(50 * ONE)), uint64(_rand(50 * ONE)), yes / 3, no / 3);
            if (_rand(2) == 0) {
                vm.prank(who.addr);
                markets.cancelOrder(id);
            }
        }
    }

    /// forge-config: default.fuzz.runs = 24
    function testFuzz_collateralCoversEveryClaim(uint256 seed_) public {
        seed = seed_;
        traders = [alice, bob, carol];
        ids[0] = _newMarket(1000 * ONE, HALF, 100);
        ids[1] = _newMarket(200 * ONE, 7e17, 30);
        uint64[3] memory start = [_cash(alice.addr), _cash(bob.addr), _cash(carol.addr)];
        uint256 batches;

        for (uint256 round; round < 4; ++round) {
            for (uint256 m; m < ids.length; ++m) {
                for (uint256 i; i < traders.length; ++i) {
                    if (_rand(4) != 0) _act(traders[i], ids[m]);
                }
                if (markets.getBatch(ids[m], markets.getMarket(ids[m]).batch).orders == 0) continue;
                _run(ids[m]);
                batches += 1;
            }
            _assertSolvent(batches + 1);
        }

        // one batch sealed and one open when the answers come: both clear, then both markets end
        _order(alice, ids[0], 10 * ONE, 0, 0, 0);
        _seal(ids[0]);
        _order(bob, ids[0], 0, 10 * ONE, 0, 0);
        for (uint256 m; m < ids.length; ++m) {
            _drain(ids[m]);
            resolver.set(markets.getMarket(ids[m]).questionId, uint8(1 + _rand(3)));
            markets.resolve(ids[m]);
        }

        uint256 paid;
        for (uint256 m; m < ids.length; ++m) {
            for (uint256 i; i < traders.length; ++i) {
                markets.redeem(ids[m], traders[i].addr);
            }
            markets.redeem(ids[m], creator.addr);
            markets.payCreator(ids[m]);
        }
        for (uint256 i; i < traders.length; ++i) {
            assertEq(_plain(markets.owedTo(traders[i].addr)), 0, "every payment moved");
            paid += _cash(traders[i].addr);
        }
        assertEq(_plain(markets.owedTo(creator.addr)), 0, "the creator's payment moved");
        paid += _cash(creator.addr);

        // every unit that went in came out, except rounding dust that stays in the contract
        uint64 blur = uint64(1) << BLUR_BITS;
        uint256 put = uint256(start[0]) + start[1] + start[2] + 1200 * ONE + 12 * blur;
        uint256 left = _cash(address(markets));
        assertEq(paid + left, put, "conservation");
        assertLe(left, 5000 * (batches + 2), "only dust is left");
    }
}
