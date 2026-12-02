package subjects

import (
	"context"

	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/store"
)

func NewProviderMessagesStore(db store.DB) *ProviderMessagesStore {
	return &ProviderMessagesStore{db: db}
}

// ProviderMessagesStore maps the message ID a provider returned for a send to
// the inbox message it delivered, for providers whose webhooks identify a
// message only by that ID.
type ProviderMessagesStore struct {
	db store.DB
}

// RecordUserProviderMessage maps providerMessageID to a user inbox message.
// Recording the same ID again, as a redelivered send that the provider replays
// does, keeps the existing mapping.
func (s *ProviderMessagesStore) RecordUserProviderMessage(ctx context.Context, projectID, providerID uuid.UUID, providerMessageID string, inboxMessageID uuid.UUID) error {
	stmt := `
	INSERT INTO provider_messages (project_id, provider_id, provider_message_id, user_inbox_message_id)
	VALUES ($1, $2, $3, $4)
	ON CONFLICT (project_id, provider_id, provider_message_id) DO NOTHING`

	_, err := s.db.ExecContext(ctx, stmt, projectID, providerID, providerMessageID, inboxMessageID)
	return err
}

// RecordOrganizationProviderMessage maps providerMessageID to an organization
// inbox message. Recording the same ID again keeps the existing mapping.
func (s *ProviderMessagesStore) RecordOrganizationProviderMessage(ctx context.Context, projectID, providerID uuid.UUID, providerMessageID string, inboxMessageID uuid.UUID) error {
	stmt := `
	INSERT INTO provider_messages (project_id, provider_id, provider_message_id, organization_inbox_message_id)
	VALUES ($1, $2, $3, $4)
	ON CONFLICT (project_id, provider_id, provider_message_id) DO NOTHING`

	_, err := s.db.ExecContext(ctx, stmt, projectID, providerID, providerMessageID, inboxMessageID)
	return err
}

// LookupProviderMessage returns the user or organization inbox message that
// providerMessageID was recorded for. It returns sql.ErrNoRows when the
// provider sent no message under that ID for this project and provider.
func (s *ProviderMessagesStore) LookupProviderMessage(ctx context.Context, projectID, providerID uuid.UUID, providerMessageID string) (uuid.UUID, error) {
	stmt := `
	SELECT COALESCE(user_inbox_message_id, organization_inbox_message_id)
	FROM provider_messages
	WHERE project_id = $1 AND provider_id = $2 AND provider_message_id = $3`

	var inboxMessageID uuid.UUID
	err := s.db.GetContext(ctx, &inboxMessageID, stmt, projectID, providerID, providerMessageID)
	return inboxMessageID, err
}
