// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Base} from "./Base.t.sol";
import {MockFeed} from "./mocks/Mocks.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {VeiledLens} from "../src/VeiledLens.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "../src/resolvers/SealedCourt.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// The lens only repeats what the other contracts say. These tests pin that down, so an app can trust one call.
contract LensTest is Base {
    VeiledLens internal lens;
    ChainlinkResolver internal chainlink;
    SealedCourt internal court;
    MockFeed internal feed;

    function setUp() public override {
        super.setUp();
        feed = new MockFeed();
        feed.push(60_000e8, block.timestamp - 100);
        address[] memory feeds = new address[](1);
        feeds[0] = address(feed);
        chainlink = new ChainlinkResolver(admin.addr, feeds);
        court = new SealedCourt(IConfidentialToken(address(token)), 5e6, 3, 1 days, 1000e6);
        vm.startPrank(admin.addr);
        markets.setResolver(address(chainlink), true);
        markets.setResolver(address(court), true);
        vm.stopPrank();
        lens = new VeiledLens(markets, chainlink, court);
    }

    function _priceMarket() internal returns (uint256 id) {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(chainlink);
        p.resolverData = abi.encode(address(feed), int256(61_000e8), uint64(block.timestamp + 8 days));
        vm.prank(creator.addr);
        id = markets.createMarket(p);
    }

    function _courtMarket() internal returns (uint256 id) {
        VeiledMarkets.NewMarket memory p = _params(1000 * ONE, HALF, 100);
        p.resolver = address(court);
        p.resolverData = abi.encode(uint64(block.timestamp + 7 days), uint64(block.timestamp + 8 days));
        vm.prank(creator.addr);
        id = markets.createMarket(p);
    }

    function test_page_listsNewestFirst_withTheResolverOfEachMarket() public {
        uint256 plain = _newMarket();
        uint256 price = _priceMarket();
        uint256 voted = _courtMarket();

        (uint256 total, VeiledLens.MarketView[] memory list) = lens.page(0, 10);
        assertEq(total, 3);
        assertEq(list.length, 3);
        assertEq(list[0].id, voted);
        assertEq(list[1].id, price);
        assertEq(list[2].id, plain);

        assertEq(list[0].kind, 2);
        assertEq(list[0].court.bond, 5e6);
        assertEq(list[0].court.quorum, 3);
        assertEq(list[0].court.closes, block.timestamp + 8 days);
        assertEq(list[0].court.counted, 0);
        assertEq(list[0].court.disputeUntil, 0);
        assertEq(list[0].court.secondVote, bytes32(0));

        assertEq(list[1].kind, 1);
        assertEq(list[1].price.feed, address(feed));
        assertEq(list[1].price.strike, 61_000e8);
        assertEq(list[1].price.latest, 60_000e8);
        assertEq(list[1].price.decimals, 8);
        assertEq(list[1].price.feedName, "BTC / USD");

        assertEq(list[2].kind, 0);
        assertEq(list[2].question, "Will it happen?");
        assertEq(list[2].market.creator, creator.addr);
        assertEq(list[2].open.id, 1);
        assertEq(list[2].previous.id, 0);

        // a page can start anywhere and never runs past the first market
        (, list) = lens.page(2, 10);
        assertEq(list.length, 2);
        assertEq(list[0].id, price);
    }

    function test_court_showsTheCount_theDisputeWindow_andTheSecondVote() public {
        uint256 id = _courtMarket();
        bytes32 q = markets.getMarket(id).questionId;
        // nobody votes: no quorum, so the count says INVALID and refunds
        vm.warp(block.timestamp + 8 days);
        court.sealTally(q);

        VeiledLens.MarketView memory v = lens.market(id);
        assertEq(v.court.counted, 3);
        assertEq(v.answered, 0, "a count that can still be disputed is not the answer yet");
        assertEq(v.court.disputeUntil, block.timestamp + 1 days);
        assertEq(v.court.disputeBond, 2 * 3 * 5e6, "what a dispute costs");
        assertEq(v.court.secondVote, bytes32(0));

        usdc.mint(alice.addr, 30e6);
        vm.startPrank(alice.addr);
        usdc.approve(address(court), 30e6);
        bytes32 second = court.dispute(q);
        vm.stopPrank();
        v = lens.market(id);
        assertEq(v.court.secondVote, second);
        assertEq(v.court.disputer, alice.addr);
        assertEq(v.court.disputeBond, 30e6, "what the disputer posted");
        assertEq(v.second.opens, block.timestamp);
        assertEq(v.second.closes, block.timestamp + 1 days);
        assertEq(v.second.bond, 10e6);
        assertEq(v.second.disputeUntil, 0, "a second vote cannot be disputed");
        assertEq(v.answered, 0);

        // the second vote finds no quorum either: the first count stands, and now it is the answer
        vm.warp(block.timestamp + 1 days);
        court.sealTally(second);
        v = lens.market(id);
        assertEq(v.answered, 3);
        assertEq(v.second.counted, 3);
        assertTrue(v.second.refunded);
    }

    function test_live_skipsMarketsThatHaveAnOutcome() public {
        uint256 first = _newMarket();
        uint256 second = _newMarket();
        uint256 third = _newMarket();
        resolver.set(markets.getMarket(second).questionId, 1);
        vm.warp(block.timestamp + 8 days);
        markets.resolve(second);

        (uint256 total, VeiledLens.MarketView[] memory list) = lens.live(100, 10);
        assertEq(total, 3);
        assertEq(list.length, 2);
        assertEq(list[0].id, third);
        assertEq(list[1].id, first);

        (, list) = lens.live(100, 1);
        assertEq(list.length, 1, "never more than asked for");
        (, list) = lens.live(1, 10);
        assertEq(list.length, 1, "looks only at the newest ones");
        assertEq(list[0].id, third);
    }

    function test_market_followsABatch_andCountsVolume() public {
        uint256 id = _newMarket();
        _order(alice, id, 50 * ONE, 0, 0, 0);
        _order(bob, id, 0, 30 * ONE, 0, 0);

        VeiledLens.MarketView memory v = lens.market(id);
        assertEq(v.open.id, 1);
        assertEq(v.open.orders, 2);
        assertEq(v.market.volume, 0);

        uint32 bId = _run(id);
        v = lens.market(id);
        VeiledMarkets.Batch memory b = markets.getBatch(id, bId);
        assertEq(v.open.id, 2);
        assertEq(v.previous.id, 1);
        assertEq(v.previous.state, 2);
        assertEq(v.previous.price, b.price);
        assertEq(v.market.cleared, 1);
        assertEq(v.market.volume, uint256(b.totalBuyYes) + b.totalBuyNo, "volume is what the batch opened");
        assertGt(v.market.volume, 80 * ONE, "and that includes the noise order");

        VeiledLens.BatchView[] memory rows = lens.batches(id, 1, 50);
        assertEq(rows.length, 2, "cut to the batches that exist");
        assertEq(rows[0].totalBuyYes, b.totalBuyYes);
        assertEq(rows[0].netSell, b.netSell);
        assertEq(rows[1].state, 0);
        assertEq(lens.batches(id, 9, 5).length, 0);
    }

    function test_account_andWallet_returnTheOwnersHandles() public {
        uint256 id = _newMarket();
        _order(alice, id, 50 * ONE, 0, 0, 0);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;

        VeiledLens.AccountView[] memory a = lens.account(ids, alice.addr);
        assertEq(a[0].orderBatch, 1);
        assertEq(a[0].orderBatchState, 0);
        assertEq(a[0].order[0], euint64.unwrap(markets.orderOf(id, alice.addr).buyYes));
        assertEq(a[0].yes, bytes32(0));

        _run(id);
        a = lens.account(ids, alice.addr);
        assertEq(a[0].orderBatch, 0);
        (euint64 yes,) = markets.positionOf(id, alice.addr);
        assertEq(a[0].yes, euint64.unwrap(yes));
        assertGt(_plain(yes), 0);

        VeiledLens.WalletView memory w = lens.wallet(alice.addr);
        assertEq(w.cusdc, euint64.unwrap(token.confidentialBalanceOf(alice.addr)));
        assertTrue(w.marketsMayTakeCusdc);
        assertEq(w.usdc, usdc.balanceOf(alice.addr));

        // someone who never traded has no handles at all
        a = lens.account(ids, carol.addr);
        assertEq(a[0].yes, bytes32(0));
        assertEq(a[0].orderBatch, 0);
        assertFalse(lens.vote(bytes32(uint256(1)), carol.addr).voted);
    }

    function test_feeds_surviveAnAddressThatIsNotAFeed() public view {
        address[] memory list = new address[](3);
        list[0] = address(feed);
        list[1] = address(0xdead);
        list[2] = address(markets); // has code, answers none of the feed calls
        VeiledLens.FeedView[] memory f = lens.feeds(list);
        assertTrue(f[0].allowed);
        assertEq(f[0].price, 60_000e8);
        assertFalse(f[1].allowed);
        assertEq(f[1].price, 0);
        assertEq(f[2].price, 0);
        assertEq(bytes(f[2].name).length, 0);
    }
}
