import type { PoolClient } from 'pg';
import { digest, expoId, requireExpo, type Identity } from './identity.js';
import {
  attachManaged,
  photos,
  reserveCommunity,
  reserveManaged,
  shopPhotos,
  type mediaInventory,
  type Upload,
} from './media.js';

type Row = Record<string, unknown>;
type Tables = Map<string, { key: string; records: Row[] }>;

function collect(tables: Tables, table: string, row: Row, key = 'id') {
  if (!tables.has(table)) tables.set(table, { key, records: [] });
  tables.get(table)!.records.push(row);
}

export async function insertRows(db: PoolClient, tables: Tables) {
  const inserted: Record<string, number> = {};
  for (const [table, { key, records }] of tables) {
    if (!records.length) continue;
    const columns = Object.keys(records[0]!).join(',');
    const result = await db.query(
      'INSERT INTO public.' +
        table +
        '(' +
        columns +
        ') SELECT ' +
        columns +
        ' FROM jsonb_populate_recordset(NULL::public.' +
        table +
        ',$1::jsonb) ON CONFLICT(' +
        key +
        ') DO NOTHING',
      [JSON.stringify(records)],
    );
    inserted[table] = result.rowCount ?? 0;
  }
  return inserted;
}

const topics = [
  [
    'Expo practice',
    'Try explaining your project in 90 seconds without slides.',
    'Explain the problem before the technical details.',
  ],
  [
    'Quiet study',
    'I’m comparing quiet spots for reading between classes. وين بتحبّوا تدرسوا؟',
    'A table away from the entrance makes a difference.',
  ],
  [
    'Statistics review',
    'For probability practice, write the sample space before touching the calculator.',
    'Checking the complementary event often makes the arithmetic shorter.',
  ],
  [
    'Design feedback',
    'What is one thing you would change in the first screen of a student app?',
    'I’d show one clear next action and test it with someone new.',
  ],
  [
    'Pickup sports',
    'Anyone up for an easy pickup game after class? All skill levels welcome.',
    'Let’s start with a short warmup and rotate teams.',
  ],
  [
    'Group projects',
    'Our group switched to a one-page handoff for each task. It made reviews smoother.',
    'We add the open question and the next owner at the end.',
  ],
  [
    'Reading group',
    'Bring one quote or one question to discuss. ملخّص صغير بيكفّي.',
    'I’ll bring the paragraph I most disagreed with.',
  ],
  [
    'Presentation tips',
    'For an Expo poster, what can a visitor understand while walking past?',
    'Give the result more space than the setup.',
  ],
  [
    'Budget lunches',
    'Looking for ideas for a packed lunch on days with back-to-back classes.',
    'A sandwich plus fruit travels better than a hot meal.',
  ],
  [
    'Code review',
    'My favorite review question is: what breaks if this input is empty?',
    'A small example usually answers faster than a long explanation.',
  ],
  [
    'Commuter routines',
    'What do you keep in your bag for a long day on campus?',
    'A charger, a small notebook and water are my essentials.',
  ],
  [
    'Language practice',
    'خلّينا نجرّب نشرح فكرة من المحاضرة بالعربي وبالإنكليزي.',
    'Trying both languages helped me spot the term I hadn’t understood.',
  ],
  [
    'Study breaks',
    'Some days a ten-minute walk does more for my focus than a second coffee.',
    'I set a timer and leave my screen behind.',
  ],
] as const;
const responses = [
  'That’s a good starting point. What would you try first?',
  'I’m adding this to our study group’s discussion for next time.',
  'فكرة حلوة، منجرّبها الأسبوع الجايي ومنشارك النتيجة.',
];

type MediaPlan = {
  uploads: Upload[];
  attach(db: PoolClient): Promise<void>;
};

