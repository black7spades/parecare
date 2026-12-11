import type { Knex } from 'knex';

/**
 * Parking and stopping. A visit can end with "leave it for now" (an ankle
 * scan nobody needs while it feels fine) or "we are not doing this any more"
 * (chemotherapy stopped). Each decision is a row here: what it was about,
 * which visit it came out of, when to look again, why, and what the record
 * looked like before, so Start again puts it back exactly.
 *
 * The record itself also changes, so every list already leaves it out: a
 * task closes with "Parked for now" or "Decided to stop" as its reason, an
 * appointment is cancelled, a treatment is parked or stopped and a medicine
 * is stopped. A parked decision with a date gets one plain task, due that
 * day, asking whether to start again, keep it parked or stop.
 *
 * Kinds of record: task | appointment | series | treatment | medication.
 * Decisions: park | stop. How a decision ended: started_again.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('park_stop_decisions', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('care_profile_id').notNullable().references('id').inTable('care_profiles').onDelete('CASCADE');
    t.uuid('appointment_id').nullable().references('id').inTable('appointments').onDelete('SET NULL');
    t.string('decision', 10).notNullable();
    t.string('record_kind', 20).notNullable();
    t.uuid('record_id').notNullable();
    t.string('record_title', 255).notNullable();
    t.date('look_again_on').nullable();
    t.uuid('look_again_task_id').nullable().references('id').inTable('reminders').onDelete('SET NULL');
    t.text('reason').nullable();
    t.jsonb('previous').notNullable().defaultTo('{}');
    t.uuid('decided_by_account_id').nullable().references('id').inTable('accounts').onDelete('SET NULL');
    t.timestamp('ended_at', { useTz: true }).nullable();
    t.string('ended_how', 20).nullable();
    t.timestamps(true, true);
    t.index(['care_profile_id', 'record_kind', 'record_id']);
    t.index('appointment_id');
    t.index('look_again_task_id');
  });
  await knex.raw("ALTER TABLE park_stop_decisions ADD CONSTRAINT park_stop_decision_check CHECK (decision IN ('park', 'stop'))");
  await knex.raw("ALTER TABLE park_stop_decisions ADD CONSTRAINT park_stop_kind_check CHECK (record_kind IN ('task', 'appointment', 'series', 'treatment', 'medication'))");
}

export async function down(knex: Knex): Promise<void> {
  // Parked treatments read as stopped once parking is gone.
  await knex('treatments').where({ current_status: 'paused' }).update({ current_status: 'discontinued' });
  await knex.schema.dropTableIfExists('park_stop_decisions');
}
