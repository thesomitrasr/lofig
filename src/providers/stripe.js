'use strict';

const STRIPE_API = 'https://api.stripe.com/v1';

// Stripe Issuing adapter. Only provider tokens ever come back into our
// database — cardholder PII we send is the minimum Stripe requires, and card
// numbers stay inside Stripe's PCI environment.
class StripeProvider {
  constructor(apiKey) {
    if (!apiKey) throw new Error('StripeProvider requires STRIPE_API_KEY');
    this.name = 'stripe';
    this.apiKey = apiKey;
  }

  async #request(method, path, params) {
    const res = await fetch(`${STRIPE_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params ? new URLSearchParams(params).toString() : undefined,
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(`Stripe ${path} failed: ${body.error?.message || res.status}`);
    }
    return body;
  }

  async createCustomer({ email, fullName }) {
    const cardholder = await this.#request('POST', '/issuing/cardholders', {
      type: 'individual',
      name: fullName,
      email,
    });
    return { providerCustomerId: cardholder.id };
  }

  async issueCard({ providerCustomerId, cardType }) {
    const card = await this.#request('POST', '/issuing/cards', {
      cardholder: providerCustomerId,
      currency: 'usd',
      type: 'virtual',
      status: 'inactive',
      metadata_card_type: cardType,
    });
    return {
      providerCardId: card.id,
      brand: card.brand?.toLowerCase() || 'visa',
      last4: card.last4,
      expMonth: card.exp_month,
      expYear: card.exp_year,
      status: 'approved',
    };
  }

  async activateCard(providerCardId) {
    await this.#request('POST', `/issuing/cards/${providerCardId}`, { status: 'active' });
    return { status: 'active' };
  }

  async setCardFrozen(providerCardId, frozen) {
    await this.#request('POST', `/issuing/cards/${providerCardId}`, {
      status: frozen ? 'inactive' : 'active',
    });
    return { status: frozen ? 'frozen' : 'active' };
  }

  async authorizePayment({ providerCardId, amountCents, currency, merchant }) {
    // Real Stripe Issuing authorizations arrive over webhooks; this test-mode
    // helper creates one directly so purchases can be exercised end to end.
    const auth = await this.#request('POST', '/test_helpers/issuing/authorizations', {
      card: providerCardId,
      amount: String(amountCents),
      currency: (currency || 'usd').toLowerCase(),
      'merchant_data[name]': merchant || 'Unknown',
    });
    return { approved: auth.approved !== false, reference: auth.id };
  }
}

module.exports = { StripeProvider };
