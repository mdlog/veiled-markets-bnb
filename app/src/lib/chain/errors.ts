// Turns whatever a wallet, an RPC node or a contract throws into one sentence a person can act on.
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from 'viem'
import { ActionError } from '@/lib/api/types'

const CONTRACT_ERRORS: Record<string, string> = {
  IsPaused: 'Trading is paused by the contract owner. Cancelling and redeeming still work.',
  BadParams: 'The contract refused these settings. Check the limits on the form.',
  ResolverNotAllowed: 'This resolver is not on the allowlist.',
  RulesChanged: 'The rules on chain are not the ones this page showed you. Reload and read them again.',
  TradingClosed: 'Trading has closed for this market.',
  PreviousOrderClearing: 'Your earlier order is still being filled. Try again in a few seconds.',
  NoOpenOrder: 'There is no open order to cancel: its batch has already been sealed.',
  BatchNotReady: 'This batch cannot be sealed yet.',
  BatchNotSealed: 'There is no sealed batch waiting to be cleared.',
  NotStale: 'This batch is not old enough to be refunded yet.',
  NotResolved: 'This market has no outcome yet.',
  AlreadyResolved: 'This market already has its outcome.',
  ResolverNotDone: 'The answer is not in yet.',
  TooEarly: 'It is too early for this step.',
  AlreadyPaid: 'This was already paid.',
  NotAllowed: 'This wallet may not do that.',
  UnknownMarket: 'There is no such market.',
  NotVoting: 'Voting is not open for this question.',
  AlreadyVoted: 'This wallet has already voted.',
  NothingToClaim: 'There is nothing to claim.',
  FeedNotAllowed: 'This price feed is not on the allowlist.',
  SenderNotAllowedToUseHandle: 'The contract may not use this encrypted value. Shield some cUSDC first.',
  ERC20InsufficientBalance: 'Not enough USDC in this wallet.',
  ERC20InsufficientAllowance: 'The USDC allowance is too small. Try again.',
  HCUTransactionLimitExceeded: 'Too much encrypted work for one transaction. Try a smaller step.',
}

export function toActionError(e: unknown, doing: string): ActionError {
  if (e instanceof ActionError) return e
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) {
      return new ActionError('You declined the request in your wallet. Nothing was sent.', e)
    }
    const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError)
    if (reverted instanceof ContractFunctionRevertedError) {
      const name = reverted.data?.errorName ?? ''
      if (CONTRACT_ERRORS[name]) return new ActionError(CONTRACT_ERRORS[name], e)
      if (reverted.reason) return new ActionError(`${doing} failed: ${reverted.reason}`, e)
    }
    const text = `${e.shortMessage} ${e.details ?? ''}`.toLowerCase()
    if (text.includes('insufficient funds')) {
      return new ActionError('This wallet has too little BNB to pay for the transaction.', e)
    }
    if (text.includes('user rejected') || text.includes('user denied')) {
      return new ActionError('You declined the request in your wallet. Nothing was sent.', e)
    }
    return new ActionError(`${doing} failed: ${e.shortMessage}`, e)
  }
  const message = e instanceof Error ? e.message : String(e)
  if (/reject|denied|declin/i.test(message)) {
    return new ActionError('You declined the request in your wallet. Nothing was sent.', e)
  }
  return new ActionError(`${doing} failed: ${message.split('\n')[0]}`, e)
}
