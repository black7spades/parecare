import type { Knex } from 'knex';

/**
 * Care so far: a hospital or emergency visit belongs to an illness.
 *
 * 1. A hospital stay names the illness it was for, so an emergency trip shows
 *    under that illness with its visits and tests, and the GP follow-up its
 *    discharge makes belongs to the same illness.
 * 2. A stay says what kind of visit it was: the emergency department, or
 *    admitted to a ward. One field, never guessed from the ward box.
 * 3. An illness can be part of another one: the broken wrist from a fall
 *    caused by dizzy spells. Its care counts toward the illness it came from.
 *
 * Backfill: a stay whose ward says emergency, or ED, was an emergency visit.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('hospital_stays', (t) => {
    t.uuid('medical_condition_id').nullable().references('id').inTable('medical_conditions').onDelete('SET NULL');
    t.string('visit_kind', 20).nullable();
    t.index(['medical_condition_id']);
  });
  await knex.raw(
    "ALTER TABLE hospital_stays ADD CONSTRAINT hospital_stays_visit_kind_check CHECK (visit_kind IS NULL OR visit_kind IN ('emergency', 'admitted'))"
  );
  await knex.raw(
    "UPDATE hospital_stays SET visit_kind = 'emergency' WHERE ward ~* '(emergency|\\mED\\M|\\mA&E\\M)'"
  );

  await knex.schema.alterTable('medical_conditions', (t) => {
    t.uuid('related_condition_id').nullable().references('id').inTable('medical_conditions').onDelete('SET NULL');
    t.index(['related_condition_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('medical_conditions', (t) => {
    t.dropIndex(['related_condition_id']);
    t.dropColumn('related_condition_id');
  });
  await knex.raw('ALTER TABLE hospital_stays DROP CONSTRAINT IF EXISTS hospital_stays_visit_kind_check');
  await knex.schema.alterTable('hospital_stays', (t) => {
    t.dropIndex(['medical_condition_id']);
    t.dropColumn('visit_kind');
    t.dropColumn('medical_condition_id');
  });
}
