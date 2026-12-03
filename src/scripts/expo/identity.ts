import { createDecipheriv, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import type { SisAdapter } from '../../integrations/sis/sis.adapter.js';
import {
  decryptDemoPassword,
  encryptDemoPassword,
} from '../../modules/demo/demo.security.js';

export function digest(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function expoId(label: string) {
  const hex = digest('balamandian-app-expo-v1/' + label);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

export class ExpoError extends Error {}

export function requireExpo(value: unknown, message: string): asserts value {
  if (!value) throw new ExpoError(message);
}

type Member = {
  seedId: string;
  sisId: string;
  firstName: string;
  lastName: string;
  email: string;
  roles: string[];
  classification: 'trial' | 'background';
  publicReservationEligible: boolean;
  operatorOnly: false;
  password: string;
};

export async function identities(
  path: string,
  key: Buffer,
  source: Pick<SisAdapter, 'member'>,
) {
  let accounts: Member[];
  try {
    const seed = 'balamandian-expo-v1';
    const envelope = JSON.parse(await readFile(path, 'utf8')) as Record<
      string,
      unknown
    >;
    if (
      envelope.version !== 1 ||
      envelope.seed !== seed ||
      envelope.audience !== 'member' ||
      envelope.cipher !== 'aes-256-gcm' ||
      typeof envelope.nonce !== 'string' ||
      typeof envelope.tag !== 'string' ||
      typeof envelope.ciphertext !== 'string'
    )
      throw new Error();
    const nonce = Buffer.from(envelope.nonce, 'base64url');
    if (nonce.length !== 12) throw new Error();
    const decoder = createDecipheriv('aes-256-gcm', key, nonce, {
      authTagLength: 16,
    });
    decoder.setAAD(Buffer.from(seed + '/member/1'));
    decoder.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    const payload = JSON.parse(
      Buffer.concat([
        decoder.update(Buffer.from(envelope.ciphertext, 'base64url')),
        decoder.final(),
      ]).toString('utf8'),
    ) as Record<string, unknown>;
    if (
      payload.version !== 1 ||
      payload.seed !== seed ||
      payload.audience !== 'member' ||
      !Array.isArray(payload.accounts)
    )
      throw new Error();
    const records = payload.accounts as Record<string, unknown>[];
    accounts = [];
    const prefixes = {
      student: 'S',
      instructor: 'I',
      advisor: 'V',
      staff: 'T',
    } as const;
    const target = {
      student: [150, 50],
      instructor: [5, 15],
      advisor: [3, 5],
      staff: [3, 5],
    } as const;
    if (records.length !== 236) throw new Error();
    for (const [role, counts] of Object.entries(target)) {
      const matching = records.filter(
        (entry) =>
          Array.isArray(entry.roles) &&
          entry.roles.length === 1 &&
          entry.roles[0] === role,
      );
      if (matching.length !== counts[0] + counts[1]) throw new Error();
      for (let i = 0; i < matching.length; i++) {
        const entry = matching[i]!;
        const serial = String(i + 1).padStart(3, '0');
        const sisId = 'EXPO' + prefixes[role as keyof typeof prefixes] + serial;
        const trial = i < counts[0];
        if (
          entry.seedId !== [seed, role, serial].join('/') ||
          entry.sisId !== sisId ||
          entry.email !== sisId.toLowerCase() + '@expo.example.invalid' ||
          entry.operatorOnly !== false ||
          entry.classification !== (trial ? 'trial' : 'background') ||
          entry.publicReservationEligible !== (role === 'student' && trial) ||
          typeof entry.firstName !== 'string' ||
          typeof entry.lastName !== 'string' ||
          typeof entry.password !== 'string' ||
          !entry.password.length ||
          entry.password.length > 1024
        )
          throw new Error();
        accounts.push({
          seedId: entry.seedId,
          sisId,
          firstName: entry.firstName,
          lastName: entry.lastName,
          email: entry.email,
          roles: [role],
          classification: trial ? 'trial' : 'background',
          publicReservationEligible: entry.publicReservationEligible,
          operatorOnly: false,
          password: entry.password,
        });
      }
    }
    if (new Set(accounts.map((account) => account.password)).size !== 236)
      throw new Error();
  } catch {
    throw new ExpoError(
      'The member manifest did not pass authentication and population checks.',
    );
  }
  const verified = [];
  for (let i = 0; i < accounts.length; i += 8) {
    verified.push(
      ...(await Promise.all(
        accounts.slice(i, i + 8).map(async (account) => {
          const member = await source.member(account.sisId);
          requireExpo(
            member.userId === account.sisId &&
              member.email === account.email &&
              member.firstName === account.firstName &&
              member.lastName === account.lastName &&
              member.roles.length === 1 &&
              member.roles[0] === account.roles[0],
            'An Expo identity differs from the active SIS member record.',
          );
          return {
            ...account,
            academic: member.academic,
            id: expoId(account.seedId),
          };
        }),
      )),
    );
  }
  return verified.sort((a, b) => a.sisId.localeCompare(b.sisId));
}

export type Identity = Awaited<ReturnType<typeof identities>>[number];

export async function provision(db: PoolClient, accounts: Identity[]) {
  for (const account of accounts) {
    const existing = await db.query<{ id: string; matches: boolean }>(
      "SELECT id, sis_user_id=$2 AND institutional_email=$3 AND status='active' AND email_verified_at IS NOT NULL AS matches " +
        'FROM public.app_user WHERE id=$1 OR sis_user_id=$2 OR lower(institutional_email)=$3',
      [account.id, account.sisId, account.email],
    );
    requireExpo(
      !existing.rowCount ||
        (existing.rowCount === 1 &&
          existing.rows[0]?.id === account.id &&
          existing.rows[0].matches),
      'An existing application account conflicts with an Expo identity.',
    );
    if (!existing.rowCount) {
      await db.query(
        'INSERT INTO public.app_user(id,sis_user_id,institutional_email,email_verified_at) VALUES($1,$2,$3,now())',
        [account.id, account.sisId, account.email],
      );
    }
    const username = 'expo.' + account.sisId.slice(4).toLowerCase();
    const profile = await db.query<{ roles: string[] }>(
      'SELECT roles FROM public.user_profile WHERE user_id=$1',
      [account.id],
    );
    if (profile.rowCount) {
      requireExpo(
        profile.rows[0]?.roles.length === 1 &&
          profile.rows[0].roles[0] === account.roles[0],
        'An existing Expo profile has a different institutional role.',
      );
    } else {
      await db.query(
        'INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic) VALUES($1,$2,$3,$4,$5,$6)',
        [
          account.id,
          username,
          account.firstName,
          account.lastName,
          account.roles,
          JSON.stringify(account.academic),
        ],
      );
    }
  }
}

export async function queue(
  db: PoolClient,
  accounts: Identity[],
  key: Buffer,
  dryRun: boolean,
) {
  const existing = await db.query<{
    user_id: string;
    encrypted_password: Buffer;
  }>(
    'SELECT user_id, encrypted_password FROM public.demo_account ORDER BY queue_position FOR UPDATE',
  );
  const trial = accounts.filter((entry) => entry.publicReservationEligible);
  const expected = new Map(trial.map((account) => [account.id, account]));
  for (const row of existing.rows) {
    const account = expected.get(row.user_id);
    requireExpo(
      account,
      'The demo pool contains an account outside the approved Expo student roster.',
    );
    let matches: boolean;
    try {
      matches =
        decryptDemoPassword(key, row.user_id, row.encrypted_password) ===
        account.password;
    } catch {
      throw new ExpoError(
        'An existing reserved credential could not be opened with the configured demo key.',
      );
    }
    requireExpo(matches, 'An existing reserved credential differs from SIS.');
    expected.delete(row.user_id);
  }
  let position = dryRun
    ? BigInt(
        (
          await db.query<{ position: string }>(
            'SELECT coalesce(max(queue_position),0)::text AS position FROM public.demo_account',
          )
        ).rows[0]!.position,
      )
    : 0n;
  for (const account of expected.values()) {
    await db.query(
      dryRun
        ? 'INSERT INTO public.demo_account(user_id,encrypted_password,queue_position) VALUES ($1,$2,$3)'
        : 'INSERT INTO public.demo_account(user_id,encrypted_password) VALUES ($1,$2)',
      [
        account.id,
        encryptDemoPassword(key, account.id, account.password),
        ...(dryRun ? [(++position).toString()] : []),
      ],
    );
  }
  return trial.length;
}
