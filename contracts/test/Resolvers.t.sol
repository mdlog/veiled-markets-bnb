// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "../src/resolvers/SealedCourt.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {MockFeed} from "./mocks/Mocks.sol";
import {Base} from "./Base.t.sol";

contract ChainlinkResolverTest is Base {
    ChainlinkResolver internal chainlink;
    MockFeed internal feed;
    uint64 internal t0;

    function setUp() public override {
        super.setUp();
        feed = new MockFeed();
        address[] memory feeds = new address[](1);
        feeds[0] = address(feed);
        chainlink = new ChainlinkResolver(admin.addr, feeds);
        vm.prank(admin.addr);
        markets.setResolver(address(chainlink), true);
        t0 = uint64(block.timestamp);
        feed.push(60_000e8, t0 - 100); // round 1
    }

    function _open(int256 strike, uint64 at) internal returns (bytes32) {
        (bytes32 id,,) = chainlink.open(abi.encode(address(feed), strike, at));
        return id;
    }

    function test_settle_takesTheLastRoundBeforeTheTime() public {
        bytes32 id = _open(61_000e8, t0 + 1000);
        feed.push(60_500e8, t0 + 400); // round 2
        feed.push(61_500e8, t0 + 900); // round 3: the latest at t0 + 1000
        (bool done,) = chainlink.resultOf(id);
        assertFalse(done);

        vm.warp(t0 + 1001);
        vm.expectRevert("No data present"); // the round after is not there yet: wait
        chainlink.settle(id, 3);
        feed.push(59_000e8, t0 + 1100); // round 4

        vm.expectRevert(ChainlinkResolver.NotLastRoundBeforeTime.selector);
        chainlink.settle(id, 2);
        vm.expectRevert(ChainlinkResolver.RoundAfterTime.selector);
        chainlink.settle(id, 4);

        chainlink.settle(id, 3);
        (bool resolved, uint8 outcome) = chainlink.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1, "61,500 is above 61,000");
        vm.expectRevert(ChainlinkResolver.AlreadySettled.selector);
        chainlink.settle(id, 3);
    }

    function test_settle_notAbove_isNo() public {
        bytes32 id = _open(61_000e8, t0 + 1000);
        feed.push(61_000e8, t0 + 900);
        feed.push(70_000e8, t0 + 1001);
        chainlink.settle(id, 2);
        (, uint8 outcome) = chainlink.resultOf(id);
        assertEq(outcome, 2, "exactly at the strike is not above it");
    }

    function test_open_zeroStrike_takesThePriceNow() public {
        bytes32 id = _open(0, t0 + 300);
        (, int256 strike,,,,) = chainlink.questions(id);
        assertEq(strike, 60_000e8);
    }

    function test_open_refusesUnknownFeedsAndPastTimes() public {
        MockFeed other = new MockFeed();
        vm.expectRevert(ChainlinkResolver.FeedNotAllowed.selector);
        chainlink.open(abi.encode(address(other), int256(1), t0 + 10));
        vm.expectRevert(ChainlinkResolver.BadTime.selector);
        _open(1, t0);
        vm.prank(alice.addr);
        vm.expectRevert();
        chainlink.setFeed(address(other), true);
    }

    function test_market_resolvesFromTheFeed() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(feed), int256(0), t0 + 900);
        p.tradingEnds = t0 + 600;
        p.resolveBy = t0 + 3 hours;
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);

        _order(alice, id, 100 * ONE, 0, 0, 0);
        _order(bob, id, 0, 100 * ONE, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 aliceCash = _cash(alice.addr);
        uint64 bobCash = _cash(bob.addr);

        feed.push(60_100e8, t0 + 800);
        feed.push(59_000e8, t0 + 950);
        vm.warp(t0 + 1000);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
        markets.resolve(id);
        chainlink.settle(markets.getMarket(id).questionId, 2);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 1);
        markets.redeem(id, alice.addr);
        markets.redeem(id, bob.addr);
        assertEq(_cash(alice.addr), aliceCash + aliceYes);
        assertEq(_cash(bob.addr), bobCash);
    }

    function test_market_mustStopTradingByTheResolveTime_andWaitForTheFeed() public {
        (, uint64 decidedFrom, uint64 answersBy) = chainlink.open(abi.encode(address(feed), int256(61_000e8), t0 + 900));
        assertEq(decidedFrom, t0 + 900);
        assertEq(answersBy, t0 + 900 + 2 hours);

        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(feed), int256(61_000e8), t0 + 900);

        // trading that goes on after the price is known
        p.tradingEnds = t0 + 901;
        p.resolveBy = t0 + 1 days;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);

        // a market that could be cancelled before the feed has reported again
        p.tradingEnds = t0 + 900;
        p.resolveBy = t0 + 900 + 2 hours - 1;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);

        p.resolveBy = t0 + 900 + 2 hours;
        vm.prank(creator.addr);
        markets.createMarket(p);
    }
}

