// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {BatchMath} from "../src/BatchMath.sol";
import {VeiledLens} from "../src/VeiledLens.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "../src/resolvers/SealedCourt.sol";
import {IResolver} from "../src/interfaces/IResolver.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {MockFeed} from "./mocks/Mocks.sol";
import {Base} from "./Base.t.sol";

// Tests from an independent review pass of the contracts (22 December 2026). Run them with: forge test --mc Review
//
// test_C<n>_...        behaviour that was checked and found correct: conservation of funds on every path, who can
//                      read what, calls out of order, the resolvers' boundaries, the lens against the contracts.
// test_known_F<n>_...  a limit the review found that is still there. The test passes while the behaviour it
//                      describes holds, so the list in docs/DESIGN.md ("Known limits") cannot drift from the code.
//
// The findings that were fixed (F2, F3, F5) have their tests next to the code they changed: VeiledMarkets.t.sol and
// Resolvers.t.sol.
//
// All tests that need the FHE host live in one contract on purpose: with via_ir every test contract that deploys
// the markets contract costs the compiler about a minute and a half.

// ---- helpers that exist only for these tests -------------------------------------------------------------------

/// @dev A resolver that is down: it never answers and its view reverts.
contract DownResolver is IResolver {
    function open(bytes calldata) external pure returns (bytes32, uint64, uint64) {
        return (bytes32(uint256(1)), type(uint64).max, 0);
    }

    function resultOf(bytes32) external pure returns (bool, uint8) {
        revert("resolver down");
    }
}

/// @dev A feed with Chainlink's proxy round ids (phase << 64 | round). Like the aggregators behind the real
///      proxies, a round that does not exist answers zeros and does not revert.
contract PhasedFeed {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    mapping(uint80 => Round) public rounds;
    uint80 public latest;

    function set(uint16 phase, uint64 round, int256 answer, uint256 updatedAt) external {
        latest = (uint80(phase) << 64) | round;
        rounds[latest] = Round(answer, updatedAt);
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function description() external pure returns (string memory) {
        return "BTC / USD";
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[latest];
        return (latest, r.answer, r.updatedAt, r.updatedAt, latest);
    }

    function getRoundData(uint80 id) external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[id];
        return (id, r.answer, r.updatedAt, r.updatedAt, id);
    }
}

/// @dev Has code, accepts every call and returns nothing.
contract Silent {
    fallback() external {}
}

interface IACLLike {
    function allow(bytes32 handle, address account) external;
}

