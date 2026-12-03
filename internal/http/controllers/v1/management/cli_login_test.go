package v1

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/config"
	"github.com/lunogram/platform/internal/container"
	"github.com/lunogram/platform/internal/http/controllers/v1/management/oapi"
	"github.com/lunogram/platform/internal/rbac"
	"github.com/lunogram/platform/internal/rbac/access"
	"github.com/lunogram/platform/internal/store"
	"github.com/lunogram/platform/internal/store/management"
	teststore "github.com/lunogram/platform/internal/store/test"
	goredis "github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zaptest"
)

type cliLoginEnv struct {
	controller *CLILoginController
	state      *management.State
	engine     *rbac.Engine
	orgID      uuid.UUID
	projectID  uuid.UUID
	admin      context.Context // a signed-in admin with the given organization role
}

func newCLILoginEnv(t *testing.T, orgRole string, withRedis bool) *cliLoginEnv {
	t.Helper()

	ctx := t.Context()
	mgmtDB, _, _ := teststore.RunPostgreSQL(t)
	state := management.NewState(mgmtDB)

	orgID, err := state.CreateOrganization(ctx, "Test Org")
	require.NoError(t, err)
	projectID, err := state.CreateProject(ctx, management.Project{
		OrganizationID: &orgID,
		Name:           DefaultProject.Name,
		Timezone:       DefaultProject.Timezone,
		Locale:         DefaultProject.Locale,
	})
	require.NoError(t, err)
	adminID, err := state.CreateAdmin(ctx, management.Admin{OrganizationID: orgID, Email: "ada@example.test", Role: "member"})
	require.NoError(t, err)

	actor := rbac.NewActor(rbac.ActorAdmin, adminID.String(), rbac.WithOrganizationID(orgID))
	engine, adminCtx := rbac.TestSetup(t, ctx, actor, orgRole, "")
	require.NoError(t, access.ProvisionProject(ctx, engine, orgID, projectID))

	var rdb *goredis.Client
	if withRedis {
		options, err := goredis.ParseURL(container.RunRedis(t))
		require.NoError(t, err)
		rdb = goredis.NewClient(options)
		t.Cleanup(func() { rdb.Close() })
	}

	cfg := config.Node{
		PublicURL: "https://console.example.test",
		Redis:     config.Redis{KeyPrefix: "test:" + t.Name() + ":"},
	}
	return &cliLoginEnv{
		controller: NewCLILoginController(zaptest.NewLogger(t), state, engine, rdb, cfg, nil),
		state:      state,
		engine:     engine,
		orgID:      orgID,
		projectID:  projectID,
		admin:      adminCtx,
	}
}

func (e *cliLoginEnv) start(t *testing.T) oapi.CLILoginStart {
	t.Helper()
	res := httptest.NewRecorder()
	e.controller.StartCLILogin(res, httptest.NewRequest("POST", "/api/auth/cli", mustJSON(t, oapi.CLILoginStartRequest{ClientName: "luno on test"})))
	require.Equal(t, http.StatusCreated, res.Code, res.Body.String())

	var out oapi.CLILoginStart
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &out))
	return out
}

// poll returns the status code and, on 200, the body.
func (e *cliLoginEnv) poll(t *testing.T, deviceToken string) (int, oapi.CLILoginPoll) {
	t.Helper()
	res := httptest.NewRecorder()
	e.controller.PollCLILogin(res, httptest.NewRequest("POST", "/api/auth/cli/token", mustJSON(t, oapi.CLILoginPollRequest{DeviceToken: deviceToken})))

	var out oapi.CLILoginPoll
	if res.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &out))
	}
	return res.Code, out
}

func (e *cliLoginEnv) approve(t *testing.T, ctx context.Context, code string, projectID uuid.UUID) int {
	t.Helper()
	res := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/admin/cli-logins/"+code+"/approve", mustJSON(t, oapi.CLILoginApproval{ProjectId: projectID})).WithContext(ctx)
	e.controller.ApproveCLILogin(res, req, code)
	return res.Code
}

func (e *cliLoginEnv) get(t *testing.T, code string) int {
	t.Helper()
	res := httptest.NewRecorder()
	e.controller.GetCLILogin(res, httptest.NewRequest("GET", "/api/admin/cli-logins/"+code, nil).WithContext(e.admin), code)
	return res.Code
}

