// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {BatchMath} from "../src/BatchMath.sol";

contract BatchMathTest is Test {
    uint256 internal constant WAD = 1e18;

    /// @dev f(p)·WAD², the function whose root is the clearing price.
    function _f(uint256 rY, uint256 rN, uint256 y, uint256 n, int256 d, uint256 p) internal pure returns (int256) {
        int256 k = int256(rY + rN + 2 * y + 2 * n);
        return 2 * d * int256(p) * int256(WAD - p) + int256(p) * k * int256(WAD) - int256(rN + 2 * y) * int256(WAD * WAD);
    }

    function _scale(uint256 x, uint64 mul) internal pure returns (uint256) {
        return (x * mul) >> 32;
    }

    function testFuzz_price_isTheRootOfTheClearingEquation(uint64 rY, uint64 rN, uint64 y, uint64 n, int64 d) public pure {
        uint256 a = bound(rY, 1e3, 1 << 55);
        uint256 b = bound(rN, 1e3, 1 << 55);
        uint256 c = bound(y, 0, 1 << 50);
        uint256 e = bound(n, 0, 1 << 50);
        int256 net = bound(int256(d), -int256(1 << 55), int256(1 << 55));
        uint256 p = BatchMath.clearingPrice(a, b, c, e, net);
        assertLt(p, WAD);
        assertLe(_f(a, b, c, e, net, p), 0);
        assertGt(_f(a, b, c, e, net, p + 1), 0);
    }

    function testFuzz_price_withoutSells_isTheClosedForm(uint64 rY, uint64 rN, uint64 y, uint64 n) public pure {
        uint256 a = bound(rY, 1e3, 1 << 55);
        uint256 b = bound(rN, 1e3, 1 << 55);
        uint256 c = bound(y, 0, 1 << 50);
        uint256 e = bound(n, 0, 1 << 50);
        assertEq(BatchMath.clearingPrice(a, b, c, e, 0), ((b + 2 * c) * WAD) / (a + b + 2 * c + 2 * e));
    }

    function test_price_examples() public pure {
        // an empty batch clears at the pool's own price
        assertEq(BatchMath.clearingPrice(1000e6, 1000e6, 0, 0, 0), 5e17);
        assertEq(BatchMath.clearingPrice(250e6, 1000e6, 0, 0, 0), 8e17);
        // buying YES raises the price, buying NO lowers it, and equal buys leave it alone
        assertGt(BatchMath.clearingPrice(1000e6, 1000e6, 100e6, 0, 0), 5e17);
        assertLt(BatchMath.clearingPrice(1000e6, 1000e6, 0, 100e6, 0), 5e17);
        assertEq(BatchMath.clearingPrice(1000e6, 1000e6, 100e6, 100e6, 0), 5e17);
        // selling YES lowers the price, selling NO raises it
        assertLt(BatchMath.clearingPrice(1000e6, 1000e6, 0, 0, 100e6), 5e17);
        assertGt(BatchMath.clearingPrice(1000e6, 1000e6, 0, 0, -100e6), 5e17);
    }

    /// @dev The pool trades the batch at a price at which its value does not change, ends with its marginal price
    ///      at that price, and its product does not fall. Bounds are the rounding: under two units per reserve.
    function testFuzz_clear_isFairToThePool(uint64 rY, uint64 rN, uint64 buyYes, uint64 buyNo, int64 d, uint16 fee)
        public
        pure
    {
        uint256 a = bound(rY, 1e6, 1 << 50);
        uint256 b = bound(rN, 1e6, 1 << 50);
        uint256 y = bound(buyYes, 0, 1 << 48);
        uint256 n = bound(buyNo, 0, 1 << 48);
        int256 net = bound(int256(d), -int256(1 << 48), int256(1 << 48));
        (BatchMath.Result memory r,) = BatchMath.clear(a, b, y, n, net, bound(fee, 0, 200));
        vm.assume(r.ok);
        uint256 p = r.price;
        uint256 q = WAD - p;
        assertGe(p, BatchMath.MIN_PRICE);
        assertLe(p, BatchMath.MAX_PRICE);
        assertGe(p * r.reserveYes + q * r.reserveNo + 2 * WAD, p * a + q * b, "value at the clearing price");
        assertGe(
            uint256(r.reserveYes) * r.reserveNo + 2 * (uint256(r.reserveYes) + r.reserveNo) + 4, a * b, "product"
        );
        uint256 smaller = r.reserveYes < r.reserveNo ? r.reserveYes : r.reserveNo;
        assertApproxEqAbs(BatchMath.poolPrice(r.reserveYes, r.reserveNo), p, (4 * WAD) / smaller + 1, "marginal price");
    }

    /// @dev Whatever is traded and at whatever price, YES shares and NO shares outstanding grow by no more than the
    ///      collateral the batch leaves behind. The trader side is one order holding the whole batch, which is the
    ///      most that any split of it into orders can receive (each order's fill is rounded down).
    function testFuzz_clear_neverCreatesUnbackedShares(
        uint64 rY,
        uint64 rN,
        uint64 buyYes,
        uint64 buyNo,
        uint64 sellYes,
        uint64 sellNo,
        uint16 fee
    ) public pure {
        uint256 a = bound(rY, 1e6, 1 << 50);
        uint256 b = bound(rN, 1e6, 1 << 50);
        uint256 y = bound(buyYes, 0, 1 << 48);
        uint256 n = bound(buyNo, 0, 1 << 48);
        uint256 sy = bound(sellYes, 0, 1 << 48);
        uint256 sn = bound(sellNo, 0, 1 << 48);
        (BatchMath.Result memory r, uint256 taken) =
            BatchMath.clear(a, b, y, n, int256(sy) - int256(sn), bound(fee, 0, 200));
        vm.assume(r.ok);
        uint256 cashOut = _scale(sy, r.sellYesMul) + _scale(sn, r.sellNoMul);
        int256 backing = int256(y + n - taken) - int256(cashOut);
        int256 yes = int256(_scale(y, r.buyYesMul)) - int256(sy) + int256(uint256(r.reserveYes)) - int256(a);
        int256 no = int256(_scale(n, r.buyNoMul)) - int256(sn) + int256(uint256(r.reserveNo)) - int256(b);
        assertLe(yes, backing, "YES");
        assertLe(no, backing, "NO");
        // And the rounding is small, so nothing material is left unclaimed either: under one unit of collateral from
        // the fee (up to 1,000 shares at a price of 0.1%), and one part in 2^32 of what was traded.
        int256 dust = int256(2004 + (y + n) / 1e6 + (sy + sn) / 1e9);
        assertLe(backing - yes, dust, "YES dust");
        assertLe(backing - no, dust, "NO dust");
    }

    function test_clear_takesTheFeeFromTheBuys() public pure {
        (BatchMath.Result memory r, uint256 fee) = BatchMath.clear(1000e6, 1000e6, 100e6, 50e6, 0, 100);
        assertTrue(r.ok);
        assertEq(fee, 1.5e6);
        // 99 and 49.5 reach the pool: p = (1000 + 198) / (2000 + 198 + 99)
        assertEq(r.price, (uint256(1198e6) * WAD) / 2297e6);
        assertApproxEqAbs(_scale(100e6, r.buyYesMul), (uint256(99e6) * WAD) / r.price, 2);
    }

    function test_clear_refusesPricesOutsideTheRange() public pure {
        (BatchMath.Result memory r,) = BatchMath.clear(10e6, 10e6, 50_000e6, 0, 0, 100);
        assertFalse(r.ok);
        (r,) = BatchMath.clear(10e6, 10e6, 0, 50_000e6, 0, 100);
        assertFalse(r.ok);
        (r,) = BatchMath.clear(10e6, 10e6, 0, 0, 50_000e6, 100);
        assertFalse(r.ok);
    }
}