export async function planContent(
  db: PoolClient,
  accounts: Identity[],
  media: Awaited<ReturnType<typeof mediaInventory>>,
  batch: string,
) {
  const background = accounts.filter(
    (entry) =>
      entry.classification === 'background' && entry.roles[0] === 'student',
  );
  const member = (index: number) => background[index % background.length]!.id;
  const tables: Tables = new Map();
  const add = (table: string, row: Row, key?: string) =>
    collect(tables, table, row, key);
  const attachments: MediaPlan[] = [];
  const now = Date.now();
  const ago = (hours: number) => new Date(now - hours * 3600000).toISOString();

  for (const [i, [name, bytes]] of [...media.avatars].entries()) {
    const owner = member(i);
    if (
      (
        await db.query('SELECT 1 FROM public.user_avatar WHERE user_id=$1', [
          owner,
        ])
      ).rowCount
    )
      continue;
    const reserved = await reserveManaged(
      db,
      owner,
      'avatar',
      'avatar/' + name + '/' + owner,
      bytes,
    );
    attachments.push({
      uploads: [reserved.upload],
      async attach(client) {
        // Respect a profile image the member uploaded while the seeder was preparing media.
        const result = await client.query(
          'INSERT INTO public.user_avatar(user_id,object_id) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING',
          [owner, reserved.id],
        );
        if (result.rowCount)
          await attachManaged(client, reserved.id, 'avatar', owner);
      },
    });
  }

  const posts = [
    ...photos.map(([photo, caption], i) => ({
      key: 'photo/' + photo,
      caption,
      photo,
      topic: i,
    })),
    ...topics.flatMap(([title, body, tip], i) => [
      { key: 'tip/' + i, caption: title + '\n' + body, photo: '', topic: i },
      {
        key: 'response/' + i,
        caption: title + '\nOne thing that helped me this week: ' + tip,
        photo: '',
        topic: i,
      },
      {
        key: 'prompt/' + i,
        caption:
          'Study group prompt — ' +
          title +
          '\nWhat worked for you, and what would you change?',
        photo: '',
        topic: i,
      },
    ]),
  ];
  async function publication(
    key: string,
    author: string,
    caption: string,
    photo: string,
    i: number,
    story: boolean,
  ) {
    const id = expoId(key);
    const prior = await db.query<{ author_id: string; kind: string }>(
      'SELECT author_id,kind FROM public.community_entry WHERE id=$1',
      [id],
    );
    const kind = story ? 'story' : 'post';
    requireExpo(
      !prior.rowCount ||
        (prior.rows[0]?.author_id === author && prior.rows[0].kind === kind),
      'An existing Community entry conflicts with the Expo plan.',
    );
    add('community_entry', {
      id,
      author_id: author,
      kind,
      caption,
      created_at: ago(story ? i / 8 : i * 4 + 1),
      expires_at: story ? ago(i / 8 - 24) : null,
    });
    const image = media.images.get(photo);
    if (prior.rowCount || !image) return prior.rowCount ? null : id;
    const reservation = await reserveCommunity(db, key, author, image);
    attachments.push({
      uploads: reservation.uploads,
      async attach(client) {
        const result = await client.query(
          'UPDATE public.community_media SET entry_id=$1,position=0,ready=true WHERE id=$2 AND owner_id=$3 AND entry_id IS NULL',
          [id, reservation.id, author],
        );
        requireExpo(
          result.rowCount,
          'A Community image reservation is no longer available.',
        );
      },
    });
    return id;
  }

  for (const [i, post] of posts.entries()) {
    const author = member(i);
    const entry = await publication(
      'post/' + post.key,
      author,
      post.caption,
      post.photo,
      i,
      false,
    );
    if (!entry) continue;
    for (let j = 1; j <= 3; j++) {
      add('community_comment', {
        id: expoId('comment/' + post.key + '/' + j),
        entry_id: entry,
        author_id: member(i + j * 7),
        body: j === 1 ? topics[post.topic]![2] : responses[(i + j) % 3]!,
        created_at: ago(i * 4 + 1 - j / 12),
      });
    }
    for (let j = 1; j <= 6; j++) {
      add(
        'community_reaction',
        {
          entry_id: entry,
          user_id: member(i + j * 3),
          created_at: ago(i * 4 + 0.5),
        },
        'entry_id,user_id',
      );
    }
  }
  const storyPhotos = photos.filter(([key]) => media.images.has(key));
  for (let i = 0; i < (storyPhotos.length ? 20 : 0); i++) {
    const [photo, caption] = storyPhotos[i % storyPhotos.length]!;
    const author = member(i);
    add(
      'community_preferences',
      { user_id: author, story_audience: 'members' },
      'user_id',
    );
    await publication(
      'story/' + batch + '/' + i,
      author,
      caption,
      photo,
      i,
      true,
    );
  }
  for (let i = 0; i < background.length; i++) {
    for (let j = 1; j <= 7; j++) {
      add(
        'user_follow',
        {
          follower_id: member(i),
          following_id: member(i + j),
          created_at: ago(96 + i),
        },
        'follower_id,following_id',
      );
    }
  }

  const categories = new Map<string, string>();
  for (const [i, [photo, name, genre, description]] of shopPhotos.entries()) {
    if (!categories.has(genre)) {
      const category = expoId('category/' + genre);
      categories.set(genre, category);
      add('marketplace_category', {
        id: category,
        name: 'Expo ' + genre,
        slug: 'expo-' + genre.toLowerCase(),
        icon_key:
          genre === 'Stationery'
            ? 'shopping'
            : genre === 'Coffee'
              ? 'coffee'
              : 'restaurant',
        sort_order: 80 + categories.size,
      });
    }
    const place = expoId('place/' + name);
    add('marketplace_place', {
      id: place,
      category_id: categories.get(genre),
      name,
      slug: 'expo-' + name.toLowerCase().replaceAll(' ', '-'),
      description: description + ' Synthetic Expo listing.',
      address: 'Koura area · Expo demonstration listing',
    });
    const image = media.images.get(photo);
    if (
      image &&
      !(
        await db.query('SELECT 1 FROM public.marketplace_place WHERE id=$1', [
          place,
        ])
      ).rowCount
    ) {
      const reserved = await reserveManaged(
        db,
        null,
        'marketplace',
        'place/' + place,
        image.original,
      );
      attachments.push({
        uploads: [reserved.upload],
        async attach(client) {
          const updated = await client.query(
            'UPDATE public.marketplace_place SET cover_object_id=$2 WHERE id=$1 AND cover_object_id IS NULL AND cover_image_url IS NULL',
            [place, reserved.id],
          );
          if (updated.rowCount)
            await attachManaged(client, reserved.id, 'marketplace', null);
        },
      });
    }
    add('marketplace_place_post', {
      id: expoId('place/news/' + name),
      place_id: place,
      post_type: 'news',
      title: 'Between-class stop',
      body: description,
      starts_at: ago(24),
      ends_at: null,
    });
    for (let j = 0; j < 8; j++) {
      add(
        'marketplace_rating',
        {
          user_id: member(i * 9 + j),
          place_id: place,
          rating: 3 + ((i + j * 2) % 3),
          created_at: ago(30 + j),
          updated_at: ago(30 + j),
        },
        'user_id,place_id',
      );
    }
  }

  return { tables, attachments };
}

