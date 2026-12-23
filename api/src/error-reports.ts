import * as Sentry from '@sentry/node';

/** Reports errors to Sentry when a DSN is set. Sends no request bodies, headers or addresses. */
export function createErrorReporter(env: NodeJS.ProcessEnv): ((err: unknown, route: string) => void) | undefined {
  if (!env.SENTRY_DSN) return undefined;
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? 'production',
    release: env.SENTRY_RELEASE,
    // The routes report their own errors; no request data goes along.
    defaultIntegrations: false,
    integrations: [Sentry.linkedErrorsIntegration(), Sentry.contextLinesIntegration(), Sentry.nodeContextIntegration()],
  });
  return (err, route) => {
    Sentry.captureException(err, { tags: { route } });
  };
}
