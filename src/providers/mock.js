'use strict';

const crypto = require('node:crypto');

// In-process provider used for development and tests. It mimics the shape of
// a real issuing provider (Stripe Issuing, Marqeta, ...) so the rest of the
// app exercises the same code paths it would in production.
class MockProvider {
  constructor() {
    this.name = 'mock';
  }

  async createCustomer({ email, fullName }) {
    void email;
    void fullName;
    return { providerCustomerId: `mock_cus_${crypto.randomUUID()}` };
  }

  async issueCard({ providerCustomerId, cardType }) {
    void providerCustomerId;
    void cardType;
    const now = new Date();
    return {
      providerCardId: `mock_card_${crypto.randomUUID()}`,
      brand: 'visa',
      last4: String(crypto.randomInt(0, 10000)).padStart(4, '0'),
      expMonth: now.getMonth() + 1,
      expYear: now.getFullYear() + 4,
      status: 'approved',
    };
  }

  async activateCard(providerCardId) {
    void providerCardId;
    return { status: 'active' };
  }

  async setCardFrozen(providerCardId, frozen) {
    void providerCardId;
    return { status: frozen ? 'frozen' : 'active' };
  }

  async authorizePayment({ providerCardId, amountCents, currency, merchant }) {
    void providerCardId;
    void currency;
    void merchant;
    // Simulate a network decline for a reserved amount so decline handling
    // can be tested end to end.
    if (amountCents === 66666) {
      return { approved: false, reference: `mock_auth_${crypto.randomUUID()}`, reason: 'do_not_honor' };
    }
    return { approved: true, reference: `mock_auth_${crypto.randomUUID()}` };
  }
}

module.exports = { MockProvider };
