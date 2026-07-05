'use strict';

const { getDb } = require('../db');
const { MockProvider } = require('./mock');
const { StripeProvider } = require('./stripe');
const { MarqetaProvider } = require('./marqeta');

// The active card provider is chosen by configuration. Regardless of which
// provider issues the cards, customers and their card/transaction records
// live in OUR database — the provider only holds the PCI-sensitive card data
// and we keep opaque references to it.
function buildProvider() {
  const name = (process.env.CARD_PROVIDER || 'mock').toLowerCase();
  switch (name) {
    case 'stripe':
      return new StripeProvider(process.env.STRIPE_API_KEY);
    case 'marqeta':
      return new MarqetaProvider({
        baseUrl: process.env.MARQETA_BASE_URL,
        appToken: process.env.MARQETA_APP_TOKEN,
        adminToken: process.env.MARQETA_ADMIN_TOKEN,
      });
    case 'mock':
      return new MockProvider();
    default:
      throw new Error(`Unknown CARD_PROVIDER "${name}" (expected mock, stripe, or marqeta)`);
  }
}

let provider;

function getProvider() {
  if (!provider) provider = buildProvider();
  return provider;
}

// Returns the customer's ID at the active provider, enrolling them on first
// use. The mapping is persisted so a customer is only created once per
// provider even if we switch back and forth.
async function ensureProviderCustomer(customer) {
  const p = getProvider();
  const db = getDb();
  const existing = db
    .prepare('SELECT provider_customer_id FROM provider_customers WHERE customer_id = ? AND provider = ?')
    .get(customer.id, p.name);
  if (existing) return existing.provider_customer_id;

  const { providerCustomerId } = await p.createCustomer({
    email: customer.email,
    fullName: customer.full_name,
  });
  db.prepare(
    'INSERT INTO provider_customers (customer_id, provider, provider_customer_id) VALUES (?, ?, ?)'
  ).run(customer.id, p.name, providerCustomerId);
  return providerCustomerId;
}

// Test-only escape hatch so the suite can reset the cached provider when it
// changes CARD_PROVIDER between cases.
function resetProviderForTests() {
  provider = undefined;
}

module.exports = { getProvider, ensureProviderCustomer, resetProviderForTests };
