# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | --------------------- | ----------------------------------------- |
| `needs-triage`             | `needs-triage`        | Maintainer needs to evaluate this issue   |
| `needs-info`               | `needs-info`          | Waiting on reporter for more information  |
| `ready-for-agent`          | `ready-for-agent`     | Fully specified, ready for an AFK agent   |
| `ready-for-human`          | `ready-for-human`     | Requires human implementation             |
| `wontfix`                  | `wontfix`             | Will not be actioned                      |

Only `wontfix` currently exists as a label on `itsmeyaw/entire-view`. `gh issue edit --add-label` requires the label to already exist, so create the other four with `gh label create <name>` before first use.

Edit the right-hand column to match whatever vocabulary you actually use.
