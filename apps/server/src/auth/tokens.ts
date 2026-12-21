import { SignJWT, jwtVerify } from 'jose';
import { roleSchema } from '@krikbuzz/shared';

export type Role = 'fan' | 'admin';
export interface TokenClaims {
  id: string;
  role: Role;
}

export interface TokenService {
  sign(claims: TokenClaims): Promise<string>;
  // Returns null for anything wrong: bad signature, wrong algorithm, expired, missing claims.
  verify(token: string): Promise<TokenClaims | null>;
}

export function createTokenService(secret: string, expiresDays: number): TokenService {
  const key = new TextEncoder().encode(secret);
  return {
    sign: ({ id, role }) =>
      new SignJWT({ role })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(id)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000 + expiresDays * 86400))
        .sign(key),

    async verify(token) {
      try {
        // Pinning the algorithm rejects "none" and any other algorithm an attacker picks.
        const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'], requiredClaims: ['sub', 'exp', 'iat'] });
        const role = roleSchema.safeParse(payload.role);
        if (!role.success || typeof payload.sub !== 'string') return null;
        return { id: payload.sub, role: role.data };
      } catch {
        return null;
      }
    },
  };
}
