package v1

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/config"
	"github.com/lunogram/platform/internal/http/controllers/v1/management/oapi"
	httpjson "github.com/lunogram/platform/internal/http/json"
	"github.com/lunogram/platform/internal/http/problem"
	"github.com/lunogram/platform/internal/ratelimit"
	"github.com/lunogram/platform/internal/rbac"
	"github.com/lunogram/platform/internal/rbac/access"
	"github.com/lunogram/platform/internal/sso"
	"github.com/lunogram/platform/internal/store"
	"github.com/lunogram/platform/internal/store/management"
	goredis "github.com/redis/go-redis/v9"
	"go.uber.org/zap"
)

const (
	// cliLoginTTL is how long a started login waits for somebody to confirm it:
	// long enough to open a browser and sign in, short enough that a code read
	// off a screen is worthless soon after.
	cliLoginTTL = 10 * time.Minute

	// cliLoginInterval is how often a tool may poll, the RFC 8628 default.
	cliLoginInterval = 5 * time.Second

	// cliMintLease bounds how long one poll holds an approved login while it
	// creates the key: far longer than a database insert and an RBAC write,
	// short enough that a poll which died mid-way doesn't strand the login.
	cliMintLease = 30 * time.Second

	// cliStartIPLimit bounds how many logins one source may start. Each one
	// holds Redis keys for cliLoginTTL.
	cliStartIPLimit  = 20
	cliStartIPWindow = time.Hour

	// cliUserCodeAlphabet has no vowels, so a code never spells a word, and no
	// letters that read like digits.
	cliUserCodeAlphabet = "BCDFGHJKLMNPQRSTVWXZ"
)

var cliStartSourceUse = budget{prefix: "auth:cli:ip:", limit: cliStartIPLimit, window: cliStartIPWindow}

// cliLogin is a command-line login between its start and its end. It is keyed by
// a digest of the tool's device token; the user code points at that key.
type cliLogin struct {
	UserCode   string                  `json:"user_code"`
	ClientName string                  `json:"client_name"`
	ExpiresAt  time.Time               `json:"expires_at"`
	Status     oapi.CLILoginPollStatus `json:"status"`

	// Set on approval. The key itself is minted when the tool polls, so a
	// plaintext secret never waits in Redis and a login nobody collects leaves
	// no key behind.
	ProjectID      uuid.UUID `json:"project_id,omitempty"`
	OrganizationID uuid.UUID `json:"organization_id,omitempty"`
	ApprovedBy     string    `json:"approved_by,omitempty"`
}

var errCLILoginNotFound = errors.New("no command-line login is in progress for this code")

// cliLoginStore holds command-line logins in Redis: a login starts on whichever
// replica answered the tool and is confirmed on whichever served the console.
type cliLoginStore struct {
	client *goredis.Client
	prefix string
}

func (s *cliLoginStore) loginKey(deviceHash string) string { return s.prefix + "login:" + deviceHash }
func (s *cliLoginStore) codeKey(code string) string        { return s.prefix + "code:" + code }
func (s *cliLoginStore) claimKey(deviceHash string) string { return s.prefix + "claim:" + deviceHash }

// create stores a new login, retrying on the rare user code collision.
func (s *cliLoginStore) create(ctx context.Context, deviceHash string, login cliLogin) (cliLogin, error) {
	for range 5 {
		code, err := newCLIUserCode()
		if err != nil {
			return cliLogin{}, err
		}
		claimed, err := s.client.SetNX(ctx, s.codeKey(code), deviceHash, cliLoginTTL).Result()
		if err != nil {
			return cliLogin{}, err
		}
		if !claimed {
			continue
		}

		login.UserCode = code
		encoded, err := json.Marshal(login)
		if err != nil {
			return cliLogin{}, err
		}
		if err := s.client.Set(ctx, s.loginKey(deviceHash), encoded, cliLoginTTL).Err(); err != nil {
			return cliLogin{}, err
		}
		return login, nil
	}
	return cliLogin{}, errors.New("could not find a free user code")
}

