// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @title VeiledGovernor
/// @notice The owner of the markets, the price resolver and the evidence pots. It makes every change wait in public.
///
///         - The admin (a multisig on mainnet) schedules a call. Anyone can run it once its delay has passed, and
///           until it expires. Changes to the resolver allowlist, to this contract's own roles and to who owns a
///           contract wait `registryDelay`; everything else waits `delay`.
///         - The guardian can do two things at once: stop new markets, orders and forecasts, and cancel a scheduled
///           call (not one that changes this contract's roles, so a guardian can always be replaced). It cannot
///           schedule a call, run one early or lift a pause.
///         - The admin can lift a pause at once. A pause never stops anybody from leaving, so lifting one gives
///           nobody anything.
///
///         Nothing else is immediate, and there is no way around the queue: this contract holds no other function
///         that calls out.
contract VeiledGovernor {
    /// @notice The shortest delays this contract can be deployed with.
    uint64 public constant MIN_DELAY = 72 hours;
    uint64 public constant MIN_REGISTRY_DELAY = 7 days;
    /// @notice How long a call stays runnable after its delay has passed.
    uint64 public constant GRACE = 14 days;

    bytes4 internal constant SET_PAUSED = bytes4(keccak256("setPaused(bool)"));
    bytes4 internal constant SET_RESOLVER = bytes4(keccak256("setResolver(address,bool)"));
    bytes4 internal constant SET_FEED = bytes4(keccak256("setFeed(address,bool)"));
    bytes4 internal constant TRANSFER_OWNERSHIP = bytes4(keccak256("transferOwnership(address)"));
    bytes4 internal constant RENOUNCE_OWNERSHIP = bytes4(keccak256("renounceOwnership()"));
    bytes4 internal constant ACCEPT_OWNERSHIP = bytes4(keccak256("acceptOwnership()"));

    /// @notice The contract whose pause the guardian can switch on.
    address public immutable markets;
    uint64 public immutable delay;
    uint64 public immutable registryDelay;

    address public admin;
    address public guardian;
    /// @notice When a scheduled call becomes runnable. Zero: not scheduled, already run, or cancelled.
    mapping(bytes32 id => uint64) public readyAt;

    event Scheduled(bytes32 indexed id, address indexed target, bytes data, bytes32 salt, uint64 readyAt);
    event Executed(bytes32 indexed id, address indexed target, bytes data);
    event Cancelled(bytes32 indexed id);
    event Paused(address indexed by);
    event Unpaused();
    event AdminSet(address indexed admin);
    event GuardianSet(address indexed guardian);

    error NotAllowed();
    error BadParams();
    error AlreadyScheduled();
    error NotScheduled();
    error TooEarly();
    error Expired();
    error CallFailed(bytes reason);

    constructor(address markets_, address admin_, address guardian_, uint64 delay_, uint64 registryDelay_) {
        if (
            markets_ == address(0) || admin_ == address(0) || guardian_ == address(0) || delay_ < MIN_DELAY
                || registryDelay_ < MIN_REGISTRY_DELAY || registryDelay_ < delay_
        ) revert BadParams();
        markets = markets_;
        admin = admin_;
        guardian = guardian_;
        delay = delay_;
        registryDelay = registryDelay_;
        emit AdminSet(admin_);
        emit GuardianSet(guardian_);
    }

    // ------------------------------------------------------------------------------------------------------------
    // The queue
    // ------------------------------------------------------------------------------------------------------------

    function idOf(address target, bytes calldata data, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(target, data, salt));
    }

    /// @notice How long a call to `target` with `data` has to wait.
    function delayOf(address target, bytes calldata data) public view returns (uint64) {
        bytes4 selector = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        // A feed decides new price markets as a resolver decides new markets, so both lists wait the long delay.
        bool long = target == address(this) || selector == SET_RESOLVER || selector == SET_FEED
            || selector == TRANSFER_OWNERSHIP || selector == RENOUNCE_OWNERSHIP;
        return long ? registryDelay : delay;
    }

    /// @notice Queues a call. Its target, its data and the moment it becomes runnable are public from here on.
    function schedule(address target, bytes calldata data, bytes32 salt) external returns (bytes32 id) {
        if (msg.sender != admin) revert NotAllowed();
        // A call to an address without code would "succeed" and change nothing.
        if (target.code.length == 0 || data.length < 4) revert BadParams();
        id = idOf(target, data, salt);
        // A call whose time to run has passed does not keep its place.
        uint64 was = readyAt[id];
        if (was != 0 && block.timestamp <= was + GRACE) revert AlreadyScheduled();
        uint64 at = uint64(block.timestamp) + delayOf(target, data);
        readyAt[id] = at;
        emit Scheduled(id, target, data, salt, at);
    }

    /// @notice Runs a queued call whose delay has passed. Anyone may: the decision was made when it was scheduled.
    function execute(address target, bytes calldata data, bytes32 salt) external {
        bytes32 id = idOf(target, data, salt);
        uint64 at = readyAt[id];
        if (at == 0) revert NotScheduled();
        if (block.timestamp < at) revert TooEarly();
        if (block.timestamp > at + GRACE) revert Expired();
        delete readyAt[id];
        (bool ok, bytes memory reason) = target.call(data);
        if (!ok) revert CallFailed(reason);
        emit Executed(id, target, data);
    }

    /// @notice Takes a call out of the queue. The admin can cancel any call; the guardian any call except one to
    ///         this contract, so that a guardian can always be replaced.
    function cancel(address target, bytes calldata data, bytes32 salt) external {
        if (msg.sender != admin && (msg.sender != guardian || target == address(this))) revert NotAllowed();
        bytes32 id = idOf(target, data, salt);
        if (readyAt[id] == 0) revert NotScheduled();
        delete readyAt[id];
        emit Cancelled(id);
    }

    // ------------------------------------------------------------------------------------------------------------
    // The pause of entries
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Stops new markets, new orders and new forecasts, at once. Cancelling, filling, resolving, redeeming,
    ///         claiming and refunding go on: the contracts have no switch for them.
    function pause() external {
        if (msg.sender != guardian && msg.sender != admin) revert NotAllowed();
        _setPaused(true);
        emit Paused(msg.sender);
    }

    function unpause() external {
        if (msg.sender != admin) revert NotAllowed();
        _setPaused(false);
        emit Unpaused();
    }

    function _setPaused(bool on) internal {
        (bool ok, bytes memory reason) = markets.call(abi.encodeWithSelector(SET_PAUSED, on));
        if (!ok) revert CallFailed(reason);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Roles and ownership
    // ------------------------------------------------------------------------------------------------------------

    /// @notice Only through the queue: schedule a call to this contract, and wait `registryDelay`.
    function setAdmin(address admin_) external {
        if (msg.sender != address(this)) revert NotAllowed();
        if (admin_ == address(0)) revert BadParams();
        admin = admin_;
        emit AdminSet(admin_);
    }

    /// @notice Only through the queue, like `setAdmin`.
    function setGuardian(address guardian_) external {
        if (msg.sender != address(this)) revert NotAllowed();
        if (guardian_ == address(0)) revert BadParams();
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @notice Takes the ownership a contract has offered to this one. Anyone may call it: it can only add a
    ///         contract to what the queue governs.
    function accept(address target) external {
        (bool ok, bytes memory reason) = target.call(abi.encodeWithSelector(ACCEPT_OWNERSHIP));
        if (!ok) revert CallFailed(reason);
    }
}
