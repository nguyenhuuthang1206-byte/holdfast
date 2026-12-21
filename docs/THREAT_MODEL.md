# Privacy model and threat model

## Who sees what

| Information | Public | Publisher | Relayer | Holder only |
|---|---|---|---|---|
| Registered wallets and their balances | yes | yes | yes | |
| Which registration made a claim | | | | yes |
| Identity secret | | | | yes |
| Fresh wallet, tier asked for, perk | yes | yes | yes | |
| Claimer's IP and timing | | | yes | |

## Threats and what stops them

| Threat | Defence | Tested |
|---|---|---|
| Relayer or mempool copier swaps the recipient | Recipient is a public signal of the proof | yes |
| Proof reused for another perk or tier | Scope and tier are public signals | yes |
| Same holder claims twice | Nullifier = Poseidon(scope, secret) | yes |
| Copying another holder's commitment | Commitments are unique, one per wallet | yes |
| Buying just before the snapshot | Lowest balance over several blocks chosen from a seed | yes |
| Publisher lies about root or set sizes | Client rebuilds from public data and refuses | yes |
| Publisher builds a one-person tree to unmask someone | Same rebuild check, plus a minimum set size on-chain | yes |
| Claim that only one holder could have made | Gate requires at least five holders at that tier | yes |
| Bad epoch discovered late | Review delay, then publisher revocation | yes |
| Trade module reverts and blocks every trade | `evaluate` never reverts; a failing gate denies buys, sells stay open | yes |
| Module pointed at a non-contract gate | Refused at `init` | yes |

## What it does not stop

- **Funding links.** Sending gas from the holding wallet to the fresh wallet joins them. Use a relayer.
- **Timing and IP.** A claim minutes after the only recent registration, or from a known address, narrows the crowd. Register early, claim later.
- **Intersection.** Reusing one fresh wallet across many perks and tiers shrinks the set it could belong to. Use one wallet per perk.
- **Small crowds.** Five is a floor, not strong anonymity. Projects should publish the set sizes and raise the floor.
- **Trading link.** The admitted wallet buys in public. Its trades are visible and, if it later sends funds to the holding wallet, the link is made by the user, not by the module.
- **Grinding the seed.** A publisher that picks the seed after seeing balances can favour some holders. Deriving it on-chain is the next milestone.

## Misuse

A project could use tiers to reward only large holders, or treat admission as proof of identity. It proves neither a unique person nor good intent, only that a registered wallet kept a balance through the snapshots.
