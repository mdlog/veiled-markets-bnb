// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {VeiledGovernor} from "../src/VeiledGovernor.sol";
import {EvidencePots} from "../src/EvidencePots.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {MockFeed, MockResolver} from "./mocks/Mocks.sol";
import {Base} from "./Base.t.sol";

contract VeiledGovernorTest is Base {
    VeiledGovernor internal governor;
    ChainlinkResolver internal chainlink;
    EvidencePots internal pots;
    MockFeed internal feed;
    Account internal multisig;
    Account internal guardian;

    uint64 internal constant DELAY = 72 hours;
    uint64 internal constant LONG = 7 days;

    function setUp() public override {
        super.setUp();
        multisig = makeAccount("multisig");
        guardian = makeAccount("guardian");
        feed = new MockFeed();
        chainlink = new ChainlinkResolver(admin.addr, new address[](0));
        pots = new EvidencePots(VeiledMarkets(address(markets)), admin.addr);
        governor = new VeiledGovernor(address(markets), multisig.addr, guardian.addr, DELAY, LONG);

        // the handover of the deploy script: the deployer offers each contract, the governor takes it
        vm.startPrank(admin.addr);
        markets.transferOwnership(address(governor));
        chainlink.transferOwnership(address(governor));
        pots.transferOwnership(address(governor));
        vm.stopPrank();
        governor.accept(address(markets));
        governor.accept(address(chainlink));
        governor.accept(address(pots));
    }

    function _schedule(address target, bytes memory data) internal returns (bytes32 id) {
        vm.prank(multisig.addr);
        id = governor.schedule(target, data, bytes32(0));
    }

    function _setFeed(bool allowed) internal view returns (bytes memory) {
        return abi.encodeCall(ChainlinkResolver.setFeed, (address(feed), allowed));
    }

    /// @dev A call of the short class, on the markets contract: its effect is easy to read back.
    function _setPaused() internal pure returns (bytes memory) {
        return abi.encodeCall(VeiledMarkets.setPaused, (true));
    }

    function _setResolver(address r, bool allowed) internal pure returns (bytes memory) {
        return abi.encodeCall(VeiledMarkets.setResolver, (r, allowed));
    }

    // ---- handover ----------------------------------------------------------------------------------------------

    function test_handover_theGovernorOwnsEverything_andTheDeployerCanDoNothing() public {
        assertEq(markets.owner(), address(governor));
        assertEq(chainlink.owner(), address(governor));
        assertEq(pots.owner(), address(governor));

        Account[3] memory keys = [admin, multisig, guardian];
        for (uint256 i; i < keys.length; ++i) {
            bytes memory unauthorized =
                abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keys[i].addr);
            vm.startPrank(keys[i].addr);
            vm.expectRevert(unauthorized);
            markets.setPaused(true);
            vm.expectRevert(unauthorized);
            markets.setResolver(address(0xBEEF), true);
            vm.expectRevert(unauthorized);
            chainlink.setFeed(address(feed), true);
            vm.expectRevert(unauthorized);
            pots.seedPot(1, 1);
            vm.expectRevert(unauthorized);
            markets.transferOwnership(keys[i].addr);
            vm.stopPrank();
        }
    }

    function test_deploy_refusesShortDelays() public {
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        new VeiledGovernor(address(markets), multisig.addr, guardian.addr, DELAY - 1, LONG);
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        new VeiledGovernor(address(markets), multisig.addr, guardian.addr, DELAY, LONG - 1);
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        new VeiledGovernor(address(markets), address(0), guardian.addr, DELAY, LONG);
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        new VeiledGovernor(address(markets), multisig.addr, address(0), DELAY, LONG);
    }

    // ---- the queue ---------------------------------------------------------------------------------------------

    function test_aChange_waitsItsDelay_thenAnyoneCanRunIt() public {
        bytes memory data = _setPaused();
        assertEq(governor.delayOf(address(markets), data), DELAY);
        bytes32 id = _schedule(address(markets), data);
        assertEq(governor.readyAt(id), block.timestamp + DELAY);

        // not the admin, not the guardian, not anyone, a second early
        vm.warp(block.timestamp + DELAY - 1);
        Account[3] memory callers = [multisig, guardian, mallory];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i].addr);
            vm.expectRevert(VeiledGovernor.TooEarly.selector);
            governor.execute(address(markets), data, bytes32(0));
        }
        assertFalse(markets.paused());

        vm.warp(block.timestamp + 1);
        vm.prank(mallory.addr); // anyone: the decision was made in public three days ago
        governor.execute(address(markets), data, bytes32(0));
        assertTrue(markets.paused());

        // once
        vm.expectRevert(VeiledGovernor.NotScheduled.selector);
        governor.execute(address(markets), data, bytes32(0));
    }

    /// A feed decides every new price market that names it, as a resolver decides every new market that names it.
    function test_theFeedAllowlist_waitsSevenDays_likeTheResolverAllowlist() public {
        bytes memory data = _setFeed(true);
        assertEq(governor.delayOf(address(chainlink), data), LONG);
        assertEq(governor.delayOf(address(chainlink), _setFeed(false)), LONG);
        _schedule(address(chainlink), data);

        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(chainlink), data, bytes32(0));
        assertFalse(chainlink.feedAllowed(address(feed)));

        vm.warp(block.timestamp + LONG - DELAY);
        governor.execute(address(chainlink), data, bytes32(0));
        assertTrue(chainlink.feedAllowed(address(feed)));
    }

    function test_theResolverAllowlist_waitsSevenDays() public {
        MockResolver other = new MockResolver();
        bytes memory data = _setResolver(address(other), true);
        assertEq(governor.delayOf(address(markets), data), LONG);
        _schedule(address(markets), data);

        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(markets), data, bytes32(0));
        assertFalse(markets.resolverAllowed(address(other)));

        vm.warp(block.timestamp + LONG - DELAY);
        governor.execute(address(markets), data, bytes32(0));
        assertTrue(markets.resolverAllowed(address(other)));
    }

    function test_onlyTheAdminSchedules_andNotTwice() public {
        bytes memory data = _setPaused();
        Account[3] memory others = [guardian, admin, mallory];
        for (uint256 i; i < others.length; ++i) {
            vm.prank(others[i].addr);
            vm.expectRevert(VeiledGovernor.NotAllowed.selector);
            governor.schedule(address(markets), data, bytes32(0));
        }
        _schedule(address(markets), data);
        vm.prank(multisig.addr);
        vm.expectRevert(VeiledGovernor.AlreadyScheduled.selector);
        governor.schedule(address(markets), data, bytes32(0));
        // the same call a second time takes another salt
        vm.prank(multisig.addr);
        governor.schedule(address(markets), data, bytes32(uint256(1)));
    }

    function test_aCallExpires_andGivesItsPlaceBack() public {
        bytes memory data = _setPaused();
        bytes32 id = _schedule(address(markets), data);
        uint64 first = governor.readyAt(id);

        // on the last second of its grace it still holds its place and still runs
        vm.warp(first + governor.GRACE());
        vm.prank(multisig.addr);
        vm.expectRevert(VeiledGovernor.AlreadyScheduled.selector);
        governor.schedule(address(markets), data, bytes32(0));

        vm.warp(first + governor.GRACE() + 1);
        vm.expectRevert(VeiledGovernor.Expired.selector);
        governor.execute(address(markets), data, bytes32(0));
        assertFalse(markets.paused());

        // the same call can be queued again, and waits its whole delay again
        _schedule(address(markets), data);
        assertEq(governor.readyAt(id), block.timestamp + DELAY);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(markets), data, bytes32(0));
        vm.warp(block.timestamp + DELAY);
        governor.execute(address(markets), data, bytes32(0));
        assertTrue(markets.paused());
    }

    function test_schedule_refusesATargetWithoutCode() public {
        bytes memory data = _setPaused();
        vm.startPrank(multisig.addr);
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        governor.schedule(address(0), data, bytes32(0));
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        governor.schedule(address(0xBADBAD), data, bytes32(0)); // a mistyped address: the call would "succeed"
        vm.expectRevert(VeiledGovernor.BadParams.selector);
        governor.schedule(address(markets), hex"010203", bytes32(0));
        vm.stopPrank();
    }

    function test_aFailingCall_staysInTheQueue() public {
        // the seed is empty, so the pots refuse; the call can be run again within its grace
        uint256 market = _newMarket();
        usdc.mint(address(this), 100 * ONE);
        usdc.approve(address(pots), type(uint256).max);
        uint256 potId = pots.open(market, 10 * ONE, ONE, uint64(block.timestamp + 6 days), 1 hours, 5000, 100 * ONE);
        bytes memory data = abi.encodeCall(EvidencePots.seedPot, (potId, ONE));
        bytes32 id = _schedule(address(pots), data);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(
            abi.encodeWithSelector(
                VeiledGovernor.CallFailed.selector, abi.encodeWithSelector(EvidencePots.BadParams.selector)
            )
        );
        governor.execute(address(pots), data, bytes32(0));
        assertGt(governor.readyAt(id), 0);
    }

    // ---- the guardian ------------------------------------------------------------------------------------------

    function test_theGuardian_pausesAtOnce_andCannotLiftIt() public {
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        bytes32 rules = markets.getMarket(id).rulesHash;

        vm.prank(mallory.addr);
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.pause();

        vm.prank(guardian.addr);
        governor.pause();
        assertTrue(markets.paused());
        _orderExpecting(carol, id, rules, [ONE, 0, 0, 0], VeiledMarkets.IsPaused.selector);

        // leaving is not paused
        _run(id);
        resolver.set(markets.getMarket(id).questionId, 1);
        markets.resolve(id);
        markets.redeem(id, alice.addr);

        vm.prank(guardian.addr);
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.unpause();
        vm.prank(multisig.addr);
        governor.unpause();
        assertFalse(markets.paused());
    }

    function test_theGuardian_cancelsAScheduledCall_butNotAChangeOfRoles() public {
        bytes memory data = _setResolver(address(0xBEEF), true);
        bytes32 id = _schedule(address(markets), data);
        vm.prank(mallory.addr);
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.cancel(address(markets), data, bytes32(0));
        vm.prank(guardian.addr);
        governor.cancel(address(markets), data, bytes32(0));
        assertEq(governor.readyAt(id), 0);
        vm.warp(block.timestamp + LONG);
        vm.expectRevert(VeiledGovernor.NotScheduled.selector);
        governor.execute(address(markets), data, bytes32(0));

        // a guardian cannot veto its own replacement; the admin can withdraw it
        bytes memory replace = abi.encodeCall(VeiledGovernor.setGuardian, (carol.addr));
        _schedule(address(governor), replace);
        vm.prank(guardian.addr);
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.cancel(address(governor), replace, bytes32(0));
        vm.prank(multisig.addr);
        governor.cancel(address(governor), replace, bytes32(0));
    }

    // ---- roles and ownership -----------------------------------------------------------------------------------

    function test_roles_changeOnlyThroughTheQueue_afterSevenDays() public {
        Account[3] memory keys = [multisig, guardian, mallory];
        for (uint256 i; i < keys.length; ++i) {
            vm.startPrank(keys[i].addr);
            vm.expectRevert(VeiledGovernor.NotAllowed.selector);
            governor.setAdmin(keys[i].addr);
            vm.expectRevert(VeiledGovernor.NotAllowed.selector);
            governor.setGuardian(keys[i].addr);
            vm.stopPrank();
        }

        bytes memory newAdmin = abi.encodeCall(VeiledGovernor.setAdmin, (carol.addr));
        bytes memory newGuardian = abi.encodeCall(VeiledGovernor.setGuardian, (bob.addr));
        assertEq(governor.delayOf(address(governor), newAdmin), LONG);
        _schedule(address(governor), newAdmin);
        _schedule(address(governor), newGuardian);
        vm.warp(block.timestamp + LONG - 1);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(governor), newAdmin, bytes32(0));
        vm.warp(block.timestamp + 1);
        governor.execute(address(governor), newAdmin, bytes32(0));
        governor.execute(address(governor), newGuardian, bytes32(0));
        assertEq(governor.admin(), carol.addr);
        assertEq(governor.guardian(), bob.addr);

        // the old keys are out
        vm.prank(multisig.addr);
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.schedule(address(chainlink), _setFeed(true), bytes32(0));
        vm.prank(guardian.addr);
        vm.expectRevert(VeiledGovernor.NotAllowed.selector);
        governor.pause();
    }

    function test_ownership_leavesOnlyThroughTheQueue_afterSevenDays() public {
        bytes memory move = abi.encodeCall(Ownable.transferOwnership, (mallory.addr));
        bytes memory drop = abi.encodeCall(Ownable.renounceOwnership, ());
        assertEq(governor.delayOf(address(markets), move), LONG);
        assertEq(governor.delayOf(address(pots), drop), LONG);
        _schedule(address(markets), move);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(VeiledGovernor.TooEarly.selector);
        governor.execute(address(markets), move, bytes32(0));
        assertEq(markets.owner(), address(governor));
        assertEq(markets.pendingOwner(), address(0));
    }

    // ---- what a change cannot reach ----------------------------------------------------------------------------

    function test_removingAResolver_doesNotTouchALiveMarket() public {
        // a market on the mock resolver, with a position in it
        uint256 id = _newMarket();
        _order(alice, id, 100 * ONE, 0, 0, 0);
        _run(id);
        uint64 held = _yes(id, alice.addr);
        assertGt(held, 0);

        // the governor takes the resolver off the allowlist: seven days in the queue, then it runs
        bytes memory data = _setResolver(address(resolver), false);
        _schedule(address(markets), data);
        vm.warp(block.timestamp + LONG);
        governor.execute(address(markets), data, bytes32(0));
        assertFalse(markets.resolverAllowed(address(resolver)));

        // no new market can use it
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        vm.prank(creator.addr);
        vm.expectRevert(VeiledMarkets.ResolverNotAllowed.selector);
        markets.createMarket(p);

        // the live market keeps its resolver, resolves by it and pays
        assertEq(markets.getMarket(id).resolver, address(resolver));
        uint64 before = _cash(alice.addr);
        resolver.set(markets.getMarket(id).questionId, 1);
        markets.resolve(id);
        markets.redeem(id, alice.addr);
        assertEq(markets.getMarket(id).outcome, 1);
        assertEq(_cash(alice.addr), before + held);
    }
}