func (s *cliLoginStore) load(ctx context.Context, deviceHash string) (cliLogin, error) {
	return s.read(ctx, s.client, deviceHash)
}

// read loads a login through c, the client or a transaction watching it.
func (s *cliLoginStore) read(ctx context.Context, c goredis.Cmdable, deviceHash string) (cliLogin, error) {
	encoded, err := c.Get(ctx, s.loginKey(deviceHash)).Bytes()
	if errors.Is(err, goredis.Nil) {
		return cliLogin{}, errCLILoginNotFound
	}
	if err != nil {
		return cliLogin{}, err
	}
	var login cliLogin
	if err := json.Unmarshal(encoded, &login); err != nil {
		return cliLogin{}, errCLILoginNotFound
	}
	return login, nil
}

// pending returns the pending login a user code belongs to.
func (s *cliLoginStore) pending(ctx context.Context, code string) (cliLogin, error) {
	deviceHash, err := s.client.Get(ctx, s.codeKey(code)).Result()
	if errors.Is(err, goredis.Nil) {
		return cliLogin{}, errCLILoginNotFound
	}
	if err != nil {
		return cliLogin{}, err
	}
	login, err := s.load(ctx, deviceHash)
	if err != nil {
		return cliLogin{}, err
	}
	if login.Status != oapi.CLILoginPending {
		return cliLogin{}, errCLILoginNotFound
	}
	return login, nil
}

// decide records an approval or a decline and spends the user code, in one
// transaction: a request that fails half way (or is cancelled) changes
// nothing, so the login can still be decided, and of two decisions on one
// code only one lands.
func (s *cliLoginStore) decide(ctx context.Context, code string, decide func(*cliLogin)) error {
	codeKey := s.codeKey(code)
	err := s.client.Watch(ctx, func(tx *goredis.Tx) error {
		deviceHash, err := tx.Get(ctx, codeKey).Result()
		if errors.Is(err, goredis.Nil) {
			return errCLILoginNotFound
		}
		if err != nil {
			return err
		}
		loginKey := s.loginKey(deviceHash)
		if err := tx.Watch(ctx, loginKey).Err(); err != nil {
			return err
		}
		login, err := s.read(ctx, tx, deviceHash)
		if err != nil {
			return err
		}
		if login.Status != oapi.CLILoginPending {
			return errCLILoginNotFound
		}

		decide(&login)
		encoded, err := json.Marshal(login)
		if err != nil {
			return err
		}
		_, err = tx.TxPipelined(ctx, func(pipe goredis.Pipeliner) error {
			// KEEPTTL: a decision does not extend the login's life. XX: a
			// login that lapsed meanwhile stays gone rather than coming back
			// without an expiry.
			pipe.SetArgs(ctx, loginKey, encoded, goredis.SetArgs{KeepTTL: true, Mode: "XX"})
			pipe.Del(ctx, codeKey)
			return nil
		})
		return err
	}, codeKey)
	if errors.Is(err, goredis.TxFailedErr) || errors.Is(err, goredis.Nil) {
		// another decision, or the login lapsing, got there first
		return errCLILoginNotFound
	}
	return err
}

// take ends a declined login and returns it. GETDEL makes the hand-over single
// use: of two concurrent polls, one gets the login and the other a 404.
func (s *cliLoginStore) take(ctx context.Context, deviceHash string) (cliLogin, error) {
	encoded, err := s.client.GetDel(ctx, s.loginKey(deviceHash)).Bytes()
	if errors.Is(err, goredis.Nil) {
		return cliLogin{}, errCLILoginNotFound
	}
	if err != nil {
		return cliLogin{}, err
	}
	var login cliLogin
	if err := json.Unmarshal(encoded, &login); err != nil {
		return cliLogin{}, errCLILoginNotFound
	}
	return login, nil
}

