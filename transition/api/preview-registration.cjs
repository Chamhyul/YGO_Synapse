'use strict';

const productionRegistration = 'https://ygo-synapse.web.app/api/v2/registration';

async function readProductionRegistration(authorization, appCheck, fetchImpl = fetch) {
  try {
    // 운영 가입 여부만 조회한다.
    const response = await fetchImpl(productionRegistration, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: authorization,
        'X-Firebase-AppCheck': appCheck,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('REGISTRATION_LOOKUP_FAILED');
    }
    const { success, registered } = await response.json();
    if (success !== true || typeof registered !== 'boolean') throw Error('INVALID_REGISTRATION_RESPONSE');
    return registered;
  } catch (_) {
    throw Object.assign(Error('PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE'), { status: 503 });
  }
}

module.exports = { readProductionRegistration };
