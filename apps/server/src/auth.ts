import { createHmac, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { BusinessError } from '@twiggy/contracts';
import { type CommerceContext, type Principal, verifySession, verifyToken } from '@twiggy/commerce';
import type { Config } from './config.ts';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: Principal;
      /** Present only when a browser session, not a bearer token, authenticated the request. */
      sessionId?: string;
    }
  }
}

// OWASP's recommended Argon2id minimum. The library defaults to Argon2id.
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export const hashPassword = (password: string) => hash(password, ARGON);
let decoy: Promise<string> | undefined;

/** Does the same work for unknown emails, so timing does not reveal accounts. */
export async function checkPassword(stored: string | null, password: string): Promise<boolean> {
  decoy ??= hashPassword('decoy password for timing');
  const matches = await verify(stored ?? (await decoy), password).catch(() => false);
  return stored !== null && matches;
}

const cookieName = (config: Config) => (config.secureCookies ? '__Host-twiggy' : 'twiggy_session');
const cookieOptions = (config: Config): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: config.secureCookies,
  path: '/',
});

export const setSessionCookie = (res: Response, config: Config, token: string, expires: Date) =>
  res.cookie(cookieName(config), token, { ...cookieOptions(config), expires });
export const clearSessionCookie = (res: Response, config: Config) => res.clearCookie(cookieName(config), cookieOptions(config));

export function sessionToken(req: Request, config: Config): string | null {
  const name = `${cookieName(config)}=`;
  const pair = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(name));
  return pair ? decodeURIComponent(pair.slice(name.length)) : null;
}

const bearer = (req: Request): string | null => /^Bearer ([\w.~+/-]{8,300}=*)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;

export const csrfToken = (config: Config, sessionId: string): string =>
  createHmac('sha256', config.APP_SECRET).update(`csrf:${sessionId}`).digest('base64url');

function sameText(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}

const linkMac = (config: Config, linkId: string): string => createHmac('sha256', config.APP_SECRET).update(`group:${linkId}`).digest('base64url');
/** The code in an invitation. The database holds only the ID, so a copy of it cannot open a link. */
export const linkCode = (config: Config, linkId: string): string => `${linkId}.${linkMac(config, linkId)}`;
export function readLinkCode(config: Config, code: unknown): string | null {
  const [, id, mac] = (typeof code === 'string' && /^([0-9a-f-]{36})\.([\w-]{43})$/.exec(code)) || [];
  return id && mac && sameText(mac, linkMac(config, id)) ? id : null;
}

const unauthenticated = () => new BusinessError('UNAUTHENTICATED', 'Sign in, or send a valid bearer token.');

async function bearerPrincipal(ctx: CommerceContext, req: Request): Promise<Principal> {
  const token = bearer(req);
  const found = token && (await verifyToken(ctx, token));
  if (!found) throw unauthenticated();
  return { userId: found.userId };
}

/** For /mcp. Cookies are ignored there, so a web page can never ride on a session. */
export const authenticateBearer =
  (ctx: CommerceContext): RequestHandler =>
  async (req, _res, next) => {
    req.principal = await bearerPrincipal(ctx, req);
    next();
  };

/** For /api. A bearer header, if present, is the only credential considered. */
export const authenticate =
  (ctx: CommerceContext, config: Config): RequestHandler =>
  async (req, _res, next) => {
    if (req.headers.authorization !== undefined) {
      req.principal = await bearerPrincipal(ctx, req);
      return next();
    }
    const cookie = sessionToken(req, config);
    const session = cookie && (await verifySession(ctx, cookie));
    if (!session) throw unauthenticated();
    req.principal = { userId: session.userId };
    req.sessionId = session.sessionId;
    if (!['GET', 'HEAD'].includes(req.method)) {
      const sent = req.headers['x-csrf-token'];
      if (typeof sent !== 'string' || !sameText(sent, csrfToken(config, session.sessionId))) {
        throw new BusinessError('FORBIDDEN', 'This page is out of date. Reload and try again.');
      }
    }
    next();
  };

/** Profile, token and account changes need a person's browser session, never a bearer token. */
export const requireSession: RequestHandler = (req, _res, next) => {
  if (!req.sessionId) throw new BusinessError('FORBIDDEN', 'Change this in the Twiggy app while signed in. A bearer token cannot do it.');
  next();
};

/** Browser writes must come from our own origin, including sign-in and sign-up. */
export const sameOrigin =
  (config: Config): RequestHandler =>
  (req, _res, next) => {
    const { origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    const foreign = (origin !== undefined && origin !== config.publicOrigin) || site === 'cross-site';
    if (foreign && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      throw new BusinessError('FORBIDDEN', 'Requests from other sites are not allowed.');
    }
    next();
  };
