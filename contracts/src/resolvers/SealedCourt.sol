// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint32, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IResolver} from "../interfaces/IResolver.sol";
import {IConfidentialToken} from "../interfaces/IConfidentialToken.sol";

/// @title SealedCourt
/// @notice Answers a question by a bonded vote whose ballots are encrypted. Each voter posts the same bond and an
///         encrypted choice: 1 = YES, 2 = NO, anything else = INVALID. Only the YES and NO counts are opened, after voting
///         ends, so nobody can copy an earlier vote, and no single ballot is ever opened. Ballots are secret, not
///         receipt-free: a voter can read their own ballot back and can choose to let somebody else read it. Voters on the winning side split the whole pot; the payment is a confidential
///         transfer, so who won is not visible either.
///
///         A count is not the last word at once. For `disputeWindow` after it, anyone can dispute it by posting a
///         bond of twice what the voters bonded. That opens a second vote, at twice the bond per voter, and its
///         count is final: it pays the voters of both rounds who agree with it, and the disputer's bond goes back
///         when the outcome changes and to the winners when it does not. Nobody is paid before the last word.
/// @dev One address, one bond, one vote: an attacker needs more bonded addresses than there are honest voters, in
///      the second vote at twice the price.
contract SealedCourt is IResolver, ZamaBscConfig, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint8 internal constant YES = 1;
    uint8 internal constant NO = 2;
    uint8 internal constant INVALID = 3;

    /// @notice A dispute costs this many times what the first vote bonded (never less than a quorum's worth, never
    ///         more than `disputeCeiling`), and a second vote this many bonds per voter.
    uint64 public constant DISPUTE_MULTIPLE = 2;
    uint64 public constant SECOND_VOTE_BONDS = 2;
    uint64 public constant MIN_DISPUTE_WINDOW = 1 hours;
    /// @notice When the counts of a sealed tally have not been posted for this long, anyone can end the vote as
    ///         undecided, so that bonds are never locked behind a decryption that does not come.
    uint64 public constant STALE_AFTER = 1 days;

    // Where a dispute bond ends up.
    uint8 internal constant BOND_HELD = 0;
    uint8 internal constant BOND_OWED = 1; // to the disputer: reclaimDispute() pays it
    uint8 internal constant BOND_RETURNED = 2;
    uint8 internal constant BOND_TO_FIRST = 3; // to the first vote's winners
    uint8 internal constant BOND_TO_SECOND = 4; // to the second vote's winners

    struct Question {
        uint64 opens;
        uint64 closes;
        uint32 voters;
        uint8 outcome; // what the count said; for a disputed question, the second vote's answer once it is counted
        bool tallySealed;
        bool refunded; // no quorum or a tie: bonds and rewards go back
        uint64 reward;
        uint64 share; // what each winning voter is paid
        uint32 yesVotes;
        uint32 noVotes;
        euint32 yes;
        euint32 no;
        uint64 bond; // what each voter posts
        uint64 countedAt; // when the count set the outcome
        bool settled; // the share is fixed and the pot shielded
        bytes32 parent; // for a second vote: the question it decides again
        bytes32 child; // for a disputed question: its second vote
        address disputer;
        uint64 disputeBond;
        uint8 disputeBondTo;
        uint64 sealedAt; // when the counts were made decryptable
    }

    IERC20 public immutable usdc;
    IConfidentialToken public immutable token;
    uint64 public immutable bond;
    uint32 public immutable quorum;
    /// @notice How long a count can be disputed. A question is final when this has passed without a dispute, or
    ///         when its second vote has been counted.
    uint64 public immutable disputeWindow;
    uint64 public immutable disputeCeiling;

    mapping(bytes32 id => Question) public questions;
    mapping(bytes32 id => address[]) internal _voters;
    mapping(bytes32 id => mapping(address voter => euint8)) internal _votes;
    mapping(bytes32 id => mapping(address voter => bool)) public hasVoted;
    mapping(bytes32 id => mapping(address voter => bool)) public hasClaimed;
    mapping(bytes32 id => mapping(address funder => uint64)) public rewardFrom;
    uint256 public count;

    event QuestionOpened(bytes32 indexed id, uint64 opens, uint64 closes);
    event RewardAdded(bytes32 indexed id, address indexed funder, uint64 amount);
    event Voted(bytes32 indexed id, address indexed voter);
    event TallySealed(bytes32 indexed id, bytes32 yesHandle, bytes32 noHandle);
    event Finalized(bytes32 indexed id, uint8 outcome, uint32 yes, uint32 no, uint32 invalid, bool refunded);
    event Claimed(bytes32 indexed id, address indexed voter);
    event Disputed(bytes32 indexed id, bytes32 indexed secondVote, address indexed disputer, uint64 bond);
    event SecondVoteCounted(bytes32 indexed id, bytes32 indexed secondVote, uint8 outcome, bool changed);

    error BadParams();
    error UnknownQuestion();
    error NotVoting();
    error AlreadyVoted();
    error VotingNotOver();
    error TallyNotSealed();
    error AlreadyDone();
    error NotFinal();
    error NothingToClaim();
    error NotCounted();
    error TooLate();

    constructor(
        IConfidentialToken token_,
        uint64 bond_,
        uint32 quorum_,
        uint64 disputeWindow_,
        uint64 disputeCeiling_
    ) {
        if (
            token_.rate() != 1 || bond_ == 0 || quorum_ == 0 || disputeWindow_ < MIN_DISPUTE_WINDOW
                || disputeCeiling_ < DISPUTE_MULTIPLE * quorum_ * bond_
        ) revert BadParams();
        token = token_;
        usdc = IERC20(token_.underlying());
        bond = bond_;
        quorum = quorum_;
        disputeWindow = disputeWindow_;
        disputeCeiling = disputeCeiling_;
    }

    /// @param data abi.encode(uint64 opens, uint64 closes): the voting window
    /// @return id the question's id
    /// @return decidedFrom when voting opens: a market must stop trading by then
    /// @return answersBy when the answer is final at the latest if the count is disputed at the last moment: the
    ///         dispute window, a second vote, and for each of the two counts the day after which a count that has
    ///         not come is given up (`STALE_AFTER`). A market that waited less could be cancelled while the court
    ///         was still on its way to an answer.
    function open(bytes calldata data) external returns (bytes32 id, uint64 decidedFrom, uint64 answersBy) {
        (uint64 opens, uint64 closes) = abi.decode(data, (uint64, uint64));
        if (opens < block.timestamp || closes <= opens) revert BadParams();
        id = bytes32(++count);
        Question storage q = questions[id];
        q.opens = opens;
        q.closes = closes;
        q.bond = bond;
        emit QuestionOpened(id, opens, closes);
        return (id, opens, closes + disputeWindow + _secondLength(opens, closes) + 2 * STALE_AFTER);
    }

    /// @notice Adds plain USDC to the pot that winning voters split.
    function addReward(bytes32 id, uint64 amount) external nonReentrant {
        Question storage q = _question(id);
        if (block.timestamp >= q.closes) revert NotVoting();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        q.reward += amount;
        rewardFrom[id][msg.sender] += amount;
        emit RewardAdded(id, msg.sender, amount);
    }

    /// @notice Posts the bond (plain USDC) and an encrypted vote.
    function vote(bytes32 id, externalEuint8 choiceIn, bytes calldata inputProof) external nonReentrant {
        Question storage q = _question(id);
        if (block.timestamp < q.opens || block.timestamp >= q.closes) revert NotVoting();
        if (hasVoted[id][msg.sender]) revert AlreadyVoted();
        hasVoted[id][msg.sender] = true;
        q.voters += 1;
        _voters[id].push(msg.sender);
        usdc.safeTransferFrom(msg.sender, address(this), q.bond);

        euint8 choice = FHE.fromExternal(choiceIn, inputProof);
        euint32 isYes = FHE.asEuint32(FHE.eq(choice, YES));
        euint32 isNo = FHE.asEuint32(FHE.eq(choice, NO));
        q.yes = FHE.isInitialized(q.yes) ? FHE.add(q.yes, isYes) : isYes;
        q.no = FHE.isInitialized(q.no) ? FHE.add(q.no, isNo) : isNo;
        FHE.allowThis(q.yes);
        FHE.allowThis(q.no);
        FHE.allowThis(choice);
        FHE.allow(choice, msg.sender);
        _votes[id][msg.sender] = choice;
        emit Voted(id, msg.sender);
    }

    /// @notice After voting ends: lets the YES and NO counts be decrypted, or refunds when there is no quorum.
    function sealTally(bytes32 id) external nonReentrant {
        Question storage q = _question(id);
        if (block.timestamp < q.closes) revert VotingNotOver();
        if (q.tallySealed || q.outcome != 0) revert AlreadyDone();
        if (q.voters < quorum) {
            q.outcome = INVALID;
            q.refunded = true;
            q.countedAt = uint64(block.timestamp);
            emit Finalized(id, INVALID, 0, 0, 0, true);
            if (q.parent != 0) _settleSecond(id, q);
            return;
        }
        q.tallySealed = true;
        q.sealedAt = uint64(block.timestamp);
        FHE.makePubliclyDecryptable(q.yes);
        FHE.makePubliclyDecryptable(q.no);
        emit TallySealed(id, FHE.toBytes32(q.yes), FHE.toBytes32(q.no));
    }

    /// @notice Sets the outcome from the decrypted counts and the KMS signatures over them. A first count can be
    ///         disputed for `disputeWindow`; a second vote's count is final.
    function finalize(bytes32 id, uint32 yesVotes, uint32 noVotes, bytes calldata proof) external nonReentrant {
        Question storage q = _question(id);
        if (!q.tallySealed) revert TallyNotSealed();
        if (q.outcome != 0) revert AlreadyDone();
        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(q.yes);
        handles[1] = FHE.toBytes32(q.no);
        FHE.checkSignatures(handles, abi.encode(yesVotes, noVotes), proof);

        uint32 invalidVotes = q.voters - yesVotes - noVotes;
        q.yesVotes = yesVotes;
        q.noVotes = noVotes;
        if (yesVotes > noVotes && yesVotes > invalidVotes) {
            q.outcome = YES;
        } else if (noVotes > yesVotes && noVotes > invalidVotes) {
            q.outcome = NO;
        } else if (invalidVotes > yesVotes && invalidVotes > noVotes) {
            q.outcome = INVALID;
        } else {
            // A tie decides nothing: INVALID, and everybody gets their money back.
            q.outcome = INVALID;
            q.refunded = true;
        }
        q.countedAt = uint64(block.timestamp);
        emit Finalized(id, q.outcome, yesVotes, noVotes, invalidVotes, q.refunded);
        if (q.parent != 0) _settleSecond(id, q);
    }

    /// @notice Ends a vote as undecided when its counts have been decryptable for `STALE_AFTER` and nobody could post
    ///         them: bonds and rewards go back, as after a tie. A first vote can then still be disputed.
    function voidStaleTally(bytes32 id) external nonReentrant {
        Question storage q = _question(id);
        if (!q.tallySealed) revert TallyNotSealed();
        if (q.outcome != 0) revert AlreadyDone();
        if (block.timestamp < q.sealedAt + STALE_AFTER) revert VotingNotOver();
        q.outcome = INVALID;
        q.refunded = true;
        q.countedAt = uint64(block.timestamp);
        emit Finalized(id, INVALID, 0, 0, 0, true);
        if (q.parent != 0) _settleSecond(id, q);
    }

    /// @notice Disputes a first count, within `disputeWindow` of it. The caller posts `disputeBondOf(id)` of plain
    ///         USDC and a second vote opens at once, at twice the bond per voter. Its count is the last word. The
    ///         bond comes back when the outcome changes; otherwise the winners split it.
    function dispute(bytes32 id) external nonReentrant returns (bytes32 secondVote) {
        Question storage q = _question(id);
        if (q.outcome == 0) revert NotCounted();
        if (q.parent != 0 || q.child != 0) revert AlreadyDone();
        if (block.timestamp >= q.countedAt + disputeWindow) revert TooLate();
        uint64 amount = disputeBondOf(id);
        usdc.safeTransferFrom(msg.sender, address(this), amount);

        secondVote = bytes32(++count);
        Question storage c = questions[secondVote];
        c.opens = uint64(block.timestamp);
        c.closes = c.opens + _secondLength(q.opens, q.closes);
        c.bond = q.bond * SECOND_VOTE_BONDS;
        c.parent = id;
        q.child = secondVote;
        q.disputer = msg.sender;
        q.disputeBond = amount;
        emit QuestionOpened(secondVote, c.opens, c.closes);
        emit Disputed(id, secondVote, msg.sender, amount);
    }

    /// @notice What disputing a question costs: twice what its voters bonded, at least twice a quorum's bonds and
    ///         at most `disputeCeiling`, so that a large vote cannot price a dispute out.
    function disputeBondOf(bytes32 id) public view returns (uint64) {
        Question storage q = _question(id);
        uint256 amount = DISPUTE_MULTIPLE * uint256(q.voters < quorum ? quorum : q.voters) * q.bond;
        return uint64(amount > disputeCeiling ? disputeCeiling : amount);
    }

    /// @notice Pays a voter, once the question is final. Every voter makes the same call: one who agrees with the
    ///         final outcome receives the share, anyone else receives an encrypted zero. After a refund the bond
    ///         comes back as plain USDC.
    function claim(bytes32 id, address voter) external nonReentrant {
        Question storage q = _question(id);
        if (!_isFinal(q)) revert NotFinal();
        if (!hasVoted[id][voter] || hasClaimed[id][voter]) revert NothingToClaim();
        hasClaimed[id][voter] = true;
        if (!q.settled) _settle(q, 0); // a question nobody disputed, at its first claim
        if (q.refunded) {
            usdc.safeTransfer(voter, q.bond);
        } else {
            euint8 choice = _votes[id][voter];
            ebool won;
            if (q.outcome == INVALID) won = FHE.not(FHE.or(FHE.eq(choice, YES), FHE.eq(choice, NO)));
            else won = FHE.eq(choice, q.outcome);
            euint64 pay = FHE.select(won, FHE.asEuint64(q.share), FHE.asEuint64(0));
            FHE.allowTransient(pay, address(token));
            token.confidentialTransfer(voter, pay);
        }
        emit Claimed(id, voter);
    }

    /// @notice Returns a dispute bond to the disputer after the second vote changed the outcome (or after neither
    ///         vote decided anything). Anyone may call it.
    function reclaimDispute(bytes32 id) external nonReentrant {
        Question storage q = _question(id);
        if (q.disputeBondTo != BOND_OWED) revert NothingToClaim();
        q.disputeBondTo = BOND_RETURNED;
        usdc.safeTransfer(q.disputer, q.disputeBond);
    }

    /// @notice Returns a funder's reward after a refund.
    function reclaimReward(bytes32 id) external nonReentrant {
        Question storage q = _question(id);
        uint64 amount = rewardFrom[id][msg.sender];
        if (!q.refunded || amount == 0) revert NothingToClaim();
        rewardFrom[id][msg.sender] = 0;
        usdc.safeTransfer(msg.sender, amount);
    }

    /// @notice The answer, once it is the last word: the dispute window has passed without a dispute, or the
    ///         second vote has been counted.
    function resultOf(bytes32 id) external view returns (bool resolved, uint8 outcome) {
        Question storage q = questions[id];
        resolved = _isFinal(q);
        outcome = resolved ? q.outcome : 0;
    }

    /// @notice The handle of a voter's own ballot; only that voter can decrypt it.
    function voteOf(bytes32 id, address voter) external view returns (euint8) {
        return _votes[id][voter];
    }

    /// @notice Everyone who voted on a question (voting is public; the ballots are not).
    function votersOf(bytes32 id) external view returns (address[] memory) {
        return _voters[id];
    }

    function tallyHandles(bytes32 id) external view returns (bytes32 yesHandle, bytes32 noHandle) {
        Question storage q = questions[id];
        return (FHE.toBytes32(q.yes), FHE.toBytes32(q.no));
    }

    function _question(bytes32 id) internal view returns (Question storage q) {
        q = questions[id];
        if (q.closes == 0) revert UnknownQuestion();
    }

    /// @dev A second vote runs as long as the first did, and at least a dispute window.
    function _secondLength(uint64 opens, uint64 closes) internal view returns (uint64 length) {
        length = closes - opens;
        if (length < disputeWindow) length = disputeWindow;
    }

    function _isFinal(Question storage q) internal view returns (bool) {
        if (q.outcome == 0) return false;
        if (q.parent != 0) return true; // a second vote is final when counted
        if (q.child != 0) return questions[q.child].outcome != 0;
        return block.timestamp >= q.countedAt + disputeWindow;
    }

    function _votesFor(Question storage q, uint8 outcome) internal view returns (uint32) {
        if (outcome == YES) return q.yesVotes;
        if (outcome == NO) return q.noVotes;
        return q.voters - q.yesVotes - q.noVotes;
    }

    /// @dev Fixes what the voters who agree with the final outcome are paid, and shields the pot. `extra` joins it.
    function _settle(Question storage q, uint256 extra) internal {
        q.settled = true;
        if (q.refunded) return;
        uint32 winners = _votesFor(q, q.outcome);
        if (winners == 0) return; // overturned with nobody right: the pot went to the second vote's winners
        uint256 pot = uint256(q.voters) * q.bond + q.reward + extra;
        if (q.disputeBondTo == BOND_TO_FIRST) pot += q.disputeBond;
        q.share = uint64(pot / winners);
        usdc.forceApprove(address(token), pot);
        token.wrap(address(this), pot);
    }

    /// @dev The last word on a disputed question: `c` is its second vote, just counted.
    function _settleSecond(bytes32 secondVote, Question storage c) internal {
        Question storage p = questions[c.parent];
        uint256 extra;
        bool changed;
        if (c.refunded) {
            // No quorum or a tie: the second vote decided nothing, so the first count stands and the second
            // vote's bonds go back. The dispute failed, unless the first count had decided nothing either.
            p.disputeBondTo = p.refunded ? BOND_OWED : BOND_TO_FIRST;
        } else if (c.outcome == p.outcome) {
            p.disputeBondTo = BOND_TO_SECOND;
            extra = p.disputeBond;
        } else {
            changed = true;
            p.disputeBondTo = BOND_OWED;
            // The first vote's pot goes to its voters who agree with the last word, and if there are none, to the
            // second vote's winners. A first vote that was refunded stays refunded.
            if (!p.refunded && _votesFor(p, c.outcome) == 0) extra = uint256(p.voters) * p.bond + p.reward;
            p.outcome = c.outcome;
        }
        _settle(c, extra);
        _settle(p, 0);
        emit SecondVoteCounted(c.parent, secondVote, p.outcome, changed);
    }
}