export async function academicContent(db: PoolClient, accounts: Identity[]) {
  const tables: Tables = new Map();
  const students = accounts.filter(
    (entry) =>
      entry.classification === 'background' && entry.roles[0] === 'student',
  );
  const { rows: catalog } = await db.query<{ code: string; name: string }>(
    'SELECT code,name FROM public.academic_course WHERE active ORDER BY code',
  );
  const { rows: departments } = await db.query<{ id: number; name: string }>(
    'SELECT id,name FROM public.academic_department WHERE active ORDER BY id',
  );
  const preferred = [
    'CSIS 200',
    'CSIS 215',
    'CSIS 216',
    'CSIS 270',
    'MATH 200',
    'MATH 202',
    'MATH 246',
    'ACCT 210',
    'MGMT 220',
    'MRKT 220',
  ];
  const normalizeCode = (code: string) =>
    code.toUpperCase().replaceAll(' ', '');
  const byCode = new Map(
    catalog.map((course) => [normalizeCode(course.code), course]),
  );
  const courses = preferred.map((code) => byCode.get(normalizeCode(code)));
  requireExpo(
    courses.every(Boolean) && departments.length > 0,
    'The authoritative SIS Expo course catalog is incomplete.',
  );
  const spaces: {
    key: string;
    title: string;
    subject: string;
    kind: string;
    course: string | null;
    department: number | null;
  }[] = courses.map((course) => ({
    key: course!.code,
    title: course!.code + ' · Expo study room',
    subject: course!.name,
    kind: 'study',
    course: course!.code,
    department: null,
  }));
  for (const dept of departments) {
    const key = 'dept/' + dept.id;
    const result = await db.query<{ id: string }>(
      "SELECT id FROM public.chat_conversation WHERE kind='channel' AND department_id=$1 AND closed_at IS NULL",
      [dept.id],
    );
    if (result.rowCount && result.rows[0]?.id !== expoId('space/' + key))
      continue;
    spaces.push({
      key,
      title: (dept.name + ' · Expo discussion').slice(0, 80),
      subject: dept.name,
      kind: 'channel',
      course: null,
      department: dept.id,
    });
  }
  for (const [i, space] of spaces.entries()) {
    const id = expoId('space/' + space.key);
    const owner =
      students[
        Number.parseInt(digest(space.key).slice(0, 8), 16) % students.length
      ]!.id;
    const prior = await db.query<{
      initiator_id: string;
      kind: string;
      course_code: string | null;
      department_id: number | null;
    }>(
      'SELECT initiator_id,kind,course_code,department_id FROM public.chat_conversation WHERE id=$1',
      [id],
    );
    requireExpo(
      !prior.rowCount ||
        (prior.rows[0]?.initiator_id === owner &&
          prior.rows[0].kind === space.kind &&
          prior.rows[0].course_code === space.course &&
          prior.rows[0].department_id === space.department),
      'An academic space conflicts with the Expo plan.',
    );
    if (prior.rowCount) continue;
    const count = space.kind === 'study' ? 12 : 6;
    const participants = [
      ...new Set([
        owner,
        students[(i + 13) % students.length]!.id,
        students[(i + 25) % students.length]!.id,
      ]),
    ];
    const latest = Date.now() - i * 2700000;
    collect(tables, 'chat_conversation', {
      id,
      kind: space.kind,
      initiator_id: owner,
      title: space.title,
      description:
        'Join for student-led questions, study tips and Expo practice for ' +
        space.subject +
        '.',
      course_code: space.course,
      department_id: space.department,
      last_seq: count,
      activity_at: new Date(latest).toISOString(),
    });
    for (const [index, user] of participants.entries()) {
      collect(
        tables,
        'chat_member',
        {
          conversation_id: id,
          user_id: user,
          role: index ? 'member' : 'owner',
          read_seq: count,
          delivered_seq: count,
        },
        'conversation_id,user_id',
      );
    }
    for (let j = 0; j < count; j++) {
      const topic = topics[(i + Math.floor(j / 2)) % topics.length]!;
      collect(tables, 'chat_message', {
        id: expoId('message/' + space.key + '/' + j),
        conversation_id: id,
        seq: j + 1,
        sender_id: participants[j % participants.length],
        body: j
          ? topic[j % 2 ? 2 : 1]
          : 'Welcome to the Expo discussion for ' +
            space.subject +
            '. Bring one question or one example from your study session.',
        created_at: new Date(latest - (count - j - 1) * 1800000).toISOString(),
      });
    }
    if (space.kind !== 'study') continue;
    const subject = space.subject;
    const prompt = topics[(i + 2) % topics.length]!;
    const academicStart = latest - 12 * 3600000;
    const question = expoId('question/' + space.key);
    for (const [j, [kind, title, body, parent]] of [
      [
        'question',
        'What should we practice first?',
        'Which exercise would help us explain ' +
          subject +
          ' to a new student?',
        null,
      ],
      [
        'answer',
        'Begin with a worked example',
        'Start with a short problem and write down each assumption before solving it.',
        question,
      ],
      ['note', 'Session recap', prompt[2], null],
      [
        'note',
        'Review checklist',
        'Pick one concept from ' +
          subject +
          ', write an example, and explain where the example stops working.',
        null,
      ],
      [
        'note',
        'ملاحظات للمراجعة',
        'كل شخص بيحضّر سؤال صغير ومنجرّب نجاوب عليه سوا.',
        null,
      ],
    ].entries()) {
      collect(tables, 'academic_item', {
        id: j ? expoId('item/' + space.key + '/' + j) : question,
        conversation_id: id,
        author_id: participants[j % participants.length],
        kind,
        title,
        body,
        parent_id: parent,
        filename: null,
        mime: null,
        file_size: null,
        file_data: null,
        file_hash: null,
        created_at: new Date(academicStart + j * 600000).toISOString(),
      });
    }
    for (const [j, heading] of [
      'Peer review worksheet',
      'Practice session checklist',
    ].entries()) {
      const body = Buffer.from(
        subject +
          '\n' +
          heading +
          '\n\n' +
          prompt[1] +
          '\n1. Bring a short example.\n2. Explain each step to a partner.\n3. Write the next question before leaving.\n',
      );
      collect(tables, 'academic_item', {
        id: expoId('resource/' + space.key + '/' + j),
        conversation_id: id,
        author_id: owner,
        kind: 'resource',
        title: heading,
        body: 'Student-created Expo study aid.',
        parent_id: null,
        filename: heading + '.txt',
        mime: 'text/plain',
        file_size: body.length,
        file_data: '\\x' + body.toString('hex'),
        file_hash: digest(body),
        created_at: new Date(academicStart + (j + 5) * 600000).toISOString(),
      });
    }
  }
  return tables;
}
