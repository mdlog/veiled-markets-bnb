// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint32, euint64, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IConfidentialToken} from "./interfaces/IConfidentialToken.sol";
import {VeiledMarkets} from "./VeiledMarkets.sol";

/// @title EvidencePots
/// @notice Pays for information about a market, with no judge. An item is a sealed forecast (an encrypted
///         probability that the market resolves YES), a stake, and the hash of the sender's written reasons.
///
///         - Nobody can read a forecast, so nobody can copy one. Only the sum of the forecasts is opened, at least
///           three new ones at a time: a public crowd forecast next to the market's price.
///         - When the market resolves, each item is paid by a quadratic scoring rule, on ciphertext, against the
///           pot's prior: a probability its opener names, the same for every item.
///               Q(p, YES) = 1 - (1 - p)^2,  Q(p, NO) = 1 - p^2,  credit = Q(forecast) - Q(prior)
///               paid = stake * (1 + r * credit) when the credit is positive, stake * (1 + credit) otherwise
///           r = min(1, subsidy / (stake * sum of positive credits)) keeps all gains within the pot's subsidy.
///           An honest forecast has the highest expected payment, and because every item has the same prior no
///           set of forecasts gains whatever the answer is. (Scoring against the market's price at the moment an
///           item is sent does not have that property: whoever can move the price takes the subsidy.)
///         - The reasons are published in a transaction after the cutoff and checked against their hash. An item
///           with reasons is paid only once they are public.
///         - Gains come from the subsidy only. What losing items forfeit never goes to a funder or an operator: it
///           stays here, and can only be put into a later pot.
/// @dev Every amount moves as a confidential transfer, so what an item earned or lost is readable by its sender
///      alone. Sums are opened with signatures of the key management network, checked here.
contract EvidencePots is ZamaBscConfig, Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint8 internal constant YES = 1;
    uint8 internal constant INVALID = 3;

    uint32 public constant BPS = 10_000;
    /// @notice Scores are kept as integers: a credit of 1 is 1e8.
    uint32 public constant SCALE = 1e8;
    uint64 public constant MIN_STAKE = 1e6;
    uint64 public constant MAX_STAKE = 500e6;
    /// @notice The entry fee is between a hundredth and a tenth of the stake. It is added to the pot's subsidy, and
    ///         it is what it costs to add items of one's own in order to learn somebody else's forecast from a sum.
    uint64 public constant MIN_FEE_DIVISOR = 100;
    uint64 public constant MAX_FEE_DIVISOR = 10;
    /// @notice A pot's prior is between 1% and 99%.
    uint16 public constant MIN_PRIOR = 100;
    uint16 public constant MAX_PRIOR = 9900;
    uint32 public constant MIN_EPOCH = 1 minutes;
    uint32 public constant MAX_EPOCH = 7 days;
    /// @notice How many new forecasts a sum must hold before it is opened.
    uint32 public constant MIN_CROWD = 3;
    uint256 public constant MAX_REASONS = 8000;
    /// @notice Sums that were not opened this long after they were sealed are given up.
    uint64 public constant STALE_AFTER = 1 days;
    /// @notice An item whose reasons were never published is paid this long after its pot was scored.
    uint64 public constant REASONS_GRACE = 30 days;

    struct Pot {
        uint256 market;
        address opener;
        uint64 stake; // what one item puts at risk
        uint64 fee; // paid with each item, not returned: it joins the subsidy
        uint64 cutoff; // last moment to send an item
        uint32 epoch; // least time between two openings of the crowd forecast
        uint64 subsidy; // funders' money, fees and seed: the most the items can gain
        uint64 funded; // the funders' part of the subsidy
        uint32 items;
        // the crowd forecast
        uint32 opened; // items inside the last sum sealed for opening
        uint64 openedAt;
        uint32 pendingItems;
        bytes32 pendingSum;
        uint16 forecast; // the mean of `forecastItems` forecasts, in basis points
        uint32 forecastItems;
        // the result
        uint8 outcome; // the market's outcome, once taken
        bool scoresSealed;
        bool scored;
        uint64 pos; // sum of the items' positive credits for the outcome
        uint64 neg; // sum of their negative credits
        uint64 gainMul; // an item gains credit * gainMul / 2^32
        uint64 lossMul; // an item loses credit * lossMul / 2^32
        uint64 gains; // the most the items can still gain, all together
        uint16 prior; // what every item is scored against: a probability of YES in basis points
        uint64 scoresSealedAt;
        uint64 scoredAt;
    }

    struct Item {
        address sender;
        uint64 committedAt;
        bytes32 reasonsHash;
        bool reasonsPublished;
        bool claimed;
        bool published; // the sender opened the forecast
        euint32 forecast; // basis points; readable by the sender
        euint64 paid; // what the claim paid; readable by the sender
    }

    /// @dev Running encrypted sums over a pot's items.
    struct Sums {
        euint64 forecast; // of the forecasts
        euint64 yesUp; // of |credit if YES| over items above the prior: the positive credits if YES
        euint64 yesAll; // of |credit if YES| over all items
        euint64 noUp; // of |credit if NO| over items above the prior: the negative credits if NO
        euint64 noAll; // of |credit if NO| over all items
    }

    VeiledMarkets public immutable markets;
    IERC20 public immutable usdc;
    IConfidentialToken public immutable token;

    uint256 public potCount;
    /// @notice Forfeits and unspent fees. The owner can put it into a pot, and nothing else.
    uint64 public seed;

    mapping(uint256 potId => Pot) internal _pots;
    mapping(uint256 potId => Sums) internal _sums;
    mapping(uint256 potId => mapping(uint32 index => Item)) internal _items;
    mapping(uint256 market => uint256[]) internal _potsOf;
    mapping(uint256 potId => mapping(address funder => uint64)) public fundedBy;

    event PotOpened(
        uint256 indexed potId,
        uint256 indexed market,
        address indexed opener,
        uint64 stake,
        uint64 fee,
        uint64 cutoff,
        uint32 epoch,
        uint16 prior
    );
    event PotFunded(uint256 indexed potId, address indexed funder, uint64 amount);
    event PotSeeded(uint256 indexed potId, uint64 amount);
    event Committed(uint256 indexed potId, uint32 indexed index, address indexed sender, bytes32 reasonsHash);
    event ForecastSealed(uint256 indexed potId, bytes32 sumHandle, uint32 items);
    event ForecastOpened(uint256 indexed potId, uint32 items, uint16 forecast);
    event ReasonsPublished(uint256 indexed potId, uint32 indexed index, string text);
    event ForecastPublished(uint256 indexed potId, uint32 indexed index, bytes32 handle);
    event ScoresSealed(uint256 indexed potId, uint8 outcome, bytes32 upHandle, bytes32 allHandle);
    event Scored(uint256 indexed potId, uint8 outcome, uint64 pos, uint64 neg, uint64 gains, uint64 forfeits);
    event Claimed(uint256 indexed potId, uint32 indexed index);
    event Refunded(uint256 indexed potId, address indexed funder, uint64 amount);

    error BadParams();
    error UnknownPot();
    error UnknownItem();
    error Closed();
    error TooEarly();
    error TooFew();
    error NothingPending();
    error NotResolved();
    error NotScored();
    error AlreadyDone();
    error ReasonsNotPublished();
    error NotAllowed();
    error NothingToClaim();
    error IsPaused();

    constructor(VeiledMarkets markets_, address owner_) Ownable(owner_) {
        markets = markets_;
        token = markets_.token();
        usdc = markets_.usdc();
    }

    /// @dev The markets' pause of entries stops new pots, new subsidy and new forecasts too. Publishing, opening
    ///      a forecast, scoring, claiming and refunding cannot be paused.
    modifier whenNotPaused() {
        if (markets.paused()) revert IsPaused();
        _;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Pots
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Opens a pot on a running market. The caller pays `subsidy` of plain USDC. Anyone may open one, and a
    ///         market may have several.
    function open(uint256 market, uint64 stake, uint64 fee, uint64 cutoff, uint32 epoch, uint16 prior, uint64 subsidy)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 potId)
    {
        VeiledMarkets.Market memory k = markets.getMarket(market);
        if (
            k.createdAt == 0 || k.outcome != 0 || cutoff <= block.timestamp || cutoff > k.tradingEnds
                || stake < MIN_STAKE || stake > MAX_STAKE || fee > stake / MAX_FEE_DIVISOR
                || uint256(fee) * MIN_FEE_DIVISOR < stake || epoch < MIN_EPOCH || epoch > MAX_EPOCH
                || prior < MIN_PRIOR || prior > MAX_PRIOR || subsidy < stake
        ) revert BadParams();

        potId = ++potCount;
        Pot storage p = _pots[potId];
        p.market = market;
        p.opener = msg.sender;
        p.stake = stake;
        p.fee = fee;
        p.cutoff = cutoff;
        p.epoch = epoch;
        p.prior = prior;
        _potsOf[market].push(potId);
        emit PotOpened(potId, market, msg.sender, stake, fee, cutoff, epoch, prior);
        _fund(potId, p, subsidy);
    }

    /// @notice Adds plain USDC to a pot's subsidy, before its cutoff. What the items do not gain comes back.
    function fund(uint256 potId, uint64 amount) external nonReentrant whenNotPaused {
        Pot storage p = _pot(potId);
        if (block.timestamp >= p.cutoff) revert Closed();
        if (amount == 0) revert BadParams();
        _fund(potId, p, amount);
    }

    /// @notice Puts forfeits of earlier pots into a pot's subsidy. This is the only way the seed leaves.
    function seedPot(uint256 potId, uint64 amount) external onlyOwner {
        Pot storage p = _pot(potId);
        if (block.timestamp >= p.cutoff) revert Closed();
        if (amount == 0 || amount > seed) revert BadParams();
        seed -= amount;
        p.subsidy += amount;
        emit PotSeeded(potId, amount);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Items
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Sends a sealed forecast: the probability of YES in basis points, encrypted. The caller pays the pot's
    ///         stake and fee in plain USDC. `reasonsHash` is keccak256 of the text the sender will publish after
    ///         the cutoff, or zero for a forecast without reasons.
    /// @dev A forecast above 10,000 counts as the pot's prior: it earns and loses nothing.
    function commit(uint256 potId, externalEuint32 forecastIn, bytes calldata inputProof, bytes32 reasonsHash)
        external
        nonReentrant
        whenNotPaused
        returns (uint32 index)
    {
        Pot storage p = _pot(potId);
        if (block.timestamp >= p.cutoff) revert Closed();
        if (markets.getMarket(p.market).outcome != 0) revert Closed();
        uint16 prior = p.prior;

        _take(uint256(p.stake) + p.fee);
        p.subsidy += p.fee;

        euint32 forecast = FHE.fromExternal(forecastIn, inputProof);
        forecast = FHE.select(FHE.le(forecast, BPS), forecast, FHE.asEuint32(prior));
        (ebool up, euint32 yesMag, euint32 noMag) = _credits(forecast, prior);
        euint64 yes = FHE.asEuint64(yesMag);
        euint64 no = FHE.asEuint64(noMag);
        euint64 zero = FHE.asEuint64(0);

        Sums storage s = _sums[potId];
        s.forecast = _plus(s.forecast, FHE.asEuint64(forecast));
        s.yesUp = _plus(s.yesUp, FHE.select(up, yes, zero));
        s.yesAll = _plus(s.yesAll, yes);
        s.noUp = _plus(s.noUp, FHE.select(up, no, zero));
        s.noAll = _plus(s.noAll, no);

        index = p.items++;
        Item storage it = _items[potId][index];
        it.sender = msg.sender;
        it.committedAt = uint64(block.timestamp);
        it.reasonsHash = reasonsHash;
        it.forecast = forecast;
        FHE.allowThis(forecast);
        FHE.allow(forecast, msg.sender);
        emit Committed(potId, index, msg.sender, reasonsHash);
    }

    /// @notice Publishes an item's reasons after the cutoff. Anyone who holds the text may send it.
    function publishReasons(uint256 potId, uint32 index, string calldata text) external {
        Pot storage p = _pot(potId);
        if (block.timestamp < p.cutoff) revert TooEarly();
        Item storage it = _item(potId, index);
        if (it.reasonsHash == 0 || it.reasonsPublished) revert AlreadyDone();
        if (bytes(text).length > MAX_REASONS || keccak256(bytes(text)) != it.reasonsHash) revert BadParams();
        it.reasonsPublished = true;
        emit ReasonsPublished(potId, index, text);
    }

    /// @notice Opens the caller's own forecast to everyone, after the cutoff: a public record is the sender's choice.
    function publishForecast(uint256 potId, uint32 index) external {
        Pot storage p = _pot(potId);
        if (block.timestamp < p.cutoff) revert TooEarly();
        Item storage it = _item(potId, index);
        if (msg.sender != it.sender) revert NotAllowed();
        if (it.published) revert AlreadyDone();
        it.published = true;
        FHE.makePubliclyDecryptable(it.forecast);
        emit ForecastPublished(potId, index, FHE.toBytes32(it.forecast));
    }

    // ------------------------------------------------------------------------------------------------------------
    // The crowd forecast
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Lets the sum of all forecasts so far be decrypted. It needs three forecasts that no earlier sum held,
    ///         and an epoch since the last opening. Anyone may call it.
    function sealForecast(uint256 potId) external nonReentrant {
        Pot storage p = _pot(potId);
        if (p.items - p.opened < MIN_CROWD) revert TooFew();
        if (block.timestamp < p.openedAt + p.epoch) revert TooEarly();
        euint64 sum = _sums[potId].forecast;
        p.opened = p.items;
        p.openedAt = uint64(block.timestamp);
        p.pendingItems = p.items;
        p.pendingSum = FHE.toBytes32(sum);
        FHE.makePubliclyDecryptable(sum);
        emit ForecastSealed(potId, p.pendingSum, p.items);
    }

    /// @notice Records the crowd forecast from the decrypted sum and the signatures over it.
    function postForecast(uint256 potId, uint64 sum, bytes calldata proof) external nonReentrant {
        Pot storage p = _pot(potId);
        if (p.pendingSum == bytes32(0)) revert NothingPending();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = p.pendingSum;
        FHE.checkSignatures(handles, abi.encode(sum), proof);
        p.forecast = uint16(sum / p.pendingItems);
        p.forecastItems = p.pendingItems;
        p.pendingSum = bytes32(0);
        emit ForecastOpened(potId, p.forecastItems, p.forecast);
    }

    // ------------------------------------------------------------------------------------------------------------
    // The result
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Takes the market's outcome and lets the two sums that decide the payments be decrypted. An INVALID
    ///         market, or a pot that fewer than three items joined, is settled at once without opening anything:
    ///         every stake and the whole subsidy go back. (Sums over one or two items would give them away.)
    function sealScores(uint256 potId) external nonReentrant {
        Pot storage p = _pot(potId);
        if (p.outcome != 0) revert AlreadyDone();
        uint8 outcome = markets.getMarket(p.market).outcome;
        if (outcome == 0) revert NotResolved();
        p.outcome = outcome;
        if (outcome == INVALID || p.items < MIN_CROWD) {
            _unscored(potId, p);
            return;
        }
        (bytes32 upHandle, bytes32 allHandle) = scoreHandles(potId);
        p.scoresSealed = true;
        p.scoresSealedAt = uint64(block.timestamp);
        FHE.makePubliclyDecryptable(euint64.wrap(upHandle));
        FHE.makePubliclyDecryptable(euint64.wrap(allHandle));
        emit ScoresSealed(potId, outcome, upHandle, allHandle);
    }

    /// @notice Fixes the payment rule from the two decrypted sums and the signatures over them.
    function postScores(uint256 potId, uint64 up, uint64 all, bytes calldata proof) external nonReentrant {
        Pot storage p = _pot(potId);
        if (!p.scoresSealed || p.scored) revert AlreadyDone();
        bytes32[] memory handles = new bytes32[](2);
        (handles[0], handles[1]) = scoreHandles(potId);
        FHE.checkSignatures(handles, abi.encode(up, all), proof);
        // Items above the prior gain if YES and lose if NO; the others the reverse.
        if (p.outcome == YES) _score(potId, p, up, all - up);
        else _score(potId, p, all - up, up);
    }

    /// @notice Settles a pot whose two sums did not come back within a day of being sealed: nothing is scored, and
    ///         every stake and the whole subsidy go back. Anyone may call it.
    function voidStaleScores(uint256 potId) external nonReentrant {
        Pot storage p = _pot(potId);
        if (!p.scoresSealed || p.scored) revert AlreadyDone();
        if (block.timestamp < p.scoresSealedAt + STALE_AFTER) revert TooEarly();
        _unscored(potId, p);
    }

    /// @notice Pays an item. Every item makes the same call; the amount is a confidential transfer whether the item
    ///         gained or lost. Anyone may call it for any item. An item with reasons is paid once they are public,
    ///         or `REASONS_GRACE` after the pot was scored if they never are: a lost text delays, it does not lock.
    function claim(uint256 potId, uint32 index) external nonReentrant {
        Pot storage p = _pot(potId);
        if (!p.scored) revert NotScored();
        Item storage it = _item(potId, index);
        if (it.claimed) revert AlreadyDone();
        if (it.reasonsHash != 0 && !it.reasonsPublished && block.timestamp < p.scoredAt + REASONS_GRACE) {
            revert ReasonsNotPublished();
        }
        it.claimed = true;

        euint64 pay;
        if (p.lossMul == 0) {
            // not scored: the stake comes back
            pay = FHE.asEuint64(p.stake);
        } else {
            (ebool up, euint32 yesMag, euint32 noMag) = _credits(it.forecast, p.prior);
            bool yes = p.outcome == YES;
            euint64 mag = FHE.asEuint64(yes ? yesMag : noMag);
            ebool gained = yes ? up : FHE.not(up);
            euint64 gain = FHE.shr(FHE.mul(mag, p.gainMul), 32);
            euint64 loss = FHE.shr(FHE.mul(mag, p.lossMul), 32);
            pay = FHE.select(gained, FHE.add(gain, p.stake), FHE.sub(FHE.asEuint64(p.stake), loss));
        }
        FHE.allowThis(pay);
        FHE.allow(pay, it.sender);
        it.paid = pay;
        FHE.allowTransient(pay, address(token));
        token.confidentialTransfer(it.sender, pay);
        emit Claimed(potId, index);
    }

    /// @notice Returns a funder's share of the subsidy the items did not gain. Anyone may call it for a funder.
    function refund(uint256 potId, address funder) external nonReentrant {
        Pot storage p = _pot(potId);
        if (!p.scored) revert NotScored();
        uint64 put = fundedBy[potId][funder];
        if (put == 0) revert NothingToClaim();
        fundedBy[potId][funder] = 0;
        uint64 amount = uint64((uint256(put) * (p.subsidy - p.gains)) / p.subsidy);
        euint64 pay = FHE.asEuint64(amount);
        FHE.allowTransient(pay, address(token));
        token.confidentialTransfer(funder, pay);
        emit Refunded(potId, funder, amount);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------------------

    function getPot(uint256 potId) external view returns (Pot memory) {
        return _pots[potId];
    }

    function potsOf(uint256 market) external view returns (uint256[] memory) {
        return _potsOf[market];
    }

    /// @notice A pot's items from `from`, at most `count` of them. Handles are ciphertext handles.
    function getItems(uint256 potId, uint32 from, uint32 count) external view returns (Item[] memory list) {
        uint32 total = _pots[potId].items;
        if (from > total) from = total;
        if (count > total - from) count = total - from;
        list = new Item[](count);
        for (uint32 i; i < count; ++i) {
            list[i] = _items[potId][from + i];
        }
    }

    /// @notice The handles of the two sums that decide a pot's payments, for its outcome.
    function scoreHandles(uint256 potId) public view returns (bytes32 upHandle, bytes32 allHandle) {
        Sums storage s = _sums[potId];
        if (_pots[potId].outcome == YES) return (FHE.toBytes32(s.yesUp), FHE.toBytes32(s.yesAll));
        return (FHE.toBytes32(s.noUp), FHE.toBytes32(s.noAll));
    }

    // ------------------------------------------------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------------------------------------------------

    function _pot(uint256 potId) internal view returns (Pot storage p) {
        p = _pots[potId];
        if (p.stake == 0) revert UnknownPot();
    }

    function _item(uint256 potId, uint32 index) internal view returns (Item storage it) {
        it = _items[potId][index];
        if (it.sender == address(0)) revert UnknownItem();
    }

    /// @dev Takes plain USDC from the caller and holds it as confidential USDC, so that every payment out can be a
    ///      confidential transfer. A plain transfer reverts when it fails; a confidential one would move zero.
    function _take(uint256 amount) internal {
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        usdc.forceApprove(address(token), amount);
        token.wrap(address(this), amount);
    }

    function _fund(uint256 potId, Pot storage p, uint64 amount) internal {
        _take(amount);
        p.subsidy += amount;
        p.funded += amount;
        fundedBy[potId][msg.sender] += amount;
        emit PotFunded(potId, msg.sender, amount);
    }

    function _plus(euint64 sum, euint64 v) internal returns (euint64) {
        if (FHE.isInitialized(sum)) v = FHE.add(sum, v);
        FHE.allowThis(v);
        return v;
    }

    /// @dev The sizes of an item's credit for each outcome, times 1e8, and whether the forecast is above the
    ///      prior. Above it, the item gains `yesMag` if YES and loses `noMag` if NO; otherwise the reverse.
    ///      With f the forecast and m the prior, both in basis points:
    ///        credit if YES = (1e4 - m)^2 - (1e4 - f)^2,   credit if NO = m^2 - f^2.
    function _credits(euint32 forecast, uint16 prior) internal returns (ebool up, euint32 yesMag, euint32 noMag) {
        uint32 m = prior;
        uint32 yesBase = (BPS - m) * (BPS - m);
        uint32 noBase = m * m;
        euint32 sq = FHE.mul(forecast, forecast); // f^2
        // (1e4 - f)^2 = f^2 + 1e8 - 2e4 * f, which never goes below zero for f <= 1e4
        euint32 inv = FHE.sub(FHE.add(sq, SCALE), FHE.mul(forecast, 2 * BPS));
        up = FHE.gt(forecast, m);
        yesMag = FHE.select(up, FHE.sub(yesBase, inv), FHE.sub(inv, yesBase));
        noMag = FHE.select(up, FHE.sub(sq, noBase), FHE.sub(noBase, sq));
    }

    /// @dev Fixes how items are paid, and moves what nobody can claim to the seed.
    ///      An item's gain is floor(credit * gainMul / 2^32) and its loss floor(credit * lossMul / 2^32). Both round
    ///      down, so the gains never exceed `gains`; the losses can fall short of the exact sum by less than two
    ///      units an item, which is why the forfeits are counted that much lower.
    function _score(uint256 potId, Pot storage p, uint64 pos, uint64 neg) internal {
        p.scored = true;
        p.scoredAt = uint64(block.timestamp);
        p.pos = pos;
        p.neg = neg;
        uint256 unit = (uint256(p.stake) << 32) / SCALE;
        uint256 gains = (uint256(p.stake) * pos) / SCALE;
        uint256 gainMul = unit;
        if (gains > p.subsidy) {
            gainMul = (unit * p.subsidy) / gains;
            gains = p.subsidy;
        }
        p.gainMul = uint64(gainMul);
        p.lossMul = uint64(unit);
        p.gains = uint64(gains);

        uint256 lost = (uint256(p.stake) * neg) / SCALE;
        uint256 slack = 2 * uint256(p.items);
        uint256 forfeits = lost > slack ? lost - slack : 0;
        // the part of the unspent subsidy that came from fees and seed has no funder to go back to
        uint256 unfunded = (uint256(p.subsidy - p.funded) * (p.subsidy - gains)) / p.subsidy;
        seed += uint64(forfeits + unfunded);
        emit Scored(potId, p.outcome, pos, neg, uint64(gains), uint64(forfeits));
    }

    /// @dev Ends a pot without scoring it. Both multipliers stay zero, so `claim` pays every item its stake and
    ///      `refund` every funder what they put in; fees and seed have no funder to go back to.
    function _unscored(uint256 potId, Pot storage p) internal {
        p.scored = true;
        p.scoredAt = uint64(block.timestamp);
        seed += p.subsidy - p.funded;
        emit Scored(potId, p.outcome, 0, 0, 0, 0);
    }
}
