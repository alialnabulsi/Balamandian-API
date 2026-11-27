import { syncCatalog } from '../../dist/modules/academic/academic.catalog.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { createDatabasePool } from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import {
  SisAcademicsAdapter,
  createSisAcademicPool,
} from '../../dist/integrations/sis/sis.academics.js';
import { SchedulerRepository } from '../../dist/modules/scheduler/scheduler.repository.js';
import { generateSchedules } from '../../dist/modules/scheduler/scheduler.generator.js';
test('read-only adapter works against the original 25-table SIS schema and app cache', async (t) => {
  const config = readDatabaseConfig(),
    database = 'balamandian_sis_' + randomUUID().replaceAll('-', '') + '_test';
  assert.match(database, /^balamandian_sis_[a-f0-9]{32}_test$/);
  assert.notEqual(database, config.database);
  const admin = createDatabasePool(config);
  let pool,
    reader,
    created = false;
  t.after(async () => {
    await reader?.end();
    await pool?.end();
    try {
      if (
        created &&
        /^balamandian_sis_[a-f0-9]{32}_test$/.test(database) &&
        database !== config.database
      )
        await admin.query('DROP DATABASE "' + database + '"');
    } finally {
      await admin.end();
    }
  });
  await admin.query('CREATE DATABASE "' + database + '"');
  created = true;
  pool = createDatabasePool({ ...config, database });
  await pool.query(
    await readFile(
      new URL('../fixtures/sis-original.sql', import.meta.url),
      'utf8',
    ),
  );
  const url = new URL('postgresql://localhost');
  url.hostname = config.host;
  url.port = String(config.port);
  url.username = config.user;
  url.password = config.password;
  url.pathname = '/' + database;
  reader = createSisAcademicPool({ SIS_DATABASE_URL: url.toString() });
  await t.test(
    'session is read only and original schema has no added academic tables',
    async () => {
      assert.equal(
        (await reader.query('SHOW default_transaction_read_only')).rows[0]
          .default_transaction_read_only,
        'on',
      );
      await assert.rejects(
        reader.query(
          "INSERT INTO campus(campus_code,name)VALUES('FORBIDDEN','Forbidden')",
        ),
        { code: '25006' },
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
          )
        ).rows[0].count,
        '25',
      );
      assert.equal(
        (
          await pool.query(
            "SELECT to_regclass('public.student_academic_summary') AS missing",
          )
        ).rows[0].missing,
        null,
      );
    },
  );
  await pool.query(`INSERT INTO campus(campus_code,name)VALUES('TEST','Test');INSERT INTO faculty(faculty_code,name)VALUES('TEST','Test');INSERT INTO department(faculty_id,department_code,name)VALUES(1,'TEST','Test');INSERT INTO program(program_code,department_id,name,degree_level)VALUES('TEST',1,'Test','bachelor');
 INSERT INTO sis_user(user_id,password_hash,email,first_name,last_name)VALUES('FIRST','not-a-password','first@example.invalid','Test','First'),('SECOND','not-a-password','second@example.invalid','Test','Second'),('TEACHER','not-a-password','teacher@example.invalid','Test','Teacher');INSERT INTO sis_user_role(user_id,role_code)VALUES('FIRST','student'),('SECOND','student'),('TEACHER','instructor');INSERT INTO student(user_id,campus_id,admission_year)VALUES('FIRST',1,2026),('SECOND',1,2026);INSERT INTO instructor(user_id,department_id)VALUES('TEACHER',1);INSERT INTO student_program(student_user_id,program_id)VALUES('FIRST',1);INSERT INTO course(course_code,name,credits)VALUES('OLD','Previous course',3),('NEW','Next course',3);INSERT INTO program_course(program_id,course_code)VALUES(1,'OLD'),(1,'NEW');INSERT INTO course_prerequisite(course_code,required_course_code)VALUES('NEW','OLD');
 INSERT INTO semester(term,academic_year,starts_on,ends_on)VALUES('fall',2026,'2026-09-01','2026-12-31'),('spring',2027,'2027-01-04','2027-05-31');INSERT INTO section(course_code,semester_id,campus_id,section_number,instructor_user_id,capacity)VALUES('OLD',1,1,'L01','TEACHER',20),('NEW',2,1,'L01','TEACHER',20),('NEW',2,1,'L02','TEACHER',20);INSERT INTO section_meeting(section_id,campus_id,weekday,starts_at,ends_at)VALUES(1,1,'monday','09:00','10:00'),(2,1,'monday','10:00','11:00'),(3,1,'tuesday','10:00','11:00');INSERT INTO enrollment(student_user_id,section_id,enrollment_status,final_grade)VALUES('FIRST',1,'completed','90');`);
  const api = new SisAcademicsAdapter(reader);
  await t.test(
    'shared department/course catalog uses original tables and bounded stable pages',
    async () => {
      assert.deepEqual(await api.catalog('departments', null), {
        items: [{ id: 1, code: 'TEST', name: 'Test', faculty: 'TEST' }],
        next: null,
      });
      const courses = await api.catalog('courses', null);
      assert.deepEqual(
        courses.items.map((c) => c.code),
        ['NEW', 'OLD'],
      );
      assert.deepEqual(courses.items[0].departmentIds, [1]);
      assert.deepEqual(
        (await api.catalog('courses', 'NEW')).items.map((c) => c.code),
        ['OLD'],
      );
      assert.deepEqual((await api.catalog('departments', '1')).items, []);
      await pool.query(
        "INSERT INTO course(course_code,name,credits) SELECT 'PAGE'||lpad(n::text,3,'0'),'Page test',3 FROM generate_series(1,81) n",
      );
      const first = await api.catalog('courses', 'OLD');
      assert.equal(first.items.length, 80);
      assert.equal(first.next, 'PAGE080');
      const second = await api.catalog('courses', first.next);
      assert.equal(second.items.length, 1);
      assert.equal(second.next, null);
      await assert.rejects(api.catalog('departments', 'invalid'));
    },
  );
  await t.test(
    'GPA/CGPA derive from owned numeric grades and missing data stays empty',
    async () => {
      const r = await api.results('FIRST');
      assert.equal(r.summary.cgpa.average, 90);
      assert.equal(r.summary.cgpa.equivalent, 3.9);
      assert.equal(r.summary.cgpa.weightedTotal, 270);
      assert.equal(r.calculation, 'numeric_enrollments');
      assert.equal((await api.results('SECOND')).summary, null);
      assert.equal((await api.results('TEACHER')).reason, 'NO_STUDENT_RECORD');
    },
  );
  await t.test(
    'real plan, prerequisites, sections and enrollment create alternatives and actual timetable',
    async () => {
      const s = await api.snapshot('FIRST', '2');
      assert.equal(s.member.data.registration, 'not_registered');
      assert.equal(s.member.data.eligibility.NEW.status, 'eligible');
      assert.equal(s.offerings.data.courses[0].bundles.length, 2);
      assert.equal(
        s.offerings.data.courses[0].bundles[0].components[0].meetings[0]
          .startDate,
        '2027-01-04',
      );
      assert.equal(
        generateSchedules(s.offerings.data, s.member.data, ['NEW'], 3).options
          .length,
        2,
      );
      assert.equal(
        (await api.snapshot('FIRST', '1')).member.data.actual[0].courseId,
        'OLD',
      );
      assert.equal(
        (await api.snapshot('SECOND', '2')).member.data.eligibility.NEW.status,
        'unknown',
      );
      await pool.query(
        "INSERT INTO enrollment(student_user_id,section_id)VALUES('FIRST',2)",
      );
      assert.equal(
        (await api.snapshot('FIRST', '2')).member.data.registration,
        'registered',
      );
    },
  );
  await t.test(
    'app semester refresh preserves trusted registration dates and stable versions',
    async () => {
      await runMigrations(pool);
      assert.deepEqual(await syncCatalog(pool, api), {
        departments: 1,
        courses: 83,
      });
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) FROM public.academic_course_department',
          )
        ).rows[0].count,
        '2',
      );
      const repo = new SchedulerRepository(pool),
        terms = await api.semesters();
      await repo.importSemesters(terms);
      const original = await repo.semester('2');
      assert.equal(original.startsOn, '2027-01-04');
      await pool.query(
        "UPDATE public.scheduler_semester SET registration_opens_at=CURRENT_TIMESTAMP-interval '1 day',registration_closes_at=CURRENT_TIMESTAMP+interval '1 day' WHERE id='2'",
      );
      await repo.importSemesters(terms);
      const one = await repo.semester('2');
      assert.ok(one.registrationOpensAt);
      assert.ok(one.registrationClosesAt);
      await repo.importSemesters(terms);
      assert.equal((await repo.semester('2')).version, one.version);
    },
  );
});
