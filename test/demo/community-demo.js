import assert from 'node:assert/strict';
import console from 'node:console';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { URL } from 'node:url';
import process from 'node:process';
import { setInterval, clearInterval } from 'node:timers';
import sharp from 'sharp';
import { createApp } from '../../dist/app.js';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { createDatabasePool } from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { AuthRepository } from '../../dist/modules/auth/auth.repository.js';
import { AuthService } from '../../dist/modules/auth/auth.service.js';
import { createMarketplaceDependencies } from '../../dist/modules/marketplace/marketplace.composition.js';
import { createProfileDependencies } from '../../dist/modules/profile/profile.composition.js';
import { ProfileRepository } from '../../dist/modules/profile/profile.repository.js';
import { CommunityRepository } from '../../dist/modules/community/community.repository.js';
import { CommunityMedia } from '../../dist/modules/community/community.media.js';
import { CommunitySocial } from '../../dist/modules/community/community.social.js';
import { CommunityNotifications } from '../../dist/modules/community/community.notifications.js';
import { HttpError } from '../../dist/shared/http-error.js';

assert.equal(
  process.env.COMMUNITY_DEMO,
  '1',
  'Set COMMUNITY_DEMO=1 to run the local fixture server.',
);
const config = readDatabaseConfig();
const database = 'balamandian_community_demo';
assert.notEqual(
  config.database,
  database,
  'PGDATABASE should name the development connection database, not the demo database.',
);
const bootstrap = createDatabasePool(config);
let created = false;
try {
  if (
    !(
      await bootstrap.query('SELECT 1 FROM pg_database WHERE datname=$1', [
        database,
      ])
    ).rowCount
  ) {
    await bootstrap.query('CREATE DATABASE balamandian_community_demo');
    created = true;
  }
} finally {
  await bootstrap.end();
}
const pool = createDatabasePool({ ...config, database });
if (created)
  await pool.query(
    'CREATE TABLE public.community_demo_marker (singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton))',
  );
assert.equal(
  (
    await pool.query(
      "SELECT to_regclass('public.community_demo_marker') IS NOT NULL AS demo",
    )
  ).rows[0].demo,
  true,
  'Existing database lacks the demo marker.',
);
await runMigrations(pool);

const people = [
  ['demo.aya', 'Aya', 'Mansour'],
  ['demo.rami', 'Rami', 'Khoury'],
  ['demo.nour', 'Nour', 'Saad'],
  ['demo.mira', 'Mira', 'Haddad'],
  ['demo.sami', 'Sami', 'Nassar'],
  ['demo.lina', 'Lina', 'Farah'],
];
const identities = new Map();
for (const [username, first, last] of people) {
  const email = `${username}@example.invalid`;
  const user = (
    await pool.query(
      `INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at)
    VALUES($1,$2,now()) ON CONFLICT(sis_user_id) DO UPDATE SET sis_user_id=excluded.sis_user_id RETURNING id`,
      [username, email],
    )
  ).rows[0];
  await pool.query(
    `INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic,biography)
    VALUES($1,$2,$3,$4,ARRAY['student'],'{"campus":"Al Koura","programs":[],"departments":[]}', 'Finding the small moments between classes.') ON CONFLICT(user_id) DO NOTHING`,
    [user.id, username, first, last],
  );
  const academic = { campus: 'Al Koura', programs: [], departments: [] };
  const details = {
    id: user.id,
    userId: username,
    email,
    firstName: first,
    lastName: last,
    roles: ['student'],
    academic,
  };
  identities.set(username, details);
}
const demoPassword = 'Campus-demo-2026';
const sis = {
  verify: async ({ identifier, password }) => {
    const user = identities.get(
      identifier.toLowerCase().replace(/@example\.invalid$/, ''),
    );
    if (!user || password !== demoPassword)
      throw new HttpError(
        401,
        'SIS_INVALID_CREDENTIALS',
        'Use the documented fixture credentials.',
      );
    return user;
  },
  member: async (id) => {
    const user = identities.get(id);
    if (!user)
      throw new HttpError(
        404,
        'PROFILE_NOT_FOUND',
        'Demo profile unavailable.',
      );
    return user;
  },
};
const auth = new AuthService(
  new AuthRepository(pool),
  sis,
  {
    sendOtp: async () => {
      throw new HttpError(
        503,
        'EMAIL_UNAVAILABLE',
        'Email is disabled for demo accounts.',
      );
    },
  },
  { otpSecret: randomBytes(32).toString('hex'), sessionLifetimeSeconds: 3600 },
);
const media = new CommunityMedia(pool);
const repo = new CommunityRepository(pool);
const listener = createDatabasePool({ ...config, database, max: 1 });
const notifications = new CommunityNotifications(pool, listener);
const social = new CommunitySocial(pool);
const aya = identities.get('demo.aya').id,
  rami = identities.get('demo.rami').id,
  nour = identities.get('demo.nour').id;
