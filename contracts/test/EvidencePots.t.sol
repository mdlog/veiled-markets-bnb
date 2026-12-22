// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {FHE, euint32, euint64, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {EvidencePots} from "../src/EvidencePots.sol";
import {Base} from "./Base.t.sol";

contract EvidencePotsTest is Base {
    EvidencePots internal pots;
    Account internal funder;
    Account internal dave;

    uint64 internal constant STAKE = 10e6;
    uint64 internal constant FEE = 5e5;
    uint32 internal constant EPOCH = 10 minutes;
    uint256 internal constant SCALE = 1e8;

    function setUp() public override {
        super.setUp();
        pots = new EvidencePots(VeiledMarkets(address(markets)), admin.addr);
        funder = makeAccount("funder");
        dave = makeAccount("dave");
        Account[6] memory all = [funder, alice, bob, carol, mallory, dave];
        for (uint256 i; i < all.length; ++i) {
            usdc.mint(all[i].addr, 1_000_000 * ONE);
            vm.prank(all[i].addr);
            usdc.approve(address(pots), type(uint256).max);
        }
    }

    // ---- helpers ---------------------------------------------------------------------------------------------

    /// @dev The market's last price in basis points: what these tests name as a pot's prior.
    function _priceOf(uint256 market) internal view returns (uint16) {
        return uint16((uint256(markets.getMarket(market).price) * 1e4) / 1e18);
    }

    function _openPot(uint256 market, uint64 subsidy) internal returns (uint256 potId) {
        uint16 prior = _priceOf(market); // read first: a prank is used up by the next call
        vm.prank(funder.addr);
        potId = pots.open(market, STAKE, FEE, uint64(block.timestamp + 1 days), EPOCH, prior, subsidy);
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

    function _resolve(uint256 market, uint8 outcome) internal {
        resolver.set(markets.getMarket(market).questionId, outcome);
        markets.resolve(market);
    }

    function _scores(uint256 potId) internal returns (uint64 up, uint64 all, bytes memory proof) {
        (bytes32 a, bytes32 b) = pots.scoreHandles(potId);
        Plaintexts memory pt;
        (pt, proof) = decryptPublicWithSignatures(a, b);
        return (pt.uint64At(0), pt.uint64At(1), proof);
    }

    function _score(uint256 potId) internal {
        pots.sealScores(potId);
        if (pots.getPot(potId).scored) return;
        (uint64 up, uint64 all, bytes memory proof) = _scores(potId);
        pots.postScores(potId, up, all, proof);
    }

    function _postForecast(uint256 potId) internal {
        pots.sealForecast(potId);
        (uint64 sum, bytes memory proof) = decryptPublicWithSignatures(euint64.wrap(pots.getPot(potId).pendingSum));
        pots.postForecast(potId, sum, proof);
    }

    function _item(uint256 potId, uint32 index) internal view returns (EvidencePots.Item memory) {
        return pots.getItems(potId, index, 1)[0];
    }

    /// @dev The credit of forecast `f` against the prior `m` if the market resolves `yes`, times 1e8.
    function _credit(uint256 f, uint256 m, bool yes) internal pure returns (int256) {
        if (yes) return int256((1e4 - m) * (1e4 - m)) - int256((1e4 - f) * (1e4 - f));
        return int256(m * m) - int256(f * f);
    }

    /// @dev What the contract pays an item, from the pot's public numbers.
    function _expected(uint256 potId, uint256 f, uint256 m) internal view returns (uint64) {
        EvidencePots.Pot memory p = pots.getPot(potId);
        if (p.lossMul == 0) return p.stake; // not scored
        int256 c = _credit(f, m, p.outcome == 1);
        if (c >= 0) return p.stake + uint64((uint256(c) * p.gainMul) >> 32);
        return p.stake - uint64((uint256(-c) * p.lossMul) >> 32);
    }

    function extDecrypt32(bytes32 handle, address contractAddress, uint256 key) external returns (uint256) {
        return decrypt(euint32.wrap(handle), contractAddress, key);
    }

    function extDecryptPublic32(bytes32 handle) external returns (uint256) {
        return decryptPublic(euint32.wrap(handle));
    }

    function _canReadForecast(uint256 potId, uint32 index, Account memory reader) internal returns (bool ok) {
        try this.extDecrypt32(euint32.unwrap(_item(potId, index).forecast), address(pots), reader.key) {
            ok = true;
        } catch {}
    }

    function _forecastIsPublic(uint256 potId, uint32 index) internal returns (bool ok) {
        try this.extDecryptPublic32(euint32.unwrap(_item(potId, index).forecast)) {
            ok = true;
        } catch {}
    }

    function _assertWithinBudget(string memory what) internal {
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint(string.concat(what, " HCU"), hcu.transaction);
        emit log_named_uint(string.concat(what, " depth"), hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000, what);
        assertLt(hcu.maxHandle, 5_000_000, what);
    }

    // ---- pots ------------------------------------------------------------------------------------------------

    function test_open_takesTheSubsidy_andAnyoneCanAddToIt() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        assertEq(_cash(address(pots)), 100 * ONE);
        vm.prank(alice.addr);
        pots.fund(potId, 40 * ONE);

        EvidencePots.Pot memory p = pots.getPot(potId);
        assertEq(p.subsidy, 140 * ONE);
        assertEq(p.funded, 140 * ONE);
        assertEq(pots.fundedBy(potId, funder.addr), 100 * ONE);
        assertEq(pots.fundedBy(potId, alice.addr), 40 * ONE);
        assertEq(pots.potsOf(market)[0], potId);

        // a second pot on the same market is allowed: nobody can block a market with a bad pot
        assertEq(_openPot(market, 50 * ONE), potId + 1);
    }

    function test_open_refusesBadParams() public {
        uint256 market = _newMarket();
        uint64 ends = markets.getMarket(market).tradingEnds;
        uint64 soon = uint64(block.timestamp + 1 hours);
        vm.startPrank(funder.addr);
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(999, STAKE, FEE, soon, EPOCH, 5000, 100 * ONE); // no such market
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, FEE, ends + 1, EPOCH, 5000, 100 * ONE); // items after trading ends
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, FEE, uint64(block.timestamp), EPOCH, 5000, 100 * ONE); // cutoff not in the future
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, ONE - 1, ONE / 20, soon, EPOCH, 5000, 100 * ONE); // stake too small
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, 500 * ONE + 1, 25 * ONE, soon, EPOCH, 5000, 1000 * ONE); // stake too large
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, STAKE / 10 + 1, soon, EPOCH, 5000, 100 * ONE); // fee above a tenth of the stake
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, STAKE / 100 - 1, soon, EPOCH, 5000, 100 * ONE); // fee below a hundredth of it
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, FEE, soon, 30, 5000, 100 * ONE); // epoch too short
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, FEE, soon, EPOCH, 99, 100 * ONE); // a prior below 1%
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, FEE, soon, EPOCH, 9901, 100 * ONE); // a prior above 99%
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.open(market, STAKE, FEE, soon, EPOCH, 5000, STAKE - 1); // a subsidy that could not pay one item

        // the smallest and the largest of each are accepted
        pots.open(market, ONE, ONE / 100, soon, 60, 100, ONE);
        pots.open(market, 500 * ONE, 50 * ONE, ends, 7 days, 9900, 500 * ONE);
        vm.stopPrank();

        _resolve(market, 1);
        vm.expectRevert(EvidencePots.BadParams.selector);
        vm.prank(funder.addr);
        pots.open(market, STAKE, FEE, soon, EPOCH, 5000, 100 * ONE); // the market is over
    }

    // ---- items -----------------------------------------------------------------------------------------------

    function test_commit_takesStakeAndFee_andOnlyTheSenderCanReadTheForecast() public {
        uint256 market = _newMarket(1000 * ONE, 3e17, 100);
        uint256 potId = _openPot(market, 100 * ONE);
        uint256 before = usdc.balanceOf(alice.addr);
        uint32 index = _commit(potId, alice, 7200, keccak256("because"));

        assertEq(before - usdc.balanceOf(alice.addr), STAKE + FEE);
        assertEq(_cash(address(pots)), 100 * ONE + STAKE + FEE);
        EvidencePots.Pot memory p = pots.getPot(potId);
        assertEq(p.items, 1);
        assertEq(p.subsidy, 100 * ONE + FEE, "the fee joins the subsidy");
        assertEq(p.funded, 100 * ONE);

        EvidencePots.Item memory it = _item(potId, index);
        assertEq(it.sender, alice.addr);
        assertEq(p.prior, 3000, "what the item is scored against is the pot's, fixed when it opened");
        assertEq(it.reasonsHash, keccak256("because"));
        assertEq(plaintextOf(it.forecast), 7200);
        assertTrue(_canReadForecast(potId, index, alice));
        assertFalse(_canReadForecast(potId, index, bob));
        assertFalse(_canReadForecast(potId, index, funder));
        assertFalse(_forecastIsPublic(potId, index));
    }

    function test_commit_closesAtTheCutoff_andWhenTheMarketIsOver() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        (externalEuint32 enc, bytes memory proof) = encryptUint32(6000, address(pots), alice.addr);

        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(EvidencePots.Closed.selector);
        vm.prank(alice.addr);
        pots.commit(potId, enc, proof, bytes32(0));
        vm.expectRevert(EvidencePots.Closed.selector);
        vm.prank(alice.addr);
        pots.fund(potId, ONE);

        uint256 second = _openPot(_newMarket(), 100 * ONE);
        _resolve(pots.getPot(second).market, 1);
        (enc, proof) = encryptUint32(9999, address(pots), alice.addr);
        vm.expectRevert(EvidencePots.Closed.selector);
        vm.prank(alice.addr);
        pots.commit(second, enc, proof, bytes32(0));
    }

    function test_aForecastAbove100Percent_countsAsThePrior() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        uint32 index = _commit(potId, alice, 10_001);
        _commit(potId, bob, 8000);
        _commit(potId, carol, 2000);
        assertEq(plaintextOf(_item(potId, index).forecast), 5000);

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        _score(potId);
        uint64 before = _cash(alice.addr);
        pots.claim(potId, index);
        assertEq(_cash(alice.addr) - before, STAKE, "it earns and loses nothing");
    }

    // ---- the crowd forecast ----------------------------------------------------------------------------------

    function test_forecast_opensOnlyTheMean_ofAtLeastThreeNewItems() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        _commit(potId, alice, 6000);
        _commit(potId, bob, 7000);
        vm.expectRevert(EvidencePots.TooFew.selector);
        pots.sealForecast(potId);

        _commit(potId, carol, 8000);
        _postForecast(potId);
        EvidencePots.Pot memory p = pots.getPot(potId);
        assertEq(p.forecast, 7000);
        assertEq(p.forecastItems, 3);
        for (uint32 i; i < 3; ++i) {
            assertFalse(_forecastIsPublic(potId, i), "no single forecast is opened");
        }

        // two more are not a crowd; three more still wait for the epoch
        _commit(potId, mallory, 1000);
        _commit(potId, dave, 2000);
        vm.expectRevert(EvidencePots.TooFew.selector);
        pots.sealForecast(potId);
        _commit(potId, alice, 3000);
        vm.expectRevert(EvidencePots.TooEarly.selector);
        pots.sealForecast(potId);

        vm.warp(block.timestamp + EPOCH);
        _postForecast(potId);
        p = pots.getPot(potId);
        assertEq(p.forecast, 4500, "the mean of all six");
        assertEq(p.forecastItems, 6);
    }

    function test_forecast_needsTheSignedSum() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        vm.expectRevert(EvidencePots.NothingPending.selector);
        pots.postForecast(potId, 1, "");

        _commit(potId, alice, 6000);
        _commit(potId, bob, 7000);
        _commit(potId, carol, 8000);
        pots.sealForecast(potId);
        (uint64 sum, bytes memory proof) = decryptPublicWithSignatures(euint64.wrap(pots.getPot(potId).pendingSum));
        assertEq(sum, 21_000);
        vm.expectRevert();
        pots.postForecast(potId, sum + 3000, proof);
        pots.postForecast(potId, sum, proof);
        vm.expectRevert(EvidencePots.NothingPending.selector);
        pots.postForecast(potId, sum, proof);
    }

    // ---- the result ------------------------------------------------------------------------------------------

    function test_yes_paysEachItemByTheScoringRule() public {
        uint256 market = _newMarket(); // price 50%
        uint256 potId = _openPot(market, 100 * ONE);
        uint32 a = _commit(potId, alice, 8000); // toward YES
        uint32 b = _commit(potId, bob, 2000); // toward NO
        uint32 c = _commit(potId, carol, 5000); // the prior

        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(EvidencePots.NotResolved.selector);
        pots.sealScores(potId);
        _resolve(market, 1);
        vm.expectRevert(EvidencePots.NotScored.selector);
        pots.claim(potId, a);
        _score(potId);

        EvidencePots.Pot memory p = pots.getPot(potId);
        // credit if YES = (1 - 0.5)^2 - (1 - f)^2: +0.21 for 80%, -0.39 for 20%, 0 for 50%
        assertEq(p.pos, 0.21e8);
        assertEq(p.neg, 0.39e8);
        assertEq(p.gains, (uint256(STAKE) * 21) / 100);

        uint64[3] memory before = [_cash(alice.addr), _cash(bob.addr), _cash(carol.addr)];
        pots.claim(potId, a);
        pots.claim(potId, b);
        pots.claim(potId, c);
        assertApproxEqAbs(_cash(alice.addr) - before[0], STAKE + (STAKE * 21) / 100, 2, "stake plus 21%");
        assertApproxEqAbs(_cash(bob.addr) - before[1], STAKE - (STAKE * 39) / 100, 2, "stake less 39%");
        assertEq(_cash(carol.addr) - before[2], STAKE, "the prior itself earns nothing");
        assertEq(_cash(alice.addr) - before[0], _expected(potId, 8000, 5000));
        assertEq(_cash(bob.addr) - before[1], _expected(potId, 2000, 5000));

        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.claim(potId, a);
        assertEq(plaintextOf(_item(potId, a).paid), _expected(potId, 8000, 5000), "the sender can read what was paid");
    }

    function test_no_isTheMirrorImage() public {
        uint256 market = _newMarket(1000 * ONE, 3e17, 100); // price 30%
        uint256 potId = _openPot(market, 100 * ONE);
        uint32 a = _commit(potId, alice, 9000);
        uint32 b = _commit(potId, bob, 500);
        _commit(potId, carol, 3000); // the prior: no credit either way

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 2);
        _score(potId);
        EvidencePots.Pot memory p = pots.getPot(potId);
        // credit if NO = 0.3^2 - f^2: -0.72 for 90%, +0.0875 for 5%
        assertEq(p.neg, 0.72e8);
        assertEq(p.pos, 0.0875e8);

        (uint64 alice0, uint64 bob0) = (_cash(alice.addr), _cash(bob.addr));
        pots.claim(potId, a);
        pots.claim(potId, b);
        assertEq(_cash(alice.addr) - alice0, _expected(potId, 9000, 3000));
        assertEq(_cash(bob.addr) - bob0, _expected(potId, 500, 3000));
        assertApproxEqAbs(_cash(alice.addr) - alice0, STAKE - (STAKE * 72) / 100, 2);
        assertApproxEqAbs(_cash(bob.addr) - bob0, STAKE + (STAKE * 875) / 10_000, 2);
    }

    function test_gainsNeverExceedTheSubsidy() public {
        uint256 market = _newMarket(1000 * ONE, 1e17, 100); // price 10%
        uint256 potId = _openPot(market, STAKE); // the smallest subsidy: one stake
        Account[5] memory senders = [alice, bob, carol, mallory, dave];
        for (uint256 i; i < senders.length; ++i) {
            _commit(potId, senders[i], 9900); // each would gain 0.81 of a stake
        }

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        _score(potId);
        EvidencePots.Pot memory p = pots.getPot(potId);
        assertEq(p.gains, p.subsidy, "the winners wanted more than the pot holds");
        assertEq(p.subsidy, STAKE + 5 * FEE);

        uint256 gained;
        for (uint32 i; i < senders.length; ++i) {
            uint64 before = _cash(senders[i].addr);
            pots.claim(potId, i);
            uint64 got = _cash(senders[i].addr) - before;
            assertEq(got, _expected(potId, 9900, 1000));
            gained += got - STAKE;
        }
        assertLe(gained, p.subsidy);
        assertApproxEqAbs(gained, p.subsidy, 8, "and they share all of it");
    }

    function test_invalid_returnsEveryStake_andTheWholeSubsidy() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        uint32 a = _commit(potId, alice, 9000);
        uint32 b = _commit(potId, bob, 100);

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 3);
        pots.sealScores(potId);
        assertTrue(pots.getPot(potId).scored, "nothing to decrypt");

        (uint64 alice0, uint64 bob0, uint64 funder0) = (_cash(alice.addr), _cash(bob.addr), _cash(funder.addr));
        pots.claim(potId, a);
        pots.claim(potId, b);
        pots.refund(potId, funder.addr);
        assertEq(_cash(alice.addr) - alice0, STAKE);
        assertEq(_cash(bob.addr) - bob0, STAKE);
        assertEq(_cash(funder.addr) - funder0, 100 * ONE);
        assertEq(pots.seed(), 2 * FEE, "the fees have no funder to go back to");
        assertEq(_cash(address(pots)), pots.seed());
    }

    function test_scores_needTheSignedSums() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        _commit(potId, alice, 8000);
        _commit(potId, bob, 2000);
        _commit(potId, carol, 6000);
        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        pots.sealScores(potId);
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.sealScores(potId);

        (uint64 up, uint64 all, bytes memory proof) = _scores(potId);
        vm.expectRevert();
        pots.postScores(potId, up + 1, all, proof);
        vm.expectRevert();
        pots.postScores(potId, up, all + 1e8, proof);
        pots.postScores(potId, up, all, proof);
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.postScores(potId, up, all, proof);
    }

    function test_funders_getBackWhatTheItemsDidNotGain_andForfeitsGoToTheSeed() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 60 * ONE);
        vm.prank(alice.addr);
        pots.fund(potId, 40 * ONE);
        _commit(potId, bob, 8000);
        _commit(potId, carol, 2000);
        _commit(potId, dave, 5000);

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        vm.expectRevert(EvidencePots.NotScored.selector);
        pots.refund(potId, funder.addr);
        _score(potId);

        EvidencePots.Pot memory p = pots.getPot(potId);
        uint256 left = p.subsidy - p.gains;
        (uint64 funder0, uint64 alice0) = (_cash(funder.addr), _cash(alice.addr));
        pots.refund(potId, funder.addr);
        pots.refund(potId, alice.addr);
        assertEq(_cash(funder.addr) - funder0, (60 * ONE * left) / p.subsidy);
        assertEq(_cash(alice.addr) - alice0, (40 * ONE * left) / p.subsidy);
        vm.expectRevert(EvidencePots.NothingToClaim.selector);
        pots.refund(potId, funder.addr);
        vm.expectRevert(EvidencePots.NothingToClaim.selector);
        pots.refund(potId, bob.addr);

        // carol lost 39% of a stake: it is in the seed (less the rounding allowance), not with a funder
        uint256 forfeits = (uint256(STAKE) * 39) / 100 - 6;
        uint256 feesLeft = (uint256(3 * FEE) * left) / p.subsidy;
        assertEq(pots.seed(), forfeits + feesLeft);

        pots.claim(potId, 0);
        pots.claim(potId, 1);
        pots.claim(potId, 2);
        assertGe(_cash(address(pots)), pots.seed(), "everything paid, the seed is still covered");
        assertLe(_cash(address(pots)) - pots.seed(), 12, "and almost nothing else is left");
    }

    function test_seed_canOnlyGoIntoAPot_andOnlyTheOwnerDirectsIt() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        _commit(potId, alice, 100);
        _commit(potId, bob, 5000);
        _commit(potId, carol, 5000);
        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        _score(potId);
        uint64 seed = pots.seed();
        assertGt(seed, 2 * ONE);

        uint256 next = _openPot(_newMarket(), 100 * ONE);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory.addr));
        vm.prank(mallory.addr);
        pots.seedPot(next, seed);
        vm.startPrank(admin.addr);
        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.seedPot(next, seed + 1);
        vm.expectRevert(EvidencePots.Closed.selector);
        pots.seedPot(potId, seed); // a pot past its cutoff
        pots.seedPot(next, seed);
        vm.stopPrank();

        assertEq(pots.seed(), 0);
        EvidencePots.Pot memory p = pots.getPot(next);
        assertEq(p.subsidy, 100 * ONE + seed);
        assertEq(p.funded, 100 * ONE, "seed is not a funder's money: it does not come back to one");
    }

    // ---- reasons and records ---------------------------------------------------------------------------------

    function test_reasons_arePublishedAfterTheCutoff_andAnItemWithReasonsWaitsForThem() public {
        string memory text = '{"v":1,"note":"The feed has printed above the line since 09:00.","salt":"8f3a"}';
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        uint32 index = _commit(potId, alice, 8000, keccak256(bytes(text)));
        uint32 plain = _commit(potId, bob, 8000);
        _commit(potId, carol, 4000);

        vm.expectRevert(EvidencePots.TooEarly.selector);
        pots.publishReasons(potId, index, text);

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        _score(potId);
        vm.expectRevert(EvidencePots.ReasonsNotPublished.selector);
        pots.claim(potId, index);
        pots.claim(potId, plain); // an item without reasons has nothing to publish

        vm.expectRevert(EvidencePots.BadParams.selector);
        pots.publishReasons(potId, index, "something else");
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.publishReasons(potId, plain, "");

        vm.expectEmit(true, true, false, true, address(pots));
        emit EvidencePots.ReasonsPublished(potId, index, text);
        vm.prank(carol.addr); // anyone who holds the text may send it
        pots.publishReasons(potId, index, text);
        vm.expectRevert(EvidencePots.AlreadyDone.selector);
        pots.publishReasons(potId, index, text);

        uint64 before = _cash(alice.addr);
        pots.claim(potId, index);
        assertEq(_cash(alice.addr) - before, _expected(potId, 8000, 5000));
    }

    function test_pause_stopsNewPotsSubsidyAndForecasts_butNotPayments() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        bytes32 hash = keccak256("because");
        _commit(potId, alice, 8000, hash);
        _commit(potId, bob, 2000);
        _commit(potId, dave, 5000);

        vm.prank(admin.addr);
        markets.setPaused(true);

        vm.startPrank(funder.addr);
        vm.expectRevert(EvidencePots.IsPaused.selector);
        pots.open(market, STAKE, FEE, uint64(block.timestamp + 1 days), EPOCH, 5000, 100 * ONE);
        vm.expectRevert(EvidencePots.IsPaused.selector);
        pots.fund(potId, ONE);
        vm.stopPrank();
        (externalEuint32 enc, bytes memory proof) = encryptUint32(6000, address(pots), carol.addr);
        vm.prank(carol.addr);
        vm.expectRevert(EvidencePots.IsPaused.selector);
        pots.commit(potId, enc, proof, bytes32(0));

        // everything that pays somebody still runs
        vm.warp(pots.getPot(potId).cutoff);
        pots.publishReasons(potId, 0, "because");
        _resolve(market, 1);
        _score(potId);
        pots.claim(potId, 0);
        pots.claim(potId, 1);
        pots.refund(potId, funder.addr);
        assertGt(_plain(_item(potId, 0).paid), STAKE);
        assertEq(pots.fundedBy(potId, funder.addr), 0);
    }

    function test_aSenderCanOpenTheirOwnForecast_afterTheCutoff() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        uint32 index = _commit(potId, alice, 6400);

        vm.expectRevert(EvidencePots.TooEarly.selector);
        vm.prank(alice.addr);
        pots.publishForecast(potId, index);

        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(EvidencePots.NotAllowed.selector);
        vm.prank(bob.addr);
        pots.publishForecast(potId, index);
        assertFalse(_forecastIsPublic(potId, index));

        vm.prank(alice.addr);
        pots.publishForecast(potId, index);
        assertTrue(_forecastIsPublic(potId, index));
        assertEq(decryptPublic(_item(potId, index).forecast), 6400);
        assertTrue(_item(potId, index).published);
    }

    // ---- properties ------------------------------------------------------------------------------------------

    /// @dev Two forecasts on both sides of the prior never beat the stakes they cost, whatever wins.
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_forecastingBothSides_neverComesOutAhead(uint256 priceSeed, uint256 distanceSeed, bool yesWins)
        public
    {
        uint64 price = uint64(bound(priceSeed, 5e16, 95e16));
        uint256 market = _newMarket(1000 * ONE, price, 100);
        uint256 potId = _openPot(market, 1000 * ONE);
        uint256 m = (uint256(price) * 1e4) / 1e18;
        uint256 distance = bound(distanceSeed, 1, m < 5000 ? m : 1e4 - m); // the same distance on both sides
        uint32 a = _commit(potId, alice, uint32(m + distance));
        uint32 b = _commit(potId, alice, uint32(m - distance));
        _commit(potId, bob, uint32(m)); // a third item, so that the pot is scored

        vm.warp(block.timestamp + 1 days);
        _resolve(market, yesWins ? 1 : 2);
        _score(potId);
        uint64 before = _cash(alice.addr);
        pots.claim(potId, a);
        pots.claim(potId, b);
        uint64 got = _cash(alice.addr) - before;
        assertLe(got, 2 * STAKE, "the pair never comes out ahead");
        if (distance >= 100) assertLt(got, 2 * STAKE, "and a pair one point apart or more loses");
    }

    /// @dev No two forecasts come out ahead whatever wins. Every item has the same prior, and at the prior's own odds
    ///      every forecast loses on average, so a pair that gains on one answer must lose on the other. (It may gain
    ///      more than it loses: with a prior of 95% a forecast of 50% risks 0.25 of a stake to win 0.65. That is a
    ///      bet against the prior, not free money.) When an item was scored against the market's price at the moment
    ///      it was sent, two forecasts sent at two prices did come out ahead both ways.
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_noPairOfForecasts_comesOutAheadWhateverWins(uint256 priorSeed, uint256 one, uint256 two) public {
        uint64 price = uint64(bound(priorSeed, 5e16, 95e16));
        uint256 market = _newMarket(1000 * ONE, price, 100);
        uint256 potId = _openPot(market, 1000 * ONE);
        uint32 a = _commit(potId, alice, uint32(bound(one, 0, 1e4)));
        uint32 b = _commit(potId, alice, uint32(bound(two, 0, 1e4)));
        _commit(potId, bob, _priceOf(market)); // a third item, so that the pot is scored
        vm.warp(block.timestamp + 1 days);

        uint256 snapshot = vm.snapshotState();
        uint64[2] memory got;
        for (uint8 outcome = 1; outcome <= 2; ++outcome) {
            _resolve(market, outcome);
            _score(potId);
            uint64 before = _cash(alice.addr);
            pots.claim(potId, a);
            pots.claim(potId, b);
            got[outcome - 1] = _cash(alice.addr) - before;
            vm.revertToState(snapshot);
        }
        assertFalse(got[0] > 2 * STAKE && got[1] > 2 * STAKE, "ahead if YES and ahead if NO");
        // the average at the prior's odds, times 1e4; each payment may be rounded in the item's favour by one unit
        uint256 m = _priceOf(market);
        assertLe(m * got[0] + (1e4 - m) * got[1], 1e4 * (2 * uint256(STAKE) + 2), "a loss at the prior's own odds");
    }

    /// @dev Whatever is sent and whatever wins, the pot pays every item and every funder and still covers the seed.
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_thePotCoversEveryClaim(uint256 seed, uint8 count, uint8 outcomeSeed, bool smallSubsidy) public {
        uint64 price = uint64(bound(uint256(keccak256(abi.encode(seed, "price"))), 5e16, 95e16));
        uint256 market = _newMarket(1000 * ONE, price, 100);
        uint256 potId = _openPot(market, smallSubsidy ? STAKE : 500 * ONE);
        uint256 m = (uint256(price) * 1e4) / 1e18;
        uint32 n = uint32(bound(count, 1, 8));
        Account[5] memory senders = [alice, bob, carol, mallory, dave];
        uint32[] memory forecasts = new uint32[](n);
        for (uint32 i; i < n; ++i) {
            forecasts[i] = uint32(bound(uint256(keccak256(abi.encode(seed, i))), 0, 10_500)); // some are out of range
            _commit(potId, senders[i % 5], forecasts[i]);
        }
        uint256 paidIn = uint256(n) * (STAKE + FEE) + (smallSubsidy ? STAKE : 500 * ONE);
        assertEq(_cash(address(pots)), paidIn);

        vm.warp(block.timestamp + 1 days);
        _resolve(market, uint8(bound(outcomeSeed, 1, 3)));
        _score(potId);

        uint256 paidOut;
        for (uint32 i; i < n; ++i) {
            address who = senders[i % 5].addr;
            uint64 before = _cash(who);
            pots.claim(potId, i);
            uint64 got = _cash(who) - before;
            uint256 f = forecasts[i] > 1e4 ? m : forecasts[i];
            assertEq(got, _expected(potId, f, m), "an item is paid by the public rule");
            assertLe(got, 2 * STAKE, "never more than twice the stake");
            paidOut += got;
        }
        uint64 funder0 = _cash(funder.addr);
        pots.refund(potId, funder.addr);
        paidOut += _cash(funder.addr) - funder0;

        assertEq(_cash(address(pots)), paidIn - paidOut);
        assertGe(_cash(address(pots)), pots.seed(), "what is left covers the seed");
        assertLe(_cash(address(pots)) - pots.seed(), 4 * uint256(n) + 4, "and only rounding dust is left besides");
    }

    // ---- compute budget --------------------------------------------------------------------------------------

    function test_everyCallFitsTheComputeBudget() public {
        uint256 market = _newMarket();
        uint256 potId = _openPot(market, 100 * ONE);
        _commit(potId, alice, 6000);
        _commit(potId, bob, 7000);

        (externalEuint32 enc, bytes memory proof) = encryptUint32(3000, address(pots), carol.addr);
        resetHCU();
        vm.prank(carol.addr);
        pots.commit(potId, enc, proof, bytes32(0));
        _assertWithinBudget("commit");

        resetHCU();
        pots.sealForecast(potId);
        _assertWithinBudget("sealForecast");

        vm.warp(block.timestamp + 1 days);
        _resolve(market, 1);
        resetHCU();
        pots.sealScores(potId);
        _assertWithinBudget("sealScores");
        (uint64 up, uint64 all, bytes memory scoreProof) = _scores(potId);
        pots.postScores(potId, up, all, scoreProof);

        resetHCU();
        pots.claim(potId, 0);
        _assertWithinBudget("claim");
        resetHCU();
        pots.refund(potId, funder.addr);
        _assertWithinBudget("refund");
    }
}
