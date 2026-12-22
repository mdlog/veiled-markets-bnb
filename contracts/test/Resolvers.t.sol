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
        return chainlink.open(abi.encode(address(feed), strike, at));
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
        p.resolveBy = t0 + 2 hours;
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
}

contract SealedCourtTest is Base {
    SealedCourt internal court;
    uint64 internal constant BOND = 5e6;
    uint64 internal t0;
    Account internal dave;
    Account internal erin;

    function setUp() public override {
        super.setUp();
        court = new SealedCourt(IConfidentialToken(address(token)), BOND, 3);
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
        return court.open(abi.encode(t0 + 100, t0 + 200));
    }

    function _vote(bytes32 id, Account memory who, uint8 choice) internal {
        (externalEuint8 enc, bytes memory proof) = encryptUint8(choice, address(court), who.addr);
        vm.prank(who.addr);
        court.vote(id, enc, proof);
    }

    function _finalize(bytes32 id) internal {
        court.sealTally(id);
        (bytes32 yes, bytes32 no) = court.tallyHandles(id);
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(yes, no);
        court.finalize(id, pt.uint32At(0), pt.uint32At(1), proof);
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
        p.resolveBy = t0 + 3 days;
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
        _finalize(q);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 2);
        markets.redeem(id, alice.addr);
        assertEq(_cash(alice.addr), aliceCash + aliceNo);
    }
}
