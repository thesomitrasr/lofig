'use strict';

// Marqeta adapter. Same interface as the other providers so the app can
// switch providers via configuration without touching business logic.
class MarqetaProvider {
  constructor({ baseUrl, appToken, adminToken }) {
    if (!appToken || !adminToken) {
      throw new Error('MarqetaProvider requires MARQETA_APP_TOKEN and MARQETA_ADMIN_TOKEN');
    }
    this.name = 'marqeta';
    this.baseUrl = baseUrl || 'https://sandbox-api.marqeta.com/v3';
    this.authHeader = 'Basic ' + Buffer.from(`${appToken}:${adminToken}`).toString('base64');
  }

  async #request(method, path, body) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(`Marqeta ${path} failed: ${json.error_message || res.status}`);
    }
    return json;
  }

  async createCustomer({ email, fullName }) {
    const [firstName, ...rest] = fullName.split(' ');
    const user = await this.#request('POST', '/users', {
      first_name: firstName,
      last_name: rest.join(' ') || firstName,
      email,
    });
    return { providerCustomerId: user.token };
  }

  async issueCard({ providerCustomerId, cardType }) {
    const card = await this.#request('POST', '/cards', {
      user_token: providerCustomerId,
      card_product_token: process.env.MARQETA_CARD_PRODUCT_TOKEN,
      metadata: { card_type: cardType },
    });
    return {
      providerCardId: card.token,
      brand: 'mastercard',
      last4: card.last_four,
      expMonth: Number(card.expiration.slice(0, 2)),
      expYear: 2000 + Number(card.expiration.slice(2, 4)),
      status: 'approved',
    };
  }

  async activateCard(providerCardId) {
    await this.#request('POST', '/cardtransitions', {
      card_token: providerCardId,
      state: 'ACTIVE',
      channel: 'API',
    });
    return { status: 'active' };
  }

  async setCardFrozen(providerCardId, frozen) {
    await this.#request('POST', '/cardtransitions', {
      card_token: providerCardId,
      state: frozen ? 'SUSPENDED' : 'ACTIVE',
      channel: 'API',
    });
    return { status: frozen ? 'frozen' : 'active' };
  }

  async authorizePayment({ providerCardId, amountCents, merchant }) {
    // Marqeta's sandbox simulator; real authorizations come through JIT
    // funding webhooks.
    const result = await this.#request('POST', '/simulate/authorization', {
      card_token: providerCardId,
      amount: amountCents / 100,
      mid: merchant || 'unknown',
    });
    const approved = result.transaction?.state === 'PENDING' || result.transaction?.state === 'COMPLETION';
    return { approved, reference: result.transaction?.token };
  }
}

module.exports = { MarqetaProvider };