contract SealedCourtTest is Base {
    SealedCourt internal court;
    uint64 internal constant BOND = 5e6;
    uint64 internal constant WINDOW = 1 days;
    uint64 internal constant CEILING = 1000e6;
    uint64 internal t0;
    Account internal dave;
    Account internal erin;

    function setUp() public override {
        super.setUp();
        court = new SealedCourt(IConfidentialToken(address(token)), BOND, 3, WINDOW, CEILING);
        vm.prank(admin.addr);
        markets.setResolver(address(court), true);
        t0 = uint64(block.timestamp);
        dave = makeAccount("dave");
        erin = makeAccount("erin");
        Account[6] memory all = [alice, bob, carol, mallory, dave, erin];
        for (uint256 i; i < all.length; ++i) {
            usdc.mint(all[i].addr, 100 * ONE);
            vm.prank(all[i].addr);
            usdc.approve(address(court), type(uint256).max);
        }
    }

    function _open() internal returns (bytes32) {
        (bytes32 id,,) = court.open(abi.encode(t0 + 100, t0 + 200));
        return id;
    }

    function _vote(bytes32 id, Account memory who, uint8 choice) internal {
        (externalEuint8 enc, bytes memory proof) = encryptUint8(choice, address(court), who.addr);
        vm.prank(who.addr);
        court.vote(id, enc, proof);
    }

    /// @dev Opens and posts the counts. A first count can still be disputed.
    function _count(bytes32 id) internal {
        court.sealTally(id);
        (bytes32 yes, bytes32 no) = court.tallyHandles(id);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(yes, no);
        court.finalize(id, pt.uint32At(0), pt.uint32At(1), proof);
    }

    /// @dev Counts, and lets the dispute window pass with nobody disputing.
    function _finalize(bytes32 id) internal {
        _count(id);
        vm.warp(block.timestamp + WINDOW);
    }

    /// @dev Disputes `id` and returns its second vote, already open.
    function _dispute(bytes32 id, Account memory who) internal returns (bytes32 second) {
        vm.prank(who.addr);
        second = court.dispute(id);
    }

    function _outcome(bytes32 id) internal view returns (uint8 outcome) {
        (, outcome) = court.resultOf(id);
    }

    /// @dev Pays `voters` of `id` and returns what each received in cUSDC.
    function _claimAll(bytes32 id, Account[] memory voters) internal returns (uint64[] memory got) {
        got = new uint64[](voters.length);
        for (uint256 i; i < voters.length; ++i) {
            uint64 before = _cash(voters[i].addr);
            court.claim(id, voters[i].addr);
            got[i] = _cash(voters[i].addr) - before;
        }
    }

    function _list(Account memory a, Account memory b, Account memory c) internal pure returns (Account[] memory l) {
        l = new Account[](3);
        (l[0], l[1], l[2]) = (a, b, c);
    }

    function _list(Account memory a, Account memory b, Account memory c, Account memory d)
        internal
        pure
        returns (Account[] memory l)
    {
        l = new Account[](4);
        (l[0], l[1], l[2], l[3]) = (a, b, c, d);
    }

    /// @dev Everything the court was given has been paid out: no plain USDC left, and of the shielded pots only the
    ///      remainders of the divisions.
    function _assertPaidOut(uint256 dust) internal {
        assertEq(usdc.balanceOf(address(court)), 0, "plain USDC left in the court");
        assertLe(_cash(address(court)), dust, "shielded USDC left in the court");
    }

    function extDecrypt8(bytes32 handle, address contractAddress, uint256 key) external returns (uint256) {
        return decrypt(euint8.wrap(handle), contractAddress, key);
    }

    function extDecryptPublic32(bytes32 handle) external returns (uint256) {
        return decryptPublic(euint64.wrap(handle));
    }

    function _canReadBallot(bytes32 id, Account memory voter, Account memory reader) internal returns (bool ok) {
        try this.extDecrypt8(euint8.unwrap(court.voteOf(id, voter.addr)), address(court), reader.key) {
            ok = true;
        } catch {}
    }

    function test_vote_winnersSplitThePot_andNobodySeesABallot() public {
        bytes32 id = _open();
        vm.prank(alice.addr);
        court.addReward(id, 10 * ONE);
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, carol, 2);
        _vote(id, mallory, 1);
        _vote(id, dave, 7); // anything that is not 1 or 2 counts as INVALID

        assertTrue(_canReadBallot(id, alice, alice), "a voter can read their own ballot");
        assertFalse(_canReadBallot(id, alice, bob));
        assertFalse(_canReadBallot(id, carol, admin));
        (bytes32 yesHandle,) = court.tallyHandles(id);
        try this.extDecryptPublic32(yesHandle) {
            fail("the count is public before voting ended");
        } catch {}

        vm.expectRevert(SealedCourt.VotingNotOver.selector);
        court.sealTally(id);
        vm.warp(t0 + 200);
        _finalize(id);
        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1);

        // pot = 5 bonds + 10 reward = 35; three winners
        uint64 share = uint64((5 * uint256(BOND) + 10 * ONE) / 3);
        Account[5] memory voters = [alice, bob, carol, mallory, dave];
        uint64[5] memory before;
        for (uint256 i; i < 5; ++i) {
            before[i] = _cash(voters[i].addr);
            court.claim(id, voters[i].addr);
        }
        assertEq(_cash(alice.addr) - before[0], share);
        assertEq(_cash(bob.addr) - before[1], share);
        assertEq(_cash(carol.addr) - before[2], 0, "the losing side gets an encrypted zero");
        assertEq(_cash(mallory.addr) - before[3], share);
        assertEq(_cash(dave.addr) - before[4], 0);
        assertFalse(_canReadBallot(id, carol, alice), "ballots stay sealed after the count");

        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.claim(id, alice.addr);
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.claim(id, erin.addr);
    }

    function test_vote_invalidCanWin() public {
        bytes32 id = _open();
        vm.warp(t0 + 100);
        _vote(id, alice, 3);
        _vote(id, bob, 0);
        _vote(id, carol, 1);
        vm.warp(t0 + 200);
        _finalize(id);
        (, uint8 outcome) = court.resultOf(id);
        assertEq(outcome, 3);
        uint64 a = _cash(alice.addr);
        uint64 c = _cash(carol.addr);
        court.claim(id, alice.addr);
        court.claim(id, carol.addr);
        assertEq(_cash(alice.addr) - a, (3 * BOND) / 2);
        assertEq(_cash(carol.addr) - c, 0);
    }

    function test_vote_belowQuorum_refundsEverybody() public {
        bytes32 id = _open();
        vm.prank(carol.addr);
        court.addReward(id, 10 * ONE);
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        vm.warp(t0 + 200);
        court.sealTally(id);
        vm.warp(block.timestamp + WINDOW);
        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 3);
        uint256 a = usdc.balanceOf(alice.addr);
        court.claim(id, alice.addr);
        assertEq(usdc.balanceOf(alice.addr) - a, BOND);
        uint256 c = usdc.balanceOf(carol.addr);
        vm.prank(carol.addr);
        court.reclaimReward(id);
        assertEq(usdc.balanceOf(carol.addr) - c, 10 * ONE);
        vm.prank(carol.addr);
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.reclaimReward(id);
    }

    function test_vote_tie_refundsEverybody() public {
        bytes32 id = _open();
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, carol, 2);
        _vote(id, mallory, 2);
        vm.warp(t0 + 200);
        _finalize(id);
        (, uint8 outcome) = court.resultOf(id);
        assertEq(outcome, 3);
        uint256 a = usdc.balanceOf(alice.addr);
        court.claim(id, alice.addr);
        assertEq(usdc.balanceOf(alice.addr) - a, BOND);
    }

    function test_vote_rules() public {
        bytes32 id = _open();
        (externalEuint8 enc, bytes memory proof) = encryptUint8(1, address(court), alice.addr);
        vm.prank(alice.addr);
        vm.expectRevert(SealedCourt.NotVoting.selector);
        court.vote(id, enc, proof);

        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        (enc, proof) = encryptUint8(2, address(court), alice.addr);
        vm.prank(alice.addr);
        vm.expectRevert(SealedCourt.AlreadyVoted.selector);
        court.vote(id, enc, proof);

        vm.expectRevert(SealedCourt.NotFinal.selector);
        court.claim(id, alice.addr);
        vm.expectRevert(SealedCourt.TallyNotSealed.selector);
        court.finalize(id, 1, 0, hex"");
        vm.expectRevert(SealedCourt.UnknownQuestion.selector);
        court.sealTally(bytes32(uint256(99)));
    }

    function test_finalize_needsTheSignedCounts() public {
        bytes32 id = _open();
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 2);
        _vote(id, carol, 2);
        vm.warp(t0 + 200);
        court.sealTally(id);
        (bytes32 yes, bytes32 no) = court.tallyHandles(id);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(yes, no);
        vm.expectRevert();
        court.finalize(id, 2, 1, proof); // the counts swapped
        court.finalize(id, pt.uint32At(0), pt.uint32At(1), proof);
        vm.warp(block.timestamp + WINDOW);
        (, uint8 outcome) = court.resultOf(id);
        assertEq(outcome, 2);
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        court.finalize(id, pt.uint32At(0), pt.uint32At(1), proof);
    }

    function test_market_resolvesFromTheCourt() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.tradingEnds = t0 + 1 days;
        p.resolverData = abi.encode(t0 + 1 days, t0 + 2 days);
        p.resolveBy = t0 + 6 days;
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        bytes32 q = markets.getMarket(id).questionId;

        _order(alice, id, 0, 100 * ONE, 0, 0);
        _run(id);
        uint64 aliceNo = _no(id, alice.addr);
        uint64 aliceCash = _cash(alice.addr);

        vm.warp(t0 + 1 days);
        _vote(q, bob, 2);
        _vote(q, carol, 2);
        _vote(q, mallory, 1);
        vm.warp(t0 + 2 days);
        _count(q);
        // the count can still be disputed, so the market does not take it yet
        vm.warp(block.timestamp + WINDOW - 1);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
        markets.resolve(id);
        vm.warp(block.timestamp + 1);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 2);
        markets.redeem(id, alice.addr);
        assertEq(_cash(alice.addr), aliceCash + aliceNo);
    }

    // ---- the dispute round -------------------------------------------------------------------------------------

    function _votedYesYesNo() internal returns (bytes32 id) {
        id = _open();
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, carol, 2);
        vm.warp(t0 + 200);
        _count(id);
    }

    function test_aCount_isNotTheLastWord_untilTheDisputeWindowHasPassed() public {
        bytes32 id = _votedYesYesNo();
        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertFalse(resolved);
        assertEq(outcome, 0, "no answer is given out while it can still change");
        vm.expectRevert(SealedCourt.NotFinal.selector);
        court.claim(id, alice.addr);
        assertEq(usdc.balanceOf(address(court)), 3 * BOND, "nobody is paid before the last word");

        vm.warp(block.timestamp + WINDOW - 1);
        (resolved,) = court.resultOf(id);
        assertFalse(resolved);
        vm.warp(block.timestamp + 1);
        (resolved, outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1);
        vm.expectRevert(SealedCourt.TooLate.selector);
        _dispute(id, dave);

        uint64[] memory got = _claimAll(id, _list(alice, bob, carol));
        assertEq(got[0], (3 * BOND) / 2);
        assertEq(got[1], (3 * BOND) / 2);
        assertEq(got[2], 0);
        _assertPaidOut(1);
    }

    function test_dispute_rules() public {
        bytes32 id = _open();
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, carol, 2);
        vm.expectRevert(SealedCourt.NotCounted.selector);
        _dispute(id, dave);
        vm.warp(t0 + 200);
        _count(id);

        // twice what the voters bonded, in plain USDC
        assertEq(court.disputeBondOf(id), 2 * 3 * BOND);
        uint256 before = usdc.balanceOf(dave.addr);
        bytes32 second = _dispute(id, dave);
        assertEq(before - usdc.balanceOf(dave.addr), 2 * 3 * BOND);

        // one dispute a question, and none of the second vote
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        _dispute(id, erin);
        vm.expectRevert(SealedCourt.NotCounted.selector);
        _dispute(second, erin);

        // the second vote is open at once, for at least the dispute window, at twice the bond
        (uint64 opens, uint64 closes,,,,,,,,,,, uint64 bondEach,,, bytes32 parent,,,,,) = court.questions(second);
        assertEq(opens, block.timestamp);
        assertEq(closes, block.timestamp + WINDOW, "a first vote of 100 seconds gets a second vote of a full window");
        assertEq(bondEach, 2 * BOND);
        assertEq(parent, id);
        before = usdc.balanceOf(erin.addr);
        _vote(second, erin, 1);
        assertEq(before - usdc.balanceOf(erin.addr), 2 * BOND);

        // the first question is not final while its second vote runs, however long that takes
        vm.warp(block.timestamp + WINDOW);
        (bool resolved,) = court.resultOf(id);
        assertFalse(resolved);
        vm.expectRevert(SealedCourt.NotFinal.selector);
        court.claim(id, alice.addr);
    }

    function test_dispute_costsAtLeastAQuorum_andNeverMoreThanTheCeiling() public {
        // below quorum: priced as if a quorum had voted
        bytes32 id = _open();
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        vm.warp(t0 + 200);
        court.sealTally(id);
        assertEq(court.disputeBondOf(id), 2 * 3 * BOND);

        // a court with a low ceiling: six voters would cost 60, the ceiling is 40
        SealedCourt capped = new SealedCourt(IConfidentialToken(address(token)), BOND, 3, WINDOW, 40 * ONE);
        Account[6] memory all = [alice, bob, carol, mallory, dave, erin];
        (bytes32 big,,) = capped.open(abi.encode(block.timestamp + 100, block.timestamp + 200));
        vm.warp(block.timestamp + 100);
        for (uint256 i; i < all.length; ++i) {
            vm.prank(all[i].addr);
            usdc.approve(address(capped), type(uint256).max);
            (externalEuint8 enc, bytes memory proof) = encryptUint8(1, address(capped), all[i].addr);
            vm.prank(all[i].addr);
            capped.vote(big, enc, proof);
        }
        assertEq(capped.disputeBondOf(big), 40 * ONE);

        vm.expectRevert(SealedCourt.BadParams.selector);
        new SealedCourt(IConfidentialToken(address(token)), BOND, 3, 1 hours - 1, CEILING);
        vm.expectRevert(SealedCourt.BadParams.selector);
        new SealedCourt(IConfidentialToken(address(token)), BOND, 3, WINDOW, 2 * 3 * BOND - 1);
    }

    function test_dispute_theSecondVoteConfirms_andTheDisputersBondGoesToItsWinners() public {
        bytes32 id = _votedYesYesNo();
        bytes32 second = _dispute(id, carol);
        _vote(second, dave, 1);
        _vote(second, erin, 1);
        _vote(second, mallory, 1);
        _vote(second, carol, 2);
        vm.warp(block.timestamp + WINDOW);
        _count(second);

        // final at once: a second vote cannot be disputed
        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1);
        assertEq(_outcome(second), 1);
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        _dispute(second, erin);

        // first vote: 3 bonds between the two who said YES
        uint64[] memory first = _claimAll(id, _list(alice, bob, carol));
        assertEq(first[0], (3 * BOND) / 2);
        assertEq(first[1], (3 * BOND) / 2);
        assertEq(first[2], 0);
        // second vote: 4 double bonds and the disputer's 6 bonds, between three
        uint64 share = uint64((4 * 2 * uint256(BOND) + 6 * BOND) / 3);
        uint64[] memory again = _claimAll(second, _list(dave, erin, mallory, carol));
        assertEq(again[0], share);
        assertEq(again[1], share);
        assertEq(again[2], share);
        assertEq(again[3], 0);

        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.reclaimDispute(id);
        _assertPaidOut(3);
    }

    function test_dispute_theSecondVoteOverturns_andPaysWhoeverWasRight() public {
        bytes32 id = _votedYesYesNo();
        uint256 daveBefore = usdc.balanceOf(dave.addr);
        bytes32 second = _dispute(id, dave);
        _vote(second, dave, 2);
        _vote(second, erin, 2);
        _vote(second, mallory, 2);
        _vote(second, alice, 1);
        vm.warp(block.timestamp + WINDOW);
        _count(second);

        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 2, "the last word replaces the first count");

        // first vote: its whole pot goes to the one voter who said NO
        uint64[] memory first = _claimAll(id, _list(alice, bob, carol));
        assertEq(first[0], 0);
        assertEq(first[1], 0);
        assertEq(first[2], 3 * BOND);
        // second vote: 4 double bonds between three
        uint64 share = uint64((4 * 2 * uint256(BOND)) / 3);
        uint64[] memory again = _claimAll(second, _list(dave, erin, mallory, alice));
        assertEq(again[0], share);
        assertEq(again[1], share);
        assertEq(again[2], share);
        assertEq(again[3], 0);

        // the disputer was right: the bond comes back, once, whoever asks
        court.reclaimDispute(id);
        assertEq(
            usdc.balanceOf(dave.addr),
            daveBefore - 2 * BOND,
            "out: the dispute bond and a double bond; back: the dispute bond"
        );
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.reclaimDispute(id);
        _assertPaidOut(2);
    }

    function test_dispute_overturnsAVoteInWhichNobodyWasRight_andItsPotGoesToTheSecondWinners() public {
        bytes32 id = _open();
        vm.prank(alice.addr);
        court.addReward(id, 10 * ONE);
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, carol, 1);
        vm.warp(t0 + 200);
        _count(id);

        bytes32 second = _dispute(id, dave);
        _vote(second, dave, 2);
        _vote(second, erin, 2);
        _vote(second, mallory, 2);
        vm.warp(block.timestamp + WINDOW);
        _count(second);
        assertEq(_outcome(id), 2);

        uint64[] memory first = _claimAll(id, _list(alice, bob, carol));
        assertEq(first[0] + first[1] + first[2], 0, "three voters who agreed on the wrong answer get nothing");
        // 3 double bonds, and the first vote's 3 bonds and its reward
        uint64 share = uint64((3 * 2 * uint256(BOND) + 3 * BOND + 10 * ONE) / 3);
        uint64[] memory again = _claimAll(second, _list(dave, erin, mallory));
        assertEq(again[0], share);
        assertEq(again[1], share);
        assertEq(again[2], share);
        court.reclaimDispute(id);
        _assertPaidOut(2);
    }

    function test_dispute_aSecondVoteThatDecidesNothing_leavesTheFirstCount_andCostsTheDisputer() public {
        bytes32 id = _votedYesYesNo();
        bytes32 second = _dispute(id, carol);
        _vote(second, dave, 2); // one voter: no quorum
        vm.warp(block.timestamp + WINDOW);
        court.sealTally(second);

        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1, "the first count stands");
        // the second vote's bond comes back in plain USDC
        uint256 before = usdc.balanceOf(dave.addr);
        court.claim(second, dave.addr);
        assertEq(usdc.balanceOf(dave.addr) - before, 2 * BOND);
        // the first vote's winners split their pot and the disputer's bond
        uint64[] memory first = _claimAll(id, _list(alice, bob, carol));
        assertEq(first[0], (3 * BOND + 6 * BOND) / 2);
        assertEq(first[1], (3 * BOND + 6 * BOND) / 2);
        assertEq(first[2], 0);
        vm.expectRevert(SealedCourt.NothingToClaim.selector);
        court.reclaimDispute(id);
        _assertPaidOut(1);
    }

    function test_dispute_ofACountThatDecidedNothing_letsASecondVoteDecide() public {
        bytes32 id = _open();
        vm.prank(carol.addr);
        court.addReward(id, 10 * ONE);
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 2);
        vm.warp(t0 + 200);
        court.sealTally(id); // two voters: no quorum, INVALID for now

        uint256 erinBefore = usdc.balanceOf(erin.addr);
        bytes32 second = _dispute(id, erin);
        _vote(second, dave, 1);
        _vote(second, erin, 1);
        _vote(second, mallory, 1);
        vm.warp(block.timestamp + WINDOW);
        _count(second);

        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1);
        // the first vote stays refunded: bonds and reward go back as they were
        uint256 a = usdc.balanceOf(alice.addr);
        court.claim(id, alice.addr);
        court.claim(id, bob.addr);
        assertEq(usdc.balanceOf(alice.addr) - a, BOND);
        vm.prank(carol.addr);
        court.reclaimReward(id);
        // the second vote's winners split their own bonds, and the disputer gets the dispute bond back
        uint64[] memory again = _claimAll(second, _list(dave, erin, mallory));
        assertEq(again[0], 2 * BOND);
        court.reclaimDispute(id);
        assertEq(usdc.balanceOf(erin.addr), erinBefore - 2 * BOND);
        _assertPaidOut(0);
    }

    function test_market_followsTheLastWord_notTheFirstCount() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.tradingEnds = t0 + 1 days;
        p.resolverData = abi.encode(t0 + 1 days, t0 + 2 days);
        p.resolveBy = t0 + 6 days;
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        bytes32 q = markets.getMarket(id).questionId;

        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 aliceCash = _cash(alice.addr);

        // three voters say NO
        vm.warp(t0 + 1 days);
        _vote(q, bob, 2);
        _vote(q, carol, 2);
        _vote(q, mallory, 2);
        vm.warp(t0 + 2 days);
        _count(q);

        // disputed in time; the market waits for the second vote, which says YES
        bytes32 second = _dispute(q, dave);
        _vote(second, dave, 1);
        _vote(second, erin, 1);
        _vote(second, alice, 1);
        _vote(second, bob, 2);
        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
        markets.resolve(id);
        vm.warp(block.timestamp + 1);
        _count(second);

        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 1);
        markets.redeem(id, alice.addr);
        assertEq(_cash(alice.addr), aliceCash + aliceYes);
    }

    // ---- what a market is told, and a count that never comes ---------------------------------------------------

    function test_market_mustStopTradingBeforeVotingOpens_andWaitForADispute() public {
        (, uint64 decidedFrom, uint64 answersBy) = court.open(abi.encode(t0 + 1 days, t0 + 3 days));
        assertEq(decidedFrom, t0 + 1 days, "voting opens");
        // voting closes, a day to dispute, a second vote as long as the first, and for each of the two counts the
        // day after which a count that has not come is given up
        assertEq(answersBy, t0 + 3 days + WINDOW + 2 days + 2 * court.STALE_AFTER());

        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.resolverData = abi.encode(t0 + 1 days, t0 + 3 days);

        // trading while the voters already vote
        p.tradingEnds = t0 + 1 days + 1;
        p.resolveBy = t0 + 30 days;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);

        // a market that could be cancelled while a second vote is still running
        p.tradingEnds = t0 + 1 days;
        p.resolveBy = answersBy - 1;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadTimes.selector);
        markets.createMarket(p);

        p.resolveBy = answersBy;
        vm.prank(creator.addr);
        markets.createMarket(p);
    }

    function test_aCountThatNeverComes_isVoidedAfterADay_andEverybodyIsRefunded() public {
        bytes32 id = _open();
        vm.prank(carol.addr);
        court.addReward(id, 10 * ONE);
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, mallory, 2);

        vm.expectRevert(SealedCourt.TallyNotSealed.selector);
        court.voidStaleTally(id);
        vm.warp(t0 + 200);
        court.sealTally(id);
        // the decryption network does not answer
        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(SealedCourt.VotingNotOver.selector);
        court.voidStaleTally(id);
        vm.warp(block.timestamp + 1);
        court.voidStaleTally(id);
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        court.voidStaleTally(id);

        // undecided, like a tie; a late count changes nothing
        (bytes32 yes, bytes32 no) = court.tallyHandles(id);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(yes, no);
        vm.expectRevert(SealedCourt.AlreadyDone.selector);
        court.finalize(id, pt.uint32At(0), pt.uint32At(1), proof);

        vm.warp(block.timestamp + WINDOW);
        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 3);
        Account[3] memory voters = [alice, bob, mallory];
        for (uint256 i; i < 3; ++i) {
            uint256 before = usdc.balanceOf(voters[i].addr);
            court.claim(id, voters[i].addr);
            assertEq(usdc.balanceOf(voters[i].addr) - before, BOND);
        }
        vm.prank(carol.addr);
        court.reclaimReward(id);
        _assertPaidOut(0);
    }

    function test_aSecondCountThatNeverComes_leavesTheFirstCount() public {
        bytes32 id = _votedYesYesNo();
        bytes32 second = _dispute(id, carol);
        _vote(second, dave, 2);
        _vote(second, erin, 2);
        _vote(second, mallory, 2);
        vm.warp(block.timestamp + WINDOW);
        court.sealTally(second);
        vm.warp(block.timestamp + 1 days);
        court.voidStaleTally(second);

        (bool resolved, uint8 outcome) = court.resultOf(id);
        assertTrue(resolved);
        assertEq(outcome, 1, "the first count stands");
        // the second vote's bonds come back; the first vote's winners split their pot and the disputer's bond
        uint256 before = usdc.balanceOf(dave.addr);
        court.claim(second, dave.addr);
        court.claim(second, erin.addr);
        court.claim(second, mallory.addr);
        assertEq(usdc.balanceOf(dave.addr) - before, 2 * BOND);
        uint64[] memory first = _claimAll(id, _list(alice, bob, carol));
        assertEq(first[0], (3 * BOND + 6 * BOND) / 2);
        assertEq(first[2], 0);
        _assertPaidOut(1);
    }
}
