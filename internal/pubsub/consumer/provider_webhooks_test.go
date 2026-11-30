package consumer

import (
	"testing"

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

	t.Run("resolves the provider message ID", func(t *testing.T) {
		require.NoError(t, usrs.RecordUserProviderMessage(ctx, projectID, providerID, "aha-1", userMessage.ID))

		h, pub := newHandler()
		require.NoError(t, h.handle(ctx, schemas.ProviderWebhookEvent{
			ProjectID:  projectID,
			ProviderID: providerID,
			Module:     "ahasend",
			EventName:  "provider.delivered",
			MessageID:  "aha-1",
		}, false))

		require.Len(t, pub.published, 1)
		require.Equal(t, schemas.UserEventsProcess(projectID), pub.published[0].Subject)
		event := pub.published[0].Value.(schemas.UserEvent)
		require.Equal(t, userID, event.UserID)
		require.Equal(t, "provider.delivered", event.Name)
		require.Equal(t, userMessage.ID.String(), event.Data["message_id"])
		require.Equal(t, "aha-1", event.Data["provider_message_id"])
		require.Equal(t, "ahasend", event.Data["provider_module"])
	})

	t.Run("uses an echoed inbox message ID", func(t *testing.T) {
		h, pub := newHandler()
		require.NoError(t, h.handle(ctx, schemas.ProviderWebhookEvent{
			ProjectID:      projectID,
			ProviderID:     providerID,
			EventName:      "provider.bounced",
			InboxMessageID: organizationMessage.ID,
		}, false))

		require.Len(t, pub.published, 1)
		require.Equal(t, schemas.OrganizationEventsProcess(projectID), pub.published[0].Subject)
		event := pub.published[0].Value.(schemas.OrganizationEvent)
		require.Equal(t, organizationID, event.OrganizationID)
		require.Equal(t, organizationMessage.ID.String(), event.Data["message_id"])
	})

	t.Run("redelivers an unresolved event until its last attempt", func(t *testing.T) {
		event := schemas.ProviderWebhookEvent{
			ProjectID:  projectID,
			ProviderID: providerID,
			EventName:  "provider.sent",
			MessageID:  "not-recorded-yet",
		}

		h, pub := newHandler()
		err := h.handle(ctx, event, false)
		require.ErrorIs(t, err, errProviderMessageUnresolved)
		require.False(t, IsPermanent(err))

		require.NoError(t, h.handle(ctx, event, true))
		require.Empty(t, pub.published)
	})

	t.Run("rejects an inbox message from another project", func(t *testing.T) {
		h, pub := newHandler()
		err := h.handle(ctx, schemas.ProviderWebhookEvent{
			ProjectID:      uuid.New(),
			ProviderID:     providerID,
			EventName:      "provider.delivered",
			InboxMessageID: userMessage.ID,
		}, false)
		require.True(t, IsPermanent(err))
		require.Empty(t, pub.published)
	})
}
