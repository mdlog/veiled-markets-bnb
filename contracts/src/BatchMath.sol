// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title BatchMath
/// @notice The public arithmetic of a batch: one clearing price for everybody, the pool's new reserves and the
///         multipliers each sealed order is filled with.
/// @dev A batch is described by three opened totals: collateral buying YES, collateral buying NO, and YES shares
///      sold minus NO shares sold. The pool is a function-maximising AMM over complete sets: it trades the whole batch
///      at the price its own marginal price ends at. Every rounding goes against the pool and against the trader's
///      fill, never against the collateral that backs the shares.
library BatchMath {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    /// @dev A batch that would clear outside 0.1%..99.9% is refunded.
    uint256 internal constant MIN_PRICE = 1e15;
    uint256 internal constant MAX_PRICE = WAD - 1e15;
    /// @dev Reserves never fall below 0.001 of a share.
    int256 internal constant MIN_RESERVE = 1000;

    struct Result {
        bool ok;
        uint64 price; // YES price, WAD
        uint64 reserveYes;
        uint64 reserveNo;
        uint64 buyYesMul; // YES shares per unit of collateral, Q32, fee taken
        uint64 buyNoMul; // NO shares per unit of collateral, Q32, fee taken
        uint64 sellYesMul; // collateral per YES share, Q32
        uint64 sellNoMul; // collateral per NO share, Q32
    }

    /// @notice The YES price p (WAD) at which the pool's marginal price after the batch equals p:
    ///         2·d·p·(1−p) + p·(rY + rN + 2y + 2n) = rN + 2y.
    /// @dev The left side minus the right is negative at 0 and positive at 1 and is a quadratic, so it has exactly one
    ///      root between them; bisection finds the largest p whose value is not positive.
    /// @param rY pool YES reserve, @param rN pool NO reserve (both above zero)
    /// @param y collateral buying YES after the fee, @param n collateral buying NO after the fee
    /// @param d YES shares sold minus NO shares sold
    function clearingPrice(uint256 rY, uint256 rN, uint256 y, uint256 n, int256 d) internal pure returns (uint256 lo) {
        int256 k = int256(rY + rN + 2 * y + 2 * n);
        int256 target = int256(rN + 2 * y) * int256(WAD * WAD);
        uint256 hi = WAD;
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            int256 f = 2 * d * int256(mid) * int256(WAD - mid) + int256(mid) * k * int256(WAD) - target;
            if (f > 0) hi = mid;
            else lo = mid;
        }
    }

    /// @notice Clears a batch. `r.ok` is false when it has to be refunded instead.
    /// @return r price, reserves and multipliers
    /// @return fee collateral taken from the buys
    function clear(uint256 rY, uint256 rN, uint256 buyYes, uint256 buyNo, int256 netSell, uint256 feeBps)
        internal
        pure
        returns (Result memory r, uint256 fee)
    {
        uint256 y = buyYes - (buyYes * feeBps) / BPS;
        uint256 n = buyNo - (buyNo * feeBps) / BPS;
        fee = (buyYes - y) + (buyNo - n);

        uint256 p = clearingPrice(rY, rN, y, n, netSell);
        if (p < MIN_PRICE || p > MAX_PRICE) return (r, fee);
        uint256 q = WAD - p;

        // Complete sets minted by the batch are y + n − p·sellYes − q·sellNo; buyers take y/p YES and n/q NO.
        int256 newYes = int256(rY + y + n) - int256(Math.ceilDiv(y * WAD, p)) + _floorDiv(int256(q) * netSell, int256(WAD));
        int256 newNo = int256(rN + y + n) - int256(Math.ceilDiv(n * WAD, q)) - _ceilDiv(int256(p) * netSell, int256(WAD));
        if (newYes < MIN_RESERVE || newNo < MIN_RESERVE) return (r, fee);
        if (newYes > int256(uint256(type(uint64).max)) || newNo > int256(uint256(type(uint64).max))) return (r, fee);

        r.ok = true;
        r.price = uint64(p);
        r.reserveYes = uint64(uint256(newYes));
        r.reserveNo = uint64(uint256(newNo));
        r.buyYesMul = uint64((((BPS - feeBps) << 32) * WAD) / (BPS * p));
        r.buyNoMul = uint64((((BPS - feeBps) << 32) * WAD) / (BPS * q));
        (r.sellYesMul, r.sellNoMul) = payoutMultipliers(p);
    }

    /// @notice Collateral per YES share and per NO share at YES price `p` (WAD), as Q32 rounded down.
    function payoutMultipliers(uint256 p) internal pure returns (uint64 yesMul, uint64 noMul) {
        yesMul = uint64((p << 32) / WAD);
        noMul = uint64(((WAD - p) << 32) / WAD);
    }

    /// @notice The pool's YES price, WAD.
    function poolPrice(uint256 rY, uint256 rN) internal pure returns (uint256) {
        return (rN * WAD) / (rY + rN);
    }

    function _floorDiv(int256 a, int256 b) private pure returns (int256 c) {
        c = a / b;
        if (a % b != 0 && (a < 0) != (b < 0)) c -= 1;
    }

    function _ceilDiv(int256 a, int256 b) private pure returns (int256 c) {
        c = a / b;
        if (a % b != 0 && (a < 0) == (b < 0)) c += 1;
    }
}