contract ReviewTest is Base {
    uint64 internal constant BLUR = uint64(1) << BLUR_BITS;
    uint64 internal constant BOND = 5e6;
    uint64 internal constant WINDOW = 1 days;
    /// @dev Collateral units (millionths of a USDC) that rounding may leave behind per cleared batch.
    uint256 internal constant DUST = 64;

    ChainlinkResolver internal chainlink;
    SealedCourt internal court;
    VeiledLens internal lens;
    MockFeed internal feed;
    PhasedFeed internal phased;
    Account internal dave;
    uint64 internal t0;

    function setUp() public override {
        super.setUp();
        t0 = uint64(block.timestamp);
        feed = new MockFeed();
        feed.push(60_000e8, t0 - 100); // round 1
        phased = new PhasedFeed();
        address[] memory feeds = new address[](2);
        feeds[0] = address(feed);
        feeds[1] = address(phased);
        chainlink = new ChainlinkResolver(admin.addr, feeds);
        court = new SealedCourt(IConfidentialToken(address(token)), BOND, 3, WINDOW, 1000e6);
        lens = new VeiledLens(markets, chainlink, court);
        vm.startPrank(admin.addr);
        markets.setResolver(address(chainlink), true);
        markets.setResolver(address(court), true);
        vm.stopPrank();
        dave = makeAccount("dave");
        Account[5] memory voters = [alice, bob, carol, mallory, dave];
        for (uint256 i; i < voters.length; ++i) {
            usdc.mint(voters[i].addr, 100 * ONE);
            vm.prank(voters[i].addr);
            usdc.approve(address(court), type(uint256).max);
        }
    }

    // ---- shared helpers ------------------------------------------------------------------------------------------

    /// @dev A market does not end while a batch is on its way: what is pending is cleared first.
    function _resolve(uint256 id, uint8 outcome) internal {
        _drain(id);
        resolver.set(markets.getMarket(id).questionId, outcome);
        markets.resolve(id);
    }

    function _one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    /// @dev Plain USDC plus confidential USDC of an account.
    function _wealth(address who) internal returns (uint256) {
        return usdc.balanceOf(who) + _cash(who);
    }

    function _yesMul(uint256 id) internal view returns (uint64 yesMul) {
        (yesMul,) = BatchMath.payoutMultipliers(markets.getMarket(id).price);
    }

    function _noMul(uint256 id) internal view returns (uint64 noMul) {
        (, noMul) = BatchMath.payoutMultipliers(markets.getMarket(id).price);
    }

    /// @dev Collateral market `id` has to hold when no trader's order is pending: the larger of the YES and the NO
    ///      shares outstanding (pool, noise fund, traders) plus the noise fund's cash.
    function _liabilities(uint256 id, Account[] memory who) internal returns (uint256 owes) {
        markets.settleFund(id);
        VeiledMarkets.Market memory k = markets.getMarket(id);
        uint256 yes = k.reserveYes + uint256(_yes(id, address(markets)));
        uint256 no = k.reserveNo + uint256(_no(id, address(markets)));
        for (uint256 i; i < who.length; ++i) {
            yes += _yes(id, who[i].addr);
            no += _no(id, who[i].addr);
        }
        owes = (yes > no ? yes : no) + _plain(markets.fundCashOf(id));
    }

    function _assertCovered(uint256 id, Account[] memory who, uint256 batches) internal {
        uint256 owes = _liabilities(id, who);
        uint256 held = _cash(address(markets));
        assertGe(held, owes, "collateral covers every claim");
        assertLe(held - owes, DUST * batches, "and nothing but dust is stranded");
    }

    /// @dev The amount of the last confidential transfer to `to` among the recorded logs.
    function _lastTransferTo(address to) internal view returns (euint64 amount) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("ConfidentialTransfer(address,address,bytes32)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(token) || logs[i].topics.length != 4 || logs[i].topics[0] != sig) continue;
            if (address(uint160(uint256(logs[i].topics[2]))) == to) amount = euint64.wrap(logs[i].topics[3]);
        }
        require(euint64.unwrap(amount) != bytes32(0), "no transfer found");
    }

    /// @dev Nobody among the test accounts except `owner_` can decrypt `h`, and it is not public.
    function _noOneElseReads(euint64 h, address viaContract, Account memory owner_) internal {
        Account[6] memory others = [alice, bob, carol, mallory, creator, admin];
        for (uint256 i; i < others.length; ++i) {
            if (others[i].addr == owner_.addr) continue;
            assertFalse(_canRead(h, viaContract, others[i]), "somebody else can decrypt it");
        }
        assertFalse(_isPublic(h), "it is public");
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
        vm.warp(block.timestamp + WINDOW); // nobody disputes: the count becomes the last word
    }

    function extDecrypt8(bytes32 handle, address contractAddress, uint256 key) external returns (uint256) {
        return decrypt(euint8.wrap(handle), contractAddress, key);
    }

    function _readsBallot(bytes32 ballot, Account memory reader) internal returns (bool ok) {
        try this.extDecrypt8(ballot, address(court), reader.key) {
            ok = true;
        } catch {}
    }

    // =================================================================================================================
    // Findings
    // =================================================================================================================

    /// F1. INVALID pays every share at the price of the last cleared batch, and the last order sets that price for
    ///     free: whoever sends it is paid back, at that same price, what the order cost. Here the creator does it.
    function test_known_F1_invalid_theLastOrderSetsEveryPayout_andCostsItsSenderNothing() public {
        _shield(creator, 20_000 * ONE);
        uint256 creatorStart = _wealth(creator.addr);
        uint256 id = _newMarket(); // 1,000 USDC at 50%, fee 1%

        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 fair = _scale(aliceYes, _yesMul(id)); // what INVALID would pay her now
        emit log_named_decimal_uint("price after alice's order", markets.getMarket(id).price, 18);
        emit log_named_decimal_uint("alice's YES shares", aliceYes, 6);
        emit log_named_decimal_uint("INVALID would pay her now", fair, 6);

        // the last batch: the creator buys NO until YES is worth four percent
        _order(creator, id, 0, 12_000 * ONE, 0, 0);
        uint32 bId = _run(id);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Cleared));
        emit log_named_decimal_uint("price after the creator's order", markets.getMarket(id).price, 18);
        assertLt(markets.getMarket(id).price, 5e16);

        vm.warp(markets.getMarket(id).resolveBy + 1);
        markets.cancelUnresolved(id);

        uint64 aliceCash = _cash(alice.addr);
        markets.redeem(id, alice.addr);
        uint64 alicePaid = _cash(alice.addr) - aliceCash;
        markets.redeem(id, creator.addr);
        markets.payCreator(id);
        uint256 creatorEnd = _wealth(creator.addr);
        emit log_named_decimal_uint("alice is paid", alicePaid, 6);
        emit log_named_decimal_uint("the creator ends ahead by", creatorEnd - creatorStart, 6);

        assertGt(fair, 95 * ONE, "before the last order her shares were worth what she paid");
        assertLt(alicePaid, 10 * ONE, "after it they pay less than a tenth");
        // alice and the creator are the only parties: what she lost is what the creator gained, less dust
        assertLe(creatorEnd - creatorStart, 100 * ONE - alicePaid);
        assertGe(creatorEnd - creatorStart + 2 * DUST, 100 * ONE - alicePaid);
    }

    /// F4. One order large enough to move the price outside 0.1%..99.9% refunds the whole batch, every time, and
    ///     its sender gets every unit back.
    function test_known_F4_oneLargeOrder_refundsTheWholeBatch_everyTime_atNoCost() public {
        uint256 id = _newMarket(100 * ONE, HALF, 100);
        uint64 aliceStart = _cash(alice.addr);
        uint64 malloryStart = _cash(mallory.addr);

        for (uint256 round; round < 3; ++round) {
            _order(alice, id, 10 * ONE, 0, 0, 0);
            _order(mallory, id, 95_000 * ONE, 0, 0, 0);
            uint32 bId = _run(id);
            assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Voided));
            assertEq(_yes(id, alice.addr), 0, "alice's order did not trade");
        }
        assertEq(markets.getMarket(id).cleared, 0);
        assertEq(markets.getMarket(id).price, HALF);
        assertEq(_cash(alice.addr), aliceStart);
        assertEq(_cash(mallory.addr), malloryStart, "blocking three batches cost nothing");

        // without that order the same batch clears
        _order(alice, id, 10 * ONE, 0, 0, 0);
        uint32 last = _run(id);
        assertEq(uint8(markets.getBatch(id, last).state), uint8(VeiledMarkets.BatchState.Cleared));
    }

    /// F4. (second way) maxSets only ever grows. One order that buys as much YES as NO moves no price, clears, and
    ///     uses up the market's size limit: every later batch with a real buy in it is refunded as TooLarge.
    function test_known_F4_oneBalancedOrder_usesUpTheSizeLimit_forGood() public {
        uint256 id = _newMarket();
        uint64 room = markets.MAX_SETS() - markets.getMarket(id).maxSets;
        uint64 half = (room - 2 * BLUR) / 2;
        _shield(mallory, 2 * half);
        _order(mallory, id, half, half, 0, 0);
        uint32 bId = _run(id);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Cleared));
        VeiledMarkets.Market memory k = markets.getMarket(id);
        assertApproxEqAbs(k.price, HALF, 1e9, "the price did not move");
        assertLe(markets.MAX_SETS() - k.maxSets, 2 * BLUR, "less than two blurs of room are left");

        for (uint256 round; round < 3; ++round) {
            _order(alice, id, 100 * ONE, 0, 0, 0);
            bId = _seal(id);
            (uint64 buyYes, uint64 buyNo, uint64 net, bool empty, bytes memory proof) = _totals(id, bId);
            vm.expectEmit(address(markets));
            emit VeiledMarkets.BatchVoided(id, bId, VeiledMarkets.VoidReason.TooLarge);
            markets.clearBatch(id, buyYes, buyNo, net, empty, proof);
            markets.settle(id, _one(alice.addr));
        }
        assertEq(markets.getMarket(id).cleared, 1);
        assertEq(_yes(id, alice.addr), 0);

        // it cost the sender the fee and nothing else: complete sets pay one unit whatever the outcome
        _resolve(id, 2);
        uint64 before = _cash(mallory.addr);
        markets.redeem(id, mallory.addr);
        uint256 back = _cash(mallory.addr) - before;
        assertLe(back, 2 * uint256(half));
        assertGe(back, (2 * uint256(half) * 9899) / 10_000);
    }

    /// F6. DESIGN.md: nobody can "show a buyer how they voted before the count". A voter holds the permission on
    ///     their ballot and can pass it on at the ACL, while voting is open.
    function test_known_F6_court_aVoterCanLetABuyerReadTheirBallot_beforeTheCount() public {
        (bytes32 id,,) = court.open(abi.encode(t0 + 100, t0 + 200));
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        bytes32 ballot = euint8.unwrap(court.voteOf(id, alice.addr));
        assertFalse(_readsBallot(ballot, bob));

        IACLLike acl = IACLLike(getCoprocessorConfig(address(court)).ACLAddress);
        vm.prank(mallory.addr);
        vm.expectRevert(); // only somebody who may read a value can share it
        acl.allow(ballot, mallory.addr);

        vm.prank(alice.addr);
        acl.allow(ballot, bob.addr);
        assertLt(block.timestamp, t0 + 200, "voting is still open");
        assertEq(this.extDecrypt8(ballot, address(court), bob.key), 1, "bob reads alice's vote with his own key");
    }

    /// @dev One trader moves the price from 50% to 97% in 100 even steps and keeps it there for 100 batches.
    ///      Returns how many batches were refunded because the noise fund could not pay for its order.
    function _trend(uint16 feeBps) internal returns (uint256 refunded, uint256 first, uint64 lowest) {
        uint256 rise = 100;
        uint256 hold = 100;
        uint256 id = _newMarket(1000 * ONE, HALF, feeBps);
        uint256 start = _wealth(alice.addr) + _wealth(creator.addr) + 1000 * ONE + 6 * uint256(BLUR);
        lowest = type(uint64).max;
        for (uint256 i; i < rise + hold; ++i) {
            uint256 target = i < rise ? 5e17 + (47e16 * (i + 1)) / rise : 97e16;
            VeiledMarkets.Market memory k = markets.getMarket(id);
            uint256 sum = uint256(k.reserveYes) + k.reserveNo;
            uint64 y;
            uint64 n;
            if (target * sum > uint256(k.reserveNo) * 1e18) {
                y = uint64((target * sum - uint256(k.reserveNo) * 1e18) / (2 * (1e18 - target)));
            } else {
                n = uint64((uint256(k.reserveNo) * 1e18 - target * sum) / (2 * target));
            }
            _order(alice, id, y, n, 0, 0); // also fills or refunds her order of the batch before
            uint32 bId = _seal(id);
            (uint64 buyYes, uint64 buyNo, uint64 net, bool empty, bytes memory proof) = _totals(id, bId);
            if (empty) {
                refunded += 1;
                if (first == 0) first = i + 1;
            }
            markets.clearBatch(id, buyYes, buyNo, net, empty, proof);
            uint64 cash = _plain(markets.fundCashOf(id));
            if (cash < lowest) lowest = cash;
        }
        emit log_named_uint("fee in basis points", feeBps);
        emit log_named_decimal_uint("price at the end", markets.getMarket(id).price, 18);
        emit log_named_uint("batches refunded because the fund could not pay, of 200", refunded);
        emit log_named_uint("the first of them", first);
        emit log_named_decimal_uint("lowest fund cash, in blurs", (uint256(lowest) * 1000) / BLUR, 3);

        // whatever happened to the fund, everybody is paid in full afterwards
        _resolve(id, 1);
        markets.redeem(id, alice.addr);
        markets.redeem(id, creator.addr);
        markets.payCreator(id);
        assertEq(_plain(markets.owedTo(alice.addr)), 0);
        assertEq(_plain(markets.owedTo(creator.addr)), 0);
        uint256 left = _cash(address(markets));
        emit log_named_uint("units left in the contract after 200 batches", left);
        assertEq(_wealth(alice.addr) + _wealth(creator.addr) + left, start, "conservation");
        assertLe(left, DUST * (rise + hold), "only dust is left");
    }

    /// F7. DESIGN.md: on "a trend to 97% ... a fund of 6B never failed to pay for its order". Without fee income it
    ///     does: the fund buys equal collateral on both sides, so it keeps buying the side that is losing value.
    function test_known_F7_noiseFund_runsShort_onASlowTrend_whenTheFeeIsZero() public {
        (uint256 refunded,,) = _trend(0);
        assertGt(refunded, 0);
    }

    /// F7. The same price path with the 1% fee: the fees of the trades that move the price cover the loss.
    function test_known_F7_noiseFund_sameTrend_withAOnePercentFee_staysFunded() public {
        (uint256 refunded,,) = _trend(100);
        assertEq(refunded, 0);
    }

    /// F8. Round ids of a Chainlink proxy carry the aggregator's phase. (a) Around a change of aggregator two rounds
    ///     can both be "the last one at or before the time", and they need not agree.
    function test_known_F8_chainlink_twoAggregators_canBothHoldTheLastRoundBeforeTheTime() public {
        phased.set(1, 10, 60_000e8, t0 - 100);
        (bytes32 q,,) = chainlink.open(abi.encode(address(phased), int256(61_000e8), uint64(t0 + 1000)));
        phased.set(1, 11, 60_990e8, t0 + 900); // the old aggregator
        phased.set(1, 12, 61_200e8, t0 + 1100);
        phased.set(2, 1, 61_010e8, t0 + 950); // its replacement, already reporting
        phased.set(2, 2, 61_200e8, t0 + 1050);
        vm.warp(t0 + 1200);

        uint256 snap = vm.snapshotState();
        chainlink.settle(q, (uint80(1) << 64) | 11);
        (, uint8 outcome) = chainlink.resultOf(q);
        assertEq(outcome, 2, "the old aggregator's round says NO");
        vm.revertToState(snap);
        chainlink.settle(q, (uint80(2) << 64) | 1);
        (, outcome) = chainlink.resultOf(q);
        assertEq(outcome, 1, "the new aggregator's round says YES");
    }

    /// F8. (b) The last round of a phase has no successor with the next id, so it can never be submitted.
    function test_known_F8_chainlink_theLastRoundOfAPhase_cannotBeSubmitted() public {
        phased.set(1, 10, 60_000e8, t0 - 100);
        (bytes32 q,,) = chainlink.open(abi.encode(address(phased), int256(61_000e8), uint64(t0 + 1000)));
        phased.set(1, 11, 61_500e8, t0 + 900); // the latest round at the time, and the last of phase 1
        phased.set(2, 1, 61_600e8, t0 + 1100); // the feed's next round
        vm.warp(t0 + 5000);
        vm.expectRevert(ChainlinkResolver.NotLastRoundBeforeTime.selector);
        chainlink.settle(q, (uint80(1) << 64) | 11);
        vm.expectRevert(ChainlinkResolver.RoundAfterTime.selector);
        chainlink.settle(q, (uint80(2) << 64) | 1);
        (bool done,) = chainlink.resultOf(q);
        assertFalse(done);
    }

    /// F9. Compute budget of the heaviest calls: positions and the owed slot already set, every order using all
    ///     four amounts. settle() takes a list of any length; five such orders do not fit one transaction.
    function test_known_F9_hcu_worstCases() public {
        _shield(creator, 1000 * ONE);
        uint256 id = _newMarket();
        Account[5] memory t = [alice, bob, carol, mallory, creator];
        address[] memory five = new address[](5);
        address[] memory four = new address[](4);
        for (uint256 i; i < 5; ++i) {
            five[i] = t[i].addr;
            if (i < 4) four[i] = t[i].addr;
            _order(t[i], id, 50 * ONE, 50 * ONE, 0, 0);
        }
        uint32 bId = _seal(id);
        _clear(id, bId);
        for (uint256 i; i < 5; ++i) {
            markets.settle(id, _one(t[i].addr));
        }
        for (uint256 i; i < 5; ++i) {
            _order(t[i], id, 10 * ONE, 10 * ONE, 5 * ONE, 5 * ONE);
        }
        bId = _seal(id);
        _clear(id, bId);

        uint256 snap = vm.snapshotState();
        (bool ok, bytes memory why) = address(markets).call(abi.encodeCall(markets.settle, (id, five)));
        assertFalse(ok, "five worst-case orders do not fit one transaction");
        assertEq(bytes4(why), bytes4(keccak256("HCUTransactionLimitExceeded()")));
        vm.revertToState(snap);

        resetHCU();
        markets.settle(id, four);
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint("settle four orders HCU", hcu.transaction);
        emit log_named_uint("settle four orders depth", hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);
        markets.settle(id, _one(creator.addr));

        // INVALID, with the trader's last order filled but not yet settled
        _order(alice, id, 10 * ONE, 10 * ONE, 5 * ONE, 5 * ONE);
        bId = _seal(id);
        _clear(id, bId);
        vm.warp(markets.getMarket(id).resolveBy + 1);
        markets.cancelUnresolved(id);
        resetHCU();
        markets.redeem(id, alice.addr);
        hcu = lastHCU();
        emit log_named_uint("redeem (INVALID, after a fill) HCU", hcu.transaction);
        emit log_named_uint("redeem (INVALID, after a fill) depth", hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);

        // INVALID, with the noise fund's last order filled but not yet settled
        resetHCU();
        markets.payCreator(id);
        hcu = lastHCU();
        emit log_named_uint("payCreator (INVALID, after a fill) HCU", hcu.transaction);
        emit log_named_uint("payCreator (INVALID, after a fill) depth", hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);
    }

    /// F10 (fixed). A feed that fails "never breaks the page": an address with code that returns nothing, or no code
    ///      at all, shows as an empty feed next to the real one.
    function test_C13_lens_feeds_showsAContractThatReturnsNothingAsEmpty() public {
        address[] memory list = new address[](3);
        list[0] = address(feed);
        list[1] = address(new Silent());
        list[2] = address(0xdead);
        VeiledLens.FeedView[] memory out = lens.feeds(list);
        assertEq(out[0].price, 60_000e8);
        assertEq(out[0].decimals, 8);
        assertGt(bytes(out[0].name).length, 0);
        for (uint256 i = 1; i < 3; ++i) {
            assertEq(out[i].price, 0);
            assertEq(out[i].updatedAt, 0);
            assertEq(bytes(out[i].name).length, 0);
        }
    }

    // =================================================================================================================
    // VeiledMarkets: behaviour checked and found correct
    // =================================================================================================================

    /// @dev Every path of one market, with the collateral checked after each batch and at the end.
    function _lifecycle(uint8 outcome) internal {
        _shield(creator, 100 * ONE);
        usdc.mint(bob.addr, 30 * ONE);
        Account[] memory all = new Account[](4);
        (all[0], all[1], all[2], all[3]) = (alice, bob, carol, creator);
        uint256 before;
        for (uint256 i; i < all.length; ++i) {
            before += _wealth(all[i].addr);
        }
        assertEq(_cash(address(markets)), 0);

        // opening at 70%: the pool keeps 428.57 YES and the creator the other 571.43
        uint256 id = _newMarket(1000 * ONE, 7e17, 100);

        // 1. buys on both sides, and the creator sells some of its YES
        _order(alice, id, 200 * ONE, 0, 0, 0);
        _order(bob, id, 0, 150 * ONE, 0, 0);
        _order(creator, id, 0, 0, 100 * ONE, 0);
        _run(id);
        _assertCovered(id, all, 1);

        // 2. a switch of sides, an order made of two calls, a cancelled order, and amounts that cannot be met
        _order(alice, id, 0, 20 * ONE, _yes(id, alice.addr) / 2, 0);
        _order(bob, id, 0, 10 * ONE, 0, 0);
        _order(bob, id, 5 * ONE, 0, 0, _no(id, bob.addr) / 4);
        _order(carol, id, 30 * ONE, 0, 0, 0);
        vm.prank(carol.addr);
        markets.cancelOrder(id);
        _order(carol, id, type(uint64).max / 2, 0, 0, 7);
        _run(id);
        assertEq(_yes(id, carol.addr), 0);
        _assertCovered(id, all, 2);

        // 3. a batch whose totals never come back
        _order(alice, id, 50 * ONE, 0, 0, _no(id, alice.addr));
        uint32 bId = _seal(id);
        vm.warp(block.timestamp + 1 days);
        markets.voidStaleBatch(id);
        markets.settle(id, markets.tradersOf(id, bId));
        _assertCovered(id, all, 3);

        // 4. a top-up of the noise fund, then a batch that clears
        vm.startPrank(bob.addr);
        usdc.approve(address(markets), 30 * ONE);
        markets.topUpFund(id, 30 * ONE);
        vm.stopPrank();
        _order(alice, id, 30 * ONE, 0, 0, 0);
        _order(carol, id, 0, 40 * ONE, 0, 0);
        _run(id);
        _assertCovered(id, all, 4);

        // 5. one batch sealed and one open when the answer comes: both clear, then the market ends
        _order(alice, id, 10 * ONE, 0, 0, 0);
        _seal(id);
        _order(bob, id, 0, 10 * ONE, 0, _no(id, bob.addr) / 2);
        _resolve(id, outcome);

        // the creator is paid first: the order of the payments does not matter
        markets.payCreator(id);
        uint256 afterwards;
        for (uint256 i; i < all.length; ++i) {
            markets.redeem(id, all[i].addr);
            assertEq(_plain(markets.owedTo(all[i].addr)), 0, "every payment moved");
            assertEq(markets.orderOf(id, all[i].addr).batch, 0, "no order left behind");
            afterwards += _wealth(all[i].addr);
        }
        uint256 left = _cash(address(markets));
        emit log_named_uint("units left in the contract at the end", left);
        assertEq(afterwards + left, before, "conservation");
        assertLe(left, DUST * 6, "only rounding dust stays in the contract");
    }

    function test_C2_everyPath_resolvedYes_paysEverybodyInFull() public {
        _lifecycle(1);
    }

    function test_C2_everyPath_resolvedNo_paysEverybodyInFull() public {
        _lifecycle(2);
    }

    function test_C2_everyPath_resolvedInvalid_paysEverybodyInFull() public {
        _lifecycle(3);
    }

    /// Paying out one market in full takes nothing that belongs to another market on the same token balance.
    function test_C3_twoMarkets_payingOutOne_leavesTheOthersCollateral() public {
        Account[] memory all = new Account[](4);
        (all[0], all[1], all[2], all[3]) = (alice, bob, carol, creator);
        uint256 a = _newMarket(1000 * ONE, HALF, 100);
        uint256 b = _newMarket(500 * ONE, 3e17, 50);
        for (uint256 round; round < 3; ++round) {
            _order(alice, a, 120 * ONE, 0, _yes(a, alice.addr) / 3, 0);
            _order(bob, a, 0, 80 * ONE, 0, _no(a, bob.addr) / 2);
            _run(a);
            _order(bob, b, 60 * ONE, 0, _yes(b, bob.addr) / 3, 0);
            _order(carol, b, 0, 90 * ONE, 0, _no(b, carol.addr) / 2);
            _run(b);
        }
        // market a has one batch sealed and one open when its answer comes: both clear, then it ends
        _order(alice, a, 10 * ONE, 0, 0, 0);
        _seal(a);
        _order(bob, a, 0, 10 * ONE, 0, 0);

        uint256 owesB = _liabilities(b, all);
        _resolve(a, 1);
        for (uint256 i; i < all.length; ++i) {
            markets.redeem(a, all[i].addr);
            assertEq(_plain(markets.owedTo(all[i].addr)), 0);
        }
        markets.payCreator(a);
        uint256 held = _cash(address(markets));
        assertGe(held, owesB, "market b is still covered");
        emit log_named_uint("units held beyond market b's claims once market a is paid out", held - owesB);
        assertLe(held - owesB, DUST * 6, "and market a left only dust");
        assertEq(_liabilities(b, all), owesB, "paying market a changed nothing in market b");

        _resolve(b, 2);
        for (uint256 i; i < all.length; ++i) {
            markets.redeem(b, all[i].addr);
            assertEq(_plain(markets.owedTo(all[i].addr)), 0);
        }
        markets.payCreator(b);
        assertEq(_plain(markets.owedTo(creator.addr)), 0);
        assertLe(_cash(address(markets)), DUST * 6);
    }

    /// When the fund cannot pay, its own sale is refunded too, and its cash is not touched.
    function test_C4_emptyFund_theFundsOwnSaleComesBack() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        markets.settleFund(id);
        uint64 fundYes = _yes(id, address(markets));
        uint64 fundNo = _no(id, address(markets));
        markets.emptyFund(id);

        uint64 cash = _cash(alice.addr);
        uint64 aliceYes = _yes(id, alice.addr);
        _order(alice, id, 50 * ONE, 0, aliceYes / 2, 0);
        uint32 bId = _seal(id);
        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        assertEq(_plain(noise.buyYes) + _plain(noise.buyNo), 0, "the fund bought nothing");
        assertGt(_plain(noise.sellYes) + _plain(noise.sellNo), 0, "but it did put shares up for sale");
        assertEq(_yes(id, address(markets)), fundYes - _plain(noise.sellYes));
        (uint64 buyYes, uint64 buyNo, uint64 net, bool empty,) = _totals(id, bId);
        assertTrue(empty);
        assertEq(uint256(buyYes) + buyNo + net, 0, "nothing of the batch is opened");
        _clear(id, bId);
        assertEq(uint8(markets.getBatch(id, bId).state), uint8(VeiledMarkets.BatchState.Voided));

        markets.settle(id, markets.tradersOf(id, bId));
        markets.settleFund(id);
        assertEq(_yes(id, address(markets)), fundYes);
        assertEq(_no(id, address(markets)), fundNo);
        assertEq(_plain(markets.fundCashOf(id)), 0);
        assertEq(_cash(alice.addr), cash, "alice's collateral is back");
        assertEq(_yes(id, alice.addr), aliceYes, "and her shares");
    }

    function test_C5_callsOutOfOrder_revert() public {
        uint256 id = _newMarket();
        vm.expectRevert(VeiledMarkets.BatchNotSealed.selector);
        markets.clearBatch(id, 0, 0, 0, false, hex"");
        vm.expectRevert(VeiledMarkets.BatchNotSealed.selector);
        markets.voidStaleBatch(id);
        vm.expectRevert(VeiledMarkets.NotResolved.selector);
        markets.payCreator(id);
        vm.expectRevert(VeiledMarkets.UnknownMarket.selector);
        markets.sealBatch(id + 1);

        uint64 cash = _cash(alice.addr);
        _order(alice, id, 100 * ONE, 0, 0, 0);
        uint32 bId = _seal(id);
        // sealed: no cancelling, no filling, no second seal
        vm.prank(alice.addr);
        vm.expectRevert(VeiledMarkets.NoOpenOrder.selector);
        markets.cancelOrder(id);
        markets.settle(id, _one(alice.addr));
        assertEq(markets.orderOf(id, alice.addr).batch, bId, "an order in a sealed batch stays where it is");
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector);
        markets.sealBatch(id);

        // the totals arrive after the batch was given up: too late
        (uint64 y, uint64 n, uint64 net, bool empty, bytes memory proof) = _totals(id, bId);
        vm.warp(block.timestamp + 1 days);
        markets.voidStaleBatch(id);
        vm.expectRevert(VeiledMarkets.BatchNotSealed.selector);
        markets.clearBatch(id, y, n, net, empty, proof);
        vm.expectRevert(VeiledMarkets.BatchNotSealed.selector);
        markets.voidStaleBatch(id);
        markets.settle(id, _one(alice.addr));
        markets.settle(id, _one(alice.addr)); // a second time: nothing
        assertEq(_cash(alice.addr), cash);

        // a cleared batch cannot be refunded, and nobody but sealBatch and payCreator settles the fund
        _order(alice, id, 100 * ONE, 0, 0, 0);
        bId = _seal(id);
        _clear(id, bId);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(VeiledMarkets.BatchNotSealed.selector);
        markets.voidStaleBatch(id);
        markets.settle(id, _one(address(markets)));
        assertEq(markets.orderOf(id, address(markets)).batch, bId);

        // the end waits for an order that is on its way, and then the order has traded
        _order(bob, id, 10 * ONE, 0, 0, 0);
        uint64 bobCash = _cash(bob.addr);
        resolver.set(markets.getMarket(id).questionId, 1);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id);
        bId = _seal(id);
        vm.expectRevert(VeiledMarkets.BatchPending.selector);
        markets.resolve(id);
        _clear(id, bId);
        markets.resolve(id);

        // after the end
        vm.expectRevert(VeiledMarkets.BatchNotReady.selector);
        markets.sealBatch(id);
        vm.prank(bob.addr);
        vm.expectRevert(VeiledMarkets.NoOpenOrder.selector);
        markets.cancelOrder(id);
        vm.expectRevert(VeiledMarkets.AlreadyResolved.selector);
        markets.topUpFund(id, 1);
        vm.expectRevert(VeiledMarkets.AlreadyResolved.selector);
        markets.cancelUnresolved(id);
        bytes32 rules = markets.getMarket(id).rulesHash;
        _orderExpecting(carol, id, rules, [ONE, 0, 0, 0], VeiledMarkets.TradingClosed.selector);
        markets.settle(id, _one(bob.addr)); // fills the order that was open when the answer came
        assertEq(_cash(bob.addr), bobCash, "it traded: no cash comes back");
        assertGt(_yes(id, bob.addr), 10 * ONE, "he holds the YES it bought");
    }

    function test_C6_cancelAndOrderAgain_countsOnce_andFillsOnce() public {
        uint256 id = _newMarket();
        uint64 cash = _cash(alice.addr);
        _order(alice, id, 30 * ONE, 0, 0, 0);
        vm.prank(alice.addr);
        markets.cancelOrder(id);
        _order(alice, id, 20 * ONE, 0, 0, 0);
        vm.prank(alice.addr);
        markets.cancelOrder(id);
        _order(alice, id, 10 * ONE, 0, 0, 0);
        assertEq(markets.getBatch(id, 1).orders, 1);
        assertEq(markets.tradersOf(id, 1).length, 3, "the list keeps one entry per attempt");
        assertEq(cash - _cash(alice.addr), 10 * ONE);

        uint32 bId = _seal(id);
        (uint64 buyYes,,,,) = _totals(id, bId);
        assertEq(buyYes, 10 * ONE + _plain(markets.orderOf(id, address(markets)).buyYes));
        _clear(id, bId);
        markets.settle(id, markets.tradersOf(id, bId)); // alice three times
        assertEq(_yes(id, alice.addr), _scale(10 * ONE, markets.getBatch(id, bId).buyYesMul));
    }

    /// A resolver that is down, or answers something that is not an outcome, cannot lock a market.
    function test_C8_aDownResolver_cannotLockAMarket() public {
        DownResolver broken = new DownResolver();
        vm.prank(admin.addr);
        markets.setResolver(address(broken), true);
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(broken);
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 aliceYes = _yes(id, alice.addr);
        uint64 cash = _cash(alice.addr);

        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector); // the resolver's own revert is not passed on
        markets.resolve(id);
        vm.expectRevert(VeiledMarkets.TooEarly.selector);
        markets.cancelUnresolved(id);
        vm.warp(p.resolveBy);
        vm.expectRevert(VeiledMarkets.TooEarly.selector);
        markets.cancelUnresolved(id);
        vm.warp(p.resolveBy + 1);
        markets.cancelUnresolved(id);
        markets.redeem(id, alice.addr);
        assertEq(_cash(alice.addr), cash + _scale(aliceYes, _yesMul(id)));
        markets.payCreator(id);

        // an answer outside 1..3 is no answer
        id = _newMarket();
        bytes32 q = markets.getMarket(id).questionId;
        resolver.set(q, 4);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
        markets.resolve(id);
        resolver.set(q, 3);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 3);
    }

    function test_C9_batchTotals_whoCanReadThem() public {
        uint256 id = _newMarket();
        _order(alice, id, 60 * ONE, 0, 0, 0);
        VeiledMarkets.Batch memory b = markets.getBatch(id, 1);
        // with one order in the batch the running total is that order: the very same handle
        assertEq(euint64.unwrap(b.buyYes), euint64.unwrap(markets.orderOf(id, alice.addr).buyYes));
        assertTrue(_canRead(b.buyYes, address(markets), alice));
        assertFalse(_canRead(b.buyYes, address(markets), bob));
        assertEq(b.reveal[0], bytes32(0));

        // with two orders nobody can read a total, and sealing does not change that
        _order(bob, id, 40 * ONE, 0, 0, 0);
        b = markets.getBatch(id, 1);
        euint64[4] memory totals = [b.buyYes, b.buyNo, b.sellYes, b.sellNo];
        for (uint256 i; i < 4; ++i) {
            _noOneElseReads(totals[i], address(markets), dave);
        }

        uint32 bId = _seal(id);
        b = markets.getBatch(id, bId);
        for (uint256 i; i < 3; ++i) {
            assertTrue(_isPublic(euint64.wrap(b.reveal[i])), "opened totals are public");
        }
        _totals(id, bId); // all four, with the flag
        totals = [b.buyYes, b.buyNo, b.sellYes, b.sellNo];
        for (uint256 i; i < 4; ++i) {
            _noOneElseReads(totals[i], address(markets), dave);
        }
    }

    function test_C9_fillsAndPayouts_areReadableOnlyByWhoIsPaid() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        _order(alice, id, 0, 0, _yes(id, alice.addr) / 2, 0);
        uint32 bId = _seal(id);
        _clear(id, bId);

        vm.recordLogs();
        markets.settle(id, _one(alice.addr));
        euint64 paid = _lastTransferTo(alice.addr);
        assertGt(_plain(paid), 0, "the proceeds of her sale");
        assertTrue(_canRead(paid, address(token), alice));
        _noOneElseReads(paid, address(token), alice);
        (euint64 yes, euint64 no) = markets.positionOf(id, alice.addr);
        _noOneElseReads(yes, address(markets), alice);
        _noOneElseReads(no, address(markets), alice);

        // the fund's values, to be tried again when the market is over
        _order(alice, id, ONE, 0, 0, 0);
        _seal(id);
        VeiledMarkets.Order memory noise = markets.orderOf(id, address(markets));
        (euint64 fundYes, euint64 fundNo) = markets.positionOf(id, address(markets));
        euint64[7] memory secret =
            [noise.buyYes, noise.buyNo, noise.sellYes, noise.sellNo, fundYes, fundNo, markets.fundCashOf(id)];

        _resolve(id, 1);
        vm.recordLogs();
        markets.redeem(id, alice.addr);
        paid = _lastTransferTo(alice.addr);
        assertGt(_plain(paid), 0);
        assertTrue(_canRead(paid, address(token), alice));
        _noOneElseReads(paid, address(token), alice);
        _noOneElseReads(markets.owedTo(alice.addr), address(markets), alice);

        vm.recordLogs();
        markets.payCreator(id);
        paid = _lastTransferTo(creator.addr);
        assertTrue(_canRead(paid, address(token), creator), "the creator learns the fund's total, as documented");
        _noOneElseReads(paid, address(token), creator);
        for (uint256 i; i < secret.length; ++i) {
            _noOneElseReads(secret[i], address(markets), dave);
        }
    }

    /// A market nobody traded in returns exactly what was paid in, for every opening price and outcome.
    function test_C14_untradedMarket_returnsTheFundingToTheCreator() public {
        _shield(creator, ONE); // so that the creator's confidential balance exists
        uint64[5] memory prices = [uint64(5e16), 3e17, 5e17, 8e17, 95e16];
        for (uint256 i; i < prices.length; ++i) {
            for (uint8 outcome = 1; outcome <= 3; ++outcome) {
                uint256 before = _wealth(creator.addr);
                uint256 id = _newMarket(1000 * ONE, prices[i], 100);
                VeiledMarkets.Market memory k = markets.getMarket(id);
                assertEq(k.maxSets, 1000 * ONE + 2 * BLUR);
                // the pool and the creator together hold exactly `liquidity` of each side
                assertEq(k.reserveYes + _yes(id, creator.addr), 1000 * ONE);
                assertEq(k.reserveNo + _no(id, creator.addr), 1000 * ONE);
                assertApproxEqAbs(BatchMath.poolPrice(k.reserveYes, k.reserveNo), prices[i], 1e10);
                _resolve(id, outcome);
                markets.redeem(id, creator.addr);
                markets.payCreator(id);
                uint256 back = _wealth(creator.addr);
                assertLe(back, before, "never more than was paid in");
                assertLe(before - back, outcome == 3 ? 8 : 0, "and all of it, less the rounding of INVALID");
            }
        }
        assertLe(_cash(address(markets)), 8 * 5);
    }

    function test_C15_topUp_isPaidToTheCreatorAtTheEnd() public {
        _shield(creator, ONE);
        uint256 before = _wealth(creator.addr);
        uint256 id = _newMarket();
        usdc.mint(bob.addr, 30 * ONE);
        vm.startPrank(bob.addr);
        usdc.approve(address(markets), 30 * ONE);
        markets.topUpFund(id, 30 * ONE);
        vm.stopPrank();
        assertEq(_plain(markets.fundCashOf(id)), 4 * BLUR + 30 * ONE);
        _resolve(id, 2);
        markets.payCreator(id);
        assertEq(_wealth(creator.addr), before + 30 * ONE);
        // nothing is owed to somebody who was never short-paid
        vm.prank(bob.addr);
        markets.claimOwed();
        assertEq(_plain(markets.owedTo(bob.addr)), 0);
        assertEq(_cash(address(markets)), 0);
    }

    function test_C16_createMarket_limits() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.liquidity = (uint64(1) << 55) - 6 * BLUR + 1; // funding one unit above MAX_SETS
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadParams.selector);
        markets.createMarket(p);

        p = _params(1000 * ONE, HALF, 100);
        p.resolveBy = p.tradingEnds;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadParams.selector);
        markets.createMarket(p);

        p = _params(1000 * ONE, HALF, 100);
        p.blurBits = 41;
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadParams.selector);
        markets.createMarket(p);

        p = _params(10 * ONE - 1, HALF, 100);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.BadParams.selector);
        markets.createMarket(p);
    }

    // =================================================================================================================
    // The resolvers: behaviour checked and found correct
    // =================================================================================================================

    function test_C10_chainlink_roundsAtExactlyTheTime() public {
        // a round at exactly the time counts as "at or before"
        (bytes32 q,,) = chainlink.open(abi.encode(address(feed), int256(61_000e8), uint64(t0 + 1000)));
        feed.push(61_500e8, t0 + 1000); // round 2
        feed.push(60_000e8, t0 + 1001); // round 3
        chainlink.settle(q, 2);
        (, uint8 outcome) = chainlink.resultOf(q);
        assertEq(outcome, 1);

        // two rounds before the time, the second at exactly the time: only the second is the last one
        (q,,) = chainlink.open(abi.encode(address(feed), int256(61_000e8), uint64(t0 + 2000)));
        feed.push(61_500e8, t0 + 1999); // round 4
        feed.push(60_500e8, t0 + 2000); // round 5
        feed.push(61_500e8, t0 + 2005); // round 6
        vm.expectRevert(ChainlinkResolver.NotLastRoundBeforeTime.selector);
        chainlink.settle(q, 4);
        vm.expectRevert(ChainlinkResolver.RoundAfterTime.selector);
        chainlink.settle(q, 6);
        chainlink.settle(q, 5);
        (, outcome) = chainlink.resultOf(q);
        assertEq(outcome, 2);
        vm.expectRevert(ChainlinkResolver.UnknownQuestion.selector);
        chainlink.settle(bytes32(uint256(99)), 5);
    }

    /// A feed that answers zeros for a round that does not exist yet (the real aggregators) is handled like one
    /// that reverts (the mock): the question waits.
    function test_C10_chainlink_missingRoundsThatAnswerZeros() public {
        phased.set(1, 10, 60_000e8, t0 - 100);
        (bytes32 q,,) = chainlink.open(abi.encode(address(phased), int256(0), uint64(t0 + 1000)));
        (, int256 strike,,,,) = chainlink.questions(q);
        assertEq(strike, 60_000e8);
        phased.set(1, 11, 61_500e8, t0 + 900);
        vm.warp(t0 + 1001);
        vm.expectRevert(ChainlinkResolver.NotLastRoundBeforeTime.selector); // round 12 is not there yet
        chainlink.settle(q, (uint80(1) << 64) | 11);
        vm.expectRevert(ChainlinkResolver.RoundAfterTime.selector); // a round that does not exist
        chainlink.settle(q, (uint80(1) << 64) | 12);
        vm.expectRevert(ChainlinkResolver.RoundAfterTime.selector);
        chainlink.settle(q, (uint80(7) << 64) | 1);

        phased.set(1, 12, 59_000e8, t0 + 1100);
        chainlink.settle(q, (uint80(1) << 64) | 11);
        (, uint8 outcome) = chainlink.resultOf(q);
        assertEq(outcome, 1);

        // a round without a positive answer settles nothing
        (q,,) = chainlink.open(abi.encode(address(phased), int256(61_000e8), uint64(t0 + 2000)));
        phased.set(1, 13, 0, t0 + 1900);
        phased.set(1, 14, 61_500e8, t0 + 2100);
        vm.warp(t0 + 2200);
        vm.expectRevert(ChainlinkResolver.BadPrice.selector);
        chainlink.settle(q, (uint80(1) << 64) | 13);
    }

    function test_C11_court_ties_refundEverybody() public {
        // one vote each way
        (bytes32 id,,) = court.open(abi.encode(t0 + 100, t0 + 200));
        vm.warp(t0 + 100);
        _vote(id, alice, 1);
        _vote(id, bob, 2);
        _vote(id, carol, 3);
        vm.warp(t0 + 200);
        _finalize(id);
        (, uint8 outcome) = court.resultOf(id);
        (,,,,, bool refunded,,,,,,,,,,,,,,,) = court.questions(id);
        assertEq(outcome, 3);
        assertTrue(refunded);

        // YES and INVALID tie ahead of NO
        uint64 t1 = uint64(block.timestamp);
        (id,,) = court.open(abi.encode(t1 + 300, t1 + 400));
        vm.prank(dave.addr);
        court.addReward(id, 7 * ONE);
        vm.warp(t1 + 300);
        _vote(id, alice, 1);
        _vote(id, bob, 1);
        _vote(id, carol, 2);
        _vote(id, mallory, 0);
        _vote(id, dave, 9);
        vm.warp(t1 + 400);
        vm.prank(dave.addr);
        vm.expectRevert(SealedCourt.NotVoting.selector);
        court.addReward(id, ONE);
        _finalize(id);
        (, outcome) = court.resultOf(id);
        (,,,,, refunded,,,,,,,,,,,,,,,) = court.questions(id);
        assertEq(outcome, 3);
        assertTrue(refunded);
        uint256 held = usdc.balanceOf(address(court));
        Account[5] memory voters = [alice, bob, carol, mallory, dave];
        for (uint256 i; i < 5; ++i) {
            uint256 before = usdc.balanceOf(voters[i].addr);
            court.claim(id, voters[i].addr);
            assertEq(usdc.balanceOf(voters[i].addr) - before, BOND);
        }
        vm.prank(dave.addr);
        court.reclaimReward(id);
        assertEq(held - usdc.balanceOf(address(court)), 5 * uint256(BOND) + 7 * ONE, "exactly this question's money");
    }

    function test_C11_court_thePot_isSplitRoundedDown_andNothingIsOverpaid() public {
        (bytes32 id,,) = court.open(abi.encode(t0 + 100, t0 + 200));
        vm.prank(dave.addr);
        court.addReward(id, 1); // one unit: the pot does not divide by two
        vm.warp(t0 + 100);
        _vote(id, alice, 2);
        _vote(id, bob, 2);
        _vote(id, carol, 1);
        vm.warp(t0 + 200);
        _finalize(id);
        (, uint8 outcome) = court.resultOf(id);
        assertEq(outcome, 2);

        Account[3] memory voters = [alice, bob, carol];
        uint64[3] memory before = [_cash(alice.addr), _cash(bob.addr), _cash(carol.addr)];
        court.claim(id, voters[0].addr);
        // the first payment fixes the share and shields the whole pot
        (,,,,,,, uint64 share,,,,,,,,,,,,,) = court.questions(id);
        assertEq(share, (3 * BOND + 1) / 2);
        assertEq(usdc.balanceOf(address(court)), 0, "the whole pot was wrapped");
        assertEq(_cash(address(court)), 3 * BOND + 1 - share);
        for (uint256 i = 1; i < 3; ++i) {
            court.claim(id, voters[i].addr);
        }
        assertEq(_cash(alice.addr) - before[0], share);
        assertEq(_cash(bob.addr) - before[1], share);
        assertEq(_cash(carol.addr) - before[2], 0);
        assertEq(_cash(address(court)), 1, "the odd unit stays in the court");
        vm.prank(dave.addr);
        vm.expectRevert(SealedCourt.NothingToClaim.selector); // a reward is only returned after a refund
        court.reclaimReward(id);
    }

    function test_C11_court_belowQuorum_makesItsMarketInvalid() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.resolverData = abi.encode(p.tradingEnds, p.tradingEnds + 1 days);
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        bytes32 q = markets.getMarket(id).questionId;
        vm.warp(p.tradingEnds);
        _vote(q, alice, 1);
        _vote(q, bob, 1);
        vm.warp(p.tradingEnds + 1 days);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector);
        markets.resolve(id);
        court.sealTally(q);
        vm.expectRevert(VeiledMarkets.ResolverNotDone.selector); // a day in which the result can be disputed
        markets.resolve(id);
        vm.warp(block.timestamp + WINDOW);
        markets.resolve(id);
        assertEq(markets.getMarket(id).outcome, 3);
    }

    // =================================================================================================================
    // The lens: behaviour checked and found correct
    // =================================================================================================================

    function _same(VeiledLens.BatchView memory v, uint256 id, uint32 bId) internal view {
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(v.id, bId);
        assertEq(v.state, uint8(b.state));
        assertEq(v.orders, b.orders);
        assertEq(v.openedAt, b.openedAt);
        assertEq(v.sealedAt, b.sealedAt);
        assertEq(v.clearedAt, b.clearedAt);
        assertEq(v.price, b.price);
        assertEq(v.totalBuyYes, b.totalBuyYes);
        assertEq(v.totalBuyNo, b.totalBuyNo);
        assertEq(v.netSell, b.netSell);
    }

    function test_C12_lens_repeatsTheContracts_fieldByField() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, 6e17, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(feed), int256(61_000e8), uint64(t0 + 8 days));
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        uint256 other = _newMarket();
        bytes32 q = markets.getMarket(id).questionId;

        // batch 1 cleared, batch 2 refunded, batch 3 open with an order in it
        _order(alice, id, 50 * ONE, 0, 0, 0);
        _order(bob, id, 0, 30 * ONE, 0, 0);
        _run(id);
        _order(bob, id, 0, 5 * ONE, 0, _no(id, bob.addr) / 2);
        uint32 bId = _seal(id);
        vm.warp(block.timestamp + 1 days);
        markets.voidStaleBatch(id);
        _order(alice, id, 7 * ONE, 0, _yes(id, alice.addr) / 2, 0);

        VeiledLens.BatchView[] memory rows = lens.batches(id, 0, 99);
        assertEq(rows.length, 3);
        assertEq(rows[0].state, 2);
        assertEq(rows[1].state, 3);
        assertEq(rows[2].state, 0);
        for (uint32 i; i < 3; ++i) {
            _same(rows[i], id, i + 1);
        }
        assertEq(lens.batches(id, 2, 1).length, 1);
        assertEq(lens.batches(id, 2, 1)[0].id, 2);
        assertEq(lens.batches(id, 4, 1).length, 0);

        VeiledLens.MarketView memory v = lens.market(id);
        assertEq(keccak256(abi.encode(v.market)), keccak256(abi.encode(markets.getMarket(id))));
        assertEq(v.question, markets.questionOf(id));
        assertEq(v.rules, markets.rulesOf(id));
        _same(v.open, id, 3);
        _same(v.previous, id, bId);
        assertEq(v.kind, 1);
        assertEq(v.answered, 0);
        assertEq(v.price.resolveTime, t0 + 8 days);
        assertEq(v.price.latestAt, t0 - 100);

        // bob's order is still in the refunded batch; alice's is in the open one
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (id, other);
        Account[2] memory who = [alice, bob];
        for (uint256 i; i < 2; ++i) {
            VeiledLens.AccountView[] memory a = lens.account(ids, who[i].addr);
            VeiledMarkets.Order memory o = markets.orderOf(id, who[i].addr);
            (euint64 yes, euint64 no) = markets.positionOf(id, who[i].addr);
            assertEq(a[0].id, id);
            assertEq(a[0].yes, euint64.unwrap(yes));
            assertEq(a[0].no, euint64.unwrap(no));
            assertEq(a[0].orderBatch, o.batch);
            assertEq(a[0].orderBatchState, uint8(markets.getBatch(id, o.batch).state));
            assertEq(a[0].order[0], euint64.unwrap(o.buyYes));
            assertEq(a[0].order[1], euint64.unwrap(o.buyNo));
            assertEq(a[0].order[2], euint64.unwrap(o.sellYes));
            assertEq(a[0].order[3], euint64.unwrap(o.sellNo));
            assertEq(a[1].id, other);
            assertEq(a[1].orderBatch, 0);
            assertEq(a[1].yes, bytes32(0));
        }
        assertEq(lens.account(ids, alice.addr)[0].orderBatch, 3);
        assertEq(lens.account(ids, bob.addr)[0].orderBatchState, 3);

        VeiledLens.WalletView memory w = lens.wallet(bob.addr);
        assertEq(w.owed, euint64.unwrap(markets.owedTo(bob.addr)));
        assertEq(w.cusdc, euint64.unwrap(token.confidentialBalanceOf(bob.addr)));
        assertEq(w.native, bob.addr.balance);
        assertEq(w.usdcToMarkets, usdc.allowance(bob.addr, address(markets)));
        assertEq(w.usdcToCourt, usdc.allowance(bob.addr, address(court)));
        assertEq(w.usdcToWrapper, usdc.allowance(bob.addr, address(token)));
        assertEq(w.marketsMayTakeCusdc, token.isOperator(bob.addr, address(markets)));

        // the resolver's answer shows before the market has taken it over
        feed.push(62_000e8, t0 + 8 days);
        feed.push(62_100e8, t0 + 8 days + 60);
        vm.warp(t0 + 8 days + 61);
        chainlink.settle(q, 2);
        v = lens.market(id);
        assertEq(v.answered, 1);
        assertEq(v.market.outcome, 0);
        assertEq(v.price.answer, 62_000e8);
        assertEq(v.price.latest, 62_100e8);
        // the order in batch 3 trades before the market ends; the empty batch 4 is closed by the end
        _drain(id);
        markets.resolve(id);
        v = lens.market(id);
        assertEq(v.market.outcome, 1);
        _same(v.previous, id, 3);
        assertEq(v.previous.state, 2);
        _same(v.open, id, 4);
        assertEq(v.open.state, 3);

        // paging never runs past either end
        (uint256 total, VeiledLens.MarketView[] memory list) = lens.page(999, 5);
        assertEq(total, 2);
        assertEq(list.length, 2);
        assertEq(list[0].id, other);
        (, list) = lens.page(1, 5);
        assertEq(list.length, 1);
        assertEq(list[0].id, id);
        (, list) = lens.live(0, 5);
        assertEq(list.length, 0);
        (, list) = lens.live(5, 0);
        assertEq(list.length, 0);
        (, list) = lens.live(5, 5);
        assertEq(list.length, 1);
        assertEq(list[0].id, other);
        assertEq(lens.market(77).market.creator, address(0));
    }

    function test_C12_lens_courtQuestion_andVote() public {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.resolverData = abi.encode(uint64(t0 + 7 days), uint64(t0 + 8 days));
        vm.prank(creator.addr);
        uint256 id = markets.createMarket(p);
        bytes32 q = markets.getMarket(id).questionId;

        vm.prank(alice.addr);
        court.addReward(q, 3 * ONE);
        vm.warp(t0 + 7 days);
        _vote(q, alice, 2);

        VeiledLens.MarketView memory v = lens.market(id);
        (
            uint64 opens,
            uint64 closes,
            uint32 voters,
            uint8 outcome,
            bool tallySealed,
            bool refunded,
            uint64 reward,,,,,,,,,,,,,,
        ) = court.questions(q);
        assertEq(v.kind, 2);
        assertEq(v.court.opens, opens);
        assertEq(v.court.closes, closes);
        assertEq(v.court.voters, voters);
        assertEq(v.court.voters, 1);
        assertEq(v.answered, outcome);
        assertEq(v.court.tallySealed, tallySealed);
        assertEq(v.court.refunded, refunded);
        assertEq(v.court.reward, reward);
        assertEq(v.court.reward, 3 * ONE);
        assertEq(v.court.bond, court.bond());
        assertEq(v.court.quorum, court.quorum());

        VeiledLens.VoteView memory mine = lens.vote(q, alice.addr);
        assertTrue(mine.voted);
        assertFalse(mine.claimed);
        assertEq(mine.ballot, euint8.unwrap(court.voteOf(q, alice.addr)));
        assertFalse(lens.vote(q, bob.addr).voted);

        vm.warp(t0 + 8 days);
        court.sealTally(q); // one voter, quorum three: refunded and INVALID
        assertEq(lens.market(id).answered, 0, "not the answer while it can be disputed");
        assertEq(lens.market(id).court.counted, 3);
        vm.warp(block.timestamp + WINDOW);
        court.claim(q, alice.addr);
        v = lens.market(id);
        assertEq(v.answered, 3);
        assertTrue(v.court.refunded);
        assertTrue(lens.vote(q, alice.addr).claimed);
    }
}

