// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {BatchMath} from "../src/BatchMath.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {MockUSDC, MockCUSDC, MockResolver} from "./mocks/Mocks.sol";

/// @dev The markets contract plus three switches the tests need to reach states that honest use cannot.
contract Harness is VeiledMarkets {
    constructor(IConfidentialToken token_, address owner_) VeiledMarkets(token_, owner_) {}

    function fundCashOf(uint256 id) external view returns (euint64) {
        return _fundCash[id];
    }

    function emptyFund(uint256 id) external {
        _fundCash[id] = FHE.asEuint64(0);
        FHE.allowThis(_fundCash[id]);
    }

    function settleFund(uint256 id) external {
        _settle(id, address(this));
    }

    function lose(uint64 amount) external {
        euint64 a = FHE.asEuint64(amount);
        FHE.allowTransient(a, address(token));
        token.confidentialTransfer(address(0xdead), a);
    }
}

abstract contract Base is TestFhevm {
    uint64 internal constant ONE = 1e6;
    uint64 internal constant HALF = 5e17;
    uint8 internal constant BLUR_BITS = 24; // about 16.8 USDC
    uint8 internal constant UINT64 = 5; // FheType.Uint64

    MockUSDC internal usdc;
    MockCUSDC internal token;
    Harness internal markets;
    MockResolver internal resolver;

    Account internal admin;
    Account internal creator;
    Account internal alice;
    Account internal bob;
    Account internal carol;
    Account internal mallory;

    function setUp() public virtual override {
        super.setUp();
        vm.warp(1_800_000_000);
        admin = makeAccount("admin");
        creator = makeAccount("creator");
        alice = makeAccount("alice");
        bob = makeAccount("bob");
        carol = makeAccount("carol");
        mallory = makeAccount("mallory");

        usdc = new MockUSDC();
        token = new MockCUSDC(usdc);
        markets = new Harness(IConfidentialToken(address(token)), admin.addr);
        resolver = new MockResolver();
        vm.prank(admin.addr);
        markets.setResolver(address(resolver), true);

        usdc.mint(creator.addr, 10_000_000 * ONE);
        vm.prank(creator.addr);
        usdc.approve(address(markets), type(uint256).max);
        _shield(alice, 100_000 * ONE);
        _shield(bob, 100_000 * ONE);
        _shield(carol, 100_000 * ONE);
        _shield(mallory, 100_000 * ONE);
    }

    // ---- setup helpers ---------------------------------------------------------------------------------------

    function _shield(Account memory who, uint64 amount) internal {
        usdc.mint(who.addr, amount);
        vm.startPrank(who.addr);
        usdc.approve(address(token), amount);
        token.wrap(who.addr, amount);
        token.setOperator(address(markets), type(uint48).max);
        vm.stopPrank();
    }

    function _params(uint64 liquidity, uint64 openingPrice, uint16 feeBps)
        internal
        view
        returns (VeiledMarkets.NewMarket memory p)
    {
        p.question = "Will it happen?";
        p.rules = "Resolves YES if it happens before the deadline.";
        p.resolver = address(resolver);
        p.tradingEnds = uint64(block.timestamp + 7 days);
        p.resolveBy = uint64(block.timestamp + 14 days);
        p.batchSeconds = 20;
        p.feeBps = feeBps;
        p.liquidity = liquidity;
        p.blurBits = BLUR_BITS;
        p.openingPrice = openingPrice;
    }

    function _newMarket(uint64 liquidity, uint64 openingPrice, uint16 feeBps) internal returns (uint256 id) {
        VeiledMarkets.NewMarket memory p = _params(liquidity, openingPrice, feeBps);
        vm.prank(creator.addr);
        id = markets.createMarket(p);
    }

    function _newMarket() internal returns (uint256) {
        return _newMarket(1000 * ONE, HALF, 100);
    }

    // ---- trading helpers -------------------------------------------------------------------------------------

    function _encrypt(Account memory who, uint64 a, uint64 b, uint64 c, uint64 d)
        internal
        returns (EncryptedInput memory)
    {
        TypedValue[] memory v = new TypedValue[](4);
        v[0] = TypedValue(UINT64, a);
        v[1] = TypedValue(UINT64, b);
        v[2] = TypedValue(UINT64, c);
        v[3] = TypedValue(UINT64, d);
        return encryptValues(v, address(markets), who.addr);
    }

    function _order(Account memory who, uint256 id, uint64 buyYes, uint64 buyNo, uint64 sellYes, uint64 sellNo)
        internal
    {
        _orderExpecting(who, id, markets.getMarket(id).rulesHash, [buyYes, buyNo, sellYes, sellNo], bytes4(0));
    }

    /// @dev Places an order; with `err` set, expects the call to revert with it.
    function _orderExpecting(Account memory who, uint256 id, bytes32 rules, uint64[4] memory a, bytes4 err) internal {
        EncryptedInput memory e = _encrypt(who, a[0], a[1], a[2], a[3]);
        bytes memory proof = e.inputProof();
        if (err != bytes4(0)) vm.expectRevert(err);
        vm.prank(who.addr);
        markets.placeOrder(
            id, rules, e.externalEuint64At(0), e.externalEuint64At(1), e.externalEuint64At(2), e.externalEuint64At(3), proof
        );
    }

    function _seal(uint256 id) internal returns (uint32 bId) {
        VeiledMarkets.Market memory k = markets.getMarket(id);
        bId = k.batch;
        uint64 ready = markets.getBatch(id, bId).openedAt + k.batchSeconds;
        if (block.timestamp < ready) vm.warp(ready);
        markets.sealBatch(id);
    }

    function _totals(uint256 id, uint32 bId)
        internal
        returns (uint64 buyYes, uint64 buyNo, uint64 net, bool empty, bytes memory proof)
    {
        bytes32[4] memory h = markets.getBatch(id, bId).reveal;
        Plaintexts memory pt;
        (pt, proof) = decryptPublicWithSignatures(h[0], h[1], h[2], h[3]);
        return (pt.uint64At(0), pt.uint64At(1), pt.uint64At(2), pt.boolAt(3), proof);
    }

    function _clear(uint256 id, uint32 bId) internal {
        (uint64 buyYes, uint64 buyNo, uint64 net, bool empty, bytes memory proof) = _totals(id, bId);
        markets.clearBatch(id, buyYes, buyNo, net, empty, proof);
    }

    /// @dev Brings a market to where it can end. A market does not end while a batch is on its way, so the sealed
    ///      batch is cleared, and the open one is sealed and cleared if it holds orders.
    function _drain(uint256 id) internal {
        uint32 open = markets.getMarket(id).batch;
        if (open > 1 && markets.getBatch(id, open - 1).state == VeiledMarkets.BatchState.Sealed) _clear(id, open - 1);
        if (markets.getBatch(id, open).orders > 0) _clear(id, _seal(id));
    }

    /// @dev Seals and clears the open batch, then settles the given traders.
    function _run(uint256 id) internal returns (uint32 bId) {
        bId = _seal(id);
        _clear(id, bId);
        markets.settle(id, markets.tradersOf(id, bId));
    }

    // ---- reading helpers (test-only: they bypass access control) ---------------------------------------------

    function _plain(euint64 h) internal returns (uint64) {
        return FHE.isInitialized(h) ? plaintextOf(h) : 0;
    }

    function _yes(uint256 id, address who) internal returns (uint64) {
        (euint64 y,) = markets.positionOf(id, who);
        return _plain(y);
    }

    function _no(uint256 id, address who) internal returns (uint64) {
        (, euint64 n) = markets.positionOf(id, who);
        return _plain(n);
    }

    function _cash(address who) internal returns (uint64) {
        return _plain(token.confidentialBalanceOf(who));
    }

    function _scale(uint64 x, uint64 mul) internal pure returns (uint64) {
        return uint64((uint256(x) * mul) >> 32);
    }

    // ---- access-control probes -------------------------------------------------------------------------------

    function extDecrypt(bytes32 handle, address contractAddress, uint256 key) external returns (uint256) {
        return decrypt(euint64.wrap(handle), contractAddress, key);
    }

    function extDecryptPublic(bytes32 handle) external returns (uint256) {
        return decryptPublic(euint64.wrap(handle));
    }

    /// @dev Whether `who` can decrypt `handle` as a user of `contractAddress`.
    function _canRead(euint64 handle, address contractAddress, Account memory who) internal returns (bool ok) {
        try this.extDecrypt(euint64.unwrap(handle), contractAddress, who.key) {
            ok = true;
        } catch {}
    }

    function _isPublic(euint64 handle) internal returns (bool ok) {
        try this.extDecryptPublic(euint64.unwrap(handle)) {
            ok = true;
        } catch {}
    }
}