// cliOwnedRelease and cliOwnedFinish act only for the poll holding the claim,
// so a poll that outlived its lease can't touch the claim of the one after it.
var (
	cliOwnedRelease = goredis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0`)
	cliOwnedFinish = goredis.NewScript(`
if redis.call("GET", KEYS[2]) == ARGV[1] then
  redis.call("DEL", KEYS[1], KEYS[2])
  return 1
end
return 0`)
)

// claim reserves an approved login for the one poll that creates its key, and
// returns the token that proves the claim is that poll's.
func (s *cliLoginStore) claim(ctx context.Context, deviceHash string) (string, bool, error) {
	token, err := sso.NewOpaqueValue()
	if err != nil {
		return "", false, err
	}
	claimed, err := s.client.SetNX(ctx, s.claimKey(deviceHash), token, cliMintLease).Result()
	return token, claimed, err
}

// release hands an approved login back after its key could not be created.
func (s *cliLoginStore) release(ctx context.Context, deviceHash, token string) error {
	return cliOwnedRelease.Run(ctx, s.client, []string{s.claimKey(deviceHash)}, token).Err()
}

// finish ends an approved login, if the claim is still the caller's. Only then
// may its key go out: false means the lease ran out and another poll may be
// making a key of its own.
func (s *cliLoginStore) finish(ctx context.Context, deviceHash, token string) (bool, error) {
	done, err := cliOwnedFinish.Run(ctx, s.client, []string{s.loginKey(deviceHash), s.claimKey(deviceHash)}, token).Int()
	return done == 1, err
}

// NewCLILoginController serves the command-line login. Without Redis its
// endpoints answer 404: the login has to survive moving between replicas.
func NewCLILoginController(logger *zap.Logger, mgmt *management.State, engine *rbac.Engine, rdb *goredis.Client, cfg config.Node, limiter *ratelimit.Limiter) *CLILoginController {
	controller := &CLILoginController{
		logger:    logger,
		store:     mgmt,
		engine:    engine,
		throttle:  newThrottle(limiter, cfg.RateLimit.TrustedProxyHops),
		publicURL: cfg.PublicBaseURL(),
	}
	if rdb != nil {
		controller.logins = &cliLoginStore{client: rdb, prefix: cfg.Redis.KeyPrefix + "auth:cli:"}
	}
	return controller
}

type CLILoginController struct {
	logger    *zap.Logger
	store     *management.State
	engine    *rbac.Engine
	throttle  *throttle
	logins    *cliLoginStore
	publicURL string
}

func (c *CLILoginController) StartCLILogin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !c.available(w) {
		return
	}

	var body oapi.StartCLILoginJSONRequestBody
	if err := httpjson.Decode(r.Body, &body); err != nil {
		oapi.WriteProblem(w, err)
		return
	}
	clientName := strings.TrimSpace(body.ClientName)
	if clientName == "" {
		oapi.WriteProblem(w, problem.ErrBadRequest(problem.Describe("client_name is required")))
		return
	}

	budgets := map[budget]string{cliStartSourceUse: c.throttle.sourceKey(r)}
	if tripped, retryAfter := c.throttle.claim(ctx, budgets); tripped {
		writeTooManyRequests(w, retryAfter)
		return
	}

	deviceToken, err := sso.NewOpaqueValue()
	if err != nil {
		oapi.WriteProblem(w, err)
		return
	}
	login, err := c.logins.create(ctx, hashDeviceToken(deviceToken), cliLogin{
		ClientName: clientName,
		ExpiresAt:  time.Now().Add(cliLoginTTL).UTC(),
		Status:     oapi.CLILoginPending,
	})
	if err != nil {
		c.logger.Error("failed to start a command-line login", zap.Error(err))
		oapi.WriteProblem(w, err)
		return
	}

	httpjson.Write(w, http.StatusCreated, oapi.CLILoginStart{
		DeviceToken:     deviceToken,
		UserCode:        login.UserCode,
		VerificationUrl: c.publicURL + "/cli?code=" + url.QueryEscape(login.UserCode),
		ExpiresIn:       int(cliLoginTTL.Seconds()),
		Interval:        int(cliLoginInterval.Seconds()),
	})
}

func (c *CLILoginController) PollCLILogin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !c.available(w) {
		return
	}

	var body oapi.PollCLILoginJSONRequestBody
	if err := httpjson.Decode(r.Body, &body); err != nil {
		oapi.WriteProblem(w, err)
		return
	}
	deviceHash := hashDeviceToken(body.DeviceToken)

	login, err := c.logins.load(ctx, deviceHash)
	if err != nil {
		c.writeLoginError(w, err)
		return
	}
	if login.Status == oapi.CLILoginPending {
		httpjson.Write(w, http.StatusOK, oapi.CLILoginPoll{Status: oapi.CLILoginPending})
		return
	}

	if login.Status != oapi.CLILoginApproved {
		if _, err := c.logins.take(ctx, deviceHash); err != nil {
			c.writeLoginError(w, err)
			return
		}
		httpjson.Write(w, http.StatusOK, oapi.CLILoginPoll{Status: oapi.CLILoginDeclined})
		return
	}

	// One poll at a time creates the key; a concurrent one is told to keep
	// waiting and finds the login gone once the key is handed over.
	token, claimed, err := c.logins.claim(ctx, deviceHash)
	if err != nil {
		c.writeLoginError(w, err)
		return
	}
	if !claimed {
		httpjson.Write(w, http.StatusOK, oapi.CLILoginPoll{Status: oapi.CLILoginPending})
		return
	}
	// Holding a claim, the poll runs to the end even if the tool hangs up:
	// a key made must be either handed over or withdrawn.
	ctx = context.WithoutCancel(ctx)
	release := func() {
		if err := c.logins.release(ctx, deviceHash, token); err != nil {
			c.logger.Error("failed to release a command-line login", zap.Error(err))
		}
	}

	// A poll that read the login before another one finished it can claim
	// right after; finish deletes the login and the claim together, so the
	// login being gone now is what tells it the key went out already.
	if _, err := c.logins.load(ctx, deviceHash); err != nil {
		release()
		c.writeLoginError(w, err)
		return
	}

	key, methodID, err := c.mintKey(ctx, login)
	if err != nil {
		// The login stays approved, so the tool's next poll tries again.
		release()
		oapi.WriteProblem(w, err)
		return
	}

	// The key goes out only once the login is recorded as finished. Otherwise
	// it is withdrawn: this poll's lease ran out and another may be making its
	// own, or the login would stay approved and could be collected again.
	done, err := c.logins.finish(ctx, deviceHash, token)
	if err != nil || !done {
		c.revokeKey(ctx, key.ProjectId, methodID)
		if err != nil {
			release()
			c.writeLoginError(w, err)
			return
		}
		httpjson.Write(w, http.StatusOK, oapi.CLILoginPoll{Status: oapi.CLILoginPending})
		return
	}
	c.deliverKey(w, r, key, methodID)
}

// deliverKey writes the approved login's key, and withdraws it when the tool
// is known not to receive it: it hung up during the minting, or the write
// failed. The login is finished either way, so a key nobody can collect must
// not stay usable.
func (c *CLILoginController) deliverKey(w http.ResponseWriter, r *http.Request, key *oapi.CLILoginKey, methodID uuid.UUID) {
	encoded, err := json.Marshal(oapi.CLILoginPoll{Status: oapi.CLILoginApproved, Key: key})
	if err == nil {
		err = r.Context().Err()
	}
	if err == nil {
		w.Header().Set(httpjson.ContentType, httpjson.ApplicationJSON)
		w.WriteHeader(http.StatusOK)
		_, err = w.Write(encoded)
	}
	if err != nil {
		c.logger.Warn("command-line login key not delivered, withdrawing it", zap.Error(err))
		c.revokeKey(context.WithoutCancel(r.Context()), key.ProjectId, methodID)
	}
}

func (c *CLILoginController) GetCLILogin(w http.ResponseWriter, r *http.Request, userCode oapi.CLILoginUserCode) {
	ctx := r.Context()
	if !c.available(w) {
		return
	}
	if _, err := adminActorID(rbac.FromContext(ctx)); err != nil {
		oapi.WriteProblem(w, err)
		return
	}

	login, err := c.logins.pending(ctx, normalizeCLIUserCode(userCode))
	if err != nil {
		c.writeLoginError(w, err)
		return
	}
	httpjson.Write(w, http.StatusOK, oapi.CLILogin{
		UserCode:   login.UserCode,
		ClientName: login.ClientName,
		ExpiresAt:  login.ExpiresAt,
	})
}

func (c *CLILoginController) ApproveCLILogin(w http.ResponseWriter, r *http.Request, userCode oapi.CLILoginUserCode) {
	ctx := r.Context()
	if !c.available(w) {
		return
	}
	actor := rbac.FromContext(ctx)
	adminID, err := adminActorID(actor)
	if err != nil {
		oapi.WriteProblem(w, err)
		return
	}

	var body oapi.ApproveCLILoginJSONRequestBody
	if err := httpjson.Decode(r.Body, &body); err != nil {
		oapi.WriteProblem(w, err)
		return
	}

	// The same check as creating an API key in the project by hand: the key
	// this approval grants is one.
	if err := c.engine.Allowed(ctx, rbac.Create, rbac.OrganizationScope(actor.OrganizationID)); err != nil {
		oapi.WriteProblem(w, err)
		return
	}
	project, err := c.store.GetProjectInOrganization(ctx, body.ProjectId, actor.OrganizationID, nil)
	if errors.Is(err, store.ErrNoRows) {
		oapi.WriteProblem(w, problem.ErrNotFound(problem.Describe("project not found")))
		return
	}
	if err != nil {
		c.logger.Error("failed to load project for a command-line login", zap.Stringer("project_id", body.ProjectId), zap.Error(err))
		oapi.WriteProblem(w, err)
		return
	}

	approvedBy := adminID.String()
	if admin, err := c.store.GetAdmin(ctx, adminID); err == nil {
		approvedBy = admin.Email
	}

	err = c.logins.decide(ctx, normalizeCLIUserCode(userCode), func(login *cliLogin) {
		login.Status = oapi.CLILoginApproved
		login.ProjectID = project.ID
		login.OrganizationID = actor.OrganizationID
		login.ApprovedBy = approvedBy
	})
	if err != nil {
		c.writeLoginError(w, err)
		return
	}

	c.logger.Info("command-line login approved", zap.Stringer("project_id", project.ID), zap.Stringer("admin_id", adminID))
	w.WriteHeader(http.StatusNoContent)
}

func (c *CLILoginController) DeclineCLILogin(w http.ResponseWriter, r *http.Request, userCode oapi.CLILoginUserCode) {
	ctx := r.Context()
	if !c.available(w) {
		return
	}
	if _, err := adminActorID(rbac.FromContext(ctx)); err != nil {
		oapi.WriteProblem(w, err)
		return
	}

	err := c.logins.decide(ctx, normalizeCLIUserCode(userCode), func(login *cliLogin) {
		login.Status = oapi.CLILoginDeclined
	})
	if err != nil {
		c.writeLoginError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// mintKey creates the editor API key an approved login grants.
func (c *CLILoginController) mintKey(ctx context.Context, login cliLogin) (*oapi.CLILoginKey, uuid.UUID, error) {
	logger := c.logger.With(zap.Stringer("project_id", login.ProjectID))

	project, err := c.store.GetProjectInOrganization(ctx, login.ProjectID, login.OrganizationID, nil)
	if errors.Is(err, store.ErrNoRows) {
		return nil, uuid.Nil, problem.ErrNotFound(problem.Describe("the project was deleted before the login finished"))
	}
	if err != nil {
		logger.Error("failed to load project for a command-line login", zap.Error(err))
		return nil, uuid.Nil, err
	}

	description := "Created by a command-line login, approved by " + login.ApprovedBy
	method, err := c.store.CreateAuthMethod(ctx, project.ID, management.CreateAuthMethodInput{
		Type:         management.MethodTypeAPIKey,
		Name:         login.ClientName,
		Description:  &description,
		Role:         rbac.ProjectEditor,
		SubjectScope: management.SubjectScopeAll,
	})
	if err != nil {
		logger.Error("failed to create the API key for a command-line login", zap.Error(err))
		return nil, uuid.Nil, err
	}

	// As in CreateAuthMethod: never leave a usable credential without its
	// authorization.
	if err := access.ProvisionApiKey(ctx, c.engine, method.ID, project.ID, rbac.ProjectEditor); err != nil {
		logger.Error("failed to provision RBAC for a command-line login key, rolling back", zap.Error(err))
		if delErr := c.store.DeleteAuthMethod(ctx, project.ID, method.ID); delErr != nil {
			logger.Error("failed to roll back a command-line login key", zap.Stringer("method_id", method.ID), zap.Error(delErr))
		}
		return nil, uuid.Nil, err
	}

	logger.Info("command-line login key created", zap.Stringer("method_id", method.ID))
	return &oapi.CLILoginKey{
		Secret:         *method.Secret,
		ProjectId:      project.ID,
		ProjectName:    project.Name,
		OrganizationId: login.OrganizationID,
		Role:           oapi.ProjectRoleEditor,
	}, method.ID, nil
}

// revokeKey withdraws a key that was made but must not go out.
func (c *CLILoginController) revokeKey(ctx context.Context, projectID, methodID uuid.UUID) {
	logger := c.logger.With(zap.Stringer("project_id", projectID), zap.Stringer("method_id", methodID))
	if err := access.DeprovisionApiKey(ctx, c.engine, methodID, projectID, rbac.ProjectEditor); err != nil {
		logger.Error("failed to deprovision a withdrawn command-line login key", zap.Error(err))
	}
	if err := c.store.DeleteAuthMethod(ctx, projectID, methodID); err != nil {
		logger.Error("failed to delete a withdrawn command-line login key", zap.Error(err))
	}
}

func (c *CLILoginController) available(w http.ResponseWriter) bool {
	if c.logins == nil {
		oapi.WriteProblem(w, problem.ErrNotFound(problem.Describe("command-line login is not available on this deployment")))
		return false
	}
	return true
}

func (c *CLILoginController) writeLoginError(w http.ResponseWriter, err error) {
	if errors.Is(err, errCLILoginNotFound) {
		oapi.WriteProblem(w, problem.ErrNotFound(problem.Describe("this login has expired or already finished; start a new one")))
		return
	}
	c.logger.Error("command-line login failed", zap.Error(err))
	oapi.WriteProblem(w, err)
}

// hashDeviceToken keys a login by a digest, so the Redis keyspace holds nothing
// a tool could poll with.
func hashDeviceToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// newCLIUserCode returns a code like BDFG-HJKL: 20^8 combinations, which is
// plenty for a value that lives ten minutes and is only redeemable by a
// signed-in admin.
func newCLIUserCode() (string, error) {
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	code := make([]byte, 0, 9)
	for i, b := range raw {
		if i == 4 {
			code = append(code, '-')
		}
		// 256 is not a multiple of 20; the bias toward the first 16 letters is
		// under 1% per character and of no consequence here.
		code = append(code, cliUserCodeAlphabet[int(b)%len(cliUserCodeAlphabet)])
	}
	return string(code), nil
}

// normalizeCLIUserCode accepts a code as people type it: any case, with or
// without the dash, with stray spaces.
func normalizeCLIUserCode(code string) string {
	code = strings.ToUpper(strings.NewReplacer("-", "", " ", "").Replace(code))
	if len(code) != 8 {
		return code
	}
	return code[:4] + "-" + code[4:]
}
