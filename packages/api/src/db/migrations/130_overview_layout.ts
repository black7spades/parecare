import type { Knex } from 'knex';

/**
 * How someone has arranged the overview: the order of its cards and which
 * ones they have hidden. One arrangement per account, used on the overview of
 * everyone they look after, so it follows them from one device to the next.
 * Null means they have not arranged anything and the overview keeps choosing
 * its own order.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('accounts', (t) => {
    t.jsonb('overview_layout').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('accounts', (t) => {
    t.dropColumn('overview_layout');
  });
}