// =====================================================================================================================
// BatchMath: the fills of many orders against the pool's side of the batch
// =====================================================================================================================

contract ReviewTestMath is Test {
    function _scale(uint256 x, uint64 mul) internal pure returns (uint256) {
        return (x * mul) >> 32;
    }

    /// Whatever way a batch is split into orders, the shares and cash the orders receive (each rounded down as in
    /// VeiledMarkets._settle) never exceed the collateral the batch leaves behind.
    function testFuzz_C1_anySplitIntoOrders_staysBacked(
        uint64 rY,
        uint64 rN,
        uint64[4] memory buyYes,
        uint64[4] memory buyNo,
        uint64[4] memory sellYes,
        uint64[4] memory sellNo,
        uint16 fee
    ) public pure {
        uint256[4] memory total; // buy YES, buy NO, sell YES, sell NO
        for (uint256 i; i < 4; ++i) {
            buyYes[i] = uint64(bound(buyYes[i], 0, 1 << 46));
            buyNo[i] = uint64(bound(buyNo[i], 0, 1 << 46));
            sellYes[i] = uint64(bound(sellYes[i], 0, 1 << 46));
            sellNo[i] = uint64(bound(sellNo[i], 0, 1 << 46));
            total[0] += buyYes[i];
            total[1] += buyNo[i];
            total[2] += sellYes[i];
            total[3] += sellNo[i];
        }
        uint256 a = bound(rY, 1e6, 1 << 50);
        uint256 b = bound(rN, 1e6, 1 << 50);
        (BatchMath.Result memory r, uint256 taken) =
            BatchMath.clear(a, b, total[0], total[1], int256(total[2]) - int256(total[3]), bound(fee, 0, 200));
        vm.assume(r.ok);

        uint256 yesOut;
        uint256 noOut;
        uint256 cashOut;
        for (uint256 i; i < 4; ++i) {
            yesOut += _scale(buyYes[i], r.buyYesMul);
            noOut += _scale(buyNo[i], r.buyNoMul);
            cashOut += _scale(sellYes[i], r.sellYesMul) + _scale(sellNo[i], r.sellNoMul);
        }
        int256 backing = int256(total[0] + total[1] - taken) - int256(cashOut);
        int256 yes = int256(yesOut) - int256(total[2]) + int256(uint256(r.reserveYes)) - int256(a);
        int256 no = int256(noOut) - int256(total[3]) + int256(uint256(r.reserveNo)) - int256(b);
        assertLe(yes, backing, "YES outstanding grows by no more than the collateral");
        assertLe(no, backing, "NO outstanding grows by no more than the collateral");
        // the fee is rounded down, so the fund is never credited more than the buyers paid
        assertLe(taken, (total[0] * 200) / 10_000 + (total[1] * 200) / 10_000);
        // every multiplier is a rounded-down price
        assertLe(uint256(r.sellYesMul) + r.sellNoMul, 1 << 32);
    }

    /// INVALID: the pool, and any set of holders paid as in VeiledMarkets._worth, never take more than the larger
    /// side of the shares outstanding, which is what the collateral covers.
    function testFuzz_C1_invalidPayouts_neverExceedTheLargerSide(
        uint64 price,
        uint64 rY,
        uint64 rN,
        uint64[4] memory yes,
        uint64[4] memory no
    ) public pure {
        uint256 p = bound(price, 1e15, 1e18 - 1e15);
        (uint64 yesMul, uint64 noMul) = BatchMath.payoutMultipliers(p);
        uint256 a = bound(rY, 1e3, 1 << 55);
        uint256 b = bound(rN, 1e3, 1 << 55);
        uint256 paid = (a * yesMul + b * noMul) >> 32;
        uint256 allYes = a;
        uint256 allNo = b;
        for (uint256 i; i < 4; ++i) {
            yes[i] = uint64(bound(yes[i], 0, 1 << 53));
            no[i] = uint64(bound(no[i], 0, 1 << 53));
            paid += _scale(yes[i], yesMul) + _scale(no[i], noMul);
            allYes += yes[i];
            allNo += no[i];
        }
        assertLe(paid, allYes > allNo ? allYes : allNo);
    }
}
