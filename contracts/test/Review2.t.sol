// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {euint64, externalEuint8, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {VeiledGovernor} from "../src/VeiledGovernor.sol";
import {EvidencePots} from "../src/EvidencePots.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "../src/resolvers/SealedCourt.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {MockFeed} from "./mocks/Mocks.sol";
import {Base} from "./Base.t.sol";

// Tests from the second review pass (22 December 2026): the evidence pots, the governor, the court's dispute round
// and the markets' new time rules. Run them with: forge test --match-path test/Review2.t.sol --mc Review2
//
// test_fixed_F<n>_...  a finding of that review, fixed since. The test asserts the behaviour after the fix.
// test_known_F<n>_...  a finding that was kept as a limit and is written down in docs/DESIGN.md. The test passes
//                      while the limit is still there.
// test_C_...           behaviour that was checked and found correct.
//
// Everything lives in one test contract on purpose: with via_ir every test contract that deploys the markets
// contract costs the compiler about a minute and a half.

/// @dev A governor target that tries to run its own queued call a second time from inside the first run.
contract Reenter {
    VeiledGovernor internal immutable governor;
    uint256 public runs;
    bool public again;

    constructor(VeiledGovernor governor_) {
        governor = governor_;
    }

    function poke() external {
        runs += 1;
        try governor.execute(address(this), abi.encodeCall(this.poke, ()), bytes32(0)) {
            again = true;
        } catch {}
    }
}

