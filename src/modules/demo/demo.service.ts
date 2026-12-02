import type { R2Storage } from '../../integrations/storage/r2.js';
import { HttpError } from '../../shared/http-error.js';
import type { DemoRepository } from './demo.repository.js';
import { decryptDemoPassword } from './demo.security.js';

export class DemoService {
  constructor(
    private readonly repository: DemoRepository,
    private readonly credentialsKey: Buffer,
    private readonly apk: {
      storage: Pick<R2Storage, 'hasDownloadObject' | 'signDownload'>;
      key: string;
    },
  ) {}

  async reserve(visitorHash: Buffer) {
    const reservation = await this.repository.reserve(visitorHash);
    if (!reservation)
      throw new HttpError(
        409,
        'DEMO_POOL_EMPTY',
        'All demo accounts are currently taken. Try again later.',
      );
    return this.present(reservation);
  }

  async status(visitorHash: Buffer) {
    return this.present(await this.repository.status(visitorHash));
  }

  async download(visitorHash: Buffer) {
    await this.downloadLifetime(visitorHash);
    try {
      if (!(await this.apk.storage.hasDownloadObject(this.apk.key)))
        throw new Error('APK missing.');
    } catch {
      throw new HttpError(
        503,
        'DEMO_APK_UNAVAILABLE',
        'The Android download is temporarily unavailable.',
      );
    }

    // Recheck after the network call and keep a reserved visitor's URL within their deadline.
    const expiresIn = await this.downloadLifetime(visitorHash);
    try {
      return {
        url: await this.apk.storage.signDownload(this.apk.key, expiresIn),
        expiresIn,
      };
    } catch {
      throw new HttpError(
        503,
        'DEMO_APK_UNAVAILABLE',
        'The Android download is temporarily unavailable.',
      );
    }
  }

  private async downloadLifetime(visitorHash: Buffer) {
    const reservation = await this.repository.downloadStatus(visitorHash);
    if (reservation.status === 'used') return 60;
    if (reservation.status === 'reserved')
      return Math.min(
        60,
        Math.max(1, Math.floor(reservation.remainingMs / 1000)),
      );
    if (reservation.status === 'none')
      throw new HttpError(
        403,
        'DEMO_RESERVATION_REQUIRED',
        'Get a demo reservation to download the app.',
      );
    throw new HttpError(
      410,
      'DEMO_RESERVATION_EXPIRED',
      'Get a new reservation to download the app.',
    );
  }

  private present(row: Awaited<ReturnType<DemoRepository['status']>>) {
    const { status, serverTime, reservedAt, expiresAt, usedAt, remainingMs } =
      row;
    let credentials = null;
    if (status === 'reserved' || status === 'used') {
      if (!row.userId || !row.sisId || !row.encryptedPassword)
        throw new Error('Demo credentials are incomplete.');
      credentials = {
        sisId: row.sisId,
        password: decryptDemoPassword(
          this.credentialsKey,
          row.userId,
          row.encryptedPassword,
        ),
      };
    }
    return {
      status,
      serverTime,
      reservedAt,
      expiresAt,
      usedAt,
      remainingMs,
      credentials,
    };
  }
}
