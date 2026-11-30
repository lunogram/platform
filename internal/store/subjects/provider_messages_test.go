package subjects

import (
	"context"
	"database/sql"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestProviderMessages(t *testing.T) {
	t.Parallel()

	db := NewContainerStore(t)
	ctx := context.Background()
	projectID := uuid.New()
	providerID := uuid.New()

	userID, err := db.UpsertUser(ctx, projectID, UpsertUserParams{
		Identifiers: []ExternalIDParam{{Source: "default", ExternalID: "provider-messages-user"}},
	})
	require.NoError(t, err)
	organizationID, err := db.UpsertOrganization(ctx, projectID, UpsertOrganizationParams{
		Identifiers: []ExternalIDParam{{Source: "default", ExternalID: "provider-messages-org"}},
	})
	require.NoError(t, err)

	userMessage, err := db.CreateUserInboxMessage(ctx, projectID, userID, InboxMessageParams{Channel: "push", Content: titleContent("User")})
	require.NoError(t, err)
	otherUserMessage, err := db.CreateUserInboxMessage(ctx, projectID, userID, InboxMessageParams{Channel: "push", Content: titleContent("Other")})
	require.NoError(t, err)
	organizationMessage, err := db.CreateOrganizationInboxMessage(ctx, projectID, organizationID, InboxMessageParams{Channel: "push", Content: titleContent("Org")})
	require.NoError(t, err)

	t.Run("resolves user and organization messages", func(t *testing.T) {
		require.NoError(t, db.RecordUserProviderMessage(ctx, projectID, providerID, "user-msg", userMessage.ID))
		require.NoError(t, db.RecordOrganizationProviderMessage(ctx, projectID, providerID, "org-msg", organizationMessage.ID))

		got, err := db.LookupProviderMessage(ctx, projectID, providerID, "user-msg")
		require.NoError(t, err)
		require.Equal(t, userMessage.ID, got)

		got, err = db.LookupProviderMessage(ctx, projectID, providerID, "org-msg")
		require.NoError(t, err)
		require.Equal(t, organizationMessage.ID, got)
	})

	t.Run("recording an ID again keeps the first mapping", func(t *testing.T) {
		require.NoError(t, db.RecordUserProviderMessage(ctx, projectID, providerID, "replayed", userMessage.ID))
		require.NoError(t, db.RecordUserProviderMessage(ctx, projectID, providerID, "replayed", otherUserMessage.ID))

		got, err := db.LookupProviderMessage(ctx, projectID, providerID, "replayed")
		require.NoError(t, err)
		require.Equal(t, userMessage.ID, got)
	})

	t.Run("lookups are scoped to the project and provider", func(t *testing.T) {
		require.NoError(t, db.RecordUserProviderMessage(ctx, projectID, providerID, "scoped", userMessage.ID))

		_, err := db.LookupProviderMessage(ctx, projectID, uuid.New(), "scoped")
		require.ErrorIs(t, err, sql.ErrNoRows)

		_, err = db.LookupProviderMessage(ctx, uuid.New(), providerID, "scoped")
		require.ErrorIs(t, err, sql.ErrNoRows)
	})

	t.Run("mappings go away with the user", func(t *testing.T) {
		require.NoError(t, db.RecordUserProviderMessage(ctx, projectID, providerID, "deleted", otherUserMessage.ID))
		require.NoError(t, db.DeleteUser(ctx, projectID, userID))

		_, err := db.LookupProviderMessage(ctx, projectID, providerID, "deleted")
		require.ErrorIs(t, err, sql.ErrNoRows)
	})
}