func TestCLILoginApprovedHandsOutAnEditorKeyOnce(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)

	started := e.start(t)
	assert.Equal(t, "https://console.example.test/cli?code="+started.UserCode, started.VerificationUrl)

	status, polled := e.poll(t, started.DeviceToken)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, oapi.CLILoginPending, polled.Status)
	assert.Nil(t, polled.Key)

	// people type codes in lower case and without the dash
	typed := strings.ToLower(strings.ReplaceAll(started.UserCode, "-", ""))
	require.Equal(t, http.StatusOK, e.get(t, typed))
	require.Equal(t, http.StatusNoContent, e.approve(t, e.admin, typed, e.projectID))

	status, polled = e.poll(t, started.DeviceToken)
	require.Equal(t, http.StatusOK, status)
	require.Equal(t, oapi.CLILoginApproved, polled.Status)
	require.NotNil(t, polled.Key)
	assert.Equal(t, e.projectID, polled.Key.ProjectId)
	assert.Equal(t, DefaultProject.Name, polled.Key.ProjectName)
	assert.Equal(t, oapi.ProjectRoleEditor, polled.Key.Role)

	key, err := e.state.GetAPIKeyBySecret(t.Context(), polled.Key.Secret)
	require.NoError(t, err)
	assert.Equal(t, e.projectID, key.ProjectID)
	assert.Equal(t, rbac.ProjectEditor, key.Role)
	assert.Equal(t, "luno on test", key.Name)
	require.NotNil(t, key.Description)
	assert.Contains(t, *key.Description, "ada@example.test")

	allowed, err := e.engine.Check(t.Context(), "user:"+key.ID, string(rbac.Update), rbac.ProjectResourceScope("campaigns", e.projectID))
	require.NoError(t, err)
	assert.True(t, allowed, "the key must carry the editor role")

	status, _ = e.poll(t, started.DeviceToken)
	assert.Equal(t, http.StatusNotFound, status, "the key is handed out once")
	assert.Equal(t, http.StatusNotFound, e.get(t, started.UserCode), "the code is single-use")
}

func TestCLILoginKeepsTheApprovalWhenNoKeyCanBeMade(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)
	require.Equal(t, http.StatusNoContent, e.approve(t, e.admin, started.UserCode, e.projectID))

	// the project goes before the tool collects its key
	require.NoError(t, e.state.DeleteProject(t.Context(), e.projectID, e.orgID))

	for range 2 {
		res := httptest.NewRecorder()
		e.controller.PollCLILogin(res, httptest.NewRequest("POST", "/api/auth/cli/token", mustJSON(t, oapi.CLILoginPollRequest{DeviceToken: started.DeviceToken})))
		require.Equal(t, http.StatusNotFound, res.Code)
		assert.Contains(t, res.Body.String(), "project was deleted", "the approval is still there to retry, not used up")
	}
}

func TestCLILoginKeyIsMadeByOnePollAtATime(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)
	require.Equal(t, http.StatusNoContent, e.approve(t, e.admin, started.UserCode, e.projectID))

	// another poll is creating the key
	deviceHash := hashDeviceToken(started.DeviceToken)
	token, claimed, err := e.controller.logins.claim(t.Context(), deviceHash)
	require.NoError(t, err)
	require.True(t, claimed)

	status, polled := e.poll(t, started.DeviceToken)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, oapi.CLILoginPending, polled.Status, "a second poll must not make a second key")

	// that poll failed and let go: the next one makes the key
	require.NoError(t, e.controller.logins.release(t.Context(), deviceHash, token))
	status, polled = e.poll(t, started.DeviceToken)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, oapi.CLILoginApproved, polled.Status)
}

// A poll that outlives its lease must not hand out its key, nor touch the
// claim of the poll that took over.
func TestCLILoginClaimBelongsToItsPoll(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)
	require.Equal(t, http.StatusNoContent, e.approve(t, e.admin, started.UserCode, e.projectID))

	ctx := t.Context()
	logins := e.controller.logins
	deviceHash := hashDeviceToken(started.DeviceToken)
	stalled, claimed, err := logins.claim(ctx, deviceHash)
	require.NoError(t, err)
	require.True(t, claimed)

	// its lease runs out, and the next poll claims
	require.NoError(t, logins.client.Del(ctx, logins.claimKey(deviceHash)).Err())
	current, claimed, err := logins.claim(ctx, deviceHash)
	require.NoError(t, err)
	require.True(t, claimed)

	done, err := logins.finish(ctx, deviceHash, stalled)
	require.NoError(t, err)
	assert.False(t, done, "the stalled poll must withdraw its key")
	require.NoError(t, logins.release(ctx, deviceHash, stalled))

	_, claimed, err = logins.claim(ctx, deviceHash)
	require.NoError(t, err)
	assert.False(t, claimed, "the current poll still holds its claim")

	done, err = logins.finish(ctx, deviceHash, current)
	require.NoError(t, err)
	assert.True(t, done)
	status, _ := e.poll(t, started.DeviceToken)
	assert.Equal(t, http.StatusNotFound, status, "finished: nothing left to collect")
}