const marker = (await pool.query('SELECT 1 FROM public.community_demo_marker'))
  .rowCount;
if (!marker) {
  const art = new URL(
    '../../../balamandian/assets/onboarding/images/',
    import.meta.url,
  );
  const asset = async (user, file) =>
    (await media.upload(user, await readFile(new URL(file, art)), 'image/png'))
      .id;
  const feed = [
    [
      'd1000000-0000-4000-8000-000000000001',
      rami,
      'The light over Al Koura right before the last lecture.',
      'onboarding-main-campus.png',
    ],
    [
      'd1000000-0000-4000-8000-000000000002',
      nour,
      'A table by the window makes the reading go a little faster.',
      'onboarding-library-evening.png',
    ],
    [
      'd1000000-0000-4000-8000-000000000003',
      aya,
      'Good to see so many new faces at the campus fair.',
      'onboarding-community-fair.png',
    ],
  ];
  for (const [id, owner, caption, file] of feed)
    if (!(await repo.feed.detail(owner, id)))
      await repo.publish(
        owner,
        id,
        'post',
        caption,
        [await asset(owner, file)],
        false,
      );
  await pool.query(
    'INSERT INTO public.user_follow(follower_id,following_id) VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING',
    [aya, rami, nour],
  );
  await repo.addComment(
    nour,
    feed[0][0],
    'd2000000-0000-4000-8000-000000000001',
    'That’s my favourite spot after class.',
    null,
  );
  await repo.interact(rami, feed[2][0], 'like', true);
  await pool.query('INSERT INTO public.community_demo_marker DEFAULT VALUES');
}

for (const [owner, caption, path] of [
  [aya, 'The fair in full swing', 'onboarding-community-fair.png'],
  [rami, 'A few minutes of campus calm.', 'onboarding-main-campus.png'],
  [nour, 'Library lights on.', 'onboarding-library-evening.png'],
]) {
  if ((await repo.feed.stories(owner)).some((v) => v.author.id === owner))
    continue;
  const photo = await readFile(
    new URL(
      `../../../balamandian/assets/onboarding/images/${path}`,
      import.meta.url,
    ),
  );
  await repo.publish(
    owner,
    randomUUID(),
    'story',
    caption,
    [(await media.upload(owner, photo, 'image/png')).id],
    false,
  );
}

const mira = identities.get('demo.mira').id;
const sami = identities.get('demo.sami').id;
const lina = identities.get('demo.lina').id;
const carousel = 'd3000000-0000-4000-8000-000000000001';
const root = 'd2000000-0000-4000-8000-000000000001';
const campus = 'onboarding/images/onboarding-main-campus.png';
const library = 'onboarding/images/onboarding-library-evening.png';
const fair = 'onboarding/images/onboarding-community-fair.png';
const coffee = 'marketplace/images/coffee.jpg';
const books = 'marketplace/images/books.jpg';

