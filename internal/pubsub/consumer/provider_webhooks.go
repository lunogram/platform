package consumer

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/pubsub"
	"github.com/lunogram/platform/internal/pubsub/schemas"
	"github.com/lunogram/platform/internal/store/subjects"
	"github.com/nats-io/nats.go/jetstream"
	"go.uber.org/zap"
)

// ProviderWebhooksMaxDeliver bounds how long an event waits for the mapping
// of its provider message ID. A provider can deliver a webhook before the send
// that produced the ID has recorded it, so an unresolved event is redelivered
// along DefaultBackOff, about 13 minutes in all, before it is dropped.
var ProviderWebhooksMaxDeliver = DefaultMaxDeliver

// errProviderMessageUnresolved asks the router to redeliver an event whose
// provider message ID has no mapping yet.
var errProviderMessageUnresolved = errors.New("provider message ID not recorded yet")

// ProviderWebhooksHandler consumes provider webhook events, correlates each
// with the inbox message it reports on, and records it as an event of that
// message's user or organization.
func ProviderWebhooksHandler(logger *zap.Logger, usrs *subjects.State, pub pubsub.Publisher) HandlerFunc {
	h := &providerWebhooks{logger: logger, usrs: usrs, pub: pub}

	return func(ctx context.Context, msg jetstream.Msg) error {
		var event schemas.ProviderWebhookEvent
		if err := json.Unmarshal(msg.Data(), &event); err != nil {
			logger.Error("failed to unmarshal provider webhook event", zap.Error(err))
			return Permanent(err)
		}

		lastAttempt := false
		if meta, err := msg.Metadata(); err == nil {
			lastAttempt = meta.NumDelivered >= uint64(ProviderWebhooksMaxDeliver)
		}

		return h.handle(ctx, event, lastAttempt)
	}
}

type providerWebhooks struct {
	logger *zap.Logger
	usrs   *subjects.State
	pub    pubsub.Publisher
}

func (h *providerWebhooks) handle(ctx context.Context, event schemas.ProviderWebhookEvent, lastAttempt bool) error {
	logger := h.logger.With(
		zap.Stringer("project_id", event.ProjectID),
		zap.Stringer("provider_id", event.ProviderID),
		zap.String("event_name", event.EventName),
		zap.String("provider_message_id", event.MessageID),
	)

	inboxMessageID := event.InboxMessageID
	if inboxMessageID == uuid.Nil {
		if event.MessageID == "" {
			return Permanentf("provider webhook event %s identifies no message", event.EventName)
		}

		id, err := h.usrs.LookupProviderMessage(ctx, event.ProjectID, event.ProviderID, event.MessageID)
		if errors.Is(err, sql.ErrNoRows) {
			if lastAttempt {
				// Either the send never recorded the ID or the message was
				// not sent through Lunogram, e.g. from another application
				// sharing the provider account.
				logger.Warn("dropping provider webhook event for an unknown provider message ID")
				return nil
			}
			return errProviderMessageUnresolved
		}
		if err != nil {
			return fmt.Errorf("lookup provider message: %w", err)
		}
		inboxMessageID = id
	}

	message, err := h.inboxMessage(ctx, inboxMessageID)
	if errors.Is(err, sql.ErrNoRows) {
		logger.Warn("dropping provider webhook event for a deleted inbox message", zap.Stringer("inbox_message_id", inboxMessageID))
		return nil
	}
	if err != nil {
		return fmt.Errorf("load inbox message %s: %w", inboxMessageID, err)
	}

	// The project comes from the webhook URL. A module that echoed back an
	// inbox message ID from another project must not write into it.
	if message.ProjectID != event.ProjectID {
		return Permanentf("inbox message %s does not belong to project %s", message.ID, event.ProjectID)
	}

	return publishInboxEvent(ctx, h.pub, message, event.EventName, map[string]any{
		"provider_id":         event.ProviderID.String(),
		"provider_module":     event.Module,
		"provider_message_id": event.MessageID,
	})
}

// inboxMessage loads an inbox message that may belong to a user or an
// organization.
func (h *providerWebhooks) inboxMessage(ctx context.Context, id uuid.UUID) (*subjects.InboxMessage, error) {
	message, err := h.usrs.GetUserInboxMessageByID(ctx, id)
	if !errors.Is(err, sql.ErrNoRows) {
		return message, err
	}
	return h.usrs.GetOrganizationInboxMessageByID(ctx, id)
}
