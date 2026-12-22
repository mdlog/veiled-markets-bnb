// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console2} from "forge-std/Script.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "../src/resolvers/SealedCourt.sol";
import {VeiledLens} from "../src/VeiledLens.sol";
import {EvidencePots} from "../src/EvidencePots.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {MockUSDC, MockCUSDC, MockFeed} from "../test/mocks/Mocks.sol";

/// @notice Deploys the markets, the two resolvers, the lens, the evidence pots and (on a local node only) the mock
///         tokens and feeds, and writes the addresses to deployments/<chainId>.json.
///
///         BSC testnet:  forge script script/Deploy.s.sol --rpc-url bsc_testnet --account <keystore> --broadcast
///         Local anvil:  forge script script/Deploy.s.sol --rpc-url anvil --private-key <anvil key> --broadcast
contract Deploy is Script {
    // Zama's confidential USDC on BSC testnet (ERC-7984 wrapper of USDCMock, registry 0x84c5...Db43).
    address internal constant BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    // Chainlink price feeds on BSC testnet.
    address internal constant BSC_TESTNET_BTC_USD = 0x5741306c21795FdCBb9b265Ea0255F499DFe515C;
    address internal constant BSC_TESTNET_ETH_USD = 0x143db3CEEfbdfe5631aDD3E50f7614B6ba708BA7;
    address internal constant BSC_TESTNET_BNB_USD = 0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526;

    uint64 internal constant COURT_BOND = 5e6;
    uint32 internal constant COURT_QUORUM = 3;

    function run() external {
        address owner = vm.envOr("OWNER", msg.sender);
        address[] memory feeds = new address[](3);
        IConfidentialToken token;

        vm.startBroadcast();
        if (block.chainid == 97) {
            token = IConfidentialToken(BSC_TESTNET_CUSDC);
            feeds[0] = BSC_TESTNET_BTC_USD;
            feeds[1] = BSC_TESTNET_ETH_USD;
            feeds[2] = BSC_TESTNET_BNB_USD;
        } else if (block.chainid == 31337) {
            token = IConfidentialToken(address(new MockCUSDC(new MockUSDC())));
            int256[3] memory prices = [int256(88_000e8), 2900e8, 640e8];
            for (uint256 i; i < 3; ++i) {
                MockFeed feed = new MockFeed();
                feed.push(prices[i], block.timestamp);
                feeds[i] = address(feed);
            }
        } else {
            revert("unsupported chain");
        }

        VeiledMarkets markets = new VeiledMarkets(token, msg.sender);
        ChainlinkResolver chainlink = new ChainlinkResolver(owner, feeds);
        SealedCourt court = new SealedCourt(token, COURT_BOND, COURT_QUORUM);
        VeiledLens lens = new VeiledLens(markets, chainlink, court);
        EvidencePots pots = new EvidencePots(markets, owner);
        markets.setResolver(address(chainlink), true);
        markets.setResolver(address(court), true);
        if (owner != msg.sender) markets.transferOwnership(owner); // the new owner still has to accept
        vm.stopBroadcast();

        string memory j = "deployment";
        vm.serializeUint(j, "chainId", block.chainid);
        vm.serializeUint(j, "block", block.number);
        vm.serializeAddress(j, "markets", address(markets));
        vm.serializeAddress(j, "chainlinkResolver", address(chainlink));
        vm.serializeAddress(j, "court", address(court));
        vm.serializeAddress(j, "lens", address(lens));
        vm.serializeAddress(j, "pots", address(pots));
        vm.serializeAddress(j, "token", address(token));
        vm.serializeAddress(j, "usdc", token.underlying());
        vm.serializeAddress(j, "feedBtc", feeds[0]);
        vm.serializeAddress(j, "feedEth", feeds[1]);
        vm.serializeAddress(j, "feedBnb", feeds[2]);
        string memory out = vm.serializeAddress(j, "owner", owner);
        vm.writeJson(out, string.concat("deployments/", vm.toString(block.chainid), ".json"));
        console2.log("markets", address(markets));
        console2.log("chainlinkResolver", address(chainlink));
        console2.log("court", address(court));
        console2.log("pots", address(pots));
    }
}
