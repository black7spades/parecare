import type { Knex } from 'knex';

/**
 * A task someone is working on reads In progress. The state is its own,
 * separate from who has claimed the task, and needs no start date: many
 * things are under way long before anyone could say when they began.
 * Ticking the task off, or a repeating task coming round again, sets it
 * back to not in progress.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('reminders', (t) => {
    t.boolean('in_progress').notNullable().defaultTo(false);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('reminders', (t) => {
    t.dropColumn('in_progress');
  });
}
