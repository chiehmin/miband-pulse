import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildTrends,
  DEFAULT_USER_PROFILE,
  type HeartRateSample,
  type MiHttpRequest,
  type MiHttpResponse,
  type MiHttpTransport,
  type PulseDataReader,
  shiftIsoDate,
  type StoredSleepRow,
  type StoredWorkoutRow,
  type StressSample,
  type SpO2Sample,
} from '../index.js';
import { findMissingRhrDateSpans } from '../analytics/dashboardHelpers.js';
import { InMemoryAuthChallengeStore } from '../miclient/auth/challengeStore.js';
import { SimpleCookieJar } from '../miclient/auth/cookieJar.js';
import { loginWithPassword, sendEmailOtp, verifyEmailOtp } from '../miclient/auth.js';
import { parseStepsRecords } from '../miclient/parsers.js';
import { mergeSleepRowInMemory } from '../storage/sqlCodec.js';
import { isScheduledSyncDue } from '../sync/policy.js';

describe('ToT audit regressions — Core auth, cookies, sync policy, parsers, codec & analytics', () => {
  it('P1-3: domain-level Max-Age=0 sweeps host-only subdomain auth cookies while host-only EXPIRED preserves parent domain', () => {
    const jar = new SimpleCookieJar();
    // Simulate a legacy host-only auth cookie on account.xiaomi.com
    jar.ingestSetCookies(['ick=stale_host_only; Path=/'], 'account.xiaomi.com');
    expect(jar.headerForHost('account.xiaomi.com')).toContain('ick=stale_host_only');

    // Domain-scoped Max-Age=0 on .xiaomi.com must sweep the host-only subdomain cookie too
    jar.ingestSetCookies(['ick=; Domain=.xiaomi.com; Max-Age=0; Path=/'], 'account.xiaomi.com');
    expect(jar.find('ick')).toBeUndefined();
    expect(jar.headerForHost('account.xiaomi.com')).toBe('');

    // Conversely, a host-only EXPIRED cleanup on account.xiaomi.com must NOT wipe a valid .xiaomi.com cookie
    jar.ingestSetCookies(['passToken=valid_parent; Domain=.xiaomi.com; Path=/'], 'account.xiaomi.com');
    jar.ingestSetCookies(['passToken=EXPIRED; Path=/'], 'account.xiaomi.com');
    expect(jar.find('passToken')).toBe('valid_parent');
  });

  it('P0-3: InMemoryAuthChallengeStore caps pending challenges per owner without evicting other users', () => {
    const store = new InMemoryAuthChallengeStore({ maxEntries: 100, maxPerOwner: 4 });
    const noopTransport: MiHttpTransport = {
      async request() {
        return { status: 200, ok: true, headers: {}, setCookies: [], text: '' };
      },
    };
    const mkEntry = (ownerId: string, createdAt: number) => ({
      ownerId,
      createdAt,
      email: `${ownerId}@example.com`,
      passwordHash: 'hash',
      deviceId: 'dev',
      jar: new SimpleCookieJar(),
      transport: noopTransport,
      meta: { sign: 's', qs: 'q', callback: 'cb' },
    });

    const victimId = 'chal-victim';
    store.set(victimId, mkEntry('user_victim', Date.now()));
    const floodIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = `chal-flood-${i}`;
      store.set(id, mkEntry('user_flood', Date.now() + i * 10));
      floodIds.push(id);
    }

    // Victim's challenge is completely untouched
    expect(store.get(victimId)).toBeDefined();
    // Flooder retains only their 4 newest challenges (oldest 2 evicted)
    expect(store.get(floodIds[0])).toBeUndefined();
    expect(store.get(floodIds[1])).toBeUndefined();
    expect(store.get(floodIds[2])).toBeDefined();
    expect(store.get(floodIds[5])).toBeDefined();
    expect(store.size).toBe(5);
  });

  it('P1-1: dual-channel OTP fallback does not send Channel 1 ick on Channel 2 and defers captcha fetch until all channels fail', async () => {
    const recordedRequests: Array<{ url: string; body?: string; cookie?: string }> = [];
    let captchaImageFetchCount = 0;

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        recordedRequests.push({
          url: req.url,
          body: req.body,
          cookie: req.headers?.Cookie ?? req.headers?.cookie,
        });
        if (req.url.includes('/pass/serviceLogin?')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: '&&&START&&&{"_sign":"sig1","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
          };
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text:
              '&&&START&&&' +
              JSON.stringify({
                code: 0,
                notificationUrl:
                  'https://account.xiaomi.com/identity/authStart?context=ctx123&flag=4',
              }),
          };
        }
        if (req.url.includes('/identity/authStart')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['identity_session=sess1; Domain=.xiaomi.com; Path=/'],
            text: '<html>identity</html>',
          };
        }
        if (req.url.includes('/identity/list')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 0, options: [4, 8] }),
          };
        }
        if (req.url.includes('/identity/auth/verifyPhone')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 0, maskedPhone: '+886912****89' }),
          };
        }
        if (req.url.includes('/identity/auth/verifyEmail')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 0, maskedEmail: 'u***@example.com' }),
          };
        }
        if (req.url.includes('/identity/auth/sendPhoneTicket')) {
          // Channel 1 (SMS) requires captcha
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['ick=ICK_CHANNEL_1; Domain=.xiaomi.com; Path=/'],
            text: JSON.stringify({
              code: 87001,
              captchaUrl: '/pass/getCode?icodeType=antispam&c=1',
            }),
          };
        }
        if (req.url.includes('/identity/auth/sendEmailTicket')) {
          // Channel 2 (Email) ALSO requires captcha — must NOT receive ick=ICK_CHANNEL_1!
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['ick=ICK_CHANNEL_2; Domain=.xiaomi.com; Path=/'],
            text: JSON.stringify({
              code: 87001,
              captchaUrl: '/pass/getCode?icodeType=antispam&c=2',
            }),
          };
        }
        if (req.url.includes('/pass/getCode')) {
          captchaImageFetchCount += 1;
          return {
            status: 200,
            ok: true,
            headers: { 'content-type': 'image/png' },
            setCookies: ['ick=ICK_FRESH; Domain=.xiaomi.com; Path=/'],
            text: '',
            bytes: Uint8Array.from(Buffer.from('fake-png')),
          };
        }
        throw new Error(`Unexpected URL: ${req.url}`);
      },
    };

    const store = new InMemoryAuthChallengeStore();
    const outcome = await loginWithPassword('user@example.com', 'secret', 'dev1', undefined, transport, {
      store,
      ownerId: 'u1',
    });

    expect(outcome.status).toBe('challenge');
    if (outcome.status === 'challenge') {
      expect(outcome.challenge.type).toBe('otp');
      expect(outcome.challenge.otpSendNeedsCaptcha).toBe(true);
      expect(outcome.challenge.captchaImageBase64).toContain('data:image/jpeg;base64,');
    }
    // Captcha image fetched strictly once after both channels needed captcha
    expect(captchaImageFetchCount).toBe(1);
    const emailTicketReq = recordedRequests.find((r) => r.url.includes('/identity/auth/sendEmailTicket'));
    expect(emailTicketReq).toBeDefined();
    // Body must NOT send `ick=` when `icode` is empty
    expect(emailTicketReq?.body ?? '').not.toContain('ick=');
  });

  it('P1-2: sts.ts trims empty obj.userId and falls back to cookie userId, and rejects completely empty userId', async () => {
    const mkTransport = (cookieUserId: string): MiHttpTransport => ({
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/pass/serviceLogin?')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: '&&&START&&&{"_sign":"sig","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
          };
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [
              'passToken=pt_1; Domain=.xiaomi.com; Path=/',
              ...(cookieUserId ? [`userId=${cookieUserId}; Domain=.xiaomi.com; Path=/`] : []),
            ],
            text:
              '&&&START&&&' +
              JSON.stringify({
                code: 0,
                userId: '   ', // blank string that previously defeated `??` fallback
                ssecurity: 'c3NlY3VyaXR5X3Rlc3Rfa2V5',
                nonce: 123456,
                location: 'https://sts-hlth.io.mi.com/healthapp/sts',
              }),
          };
        }
        if (req.url.startsWith('https://sts-hlth.io.mi.com/healthapp/sts')) {
          return {
            status: 302,
            ok: false,
            headers: { location: 'https://sg.hlth.io.mi.com/healthapp/sts' },
            setCookies: ['miothealth_serviceToken=svc_ok; Domain=.io.mi.com; Path=/'],
            text: '',
          };
        }
        throw new Error(`Unexpected URL: ${req.url}`);
      },
    });

    const fallbackOk = await loginWithPassword('a@b.com', 'pw', 'dev1', undefined, mkTransport('998877'));
    expect(fallbackOk.status).toBe('success');
    if (fallbackOk.status === 'success') {
      expect(fallbackOk.credentials.userId).toBe('998877');
    }

    await expect(
      loginWithPassword('a@b.com', 'pw', 'dev1', undefined, mkTransport('')),
    ).rejects.toThrow(/did not return a valid userId/i);
  });

  it('P1-7: isScheduledSyncDue enforces syncIntervalMinutes before failure backoff and handles crash recovery gap', () => {
    const now = 1_765_000_000;
    // Recent success (10 min ago) with 60 min interval + a failed manual sync 6 min ago: must wait for interval!
    expect(
      isScheduledSyncDue({
        intervalMinutes: 60,
        lastSyncAt: now - 10 * 60,
        lastAttemptAt: now - 6 * 60,
        lastSyncStatus: 'error',
        consecutiveFailures: 1,
        authExpired: false,
        nowSec: now,
      }),
    ).toBe(false);

    // Overdue success (70 min ago) + failure 2 min ago: must back off 5 min!
    expect(
      isScheduledSyncDue({
        intervalMinutes: 60,
        lastSyncAt: now - 70 * 60,
        lastAttemptAt: now - 2 * 60,
        lastSyncStatus: 'error',
        consecutiveFailures: 1,
        authExpired: false,
        nowSec: now,
      }),
    ).toBe(false);

    // Overdue success (70 min ago) + failure 6 min ago: due!
    expect(
      isScheduledSyncDue({
        intervalMinutes: 60,
        lastSyncAt: now - 70 * 60,
        lastAttemptAt: now - 6 * 60,
        lastSyncStatus: 'error',
        consecutiveFailures: 1,
        authExpired: false,
        nowSec: now,
      }),
    ).toBe(true);

    // Never synced, crashed attempt 2 min ago: respects 5-min initial retry gap
    expect(
      isScheduledSyncDue({
        intervalMinutes: 60,
        lastSyncAt: null,
        lastAttemptAt: now - 2 * 60,
        lastSyncStatus: 'idle',
        consecutiveFailures: 0,
        authExpired: false,
        nowSec: now,
      }),
    ).toBe(false);
  });

  it('P1-4 & P2: out-of-range RHR triggers HR P10 backfill, Today/Trends ACWR parity holds on missing RHR, and SpO2 range query narrows to target date', () => {
    const dates = ['2026-12-01', '2026-12-02', '2026-12-03'];
    // Day 1 has implausible 18 bpm, Day 2 has valid 52 bpm, Day 3 has implausible 155 bpm
    const rhrRange = new Map<string, number>([
      ['2026-12-01', 18],
      ['2026-12-02', 52],
      ['2026-12-03', 155],
    ]);
    const sleepByDate = new Map<string, StoredSleepRow[]>();
    const spans = findMissingRhrDateSpans(dates, '2026-12-10', rhrRange, sleepByDate);
    expect(spans).toEqual([
      ['2026-12-01', '2026-12-01'],
      ['2026-12-03', '2026-12-03'],
    ]);

    // Build synthetic 60-day dataset where days 1..50 have valid RHR (54) and days 51..59 have NO RHR
    // (only daytime HR samples), and verify Today vs 30D vs 60D ACWR match identically.
    const endDate = '2026-12-14';
    const rhrMap = new Map<string, number>();
    const hrMap = new Map<string, HeartRateSample[]>();
    const spo2Map = new Map<string, number[]>();
    const spo2Samples: SpO2Sample[] = [];
    const sleepRows: StoredSleepRow[] = [];
    const spo2RangeCalls: Array<[string, string]> = [];

    for (let i = 59; i >= 0; i--) {
      const d = shiftIsoDate(endDate, -i);
      const dayStart = Math.floor(Date.parse(`${d}T00:00:00+08:00`) / 1000);
      if (i >= 10) {
        rhrMap.set(d, 54);
      }
      const samples: HeartRateSample[] = [];
      for (let m = 480; m <= 540; m += 5) {
        samples.push({ timestamp: dayStart + m * 60, bpm: 138, source: 'heart_rate' });
      }
      hrMap.set(d, samples);
      spo2Map.set(d, [98]);
      spo2Samples.push({ timestamp: dayStart + 3600, value: 98 });
    }

    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE }),
      getSleepSessionsByDateRange: () => sleepRows,
      getRestingHrRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of rhrMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getHeartRateByDateRange: (s, e) => {
        const out = new Map<string, HeartRateSample[]>();
        for (const [k, v] of hrMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSpO2ByDateRange: (s, e) => {
        spo2RangeCalls.push([s, e]);
        const out = new Map<string, number[]>();
        for (const [k, v] of spo2Map) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSpO2SamplesByTimestampRange: (s, e) =>
        spo2Samples.filter((x) => x.timestamp >= s && x.timestamp <= e).map((x) => x.value),
      getSpO2SamplesWithTimestampsByDateRange: () => spo2Samples,
      getStressByDateRange: () => new Map<string, StressSample[]>(),
      getStepsByDateRange: () => new Map<string, number>(),
      getCaloriesByDateRange: () => new Map<string, number>(),
      getWorkoutsByDateRange: () => [] as StoredWorkoutRow[],
    };

    const todayOverview = buildDailyOverview(reader, endDate, 'Asia/Taipei');
    const trends30 = buildTrends(reader, 30, endDate, 'default', 'Asia/Taipei');
    const trends60 = buildTrends(reader, 60, endDate, 'default', 'Asia/Taipei');

    expect(trends30.trainingLoad.acwr).toBe(todayOverview.trainingLoad.acwr);
    expect(trends60.trainingLoad.acwr).toBe(todayOverview.trainingLoad.acwr);
    expect(trends30.trainingLoad.acuteTrimp7d).toBe(todayOverview.trainingLoad.acuteTrimp7d);
    expect(trends60.trainingLoad.chronicTrimp28d).toBe(todayOverview.trainingLoad.chronicTrimp28d);

    // P2: buildDailyOverview must only scan target single day for getSpO2ByDateRange when timestamped SpO2 exists
    expect(spo2RangeCalls[0]).toEqual([endDate, endDate]);
  });

  it('P2: aggregateHourlyMetric preserves wearable tzOffsetMin over phone tzOffsetMin=0 and sleep codec blocks hybrid short-fragment merges', () => {
    const ts = 1_765_000_800;
    const steps = parseStepsRecords([
      // Phone stream with tzOffsetMin = 0 and higher step count in different hour, wearable with +480
      {
        sid: 'hlth.phone.1',
        key: 'steps',
        time: ts,
        value: JSON.stringify({ steps: 200, time: ts, timezone: 0 }),
      },
      {
        sid: 'miwear.watch.q66gln',
        key: 'steps',
        time: ts,
        value: JSON.stringify({ steps: 350, time: ts, timezone: 32 }), // 32 * 15m = +480m
      },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0].steps).toBe(350);
    expect(steps[0].tzOffsetMin).toBe(480);

    // Sleep codec: a <85% short fragment with stages must NOT overwrite full session's deep/light/rem/stages
    const fullRow: StoredSleepRow = {
      startTime: 1_765_000_000,
      endTime: 1_765_028_800,
      date: '2026-12-14',
      durationMin: 480,
      deepMin: 110,
      lightMin: 250,
      remMin: 105,
      awakeMin: 15,
      efficiency: 97,
      stages: [{ startTime: 1_765_000_000, endTime: 1_765_003_600, stage: 3 }],
      avgHrvMs: 65,
      minHrvMs: 50,
      maxHrvMs: 80,
      hrvAnalysisTimeSec: 1_765_027_000,
      avgHr: 52,
      tzOffsetMin: 480,
    };
    const merged = mergeSleepRowInMemory(
      fullRow,
      {
        startTime: 1_765_000_000,
        endTime: 1_765_010_800,
        inBedStart: 1_765_000_000,
        inBedEnd: 1_765_010_800,
        durationMin: 180,
        deepMin: 20,
        lightMin: 120,
        remMin: 35,
        awakeMin: 5,
        efficiency: 90,
        stages: [{ startTime: 1_765_000_000, endTime: 1_765_001_800, stage: 2 }],
        avgHrvMs: null,
        minHrvMs: null,
        maxHrvMs: null,
        hrvAnalysisTimeSec: null,
        avgHr: null,
        tzIn15Min: 32,
      },
      'Asia/Taipei',
    );
    expect(merged.durationMin).toBe(480);
    expect(merged.deepMin).toBe(110);
    expect(merged.lightMin).toBe(250);
    expect(merged.remMin).toBe(105);
    expect(merged.stages).toEqual(fullRow.stages);
  });

  it('Conv-P1: aggregateHourlyMetric aligns phone default-zero TZ in half-hour zone (Asia/Kolkata +5:30) without double counting while preserving genuine UTC+0', () => {
    // 2026-04-10T10:15:00Z = 15:45 IST (UTC+5:30)
    const tsIst = Math.floor(Date.parse('2026-04-10T10:15:00Z') / 1000);
    const istSteps = parseStepsRecords(
      [
        {
          sid: 'hlth.phone.1',
          key: 'steps',
          time: tsIst,
          value: JSON.stringify({ steps: 300, time: tsIst, timezone: 0 }),
        },
        {
          sid: 'miwear.watch.q66gln',
          key: 'steps',
          time: tsIst,
          value: JSON.stringify({ steps: 350, time: tsIst, timezone: 22 }), // 22 * 15m = +330m
        },
      ],
      'Asia/Kolkata',
    );
    // Must merge into ONE bucket (09:30Z = 15:00 IST) with 350 steps, never two buckets summing to 650!
    expect(istSteps).toHaveLength(1);
    expect(istSteps[0].steps).toBe(350);
    expect(istSteps[0].tzOffsetMin).toBe(330);

    // Genuine London UTC+0 wearable entry before flying to Tokyo +540 10h later must retain tzOffsetMin = 0
    const tsLondon = Math.floor(Date.parse('2026-04-10T08:15:00Z') / 1000);
    const tsTokyo = tsLondon + 10 * 3600;
    const londonThenTokyo = parseStepsRecords(
      [
        {
          sid: 'miwear.watch.q66gln',
          key: 'steps',
          time: tsLondon,
          value: JSON.stringify({ steps: 400, time: tsLondon, timezone: 0 }),
        },
        {
          sid: 'hlth.phone.1',
          key: 'steps',
          time: tsLondon,
          value: JSON.stringify({ steps: 380, time: tsLondon, timezone: 0 }),
        },
        {
          sid: 'miwear.watch.q66gln',
          key: 'steps',
          time: tsTokyo,
          value: JSON.stringify({ steps: 500, time: tsTokyo, timezone: 36 }),
        },
      ],
      'Europe/London',
    );
    expect(londonThenTokyo).toHaveLength(2);
    expect(londonThenTokyo[0].tzOffsetMin).toBe(0);
    expect(londonThenTokyo[1].tzOffsetMin).toBe(540);
  });

  it('Conv-P1: switching OTP channel into 87001 captcha does not clobber sentFlag so already-received Email OTP still verifies via verifyEmail', async () => {
    const verifyUrls: string[] = [];
    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/pass/serviceLogin?')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: '&&&START&&&{"_sign":"sig","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
          };
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text:
              '&&&START&&&' +
              JSON.stringify({
                code: 0,
                notificationUrl: 'https://account.xiaomi.com/identity/authStart?context=ctx9&flag=8',
              }),
          };
        }
        if (req.url.includes('/identity/authStart')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['identity_session=s9; Domain=.xiaomi.com; Path=/'],
            text: '',
          };
        }
        if (req.url.includes('/identity/list')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 0, flag: 8, options: [8, 4] }),
          };
        }
        if (req.method === 'GET' && req.url.includes('/identity/auth/verifyEmail')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 0, maskedEmail: 'u***@example.com' }),
          };
        }
        if (req.method === 'GET' && req.url.includes('/identity/auth/verifyPhone')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 0, maskedPhone: '+886912****89' }),
          };
        }
        if (req.url.includes('/identity/auth/sendEmailTicket')) {
          return { status: 200, ok: true, headers: {}, setCookies: [], text: JSON.stringify({ code: 0 }) };
        }
        if (req.url.includes('/identity/auth/sendPhoneTicket')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 87001, captchaUrl: '/pass/getCode?c=phone' }),
          };
        }
        if (req.url.includes('/pass/getCode')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['ick=PHONE_CAP_ICK; Domain=.xiaomi.com; Path=/'],
            text: '',
            bytes: Uint8Array.from(Buffer.from('jpg')),
          };
        }
        if (req.method === 'POST' && req.url.includes('/identity/auth/verify')) {
          verifyUrls.push(req.url);
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: JSON.stringify({ code: 70014, desc: 'Invalid code' }),
          };
        }
        throw new Error(`Unexpected URL: ${req.method} ${req.url}`);
      },
    };

    const store = new InMemoryAuthChallengeStore();
    const initial = await loginWithPassword('u@example.com', 'pw', 'dev1', undefined, transport, {
      store,
      ownerId: 'u1',
    });
    expect(initial.status).toBe('challenge');
    if (initial.status !== 'challenge') return;
    const cid = initial.challenge.challengeId;

    // User clicks "Switch to SMS" and hits graphic captcha 87001 (SMS not sent!)
    const smsAttempt = await sendEmailOtp(cid, transport, {
      channel: 'phone',
      store,
      ownerId: 'u1',
    });
    expect(smsAttempt.sent).toBe(false);
    expect(smsAttempt.otpSendNeedsCaptcha).toBe(true);

    // User instead submits the already-received Email OTP — must hit verifyEmail, NOT verifyPhone!
    await expect(
      verifyEmailOtp(cid, '123456', transport, { store, ownerId: 'u1' }),
    ).rejects.toThrow(/70014/);
    expect(verifyUrls).toHaveLength(1);
    expect(verifyUrls[0]).toContain('/identity/auth/verifyEmail');
  });
});
