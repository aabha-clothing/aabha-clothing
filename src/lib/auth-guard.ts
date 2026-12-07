import crypto from 'crypto';
import { verifyJwt } from './jwt';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function getCookieValue(cookieHeader: string, name: string): string | null {
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

/**
 * Validates whether an incoming HTTP request is authenticated with valid admin credentials.
 * Checks:
 * 1. Authorization: Bearer <verified admin JWT>
 * 2. x-admin-pin: Matching configured environment password or hash
 * 3. aabha_admin_jwt cookie containing a verified admin JWT
 */
export function isAuthorizedAdmin(request: Request): boolean {
  try {
    // 1. Check Bearer JWT token in Authorization header
    const authHeader = request.headers.get('Authorization') || request.headers.get('authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7).trim();
      const payload = verifyJwt(token);
      if (payload && payload.role === 'admin') {
        return true;
      }
    }

    // 2. Check x-admin-pin header against configured environment PIN / password or hash
    const pinHeader = request.headers.get('x-admin-pin')?.trim();
    const configuredPin = process.env.ADMIN_PIN?.trim();
    const configuredPinHash = process.env.ADMIN_PIN_HASH?.trim().toLowerCase();
    const configuredPassword = process.env.ADMIN_PASSWORD?.trim();
    const configuredPasswordHash = process.env.ADMIN_PASSWORD_HASH?.trim().toLowerCase();

    if (pinHeader) {
      const pinHash = crypto.createHash('sha256').update(pinHeader).digest('hex');
      if (
        (configuredPin && safeEqual(pinHeader, configuredPin)) ||
        (configuredPinHash && safeEqual(pinHash, configuredPinHash)) ||
        (configuredPassword && safeEqual(pinHeader, configuredPassword)) ||
        (configuredPasswordHash && safeEqual(pinHash, configuredPasswordHash))
      ) {
        return true;
      }
    }

    // 3. Verify JWT if stored in aabha_admin_jwt cookie
    const cookieHeader = request.headers.get('cookie') || '';
    const cookieToken = getCookieValue(cookieHeader, 'aabha_admin_jwt');
    if (cookieToken) {
      const payload = verifyJwt(cookieToken);
      if (payload && payload.role === 'admin') {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}
