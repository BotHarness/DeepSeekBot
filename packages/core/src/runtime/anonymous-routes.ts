interface AnonymousRoute {
  methods: readonly string[];
  pathname: string;
  children?: true;
  upgrade?: true;
}

interface HostRequest {
  method?: string | undefined;
  url: URL;
  transport: 'http' | 'upgrade';
}

const DEVICE = '/botharness-device';
const EXTENSION = '/botharness-browser';

export const ANONYMOUS_ROUTES = {
  phone: [
    { methods: ['GET'], pathname: `${DEVICE}/channel` },
    { methods: ['GET'], pathname: `${DEVICE}/channel`, upgrade: true },
    { methods: ['GET'], pathname: `${DEVICE}/api/remote.mux`, upgrade: true },
    { methods: ['GET'], pathname: `${DEVICE}/api/computer/webrtc/signaling`, upgrade: true },
    { methods: ['GET'], pathname: `${DEVICE}/api/browser/webrtc/signaling`, upgrade: true },
    { methods: ['POST', 'OPTIONS'], pathname: `${DEVICE}/pair` },
    { methods: ['POST', 'OPTIONS'], pathname: `${DEVICE}/unpair` },
    { methods: ['POST', 'OPTIONS'], pathname: `${DEVICE}/stream-ticket` },
    { methods: ['POST'], pathname: `${DEVICE}/devices/remove` },
    { methods: ['POST'], pathname: `${DEVICE}/connect/offer` },
    { methods: ['POST'], pathname: `${DEVICE}/feed-read` },
    { methods: ['POST'], pathname: `${DEVICE}/bots/v1/handshake` },
    { methods: ['POST'], pathname: `${DEVICE}/bots/v1/request` },
    { methods: ['GET'], pathname: `${DEVICE}/activity` },
    { methods: ['POST'], pathname: `${DEVICE}/activity/prepare` },
    { methods: ['POST'], pathname: `${DEVICE}/activity/register` },
    { methods: ['POST'], pathname: `${DEVICE}/activity/status` },
    { methods: ['POST'], pathname: `${DEVICE}/activity/stop` },
    { methods: ['GET'], pathname: `${DEVICE}/push` },
    { methods: ['POST'], pathname: `${DEVICE}/push/preferences` },
    { methods: ['POST'], pathname: `${DEVICE}/push/quiet` },
    { methods: ['POST'], pathname: `${DEVICE}/push/register` },
    { methods: ['POST'], pathname: `${DEVICE}/push/test` },
    { methods: ['POST'], pathname: `${DEVICE}/push/unregister` },
    { methods: ['GET', 'POST'], pathname: `${DEVICE}/team`, children: true },
    { methods: ['GET', 'POST', 'OPTIONS'], pathname: `${DEVICE}/api`, children: true },
  ],
  signIn: [
    { methods: ['GET'], pathname: '/botharness/connectors/oauth/callback' },
    { methods: ['GET'], pathname: `${DEVICE}/connectors/oauth/callback` },
  ],
  extension: ['pair', 'share', 'poll', 'result', 'return']
    .map((action): AnonymousRoute => ({
      methods: ['POST', 'OPTIONS'],
      pathname: `${EXTENSION}/extension/${action}`,
    }))
    .concat(
      ['pair', 'poll', 'result', 'forget'].map((action) => ({
        methods: ['POST', 'OPTIONS'],
        pathname: `${EXTENSION}/profile/${action}`,
      })),
    ),
} satisfies Record<string, readonly AnonymousRoute[]>;

const AMBIGUOUS_PATH = /\/\/|\\|%(?:2e|2f|5c)/iu;

function matches(route: AnonymousRoute, request: HostRequest): boolean {
  const { pathname } = request.url;
  return (
    (request.transport === 'upgrade') === (route.upgrade === true) &&
    route.methods.includes(request.method ?? '') &&
    (pathname === route.pathname ||
      (route.children === true && pathname.startsWith(`${route.pathname}/`))) &&
    !AMBIGUOUS_PATH.test(pathname)
  );
}

export function admitAnonymousRoutes(
  ctx: { on(...args: never[]): unknown },
  group: keyof typeof ANONYMOUS_ROUTES,
): void {
  const routes: readonly AnonymousRoute[] = ANONYMOUS_ROUTES[group];
  const admit = (request: HostRequest, policy: string): { kind: 'allow' } | undefined =>
    policy === 'anonymous' && routes.some((route) => matches(route, request))
      ? { kind: 'allow' }
      : undefined;
  Reflect.apply(ctx.on, ctx, ['webserver/authorize', admit, { prepend: true }]);
}
