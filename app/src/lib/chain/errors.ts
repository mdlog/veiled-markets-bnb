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
  NotStale: 'It is too early: this works once the numbers have been missing for a full day.',
  BatchPending: 'The last batch has to clear first.',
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
  UnknownQuestion: 'The court has no such question.',
  VotingNotOver: 'It is too early: voting is not over, or the counts have not been waited for a full day yet.',
  TallyNotSealed: 'The count has not been asked for yet.',
  NotCounted: 'The votes have not been counted yet, so there is nothing to dispute.',
  TooLate: 'The time to dispute this count has passed.',
  NotFinal: 'The court has not said its last word yet. Nobody is paid before that.',
  AlreadyDone: 'This has already been done.',
  UnknownPot: 'There is no such pot.',
  UnknownItem: 'There is no such forecast in this pot.',
  Closed: 'This pot no longer takes forecasts or subsidy: its cutoff has passed, or its market has resolved.',
  TooFew: 'Three forecasts that no earlier sum held are needed before the crowd forecast can be opened.',
  NothingPending: 'No sum is waiting to be posted.',
  NotScored: 'This pot has not been scored yet.',
  ReasonsNotPublished: 'This forecast came with written reasons. It is paid once they are published, or 30 days after the pot was scored.',
  NotScheduled: 'This call is not in the queue of the governor. It was already run or cancelled, or it was never scheduled.',
  Expired: 'This call has expired: nobody ran it within 14 days of its delay. It has to be scheduled again.',
  AlreadyScheduled: 'This exact call is already in the queue of the governor.',
  CallFailed: 'The governor made the call, and the contract it calls refused it. Nothing has changed.',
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
