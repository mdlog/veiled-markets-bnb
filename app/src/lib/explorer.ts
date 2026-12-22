// Links to the block explorer the API names (api.explorer, e.g. https://testnet.bscscan.com).
export const addressUrl = (explorer: string, address: string) => `${explorer.replace(/\/$/, '')}/address/${address}`
export const txUrl = (explorer: string, hash: string) => `${explorer.replace(/\/$/, '')}/tx/${hash}`