contract Review2Test is Base {
    uint64 internal constant BOND = 5e6;
    uint64 internal constant WINDOW = 1 days;
    uint64 internal constant DELAY = 72 hours;
    uint64 internal constant LONG = 7 days;
    uint64 internal constant R1 = 10e6; // reward on a first vote
    uint64 internal constant R2 = 7e6; // reward on a second vote

    EvidencePots internal pots;
    VeiledGovernor internal governor;
    ChainlinkResolver internal chainlink;
    SealedCourt internal court;
    MockFeed internal feed;
    uint64 internal t0;

    Account internal dave;
    Account internal erin;
    Account internal frank;
    Account internal gina;
    Account internal funder;
    Account internal rex; // adds rewards to court questions
    Account internal dina; // disputes
    Account internal multisig;
    Account internal guardian;

    function setUp() public override {
        super.setUp();
        t0 = uint64(block.timestamp);
        feed = new MockFeed();
        feed.push(60_000e8, t0 - 100); // round 1
        address[] memory feeds = new address[](1);
        feeds[0] = address(feed);
        chainlink = new ChainlinkResolver(admin.addr, feeds);
        court = new SealedCourt(IConfidentialToken(address(token)), BOND, 3, WINDOW, 1000e6);
        pots = new EvidencePots(VeiledMarkets(address(markets)), admin.addr);
        vm.startPrank(admin.addr);
        markets.setResolver(address(chainlink), true);
        markets.setResolver(address(court), true);
        vm.stopPrank();
        multisig = makeAccount("multisig");
        guardian = makeAccount("guardian");
        governor = new VeiledGovernor(address(markets), multisig.addr, guardian.addr, DELAY, LONG);

        dave = makeAccount("dave");
        erin = makeAccount("erin");
        frank = makeAccount("frank");
        gina = makeAccount("gina");
        funder = makeAccount("funder");
        rex = makeAccount("rex");
        dina = makeAccount("dina");
        Account[11] memory all = [alice, bob, carol, mallory, dave, erin, frank, gina, funder, rex, dina];
        for (uint256 i; i < all.length; ++i) {
            usdc.mint(all[i].addr, 100_000 * ONE);
            vm.startPrank(all[i].addr);
            usdc.approve(address(court), type(uint256).max);
            usdc.approve(address(pots), type(uint256).max);
            usdc.approve(address(markets), type(uint256).max);
            vm.stopPrank();
        }
    }

    // ---- shared helpers ----------------------------------------------------------------------------------------

    /// @dev Plain and confidential USDC together.
    function _wealth(address who) internal returns (uint256) {
        return usdc.balanceOf(who) + _cash(who);
    }

    function _end(uint256 market, uint8 outcome) internal {
        resolver.set(markets.getMarket(market).questionId, outcome);
        markets.resolve(market);
    }

    /// @dev The market's last price in basis points.
    function _priceBps(uint256 market) internal view returns (uint16) {
        return uint16((uint256(markets.getMarket(market).price) * 1e4) / 1e18);
    }

    /// @dev A pot whose prior is the market's price at this moment.
    function _openPot(uint256 market, uint64 stake, uint64 fee, uint64 subsidy) internal returns (uint256 potId) {
        uint16 prior = _priceBps(market); // read first: a prank is used up by the next call
        vm.prank(funder.addr);
        potId = pots.open(market, stake, fee, uint64(block.timestamp + 1 days), 10 minutes, prior, subsidy);
    }


    function _commit(uint256 potId, Account memory who, uint32 bps, bytes32 reasonsHash)
        internal
        returns (uint32 index)
    {
        (externalEuint32 enc, bytes memory proof) = encryptUint32(bps, address(pots), who.addr);
        vm.prank(who.addr);
        index = pots.commit(potId, enc, proof, reasonsHash);
    }

    function _commit(uint256 potId, Account memory who, uint32 bps) internal returns (uint32) {
        return _commit(potId, who, bps, bytes32(0));
    }

    function _scorePot(uint256 potId) internal {
        pots.sealScores(potId);
        if (pots.getPot(potId).scored) return;
        (bytes32 a, bytes32 b) = pots.scoreHandles(potId);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(a, b);
        pots.postScores(potId, pt.uint64At(0), pt.uint64At(1), proof);
    }

    function _vote(bytes32 id, Account memory who, uint8 choice) internal {
        (externalEuint8 enc, bytes memory proof) = encryptUint8(choice, address(court), who.addr);
        vm.prank(who.addr);
        court.vote(id, enc, proof);
    }

    /// @dev Opens and posts a vote's counts.
    function _count(bytes32 id) internal {
        court.sealTally(id);
        (bytes32 yes, bytes32 no) = court.tallyHandles(id);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(yes, no);
        court.finalize(id, pt.uint32At(0), pt.uint32At(1), proof);
    }

    function _handover() internal {
        vm.startPrank(admin.addr);
        markets.transferOwnership(address(governor));
        chainlink.transferOwnership(address(governor));
        pots.transferOwnership(address(governor));
        vm.stopPrank();
        governor.accept(address(markets));
        governor.accept(address(chainlink));
        governor.accept(address(pots));
    }

    // ============================================================================================================
    // F1  Evidence pots: an item was scored against a price one order sets. Fixed: one prior for the whole pot.
    // ============================================================================================================

    uint16 internal lowPrice;
    uint16 internal highPrice;
    int256 internal tradingResult; // what moving the price cost her, after the market has paid everybody

    /// @dev Mallory's own market at 50% with no fee, and somebody else's pot on it: stake 500, fee 5, subsidy 600,
    ///      prior 50%. Alice has sent a forecast of the prior: with hers there are three items, so the pot is scored.
    function _marketAndPot() internal returns (uint256 id, uint256 potId) {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 0);
        vm.prank(mallory.addr);
        id = markets.createMarket(p);
        potId = _openPot(id, 500 * ONE, 5 * ONE, 600 * ONE);
        _commit(potId, alice, 5000);
    }

    /// @dev She moves the price to about 10%, sends "50%", moves it to about 90%, sends "50%" again, moves it back.
    function _moveAndCommit(uint256 id, uint256 potId) internal {
        _order(mallory, id, 0, 4 * markets.getMarket(id).reserveNo, 0, 0); // to about 10%
        _run(id);
        lowPrice = _priceBps(id);
        _commit(potId, mallory, 5000);
        _order(mallory, id, 0, 0, 0, _no(id, mallory.addr)); // back to about 50%
        _run(id);
        _order(mallory, id, 4 * markets.getMarket(id).reserveYes, 0, 0, 0); // to about 90%
        _run(id);
        highPrice = _priceBps(id);
        _commit(potId, mallory, 5000);
        _order(mallory, id, 0, 0, _yes(id, mallory.addr), 0); // and back
        _run(id);
    }

    /// @dev Returns what she is up after everything is paid, and what the pot's funder is down.
    function _movedPrices(uint8 outcome) internal returns (int256 gain, uint256 funderLost) {
        uint256 before = _wealth(mallory.addr);
        (uint256 id, uint256 potId) = _marketAndPot();
        _moveAndCommit(id, potId);

        // the market ends and pays everybody. She is its creator: the pool and the noise fund she traded against
        // come back to her.
        _end(id, outcome);
        markets.redeem(id, mallory.addr);
        markets.payCreator(id);
        tradingResult = int256(_wealth(mallory.addr) + 2 * 505 * uint256(ONE)) - int256(before);

        _scorePot(potId);
        assertGt(pots.getPot(potId).lossMul, 0, "the pot was scored");
        pots.claim(potId, 1);
        pots.claim(potId, 2);
        uint256 funderBefore = _wealth(funder.addr);
        pots.refund(potId, funder.addr);
        funderLost = 600 * ONE - (_wealth(funder.addr) - funderBefore);
        gain = int256(_wealth(mallory.addr)) - int256(before);
    }

    /// The finding: an item was scored against the market's price at the moment it was sent, and one order sets that
    /// price. Two forecasts of 50%, one sent at a price of 10% and one at 90%, gained about 28% and lost about 12%
    /// of a stake whatever the answer was, out of the funder's subsidy; for the market's creator moving the price is
    /// free. Now every item of a pot is scored against the pot's prior, fixed when the pot opens: the same trades
    /// buy nothing, and she is out the two fees.
    function test_fixed_F1_pots_forecastsSentAtAMovedPrice_areScoredAgainstThePotsPrior_andGainNothing() public {
        uint256 snapshot = vm.snapshotState();
        (int256 gainYes, uint256 lostYes) = _movedPrices(1);
        assertLt(lowPrice, 1100, "she did move the price down");
        assertGt(highPrice, 8900, "and up");
        assertGt(tradingResult, -int256(uint256(ONE)), "moving the price cost the creator less than one USDC");
        vm.revertToState(snapshot);
        (int256 gainNo, uint256 lostNo) = _movedPrices(2);

        assertLe(gainYes, -int256(10 * uint256(ONE)) + 1, "if YES she is out the two fees");
        assertLe(gainNo, -int256(10 * uint256(ONE)) + 1, "if NO as well");
        assertGe(gainYes, -int256(11 * uint256(ONE)));
        assertGe(gainNo, -int256(11 * uint256(ONE)));
        assertEq(lostYes, 0, "the funder has the whole subsidy back");
        assertEq(lostNo, 0);
    }

    // ============================================================================================================
    // F2  Markets: ending the market before the last batch clears refunds it
    // ============================================================================================================

    /// @dev A price market whose trading ends at its resolve time (the contract accepts that). Mallory buys YES in
    ///      the last second. Returns what she is up after redeeming.
    function _lastSecondOrder(bool flips) internal returns (int256 gain) {
        uint64 at = t0 + 900;
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(feed), int256(60_500e8), at);
        p.tradingEnds = at;
        p.resolveBy = at + 2 hours;
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        bytes32 q = markets.getMarket(id).questionId;

        vm.warp(at - 600);
        feed.push(61_000e8, at - 600); // round 2: above the strike, and very likely the round that is live at `at`
        vm.warp(at - 1);
        uint64 before = _cash(mallory.addr);
        _order(mallory, id, 500 * ONE, 0, 0, 0);

        vm.warp(at);
        if (flips) feed.push(60_000e8, at); // round 3, at the resolve time itself: below the strike after all
        // she cannot take the order back ...
        vm.prank(mallory.addr);
        vm.expectRevert(VeiledMarkets.TradingClosed.selector);
        markets.cancelOrder(id);
        markets.sealBatch(id); // the keeper seals at once; the totals take a while to come back

        vm.warp(at + 30);
        feed.push(60_100e8, at + 30); // the next round proves which round was live at `at`
        if (flips) {
            // ... and she cannot end the market before the totals are back, which used to refund the batch
            vm.startPrank(mallory.addr);
            chainlink.settle(q, 3);
            vm.expectRevert(VeiledMarkets.BatchPending.selector);
            markets.resolve(id);
            vm.warp(at + 2 hours + 1);
            vm.expectRevert(VeiledMarkets.BatchPending.selector);
            markets.cancelUnresolved(id);
            vm.stopPrank();
            // the totals arrive, her order is filled like any other, and only then the market ends
            _clear(id, 1);
            markets.resolve(id);
            assertEq(markets.getMarket(id).outcome, 2);
            assertEq(uint8(markets.getBatch(id, 1).state), uint8(VeiledMarkets.BatchState.Cleared));
        } else {
            _clear(id, 1);
            chainlink.settle(q, 2);
            markets.resolve(id);
            assertEq(markets.getMarket(id).outcome, 1);
        }
        markets.redeem(id, mallory.addr);
        gain = int256(uint256(_cash(mallory.addr))) - int256(uint256(before));
    }

    /// The finding: "once trading has ended an order stays in its batch", yet resolve() refunded every batch that
    /// had not cleared, and anyone may call it the moment the answer is in. An order of the last batch won when it
    /// was right and was handed back when it was wrong. Now a market cannot end while a batch is pending.
    function test_fixed_F2_market_cannotEndBeforeTheLastBatchClears_soALosingOrderIsNotHandedBack() public {
        uint256 snapshot = vm.snapshotState();
        int256 right = _lastSecondOrder(false);
        vm.revertToState(snapshot);
        int256 wrong = _lastSecondOrder(true);

        emit log_named_int("500 USDC of YES, answer YES: gain", right);
        emit log_named_int("500 USDC of YES, answer NO:  gain", wrong);
        assertGt(right, int256(200 * uint256(ONE)), "the order is filled when it wins");
        assertLt(wrong, -int256(490 * uint256(ONE)), "and when it loses");
    }

    /// The other half: a batch that nobody has sealed yet blocks the end as well, anyone can seal it, and a batch
    /// whose totals never come is refunded after a day, so that the market still ends.
    function test_fixed_F2_market_anOpenBatchWithOrdersBlocksTheEnd_andAStaleOneIsRefundedAfterADay() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        uint64 ends = markets.getMarket(id).tradingEnds;
        vm.warp(ends);
        resolver.set(markets.getMarket(id).questionId, 1);

        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id); // open, with an order
        vm.prank(mallory.addr); // anyone seals it
        markets.sealBatch(id);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id); // sealed, totals not back

        // the totals never come
        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(VeiledMarkets.NotStale.selector);
        markets.voidStaleBatch(id);
        vm.warp(block.timestamp + 1);
        markets.voidStaleBatch(id);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 1);

        uint64 before = _cash(alice.addr);
        address[] memory one = new address[](1);
        one[0] = alice.addr;
        markets.settle(id, one);
        assertEq(_cash(alice.addr) - before, 100 * ONE, "her order comes back whole");
    }

    // ============================================================================================================
    // F3  Evidence pots: no way out when the two sums never come back
    // ============================================================================================================

    /// The finding: a sealed batch is refunded after a day (voidStaleBatch) and a sealed tally is voided after a
    /// day (voidStaleTally), but a pot whose score sums were never posted had nothing like it: stakes and subsidy
    /// stayed locked. Now anyone can end such a pot after a day, and everything goes back.
    function test_fixed_F3_pots_whenTheScoreSumsNeverComeBack_everythingGoesBackAfterADay() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 10 * ONE, ONE / 10, 100 * ONE);
        _commit(potId, alice, 8000);
        _commit(potId, bob, 2000);
        _commit(potId, carol, 6000);
        vm.warp(block.timestamp + 1 days);
        _end(market, 1);
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.voidStaleScores(potId); // nothing sealed yet
        pots.sealScores(potId);

        // the key management network does not answer
        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(EvidencePots.TooEarly.selector);
        pots.voidStaleScores(potId);
        vm.expectRevert(EvidencePots.NotScored.selector);
        pots.claim(potId, 0);
        vm.warp(block.timestamp + 1);
        vm.prank(mallory.addr); // anyone
        pots.voidStaleScores(potId);
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.voidStaleScores(potId);

        // sums that turn up afterwards change nothing
        (bytes32 a, bytes32 b) = pots.scoreHandles(potId);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(a, b);
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.postScores(potId, pt.uint64At(0), pt.uint64At(1), proof);

        Account[3] memory senders = [alice, bob, carol];
        for (uint32 i; i < 3; ++i) {
            uint64 was = _cash(senders[i].addr);
            pots.claim(potId, i);
            assertEq(_cash(senders[i].addr) - was, 10 * ONE, "the stake, whatever the forecast was");
        }
        uint64 funderBefore = _cash(funder.addr);
        pots.refund(potId, funder.addr);
        assertEq(_cash(funder.addr) - funderBefore, 100 * ONE, "the whole subsidy");
        assertEq(pots.seed(), 3 * (ONE / 10), "the fees have no funder to go back to");
        assertEq(_cash(address(pots)), pots.seed());
    }

    // ============================================================================================================
    // F4  The market's deadline against the court and the feed
    // ============================================================================================================

    uint64 internal aliceYes;
    uint64 internal aliceGot;

    /// @dev A court market with the earliest `resolveBy` the contract accepts: voting closes, a day to dispute, a
    ///      second vote as long as the first, and a day for each of the two counts.
    function _courtMarket() internal returns (uint256 id, uint64 answersBy) {
        uint64 closes = t0 + 2 days;
        answersBy = closes + WINDOW + 1 days + 2 days;
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.tradingEnds = t0 + 1 days;
        p.resolverData = abi.encode(t0 + 1 days, closes);
        p.resolveBy = answersBy - 1;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);
        p.resolveBy = answersBy;
        vm.prank(creator.addr);
        id = markets.createMarket(p);
    }

    /// @dev YES is voted, the count is posted `late` after voting closes, and it is disputed in the last second of
    ///      the window. The second vote says YES too. Returns the second vote, still open for a day.
    function _votedAndDisputed(bytes32 q, uint64 late) internal returns (bytes32 second) {
        vm.warp(t0 + 1 days);
        _vote(q, bob, 1);
        _vote(q, carol, 1);
        _vote(q, dave, 1);
        vm.warp(t0 + 2 days + late);
        _count(q);
        vm.warp(block.timestamp + WINDOW - 1);
        vm.prank(mallory.addr);
        second = court.dispute(q);
        _vote(second, erin, 1);
        _vote(second, frank, 1);
        _vote(second, gina, 1);
    }

    /// @dev The second vote's count is posted `secondLate` after it closes. Returns the market's outcome and the
    ///      court's last word.
    function _disputedMarket(uint64 firstLate, uint64 secondLate) internal returns (uint8, uint8 courtOutcome) {
        (uint256 id, uint64 answersBy) = _courtMarket();
        bytes32 q = markets.getMarket(id).questionId;
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        aliceYes = _yes(id, alice.addr);

        bytes32 second = _votedAndDisputed(q, firstLate);
        uint64 counted = uint64(block.timestamp) + 1 days + secondLate;
        if (counted > answersBy) {
            vm.warp(answersBy + 1);
            vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
            markets.resolve(id);
            vm.prank(mallory.addr);
            markets.cancelUnresolved(id);
            vm.warp(counted);
            _count(second);
        } else {
            vm.warp(counted);
            _count(second);
            markets.resolve(id);
        }
        (, courtOutcome) = court.resultOf(q);
        uint64 before = _cash(alice.addr);
        markets.redeem(id, alice.addr);
        aliceGot = _cash(alice.addr) - before;
        return (markets.getMarket(id).outcome, courtOutcome);
    }

    /// The finding: `answersBy` held only when each of the two counts was posted within an hour of its vote closing,
    /// while the court itself gives a count a day (STALE_AFTER). One count three hours late and a dispute in the
    /// last second, and the market was cancelled as INVALID a few hours before the court said YES. Now the market
    /// waits a day for each count: as long as the court itself does before a count is given up.
    function test_fixed_F4_court_countsUpToADayLate_andALastSecondDispute_stillReachTheMarket() public {
        uint256 snapshot = vm.snapshotState();
        (uint8 m, uint8 c) = _disputedMarket(3 hours, 0);
        assertEq(c, 1, "the court's last word is YES");
        assertEq(m, 1, "and the market takes it");
        assertEq(aliceGot, aliceYes, "YES holders are paid one a share");
        vm.revertToState(snapshot);

        // each count on the last second before anyone could void it as stale
        (m, c) = _disputedMarket(1 days - 1, 1 days - 1);
        assertEq(c, 1);
        assertEq(m, 1);
        assertEq(aliceGot, aliceYes);
    }

    /// What is left of it: nothing forces anybody to ask for a count (sealTally has no deadline; anyone may call
    /// it, and the keeper does). When nobody does for more than two days in all, the market is cancelled before the
    /// court's last word and pays the last price.
    function test_known_F4_court_whenNobodyAsksForACountForDays_theMarketIsCancelledBeforeTheLastWord() public {
        (uint8 m, uint8 c) = _disputedMarket(2 days + 1 hours, 0);
        assertEq(c, 1, "the court's last word is YES");
        assertEq(m, 3, "the market was already cancelled as INVALID");
        assertLt(aliceGot, (uint256(aliceYes) * 60) / 100, "YES holders are paid the last price, not one a share");
    }

    /// The same deadline on a price market: cancelUnresolved takes the resolver's answer only if somebody has
    /// submitted the round. The round is in the feed for two hours; the side that lost cancels first.
    function test_known_F4_chainlink_anAnswerThatIsInTheFeed_butWasNotSubmitted_isLostAtTheDeadline() public {
        uint64 at = t0 + 900;
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(feed), int256(59_000e8), at); // round 1 says 60,000: YES
        p.tradingEnds = t0 + 600;
        p.resolveBy = at + 2 hours;
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        bytes32 q = markets.getMarket(id).questionId;
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 0, 100 * ONE, 0, 0);
        _run(id);
        uint64 bobNo = _no(id, bob.addr);

        vm.warp(at + 30);
        feed.push(60_200e8, at + 30); // the feed has reported again: round 1 can be submitted from here on
        vm.warp(at + 2 hours + 1);
        vm.prank(bob.addr);
        markets.cancelUnresolved(id);
        assertEq(markets.getMarket(id).outcome, 3);

        chainlink.settle(q, 1);
        (bool resolved, uint8 answer) = chainlink.resultOf(q);
        assertTrue(resolved);
        assertEq(answer, 1, "the feed's answer was YES all along");
        uint64 before = _cash(bob.addr);
        markets.redeem(id, bob.addr);
        assertGt(_cash(bob.addr) - before, (uint256(bobNo) * 40) / 100, "the losing side is paid the last price");
    }

    // ============================================================================================================
    // F5  Evidence pots: the two score sums open single forecasts
    // ============================================================================================================

    /// The finding: "no single forecast is opened", and the crowd forecast waits for three items, but the two sums
    /// that decide the payments did not. With one item, or one item on a side, a sum was that item's credit, and
    /// anyone could work the forecast out. Now a pot that fewer than three items joined is not scored at all:
    /// nothing is opened, every stake and the whole subsidy go back.
    function test_fixed_F5_pots_aPotWithFewerThanThreeItems_opensNothing_andReturnsEverything() public {
        uint256 market = _newMarket(); // price 50%
        uint256 one = _openPot(market, 10 * ONE, ONE / 10, 100 * ONE);
        _commit(one, alice, 7300);
        uint256 two = _openPot(market, 10 * ONE, ONE / 10, 100 * ONE);
        _commit(two, alice, 6100);
        _commit(two, bob, 2100);
        vm.warp(block.timestamp + 1 days);
        _end(market, 1);
        pots.sealScores(one);
        pots.sealScores(two);

        uint256[2] memory ids = [one, two];
        for (uint256 i; i < 2; ++i) {
            EvidencePots.Pot memory p = pots.getPot(ids[i]);
            assertTrue(p.scored, "settled at once");
            assertFalse(p.scoresSealed, "with nothing sent for decryption");
            (bytes32 upHandle, bytes32 allHandle) = pots.scoreHandles(ids[i]);
            assertFalse(_isPublic(euint64.wrap(upHandle)), "the sum over the items above the prior stays sealed");
            assertFalse(_isPublic(euint64.wrap(allHandle)), "and the sum over all of them");
            vm.expectRevert(EvidencePots.AlreadyDone.selector);
            pots.postScores(ids[i], 0, 0, "");
        }
        assertFalse(pots.getItems(one, 0, 1)[0].published);

        uint64 before = _cash(alice.addr);
        pots.claim(one, 0);
        pots.claim(two, 0);
        assertEq(_cash(alice.addr) - before, 20 * ONE, "a forecast of 73% and one of 61%, YES won: only the stakes");
        before = _cash(funder.addr);
        pots.refund(one, funder.addr);
        pots.refund(two, funder.addr);
        assertEq(_cash(funder.addr) - before, 200 * ONE);
    }

    // ============================================================================================================
    // F6  Evidence pots: reasons that cannot be published
    // ============================================================================================================

    /// The finding: an item with reasons was paid only once they were public, and reasons longer than MAX_REASONS
    /// (or lost) can never be published: stake and gain stayed in the contract for good. Now such an item is paid
    /// thirty days after the pot was scored. Publishing is still the fast way.
    function test_fixed_F6_pots_reasonsThatCannotBePublished_delayTheItem_theyDoNotLockIt() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 10 * ONE, ONE / 10, 100 * ONE);
        bytes memory text = new bytes(8001); // one byte over MAX_REASONS; commit() only sees the hash
        uint32 a = _commit(potId, alice, 8000, keccak256(text));
        uint32 b = _commit(potId, bob, 5000);
        uint32 c = _commit(potId, carol, 5000);
        vm.warp(block.timestamp + 1 days);
        _end(market, 1);
        _scorePot(potId);
        pots.claim(potId, b);
        pots.claim(potId, c);
        pots.refund(potId, funder.addr);

        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.publishReasons(potId, a, string(text));
        vm.warp(pots.getPot(potId).scoredAt + 30 days - 1);
        vm.expectRevert(EvidencePots.ReasonsNotPublished.selector);
        pots.claim(potId, a);

        vm.warp(block.timestamp + 1);
        uint64 before = _cash(alice.addr);
        pots.claim(potId, a);
        // a stake of 10 and a gain of 21% of it
        assertApproxEqAbs(_cash(alice.addr) - before, (121 * uint256(ONE)) / 10, 2);
        assertLe(_cash(address(pots)) - pots.seed(), 8, "nothing but dust is left outside the seed");
    }

    // ============================================================================================================
    // F7  Evidence pots: reading one forecast costs nothing in a pot without a fee
    // ============================================================================================================

    /// The design names this limit ("a party that sends every other forecast in an opening can work out the
    /// remaining one") and its price ("it costs them the fees"). The finding: the fee could be zero, and a forecast
    /// above 10,000 is scored at exactly nothing, so the price was nothing. Now a pot's fee is at least a hundredth
    /// of its stake. The limit itself stays: whoever pays for every other item of an opening reads the one left.
    function test_known_F7_pots_readingAnothersForecast_costsTheFees() public {
        uint256 market = _newMarket(); // price 50%
        vm.prank(funder.addr);
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, 10 * ONE, 0, uint64(block.timestamp + 1 days), 10 minutes, 5000, 100 * ONE);

        uint64 fee = ONE / 10; // the least a pot with a stake of 10 can ask
        uint256 potId = _openPot(market, 10 * ONE, fee, 100 * ONE);
        uint256 before = _wealth(mallory.addr);
        for (uint256 i; i < 3; ++i) {
            _commit(potId, mallory, 10_001);
        }
        pots.sealForecast(potId);
        uint64 first = decryptPublic(euint64.wrap(pots.getPot(potId).pendingSum));

        uint32 victim = _commit(potId, alice, 7300);
        _commit(potId, mallory, 10_001);
        _commit(potId, mallory, 10_001);
        vm.warp(block.timestamp + 10 minutes);
        pots.sealForecast(potId);
        uint64 second = decryptPublic(euint64.wrap(pots.getPot(potId).pendingSum));
        assertEq(second - first - 2 * 5000, 7300, "alice's sealed forecast, minutes after she sent it");

        vm.warp(block.timestamp + 1 days);
        _end(market, 1);
        _scorePot(potId);
        for (uint32 i; i < 6; ++i) {
            if (i != victim) pots.claim(potId, i);
        }
        assertEq(before - _wealth(mallory.addr), 5 * uint256(fee), "five stakes back, five fees gone");
    }

    // ============================================================================================================
    // F8, F9  Governor
    // ============================================================================================================

    /// The finding: the resolver allowlist waited seven days and the feed allowlist 72 hours, while a feed decides
    /// every new price market that names it, exactly as a resolver would. Now both wait seven days. What a feed
    /// can do is unchanged, and it is why the list is guarded.
    function test_fixed_F8_governor_theFeedAllowlistWaitsSevenDays_becauseAFeedDecidesLikeAResolver() public {
        _handover();
        MockFeed written = new MockFeed(); // any contract with the two functions; this one takes rounds from anyone
        bytes memory data = abi.encodeCall(ChainlinkResolver.setFeed, (address(written), true));
        assertEq(governor.delayOf(address(chainlink), data), LONG);
        assertEq(
            governor.delayOf(address(markets), abi.encodeCall(VeiledMarkets.setResolver, (address(written), true))),
            LONG
        );
        vm.prank(multisig.addr);
        governor.schedule(address(chainlink), data, bytes32(0));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(chainlink), data, bytes32(0));
        vm.warp(block.timestamp + LONG - DELAY);
        governor.execute(address(chainlink), data, bytes32(0));

        uint64 at = uint64(block.timestamp + 900);
        written.push(60_000e8, block.timestamp);
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(written), int256(61_000e8), at);
        p.tradingEnds = at - 300;
        p.resolveBy = at + 2 hours;
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);

        vm.warp(at + 1);
        written.push(1e8, at); // round 2
        written.push(1e8, at + 1); // round 3
        chainlink.settle(markets.getMarket(id).questionId, 2);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 2, "whoever writes the feed writes the answer");
    }

    /// The finding: an expired call still read as scheduled and blocked its own id until it was cancelled, and a
    /// call to an address without code "ran". Now an expired call gives its place back and such a target is refused.
    function test_fixed_F9_governor_anExpiredCallFreesItsSlot_andACallToNoCodeIsRefused() public {
        _handover();
        bytes memory data = abi.encodeCall(ChainlinkResolver.setFeed, (address(feed), false));
        vm.prank(multisig.addr);
        bytes32 id = governor.schedule(address(chainlink), data, bytes32(0));
        vm.warp(block.timestamp + LONG + governor.GRACE() + 1);
        vm.expectRevert(VeiledGovernor.Expired.selector);
        governor.execute(address(chainlink), data, bytes32(0));
        vm.prank(multisig.addr);
        governor.schedule(address(chainlink), data, bytes32(0));
        assertEq(governor.readyAt(id), block.timestamp + LONG, "queued again, with its whole delay");

        vm.prank(multisig.addr);
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        governor.schedule(address(0xBADBAD), data, bytes32(0));
        assertTrue(chainlink.feedAllowed(address(feed)));
    }

    // ============================================================================================================
    // C  Governor: checked and found correct
    // ============================================================================================================

    function test_C_governor_aCallRunsOnce_insideItsWindow_withoutValue_andNotByReentering() public {
        _handover();
        bytes memory data = abi.encodeCall(ChainlinkResolver.setFeed, (address(0xFEED), true));
        vm.prank(multisig.addr);
        bytes32 id = governor.schedule(address(chainlink), data, bytes32(0));
        uint64 at = governor.readyAt(id);
        assertEq(at, block.timestamp + LONG);

        vm.warp(at - 1);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(chainlink), data, bytes32(0));
        // the guardian cannot run it or schedule; it can cancel a call to another contract at any moment, and
        // never one to the governor itself
        vm.startPrank(guardian.addr);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(chainlink), data, bytes32(0));
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.schedule(address(chainlink), data, bytes32(uint256(1)));
        vm.stopPrank();

        // the last second of the grace period; value cannot ride along and the governor cannot be sent any
        vm.warp(at + governor.GRACE());
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(governor).call{value: 1}(
            abi.encodeCall(VeiledGovernor.execute, (address(chainlink), data, bytes32(0)))
        );
        assertFalse(ok, "execute takes no value");
        (ok,) = address(governor).call{value: 1}("");
        assertFalse(ok, "no receive function");
        governor.execute(address(chainlink), data, bytes32(0));
        assertTrue(chainlink.feedAllowed(address(0xFEED)));
        vm.expectRevert(VeiledGovernor.NotScheduled.selector);
        governor.execute(address(chainlink), data, bytes32(0));

        // a target that calls execute() again for its own call gets nothing: the entry is gone before the call
        Reenter target = new Reenter(governor);
        bytes memory poke = abi.encodeCall(Reenter.poke, ());
        vm.prank(multisig.addr);
        governor.schedule(address(target), poke, bytes32(0));
        vm.warp(block.timestamp + DELAY);
        governor.execute(address(target), poke, bytes32(0));
        assertEq(target.runs(), 1);
        assertFalse(target.again());

        // every call to the governor itself waits the long delay, whatever it is, and so do the four selectors
        // on any target. What is left in the short class: the pots' seed and a pause through the queue.
        assertEq(governor.delayOf(address(chainlink), data), LONG);
        assertEq(governor.delayOf(address(governor), abi.encodeCall(VeiledGovernor.accept, (address(markets)))), LONG);
        assertEq(governor.delayOf(address(governor), abi.encodeCall(VeiledGovernor.unpause, ())), LONG);
        assertEq(governor.delayOf(address(governor), abi.encodeCall(VeiledGovernor.setAdmin, (mallory.addr))), LONG);
        assertEq(governor.delayOf(address(pots), abi.encodeCall(Ownable.transferOwnership, (mallory.addr))), LONG);
        assertEq(governor.delayOf(address(chainlink), abi.encodeCall(Ownable.renounceOwnership, ())), LONG);
        assertEq(governor.delayOf(address(pots), abi.encodeCall(EvidencePots.seedPot, (1, 1))), DELAY);
        assertEq(governor.delayOf(address(markets), abi.encodeCall(VeiledMarkets.setPaused, (true))), DELAY);
    }

    function test_C_governor_ownershipMovesInTwoSteps_andAcceptCannotLoseIt() public {
        _handover();
        // accept() for a contract that has offered nothing fails; anyone may try
        vm.prank(mallory.addr);
        vm.expectRevert();
        governor.accept(address(markets));
        assertEq(markets.owner(), address(governor));

        // the queue offers the markets to carol: seven days, and the governor owns them until she accepts
        bytes memory move = abi.encodeCall(Ownable.transferOwnership, (carol.addr));
        vm.prank(multisig.addr);
        governor.schedule(address(markets), move, bytes32(0));
        vm.warp(block.timestamp + LONG - 1);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(markets), move, bytes32(0));
        vm.warp(block.timestamp + 1);
        governor.execute(address(markets), move, bytes32(0));
        assertEq(markets.owner(), address(governor));
        assertEq(markets.pendingOwner(), carol.addr);
        vm.prank(guardian.addr);
        governor.pause();
        assertTrue(markets.paused());

        // once she has accepted, the governor's pause and unpause fail instead of acting on a contract it lost
        vm.prank(carol.addr);
        markets.acceptOwnership();
        vm.prank(multisig.addr);
        vm.expectRevert();
        governor.unpause();
        vm.prank(carol.addr);
        markets.setPaused(false);
        assertFalse(markets.paused());
    }

    // ============================================================================================================
    // C  Evidence pots: checked and found correct
    // ============================================================================================================

    /// A pot with no items, a pot on a market that is cancelled after its deadline, a pot with a winner and a
    /// loser, and a pot that got the seed and gave nothing away: each ends, each pays what the rules say, and
    /// what stays in the contract is the seed and a few units of rounding.
    function test_C_pots_everyPotEnds_andTheContractKeepsOnlyTheSeedAndDust() public {
        uint256[4] memory market; // no items, cancelled, decided, seeded
        uint256[4] memory pot;
        uint256[3] memory was; // funder, alice, bob
        was[0] = _wealth(funder.addr);
        for (uint256 i; i < 3; ++i) {
            market[i] = _newMarket();
            pot[i] = _openPot(market[i], 10 * ONE, ONE, 100 * ONE);
        }
        _commit(pot[1], alice, 9000);
        _commit(pot[2], alice, 8000);
        _commit(pot[2], bob, 2000);
        _commit(pot[2], carol, 5000); // the prior: a third item, so that the pot is scored
        (was[1], was[2]) = (_wealth(alice.addr), _wealth(bob.addr));

        // no items: the whole subsidy goes back
        _end(market[0], 1);
        _scorePot(pot[0]);
        pots.refund(pot[0], funder.addr);
        assertEq(_wealth(funder.addr), was[0] - 200 * ONE);
        assertEq(pots.seed(), 0);

        // one winner, one loser
        _end(market[2], 1);
        _scorePot(pot[2]);
        pots.claim(pot[2], 0);
        pots.claim(pot[2], 1);
        pots.claim(pot[2], 2);
        pots.refund(pot[2], funder.addr);
        assertApproxEqAbs(_wealth(alice.addr) - was[1], 10 * ONE + (10 * ONE * 21) / 100, 2);
        assertApproxEqAbs(_wealth(bob.addr) - was[2], 10 * ONE - (10 * ONE * 39) / 100, 2);

        // nobody resolves the market: after its deadline anyone cancels it, and the pot settles at once
        vm.warp(markets.getMarket(market[1]).resolveBy + 1);
        markets.cancelUnresolved(market[1]);
        assertEq(markets.getMarket(market[1]).outcome, 3);
        (was[0], was[1]) = (_wealth(funder.addr), _wealth(alice.addr));
        pots.sealScores(pot[1]);
        pots.claim(pot[1], 0);
        pots.refund(pot[1], funder.addr);
        assertEq(_wealth(alice.addr) - was[1], 10 * ONE, "the stake comes back");
        assertEq(_wealth(funder.addr) - was[0], 100 * ONE, "and the whole subsidy");

        uint64 seed = pots.seed();
        assertGt(seed, 4 * ONE, "bob's forfeit and the fees");
        assertGe(_cash(address(pots)), seed);
        assertLe(_cash(address(pots)) - seed, 8, "nothing but rounding is left besides the seed");

        // the seed goes into a pot nobody gains from, and comes back whole
        market[3] = _newMarket();
        pot[3] = _openPot(market[3], 10 * ONE, ONE, 100 * ONE);
        vm.prank(admin.addr);
        pots.seedPot(pot[3], seed);
        assertEq(pots.seed(), 0);
        _end(market[3], 2);
        _scorePot(pot[3]);
        was[0] = _wealth(funder.addr);
        pots.refund(pot[3], funder.addr);
        assertEq(_wealth(funder.addr) - was[0], 100 * ONE);
        assertEq(pots.seed(), seed);
        assertLe(_cash(address(pots)) - seed, 8);
    }

    /// The four running score sums are readable by nobody; only the pair for the outcome that happened is opened;
    /// what an item was paid is readable by its sender alone.
    function test_C_pots_whoCanReadTheSumsAndThePayments() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 10 * ONE, ONE / 10, 100 * ONE);
        _commit(potId, alice, 8000);
        _commit(potId, bob, 2000);
        _commit(potId, carol, 6000);

        // while the market runs the view returns the pair for NO
        (bytes32 noUp, bytes32 noAll) = pots.scoreHandles(potId);
        Account[4] memory readers = [alice, funder, admin, mallory];
        for (uint256 i; i < readers.length; ++i) {
            assertFalse(_canRead(euint64.wrap(noUp), address(pots), readers[i]));
            assertFalse(_canRead(euint64.wrap(noAll), address(pots), readers[i]));
        }
        assertFalse(_isPublic(euint64.wrap(noUp)));
        assertFalse(_isPublic(euint64.wrap(noAll)));

        vm.warp(block.timestamp + 1 days);
        _end(market, 1);
        _scorePot(potId);
        (bytes32 yesUp, bytes32 yesAll) = pots.scoreHandles(potId);
        assertTrue(_isPublic(euint64.wrap(yesUp)));
        assertTrue(_isPublic(euint64.wrap(yesAll)));
        assertFalse(_isPublic(euint64.wrap(noUp)), "the sums for the outcome that did not happen stay sealed");
        assertFalse(_isPublic(euint64.wrap(noAll)));

        vm.prank(mallory.addr); // anyone may call claim for an item; the caller learns nothing
        pots.claim(potId, 0);
        euint64 paid = pots.getItems(potId, 0, 1)[0].paid;
        assertTrue(_canRead(paid, address(pots), alice));
        assertFalse(_canRead(paid, address(pots), mallory));
        assertFalse(_canRead(paid, address(pots), funder));
        assertFalse(_isPublic(paid));
    }

    // ============================================================================================================
    // C  Markets: an order left at the end of trading
    // ============================================================================================================

    function test_C_market_anOrderLeftAtTheEndOfTrading_alwaysHasAWayOut() public {
        // nobody sealed the last batch: the market waits for it, anyone seals it, and the order trades
        uint256 a = _newMarket();
        uint64 aliceCash = _cash(alice.addr);
        _order(alice, a, 100 * ONE, 0, 0, 0);
        vm.warp(markets.getMarket(a).tradingEnds);
        vm.prank(alice.addr);
        vm.expectRevert(VeiledMarkets.TradingClosed.selector);
        markets.cancelOrder(a);
        resolver.set(markets.getMarket(a).questionId, 2);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(a);
        _clear(a, _seal(a));
        markets.resolve(a);
        markets.redeem(a, alice.addr);
        assertEq(_cash(alice.addr), aliceCash - 100 * ONE, "she bought YES and the answer was NO");

        // a paused market whose earlier batch never got its totals: that batch is refunded after a day, the last
        // batch can then be sealed by anyone, and it clears
        uint256 b = _newMarket();
        uint64 bobCash = _cash(bob.addr);
        _order(bob, b, 50 * ONE, 0, 0, 0);
        _seal(b);
        _order(carol, b, 0, 70 * ONE, 0, 0);
        vm.prank(admin.addr);
        markets.setPaused(true);
        vm.warp(markets.getMarket(b).tradingEnds);
        vm.prank(carol.addr);
        vm.expectRevert(VeiledMarkets.TradingClosed.selector);
        markets.cancelOrder(b);
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector);
        markets.sealBatch(b);
        markets.voidStaleBatch(b);
        uint32 last = _seal(b);
        _clear(b, last);
        address[] memory two = new address[](2);
        (two[0], two[1]) = (bob.addr, carol.addr);
        markets.settle(b, two);
        assertEq(_cash(bob.addr), bobCash, "the stale batch came back");
        assertGt(_no(b, carol.addr), 70 * ONE, "the last batch traded");
    }

    // ============================================================================================================
    // C  The court: every first result with every second result
    // ============================================================================================================

    struct CourtRun {
        uint8 first;
        uint8 second;
        string tag;
        address[7] who; // three first voters, four second voters
        uint8[] b1; // the first vote's ballots
        uint8[] b2; // the second vote's ballots
        uint256[9] before; // wealth of the seven voters, the disputer and the reward funder
        bytes32 q;
        bytes32 c;
        uint64 d; // the dispute bond
        uint8 o1; // what the first count said
        uint8 o2; // what the second vote votes for
        uint8 fin; // the last word
        bool refunded1;
        bool refunded2;
        bool bondBack;
        uint256 share1;
        uint256 share2;
    }

    function _agrees(uint8 ballot, uint8 outcome) internal pure returns (bool) {
        return outcome == 3 ? ballot != 1 && ballot != 2 : ballot == outcome;
    }

    function _ballots(uint8 a, uint8 b, uint8 c, uint8 d, uint256 n) internal pure returns (uint8[] memory list) {
        uint8[4] memory all = [a, b, c, d];
        list = new uint8[](n);
        for (uint256 i; i < n; ++i) {
            list[i] = all[i];
        }
    }

    /// @dev first: 0 YES, 1 NO, 2 INVALID by vote, 3 tie, 4 below quorum, 5 voided as stale
    function _firstBallots(uint8 first) internal pure returns (uint8[] memory) {
        if (first == 0) return _ballots(1, 1, 2, 0, 3);
        if (first == 1) return _ballots(2, 2, 1, 0, 3);
        if (first == 2) return _ballots(3, 3, 1, 0, 3);
        if (first == 3) return _ballots(1, 2, 3, 0, 3);
        if (first == 4) return _ballots(1, 2, 0, 0, 2);
        return _ballots(1, 1, 2, 0, 3);
    }

    /// @dev second: 1 confirms, 2 overturns for an answer one first voter gave, 3 overturns for an answer no first
    ///      voter gave, 4 ties, 5 below quorum, 6 voided as stale
    function _secondBallots(uint8 first, uint8 second) internal pure returns (uint8[] memory list, uint8 o2) {
        uint8 o1 = first == 0 ? 1 : first == 1 ? 2 : 3;
        if (second == 1) o2 = o1;
        else if (second == 2) o2 = first == 0 ? 2 : 1;
        else if (second == 3) o2 = first <= 1 ? 3 : 2;
        if (second <= 3) return (_ballots(o2, o2, o2, o2 == 1 ? 2 : 1, 4), o2);
        if (second == 4) return (_ballots(1, 1, 2, 2, 4), 0);
        if (second == 5) return (_ballots(2, 0, 0, 0, 1), 0);
        return (_ballots(2, 2, 2, 0, 3), 0);
    }

    function _voteAs(bytes32 id, address who, uint8 choice) internal {
        (externalEuint8 enc, bytes memory proof) = encryptUint8(choice, address(court), who);
        vm.prank(who);
        court.vote(id, enc, proof);
    }

    function _notFinal(CourtRun memory r) internal {
        (bool resolved, uint8 outcome) = court.resultOf(r.q);
        assertFalse(resolved, r.tag);
        assertEq(outcome, 0, r.tag);
        vm.expectRevert(SealedCourt.NotFinal.selector);
        court.claim(r.q, alice.addr);
    }

    function _courtStart(uint8 first, uint8 second) internal returns (CourtRun memory r) {
        r.first = first;
        r.second = second;
        r.tag = string.concat("first ", vm.toString(uint256(first)), ", second ", vm.toString(uint256(second)));
        r.who = [alice.addr, bob.addr, carol.addr, dave.addr, erin.addr, frank.addr, gina.addr];
        r.b1 = _firstBallots(first);
        if (second != 0) (r.b2, r.o2) = _secondBallots(first, second);
        r.o1 = first == 0 ? 1 : first == 1 ? 2 : 3;
        r.refunded1 = first >= 3;
        r.refunded2 = second >= 4;
        r.fin = second == 2 || second == 3 ? r.o2 : r.o1;
        for (uint256 i; i < 7; ++i) {
            r.before[i] = _wealth(r.who[i]);
        }
        r.before[7] = _wealth(dina.addr);
        r.before[8] = _wealth(rex.addr);
    }

    function _courtFirstVote(CourtRun memory r) internal {
        (r.q,,) = court.open(abi.encode(t0 + 100, t0 + 200));
        vm.prank(rex.addr);
        court.addReward(r.q, R1);
        vm.warp(t0 + 100);
        for (uint256 i; i < r.b1.length; ++i) {
            _voteAs(r.q, r.who[i], r.b1[i]);
        }
        vm.warp(t0 + 200);
        if (r.first <= 3) {
            _count(r.q);
        } else {
            court.sealTally(r.q);
            if (r.first == 5) {
                vm.warp(block.timestamp + 1 days);
                court.voidStaleTally(r.q);
            }
        }
        // no answer and no payment before the last word: not at the count, not in the window's last second
        _notFinal(r);
        if (r.refunded1) {
            // the one thing that moves early: the reward of a first vote that decided nothing goes back at once.
            // It is a refund in every continuation, so nothing depends on it.
            vm.prank(rex.addr);
            court.reclaimReward(r.q);
        }
        vm.warp(block.timestamp + WINDOW - 1);
        _notFinal(r);
    }

    /// @dev The dispute, in the last second of the window, and the second vote.
    function _courtSecondVote(CourtRun memory r) internal {
        r.d = court.disputeBondOf(r.q);
        assertEq(r.d, 2 * 3 * BOND, r.tag);
        vm.prank(dina.addr);
        r.c = court.dispute(r.q);
        vm.prank(rex.addr);
        court.addReward(r.c, R2);
        for (uint256 i; i < r.b2.length; ++i) {
            _voteAs(r.c, r.who[3 + i], r.b2[i]);
        }
        vm.warp(block.timestamp + WINDOW);
        _notFinal(r);
        if (r.second <= 4) {
            _count(r.c);
        } else {
            court.sealTally(r.c);
            if (r.second == 6) {
                _notFinal(r);
                vm.warp(block.timestamp + 1 days);
                court.voidStaleTally(r.c);
            }
        }
        // one dispute a question, and none of a second vote
        vm.prank(dina.addr);
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        court.dispute(r.q);
        vm.prank(dina.addr);
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        court.dispute(r.c);
    }

    /// @dev What the comments in SealedCourt and the design text promise.
    function _courtExpect(CourtRun memory r) internal pure {
        uint256 pot1 = r.b1.length * BOND + R1;
        uint256 winners1;
        uint256 winners2;
        for (uint256 i; i < r.b1.length; ++i) {
            if (_agrees(r.b1[i], r.fin)) winners1 += 1;
        }
        for (uint256 i; i < r.b2.length; ++i) {
            if (_agrees(r.b2[i], r.fin)) winners2 += 1;
        }
        if (r.second == 0) {
            if (!r.refunded1) r.share1 = pot1 / winners1;
        } else if (r.refunded2) {
            // the second vote decided nothing: the first count stands and its winners take the bond, unless the
            // first count had decided nothing either
            if (r.refunded1) r.bondBack = true;
            else r.share1 = (pot1 + r.d) / winners1;
        } else {
            uint256 pot2 = r.b2.length * 2 * BOND + R2;
            if (r.fin == r.o1) pot2 += r.d; // confirmed: the bond goes to the second vote's winners
            else r.bondBack = true; // overturned: it goes back
            if (!r.refunded1) {
                if (winners1 == 0) pot2 += pot1; // nobody was right in the first vote
                else r.share1 = pot1 / winners1;
            }
            r.share2 = pot2 / winners2;
        }
    }

    function _courtClaims(CourtRun memory r) internal {
        (bool resolved, uint8 outcome) = court.resultOf(r.q);
        assertTrue(resolved, r.tag);
        assertEq(outcome, r.fin, r.tag);
        for (uint256 i; i < r.b1.length; ++i) {
            court.claim(r.q, r.who[i]);
        }
        for (uint256 i; i < r.b2.length; ++i) {
            court.claim(r.c, r.who[3 + i]);
        }
        try court.reclaimDispute(r.q) {} catch {}
        vm.prank(rex.addr);
        try court.reclaimReward(r.q) {} catch {}
        if (r.second != 0) {
            vm.prank(rex.addr);
            try court.reclaimReward(r.c) {} catch {}
        }
        // nothing twice
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.claim(r.q, alice.addr);
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.reclaimDispute(r.q);
        vm.prank(rex.addr);
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.reclaimReward(r.q);
    }

    function _courtCheck(CourtRun memory r) internal {
        for (uint256 i; i < 7; ++i) {
            bool second = i >= 3;
            uint256 bond = second ? 2 * BOND : BOND;
            uint256 paid;
            uint256 got;
            if (second ? i - 3 < r.b2.length : i < r.b1.length) {
                paid = bond;
                if (second ? r.refunded2 : r.refunded1) got = bond;
                else if (_agrees(second ? r.b2[i - 3] : r.b1[i], r.fin)) got = second ? r.share2 : r.share1;
            }
            assertEq(_wealth(r.who[i]) + paid, r.before[i] + got, string.concat(r.tag, ": voter ", vm.toString(i)));
        }
        assertEq(
            _wealth(dina.addr) + r.d, r.before[7] + (r.bondBack ? r.d : 0), string.concat(r.tag, ": the disputer")
        );
        assertEq(
            _wealth(rex.addr) + R1 + (r.second != 0 ? R2 : 0),
            r.before[8] + (r.refunded1 ? R1 : 0) + (r.second != 0 && r.refunded2 ? R2 : 0),
            string.concat(r.tag, ": the rewards")
        );
        // nothing is left that nobody can claim, beyond the remainders of at most two divisions
        assertEq(usdc.balanceOf(address(court)), 0, string.concat(r.tag, ": plain USDC left in the court"));
        assertLe(_cash(address(court)), 3, string.concat(r.tag, ": shielded USDC left in the court"));
    }

    function _courtCase(uint8 first, uint8 second) internal {
        CourtRun memory r = _courtStart(first, second);
        _courtFirstVote(r);
        if (second == 0) vm.warp(block.timestamp + 1);
        else _courtSecondVote(r);
        _courtExpect(r);
        _courtClaims(r);
        _courtCheck(r);
    }

    function _courtRow(uint8 first) internal {
        for (uint8 second; second < 7; ++second) {
            if (first >= 3 && second == 3) continue; // a refunded first vote has no voters to be right or wrong
            uint256 snapshot = vm.snapshotState();
            _courtCase(first, second);
            vm.revertToState(snapshot);
        }
    }

    function test_C_court_firstYes_withEverySecondResult_paysWhatIsPromised_andLeavesOnlyDust() public {
        _courtRow(0);
    }

    function test_C_court_firstNo_withEverySecondResult_paysWhatIsPromised_andLeavesOnlyDust() public {
        _courtRow(1);
    }

    function test_C_court_firstInvalidByVote_withEverySecondResult_paysWhatIsPromised_andLeavesOnlyDust() public {
        _courtRow(2);
    }

    function test_C_court_firstTied_withEverySecondResult_paysWhatIsPromised_andLeavesOnlyDust() public {
        _courtRow(3);
    }

    function test_C_court_firstBelowQuorum_withEverySecondResult_paysWhatIsPromised_andLeavesOnlyDust() public {
        _courtRow(4);
    }

    function test_C_court_firstVoidedAsStale_withEverySecondResult_paysWhatIsPromised_andLeavesOnlyDust() public {
        _courtRow(5);
    }
}
