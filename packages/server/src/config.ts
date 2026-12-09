import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  timeZone: string;
  apiAuthPassword: string;
  apiAccessToken: string;
  appSecret: string;
  corsOrigin: string;
  syncIntervalMinutes: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT ?? 3000) || 3000;
  const syncRaw = env.SYNC_INTERVAL_MINUTES;
  const syncIntervalMinutes =
    syncRaw !== undefined && syncRaw !== '' ? Math.max(0, Number(syncRaw) || 0) : 60;

  return {
    port,
    host: env.HOST?.trim() || '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR?.trim() || './data'),
    timeZone: env.TZ?.trim() || 'Asia/Taipei',
    apiAuthPassword: env.API_AUTH_PASSWORD ?? '',
    apiAccessToken: env.API_ACCESS_TOKEN?.trim() || '',
    appSecret: env.APP_SECRET?.trim() || '',
    corsOrigin: env.CORS_ORIGIN?.trim() || '*',
    syncIntervalMinutes,
  };
}
