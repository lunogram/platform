package consumer

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/pubsub/schemas"
	"github.com/lunogram/platform/internal/store/subjects"
	teststore "github.com/lunogram/platform/internal/store/test"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zaptest"
)

func TestProviderWebhooks(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	logger := zaptest.NewLogger(t)
	_, usrsDB, _ := teststore.RunPostgreSQL(t)
	usrs := subjects.NewState(usrsDB, logger)

	projectID := uuid.New()
	providerID := uuid.New()

	userID, err := usrs.UpsertUser(ctx, projectID, subjects.UpsertUserParams{
		Identifiers: []subjects.ExternalIDParam{{Source: "default", ExternalID: "webhook-user"}},
	})
	require.NoError(t, err)
	userMessage, err := usrs.CreateUserInboxMessage(ctx, projectID, userID, subjects.InboxMessageParams{Channel: "push", Content: []byte(`{"title":"User"}`)})
	require.NoError(t, err)

	organizationID, err := usrs.UpsertOrganization(ctx, projectID, subjects.UpsertOrganizationParams{
		Identifiers: []subjects.ExternalIDParam{{Source: "default", ExternalID: "webhook-org"}},
	})
	require.NoError(t, err)
	organizationMessage, err := usrs.CreateOrganizationInboxMessage(ctx, projectID, organizationID, subjects.InboxMessageParams{Channel: "push", Content: []byte(`{"title":"Org"}`)})
	require.NoError(t, err)

	newHandler := func() (*providerWebhooks, *fakePublisher) {
		pub := &fakePublisher{}
		return &providerWebhooks{logger: logger, usrs: usrs, pub: pub}, pub
	}

	t.Run("resolves a recorded provider message ID", func(t *testing.T) {
		require.NoError(t, recordProviderMessage(ctx, usrs, schemas.ProviderMessageSent{
			ProjectID:          projectID,
			ProviderID:         providerID,
			ProviderMessageID:  "aha-1",
			UserInboxMessageID: userMessage.ID,
		}))

		occurredAt := time.Now().Add(-time.Minute).UTC()

		h, pub := newHandler()
		require.NoError(t, h.handle(ctx, schemas.ProviderWebhookEvent{
			ProjectID:  projectID,
			ProviderID: providerID,
			Module:     "ahasend",
			EventName:  "provider.bounced",
			MessageID:  "aha-1",
			Timestamp:  occurredAt.Format(time.RFC3339Nano),
			Data:       map[string]any{"message_id": "provider-side", "classification": "InvalidRecipient"},
		}, 1))

		require.Len(t, pub.published, 1)
		require.Equal(t, schemas.UserEventsProcess(projectID), pub.published[0].Subject)
		event := pub.published[0].Value.(schemas.UserEvent)
		require.Equal(t, userID, event.UserID)
		require.Equal(t, "provider.bounced", event.Name)
		require.Equal(t, userMessage.ID.String(), event.Data["message_id"], "the provider payload must not overwrite the inbox message ID")
		require.Equal(t, "aha-1", event.Data["provider_message_id"])
		require.Equal(t, "ahasend", event.Data["provider_module"])
		require.Equal(t, map[string]any{"message_id": "provider-side", "classification": "InvalidRecipient"}, event.Data["provider_data"])
		require.NotNil(t, event.OccurredAt)
		require.True(t, occurredAt.Equal(*event.OccurredAt), "the event must keep the provider's timestamp")
	})

	t.Run("uses an echoed inbox message ID", func(t *testing.T) {
		h, pub := newHandler()
		require.NoError(t, h.handle(ctx, schemas.ProviderWebhookEvent{
			ProjectID:      projectID,
			ProviderID:     providerID,
			EventName:      "provider.delivered",
			InboxMessageID: organizationMessage.ID,
		}, 1))

		require.Len(t, pub.published, 1)
		require.Equal(t, schemas.OrganizationEventsProcess(projectID), pub.published[0].Subject)
		event := pub.published[0].Value.(schemas.OrganizationEvent)
		require.Equal(t, organizationID, event.OrganizationID)
		require.Equal(t, organizationMessage.ID.String(), event.Data["message_id"])
	})

	t.Run("records an unusable provider timestamp as now", func(t *testing.T) {
		for _, timestamp := range []string{"", "yesterday", time.Now().Add(time.Hour).Format(time.RFC3339)} {
			h, pub := newHandler()
			require.NoError(t, h.handle(ctx, schemas.ProviderWebhookEvent{
				ProjectID:      projectID,
				ProviderID:     providerID,
				EventName:      "provider.delivered",
				InboxMessageID: userMessage.ID,
				Timestamp:      timestamp,
			}, 1))

			require.Len(t, pub.published, 1)
			require.Nil(t, pub.published[0].Value.(schemas.UserEvent).OccurredAt, "timestamp %q", timestamp)
		}
	})

	t.Run("delays an unresolved event until its last delivery", func(t *testing.T) {
		event := schemas.ProviderWebhookEvent{
			ProjectID:  projectID,
			ProviderID: providerID,
			EventName:  "provider.sent",
			MessageID:  "not-recorded-yet",
		}

		h, pub := newHandler()
		for delivery := 1; delivery < ProviderWebhooksMaxDeliver; delivery++ {
			err := h.handle(ctx, event, delivery)
			delayed, ok := IsDelayed(err)
			require.True(t, ok, "delivery %d must be retried with a delay", delivery)
			require.Equal(t, DefaultBackOff[delivery-1], delayed.Delay)
		}

		require.NoError(t, h.handle(ctx, event, ProviderWebhooksMaxDeliver))
		require.Empty(t, pub.published)
	})

	t.Run("rejects an inbox message from another project", func(t *testing.T) {
		h, pub := newHandler()
		err := h.handle(ctx, schemas.ProviderWebhookEvent{
			ProjectID:      uuid.New(),
			ProviderID:     providerID,
			EventName:      "provider.delivered",
			InboxMessageID: userMessage.ID,
		}, 1)
		require.True(t, IsPermanent(err))
		require.Empty(t, pub.published)
	})

	t.Run("rejects a mapping that names both inbox messages", func(t *testing.T) {
		err := recordProviderMessage(ctx, usrs, schemas.ProviderMessageSent{
			ProjectID:                  projectID,
			ProviderID:                 providerID,
			ProviderMessageID:          "aha-2",
			UserInboxMessageID:         userMessage.ID,
			OrganizationInboxMessageID: organizationMessage.ID,
		})
		require.True(t, IsPermanent(err))
	})
}
