import type { Knex } from 'knex';

/**
 * Each person's starred kinds of next step: the ones they reach for most,
 * shown first when recording how an appointment went. The list of kinds is
 * shared across the account, but what each person uses most is their own.
 *
 * A row records a choice the person made. With no row, a kind is starred if
 * it is one of the common built-ins, so the screen looks the same as before
 * until someone changes it, and unstarring everything stays unstarred.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('next_step_type_stars', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('account_id').notNullable().references('id').inTable('accounts').onDelete('CASCADE');
    t.uuid('next_step_type_id').notNullable().references('id').inTable('next_step_types').onDelete('CASCADE');
    t.boolean('starred').notNullable();
    t.timestamps(true, true);
    t.unique(['account_id', 'next_step_type_id']);
    t.index('account_id');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('next_step_type_stars');
}
