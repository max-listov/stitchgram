/** Reserves a Telegram user or an event directory. Returns false when another account has it. */
export type AccountClaim = (what: string, account: string) => boolean;

/** An account can claim the same thing again after a failed start. */
export function accountClaims(): AccountClaim {
  const owners = new Map<string, string>();
  return (what, account) => {
    const owner = owners.get(what) ?? account;
    owners.set(what, owner);
    return owner === account;
  };
}
