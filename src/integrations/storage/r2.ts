import { Readable, addAbortSignal } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const maxObjectBytes = 8_000_000;

export interface ObjectStorage {
  put(key: string, bytes: Buffer, type: string): Promise<void>;
  get(key: string, limit?: number): Promise<Buffer>;
  remove(key: string): Promise<void>;
  list?(
    prefix: string,
    cursor?: string,
  ): Promise<{
    objects: { key: string; modified: Date }[];
    next: string | undefined;
  }>;
}

export function readMediaConfig(env: NodeJS.ProcessEnv = process.env) {
  const driver =
    env.COMMUNITY_MEDIA_DRIVER ??
    (env.NODE_ENV === 'production' ? 'r2' : 'postgres');
  if (driver !== 'postgres' && driver !== 'r2')
    throw new Error('COMMUNITY_MEDIA_DRIVER must be postgres or r2.');

  const accountId = env.R2_ACCOUNT_ID;
  const bucket = env.R2_BUCKET;
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  if (
    driver === 'postgres' &&
    ![accountId, bucket, accessKeyId, secretAccessKey].some(Boolean)
  )
    return { driver };

  if (
    !accountId ||
    !/^[a-f0-9]{32}$/i.test(accountId) ||
    !bucket ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    !accessKeyId ||
    /\s/u.test(accessKeyId) ||
    !secretAccessKey ||
    /\s/u.test(secretAccessKey)
  ) {
    throw new Error(
      'Configure the private R2 bucket and its server credentials.',
    );
  }

  return { driver, r2: { accountId, bucket, accessKeyId, secretAccessKey } };
}

type R2Config = NonNullable<ReturnType<typeof readMediaConfig>['r2']>;

export class R2Storage implements ObjectStorage {
  constructor(
    private readonly config: R2Config,
    private readonly client = new S3Client({
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      region: 'auto',
      forcePathStyle: true,
      maxAttempts: 2,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    }),
  ) {}

  async verify() {
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.config.bucket }),
        {
          abortSignal: AbortSignal.timeout(3000),
        },
      );
    } catch {
      throw new Error('The private R2 bucket could not be verified.');
    }
  }

  async put(key: string, bytes: Buffer, type: string) {
    if (!bytes.length || bytes.length > maxObjectBytes)
      throw new Error('Invalid object upload size.');
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: bytes,
        ContentLength: bytes.length,
        ContentType: type,
      }),
      { abortSignal: AbortSignal.timeout(10_000) },
    );
  }

  async get(key: string, limit = maxObjectBytes) {
    const signal = AbortSignal.timeout(10_000);
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      { abortSignal: signal },
    );
    const body = object.Body;
    if (!(body instanceof Readable))
      throw new Error('Invalid stored object body.');
    const length = object.ContentLength;
    if (
      length === undefined ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > limit
    ) {
      body.destroy();
      throw new Error('Invalid stored object size.');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of addAbortSignal(
      signal,
      body,
    ) as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > length) throw new Error('Invalid stored object size.');
      chunks.push(chunk);
    }
    if (size !== length) throw new Error('Invalid stored object size.');
    return Buffer.concat(chunks, size);
  }

  async remove(key: string) {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(10_000) },
    );
  }

  async hasDownloadObject(key: string) {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(3500) },
      );
      return (result.ContentLength ?? 0) > 0;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        return false;
      throw error;
    }
  }

  signDownload(key: string, expiresIn: number) {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      { expiresIn },
    );
  }

  async list(prefix: string, cursor?: string) {
    const page = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.config.bucket,
        Prefix: prefix,
        MaxKeys: 100,
        ...(cursor ? { ContinuationToken: cursor } : {}),
      }),
      { abortSignal: AbortSignal.timeout(10_000) },
    );
    return {
      objects: (page.Contents ?? []).flatMap(({ Key, LastModified }) =>
        Key && LastModified ? [{ key: Key, modified: LastModified }] : [],
      ),
      next: page.NextContinuationToken,
    };
  }

  close() {
    this.client.destroy();
  }
}
