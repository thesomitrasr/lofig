'use strict';

const express = require('express');
const { getDb } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

function toAccountJson(row) {
  return {
    id: row.id,
    type: row.type,
    currency: row.currency,
    balanceCents: row.balance_cents,
    status: row.status,
    createdAt: row.created_at,
  };
}

router.post('/', (req, res) => {
  const { type = 'checking', currency = 'USD' } = req.body || {};
  if (!['checking', 'savings'].includes(type)) {
    return res.status(400).json({ error: 'Account type must be "checking" or "savings"' });
  }
  const db = getDb();
  const result = db
    .prepare('INSERT INTO accounts (customer_id, type, currency) VALUES (?, ?, ?)')
    .run(req.customer.id, type, currency.toUpperCase());
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ account: toAccountJson(account) });
});

router.get('/', (req, res) => {
  const rows = getDb()
    .prepare('SELECT * FROM accounts WHERE customer_id = ? ORDER BY id')
    .all(req.customer.id);
  res.json({ accounts: rows.map(toAccountJson) });
});

function loadOwnedAccount(req, res) {
  const account = getDb()
    .prepare('SELECT * FROM accounts WHERE id = ? AND customer_id = ?')
    .get(Number(req.params.id), req.customer.id);
  if (!account) {
    res.status(404).json({ error: 'Account not found' });
    return null;
  }
  return account;
}

router.get('/:id', (req, res) => {
  const account = loadOwnedAccount(req, res);
  if (!account) return;
  res.json({ account: toAccountJson(account) });
});

router.get('/:id/transactions', (req, res) => {
  const account = loadOwnedAccount(req, res);
  if (!account) return;
  const rows = getDb()
    .prepare('SELECT * FROM transactions WHERE account_id = ? ORDER BY id DESC LIMIT 100')
    .all(account.id);
  res.json({
    transactions: rows.map((t) => ({
      id: t.id,
      cardId: t.card_id,
      amountCents: t.amount_cents,
      currency: t.currency,
      type: t.type,
      merchant: t.merchant,
      status: t.status,
      createdAt: t.created_at,
    })),
  });
});

function parseAmount(req, res) {
  const amountCents = Number(req.body?.amountCents);
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    res.status(400).json({ error: 'amountCents must be a positive integer' });
    return null;
  }
  return amountCents;
}

router.post('/:id/deposit', (req, res) => {
  const account = loadOwnedAccount(req, res);
  if (!account) return;
  const amountCents = parseAmount(req, res);
  if (amountCents === null) return;

  const db = getDb();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?').run(
      amountCents,
      account.id
    );
    db.prepare(
      "INSERT INTO transactions (account_id, amount_cents, currency, type) VALUES (?, ?, ?, 'deposit')"
    ).run(account.id, amountCents, account.currency);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(account.id);
  res.json({ account: toAccountJson(updated) });
});

router.post('/:id/withdraw', (req, res) => {
  const account = loadOwnedAccount(req, res);
  if (!account) return;
  const amountCents = parseAmount(req, res);
  if (amountCents === null) return;

  const db = getDb();
  db.exec('BEGIN');
  try {
    const result = db
      .prepare(
        'UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ? AND balance_cents >= ?'
      )
      .run(amountCents, account.id, amountCents);
    if (result.changes === 0) {
      db.exec('ROLLBACK');
      return res.status(422).json({ error: 'Insufficient funds' });
    }
    db.prepare(
      "INSERT INTO transactions (account_id, amount_cents, currency, type) VALUES (?, ?, ?, 'withdrawal')"
    ).run(account.id, -amountCents, account.currency);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(account.id);
  res.json({ account: toAccountJson(updated) });
});

module.exports = router;
