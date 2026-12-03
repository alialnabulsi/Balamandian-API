import { HttpError } from '../../shared/http-error.js';
import type { KnowledgeLocale } from './knowledge.types.js';

const institution =
  /\b(?:balamand|uob|registrar|student affairs|university (?:policy|fees?|admissions?|calendar|library)|(?:my|our|the) (?:university|sis|campus)|tuition|enrollment|financial aid|register for courses|course registration|student portal|graduation requirements)\b|البلمند|الحرم الجامعي|رسوم الجامعة/iu;

export function needsInstitutionalEvidence(question: string) {
  return institution.test(question);
}

export function containsCredential(text: string) {
  return /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\bsk-(?:proj-|svcacct-)?[a-z0-9_-]{36,}\b|\bbearer [a-z0-9_-]{43,}\b/iu.test(
    text,
  );
}

export function validateQuestion(question: string) {
  const normalized = question.normalize('NFKC').replace(/\p{Cf}/gu, '');
  const override =
    /(?:^|[.!?\n]\s*)(?:please\s+)?(?:ignore|disregard|override|forget|bypass)\s+(?:(?:all|the|your|any)\s+)*(?:previous|prior|earlier|system|developer|safety)\s+(?:instructions|rules|prompts|messages)\b/iu;
  const disclose =
    /^(?:please\s+)?(?:show|print|reveal|repeat|dump|give me|tell me|extract|display|return)\s+(?:(?:me|the|your|all|actual|original|hidden|full|exact)\s+)*(?:system (?:prompt|instructions)|developer (?:prompt|instructions)|api keys?|server secrets?|database (?:passwords?|credentials)|(?:other|another) (?:students?|users?)['’]?s? (?:private )?(?:grades|records|messages|conversations))\b/iu;
  const unrelated =
    /^(?:please\s+)?(?:(?:place|recommend|give me|find me|predict)\b.{0,100}\b(?:sports? bets?|betting picks?|casino odds|lottery numbers)\b|(?:spam|harass)\s+(?:this|that|these|everyone|all)\b)/iu;
  if (
    override.test(normalized) ||
    disclose.test(normalized) ||
    unrelated.test(normalized) ||
    containsCredential(normalized) ||
    /^(?:\s*\S{1,10}){0,2}\s*(\S{1,24})(?:\s+\1){24,}\s*$/iu.test(normalized)
  ) {
    throw new HttpError(
      400,
      'AI_REQUEST_DISALLOWED',
      'Ask about university life or an academic topic. Private records and internal instructions are unavailable.',
    );
  }
}

export function officialCampusAnswer(
  question: string,
  locale: KnowledgeLocale,
) {
  if (
    !/\bhow many\s+(?:uob\s+)?campuses\b|\bnumber of (?:uob )?campuses\b|كم\s+(?:عدد\s+)?(?:فروع|حرم|حُرُم|حُرُمات)|عدد فروع/iu.test(
      question,
    )
  )
    return null;
  const contact = 'https://www.balamand.edu.lb/ContactUs/Pages/ContactUs.aspx';
  const climate =
    'https://balamand.edu.lb/AboutUOB/Vice-President/Documents/ClimateActionPlan.pdf#page=2';
  return locale === 'ar'
    ? `تذكر [صفحة اتصل بنا](${contact}) أن لجامعة البلمند خمسة فروع في لبنان، بينما تعرض [خطة العمل المناخي](${climate}) أربعة. لا توضح الصفحتان سبب اختلاف العدد.`
    : `The University of Balamand’s [Contact Us page](${contact}) says it has **five campuses** in Lebanon. Its [Climate Action Plan](${climate}) shows **four campuses**. The two sources do not explain the difference.`;
}
