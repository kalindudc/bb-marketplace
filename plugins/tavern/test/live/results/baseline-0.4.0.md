# Tavern 0.4.0 Keeper: assembled Pi turn baseline

Measured on December 4, 2026. The sample is the first user turn after the 0.4.0 release in a recent, resumed Keeper session, at 12:11 p.m. Toronto time. No newly started 0.4.0 Keeper session was available for this check. The saved tool set includes the Keeper's hire tool, the raven tool and the plan revision fields shipped in 0.4.0.

| Component | UTF-8 bytes |
| --- | ---: |
| Assembled system prompt | 49281 |
| All tool declarations | 136413 |
| Tavern and journal declarations (included above) | 62364 |
| First user message text | 16087 |
| Total, excluding transport framing | 201781 |

`node scripts/assembled-turn.ts <session.jsonl> 2026-12-04T16:26:05Z` reads Pi's saved session without modifying it. It follows the turn's ancestry, using the latest compaction snapshot on that branch and any later system changes. Tool bytes are compact JSON for the saved declarations, including names, descriptions and schemas. User bytes are text only. This measures the recorded surface, not provider-specific serialization, previous conversation messages or token usage.

The system prompt and all-tool figures include the rest of the host. Only the Tavern and journal tool subtotal is directly comparable with the Tavern tool budget. Phase 3 can measure the first turn of a new 0.5.0 Keeper with the same script.
