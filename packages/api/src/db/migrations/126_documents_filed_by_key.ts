import type { Knex } from 'knex';

/**
 * Documents filed from the Care needs page, the neurotype form and Pare named
 * their category by its built-in key ("advance_care_directive"), and each one
 * made a new category with that key as its name. The document then sat in the
 * wrong place: the advance care directive never showed on Care needs.
 *
 * Every document in one of those stray categories moves to the built-in it
 * meant, and the stray category is set aside the way a deleted one is.
 */
const KEYS = [
  'poa',
  'advance_care_directive',
  'medical_record',
  'medical_certificate',
  'facility_contract',
  'care_plan',
  'test_request',
  'service_agreement',
  'behaviour_support_plan',
];

export async function up(knex: Knex): Promise<void> {
  const list = KEYS.map(() => '?').join(', ');
  await knex.raw(
    `UPDATE documents d SET category_id = k.id
       FROM document_categories j
       JOIN document_categories k ON k.account_id = j.account_id AND k.system_key = lower(j.name)
      WHERE d.category_id = j.id
        AND j.system_key IS NULL
        AND j.deleted_at IS NULL
        AND lower(j.name) IN (${list})`,
    KEYS
  );
  await knex.raw(
    `UPDATE document_categories j SET deleted_at = now()
      WHERE j.system_key IS NULL
        AND j.deleted_at IS NULL
        AND lower(j.name) IN (${list})
        AND EXISTS (SELECT 1 FROM document_categories k WHERE k.account_id = j.account_id AND k.system_key = lower(j.name))`,
    KEYS
  );
}

export async function down(): Promise<void> {
  // Nothing to undo: the stray categories were never meant to exist.
}
