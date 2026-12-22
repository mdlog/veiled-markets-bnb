// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {VeiledMarkets} from "./VeiledMarkets.sol";
import {ChainlinkResolver, IPriceFeed} from "./resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "./resolvers/SealedCourt.sol";
import {IConfidentialToken} from "./interfaces/IConfidentialToken.sol";

/// @title VeiledLens
/// @notice Read-only helper for apps: everything a screen needs in one call. It holds nothing, changes nothing and
///         has no rights; every value it returns can be read from the other contracts directly. Encrypted values
///         come back as handles, which only their owners can decrypt.
contract VeiledLens {
    VeiledMarkets public immutable markets;
    ChainlinkResolver public immutable chainlink;
    SealedCourt public immutable court;
    IConfidentialToken public immutable token;
    IERC20 public immutable usdc;

    struct BatchView {
        uint32 id; // 0: there is no such batch
        uint8 state; // 0 open, 1 sealed, 2 cleared, 3 voided
        uint32 orders;
        uint64 openedAt;
        uint64 sealedAt;
        uint64 clearedAt;
        uint64 price;
        uint64 totalBuyYes;
        uint64 totalBuyNo;
        int64 netSell;
    }

    struct PriceQuestion {
        address feed;
        string feedName;
        uint8 decimals;
        int256 strike;
        uint64 resolveTime;
        int256 answer;
        int256 latest;
        uint64 latestAt;
    }

    struct CourtQuestion {
        uint64 opens;
        uint64 closes;
        uint32 voters;
        bool tallySealed;
        bool refunded;
        uint64 reward;
        uint64 share;
        uint32 yesVotes;
        uint32 noVotes;
        uint64 bond; // what each voter posts: the court's bond, twice that in a second vote
        uint32 quorum;
        uint8 counted; // what the count said (0: not counted yet). It is the answer only once it is final
        uint64 disputeUntil; // a first count can be disputed until then (0: not counted, or a second vote)
        uint64 disputeBond; // what a dispute costs, or what the disputer posted
        address disputer;
        bytes32 secondVote; // the question id of the second vote (0: not disputed)
    }

    struct MarketView {
        uint256 id;
        VeiledMarkets.Market market;
        string question;
        string rules;
        BatchView open; // the batch taking orders
        BatchView previous; // the batch before it: being decrypted, cleared or voided
        uint8 kind; // 1 price feed, 2 court, 0 another resolver
        uint8 answered; // the resolver's own answer (0 none yet); the market may not have taken it over yet
        PriceQuestion price;
        CourtQuestion court;
        CourtQuestion second; // a disputed court question's second vote, whose count is the last word
    }

    struct AccountView {
        uint256 id;
        bytes32 yes;
        bytes32 no;
        uint32 orderBatch; // 0: no order waiting
        uint8 orderBatchState;
        bytes32[4] order; // buy YES, buy NO, sell YES, sell NO
    }

    struct WalletView {
        uint256 native;
        uint256 usdc;
        bytes32 cusdc;
        bytes32 owed; // a payout the token did not move; claimOwed() collects it
        bool marketsMayTakeCusdc;
        uint256 usdcToWrapper;
        uint256 usdcToMarkets;
        uint256 usdcToCourt;
    }

    struct VoteView {
        bool voted;
        bool claimed;
        bytes32 ballot;
    }

    struct FeedView {
        address feed;
        bool allowed;
        string name;
        uint8 decimals;
        int256 price;
        uint64 updatedAt;
    }

    constructor(VeiledMarkets markets_, ChainlinkResolver chainlink_, SealedCourt court_) {
        markets = markets_;
        chainlink = chainlink_;
        court = court_;
        token = markets_.token();
        usdc = IERC20(token.underlying());
    }

    /// @notice `count` markets, newest first, starting at `newest` (0: the latest one). Also the number of markets.
    function page(uint256 newest, uint256 count) external view returns (uint256 total, MarketView[] memory list) {
        total = markets.marketCount();
        if (newest == 0 || newest > total) newest = total;
        if (count > newest) count = newest;
        list = new MarketView[](count);
        for (uint256 i; i < count; ++i) {
            list[i] = market(newest - i);
        }
    }

    /// @notice Markets that have no outcome yet among the newest `scan`, newest first, at most `max` of them.
    ///         A list of recent markets soon holds only finished ones; this finds the ones still running.
    function live(uint256 scan, uint256 max) external view returns (uint256 total, MarketView[] memory list) {
        total = markets.marketCount();
        if (scan > total) scan = total;
        uint256[] memory ids = new uint256[](max);
        uint256 n;
        for (uint256 i; i < scan && n < max; ++i) {
            if (markets.getMarket(total - i).outcome == 0) ids[n++] = total - i;
        }
        list = new MarketView[](n);
        for (uint256 i; i < n; ++i) {
            list[i] = market(ids[i]);
        }
    }

    function market(uint256 id) public view returns (MarketView memory v) {
        VeiledMarkets.Market memory k = markets.getMarket(id);
        v.id = id;
        v.market = k;
        v.question = markets.questionOf(id);
        v.rules = markets.rulesOf(id);
        v.open = _batch(id, k.batch);
        if (k.batch > 1) v.previous = _batch(id, k.batch - 1);

        if (k.resolver == address(chainlink)) {
            v.kind = 1;
            PriceQuestion memory p;
            uint8 outcome;
            (p.feed, p.strike, p.resolveTime, outcome, p.answer,) = chainlink.questions(k.questionId);
            v.answered = outcome;
            (p.feedName, p.decimals, p.latest, p.latestAt) = _feed(p.feed);
            v.price = p;
        } else if (k.resolver == address(court)) {
            v.kind = 2;
            (, v.answered) = court.resultOf(k.questionId);
            v.court = _court(k.questionId);
            if (v.court.secondVote != 0) v.second = _court(v.court.secondVote);
        }
    }

    function _court(bytes32 id) internal view returns (CourtQuestion memory c) {
        uint64 countedAt;
        bytes32 parent;
        (
            c.opens,
            c.closes,
            c.voters,
            c.counted,
            c.tallySealed,
            c.refunded,
            c.reward,
            c.share,
            c.yesVotes,
            c.noVotes,,,
            c.bond,
            countedAt,,
            parent,
            c.secondVote,
            c.disputer,
            c.disputeBond,,
        ) = court.questions(id);
        c.quorum = court.quorum();
        if (parent == 0 && c.counted != 0) {
            c.disputeUntil = countedAt + court.disputeWindow();
            if (c.secondVote == 0) c.disputeBond = court.disputeBondOf(id);
        }
    }

    /// @notice Batches `from .. from + count - 1` of a market, cut to the ones that exist.
    function batches(uint256 id, uint32 from, uint32 count) external view returns (BatchView[] memory list) {
        uint32 last = markets.getMarket(id).batch;
        if (from == 0) from = 1;
        if (from > last) return list;
        if (count > last - from + 1) count = last - from + 1;
        VeiledMarkets.Batch[] memory raw = markets.getBatches(id, from, count);
        list = new BatchView[](count);
        for (uint32 i; i < count; ++i) {
            list[i] = _view(from + i, raw[i]);
        }
    }

    /// @notice A trader's share and order handles in the given markets.
    function account(uint256[] calldata ids, address trader) external view returns (AccountView[] memory list) {
        list = new AccountView[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            AccountView memory a = list[i];
            a.id = ids[i];
            (euint64 yes, euint64 no) = markets.positionOf(ids[i], trader);
            a.yes = euint64.unwrap(yes);
            a.no = euint64.unwrap(no);
            VeiledMarkets.Order memory o = markets.orderOf(ids[i], trader);
            a.orderBatch = o.batch;
            if (o.batch != 0) {
                a.orderBatchState = uint8(markets.getBatch(ids[i], o.batch).state);
                a.order = [
                    euint64.unwrap(o.buyYes),
                    euint64.unwrap(o.buyNo),
                    euint64.unwrap(o.sellYes),
                    euint64.unwrap(o.sellNo)
                ];
            }
        }
    }

    function wallet(address who) external view returns (WalletView memory w) {
        w.native = who.balance;
        w.usdc = usdc.balanceOf(who);
        w.cusdc = euint64.unwrap(token.confidentialBalanceOf(who));
        w.owed = euint64.unwrap(markets.owedTo(who));
        w.marketsMayTakeCusdc = token.isOperator(who, address(markets));
        w.usdcToWrapper = usdc.allowance(who, address(token));
        w.usdcToMarkets = usdc.allowance(who, address(markets));
        w.usdcToCourt = usdc.allowance(who, address(court));
    }

    function vote(bytes32 questionId, address voter) external view returns (VoteView memory v) {
        v.voted = court.hasVoted(questionId, voter);
        v.claimed = court.hasClaimed(questionId, voter);
        v.ballot = euint8.unwrap(court.voteOf(questionId, voter));
    }

    function feeds(address[] calldata list) external view returns (FeedView[] memory out) {
        out = new FeedView[](list.length);
        for (uint256 i; i < list.length; ++i) {
            FeedView memory f = out[i];
            f.feed = list[i];
            f.allowed = chainlink.feedAllowed(list[i]);
            (f.name, f.decimals, f.price, f.updatedAt) = _feed(list[i]);
        }
    }

    function _batch(uint256 id, uint32 batchId) internal view returns (BatchView memory) {
        return _view(batchId, markets.getBatch(id, batchId));
    }

    function _view(uint32 batchId, VeiledMarkets.Batch memory b) internal pure returns (BatchView memory v) {
        v.id = batchId;
        v.state = uint8(b.state);
        v.orders = b.orders;
        v.openedAt = b.openedAt;
        v.sealedAt = b.sealedAt;
        v.clearedAt = b.clearedAt;
        v.price = b.price;
        v.totalBuyYes = b.totalBuyYes;
        v.totalBuyNo = b.totalBuyNo;
        v.netSell = b.netSell;
    }

    /// @dev A feed that fails to answer shows as empty and never breaks the page. The calls are made by hand and
    ///      their answers checked before they are decoded: `try` does not catch an answer that cannot be decoded.
    function _feed(address feed)
        internal
        view
        returns (string memory name, uint8 decimals, int256 price, uint64 updatedAt)
    {
        (bool ok, bytes memory ret) = feed.staticcall(abi.encodeCall(IPriceFeed.description, ()));
        if (ok && ret.length >= 64) {
            (uint256 offset, uint256 length) = abi.decode(ret, (uint256, uint256));
            if (offset == 32 && length <= ret.length - 64) name = abi.decode(ret, (string));
        }
        (ok, ret) = feed.staticcall(abi.encodeCall(IPriceFeed.decimals, ()));
        if (ok && ret.length == 32) decimals = uint8(abi.decode(ret, (uint256)));
        (ok, ret) = feed.staticcall(abi.encodeCall(IPriceFeed.latestRoundData, ()));
        if (ok && ret.length == 160) {
            uint256 at;
            (, price,, at,) = abi.decode(ret, (uint256, int256, uint256, uint256, uint256));
            updatedAt = uint64(at);
        }
    }
}
