// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console2} from "forge-std/Script.sol";
import {VeiledMarkets} from "../src/VeiledMarkets.sol";
import {ChainlinkResolver} from "../src/resolvers/ChainlinkResolver.sol";
import {SealedCourt} from "../src/resolvers/SealedCourt.sol";
import {VeiledLens} from "../src/VeiledLens.sol";
import {EvidencePots} from "../src/EvidencePots.sol";
import {VeiledGovernor} from "../src/VeiledGovernor.sol";
import {IConfidentialToken} from "../src/interfaces/IConfidentialToken.sol";
import {MockUSDC, MockCUSDC, MockFeed} from "../test/mocks/Mocks.sol";

/// @notice Deploys the markets, the two resolvers, the lens, the evidence pots and (on a local node only) the mock
///         tokens and feeds, hands every owner power to a governor (a queue with a delay, and a guardian that can
///         only pause), and writes the addresses to deployments/<chainId>.json.
///
///         ADMIN and GUARDIAN name the governor's two keys; both default to the deployer, which is what a testnet
///         has. On mainnet ADMIN is a multisig and GUARDIAN a separate key.
///
///         BSC testnet:  scripts/deploy-testnet.sh   (reads the key from a file, deploys, verifies on Sourcify)
///         Local anvil:  scripts/local.sh
contract Deploy is Script {
    // Zama's confidential USDC on BSC testnet (ERC-7984 wrapper of USDCMock, registry 0x84c5...Db43).
    address internal constant BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    // Chainlink price feeds on BSC testnet.
    address internal constant BSC_TESTNET_BTC_USD = 0x5741306c21795FdCBb9b265Ea0255F499DFe515C;
    address internal constant BSC_TESTNET_ETH_USD = 0x143db3CEEfbdfe5631aDD3E50f7614B6ba708BA7;
    address internal constant BSC_TESTNET_BNB_USD = 0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526;

    uint64 internal constant COURT_BOND = 5e6;
    uint32 internal constant COURT_QUORUM = 3;
    uint64 internal constant COURT_DISPUTE_WINDOW = 24 hours;
    uint64 internal constant COURT_DISPUTE_CEILING = 1000e6;
    uint64 internal constant DELAY = 72 hours;
    uint64 internal constant REGISTRY_DELAY = 7 days;

    function run() external {
        // The deployer is the key in DEPLOYER_KEY when it is set (so that a key never has to be on a command line),
        // and otherwise the key forge was started with.
        uint256 key = vm.envOr("DEPLOYER_KEY", uint256(0));
        address deployer = key == 0 ? msg.sender : vm.addr(key);
        address admin = vm.envOr("ADMIN", deployer);
        address guardian = vm.envOr("GUARDIAN", deployer);
        address[] memory feeds = new address[](3);
        IConfidentialToken token;

        if (key == 0) vm.startBroadcast();
        else vm.startBroadcast(key);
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

        VeiledMarkets markets = new VeiledMarkets(token, deployer);
        ChainlinkResolver chainlink = new ChainlinkResolver(deployer, feeds);
        SealedCourt court = new SealedCourt(
            token,
            COURT_BOND,
            COURT_QUORUM,
            uint64(vm.envOr("COURT_DISPUTE_WINDOW", uint256(COURT_DISPUTE_WINDOW))),
            COURT_DISPUTE_CEILING
        );
        VeiledLens lens = new VeiledLens(markets, chainlink, court);
        EvidencePots pots = new EvidencePots(markets, deployer);
        markets.setResolver(address(chainlink), true);
        markets.setResolver(address(court), true);

        // From here on the deployer's key has no power: the governor owns the three contracts that have an owner.
        VeiledGovernor governor = new VeiledGovernor(address(markets), admin, guardian, DELAY, REGISTRY_DELAY);
        markets.transferOwnership(address(governor));
        chainlink.transferOwnership(address(governor));
        pots.transferOwnership(address(governor));
        governor.accept(address(markets));
        governor.accept(address(chainlink));
        governor.accept(address(pots));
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
        vm.serializeAddress(j, "governor", address(governor));
        vm.serializeAddress(j, "admin", admin);
        string memory out = vm.serializeAddress(j, "guardian", guardian);
        vm.writeJson(out, string.concat("deployments/", vm.toString(block.chainid), ".json"));
        console2.log("markets", address(markets));
        console2.log("chainlinkResolver", address(chainlink));
        console2.log("court", address(court));
        console2.log("pots", address(pots));
        console2.log("governor", address(governor));
    }
}
