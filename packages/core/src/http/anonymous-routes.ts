interface AnonymousRoute {
  methods: readonly string[];
  path: string;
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
    { methods: ['GET'], path: `${DEVICE}/channel` },
    { methods: ['GET'], path: `${DEVICE}/channel`, upgrade: true },
    { methods: ['GET'], path: `${DEVICE}/api/remote.mux`, upgrade: true },
    { methods: ['GET'], path: `${DEVICE}/api/computer/webrtc/signaling`, upgrade: true },
    { methods: ['GET'], path: `${DEVICE}/api/browser/webrtc/signaling`, upgrade: true },
    { methods: ['POST', 'OPTIONS'], path: `${DEVICE}/pair` },
    { methods: ['POST', 'OPTIONS'], path: `${DEVICE}/unpair` },
    { methods: ['POST', 'OPTIONS'], path: `${DEVICE}/stream-ticket` },
    { methods: ['POST'], path: `${DEVICE}/devices/remove` },
    { methods: ['POST'], path: `${DEVICE}/connect/offer` },
    { methods: ['POST'], path: `${DEVICE}/feed-read` },
    { methods: ['POST'], path: `${DEVICE}/bots/v1/handshake` },
    { methods: ['POST'], path: `${DEVICE}/bots/v1/request` },
    { methods: ['GET'], path: `${DEVICE}/activity` },
    { methods: ['POST'], path: `${DEVICE}/activity/prepare` },
    { methods: ['POST'], path: `${DEVICE}/activity/register` },
    { methods: ['POST'], path: `${DEVICE}/activity/status` },
    { methods: ['POST'], path: `${DEVICE}/activity/stop` },
    { methods: ['GET'], path: `${DEVICE}/push` },
    { methods: ['POST'], path: `${DEVICE}/push/preferences` },
    { methods: ['POST'], path: `${DEVICE}/push/quiet` },
    { methods: ['POST'], path: `${DEVICE}/push/register` },
    { methods: ['POST'], path: `${DEVICE}/push/test` },
    { methods: ['POST'], path: `${DEVICE}/push/unregister` },
    { methods: ['GET', 'POST'], path: `${DEVICE}/team`, children: true },
    { methods: ['GET', 'POST', 'OPTIONS'], path: `${DEVICE}/api`, children: true },
  ],
  signIn: [
    { methods: ['GET'], path: '/botharness/connectors/oauth/callback' },
    { methods: ['GET'], path: `${DEVICE}/connectors/oauth/callback` },
  ],
  extension: ['pair', 'share', 'poll', 'result', 'return']
    .map((action): AnonymousRoute => ({
      methods: ['POST', 'OPTIONS'],
      path: `${EXTENSION}/extension/${action}`,
    }))
    .concat(
      ['pair', 'poll', 'result', 'forget'].map((action) => ({
        methods: ['POST', 'OPTIONS'],
        path: `${EXTENSION}/profile/${action}`,
      })),
    ),
} satisfies Record<string, readonly AnonymousRoute[]>;

const AMBIGUOUS_PATH = /\/\/|\\|%(?:2e|2f|5c)/iu;

function matches(route: AnonymousRoute, request: HostRequest): boolean {
  const { pathname } = request.url;
  return (
    (request.transport === 'upgrade') === (route.upgrade === true) &&
    route.methods.includes(request.method ?? '') &&
    (pathname === route.path ||
      (route.children === true && pathname.startsWith(`${route.path}/`))) &&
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
