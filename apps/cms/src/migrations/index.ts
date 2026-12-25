import * as migration_20261105_053623_initial from './20261105_053623_initial';
import * as migration_20261105_063826_heartbeat_and_jobs from './20261105_063826_heartbeat_and_jobs';
import * as migration_20261105_065255_add_user_names from './20261105_065255_add_user_names';
import * as migration_20261105_223955_multi_tenancy from './20261105_223955_multi_tenancy';
import * as migration_20261107_120535_tenancy_modes from './20261107_120535_tenancy_modes';
import * as migration_20261109_171926_site_keys from './20261109_171926_site_keys';
import * as migration_20261118_013433_media_documents_r2 from './20261118_013433_media_documents_r2';
import * as migration_20261118_021548_legacy_password_hash from './20261118_021548_legacy_password_hash';
import * as migration_20261118_044335_account_auth from './20261118_044335_account_auth';
import * as migration_20261118_053124_job_taxonomies from './20261118_053124_job_taxonomies';
import * as migration_20261118_095105_locations from './20261118_095105_locations';
import * as migration_20261118_103105_plans from './20261118_103105_plans';
import * as migration_20261118_112249_organisations from './20261118_112249_organisations';
import * as migration_20261118_144548_add_ons from './20261118_144548_add_ons';
import * as migration_20261118_150954_tax from './20261118_150954_tax';
import * as migration_20261118_152848_alert_subscriptions from './20261118_152848_alert_subscriptions';
import * as migration_20261118_154336_jobs from './20261118_154336_jobs';
import * as migration_20261120_065125_coupons from './20261120_065125_coupons';
import * as migration_20261120_105626_tags_drafts from './20261120_105626_tags_drafts';
import * as migration_20261120_111524_remove_job_tags_areas from './20261120_111524_remove_job_tags_areas';
import * as migration_20261120_122303_location_tree from './20261120_122303_location_tree';
import * as migration_20261120_151343_pages_menus from './20261120_151343_pages_menus';
import * as migration_20261120_203257_applications from './20261120_203257_applications';
import * as migration_20261120_230226_account_import_fields from './20261120_230226_account_import_fields';
import * as migration_20261121_015238_orders from './20261121_015238_orders';
import * as migration_20261121_061136_tenant_add_ons from './20261121_061136_tenant_add_ons';
import * as migration_20261121_153213_credit_ledger from './20261121_153213_credit_ledger';
import * as migration_20261121_163345_xero_invoices from './20261121_163345_xero_invoices';
import * as migration_20261123_001810_view_as_audit_log from './20261123_001810_view_as_audit_log';
import * as migration_20261123_080818_pages_site_settings from './20261123_080818_pages_site_settings';
import * as migration_20261124_044341_form_map_blocks from './20261124_044341_form_map_blocks';
import * as migration_20261124_051310_job_detail_views from './20261124_051310_job_detail_views';
import * as migration_20261124_081812_org_directory from './20261124_081812_org_directory';
import * as migration_20261124_084533_pack_credit_timing from './20261124_084533_pack_credit_timing';
import * as migration_20261124_091222_application_retention from './20261124_091222_application_retention';
import * as migration_20261124_093958_publish_moderation from './20261124_093958_publish_moderation';
import * as migration_20261124_235856_email_core from './20261124_235856_email_core';
import * as migration_20261125_190333_geo_structured_data from './20261125_190333_geo_structured_data';
import * as migration_20261125_192747_apply_form from './20261125_192747_apply_form';
import * as migration_20261125_195741_import_sync from './20261125_195741_import_sync';
import * as migration_20261126_052940_job_order_emails from './20261126_052940_job_order_emails';
import * as migration_20261126_054332_email_sign_in from './20261126_054332_email_sign_in';
import * as migration_20261126_062949_job_alerts from './20261126_062949_job_alerts';
import * as migration_20261126_072245_email_deliverability from './20261126_072245_email_deliverability';
import * as migration_20261221_220202_saved_jobs from './20261221_220202_saved_jobs';
import * as migration_20261222_010139_job_end_early_setting from './20261222_010139_job_end_early_setting';
import * as migration_20261222_015851_saved_jobs_legacy_ref from './20261222_015851_saved_jobs_legacy_ref';
import * as migration_20261222_033440_alert_digest from './20261222_033440_alert_digest';
import * as migration_20261222_043322_employer_signup from './20261222_043322_employer_signup';
import * as migration_20261222_205911_latest_jobs_and_search_blocks from './20261222_205911_latest_jobs_and_search_blocks';
import * as migration_20261222_231239_job_description_search_text from './20261222_231239_job_description_search_text';
import * as migration_20261223_001355_job_editing_setting from './20261223_001355_job_editing_setting';
import * as migration_20261224_000110_job_rejection_reason from './20261224_000110_job_rejection_reason';
import * as migration_20261224_022724_job_form_settings from './20261224_022724_job_form_settings';
import * as migration_20261224_025542_account_emails from './20261224_025542_account_emails';
import * as migration_20261224_032813_overdue_since from './20261224_032813_overdue_since';
import * as migration_20261224_040314_tenant_email_transport from './20261224_040314_tenant_email_transport';
import * as migration_20261224_051327_tenant_alert_and_listing_settings from './20261224_051327_tenant_alert_and_listing_settings';
import * as migration_20261224_053846_media_owner from './20261224_053846_media_owner';
import * as migration_20261224_094720_form_purge_task_slug from './20261224_094720_form_purge_task_slug';
import * as migration_20261224_185500_sign_in_email_event from './20261224_185500_sign_in_email_event';
import * as migration_20261224_195908_job_rejected_email from './20261224_195908_job_rejected_email';
import * as migration_20261225_193908_job_expiry_reminders from './20261225_193908_job_expiry_reminders';
import * as migration_20261225_200537_backup_runs from './20261225_200537_backup_runs';
import * as migration_20261225_214209_account_verification_sent_at from './20261225_214209_account_verification_sent_at';

