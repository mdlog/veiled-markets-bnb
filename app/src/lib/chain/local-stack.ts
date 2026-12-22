/**
 * The cleartext FHEVM stack that @fhevm/forge installs on a local node signs with these EIP-712 domains (read them
 * back with `cast call <verifier> "eip712Domain()"`). The SDK's own local preset assumes Hardhat's, so a local chain
 * definition is the preset with these three fields replaced.
 */
export const LOCAL_STACK = {
  gatewayChainId: 100733346448153,
  verifyingContractAddressDecryption: '0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721',
  verifyingContractAddressInputVerification: '0x6189F6c0c3E40B4a3c72ec86262295D78d845297',
} as const
