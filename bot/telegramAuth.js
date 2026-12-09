const crypto = require('crypto');

function verifyTelegramInitData(initData, botToken) {
  if (!initData || !botToken) return { valid: false, reason: 'missing_data' };

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { valid: false, reason: 'missing_hash' };

  params.delete('hash');
  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const expectedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  if (expectedHash !== hash) {
    return { valid: false, reason: 'invalid_signature' };
  }

  let user = null;
  try {
    const userRaw = params.get('user');
    if (userRaw) user = JSON.parse(userRaw);
  } catch {
    user = null;
  }

  return { valid: true, user };
}

module.exports = { verifyTelegramInitData };