export const migrations = [
  {
    up: migration_20261105_053623_initial.up,
    down: migration_20261105_053623_initial.down,
    name: '20261105_053623_initial',
  },
  {
    up: migration_20261105_063826_heartbeat_and_jobs.up,
    down: migration_20261105_063826_heartbeat_and_jobs.down,
    name: '20261105_063826_heartbeat_and_jobs',
  },
  {
    up: migration_20261105_065255_add_user_names.up,
    down: migration_20261105_065255_add_user_names.down,
    name: '20261105_065255_add_user_names',
  },
  {
    up: migration_20261105_223955_multi_tenancy.up,
    down: migration_20261105_223955_multi_tenancy.down,
    name: '20261105_223955_multi_tenancy',
  },
  {
    up: migration_20261107_120535_tenancy_modes.up,
    down: migration_20261107_120535_tenancy_modes.down,
    name: '20261107_120535_tenancy_modes',
  },
  {
    up: migration_20261109_171926_site_keys.up,
    down: migration_20261109_171926_site_keys.down,
    name: '20261109_171926_site_keys',
  },
  {
    up: migration_20261118_013433_media_documents_r2.up,
    down: migration_20261118_013433_media_documents_r2.down,
    name: '20261118_013433_media_documents_r2',
  },
  {
    up: migration_20261118_021548_legacy_password_hash.up,
    down: migration_20261118_021548_legacy_password_hash.down,
    name: '20261118_021548_legacy_password_hash',
  },
  {
    up: migration_20261118_044335_account_auth.up,
    down: migration_20261118_044335_account_auth.down,
    name: '20261118_044335_account_auth',
  },
  {
    up: migration_20261118_053124_job_taxonomies.up,
    down: migration_20261118_053124_job_taxonomies.down,
    name: '20261118_053124_job_taxonomies',
  },
  {
    up: migration_20261118_095105_locations.up,
    down: migration_20261118_095105_locations.down,
    name: '20261118_095105_locations',
  },
  {
    up: migration_20261118_103105_plans.up,
    down: migration_20261118_103105_plans.down,
    name: '20261118_103105_plans',
  },
  {
    up: migration_20261118_112249_organisations.up,
    down: migration_20261118_112249_organisations.down,
    name: '20261118_112249_organisations',
  },
  {
    up: migration_20261118_144548_add_ons.up,
    down: migration_20261118_144548_add_ons.down,
    name: '20261118_144548_add_ons',
  },
  {
    up: migration_20261118_150954_tax.up,
    down: migration_20261118_150954_tax.down,
    name: '20261118_150954_tax',
  },
  {
    up: migration_20261118_152848_alert_subscriptions.up,
    down: migration_20261118_152848_alert_subscriptions.down,
    name: '20261118_152848_alert_subscriptions',
  },
  {
    up: migration_20261118_154336_jobs.up,
    down: migration_20261118_154336_jobs.down,
    name: '20261118_154336_jobs',
  },
  {
    up: migration_20261120_065125_coupons.up,
    down: migration_20261120_065125_coupons.down,
    name: '20261120_065125_coupons',
  },
  {
    up: migration_20261120_105626_tags_drafts.up,
    down: migration_20261120_105626_tags_drafts.down,
    name: '20261120_105626_tags_drafts',
  },
  {
    up: migration_20261120_111524_remove_job_tags_areas.up,
    down: migration_20261120_111524_remove_job_tags_areas.down,
    name: '20261120_111524_remove_job_tags_areas',
  },
  {
    up: migration_20261120_122303_location_tree.up,
    down: migration_20261120_122303_location_tree.down,
    name: '20261120_122303_location_tree',
  },
  {
    up: migration_20261120_151343_pages_menus.up,
    down: migration_20261120_151343_pages_menus.down,
    name: '20261120_151343_pages_menus',
  },
  {
    up: migration_20261120_203257_applications.up,
    down: migration_20261120_203257_applications.down,
    name: '20261120_203257_applications',
  },
  {
    up: migration_20261120_230226_account_import_fields.up,
    down: migration_20261120_230226_account_import_fields.down,
    name: '20261120_230226_account_import_fields',
  },
  {
    up: migration_20261121_015238_orders.up,
    down: migration_20261121_015238_orders.down,
    name: '20261121_015238_orders',
  },
  {
    up: migration_20261121_061136_tenant_add_ons.up,
    down: migration_20261121_061136_tenant_add_ons.down,
    name: '20261121_061136_tenant_add_ons',
  },
  {
    up: migration_20261121_153213_credit_ledger.up,
    down: migration_20261121_153213_credit_ledger.down,
    name: '20261121_153213_credit_ledger',
  },
  {
    up: migration_20261121_163345_xero_invoices.up,
    down: migration_20261121_163345_xero_invoices.down,
    name: '20261121_163345_xero_invoices',
  },
  {
    up: migration_20261123_001810_view_as_audit_log.up,
    down: migration_20261123_001810_view_as_audit_log.down,
    name: '20261123_001810_view_as_audit_log',
  },
  {
    up: migration_20261123_080818_pages_site_settings.up,
    down: migration_20261123_080818_pages_site_settings.down,
    name: '20261123_080818_pages_site_settings',
  },
  {
    up: migration_20261124_044341_form_map_blocks.up,
    down: migration_20261124_044341_form_map_blocks.down,
    name: '20261124_044341_form_map_blocks',
  },
  {
    up: migration_20261124_051310_job_detail_views.up,
    down: migration_20261124_051310_job_detail_views.down,
    name: '20261124_051310_job_detail_views',
  },
  {
    up: migration_20261124_081812_org_directory.up,
    down: migration_20261124_081812_org_directory.down,
    name: '20261124_081812_org_directory',
  },
  {
    up: migration_20261124_084533_pack_credit_timing.up,
    down: migration_20261124_084533_pack_credit_timing.down,
    name: '20261124_084533_pack_credit_timing',
  },
  {
    up: migration_20261124_091222_application_retention.up,
    down: migration_20261124_091222_application_retention.down,
    name: '20261124_091222_application_retention',
  },
  {
    up: migration_20261124_093958_publish_moderation.up,
    down: migration_20261124_093958_publish_moderation.down,
    name: '20261124_093958_publish_moderation',
  },
  {
    up: migration_20261124_235856_email_core.up,
    down: migration_20261124_235856_email_core.down,
    name: '20261124_235856_email_core',
  },
  {
    up: migration_20261125_190333_geo_structured_data.up,
    down: migration_20261125_190333_geo_structured_data.down,
    name: '20261125_190333_geo_structured_data',
  },
  {
    up: migration_20261125_192747_apply_form.up,
    down: migration_20261125_192747_apply_form.down,
    name: '20261125_192747_apply_form',
  },
  {
    up: migration_20261125_195741_import_sync.up,
    down: migration_20261125_195741_import_sync.down,
    name: '20261125_195741_import_sync',
  },
  {
    up: migration_20261126_052940_job_order_emails.up,
    down: migration_20261126_052940_job_order_emails.down,
    name: '20261126_052940_job_order_emails',
  },
  {
    up: migration_20261126_054332_email_sign_in.up,
    down: migration_20261126_054332_email_sign_in.down,
    name: '20261126_054332_email_sign_in',
  },
  {
    up: migration_20261126_062949_job_alerts.up,
    down: migration_20261126_062949_job_alerts.down,
    name: '20261126_062949_job_alerts',
  },
  {
    up: migration_20261126_072245_email_deliverability.up,
    down: migration_20261126_072245_email_deliverability.down,
    name: '20261126_072245_email_deliverability',
  },
  {
    up: migration_20261221_220202_saved_jobs.up,
    down: migration_20261221_220202_saved_jobs.down,
    name: '20261221_220202_saved_jobs',
  },
  {
    up: migration_20261222_010139_job_end_early_setting.up,
    down: migration_20261222_010139_job_end_early_setting.down,
    name: '20261222_010139_job_end_early_setting',
  },
  {
    up: migration_20261222_015851_saved_jobs_legacy_ref.up,
    down: migration_20261222_015851_saved_jobs_legacy_ref.down,
    name: '20261222_015851_saved_jobs_legacy_ref',
  },
  {
    up: migration_20261222_033440_alert_digest.up,
    down: migration_20261222_033440_alert_digest.down,
    name: '20261222_033440_alert_digest',
  },
  {
    up: migration_20261222_043322_employer_signup.up,
    down: migration_20261222_043322_employer_signup.down,
    name: '20261222_043322_employer_signup',
  },
  {
    up: migration_20261222_205911_latest_jobs_and_search_blocks.up,
    down: migration_20261222_205911_latest_jobs_and_search_blocks.down,
    name: '20261222_205911_latest_jobs_and_search_blocks',
  },
  {
    up: migration_20261222_231239_job_description_search_text.up,
    down: migration_20261222_231239_job_description_search_text.down,
    name: '20261222_231239_job_description_search_text',
  },
  {
    up: migration_20261223_001355_job_editing_setting.up,
    down: migration_20261223_001355_job_editing_setting.down,
    name: '20261223_001355_job_editing_setting',
  },
  {
    up: migration_20261224_000110_job_rejection_reason.up,
    down: migration_20261224_000110_job_rejection_reason.down,
    name: '20261224_000110_job_rejection_reason',
  },
  {
    up: migration_20261224_022724_job_form_settings.up,
    down: migration_20261224_022724_job_form_settings.down,
    name: '20261224_022724_job_form_settings',
  },
  {
    up: migration_20261224_025542_account_emails.up,
    down: migration_20261224_025542_account_emails.down,
    name: '20261224_025542_account_emails',
  },
  {
    up: migration_20261224_032813_overdue_since.up,
    down: migration_20261224_032813_overdue_since.down,
    name: '20261224_032813_overdue_since',
  },
  {
    up: migration_20261224_040314_tenant_email_transport.up,
    down: migration_20261224_040314_tenant_email_transport.down,
    name: '20261224_040314_tenant_email_transport',
  },
  {
    up: migration_20261224_051327_tenant_alert_and_listing_settings.up,
    down: migration_20261224_051327_tenant_alert_and_listing_settings.down,
    name: '20261224_051327_tenant_alert_and_listing_settings',
  },
  {
    up: migration_20261224_053846_media_owner.up,
    down: migration_20261224_053846_media_owner.down,
    name: '20261224_053846_media_owner',
  },
  {
    up: migration_20261224_094720_form_purge_task_slug.up,
    down: migration_20261224_094720_form_purge_task_slug.down,
    name: '20261224_094720_form_purge_task_slug',
  },
  {
    up: migration_20261224_185500_sign_in_email_event.up,
    down: migration_20261224_185500_sign_in_email_event.down,
    name: '20261224_185500_sign_in_email_event',
  },
  {
    up: migration_20261224_195908_job_rejected_email.up,
    down: migration_20261224_195908_job_rejected_email.down,
    name: '20261224_195908_job_rejected_email',
  },
  {
    up: migration_20261225_193908_job_expiry_reminders.up,
    down: migration_20261225_193908_job_expiry_reminders.down,
    name: '20261225_193908_job_expiry_reminders',
  },
  {
    up: migration_20261225_200537_backup_runs.up,
    down: migration_20261225_200537_backup_runs.down,
    name: '20261225_200537_backup_runs',
  },
  {
    up: migration_20261225_214209_account_verification_sent_at.up,
    down: migration_20261225_214209_account_verification_sent_at.down,
    name: '20261225_214209_account_verification_sent_at'
  },
];
