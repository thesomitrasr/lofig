'use strict';

const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'lofig.db');

let db;

function getDb() {
  if (!db) {
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
  }
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT    NOT NULL,
      full_name     TEXT    NOT NULL,
      phone         TEXT,
      address       TEXT,
      failed_logins INTEGER NOT NULL DEFAULT 0,
      locked_until  TEXT,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash  TEXT    PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      expires_at  TEXT    NOT NULL,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      type          TEXT    NOT NULL CHECK (type IN ('checking', 'savings')),
      currency      TEXT    NOT NULL DEFAULT 'USD',
      balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
      status        TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Card records hold only non-sensitive metadata plus the provider's card
    -- token. Full PANs, CVVs, and expiry-linked secrets stay with the
    -- PCI-compliant provider; we never persist them.
    CREATE TABLE IF NOT EXISTS cards (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id      INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      account_id       INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      provider         TEXT    NOT NULL,
      provider_card_id TEXT    NOT NULL,
      brand            TEXT    NOT NULL,
      last4            TEXT    NOT NULL,
      exp_month        INTEGER NOT NULL,
      exp_year         INTEGER NOT NULL,
      card_type        TEXT    NOT NULL CHECK (card_type IN ('debit', 'credit')),
      status           TEXT    NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested', 'approved', 'active', 'frozen', 'cancelled')),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      card_id      INTEGER REFERENCES cards(id) ON DELETE SET NULL,
      amount_cents INTEGER NOT NULL,
      currency     TEXT    NOT NULL DEFAULT 'USD',
      type         TEXT    NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'card_purchase')),
      merchant     TEXT,
      status       TEXT    NOT NULL DEFAULT 'completed'
                   CHECK (status IN ('completed', 'declined')),
      provider_ref TEXT,
      created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Maps our customers to their identifiers at each external provider, so
    -- we can switch or mix providers while our database stays the single
    -- source of truth for customer data.
    CREATE TABLE IF NOT EXISTS provider_customers (
      customer_id          INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      provider             TEXT    NOT NULL,
      provider_customer_id TEXT    NOT NULL,
      created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (customer_id, provider)
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_customer ON sessions(customer_id);
    CREATE INDEX IF NOT EXISTS idx_accounts_customer ON accounts(customer_id);
    CREATE INDEX IF NOT EXISTS idx_cards_customer ON cards(customer_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
  `);
}

function closeDb() {
  if (db) {
    db.close();
    db = undefined;
  }
}

module.exports = { getDb, closeDb, DB_PATH };
