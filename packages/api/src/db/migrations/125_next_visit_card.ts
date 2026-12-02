import type { Knex } from 'knex';

/**
 * The Next visit card on somebody's overview.
 *
 * next_visit_card_settings: how one signed-in person wants the card for one
 * person in their care. No row means the usual choices, which suit most
 * people, so most people never have one. Each section is its own column with
 * one of three answers: always, only when the visit is new, or never.
 * lead_days is how many days before the visit the card moves to the top;
 * empty means it stays wherever it was put.
 *
 * known_places: places a signed-in person has said they know the way to, so
 * directions stop showing for them. Kept per person signed in, not per
 * person cared for: knowing the way to a clinic holds whoever the visit is for.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('next_visit_card_settings', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('account_id').notNullable().references('id').inTable('accounts').onDelete('CASCADE');
    t.uuid('care_profile_id').notNullable().references('id').inTable('care_profiles').onDelete('CASCADE');
    t.integer('lead_days').nullable().defaultTo(3);
    t.string('show_directions', 10).notNullable().defaultTo('new');
    t.string('show_phone', 10).notNullable().defaultTo('new');
    t.string('show_attendees', 10).notNullable().defaultTo('always');
    t.string('show_questions', 10).notNullable().defaultTo('always');
    t.string('show_bring', 10).notNullable().defaultTo('always');
    t.string('show_preparation', 10).notNullable().defaultTo('always');
    t.string('show_cost', 10).notNullable().defaultTo('new');
    t.string('show_first_visit_checklist', 10).notNullable().defaultTo('new');
    t.string('show_last_visit', 10).notNullable().defaultTo('always');
    t.string('show_what_changed', 10).notNullable().defaultTo('always');
    t.string('show_test_results', 10).notNullable().defaultTo('always');
    t.string('show_medicines', 10).notNullable().defaultTo('never');
    t.string('show_other_appointments', 10).notNullable().defaultTo('never');
    t.timestamps(true, true);
    t.unique(['account_id', 'care_profile_id']);
  });

  await knex.schema.createTable('known_places', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('account_id').notNullable().references('id').inTable('accounts').onDelete('CASCADE');
    t.string('place_key', 500).notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['account_id', 'place_key']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('known_places');
  await knex.schema.dropTableIfExists('next_visit_card_settings');
}
