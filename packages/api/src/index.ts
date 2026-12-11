import express from 'express';
// Patches express so errors thrown in async route handlers reach the error
// middleware instead of crashing the process (express 4 doesn't catch them).
import 'express-async-errors';
import { env } from './config/env';
import { connectRedis } from './config/redis';
import { webhookRouter } from './routes/webhooks';
import { authRouter } from './routes/auth';
import { oauthRouter } from './routes/oauth';
import { careProfilesRouter } from './routes/careProfiles';
import { emergencyContactsRouter } from './routes/emergencyContacts';
import { careCircleRouter } from './routes/careCircle';
import { invitationsRouter } from './routes/invitations';
import { careLogRouter } from './routes/careLog';
import { carePlanRouter, planReviewsRouter } from './routes/carePlan';
import { checklistsRouter } from './routes/checklists';
import { questionsRouter } from './routes/questions';
import { documentsRouter } from './routes/documents';
import { secretsRouter } from './routes/secrets';
import { documentIngestRouter } from './routes/documentIngest';
import { documentCategoriesRouter } from './routes/documentCategories';
import { nextStepTypesRouter } from './routes/nextStepTypes';
import { recordsRouter } from './routes/records';
import { actionsContractRouter, profileActionsRouter } from './routes/actions';
import { providersRouter, providerSearchRouter } from './routes/providers';
import { suppliersRouter } from './routes/suppliers';
import { addressesRouter } from './routes/addresses';
import { directoryRouter } from './routes/directory';
import { remindersRouter } from './routes/reminders';
import { aiRouter } from './routes/ai';
import { aiDashboardRouter } from './routes/aiDashboard';
import { aiStatusRouter } from './routes/aiStatus';
import { messagesRouter } from './routes/messages';
import { memoryBookRouter } from './routes/memoryBook';
import { calendarRouter, icsRouter } from './routes/calendar';
import { medicationsRouter } from './routes/medications';
import { medicationCatalogueRouter } from './routes/medicationCatalogue';
import { treatmentsRouter } from './routes/treatments';
import { parkStopRouter } from './routes/parkStop';
import { healthSpendRouter } from './routes/healthSpend';
import { deviceRouter } from './routes/deviceIngest';
import { lifeStagesRouter } from './routes/lifeStages';
import { allergiesRouter, conditionsRouter } from './routes/healthFacts';
import { conditionCatalogueRouter } from './routes/conditionCatalogue';
import { symptomCatalogueRouter } from './routes/symptomCatalogue';
import { substanceCatalogueRouter } from './routes/substanceCatalogue';
import { neurotypeAttributeCatalogueRouter } from './routes/neurotypeAttributeCatalogue';
import { substanceUseRouter } from './routes/substanceUse';
import { optionCatalogueRouter } from './routes/optionCatalogue';
import { notificationsRouter } from './routes/notifications';
import { apiKeysRouter } from './routes/apiKeys';
import { initWebPush } from './services/webpush';
import { startNotificationScheduler } from './services/notifier';
import { journeyTemplatesRouter } from './routes/journeyTemplates';
import { journeysRouter } from './routes/journeys';
import { startReminderScheduler } from './services/scheduler';
import { startBackupScheduler, isRestoring } from './services/backup';
import { startMarArchiveScheduler } from './services/marArchive';
import { subscriptionsRouter } from './routes/subscriptions';
import { adminRouter } from './routes/admin';
import { adminCountryRouter, countryRouter, profileCountryRouter } from './routes/country';
import { startCountryScheduler } from './services/country';
import { adminDatabaseRouter } from './routes/adminDatabase';
import { adminBackupsRouter, adminBackupsCallbackRouter } from './routes/adminBackups';
import { errorHandler, notFound } from './middleware/errorHandler';
import { requireAuth } from './middleware/auth';
import { requireCareProfileAccess } from './middleware/subscriptionGate';
import { auditTrail, blockViewerWrites } from './middleware/permissions';
import { capturePlanEvents } from './middleware/carePlanEvents';
import { activityRouter } from './routes/activity';
import { healthStatusesRouter } from './routes/healthStatuses';
import { overviewSummariesRouter } from './routes/overviewSummaries';
import { appointmentsRouter } from './routes/appointments';
import { nextVisitRouter } from './routes/nextVisit';
import { shiftRouter } from './routes/shift';
import { medicineRoundRouter } from './routes/medicineRound';
import { navPinsRouter } from './routes/navPins';
import { reportsRouter } from './routes/reports';
import { identifiersRouter } from './routes/identifiers';
import { hospitalStaysRouter } from './routes/hospitalStays';
import { testResultsRouter } from './routes/testResults';
import { fundingPlansRouter } from './routes/fundingPlans';
import { careMovesRouter } from './routes/careMoves';
import { equipmentRouter } from './routes/equipment';
import { recallsRouter } from './routes/recalls';
import { emergencySheetRouter, shareLinksRouter, sharedRouter } from './routes/sharing';
import { ensureSuperAdmin, runMigrations } from './services/bootstrap';
import { loadSettings, seedSettingsFromEnv, subscribeSettingsInvalidation } from './config/settings';
import { settingsRouter } from './routes/settings';
import { siteCopyRouter } from './routes/siteCopy';
import { assistantGuideRouter, mcpRouter } from './routes/mcp';
import { oauthServerRouter, wellKnownRouter } from './routes/mcpOAuth';

