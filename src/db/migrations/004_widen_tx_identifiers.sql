-- Migration 004: Widen tx_hash and agent_address to accommodate non-EVM
-- payment identifiers such as ZeroClick request/buyer/agent IDs.

ALTER TABLE transactions
  ALTER COLUMN tx_hash TYPE VARCHAR(128),
  ALTER COLUMN agent_address TYPE VARCHAR(128);
