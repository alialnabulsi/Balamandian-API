import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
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
import { MessagingRepository } from '../../dist/modules/messaging/messaging.repository.js';
import { MessagingGroups } from '../../dist/modules/messaging/messaging.groups.js';
import { MessagingPresence } from '../../dist/modules/messaging/messaging.presence.js';
import { AcademicSpaces } from '../../dist/modules/academic/academic.spaces.js';
import { AcademicItems } from '../../dist/modules/academic/academic.items.js';
import { CallingRepository } from '../../dist/modules/calling/calling.repository.js';
import { callingIce } from '../../dist/modules/calling/calling.routes.js';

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

const chats = new MessagingRepository(pool);
const groups = new MessagingGroups(pool);
const campusGroup = 'e2000000-0000-4000-8000-000000000001';
const studioGroup = 'e2000000-0000-4000-8000-000000000002';
const chatSeed = async (sender, id, number, message = {}) =>
  chats.send(
    sender,
    id,
    `e3000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
    {
      text: '',
      images: [],
      replyId: null,
      referenceId: null,
      referenceKind: null,
      forwardId: null,
      ...message,
    },
  );
if (
  !(
    await pool.query('SELECT 1 FROM public.chat_message WHERE id=$1', [
      'e3000000-0000-4000-8000-000000000001',
    ])
  ).rowCount
) {
  const direct = (await chats.direct(aya, rami)).id;
  if ((await chats.queries.thread(aya, direct)).requestState === 'pending') {
    await chatSeed(aya, direct, 40, {
      text: 'Could we plan a photo walk this week?',
    });
    await chats.request(rami, direct, true);
  }
  const opening = await chatSeed(rami, direct, 11, {
    text: 'Hey Aya! Did you find a place to meet for the photo walk?',
  });
  await chatSeed(aya, direct, 12, {
    text: 'Let’s meet outside the library after the last lecture. The light is best there.',
  });
  await chatSeed(aya, direct, 13, {
    text: 'This is the corner I meant.',
    referenceId: carousel,
    referenceKind: 'post',
  });
  await chatSeed(rami, direct, 14, {
    text: 'Perfect. I’ll bring the small tripod.',
    replyId: opening.id,
  });
  const libraryImage = await fixturePhoto(rami, library, 1032, 720);
  await chatSeed(rami, direct, 1, {
    text: 'I passed by on the way home. Look at the library lights!',
    images: [libraryImage],
  });
  await chats.messageAction(
    aya,
    direct,
    'e3000000-0000-4000-8000-000000000014',
    'react',
    '❤️',
  );
  await chats.configure(aya, direct, { pinned: true });

  const lab = (await chats.direct(aya, nour)).id;
  if ((await chats.queries.thread(aya, lab)).requestState === 'pending') {
    await chatSeed(aya, lab, 41, {
      text: 'A quick question about the book exchange.',
    });
    await chats.request(nour, lab, true);
  }
  await chatSeed(nour, lab, 21, {
    text: 'The book exchange table is still open at four.',
  });
  await chatSeed(aya, lab, 22, {
    text: 'Thanks! I’ll bring my copy after class.',
  });
  await chats.configure(aya, lab, { muted: true });

  const request = (await chats.direct(lina, aya)).id;
  await chatSeed(lina, request, 31, {
    text: 'Hi Aya! I’m helping with the campus fair. Would you mind sharing the club schedule?',
  });

  const badge = await fixturePhoto(aya, campus, 840, 840);
  await groups.create(
    aya,
    campusGroup,
    {
      title: 'Campus Photo Walk',
      description:
        'Photo walks, warm light and a place to share our favorite corners of Al Koura.',
      image: badge,
    },
    [rami, nour],
  );
  await groups.respond(rami, campusGroup, true);
  await groups.respond(nour, campusGroup, true);
  await groups.manage(aya, campusGroup, rami, 'admin');
  const plan = await chatSeed(aya, campusGroup, 51, {
    text: 'Thursday at 4:30 outside the library. Bring a camera or your phone.',
  });
  await chats.messageAction(aya, campusGroup, plan.id, 'pin', true);
  await chatSeed(rami, campusGroup, 52, {
    text: 'I can show everyone the courtyard before we head out.',
  });
  await chatSeed(nour, campusGroup, 53, {
    text: 'Count me in! @demo.aya should we get a few photos for the student society too?',
  });
  await chatSeed(aya, campusGroup, 54, {
    text: 'Yes. I’ll share the best shots with the group afterwards.',
  });
  await groups.create(
    rami,
    studioGroup,
    {
      title: 'Friday Studio',
      description: 'A small group for the student photography exhibition.',
      image: null,
    },
    [aya],
  );
}

const spaces = new AcademicSpaces(pool);
const academic = new AcademicItems(pool, media);
const labRoom = 'e4000000-0000-4000-8000-000000000001';
if (
  !(
    await pool.query('SELECT 1 FROM public.chat_conversation WHERE id=$1', [
      labRoom,
    ])
  ).rowCount
) {
  await pool.query(`INSERT INTO public.academic_department VALUES
    (9001,'CS','Computer Science','FAS',true),(9002,'ENG','Engineering','FOE',true)
    ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO public.academic_course VALUES
    ('CS201','Data Structures',true),('CS220','Database Systems',true),('ENG210','Engineering Design',true) ON CONFLICT DO NOTHING`);
  await pool.query(
    `INSERT INTO public.academic_course_department VALUES ('CS201',9001),('CS220',9001),('ENG210',9002) ON CONFLICT DO NOTHING`,
  );
  const channel = (
    await pool.query(
      "SELECT moderation.channel(9001,'Computer Science','Department announcements, events, and student discussion.','Fictional demo setup') AS id",
    )
  ).rows[0].id;
  await pool.query(
    "SELECT moderation.channel_role($1,$2,true,'Fictional demo setup')",
    [channel, rami],
  );
  await spaces.join(aya, channel);
  await spaces.join(nour, channel);
  const picture = await fixturePhoto(rami, library, 640, 640);
  await groups.configure(rami, channel, { image: picture });
  const welcome = await chatSeed(rami, channel, 601, {
    section: 'announcement',
    text: 'Welcome to Computer Science. Use this channel for department announcements, lab hours, and campus events.',
  });
  await chats.messageAction(rami, channel, welcome.id, 'pin', true);
  await chatSeed(rami, channel, 602, {
    section: 'announcement',
    text: 'Open lab this Thursday. Bring one question about your assignment and meet the tutors in the library at 3:30 PM.',
  });
  await chatSeed(nour, channel, 603, {
    text: 'Will there be a short review on graph traversal at the open lab?',
  });
  await chatSeed(rami, channel, 604, {
    text: 'Yes. We will work through breadth-first search as a group.',
  });
  await pool.query(
    "SELECT moderation.channel(9002,'Engineering','News from the department and upcoming project showcases.','Fictional demo setup')",
  );
  await spaces.create(
    aya,
    labRoom,
    'CS201',
    'Data Structures Lab',
    'Practice traversal, compare solutions, and keep notes from the weekly lab.',
    await fixturePhoto(aya, library, 640, 640),
  );
  await spaces.join(rami, labRoom);
  await spaces.join(nour, labRoom);
  await chatSeed(aya, labRoom, 605, {
    section: 'announcement',
    text: 'Before our next session, read the graph traversal guide in Resources and try question 3.',
  });
  await chatSeed(nour, labRoom, 606, {
    text: 'I added a question about when to mark a vertex as visited.',
  });
  const itemId = (number) =>
    `e5000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
  await academic.upload(
    aya,
    labRoom,
    itemId(1),
    'Graph traversal guide.txt',
    'text/plain',
    Buffer.from(
      'GRAPH TRAVERSAL\n\nBreadth-first search uses a queue. Mark vertices when they are enqueued.\nDepth-first search uses a stack or recursion.',
    ),
    'Graph traversal guide',
    'A quick reference for the lab.',
  );
  await academic.modify(aya, labRoom, itemId(1), 'pin', true);
  await academic.upload(
    rami,
    labRoom,
    itemId(2),
    'Practice checklist.txt',
    'text/plain',
    Buffer.from('Trace BFS.\nCompare DFS.\nDiscuss time and space complexity.'),
    'Practice checklist',
    'For the next group session.',
  );
  const publish = (author, number, kind, title, body, options = {}) =>
    academic.publish(author, labRoom, itemId(number), {
      kind,
      title,
      body,
      parent: null,
      startsAt: null,
      location: null,
      ...options,
    });
  await publish(
    aya,
    3,
    'note',
    'What makes a traversal linear?',
    'Each vertex enters the queue once. With adjacency lists, every edge is examined a bounded number of times, so the work is O(V + E).',
  );
  await publish(
    nour,
    4,
    'question',
    'When should BFS mark a vertex visited?',
    'Do we mark it when we add it to the queue, or when we take it out?',
  );
  await publish(
    rami,
    5,
    'answer',
    '',
    'Mark it when it enters the queue. That prevents two parents from adding the same vertex.',
    { parent: itemId(4) },
  );
  await academic.modify(nour, labRoom, itemId(4), 'resolve', itemId(5));
  await publish(
    aya,
    6,
    'session',
    'Graph traversal practice',
    'Bring one example of a graph you found difficult.',
    {
      startsAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      location: 'Main Library · Group study table',
    },
  );
  await spaces.create(
    nour,
    'e4000000-0000-4000-8000-000000000002',
    'CS220',
    'Database Systems Review',
    'A place to prepare for the database lab and collect SQL examples.',
    null,
  );
}

