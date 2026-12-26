import { Router } from 'express';
import { BusinessError, CreateTokenRequest, EvalTokenRequest, GuestRequest, KeepGuestRequest, LoginRequest, ProfileUpdate, SignupRequest } from '@twiggy/contracts';
import {
  type CommerceContext, type Principal, createEvalToken, createGuest, createSession, createUser, endSession, findCredentials, getProfile,
  keepGuest,
  issuePersonalToken, listTokens, revokeToken, updateProfile, verifySession, viewCart,
} from '@twiggy/commerce';
import {
  authenticate, checkPassword, clearSessionCookie, csrfToken, hashPassword, requireSession, sessionToken, setSessionCookie,
} from '../auth.ts';
import type { Config } from '../config.ts';
import { limiter, parseBody, parseId } from '../http.ts';

export function accountRoutes(ctx: CommerceContext, config: Config): Router {
  const router = Router();
  const auth = authenticate(ctx, config);
  const attempts = limiter(config.NODE_ENV === 'test' ? 1000 : 15);

  const signedIn = async (principal: Principal) => {
    const session = await createSession(ctx, principal);
    const found = await verifySession(ctx, session.token);
    return { session, body: { profile: await getProfile(ctx, principal), csrf_token: csrfToken(config, found!.sessionId) } };
  };

  router.post('/auth/signup', attempts, async (req, res) => {
    const input = parseBody(SignupRequest, req.body);
    const principal = await createUser(ctx, input, await hashPassword(input.password));
    const { session, body } = await signedIn(principal);
    setSessionCookie(res, config, session.token, session.expiresAt);
    res.status(201).json(body);
  });

  router.post('/auth/guest', limiter(60), async (req, res) => {
    const { session, body } = await signedIn(await createGuest(ctx, parseBody(GuestRequest, req.body)));
    setSessionCookie(res, config, session.token, session.expiresAt);
    res.status(201).json(body);
  });

  router.post('/auth/keep', attempts, auth, requireSession, async (req, res) => {
    const input = parseBody(KeepGuestRequest, req.body);
    await keepGuest(ctx, req.principal!, input, await hashPassword(input.password));
    res.json({ profile: await getProfile(ctx, req.principal!) });
  });

  router.post('/auth/login', attempts, async (req, res) => {
    const input = parseBody(LoginRequest, req.body);
    const account = await findCredentials(ctx, input.email);
    const valid = await checkPassword(account?.passwordHash ?? null, input.password);
    if (!account || !valid) throw new BusinessError('BAD_CREDENTIALS', 'That email and password do not match.');
    const { session, body } = await signedIn({ userId: account.userId });
    setSessionCookie(res, config, session.token, session.expiresAt);
    res.json(body);
  });

  router.post('/auth/logout', auth, requireSession, async (req, res) => {
    await endSession(ctx, sessionToken(req, config)!);
    clearSessionCookie(res, config);
    res.status(204).end();
  });

  router.get('/me', auth, async (req, res) => {
    res.json({
      profile: await getProfile(ctx, req.principal!),
      ...(req.sessionId ? { csrf_token: csrfToken(config, req.sessionId) } : {}),
    });
  });

  router.patch('/profile', auth, requireSession, async (req, res) => {
    const profile = await updateProfile(ctx, req.principal!, parseBody(ProfileUpdate, req.body));
    // The cart comes back revalidated, so the screen can show any new blockers at once.
    res.json({ profile, cart: await viewCart(ctx, req.principal!) });
  });

  router.get('/tokens', auth, requireSession, async (req, res) => {
    res.json({ tokens: await listTokens(ctx, req.principal!) });
  });
  router.post('/tokens', auth, requireSession, async (req, res) => {
    const input = parseBody(CreateTokenRequest, req.body);
    const issued = await issuePersonalToken(ctx, req.principal!, input.label, input.expires_in_days);
    res.status(201).json({ id: issued.id, token: issued.token, expires_at: issued.expiresAt.toISOString() });
  });
  router.delete('/tokens/:id', auth, requireSession, async (req, res) => {
    await revokeToken(ctx, req.principal!, parseId(req.params.id));
    res.status(204).end();
  });

  // Public by contract: the challenge grader calls this without credentials.
  router.post('/eval/token', limiter(300), async (req, res) => {
    res.json(await createEvalToken(ctx, parseBody(EvalTokenRequest, req.body)));
  });
  return router;
}
