-- Expected to fail: report publication state cannot bypass its supersession event.
UPDATE gold_report_revision_records
SET publication_status='CURRENT_AT_PUBLICATION'
WHERE report_id='smoke-prior';
