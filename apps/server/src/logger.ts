import pino, { type Logger } from 'pino';

export type { Logger };

export const createLogger = (level: string): Logger =>
  pino({
    level,
    base: undefined,
    redact: {
      paths: [
        'req.headers.authorization', 'req.headers.cookie', '*.password', '*.token', '*.confirmation_id',
        '*.email', '*.address', 'token', 'password', 'confirmation_id',
      ],
      censor: '[redacted]',
    },
  });
