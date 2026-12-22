// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {BatchMath} from "./BatchMath.sol";
import {IResolver} from "./interfaces/IResolver.sol";
import {IConfidentialToken} from "./interfaces/IConfidentialToken.sol";

/// @title Veiled Markets
/// @notice Prediction markets with public prices and sealed orders.
/// @dev An order is four encrypted amounts (buy YES, buy NO, sell YES, sell NO); which of them is non-zero is not
///      visible. Orders join the market's open batch. When a batch is sealed the contract adds a random order of its
///      own (the noise fund, paid for by the market's creator) and only then lets three totals (and one flag: "the fund could not pay") be decrypted. The batch
///      clears at one price computed from those totals (see BatchMath), and every order is filled on ciphertext with
///      public multipliers. Positions, fills and payouts stay encrypted to their owner.
///
///      What is public: who sent an order and when, the three noisy totals of each batch, prices, pool reserves, the
///      fee, and every plain-USDC amount (liquidity, noise fund).
contract VeiledMarkets is ZamaBscConfig, Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------------------------------------------------

    uint8 public constant OUTCOME_YES = 1;
    uint8 public constant OUTCOME_NO = 2;
    uint8 public constant OUTCOME_INVALID = 3;

    /// @dev Added to (YES sold − NO sold) so the opened total is never negative.
    uint64 public constant NET_OFFSET = 1 << 62;
    /// @dev Upper bound on complete sets a market may ever hold; keeps every encrypted product inside 64 bits.
    uint64 public constant MAX_SETS = 1 << 55;
    uint16 public constant MAX_FEE_BPS = 200;
    uint32 public constant MIN_BATCH_SECONDS = 10;
    uint32 public constant MAX_BATCH_SECONDS = 1 hours;
    /// @dev A sealed batch whose totals never come back is refunded after this long.
    uint64 public constant STALE_AFTER = 1 days;
    uint8 public constant MIN_BLUR_BITS = 20;
    uint8 public constant MAX_BLUR_BITS = 40;
    uint64 public constant MIN_LIQUIDITY = 10e6;
    uint64 public constant MIN_OPENING_PRICE = 5e16;
    uint64 public constant MAX_OPENING_PRICE = 95e16;
    /// @dev The noise fund is six times the blur: two blurs of complete sets and four of cash.
    uint64 public constant FUND_SETS = 2;
    uint64 public constant FUND_CASH = 4;

    // ------------------------------------------------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------------------------------------------------

    enum BatchState {
        Open,
        Sealed,
        Cleared,
        Voided
    }

    enum VoidReason {
        NoiseFundEmpty,
        TooLarge,
        PriceOutOfRange,
        Stale,
        MarketEnded
    }

    struct NewMarket {
        string question;
        string rules;
        address resolver;
        bytes resolverData;
        uint64 tradingEnds;
        uint64 resolveBy;
        uint32 batchSeconds;
        uint16 feeBps;
        uint64 liquidity;
        uint8 blurBits;
        uint64 openingPrice;
    }

    struct Market {
        address creator;
        address resolver;
        bytes32 questionId;
        bytes32 rulesHash;
        uint64 tradingEnds;
        uint64 resolveBy;
        uint64 createdAt;
        uint32 batchSeconds;
        uint16 feeBps;
        uint8 blurBits;
        uint8 outcome;
        bool creatorPaid;
        uint32 batch; // the batch that takes orders now; batches start at 1
        uint64 reserveYes;
        uint64 reserveNo;
        uint64 price; // YES price after the last cleared batch, WAD
        uint64 maxSets; // public upper bound on complete sets outstanding
        uint64 liquidity;
        uint64 volume; // collateral that bought shares in cleared batches, as opened: the noise order is in it
        uint32 cleared; // batches cleared
    }

    struct Batch {
        BatchState state;
        uint32 orders;
        uint64 openedAt;
        uint64 sealedAt;
        uint64 clearedAt;
        // running encrypted totals
        euint64 buyYes;
        euint64 buyNo;
        euint64 sellYes;
        euint64 sellNo;
        // what is opened after sealing: buy YES, buy NO, net sold + NET_OFFSET, noise fund empty
        bytes32[4] reveal;
        // set when cleared
        uint64 price;
        uint64 buyYesMul;
        uint64 buyNoMul;
        uint64 sellYesMul;
        uint64 sellNoMul;
        uint64 totalBuyYes;
        uint64 totalBuyNo;
        int64 netSell;
    }

    struct Order {
        uint32 batch;
        euint64 buyYes;
        euint64 buyNo;
        euint64 sellYes;
        euint64 sellNo;
    }

    struct Position {
        euint64 yes;
        euint64 no;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------------------------------------------------

    IERC20 public immutable usdc;
    IConfidentialToken public immutable token;

    uint256 public marketCount;
    bool public paused;
    mapping(address resolver => bool) public resolverAllowed;

    mapping(uint256 id => Market) internal _markets;
    mapping(uint256 id => string) public questionOf;
    mapping(uint256 id => string) public rulesOf;
    mapping(uint256 id => mapping(uint32 batch => Batch)) internal _batches;
    mapping(uint256 id => mapping(uint32 batch => address[])) internal _traders;
    mapping(uint256 id => mapping(address trader => Order)) internal _orders;
    mapping(uint256 id => mapping(address trader => Position)) internal _positions;
    /// @dev The noise fund's cash. Its shares and its order live under address(this) in the mappings above.
    mapping(uint256 id => euint64) internal _fundCash;
    /// @dev Collateral the token did not move when it was paid out; added to the next payment.
    mapping(address account => euint64) internal _owed;

    // ------------------------------------------------------------------------------------------------------------
    // Events and errors
    // ------------------------------------------------------------------------------------------------------------

    event MarketCreated(uint256 indexed id, address indexed creator, address resolver, bytes32 questionId);
    event OrderPlaced(uint256 indexed id, uint32 indexed batch, address indexed trader);
    event OrderCancelled(uint256 indexed id, uint32 indexed batch, address indexed trader);
    event OrderSettled(uint256 indexed id, uint32 indexed batch, address indexed trader);
    event BatchSealed(uint256 indexed id, uint32 indexed batch, bytes32[4] reveal);
    event BatchCleared(
        uint256 indexed id, uint32 indexed batch, uint64 price, uint64 buyYes, uint64 buyNo, int64 netSell, uint64 fee
    );
    event BatchVoided(uint256 indexed id, uint32 indexed batch, VoidReason reason);
    event MarketResolved(uint256 indexed id, uint8 outcome);
    event Redeemed(uint256 indexed id, address indexed trader);
    event CreatorPaid(uint256 indexed id, address indexed creator, uint64 poolPayout);
    event FundToppedUp(uint256 indexed id, uint64 amount);
    event ViewGranted(uint256 indexed id, address indexed owner, address indexed viewer);
    event ResolverSet(address indexed resolver, bool allowed);
    event PausedSet(bool paused);

    error UnknownMarket();
    error IsPaused();
    error BadParams();
    error ResolverNotAllowed();
    error BadTimes();
    error RulesChanged();
    error TradingClosed();
    error PreviousOrderClearing();
    error NoOpenOrder();
    error BatchNotReady();
    error BatchNotSealed();
    error NotStale();
    error NotResolved();
    error AlreadyResolved();
    error ResolverNotDone();
    error BatchPending();
    error TooEarly();
    error AlreadyPaid();
    error NotAllowed();

    // ------------------------------------------------------------------------------------------------------------
    // Setup
    // ------------------------------------------------------------------------------------------------------------

    /// @param token_ an ERC-7984 wrapper whose rate is 1 (one confidential unit per unit of the underlying token)
    constructor(IConfidentialToken token_, address owner_) Ownable(owner_) {
        if (token_.rate() != 1) revert BadParams();
        token = token_;
        usdc = IERC20(token_.underlying());
    }

    /// @notice Stops new markets and new orders. Sealing, clearing, settling, cancelling, resolving and redeeming
    ///         cannot be paused.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function setResolver(address resolver, bool allowed) external onlyOwner {
        resolverAllowed[resolver] = allowed;
        emit ResolverSet(resolver, allowed);
    }

    modifier whenNotPaused() {
        if (paused) revert IsPaused();
        _;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Markets
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Opens a market. The caller pays `liquidity + 6 << blurBits` of plain USDC: the pool's liquidity and
    ///         the noise fund. Both come back to the caller when the market is over.
    /// @dev Funding is taken in plain USDC because a plain transfer reverts when it fails; a confidential transfer
    ///      moves zero instead, and a market must never open without its collateral.
    function createMarket(NewMarket calldata p) external nonReentrant whenNotPaused returns (uint256 id) {
        if (!resolverAllowed[p.resolver]) revert ResolverNotAllowed();
        if (
            bytes(p.question).length == 0 || p.tradingEnds <= block.timestamp || p.resolveBy <= p.tradingEnds
                || p.batchSeconds < MIN_BATCH_SECONDS || p.batchSeconds > MAX_BATCH_SECONDS || p.feeBps > MAX_FEE_BPS
                || p.blurBits < MIN_BLUR_BITS || p.blurBits > MAX_BLUR_BITS || p.liquidity < MIN_LIQUIDITY
                || p.openingPrice < MIN_OPENING_PRICE || p.openingPrice > MAX_OPENING_PRICE
        ) revert BadParams();

        uint64 blur = uint64(1) << p.blurBits;
        uint256 funding = uint256(p.liquidity) + uint256(FUND_SETS + FUND_CASH) * blur;
        if (funding > MAX_SETS) revert BadParams();

        id = ++marketCount;
        Market storage k = _markets[id];
        k.creator = msg.sender;
        k.resolver = p.resolver;
        // Trading has to end before the answer can be known, and the market has to wait for the resolver.
        (bytes32 questionId, uint64 decidedFrom, uint64 answersBy) = IResolver(p.resolver).open(p.resolverData);
        if (p.tradingEnds > decidedFrom || p.resolveBy < answersBy) revert BadTimes();
        k.questionId = questionId;
        k.rulesHash = keccak256(bytes(p.rules));
        k.tradingEnds = p.tradingEnds;
        k.resolveBy = p.resolveBy;
        k.createdAt = uint64(block.timestamp);
        k.batchSeconds = p.batchSeconds;
        k.feeBps = p.feeBps;
        k.blurBits = p.blurBits;
        k.batch = 1;
        k.price = p.openingPrice;
        k.liquidity = p.liquidity;
        k.maxSets = p.liquidity + FUND_SETS * blur;
        questionOf[id] = p.question;
        rulesOf[id] = p.rules;

        usdc.safeTransferFrom(msg.sender, address(this), funding);
        usdc.forceApprove(address(token), funding);
        token.wrap(address(this), funding);

        // The pool starts at the opening price; the shares it does not need go to the creator.
        Position storage own = _positions[id][msg.sender];
        if (p.openingPrice >= BatchMath.WAD / 2) {
            k.reserveNo = p.liquidity;
            k.reserveYes = uint64((uint256(p.liquidity) * (BatchMath.WAD - p.openingPrice)) / p.openingPrice);
            own.yes = _keep(FHE.asEuint64(p.liquidity - k.reserveYes), msg.sender);
        } else {
            k.reserveYes = p.liquidity;
            k.reserveNo = uint64((uint256(p.liquidity) * p.openingPrice) / (BatchMath.WAD - p.openingPrice));
            own.no = _keep(FHE.asEuint64(p.liquidity - k.reserveNo), msg.sender);
        }

        Position storage fund = _positions[id][address(this)];
        fund.yes = _keep(FHE.asEuint64(FUND_SETS * blur), address(this));
        fund.no = _keep(FHE.asEuint64(FUND_SETS * blur), address(this));
        _fundCash[id] = _keep(FHE.asEuint64(FUND_CASH * blur), address(this));

        emit MarketCreated(id, msg.sender, p.resolver, k.questionId);
    }

    /// @notice Adds plain USDC to a market's noise fund. Anyone may; it is paid out to the creator at the end.
    function topUpFund(uint256 id, uint64 amount) external nonReentrant {
        Market storage k = _market(id);
        if (k.outcome != 0) revert AlreadyResolved();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        usdc.forceApprove(address(token), amount);
        token.wrap(address(this), amount);
        _fundCash[id] = _keep(FHE.add(_fundCash[id], amount), address(this));
        emit FundToppedUp(id, amount);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Orders
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Adds a sealed order to the market's open batch.
    /// @dev The four amounts share one input proof. Collateral for the buys is pulled with a confidential transfer
    ///      (this contract must be the caller's operator on the token); if the token moves nothing the buys become
    ///      zero. A sell larger than the caller's shares becomes zero. Nothing reverts on an encrypted condition, so
    ///      a transaction's success tells an observer nothing about the order.
    /// @param rulesHash the hash of the rules the caller read; the order is refused if the market's rules differ
    function placeOrder(
        uint256 id,
        bytes32 rulesHash,
        externalEuint64 buyYesIn,
        externalEuint64 buyNoIn,
        externalEuint64 sellYesIn,
        externalEuint64 sellNoIn,
        bytes calldata inputProof
    ) external nonReentrant whenNotPaused {
        Market storage k = _market(id);
        if (rulesHash != k.rulesHash) revert RulesChanged();
        if (k.outcome != 0 || block.timestamp >= k.tradingEnds) revert TradingClosed();

        address trader = msg.sender;
        uint32 bId = k.batch;
        Order storage o = _orders[id][trader];
        bool adding = o.batch == bId;
        if (!adding && !_settle(id, trader)) revert PreviousOrderClearing();

        euint64 zero = FHE.asEuint64(0);
        euint64 buyYes = FHE.fromExternal(buyYesIn, inputProof);
        euint64 buyNo = FHE.fromExternal(buyNoIn, inputProof);
        euint64 sellYes = FHE.fromExternal(sellYesIn, inputProof);
        euint64 sellNo = FHE.fromExternal(sellNoIn, inputProof);

        // Collateral for the buys. A sum that wraps, or a transfer that moved nothing, voids both buys.
        euint64 spend = FHE.add(buyYes, buyNo);
        ebool fits = FHE.ge(spend, buyYes);
        spend = FHE.select(fits, spend, zero);
        FHE.allowTransient(spend, address(token));
        euint64 paid = token.confidentialTransferFrom(trader, address(this), spend);
        ebool funded = FHE.and(fits, FHE.eq(paid, spend));
        buyYes = FHE.select(funded, buyYes, zero);
        buyNo = FHE.select(funded, buyNo, zero);

        // Shares for the sells leave the position now and come back if the batch is refunded.
        Position storage pos = _positions[id][trader];
        (pos.yes, sellYes) = _take(pos.yes, sellYes, zero, trader);
        (pos.no, sellNo) = _take(pos.no, sellNo, zero, trader);

        Batch storage b = _batches[id][bId];
        b.buyYes = _keep(_add(b.buyYes, buyYes), address(this));
        b.buyNo = _keep(_add(b.buyNo, buyNo), address(this));
        b.sellYes = _keep(_add(b.sellYes, sellYes), address(this));
        b.sellNo = _keep(_add(b.sellNo, sellNo), address(this));

        if (adding) {
            o.buyYes = _keep(FHE.add(o.buyYes, buyYes), trader);
            o.buyNo = _keep(FHE.add(o.buyNo, buyNo), trader);
            o.sellYes = _keep(FHE.add(o.sellYes, sellYes), trader);
            o.sellNo = _keep(FHE.add(o.sellNo, sellNo), trader);
        } else {
            o.batch = bId;
            o.buyYes = _keep(buyYes, trader);
            o.buyNo = _keep(buyNo, trader);
            o.sellYes = _keep(sellYes, trader);
            o.sellNo = _keep(sellNo, trader);
            // The batch's clock starts with its first order, so later traders have time to join it.
            if (b.orders == 0) b.openedAt = uint64(block.timestamp);
            b.orders += 1;
            _traders[id][bId].push(trader);
        }
        emit OrderPlaced(id, bId, trader);
    }

    /// @notice Takes the caller's order out of the open batch and returns its collateral and shares.
    function cancelOrder(uint256 id) external nonReentrant {
        Market storage k = _market(id);
        address trader = msg.sender;
        uint32 bId = k.batch;
        Order storage o = _orders[id][trader];
        Batch storage b = _batches[id][bId];
        // Once trading has ended an order stays in its batch: nobody keeps a free look at the answer.
        if (block.timestamp >= k.tradingEnds) revert TradingClosed();
        if (o.batch != bId || b.state != BatchState.Open) revert NoOpenOrder();

        b.buyYes = _keep(FHE.sub(b.buyYes, o.buyYes), address(this));
        b.buyNo = _keep(FHE.sub(b.buyNo, o.buyNo), address(this));
        b.sellYes = _keep(FHE.sub(b.sellYes, o.sellYes), address(this));
        b.sellNo = _keep(FHE.sub(b.sellNo, o.sellNo), address(this));
        b.orders -= 1;

        Position storage pos = _positions[id][trader];
        pos.yes = _keep(_add(pos.yes, o.sellYes), trader);
        pos.no = _keep(_add(pos.no, o.sellNo), trader);
        euint64 refund = FHE.add(o.buyYes, o.buyNo);
        delete _orders[id][trader];
        _pay(id, trader, refund);
        emit OrderCancelled(id, bId, trader);
    }

    /// @notice Fills (or refunds) the order of each given trader once its batch is cleared (or voided).
    /// @dev Anyone may call it; nothing is revealed and the proceeds go to the trader. About 4.5M HCU per trader.
    function settle(uint256 id, address[] calldata traders) external nonReentrant {
        _market(id);
        for (uint256 i; i < traders.length; ++i) {
            if (traders[i] != address(this)) _settle(id, traders[i]);
        }
    }

    // ------------------------------------------------------------------------------------------------------------
    // Batches
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Seals the open batch: adds the noise fund's random order, asks for the three totals and the "fund empty" flag to be decrypted
    ///         and opens the next batch. Anyone may call it once the batch is old enough.
    function sealBatch(uint256 id) external nonReentrant {
        Market storage k = _market(id);
        uint32 bId = k.batch;
        Batch storage b = _batches[id][bId];
        if (k.outcome != 0 || b.orders == 0) revert BatchNotReady();
        if (block.timestamp < b.openedAt + k.batchSeconds && block.timestamp < k.tradingEnds) revert BatchNotReady();
        // One batch is decrypted at a time; this also guarantees the fund's last order can be settled.
        if (bId > 1 && uint8(_batches[id][bId - 1].state) < uint8(BatchState.Cleared)) revert BatchNotReady();

        _settle(id, address(this));
        ebool empty = _noiseOrder(id, k, b, bId);

        // If the fund could not pay for its order the totals are replaced by zeros and the batch is refunded:
        // totals without noise are never opened.
        euint64 zero = FHE.asEuint64(0);
        euint64 net = FHE.sub(FHE.add(b.sellYes, NET_OFFSET), b.sellNo);
        euint64 outBuyYes = FHE.makePubliclyDecryptable(FHE.select(empty, zero, b.buyYes));
        euint64 outBuyNo = FHE.makePubliclyDecryptable(FHE.select(empty, zero, b.buyNo));
        euint64 outNet = FHE.makePubliclyDecryptable(FHE.select(empty, zero, net));
        FHE.makePubliclyDecryptable(empty);
        b.reveal = [FHE.toBytes32(outBuyYes), FHE.toBytes32(outBuyNo), FHE.toBytes32(outNet), FHE.toBytes32(empty)];

        b.state = BatchState.Sealed;
        b.sealedAt = uint64(block.timestamp);
        k.batch = bId + 1;
        emit BatchSealed(id, bId, b.reveal);
    }

    /// @notice Clears the sealed batch with its decrypted totals and the KMS signatures over them.
    /// @dev Anyone may call it. The values are checked against the handles stored when the batch was sealed.
    function clearBatch(uint256 id, uint64 buyYes, uint64 buyNo, uint64 netSold, bool fundEmpty, bytes calldata proof)
        external
        nonReentrant
    {
        Market storage k = _market(id);
        if (k.batch < 2) revert BatchNotSealed();
        uint32 bId = k.batch - 1;
        Batch storage b = _batches[id][bId];
        if (b.state != BatchState.Sealed) revert BatchNotSealed();

        bytes32[] memory handles = new bytes32[](4);
        for (uint256 i; i < 4; ++i) {
            handles[i] = b.reveal[i];
        }
        FHE.checkSignatures(handles, abi.encode(buyYes, buyNo, netSold, fundEmpty), proof);

        if (fundEmpty) return _void(id, bId, b, VoidReason.NoiseFundEmpty);
        if (uint256(k.maxSets) + buyYes + buyNo > MAX_SETS) return _void(id, bId, b, VoidReason.TooLarge);

        int256 netSell = int256(uint256(netSold)) - int256(uint256(NET_OFFSET));
        (BatchMath.Result memory r, uint256 fee) =
            BatchMath.clear(k.reserveYes, k.reserveNo, buyYes, buyNo, netSell, k.feeBps);
        if (!r.ok) return _void(id, bId, b, VoidReason.PriceOutOfRange);

        b.state = BatchState.Cleared;
        b.clearedAt = uint64(block.timestamp);
        b.price = r.price;
        b.buyYesMul = r.buyYesMul;
        b.buyNoMul = r.buyNoMul;
        b.sellYesMul = r.sellYesMul;
        b.sellNoMul = r.sellNoMul;
        b.totalBuyYes = buyYes;
        b.totalBuyNo = buyNo;
        b.netSell = int64(netSell);
        k.reserveYes = r.reserveYes;
        k.reserveNo = r.reserveNo;
        k.price = r.price;
        k.maxSets += buyYes + buyNo;
        k.volume += buyYes + buyNo;
        k.cleared += 1;

        // Fees pay for the noise that hides the traders who paid them.
        if (fee != 0) _fundCash[id] = _keep(FHE.add(_fundCash[id], uint64(fee)), address(this));
        emit BatchCleared(id, bId, r.price, buyYes, buyNo, int64(netSell), uint64(fee));
    }

    /// @notice Refunds a sealed batch whose totals did not come back within a day.
    function voidStaleBatch(uint256 id) external nonReentrant {
        Market storage k = _market(id);
        if (k.batch < 2) revert BatchNotSealed();
        uint32 bId = k.batch - 1;
        Batch storage b = _batches[id][bId];
        if (b.state != BatchState.Sealed) revert BatchNotSealed();
        if (block.timestamp < b.sealedAt + STALE_AFTER) revert NotStale();
        _void(id, bId, b, VoidReason.Stale);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Resolution and payout
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Takes the answer from the market's resolver. Anyone may call it.
    function resolve(uint256 id) external nonReentrant {
        Market storage k = _market(id);
        if (k.outcome != 0) revert AlreadyResolved();
        uint8 outcome = _answer(k);
        if (outcome == 0) revert ResolverNotDone();
        _finish(id, k, outcome);
    }

    /// @notice Ends a market after `resolveBy`: with the resolver's answer if it has one by now, as INVALID if not.
    function cancelUnresolved(uint256 id) external nonReentrant {
        Market storage k = _market(id);
        if (k.outcome != 0) revert AlreadyResolved();
        if (block.timestamp <= k.resolveBy) revert TooEarly();
        uint8 outcome = _answer(k);
        _finish(id, k, outcome == 0 ? OUTCOME_INVALID : outcome);
    }

    /// @dev The resolver's answer, or zero. A resolver that reverts or returns anything else counts as silent, so it
    ///      cannot keep a market from ending.
    function _answer(Market storage k) internal view returns (uint8) {
        (bool ok, bytes memory ret) = k.resolver.staticcall(abi.encodeCall(IResolver.resultOf, (k.questionId)));
        if (!ok || ret.length != 64) return 0;
        (uint256 done, uint256 outcome) = abi.decode(ret, (uint256, uint256));
        return done == 1 && outcome >= OUTCOME_YES && outcome <= OUTCOME_INVALID ? uint8(outcome) : 0;
    }

    /// @notice Pays a trader what their shares are worth. Winners and losers make the same call; the amount is a
    ///         confidential transfer either way. Anyone may call it for anyone.
    function redeem(uint256 id, address trader) external nonReentrant {
        Market storage k = _market(id);
        if (k.outcome == 0) revert NotResolved();
        if (trader == address(this)) revert NotAllowed();
        _settle(id, trader);
        Position storage pos = _positions[id][trader];
        euint64 payout = _worth(k, pos);
        delete _positions[id][trader];
        _pay(id, trader, payout);
        emit Redeemed(id, trader);
    }

    /// @notice Returns the pool's and the noise fund's value to the market's creator. Anyone may call it, once.
    function payCreator(uint256 id) external nonReentrant {
        Market storage k = _market(id);
        if (k.outcome == 0) revert NotResolved();
        if (k.creatorPaid) revert AlreadyPaid();
        k.creatorPaid = true;

        _settle(id, address(this));
        Position storage fund = _positions[id][address(this)];
        euint64 payout = FHE.add(_worth(k, fund), _fundCash[id]);
        delete _positions[id][address(this)];
        _fundCash[id] = euint64.wrap(bytes32(0));

        uint64 pool;
        if (k.outcome == OUTCOME_YES) {
            pool = k.reserveYes;
        } else if (k.outcome == OUTCOME_NO) {
            pool = k.reserveNo;
        } else {
            (uint64 yesMul, uint64 noMul) = BatchMath.payoutMultipliers(k.price);
            pool = uint64((uint256(k.reserveYes) * yesMul + uint256(k.reserveNo) * noMul) >> 32);
        }
        _pay(id, k.creator, FHE.add(payout, pool));
        emit CreatorPaid(id, k.creator, pool);
    }

    /// @notice Sends the caller whatever an earlier payment could not move (for example while the token was paused).
    function claimOwed() external nonReentrant {
        _pay(0, msg.sender, FHE.asEuint64(0));
    }

    /// @notice Lets `viewer` decrypt the caller's current shares in a market. The grant covers the values as they
    ///         are now; after the caller's next fill the viewer sees nothing new.
    function grantView(uint256 id, address viewer) external {
        Position storage pos = _positions[id][msg.sender];
        if (FHE.isInitialized(pos.yes)) FHE.allow(pos.yes, viewer);
        if (FHE.isInitialized(pos.no)) FHE.allow(pos.no, viewer);
        emit ViewGranted(id, msg.sender, viewer);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------------------

    function getMarket(uint256 id) external view returns (Market memory) {
        return _markets[id];
    }

    function getBatch(uint256 id, uint32 batch) external view returns (Batch memory) {
        return _batches[id][batch];
    }

    /// @notice Batches `from`..`from + count − 1` of a market, for charts.
    function getBatches(uint256 id, uint32 from, uint32 count) external view returns (Batch[] memory list) {
        list = new Batch[](count);
        for (uint32 i; i < count; ++i) {
            list[i] = _batches[id][from + i];
        }
    }

    function tradersOf(uint256 id, uint32 batch) external view returns (address[] memory) {
        return _traders[id][batch];
    }

    /// @notice Handles of a trader's shares. Only the trader (and whoever they granted) can decrypt them.
    function positionOf(uint256 id, address trader) external view returns (euint64 yes, euint64 no) {
        Position storage pos = _positions[id][trader];
        return (pos.yes, pos.no);
    }

    /// @notice A trader's pending order: its batch and the handles of its four amounts.
    function orderOf(uint256 id, address trader) external view returns (Order memory) {
        return _orders[id][trader];
    }

    function owedTo(address account) external view returns (euint64) {
        return _owed[account];
    }

    // ------------------------------------------------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------------------------------------------------

    function _market(uint256 id) internal view returns (Market storage k) {
        k = _markets[id];
        if (k.creator == address(0)) revert UnknownMarket();
    }

    /// @dev The noise fund's order: for each side a random amount of collateral below the blur, and a random
    ///      fraction of the shares it holds. Each is the sum of two uniform draws, so small values near the edges,
    ///      the ones that would give an order away, are rare. Returns whether the fund could not pay.
    function _noiseOrder(uint256 id, Market storage k, Batch storage b, uint32 bId) internal returns (ebool empty) {
        uint64 half = uint64(1) << (k.blurBits - 1);
        euint64 zero = FHE.asEuint64(0);

        euint64 buyYes = FHE.add(FHE.randEuint64(half), FHE.randEuint64(half));
        euint64 buyNo = FHE.add(FHE.randEuint64(half), FHE.randEuint64(half));
        euint64 spend = FHE.add(buyYes, buyNo);
        euint64 cash = _fundCash[id];
        empty = FHE.gt(spend, cash);
        buyYes = FHE.select(empty, zero, buyYes);
        buyNo = FHE.select(empty, zero, buyNo);
        _fundCash[id] = _keep(FHE.sub(cash, FHE.select(empty, zero, spend)), address(this));

        // Holdings stay below MAX_SETS = 2^55 and the fraction below 2^8, so the product fits 64 bits.
        Position storage fund = _positions[id][address(this)];
        euint64 sellYes = FHE.shr(FHE.mul(fund.yes, FHE.add(FHE.randEuint64(128), FHE.randEuint64(128))), 8);
        euint64 sellNo = FHE.shr(FHE.mul(fund.no, FHE.add(FHE.randEuint64(128), FHE.randEuint64(128))), 8);
        fund.yes = _keep(FHE.sub(fund.yes, sellYes), address(this));
        fund.no = _keep(FHE.sub(fund.no, sellNo), address(this));

        Order storage o = _orders[id][address(this)];
        o.batch = bId;
        o.buyYes = _keep(buyYes, address(this));
        o.buyNo = _keep(buyNo, address(this));
        o.sellYes = _keep(sellYes, address(this));
        o.sellNo = _keep(sellNo, address(this));

        b.buyYes = _keep(FHE.add(b.buyYes, buyYes), address(this));
        b.buyNo = _keep(FHE.add(b.buyNo, buyNo), address(this));
        b.sellYes = _keep(FHE.add(b.sellYes, sellYes), address(this));
        b.sellNo = _keep(FHE.add(b.sellNo, sellNo), address(this));
    }

    /// @dev Fills an order from a cleared batch, or refunds one from a voided batch. Returns false while the batch
    ///      is still open or sealed. `who` is a trader, or this contract for the noise fund.
    function _settle(uint256 id, address who) internal returns (bool) {
        Order storage o = _orders[id][who];
        uint32 bId = o.batch;
        if (bId == 0) return true;
        Batch storage b = _batches[id][bId];
        Position storage pos = _positions[id][who];
        euint64 cash;
        if (b.state == BatchState.Cleared) {
            pos.yes = _keep(_add(pos.yes, _scale(o.buyYes, b.buyYesMul)), who);
            pos.no = _keep(_add(pos.no, _scale(o.buyNo, b.buyNoMul)), who);
            cash = FHE.add(_scale(o.sellYes, b.sellYesMul), _scale(o.sellNo, b.sellNoMul));
        } else if (b.state == BatchState.Voided) {
            pos.yes = _keep(_add(pos.yes, o.sellYes), who);
            pos.no = _keep(_add(pos.no, o.sellNo), who);
            cash = FHE.add(o.buyYes, o.buyNo);
        } else {
            return false;
        }
        delete _orders[id][who];
        _pay(id, who, cash);
        emit OrderSettled(id, bId, who);
        return true;
    }

    function _void(uint256 id, uint32 bId, Batch storage b, VoidReason reason) internal {
        b.state = BatchState.Voided;
        b.clearedAt = uint64(block.timestamp);
        emit BatchVoided(id, bId, reason);
    }

    /// @dev Ends the market. An order sent before the end of trading still trades: the market does not end while its
    ///      open batch holds orders or its last sealed batch waits for its totals. Anyone can seal and clear them,
    ///      and a batch whose totals never come is voided after a day. (If ending the market refunded them, whoever
    ///      saw the answer first could take a losing order of the last batch back by ending the market.)
    ///      Two days after `resolveBy` the market ends whatever is pending, and that is refunded: an exit must not
    ///      depend on a call that might fail.
    function _finish(uint256 id, Market storage k, uint8 outcome) internal {
        uint32 bId = k.batch;
        Batch storage open = _batches[id][bId];
        bool waiting = bId > 1 && _batches[id][bId - 1].state == BatchState.Sealed;
        if ((waiting || open.orders != 0) && block.timestamp <= uint256(k.resolveBy) + 2 * STALE_AFTER) {
            revert BatchPending();
        }
        _void(id, bId, open, VoidReason.MarketEnded);
        if (waiting) _void(id, bId - 1, _batches[id][bId - 1], VoidReason.MarketEnded);
        k.outcome = outcome;
        emit MarketResolved(id, outcome);
    }

    /// @dev What a position pays: the winning side's shares, or for INVALID both sides at the last price.
    function _worth(Market storage k, Position storage pos) internal returns (euint64) {
        if (k.outcome == OUTCOME_YES) return _orZero(pos.yes);
        if (k.outcome == OUTCOME_NO) return _orZero(pos.no);
        (uint64 yesMul, uint64 noMul) = BatchMath.payoutMultipliers(k.price);
        return FHE.add(_scale(_orZero(pos.yes), yesMul), _scale(_orZero(pos.no), noMul));
    }

    /// @dev Pays collateral: to the noise fund's cash when `to` is this contract, otherwise as a confidential
    ///      transfer. Whatever the token does not move stays owed and is added to the next payment.
    function _pay(uint256 id, address to, euint64 amount) internal {
        if (to == address(this)) {
            _fundCash[id] = _keep(FHE.add(_fundCash[id], amount), address(this));
            return;
        }
        euint64 due = _add(_owed[to], amount);
        FHE.allowTransient(due, address(token));
        euint64 sent = token.confidentialTransfer(to, due);
        _owed[to] = _keep(FHE.sub(due, sent), to);
    }

    /// @dev floor(x · mul / 2^32), computed in 128 bits.
    function _scale(euint64 x, uint64 mul) internal returns (euint64) {
        return FHE.asEuint64(FHE.shr(FHE.mul(FHE.asEuint128(x), uint128(mul)), 32));
    }

    /// @dev Takes `want` out of `held` if there is enough, otherwise takes nothing.
    function _take(euint64 held, euint64 want, euint64 zero, address owner_)
        internal
        returns (euint64 left, euint64 taken)
    {
        if (!FHE.isInitialized(held)) return (held, zero);
        taken = FHE.select(FHE.le(want, held), want, zero);
        left = _keep(FHE.sub(held, taken), owner_);
    }

    /// @dev a + b where an unset `a` counts as zero.
    function _add(euint64 a, euint64 b) internal returns (euint64) {
        return FHE.isInitialized(a) ? FHE.add(a, b) : b;
    }

    function _orZero(euint64 a) internal returns (euint64) {
        return FHE.isInitialized(a) ? a : FHE.asEuint64(0);
    }

    /// @dev Lets this contract reuse a value in later transactions and lets its owner decrypt it. The noise fund's
    ///      values are kept by this contract alone: nobody can decrypt them.
    function _keep(euint64 v, address owner_) internal returns (euint64) {
        FHE.allowThis(v);
        if (owner_ != address(this)) FHE.allow(v, owner_);
        return v;
    }
}