// failingWriter is a connection that broke before the answer got out.
type failingWriter struct{ *httptest.ResponseRecorder }

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("connection reset by peer") }

func TestCLILoginWithdrawsAKeyThatCouldNotBeDelivered(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)
	require.Equal(t, http.StatusNoContent, e.approve(t, e.admin, started.UserCode, e.projectID))

	e.controller.PollCLILogin(failingWriter{httptest.NewRecorder()}, httptest.NewRequest("POST", "/api/auth/cli/token", mustJSON(t, oapi.CLILoginPollRequest{DeviceToken: started.DeviceToken})))

	methods, total, err := e.state.ListAuthMethods(t.Context(), e.projectID, store.Pagination{Limit: 10})
	require.NoError(t, err)
	assert.Zero(t, total, "a key nobody received must not stay usable: %+v", methods)
}

func TestCLILoginDeclined(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)

	res := httptest.NewRecorder()
	e.controller.DeclineCLILogin(res, httptest.NewRequest("POST", "/", nil).WithContext(e.admin), started.UserCode)
	require.Equal(t, http.StatusNoContent, res.Code, res.Body.String())

	assert.Equal(t, http.StatusNotFound, e.approve(t, e.admin, started.UserCode, e.projectID), "a declined code can't be approved after all")

	status, polled := e.poll(t, started.DeviceToken)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, oapi.CLILoginDeclined, polled.Status)
	assert.Nil(t, polled.Key)

	status, _ = e.poll(t, started.DeviceToken)
	assert.Equal(t, http.StatusNotFound, status)
}

func TestCLILoginApprovalNeedsTheRightToCreateKeys(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "member", true)
	started := e.start(t)

	assert.Equal(t, http.StatusForbidden, e.approve(t, e.admin, started.UserCode, e.projectID))

	// a refusal doesn't use up the code: an admin who may approve still can
	assert.Equal(t, http.StatusOK, e.get(t, started.UserCode))
	status, polled := e.poll(t, started.DeviceToken)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, oapi.CLILoginPending, polled.Status)
}

func TestCLILoginApprovalRefusesAnotherOrganizationsProject(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)

	otherOrg, err := e.state.CreateOrganization(t.Context(), "Other Org")
	require.NoError(t, err)
	foreign, err := e.state.CreateProject(t.Context(), management.Project{OrganizationID: &otherOrg, Name: "Theirs", Timezone: "UTC", Locale: "en"})
	require.NoError(t, err)

	assert.Equal(t, http.StatusNotFound, e.approve(t, e.admin, started.UserCode, foreign))
}

func TestCLILoginApprovalIsForAdminsOnly(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	started := e.start(t)

	key := rbac.WithActor(t.Context(), rbac.NewActor(rbac.ActorAPIKey, uuid.NewString(), rbac.WithProjectID(e.projectID)))
	assert.Equal(t, http.StatusForbidden, e.approve(t, key, started.UserCode, e.projectID))
}

func TestCLILoginUnknownDeviceToken(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", true)
	e.start(t)

	status, _ := e.poll(t, "not-a-token")
	assert.Equal(t, http.StatusNotFound, status)
}

func TestCLILoginNeedsRedis(t *testing.T) {
	t.Parallel()
	e := newCLILoginEnv(t, "admin", false)

	res := httptest.NewRecorder()
	e.controller.StartCLILogin(res, httptest.NewRequest("POST", "/api/auth/cli", mustJSON(t, oapi.CLILoginStartRequest{ClientName: "luno"})))
	assert.Equal(t, http.StatusNotFound, res.Code)
}

func TestNormalizeCLIUserCode(t *testing.T) {
	t.Parallel()
	for _, typed := range []string{"BDFG-HJKL", "bdfghjkl", " bdfg-hjkl ", "BDFG HJKL"} {
		assert.Equal(t, "BDFG-HJKL", normalizeCLIUserCode(typed), typed)
	}
}
