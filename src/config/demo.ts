export type DemoConfig = { websiteOrigin: string } & (
  | { enabled: false }
  | { enabled: true; credentialsKey: Buffer; apkObjectKey: string }
);

export function readDemoConfig(
  env: NodeJS.ProcessEnv = process.env,
): DemoConfig {
  const flag = env.DEMO_ENABLED ?? 'false';
  if (flag !== 'true' && flag !== 'false')
    throw new Error('DEMO_ENABLED must be true or false.');

  const websiteOrigin =
    env.DEMO_WEBSITE_ORIGIN ?? 'https://balamandian.vercel.app';
  const origin = URL.parse(websiteOrigin);
  if (
    !origin ||
    origin.origin !== websiteOrigin ||
    (origin.protocol !== 'https:' &&
      !(
        env.NODE_ENV !== 'production' &&
        origin.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
      ))
  )
    throw new Error(
      'DEMO_WEBSITE_ORIGIN must be an exact HTTPS website origin.',
    );

  if (flag === 'false') return { enabled: false, websiteOrigin };

  const key = env.DEMO_CREDENTIALS_KEY;
  if (!key || !/^[a-f0-9]{64}$/i.test(key))
    throw new Error('DEMO_CREDENTIALS_KEY must be a 32-byte hex key.');
  const apkObjectKey = env.DEMO_APK_OBJECT_KEY;
  if (
    !apkObjectKey ||
    !/^demo\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.apk$/i.test(apkObjectKey) ||
    apkObjectKey.length > 1024
  )
    throw new Error('DEMO_APK_OBJECT_KEY must point to an APK under demo/.');

  return {
    enabled: true,
    websiteOrigin,
    credentialsKey: Buffer.from(key, 'hex'),
    apkObjectKey,
  };
}