const calls = new CallingRepository(pool);
const app = createApp(
  auth,
  createMarketplaceDependencies(pool).service,
  createProfileDependencies(pool, sis).service,
  { repository: repo, media, social, notifications },
  {
    repository: chats,
    groups,
    presence: new MessagingPresence(),
    signals: notifications,
    academic: { spaces, items: academic },
    calling: { repository: calls, ice: callingIce() },
  },
);
const server = createServer(app);
notifications.start();
server.listen(3101, '127.0.0.1', () =>
  console.info(
    'Fixture API listening on loopback port 3101. See Docs/community-messaging.md for accounts.',
  ),
);
const cleanup = setInterval(() => {
  void media
    .cleanup()
    .catch(() => console.error('Demo media cleanup will retry.'));
  void academic
    .maintain()
    .catch(() => console.error('Demo academic maintenance will retry.'));
}, 60_000);
cleanup.unref();
const checkCalls = setInterval(
  () =>
    void calls
      .maintain()
      .catch(() => console.error('Demo call maintenance will retry.')),
  5000,
);
checkCalls.unref();
function stop() {
  clearInterval(cleanup);
  clearInterval(checkCalls);
  notifications.close();
  server.closeAllConnections();
  server.close(() => void Promise.all([pool.end(), listener.end()]));
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
