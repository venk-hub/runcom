# K01 engineer notes

The earlier conflict between Claude's multi-key API support and S-K01-2 is resolved by `reviews/K01-lead-ruling.md`. The deck now offers Claude choices only for a visible single-digit choice or the API's safe Esc decline choice. Trust prompts and widening choices remain view-only. Every offered key is passed unchanged to `api.answer`.

The current `next` implementation's `bin/agents.js` defines Claude approval's yes key as `enter`, and `control.js` `person.answer` accepts only keys present in the shared question choice list. Therefore a captured real Claude approval does not currently supply a digit key that `api.answer` accepts. Per the lead's latest instruction, this is blocked by core and the Deck must fail closed; no work-around or core edit is included. To make the ruling's approval-digit test pass end to end, core must expose a revalidated digit choice in `api.questions()` and accept that same digit in `api.answer`.

