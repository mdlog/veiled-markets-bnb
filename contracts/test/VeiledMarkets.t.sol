// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {euint64} from "@fhevm/solidity/lib/FHE.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {BatchMath} from "../src/BatchMath.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {Base} from "./Base.t.sol";

contract VeiledMarketsTest is Base {
    // ---- creating --------------------------------------------------------------------------------------------

    function test_create_takesLiquidityAndNoiseFund() public {
        uint256 before = usdc.balanceOf(creator.addr);
        uint256 id = _newMarket();
        uint64 blur = uint64(1) << BLUR_BITS;
        assertEq(before - usdc.balanceOf(creator.addr), 1000 * ONE + 6 * blur, "funding");
        assertEq(_cash(address(markets)), 1000 * ONE + 6 * blur, "wrapped into the contract");
        VeiledMarkets.Market memory k = markets.getMarket(id);
        assertEq(k.reserveYes, 1000 * ONE);
        assertEq(k.reserveNo, 1000 * ONE);
        assertEq(k.batch, 1);
        assertEq(_plain(markets.fundCashOf(id)), 4 * blur);
        assertEq(_yes(id, address(markets)), 2 * blur);
        assertEq(_no(id, address(markets)), 2 * blur);
    }

    function test_create_opensAtTheChosenPrice() public {
        uint256 id = _newMarket(1000 * ONE, 8e17, 100);
        VeiledMarkets.Market memory k = markets.getMarket(id);
        assertEq(k.reserveNo, 1000 * ONE);
        assertEq(k.reserveYes, 250 * ONE);
        assertEq(BatchMath.poolPrice(k.reserveYes, k.reserveNo), 8e17);
        assertEq(_yes(id, creator.addr), 750 * ONE, "the creator keeps the YES the pool does not need");

        id = _newMarket(1000 * ONE, 2e17, 100);
        k = markets.getMarket(id);
        assertEq(k.reserveYes, 1000 * ONE);
        assertEq(k.reserveNo, 250 * ONE);
        assertEq(_no(id, creator.addr), 750 * ONE);
    }

    function test_create_refusesBadParams() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.feeBps = 201;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadParams.selector);
        markets.createMarket(p);

        p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(0xbeef);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.ResolverNotAllowed.selector);
        markets.createMarket(p);

        p = _params(1000 * ONE, 96e16, 100);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadParams.selector);
        markets.createMarket(p);
    }

    function test_realContractFitsTheCodeSizeLimit() public {
        VeiledMarkets real = new VeiledMarkets(IConfidentialToken(address(token)), admin.addr);
        assertLe(address(real).code.length, 24_576);
    }

    // ---- trading ---------------------------------------------------------------------------------------------

    function test_buy_fillsAtTheBatchPrice() public {
        uint256 id = _newMarket();
        uint64 cash = _cash(alice.addr);
        _order(alice, id, 100 * ONE, 0, 0, 0);
        assertEq(cash - _cash(alice.addr), 100 * ONE, "collateral leaves with the order");
        assertEq(_yes(id, alice.addr), 0, "no shares before the batch clears");

        uint32 bId = _run(id);
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(uint8(b.state), uint8(VeiledMarkets.BatchState.Cleared));
        assertEq(_yes(id, alice.addr), _scale(100 * ONE, b.buyYesMul));
        assertEq(_no(id, alice.addr), 0);
        // one price for the whole batch, and a buyer of YES never gets more than amount·(1−fee)/price
        assertLe(uint256(_yes(id, alice.addr)) * b.price, uint256(99 * ONE) * 1e18);
        assertGt(_yes(id, alice.addr), 0);
        assertEq(markets.getMarket(id).price, b.price);
    }

    function test_everyoneInABatchGetsTheSamePrice() public {
        uint256 id = _newMarket();
        _order(alice, id, 300 * ONE, 0, 0, 0);
        _order(bob, id, 0, 50 * ONE, 0, 0);
        _order(carol, id, 30 * ONE, 0, 0, 0);
        uint32 bId = _run(id);
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(b.orders, 3);
        assertEq(_yes(id, alice.addr), _scale(300 * ONE, b.buyYesMul));
        assertEq(_yes(id, carol.addr), _scale(30 * ONE, b.buyYesMul));
        assertEq(_no(id, bob.addr), _scale(50 * ONE, b.buyNoMul));
        // alice went first and did not pay less than carol: order inside a batch is worth nothing
        assertApproxEqAbs(uint256(_yes(id, alice.addr)), uint256(_yes(id, carol.addr)) * 10, 10);
    }

    function test_sell_paysAtTheBatchPrice() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 shares = _yes(id, alice.addr);
        uint64 cash = _cash(alice.addr);

        _order(alice, id, 0, 0, shares / 2, 0);
        assertEq(_yes(id, alice.addr), shares - shares / 2, "sold shares are held by the order");
        uint32 bId = _run(id);
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(_cash(alice.addr) - cash, _scale(shares / 2, b.sellYesMul));
        assertEq(_yes(id, alice.addr), shares - shares / 2);
    }

    function test_oneOrderCanBuyAndSell() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 shares = _yes(id, alice.addr);
        uint64 cash = _cash(alice.addr);
        // switch sides in one order: sell the YES and buy NO
        _order(alice, id, 0, 40 * ONE, shares, 0);
        uint32 bId = _run(id);
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(_yes(id, alice.addr), 0);
        assertEq(_no(id, alice.addr), _scale(40 * ONE, b.buyNoMul));
        assertEq(_cash(alice.addr), cash - 40 * ONE + _scale(shares, b.sellYesMul));
    }

    function test_ordersInTheSameBatchAddUp() public {
        uint256 id = _newMarket();
        _order(alice, id, 10 * ONE, 0, 0, 0);
        _order(alice, id, 15 * ONE, 5 * ONE, 0, 0);
        assertEq(markets.getBatch(id, 1).orders, 1);
        uint32 bId = _run(id);
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(_yes(id, alice.addr), _scale(25 * ONE, b.buyYesMul));
        assertEq(_no(id, alice.addr), _scale(5 * ONE, b.buyNoMul));
    }

    function test_buyWithoutFunds_becomesZero_withoutReverting() public {
        uint256 id = _newMarket();
        uint64 cash = _cash(alice.addr);
        _order(alice, id, cash + 1, 0, 0, 0);
        assertEq(_cash(alice.addr), cash, "nothing was taken");
        assertEq(_plain(markets.orderOf(id, alice.addr).buyYes), 0, "and nothing was ordered");
        _order(bob, id, ONE, 0, 0, 0);
        _run(id);
        assertEq(_yes(id, alice.addr), 0);
    }

    function test_buyPairThatWraps_becomesZero() public {
        uint256 id = _newMarket();
        uint64 cash = _cash(alice.addr);
        // 2^63 + (2^63 + 5) wraps to 5: without the check alice would pay 5 units for 2^63 of YES
        _order(alice, id, uint64(1) << 63, (uint64(1) << 63) + 5, 0, 0);
        assertEq(_cash(alice.addr), cash);
        assertEq(_plain(markets.orderOf(id, alice.addr).buyYes), 0);
        assertEq(_plain(markets.orderOf(id, alice.addr).buyNo), 0);
    }

    function test_sellMoreThanHeld_becomesZero() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 shares = _yes(id, alice.addr);
        uint64 cash = _cash(alice.addr);
        _order(alice, id, 0, 0, shares + 1, 7);
        assertEq(_yes(id, alice.addr), shares, "nothing left the position");
        _run(id);
        assertEq(_cash(alice.addr), cash);
        assertEq(_yes(id, alice.addr), shares);
    }

    function test_cancel_returnsCollateralAndShares() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 shares = _yes(id, alice.addr);
        uint64 cash = _cash(alice.addr);

        _order(alice, id, 0, 30 * ONE, shares, 0);
        _order(bob, id, 5 * ONE, 0, 0, 0);
        vm.prank(alice.addr);
        markets.cancelOrder(id);
        assertEq(_cash(alice.addr), cash);
        assertEq(_yes(id, alice.addr), shares);
        assertEq(markets.orderOf(id, alice.addr).batch, 0);

        uint32 bId = _seal(id);
        (uint64 buyYes, uint64 buyNo,,,) = _totals(id, bId);
        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        assertEq(buyYes, 5 * ONE + _plain(noise.buyYes), "the cancelled order left the totals");
        assertEq(buyNo, _plain(noise.buyNo));

        vm.prank(alice.addr);
        vm.expectRevert(VeiledMarkets.NoOpenOrder.selector);
        markets.cancelOrder(id);
    }

    function test_secondOrderWaitsWhileTheFirstIsClearing() public {
        uint256 id = _newMarket();
        _order(alice, id, 10 * ONE, 0, 0, 0);
        uint32 bId = _seal(id);

        bytes32 rules = markets.getMarket(id).rulesHash;
        _orderExpecting(alice, id, rules, [ONE, 0, 0, 0], VeiledMarkets.PreviousOrderClearing.selector);

        _order(bob, id, 5 * ONE, 0, 0, 0); // someone else can already join the next batch
        vm.warp(block.timestamp + 60);
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector); // but it cannot seal before the last one cleared
        markets.sealBatch(id);

        _clear(id, bId);
        _order(alice, id, 10 * ONE, 0, 0, 0); // the old order is filled on the way in
        assertGt(_yes(id, alice.addr), 0);
    }

    // ---- what stays sealed -----------------------------------------------------------------------------------

    function test_anOrderIsReadableOnlyByItsTrader() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        VeiledMarkets.Order memory o = markets.orderOf(id, alice.addr);
        assertTrue(euint64.unwrap(o.buyYes) != bytes32(uint256(100 * ONE)), "a handle, not the amount");
        assertTrue(_canRead(o.buyYes, address(markets), alice));
        assertFalse(_canRead(o.buyYes, address(markets), mallory));
        assertFalse(_canRead(o.buyYes, address(markets), creator));
        assertFalse(_canRead(o.buyYes, address(markets), admin));
        assertFalse(_isPublic(o.buyYes));
        assertFalse(_isPublic(o.buyNo));
        assertFalse(_isPublic(o.sellYes));
        assertFalse(_isPublic(o.sellNo));
    }

    function test_aPositionIsReadableOnlyByItsOwner_untilTheyShareIt() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        (euint64 yes,) = markets.positionOf(id, alice.addr);
        assertTrue(_canRead(yes, address(markets), alice));
        assertFalse(_canRead(yes, address(markets), bob));
        assertFalse(_canRead(yes, address(markets), admin));
        assertFalse(_isPublic(yes));

        vm.prank(alice.addr);
        markets.grantView(id, bob.addr);
        assertTrue(_canRead(yes, address(markets), bob), "bob was given this snapshot");
        assertFalse(_canRead(yes, address(markets), mallory));

        // after alice trades again bob's grant does not follow the new value
        _order(alice, id, 10 * ONE, 0, 0, 0);
        _run(id);
        (euint64 later,) = markets.positionOf(id, alice.addr);
        assertTrue(euint64.unwrap(later) != euint64.unwrap(yes));
        assertFalse(_canRead(later, address(markets), bob));
        assertTrue(_canRead(later, address(markets), alice));
    }

    function test_batchTotalsAreSealedUntilTheBatchIs_andThenCarryNoise() public {
        uint256 id = _newMarket();
        _order(alice, id, 60 * ONE, 0, 0, 0);
        _order(bob, id, 40 * ONE, 0, 0, 0);
        VeiledMarkets.Batch memory b = markets.getBatch(id, 1);
        assertFalse(_isPublic(b.buyYes), "running totals are never public");
        assertFalse(_canRead(b.buyYes, address(markets), alice));
        assertFalse(_canRead(b.buyYes, address(markets), bob));
        assertFalse(_canRead(b.buyYes, address(markets), admin));

        uint32 bId = _seal(id);
        b = markets.getBatch(id, bId);
        assertFalse(_isPublic(b.buyYes), "the running total itself stays sealed");
        (uint64 buyYes, uint64 buyNo, uint64 net, bool empty,) = _totals(id, bId);
        assertFalse(empty);

        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        uint64 blur = uint64(1) << BLUR_BITS;
        assertEq(buyYes, 100 * ONE + _plain(noise.buyYes), "opened total = real orders + noise");
        assertEq(buyNo, _plain(noise.buyNo));
        assertEq(net, markets.NET_OFFSET() + _plain(noise.sellYes) - _plain(noise.sellNo));
        assertLt(_plain(noise.buyYes), blur);
        assertLt(_plain(noise.buyNo), blur);
        assertLe(_plain(noise.sellYes), 2 * blur);
        assertLe(_plain(noise.sellNo), 2 * blur);
    }

    function test_nobodyCanReadTheNoiseFund() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        _order(alice, id, 10 * ONE, 0, 0, 0);
        _seal(id);
        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        (euint64 yes, euint64 no) = markets.positionOf(id, address(markets));
        euint64[7] memory secret =
            [noise.buyYes, noise.buyNo, noise.sellYes, noise.sellNo, yes, no, markets.fundCashOf(id)];
        Account[4] memory who = [admin, creator, alice, mallory];
        for (uint256 i; i < secret.length; ++i) {
            assertFalse(_isPublic(secret[i]));
            for (uint256 j; j < who.length; ++j) {
                assertFalse(_canRead(secret[i], address(markets), who[j]));
            }
        }
    }

    function test_noiseDiffersFromBatchToBatch() public {
        uint256 id = _newMarket();
        uint64[4] memory seen;
        for (uint256 i; i < 4; ++i) {
            _order(alice, id, ONE, 0, 0, 0);
            uint32 bId = _seal(id);
            seen[i] = _plain(markets.orderOf(id, address(markets)).buyYes);
            _clear(id, bId);
        }
        assertTrue(seen[0] != seen[1] || seen[1] != seen[2] || seen[2] != seen[3]);
    }

    // ---- batches that are refunded ---------------------------------------------------------------------------

    function test_clear_needsTheSignedTotals() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        uint32 bId = _seal(id);
        (uint64 buyYes, uint64 buyNo, uint64 net, bool empty, bytes memory proof) = _totals(id, bId);
        vm.expectRevert();
        markets.clearBatch(id, buyYes + 1, buyNo, net, empty, proof);
        vm.expectRevert();
        markets.clearBatch(id, buyYes, buyNo, net, true, proof);
        vm.expectRevert();
        markets.clearBatch(id, buyYes, buyNo, net, empty, hex"");
        markets.clearBatch(id, buyYes, buyNo, net, empty, proof);
        vm.expectRevert(VeiledMarkets.BatchNotSealed.selector);
        markets.clearBatch(id, buyYes, buyNo, net, empty, proof);
    }

    function test_seal_waitsForTheBatchToAge_andNeedsAnOrder() public {
        uint256 id = _newMarket();
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector);
        markets.sealBatch(id);
        _order(alice, id, ONE, 0, 0, 0);
        vm.warp(block.timestamp + 19);
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector);
        markets.sealBatch(id);
        vm.warp(block.timestamp + 1);
        markets.sealBatch(id);
    }

    function test_staleBatch_isRefunded() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 shares = _yes(id, alice.addr);
        uint64 cash = _cash(alice.addr);

        _order(alice, id, 0, 20 * ONE, shares, 0);
        uint32 bId = _seal(id);
        // what the noise fund holds, counting the order it just placed in this batch
        VeiledMarkets.Order memory placed = markets.orderOf(id, address(markets));
        uint64 fundCash = _plain(markets.fundCashOf(id)) + _plain(placed.buyYes) + _plain(placed.buyNo);
        uint64 fundYes = _yes(id, address(markets)) + _plain(placed.sellYes);
        vm.expectRevert(VeiledMarkets.NotStale.selector);
        markets.voidStaleBatch(id);
        vm.warp(block.timestamp + 1 days);
        markets.voidStaleBatch(id);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Voided));

        markets.settle(id, markets.tradersOf(id, bId));
        assertEq(_cash(alice.addr), cash, "collateral back");
        assertEq(_yes(id, alice.addr), shares, "shares back");

        // the noise fund's own order is refunded when the next batch is sealed
        _order(bob, id, ONE, 0, 0, 0);
        _seal(id);
        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        assertEq(_plain(markets.fundCashOf(id)) + _plain(noise.buyYes) + _plain(noise.buyNo), fundCash);
        assertEq(_yes(id, address(markets)) + _plain(noise.sellYes), fundYes);
    }

    function test_batchOutsideThePriceRange_isRefunded() public {
        uint256 id = _newMarket(10 * ONE, HALF, 100);
        uint64 cash = _cash(alice.addr);
        _order(alice, id, 50_000 * ONE, 0, 0, 0);
        uint32 bId = _run(id);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Voided));
        assertEq(_cash(alice.addr), cash);
        assertEq(_yes(id, alice.addr), 0);
        assertEq(markets.getMarket(id).reserveYes, 10 * ONE, "the pool did not move");
    }

    function test_whenTheNoiseFundIsEmpty_nothingIsOpened_andTheBatchIsRefunded() public {
        uint256 id = _newMarket();
        uint64 cash = _cash(alice.addr);
        markets.emptyFund(id);
        _order(alice, id, 100 * ONE, 0, 0, 0);
        uint32 bId = _seal(id);
        (uint64 buyYes, uint64 buyNo, uint64 net, bool empty,) = _totals(id, bId);
        assertTrue(empty);
        assertEq(buyYes, 0, "alice's order is not opened without noise");
        assertEq(buyNo, 0);
        assertEq(net, 0);
        _clear(id, bId);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Voided));
        markets.settle(id, markets.tradersOf(id, bId));
        assertEq(_cash(alice.addr), cash);

        // a top-up brings the market back
        usdc.mint(bob.addr, 100 * ONE);
        vm.startPrank(bob.addr);
        usdc.approve(address(markets), 100 * ONE);
        markets.topUpFund(id, 100 * ONE);
        vm.stopPrank();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        bId = _run(id);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Cleared));
    }

    // ---- rules, pause ----------------------------------------------------------------------------------------

    function test_order_isBoundToTheRulesTheTraderRead() public {
        uint256 id = _newMarket();
        _orderExpecting(alice, id, keccak256("other rules"), [ONE, 0, 0, 0], VeiledMarkets.RulesChanged.selector);
        assertEq(markets.getMarket(id).rulesHash, keccak256(bytes(markets.rulesOf(id))));
    }

    function test_pause_stopsNewOrdersAndMarkets_butNotExits() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 10 * ONE, 0, 0, 0);
        bytes32 rules = markets.getMarket(id).rulesHash;

        vm.prank(alice.addr);
        vm.expectRevert();
        markets.setPaused(true);
        vm.prank(admin.addr);
        markets.setPaused(true);

        _orderExpecting(carol, id, rules, [ONE, 0, 0, 0], VeiledMarkets.IsPaused.selector);
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.IsPaused.selector);
        markets.createMarket(p);

        vm.prank(bob.addr);
        markets.cancelOrder(id);
        _run(id);
        assertGt(_yes(id, alice.addr), 0);
        resolver.set(markets.getMarket(id).questionId, 1);
        markets.resolve(id);
        markets.redeem(id, alice.addr);
        markets.payCreator(id);
    }

    function test_tradingEnds_closesTheBook_butTheLastBatchStillClears() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        bytes32 rules = markets.getMarket(id).rulesHash;
        vm.warp(markets.getMarket(id).tradingEnds);
        _orderExpecting(bob, id, rules, [ONE, 0, 0, 0], VeiledMarkets.TradingClosed.selector);
        uint32 bId = _run(id);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Cleared));
        assertGt(_yes(id, alice.addr), 0);
    }

    // ---- resolution and payout -------------------------------------------------------------------------------

    function _resolve(uint256 id, uint8 outcome) internal {
        resolver.set(markets.getMarket(id).questionId, outcome);
        markets.resolve(id);
    }

    function test_redeem_paysTheWinningSide_andLooksTheSameForLosers() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 0, 60 * ONE, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 aliceCash = _cash(alice.addr);
        uint64 bobCash = _cash(bob.addr);

        vm.expectRevert(VeiledMarkets.NotResolved.selector);
        markets.redeem(id, alice.addr);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
        markets.resolve(id);

        _resolve(id, 1);
        vm.expectRevert(VeiledMarkets.AlreadyResolved.selector);
        markets.resolve(id);

        vm.recordLogs();
        markets.redeem(id, alice.addr);
        uint256 winnerLogs = vm.getRecordedLogs().length;
        markets.redeem(id, bob.addr);
        uint256 loserLogs = vm.getRecordedLogs().length;
        assertEq(winnerLogs, loserLogs, "a winner's and a loser's redemption emit the same events");
        assertEq(_cash(alice.addr), aliceCash + aliceYes, "one unit of collateral per winning share");
        assertEq(_cash(bob.addr), bobCash, "the losing side pays nothing");

        markets.redeem(id, alice.addr); // a second call pays zero
        assertEq(_cash(alice.addr), aliceCash + aliceYes);
    }

    function test_theEnd_waitsForBatchesOnTheirWay_thenTheirOrdersHaveTraded() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        uint32 sealedId = _seal(id);
        _order(bob, id, 0, 40 * ONE, 0, 0);
        uint64 aliceCash = _cash(alice.addr);
        uint64 bobCash = _cash(bob.addr);

        // the answer is in: NO. A batch waits for its totals and another holds an order, so the market does not end
        resolver.set(markets.getMarket(id).questionId, 2);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id);
        _clear(id, sealedId);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id);
        uint32 last = _seal(id); // anyone
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id);
        _clear(id, last);
        markets.resolve(id);
        assertEq(uint8(markets.getBatch(id, sealedId).state), uint8(VeiledMarkets.BatchState.Cleared));
        assertEq(uint8(markets.getBatch(id, last).state), uint8(VeiledMarkets.BatchState.Cleared));

        // alice bought YES and is not handed her order back; bob bought NO and is paid one a share
        markets.redeem(id, alice.addr);
        markets.redeem(id, bob.addr);
        assertEq(_cash(alice.addr), aliceCash, "the losing order traded");
        assertGt(_cash(bob.addr), bobCash + 40 * ONE, "and so did the winning one");
    }

    function test_theEnd_isNotHeldUpForGood_twoDaysAfterTheDeadlineWhatIsPendingIsRefunded() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        uint32 sealedId = _seal(id);
        _order(bob, id, 40 * ONE, 0, 0, 0);
        uint64 aliceCash = _cash(alice.addr);
        uint64 bobCash = _cash(bob.addr);

        // nobody clears and nobody seals, for as long as the market's deadline and two days more
        uint64 resolveBy = markets.getMarket(id).resolveBy;
        vm.warp(resolveBy + 1);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.cancelUnresolved(id);
        vm.warp(resolveBy + 2 days);
        resolver.set(markets.getMarket(id).questionId, 2);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id);

        vm.warp(resolveBy + 2 days + 1);
        markets.resolve(id);
        assertEq(uint8(markets.getBatch(id, sealedId).state), uint8(VeiledMarkets.BatchState.Voided));
        assertEq(uint8(markets.getBatch(id, sealedId + 1).state), uint8(VeiledMarkets.BatchState.Voided));
        markets.redeem(id, alice.addr);
        markets.redeem(id, bob.addr);
        assertEq(_cash(alice.addr), aliceCash + 100 * ONE);
        assertEq(_cash(bob.addr), bobCash + 40 * ONE);

        bytes32 rules = markets.getMarket(id).rulesHash;
        _orderExpecting(carol, id, rules, [ONE, 0, 0, 0], VeiledMarkets.TradingClosed.selector);
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector);
        markets.sealBatch(id);
    }

    function test_create_refusesTimesItsResolverCannotMeet() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        // the answer can be known a day before trading would end
        resolver.setTimes(p.tradingEnds - 1 days, p.resolveBy);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);
        // the resolver needs a day longer than the market would wait
        resolver.setTimes(p.tradingEnds, p.resolveBy + 1 days);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);

        resolver.setTimes(p.tradingEnds, p.resolveBy);
        vm.prank(creator.addr);
        markets.createMarket(p);
    }

    function test_cancelOrder_isRefusedOnceTradingHasEnded_andTheOrderTrades() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        vm.warp(markets.getMarket(id).tradingEnds);
        // nobody keeps an order they can still take back once the answer may be known
        vm.prank(alice.addr);
        vm.expectRevert(VeiledMarkets.TradingClosed.selector);
        markets.cancelOrder(id);
        _run(id);
        assertGt(_yes(id, alice.addr), 0);
    }

    function test_afterResolveBy_anAnswerThatIsThere_isTaken_notIgnored() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 0, 100 * ONE, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 aliceCash = _cash(alice.addr);
        uint64 bobCash = _cash(bob.addr);

        // the resolver answered YES, and nobody called resolve() before the deadline
        resolver.set(markets.getMarket(id).questionId, 1);
        vm.warp(markets.getMarket(id).resolveBy + 1);
        vm.prank(bob.addr); // the side that lost cannot turn the answer into INVALID
        markets.cancelUnresolved(id);
        assertEq(markets.getMarket(id).outcome, 1);
        markets.redeem(id, alice.addr);
        markets.redeem(id, bob.addr);
        assertEq(_cash(alice.addr), aliceCash + aliceYes);
        assertEq(_cash(bob.addr), bobCash);
    }

    function test_aResolverThatRevertsOrAnswersNonsense_cannotKeepAMarketFromEnding() public {
        BrokenResolver broken = new BrokenResolver();
        vm.prank(admin.addr);
        markets.setResolver(address(broken), true);
        for (uint8 mode; mode < 4; ++mode) {
            VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
            p.resolver = address(broken);
            vm.prank(creator.addr);
            uint256 id = markets.createMarket(p);
            broken.setMode(mode);
            vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
            markets.resolve(id);
            uint256 snapshot = vm.snapshotState();
            vm.warp(p.resolveBy + 1);
            markets.cancelUnresolved(id);
            assertEq(markets.getMarket(id).outcome, 3);
            markets.payCreator(id);
            vm.revertToState(snapshot);
        }
    }

    function test_invalid_paysBothSidesAtTheLastPrice() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 0, 60 * ONE, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 bobNo = _no(id, bob.addr);
        uint64 aliceCash = _cash(alice.addr);
        uint64 bobCash = _cash(bob.addr);

        vm.expectRevert(VeiledMarkets.TooEarly.selector);
        markets.cancelUnresolved(id);
        vm.warp(markets.getMarket(id).resolveBy + 1);
        markets.cancelUnresolved(id);
        assertEq(markets.getMarket(id).outcome, 3);

        (uint64 yesMul, uint64 noMul) = BatchMath.payoutMultipliers(markets.getMarket(id).price);
        markets.redeem(id, alice.addr);
        markets.redeem(id, bob.addr);
        assertEq(_cash(alice.addr), aliceCash + _scale(aliceYes, yesMul));
        assertEq(_cash(bob.addr), bobCash + _scale(bobNo, noMul));
    }

    function test_payCreator_returnsThePoolAndTheNoiseFund_once() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        _resolve(id, 1);

        uint64 fundYes = _yes(id, address(markets));
        uint64 fundCash = _plain(markets.fundCashOf(id));
        // the fund's last order is still pending; its fill is part of what the creator gets
        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        VeiledMarkets.Batch memory b = markets.getBatch(id, noise.batch);
        uint64 fill = _scale(_plain(noise.buyYes), b.buyYesMul);
        uint64 proceeds = _scale(_plain(noise.sellYes), b.sellYesMul) + _scale(_plain(noise.sellNo), b.sellNoMul);
        uint64 pool = markets.getMarket(id).reserveYes;

        markets.payCreator(id);
        assertEq(_cash(creator.addr), pool + fundYes + fill + fundCash + proceeds);
        vm.expectRevert(VeiledMarkets.AlreadyPaid.selector);
        markets.payCreator(id);
        vm.expectRevert(VeiledMarkets.NotAllowed.selector);
        markets.redeem(id, address(markets));
    }

    function test_whatTheTokenDoesNotMove_staysOwed() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        _resolve(id, 1);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 aliceCash = _cash(alice.addr);

        uint64 held = _cash(address(markets));
        markets.lose(held - 1); // the contract is left with less than it owes alice
        markets.redeem(id, alice.addr);
        assertEq(_cash(alice.addr), aliceCash, "the token moved nothing");
        assertEq(_plain(markets.owedTo(alice.addr)), aliceYes, "and the claim is still there");
        assertTrue(_canRead(markets.owedTo(alice.addr), address(markets), alice));
        assertFalse(_canRead(markets.owedTo(alice.addr), address(markets), bob));

        usdc.mint(address(this), held);
        usdc.approve(address(token), held);
        token.wrap(address(markets), held);
        vm.prank(alice.addr);
        markets.claimOwed();
        assertEq(_cash(alice.addr), aliceCash + aliceYes);
        assertEq(_plain(markets.owedTo(alice.addr)), 0);
    }

    // ---- compute budget --------------------------------------------------------------------------------------

    /// @dev The protocol allows 20,000,000 HCU per transaction and 5,000,000 along one chain of dependent operations.
    function _assertWithinBudget(string memory what) internal returns (FhevmHCUMeter memory hcu) {
        hcu = lastHCU();
        emit log_named_uint(string.concat(what, " HCU"), hcu.transaction);
        emit log_named_uint(string.concat(what, " depth"), hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000, what);
        assertLt(hcu.maxHandle, 5_000_000, what);
    }

    function test_everyCallFitsTheComputeBudget() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 0, 50 * ONE, 0, 0);
        uint32 bId = _seal(id);
        _clear(id, bId);

        address[] memory four = new address[](4);
        (four[0], four[1], four[2], four[3]) = (alice.addr, bob.addr, carol.addr, mallory.addr);
        resetHCU();
        markets.settle(id, four);
        _assertWithinBudget("settle two filled orders");

        // the heaviest order: it first fills the trader's previous order, then adds to an existing batch
        _order(carol, id, ONE, 0, 0, 0);
        _order(alice, id, 20 * ONE, 0, _yes(id, alice.addr) / 2, 0);
        bId = _seal(id);
        _clear(id, bId);
        _order(bob, id, ONE, 0, 0, 0);
        EncryptedInputHolder memory h = _prepare(alice, id, 10 * ONE, 5 * ONE, ONE, 0);
        resetHCU();
        _send(alice, id, h);
        _assertWithinBudget("placeOrder after a fill");

        h = _prepare(alice, id, ONE, 0, 0, 0);
        resetHCU();
        _send(alice, id, h);
        _assertWithinBudget("placeOrder adding to an order");

        vm.warp(block.timestamp + 20);
        resetHCU();
        markets.sealBatch(id);
        _assertWithinBudget("sealBatch");

        _order(carol, id, ONE, 0, 0, 0);
        resetHCU();
        vm.prank(carol.addr);
        markets.cancelOrder(id);
        _assertWithinBudget("cancelOrder");

        // a batch is still sealed: the market ends with it only two days after its deadline, and refunds it
        vm.warp(markets.getMarket(id).resolveBy + 2 days + 1);
        markets.cancelUnresolved(id);
        resetHCU();
        markets.redeem(id, alice.addr);
        _assertWithinBudget("redeem (invalid, with a refund)");
        resetHCU();
        markets.payCreator(id);
        _assertWithinBudget("payCreator");
    }

    function _encode(uint256 id, bytes32 rules, EncryptedInput memory e) internal view returns (bytes memory) {
        return abi.encodeCall(
            markets.placeOrder,
            (
                id,
                rules,
                e.externalEuint64At(0),
                e.externalEuint64At(1),
                e.externalEuint64At(2),
                e.externalEuint64At(3),
                e.inputProof()
            )
        );
    }

    struct EncryptedInputHolder {
        bytes32 rules;
        bytes call;
    }

    function _prepare(Account memory who, uint256 id, uint64 a, uint64 b, uint64 c, uint64 d)
        internal
        returns (EncryptedInputHolder memory h)
    {
        h.rules = markets.getMarket(id).rulesHash;
        h.call = _encode(id, h.rules, _encrypt(who, a, b, c, d));
    }

    function _send(Account memory who, uint256, EncryptedInputHolder memory h) internal {
        vm.prank(who.addr);
        (bool ok,) = address(markets).call(h.call);
        assertTrue(ok);
    }
}

/// @dev A resolver that opens questions and then never gives a usable answer.
contract BrokenResolver {
    uint8 public mode;
    uint256 public count;

    function setMode(uint8 mode_) external {
        mode = mode_;
    }

    function open(bytes calldata) external returns (bytes32, uint64, uint64) {
        return (bytes32(++count), type(uint64).max, 0);
    }

    fallback() external {
        if (mode == 0) revert("no");
        if (mode == 1) return; // nothing at all
        if (mode == 2) {
            // "resolved", with an outcome that does not exist
            assembly {
                mstore(0, 1)
                mstore(32, 9)
                return(0, 64)
            }
        }
        // a word too many
        assembly {
            mstore(0, 1)
            mstore(32, 1)
            mstore(64, 1)
            return(0, 96)
        }
    }
}
