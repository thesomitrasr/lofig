'use strict';

const express = require('express');
const { getDb } = require('../db');
const { requireAuth } = require('../auth');
const { getProvider, ensureProviderCustomer } = require('../providers');

const router = express.Router();
router.use(requireAuth);

function toCardJson(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    provider: row.provider,
    brand: row.brand,
    last4: row.last4,
    expMonth: row.exp_month,
    expYear: row.exp_year,
    cardType: row.card_type,
    status: row.status,
    createdAt: row.created_at,
  };
}

function loadOwnedCard(req, res) {
  const card = getDb()
    .prepare('SELECT * FROM cards WHERE id = ? AND customer_id = ?')
    .get(Number(req.params.id), req.customer.id);
  if (!card) {
    res.status(404).json({ error: 'Card not found' });
    return null;
  }
  return card;
}

// Apply for a card on one of the customer's accounts. The card is issued by
// the configured provider; we store only the provider's token plus display
// metadata (brand, last4, expiry) — never the PAN or CVV.
router.post('/apply', async (req, res, next) => {
  try {
    const { accountId, cardType = 'debit' } = req.body || {};
    if (!['debit', 'credit'].includes(cardType)) {
      return res.status(400).json({ error: 'cardType must be "debit" or "credit"' });
    }
    const db = getDb();
    const account = db
      .prepare("SELECT * FROM accounts WHERE id = ? AND customer_id = ? AND status = 'active'")
      .get(Number(accountId), req.customer.id);
    if (!account) {
      return res.status(404).json({ error: 'Active account not found' });
    }

    const providerCustomerId = await ensureProviderCustomer(req.customer);
    const provider = getProvider();
    const issued = await provider.issueCard({ providerCustomerId, cardType });

    const result = db
      .prepare(
        `INSERT INTO cards
           (customer_id, account_id, provider, provider_card_id, brand, last4, exp_month, exp_year, card_type, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.customer.id,
        account.id,
        provider.name,
        issued.providerCardId,
        issued.brand,
        issued.last4,
        issued.expMonth,
        issued.expYear,
        cardType,
        issued.status
      );
    const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json({ card: toCardJson(card) });
  } catch (err) {
    next(err);
  }
});

router.get('/', (req, res) => {
  const rows = getDb()
    .prepare('SELECT * FROM cards WHERE customer_id = ? ORDER BY id')
    .all(req.customer.id);
  res.json({ cards: rows.map(toCardJson) });
});

router.post('/:id/activate', async (req, res, next) => {
  try {
    const card = loadOwnedCard(req, res);
    if (!card) return;
    if (card.status !== 'approved') {
      return res.status(422).json({ error: `Cannot activate a card with status "${card.status}"` });
    }
    await getProvider().activateCard(card.provider_card_id);
    getDb().prepare("UPDATE cards SET status = 'active' WHERE id = ?").run(card.id);
    res.json({ card: toCardJson({ ...card, status: 'active' }) });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/freeze', async (req, res, next) => {
  try {
    const card = loadOwnedCard(req, res);
    if (!card) return;
    if (!['active', 'frozen'].includes(card.status)) {
      return res.status(422).json({ error: `Cannot freeze a card with status "${card.status}"` });
    }
    const frozen = req.body?.frozen !== false;
    await getProvider().setCardFrozen(card.provider_card_id, frozen);
    const status = frozen ? 'frozen' : 'active';
    getDb().prepare('UPDATE cards SET status = ? WHERE id = ?').run(status, card.id);
    res.json({ card: toCardJson({ ...card, status }) });
  } catch (err) {
    next(err);
  }
});

// Use the card: authorize with the provider, then settle against the linked
// account balance in our ledger.
router.post('/:id/purchase', async (req, res, next) => {
  try {
    const card = loadOwnedCard(req, res);
    if (!card) return;
    if (card.status !== 'active') {
      return res.status(422).json({ error: `Card is not active (status "${card.status}")` });
    }
    const amountCents = Number(req.body?.amountCents);
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      return res.status(400).json({ error: 'amountCents must be a positive integer' });
    }
    const merchant = (req.body?.merchant || 'Unknown merchant').slice(0, 200);

    const db = getDb();
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(card.account_id);
    if (account.balance_cents < amountCents) {
      return res.status(422).json({ error: 'Insufficient funds' });
    }

    const auth = await getProvider().authorizePayment({
      providerCardId: card.provider_card_id,
      amountCents,
      currency: account.currency,
      merchant,
    });

    if (!auth.approved) {
      db.prepare(
        `INSERT INTO transactions (account_id, card_id, amount_cents, currency, type, merchant, status, provider_ref)
         VALUES (?, ?, ?, ?, 'card_purchase', ?, 'declined', ?)`
      ).run(account.id, card.id, -amountCents, account.currency, merchant, auth.reference || null);
      return res.status(402).json({ error: 'Payment declined by provider', reason: auth.reason });
    }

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
        `INSERT INTO transactions (account_id, card_id, amount_cents, currency, type, merchant, status, provider_ref)
         VALUES (?, ?, ?, ?, 'card_purchase', ?, 'completed', ?)`
      ).run(account.id, card.id, -amountCents, account.currency, merchant, auth.reference || null);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updated = db.prepare('SELECT balance_cents FROM accounts WHERE id = ?').get(account.id);
    res.json({
      ok: true,
      providerRef: auth.reference,
      accountBalanceCents: updated.balance_cents,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