const fixturePhoto = async (owner, file, width, height) => {
  const bytes = await readFile(
    new URL(`../../../balamandian/assets/${file}`, import.meta.url),
  );
  const png = await sharp(bytes)
    .resize(width, height, { fit: 'cover' })
    .png()
    .toBuffer();
  return (await media.upload(owner, png, 'image/png')).id;
};
const posts = [
  [
    rami,
    'From the first coffee to the last lecture. Three frames from a day around Al Koura.',
    [campus, library, coffee],
  ],
  [
    aya,
    'The best part of the fair was seeing the clubs share one courtyard.',
    [fair, campus],
  ],
  [mira, 'The view from the quiet floor before the library closes.', [library]],
  [sami, 'We have a whole table of books for the exchange this week.', [books]],
  [lina, 'Espresso and a ten-minute break between labs.', [coffee]],
  [
    nour,
    'Finished the reading list and picked up two books for the weekend.',
    [books],
  ],
  [rami, 'Took the long way to class for this light.', [campus]],
  [mira, 'A good spot to catch up after a morning seminar.', [coffee]],
  [
    aya,
    'Everyone who helped take down the stalls stayed for one last photo.',
    [fair],
  ],
  [
    sami,
    'Back on campus early enough to have the courtyard to myself.',
    [campus],
  ],
  [nour, 'Found a seat by the windows for the afternoon.', [library]],
  [
    lina,
    'A few snapshots from helping at the student society table.',
    [fair, coffee],
  ],
  [rami, 'Getting some work done before the club meeting.', [library]],
  [mira, 'How is it already time to start the next chapter?', [books]],
  [sami, 'Coffee outdoors is worth walking a little farther.', [coffee]],
  [aya, 'Bookmarking the small moments before finals.', [campus]],
  [lina, 'The courtyard gets a second life once lectures end.', [fair]],
  [nour, 'Revising with the windows open before sunset.', [library]],
  [mira, 'A welcome pause between rehearsal and the library.', [coffee]],
  [rami, 'Some afternoon light from the walk home.', [campus]],
  [
    sami,
    'Still looking for a copy of the history reader for next week.',
    [books],
  ],
];
for (const [index, [owner, caption, photos]] of posts.entries()) {
  const id = `d3000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
  const exists = await pool.query(
    'SELECT 1 FROM public.community_entry WHERE id=$1',
    [id],
  );
  if (exists.rowCount) continue;
  const images = [];
  for (const [number, file] of photos.entries()) {
    const [width, height] = [
      [1032, 720],
      [720, 1000],
      [840, 840],
    ][(index + number) % 3];
    images.push(await fixturePhoto(owner, file, width, height));
  }
  await repo.publish(owner, id, 'post', caption, images, false);
  await pool.query(
    "UPDATE public.community_entry SET created_at=now()-$2*interval '1 hour' WHERE id=$1",
    [id, index === 0 ? 0 : index + 1],
  );
}

const repliesSeeded = await pool.query(
  'SELECT 1 FROM public.community_comment WHERE id=$1',
  ['d2000000-0000-4000-8000-000000000005'],
);
if (!repliesSeeded.rowCount) {
  const profiles = new ProfileRepository(pool);
  const ramiPost = 'd1000000-0000-4000-8000-000000000001';
  const ayaPost = 'd1000000-0000-4000-8000-000000000003';
  await repo.addComment(
    rami,
    ramiPost,
    'd2000000-0000-4000-8000-000000000002',
    'Come by a little earlier next time. The light changes so quickly.',
    root,
  );
  await repo.addComment(
    mira,
    ramiPost,
    'd2000000-0000-4000-8000-000000000003',
    'Agreed. I pass it on my way back from the studio.',
    root,
  );
  await repo.addComment(
    rami,
    ayaPost,
    'd2000000-0000-4000-8000-000000000004',
    'I spotted our table in the second row!',
    null,
  );
  await repo.addComment(
    nour,
    ayaPost,
    'd2000000-0000-4000-8000-000000000005',
    'Save me a place at the next one, @demo.aya.',
    null,
  );
  await repo.interact(nour, ayaPost, 'like', true);
  await repo.interact(aya, carousel, 'save', true);
  await profiles.follow(rami, aya, true);
  await social.settings(aya, { privateAccount: true });
  await profiles.follow(sami, aya, true);
  await profiles.follow(lina, aya, true);
  await profiles.follow(aya, mira, true);
  await pool.query(
    "UPDATE public.community_notification SET updated_at=now()-interval '1 day' WHERE recipient_id=$1 AND kind='like'",
    [aya],
  );
}

const app = createApp(
  auth,
  createMarketplaceDependencies(pool).service,
  createProfileDependencies(pool, sis).service,
  { repository: repo, media, social, notifications },
);
const server = createServer(app);
notifications.start();
server.listen(3101, '127.0.0.1', () =>
  console.info(
    'Fixture API listening on loopback port 3101. See Docs/community-messaging.md for accounts.',
  ),
);
const cleanup = setInterval(
  () =>
    void media
      .cleanup()
      .catch(() => console.error('Demo media cleanup will retry.')),
  60_000,
);
cleanup.unref();
function stop() {
  clearInterval(cleanup);
  notifications.close();
  server.closeAllConnections();
  server.close(() => void Promise.all([pool.end(), listener.end()]));
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
