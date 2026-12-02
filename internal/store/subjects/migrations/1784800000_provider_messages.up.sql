-- Provider message correlation.
--
-- Some providers cannot echo the inbox message ID back on their webhooks:
-- AhaSend, for one, carries neither tags nor custom headers in its events and
-- regenerates Message-ID. Their webhooks identify a message only by the ID the
-- provider returned when it accepted the send, so that ID is recorded here and
-- resolved back to the inbox message when the webhook arrives.
--
-- Exactly one of the inbox message columns is set. Both cascade, so a mapping
-- goes away with the message it points at.
CREATE TABLE provider_messages (
    project_id UUID NOT NULL,
    provider_id UUID NOT NULL,
    provider_message_id TEXT NOT NULL,
    user_inbox_message_id UUID REFERENCES user_inbox_messages(id) ON DELETE CASCADE,
    organization_inbox_message_id UUID REFERENCES organization_inbox_messages(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (project_id, provider_id, provider_message_id),
    CONSTRAINT provider_messages_inbox_message_check CHECK (
        num_nonnulls(user_inbox_message_id, organization_inbox_message_id) = 1
    )
);

CREATE INDEX provider_messages_user_inbox_message_idx
    ON provider_messages(user_inbox_message_id)
    WHERE user_inbox_message_id IS NOT NULL;

CREATE INDEX provider_messages_organization_inbox_message_idx
    ON provider_messages(organization_inbox_message_id)
    WHERE organization_inbox_message_id IS NOT NULL;
