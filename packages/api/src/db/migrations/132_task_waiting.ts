import type { Knex } from 'knex';

/**
 * A task being worked on now records when it started, and can move on to
 * waiting: the forms are in and the rest is up to someone else. Waiting
 * keeps what it is waiting on and since when, each in its own column.
 *
 * Tasks already in progress have no start date; it stays empty rather than
 * guessed.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('reminders', (t) => {
    t.timestamp('in_progress_at', { useTz: true }).nullable();
    t.timestamp('waiting_since', { useTz: true }).nullable();
    t.string('waiting_on', 255).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('reminders', (t) => {
    t.dropColumn('waiting_on');
    t.dropColumn('waiting_since');
    t.dropColumn('in_progress_at');
  });
}
