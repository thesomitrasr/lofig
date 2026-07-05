'use strict';

process.env.DB_PATH = ':memory:';
process.env.CARD_PROVIDER = 'mock';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { closeDb } = require('../src/db');

let server;
let baseUrl;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
});

async function api(method, path, { token, body } = {}) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

const ALICE = {
  email: 'alice@example.com',
  password: 'correct-horse-battery',
  fullName: 'Alice Example',
};

test('register: rejects invalid input', async () => {
  assert.equal((await api('POST', '/api/auth/register', { body: { email: 'bad' } })).status, 400);
  assert.equal(
    (await api('POST', '/api/auth/register', { body: { ...ALICE, password: 'short' } })).status,
    400
  );
});

test('register: creates a customer and returns a session token', async () => {
  const res = await api('POST', '/api/auth/register', { body: ALICE });
  assert.equal(res.status, 201);
  assert.ok(res.body.token);
  assert.equal(res.body.customer.email, ALICE.email);
});

test('register: rejects duplicate email', async () => {
  const res = await api('POST', '/api/auth/register', { body: ALICE });
  assert.equal(res.status, 409);
});

test('login: wrong password rejected, correct password returns token, /me works', async () => {
  const bad = await api('POST', '/api/auth/login', {
    body: { email: ALICE.email, password: 'wrong-password' },
  });
  assert.equal(bad.status, 401);

  const good = await api('POST', '/api/auth/login', {
    body: { email: ALICE.email, password: ALICE.password },
  });
  assert.equal(good.status, 200);
  assert.ok(good.body.token);

  const me = await api('GET', '/api/auth/me', { token: good.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.customer.email, ALICE.email);
});

test('login: unknown email gets the same 401 as a wrong password', async () => {
  const res = await api('POST', '/api/auth/login', {
    body: { email: 'nobody@example.com', password: 'whatever123' },
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'Invalid email or password');
});

test('login: account locks after repeated failures', async () => {
  const victim = {
    email: 'lockme@example.com',
    password: 'a-strong-password',
    fullName: 'Lock Me',
  };
  await api('POST', '/api/auth/register', { body: victim });
  for (let i = 0; i < 5; i++) {
    await api('POST', '/api/auth/login', {
      body: { email: victim.email, password: 'wrong-password' },
    });
  }
  const locked = await api('POST', '/api/auth/login', {
    body: { email: victim.email, password: victim.password },
  });
  assert.equal(locked.status, 423);
});

test('protected routes reject missing/invalid tokens', async () => {
  assert.equal((await api('GET', '/api/accounts')).status, 401);
  assert.equal((await api('GET', '/api/accounts', { token: 'garbage' })).status, 401);
});

test('full banking flow: account setup, card application, activation, purchase', async () => {
  const login = await api('POST', '/api/auth/login', {
    body: { email: ALICE.email, password: ALICE.password },
  });
  const token = login.body.token;

  // Open an account and fund it.
  const acct = await api('POST', '/api/accounts', { token, body: { type: 'checking' } });
  assert.equal(acct.status, 201);
  const accountId = acct.body.account.id;

  const dep = await api('POST', `/api/accounts/${accountId}/deposit`, {
    token,
    body: { amountCents: 100000 },
  });
  assert.equal(dep.status, 200);
  assert.equal(dep.body.account.balanceCents, 100000);

  // Apply for a card — provider issues it, we store metadata + token only.
  const applied = await api('POST', '/api/cards/apply', {
    token,
    body: { accountId, cardType: 'debit' },
  });
  assert.equal(applied.status, 201);
  assert.equal(applied.body.card.status, 'approved');
  assert.equal(applied.body.card.provider, 'mock');
  assert.match(applied.body.card.last4, /^\d{4}$/);
  assert.equal(JSON.stringify(applied.body).includes('provider_card_id'), false);
  const cardId = applied.body.card.id;

  // Card can't be used before activation.
  const early = await api('POST', `/api/cards/${cardId}/purchase`, {
    token,
    body: { amountCents: 500 },
  });
  assert.equal(early.status, 422);

  const activated = await api('POST', `/api/cards/${cardId}/activate`, { token });
  assert.equal(activated.status, 200);
  assert.equal(activated.body.card.status, 'active');

  // Successful purchase debits the account.
  const buy = await api('POST', `/api/cards/${cardId}/purchase`, {
    token,
    body: { amountCents: 2500, merchant: 'Coffee Shop' },
  });
  assert.equal(buy.status, 200);
  assert.equal(buy.body.accountBalanceCents, 97500);
  assert.ok(buy.body.providerRef);

  // Provider decline is surfaced and does not touch the balance.
  const declined = await api('POST', `/api/cards/${cardId}/purchase`, {
    token,
    body: { amountCents: 66666, merchant: 'Sketchy Store' },
  });
  assert.equal(declined.status, 402);

  // Overspend is rejected.
  const broke = await api('POST', `/api/cards/${cardId}/purchase`, {
    token,
    body: { amountCents: 10000000 },
  });
  assert.equal(broke.status, 422);

  // Frozen card cannot purchase; unfreezing restores it.
  const frozen = await api('POST', `/api/cards/${cardId}/freeze`, { token });
  assert.equal(frozen.body.card.status, 'frozen');
  const whileFrozen = await api('POST', `/api/cards/${cardId}/purchase`, {
    token,
    body: { amountCents: 100 },
  });
  assert.equal(whileFrozen.status, 422);
  const thawed = await api('POST', `/api/cards/${cardId}/freeze`, {
    token,
    body: { frozen: false },
  });
  assert.equal(thawed.body.card.status, 'active');

  // Transaction history reflects the ledger.
  const txns = await api('GET', `/api/accounts/${accountId}/transactions`, { token });
  assert.equal(txns.status, 200);
  const types = txns.body.transactions.map((t) => `${t.type}:${t.status}`);
  assert.ok(types.includes('deposit:completed'));
  assert.ok(types.includes('card_purchase:completed'));
  assert.ok(types.includes('card_purchase:declined'));
});

test('customers cannot see or use each other\'s accounts and cards', async () => {
  const bob = await api('POST', '/api/auth/register', {
    body: { email: 'bob@example.com', password: 'another-strong-pw', fullName: 'Bob Other' },
  });
  const bobToken = bob.body.token;

  const aliceLogin = await api('POST', '/api/auth/login', {
    body: { email: ALICE.email, password: ALICE.password },
  });
  const aliceAccounts = await api('GET', '/api/accounts', { token: aliceLogin.body.token });
  const aliceAccountId = aliceAccounts.body.accounts[0].id;
  const aliceCards = await api('GET', '/api/cards', { token: aliceLogin.body.token });
  const aliceCardId = aliceCards.body.cards[0].id;

  assert.equal((await api('GET', `/api/accounts/${aliceAccountId}`, { token: bobToken })).status, 404);
  assert.equal(
    (await api('POST', `/api/cards/${aliceCardId}/purchase`, { token: bobToken, body: { amountCents: 100 } }))
      .status,
    404
  );
  assert.equal(
    (await api('POST', '/api/cards/apply', { token: bobToken, body: { accountId: aliceAccountId } })).status,
    404
  );
});

test('logout invalidates the session token', async () => {
  const login = await api('POST', '/api/auth/login', {
    body: { email: ALICE.email, password: ALICE.password },
  });
  const token = login.body.token;
  assert.equal((await api('POST', '/api/auth/logout', { token })).status, 200);
  assert.equal((await api('GET', '/api/auth/me', { token })).status, 401);
});
