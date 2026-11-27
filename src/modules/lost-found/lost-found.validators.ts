import * as v from '../../shared/tool-validation.js';
export function submission(value: unknown) {
  const f = v.fields(value, [
    'type',
    'title',
    'description',
    'uploadIds',
    'submissionKey',
  ]);
  if (f.type !== 'lost' && f.type !== 'found') v.invalid();
  const ids = f.uploadIds ?? [];
  if (!Array.isArray(ids) || ids.length > 5) v.invalid();
  const uploadIds = ids.map(v.uuid).sort();
  if (new Set(uploadIds).size !== uploadIds.length) v.invalid();
  return {
    type: f.type,
    title: v.text(f.title, 160, true)!,
    description: v.text(f.description, 4000),
    uploadIds,
    submissionKey: v.requestKey(f.submissionKey),
  };
}
export type Submission = ReturnType<typeof submission>;
