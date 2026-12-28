-- D10823 (#10823): a venture's prospect cards name the last sequence step sent. mail_sent holds each send's
-- person_ref ('sequence:<enrolment>:<step>'); idx_mail_sent_conversation leads with the member, so a read by
-- person alone would scan the whole log. Manual sends carry no person_ref and stay out of this index.
CREATE INDEX IF NOT EXISTS idx_mail_sent_person ON mail_sent(person_ref) WHERE person_ref IS NOT NULL;