// Backstop for promise rejections outside request handling (e.g. redis,
// timers). Log instead of taking the whole API down.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

const app = express();

// Stripe webhooks MUST come before express.json() — needs raw body
app.use('/webhooks/stripe', express.raw({ type: 'application/json' }), webhookRouter);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// CORS
app.use((_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Mcp-Protocol-Version,Mcp-Session-Id,X-Time-Zone');
  // Browser-based assistants read these to learn where to sign in.
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate,Mcp-Session-Id');
  if (_req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

const v1 = express.Router();

// While a copy is being put back, the records are mid-change. Serving half
// of an old state and half of a new one would be worse than answering
// plainly and asking the person to wait. The backups routes themselves stay
// open, so the screen driving the restore keeps working.
v1.use((req, res, next) => {
  if (!isRestoring() || req.path.startsWith('/admin/backups') || req.path === '/health') {
    next();
    return;
  }
  res.status(503).json({
    error: 'Putting your records back. This takes a minute or two, then everything will be here again.',
    code: 'RESTORE_IN_PROGRESS',
  });
});

v1.use('/auth', authRouter);
v1.use('/auth', oauthRouter);
// Super-admin runtime settings. Must be registered before the admin router so
// its requireRole('admin') guard doesn't shadow the super-admin-only routes.
v1.use('/admin/settings', settingsRouter);
v1.use('/admin/site-copy', siteCopyRouter);
// Super-admin database tools: registered before the admin router for the
// same reason as settings.
v1.use('/admin/database', adminDatabaseRouter);
// Google sends people back here from their consent screen, so it arrives as
// a plain browser redirect with no token. Registered before the guarded
// router; it proves who it is from its own signed state instead.
v1.use('/admin/backups', adminBackupsCallbackRouter);
v1.use('/admin/backups', adminBackupsRouter);
// The country and its services: before the admin router for the same reason.
v1.use('/admin/country', adminCountryRouter);
v1.use('/admin', adminRouter);
v1.use('/country', countryRouter);
v1.use('/subscriptions', subscriptionsRouter);
// Shared, instance-wide medication catalogue (read for all; add for admins;
// edit/delete for super admins).
v1.use('/medication-catalogue', medicationCatalogueRouter);
// Shared condition catalogue: read for everyone signed in; grows implicitly
// as people record conditions that are not in it yet.
v1.use('/condition-catalogue', conditionCatalogueRouter);
v1.use('/symptom-catalogue', symptomCatalogueRouter);
v1.use('/substance-catalogue', substanceCatalogueRouter);
// Shared library of neurotype traits, needs and supports.
v1.use('/neurotype-attribute-catalogue', neurotypeAttributeCatalogueRouter);
// Shared option lists (allergens, dietary requirements, mobility aids, …)
// backing the dropdowns that replaced free-text boxes. Read for everyone
// signed in; grows implicitly as people save unlisted values.
v1.use('/option-catalogue', optionCatalogueRouter);
// The notification bell: everything new across every profile the account
// can see, with per-item read state.
v1.use('/notifications', notificationsRouter);
// Personal access tokens for bots and outside apps.
v1.use('/account/api-keys', apiKeysRouter);
// Outside assistants (Claude, ChatGPT and the like): the connector itself,
// and the sign-in flow that connects one without copying a password.
v1.use('/mcp', mcpRouter);
v1.use('/assistant-guide', assistantGuideRouter);
v1.use('/oauth', oauthServerRouter);
// The care journey library: life stages and journey templates. Read for
// everyone signed in; shaped by admins.
v1.use('/life-stages', lifeStagesRouter);
v1.use('/journey-templates', journeyTemplatesRouter);
// Public receiving end of invitations: look up by token, accept, or
// create the account and accept in one step.
v1.use('/invitations', invitationsRouter);
// Pare's dashboard conversation: account-wide, sees a summary of every
// profile the account can reach, no single profile open.
v1.use('/ai/dashboard', aiDashboardRouter);
// Whether Pare is ready or a model on this machine is still downloading.
// Mounted after /ai/dashboard so that more specific path keeps priority.
v1.use('/ai', aiStatusRouter);
v1.use('/care-profiles', careProfilesRouter);
// Sub-resources verify profile ownership/membership here — the routers
// themselves only scope queries by the :id param. Viewers are read-only
// (plus conversation), and every successful change lands in the audit log.
const profileAccess = [requireAuth, requireCareProfileAccess, blockViewerWrites, auditTrail];
v1.use('/care-profiles/:id/circle', ...profileAccess, careCircleRouter);
// Care log entries are watched too: incidents and observations feed the
// synthesized risk narrative of the care plan.
v1.use('/care-profiles/:id/log', ...profileAccess, capturePlanEvents('log'), careLogRouter);
// Changes to the watched source tables (conditions, allergies,
// medications, treatments, providers, and the care-needs record) are
// recorded as care plan events, which the incremental updater later
// applies to the versioned plan as minimal deltas.
v1.use('/care-profiles/:id/plan', ...profileAccess, capturePlanEvents('plan'), carePlanRouter);
// Who to call in an emergency: feeds the care plan's emergency contacts.
v1.use('/care-profiles/:id/emergency-contacts', ...profileAccess, capturePlanEvents('emergency_contacts'), emergencyContactsRouter);
v1.use('/care-profiles/:id/checklists', ...profileAccess, checklistsRouter);
// ID numbers, the emergency sheet as one composed page, and the links it,
// an appointment or a report are shared through with no login.
v1.use('/care-profiles/:id/identifiers', ...profileAccess, identifiersRouter);
v1.use('/care-profiles/:id/country', ...profileAccess, profileCountryRouter);
v1.use('/care-profiles/:id/emergency-sheet', ...profileAccess, emergencySheetRouter);
v1.use('/care-profiles/:id/share-links', ...profileAccess, shareLinksRouter);
v1.use('/care-profiles/:id/journeys', ...profileAccess, journeysRouter);
v1.use('/care-profiles/:id/allergies', ...profileAccess, capturePlanEvents('allergies'), allergiesRouter);
v1.use('/care-profiles/:id/conditions', ...profileAccess, capturePlanEvents('conditions'), conditionsRouter);
v1.use('/care-profiles/:id/questions', ...profileAccess, questionsRouter);
v1.use('/care-profiles/:id/documents', ...profileAccess, documentsRouter);
// The secrets vault sits under Documents but guards itself: only the account
// owner, plus a power of attorney holder once a death is recorded.
v1.use('/care-profiles/:id/secrets', ...profileAccess, secretsRouter);
v1.use('/care-profiles/:id/ingest', ...profileAccess, documentIngestRouter);
v1.use('/care-profiles/:id/document-categories', ...profileAccess, documentCategoriesRouter);
v1.use('/care-profiles/:id/next-step-types', ...profileAccess, nextStepTypesRouter);
v1.use('/care-profiles/:id/records', ...profileAccess, recordsRouter);
// The machine layer: a published action contract, one execution endpoint that
// runs the same actions with the caller's own permissions, and undo.
v1.use('/actions', actionsContractRouter);
v1.use('/care-profiles/:id/actions', ...profileAccess, profileActionsRouter);
v1.use('/care-profiles/:id/providers', ...profileAccess, capturePlanEvents('providers'), providersRouter);
v1.use('/care-profiles/:id/addresses', ...profileAccess, addressesRouter);
v1.use('/providers/search', providerSearchRouter);
v1.use('/suppliers', suppliersRouter);
v1.use('/directory', directoryRouter);
v1.use('/care-profiles/:id/reminders', ...profileAccess, remindersRouter);
v1.use('/care-profiles/:id/park-stop', ...profileAccess, parkStopRouter);
v1.use('/care-profiles/:id/medications', ...profileAccess, capturePlanEvents('medications'), medicationsRouter);
v1.use('/care-profiles/:id/treatments', ...profileAccess, capturePlanEvents('treatments'), treatmentsRouter);
v1.use('/care-profiles/:id/health-spend', ...profileAccess, healthSpendRouter);
v1.use('/care-profiles/:id/substance-use', ...profileAccess, capturePlanEvents('substance_use'), substanceUseRouter);
v1.use('/care-profiles/:id/ai', ...profileAccess, aiRouter);
v1.use('/care-profiles/:id/messages', ...profileAccess, messagesRouter);
v1.use('/care-profiles/:id/memory-book', ...profileAccess, memoryBookRouter);
v1.use('/care-profiles/:id/activity', ...profileAccess, activityRouter);
v1.use('/care-profiles/:id/health-statuses', ...profileAccess, healthStatusesRouter);
v1.use('/care-profiles/:id/overview-summaries', ...profileAccess, overviewSummariesRouter);
v1.use('/care-profiles/:id/appointments', ...profileAccess, appointmentsRouter);
// The Next visit card's choices are the signed-in person's own, so viewers keep theirs too.
v1.use('/care-profiles/:id/next-visit', requireAuth, requireCareProfileAccess, nextVisitRouter);
// Life events: hospital stays, test results, funding plans, moves into
// care, equipment and the yearly checks suggested as reminders.
v1.use('/care-profiles/:id/hospital-stays', ...profileAccess, hospitalStaysRouter);
v1.use('/care-profiles/:id/results', ...profileAccess, testResultsRouter);
v1.use('/care-profiles/:id/funding-plans', ...profileAccess, fundingPlansRouter);
v1.use('/care-profiles/:id/care-moves', ...profileAccess, careMovesRouter);
v1.use('/care-profiles/:id/equipment', ...profileAccess, equipmentRouter);
v1.use('/care-profiles/:id/recalls', ...profileAccess, recallsRouter);
// Starting a shift: allergies, who to call, what is due, the last handover.
v1.use('/care-profiles/:id/shift', ...profileAccess, shiftRouter);
// The medicine round across everyone this account records doses for.
v1.use('/medicine-round', medicineRoundRouter);
// Pins are each carer's personal navigation order, not a change to the care
// record: no audit entry, and viewers may arrange their own pins too.
v1.use('/care-profiles/:id/nav-pins', requireAuth, requireCareProfileAccess, navPinsRouter);
v1.use('/reports', reportsRouter);
v1.use('/care-profiles/:id/calendar', ...profileAccess, calendarRouter);
// Public: token-authenticated read-only calendar feed for Google/Outlook
v1.use('/calendar', icsRouter);
// Public: secure-link receiving end of care plan review invitations. The
// token is the credential; every view, comment and approval is audited.
v1.use('/plan-reviews', planReviewsRouter);
// Public: an emergency sheet, an appointment or a report opened from a share
// link with no login. The token is the credential; opens are counted.
v1.use('/shared', sharedRouter);
// Public: device-key-authenticated ingestion, so machines (CPAP units,
// meter bridges) push their own readings straight into the observation log.
v1.use('/device', deviceRouter);

v1.get('/health', (_req, res) => res.json({ ok: true }));

app.use('/api/v1', v1);
// Assistants look for these at the site root to learn how to sign in.
app.use('/.well-known', wellKnownRouter);

app.use(notFound);
app.use(errorHandler);

async function start(): Promise<void> {
  try {
    await connectRedis();
    await runMigrations();
    await ensureSuperAdmin();
    await seedSettingsFromEnv();
    await loadSettings();
    await subscribeSettingsInvalidation();
    await initWebPush();
    startReminderScheduler();
    startBackupScheduler();
    startCountryScheduler();
    startMarArchiveScheduler();
    startNotificationScheduler();
    app.listen(env.PORT, () => {
      console.log(`PareCare API running on port ${env.PORT}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();
