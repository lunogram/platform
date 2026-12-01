package render

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestLocaleChain(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		wanted, fallback string
		expected         []string
	}{
		"regional with default":   {"nl-BE", "en", []string{"nl-BE", "nl", "en"}},
		"regional default":        {"pt-BR", "en-US", []string{"pt-BR", "pt", "en-US", "en"}},
		"same as default":         {"en", "en", []string{"en"}},
		"case-insensitive dedupe": {"EN-us", "en", []string{"EN-us", "EN"}},
		"base equals default":     {"nl-BE", "nl", []string{"nl-BE", "nl"}},
		"empty wanted":            {"", "en", []string{"en"}},
		"whitespace wanted":       {"  ", "de-AT", []string{"de-AT", "de"}},
		"nothing":                 {"", "", []string{}},
		"no default":              {"fr-CA", "", []string{"fr-CA", "fr"}},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			require.Equal(t, test.expected, LocaleChain(test.wanted, test.fallback))
		})
	}
}

func TestResolveLocale(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		chain, available []string
		expected         string
	}{
		"exact":             {[]string{"nl-BE", "nl", "en"}, []string{"en", "nl-BE"}, "nl-BE"},
		"base":              {[]string{"nl-BE", "nl", "en"}, []string{"en", "nl"}, "nl"},
		"default":           {[]string{"de", "en"}, []string{"en", "nl"}, "en"},
		"project spelling":  {[]string{"pt-br", "pt", "en"}, []string{"pt-BR"}, "pt-BR"},
		"no project locale": {[]string{"de", "en"}, nil, "de"},
		"empty chain":       {nil, []string{"en"}, ""},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			require.Equal(t, test.expected, ResolveLocale(test.chain, test.available))
		})
	}
}

func TestResolveMessages(t *testing.T) {
	t.Parallel()

	messages := map[string]map[string]string{
		"en":    {"subject": "Welcome", "footer.line": "Bye", "cta": "Open"},
		"NL":    {"subject": "Welkom", "footer.line": "Doei"},
		"nl-BE": {"subject": "Welkom in België"},
		"de":    {"only_de": "Hallo"},
		"fr":    {},
	}

	tests := map[string]struct {
		chain    []string
		expected map[string]string
	}{
		"fallback per key": {
			chain:    []string{"nl-BE", "nl", "en"},
			expected: map[string]string{"subject": "Welkom in België", "footer.line": "Doei", "cta": "Open"},
		},
		"base language": {
			chain:    []string{"nl-NL", "nl", "en"},
			expected: map[string]string{"subject": "Welkom", "footer.line": "Doei", "cta": "Open"},
		},
		"default": {
			chain:    []string{"fr", "en"},
			expected: map[string]string{"subject": "Welcome", "footer.line": "Bye", "cta": "Open"},
		},
		"case-insensitive locale": {
			chain:    []string{"NL-be", "Nl", "EN"},
			expected: map[string]string{"subject": "Welkom in België", "footer.line": "Doei", "cta": "Open"},
		},
		"missing everywhere": {
			chain:    []string{"es"},
			expected: map[string]string{},
		},
		"empty chain": {
			chain:    nil,
			expected: map[string]string{},
		},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			require.Equal(t, test.expected, ResolveMessages(messages, test.chain))
		})
	}

	require.Empty(t, ResolveMessages(nil, []string{"en"}))
}

func TestNormalizeMessages(t *testing.T) {
	t.Parallel()

	require.Equal(t, map[string]map[string]string{}, NormalizeMessages(nil))
	require.Equal(t,
		map[string]map[string]string{"en": {"subject": "Hi"}},
		NormalizeMessages(map[string]map[string]string{"en": {"subject": "Hi"}, "nl": {}, "de": nil}),
	)
}

func TestFillPlaceholders(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	data := map[string]any{
		"user": map[string]any{
			"email": "jane@example.com",
			"data":  map[string]any{"first_name": "Jane", "age": float64(42), "vip": true, "score": 1.5, "none": nil},
		},
		"campaign": map[string]any{"title": "Spring"},
		"labels":   map[string]string{"cta": "Shop"},
		"now":      now,
	}

	tests := map[string]struct {
		text     string
		vars     map[string]any
		expected string
	}{
		"no placeholders":   {"Hello", nil, "Hello"},
		"nested path":       {"Hi {user.data.first_name}", nil, "Hi Jane"},
		"multiple":          {"{campaign.title} for {user.email}", nil, "Spring for jane@example.com"},
		"vars win":          {"Hi {user.data.first_name}", map[string]any{"user.data.first_name": "Joe"}, "Hi Joe"},
		"plain var":         {"{count} items", map[string]any{"count": 3}, "3 items"},
		"nil var":           {"[{x}]", map[string]any{"x": nil}, "[]"},
		"missing":           {"[{user.data.last_name}]", nil, "[]"},
		"missing root":      {"[{nope.deeper}]", nil, "[]"},
		"through a string":  {"[{campaign.title.length}]", nil, "[]"},
		"nil value":         {"[{user.data.none}]", nil, "[]"},
		"number":            {"{user.data.age}", nil, "42"},
		"float":             {"{user.data.score}", nil, "1.5"},
		"bool":              {"{user.data.vip}", nil, "true"},
		"string map":        {"{labels.cta}", nil, "Shop"},
		"time":              {"{now}", nil, "2026-01-02T03:04:05Z"},
		"not a placeholder": {"{ user } {1abc} {a..b} {}", nil, "{ user } {1abc} {a..b} {}"},
		"liquid untouched":  {"{{ user.email }}", nil, "{{ user.email }}"},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			require.Equal(t, test.expected, FillPlaceholders(test.text, test.vars, data))
		})
	}
}

func TestValidateMessages(t *testing.T) {
	t.Parallel()

	locales := []string{"en", "nl-BE"}

	for _, messages := range []map[string]map[string]string{
		nil,
		{},
		{"en": {"subject": "Hi", "footer.line_2": "Bye", "a1.b.c3": "x"}, "NL-be": {"subject": "Hoi"}},
	} {
		require.NoError(t, ValidateMessages(messages, locales))
	}

	invalid := []map[string]map[string]string{
		{"en": {"Subject": "Hi"}},
		{"en": {"1subject": "Hi"}},
		{"en": {"footer.": "Hi"}},
		{"en": {"footer..line": "Hi"}},
		{"en": {"foot-er": "Hi"}},
		{"en": {"": "Hi"}},
		{"fr": {"subject": "Hi"}},
		{"": {"subject": "Hi"}},
		{"nl": {"subject": "Hi"}},
	}
	for _, messages := range invalid {
		require.Error(t, ValidateMessages(messages, locales), "%v", messages)
	}
}

func TestLocalize(t *testing.T) {
	t.Parallel()

	data := map[string]any{
		"user": map[string]any{"data": map[string]any{"first_name": "Jane"}},
	}
	messages := map[string]string{
		"subject":     "Welcome, {user.data.first_name}",
		"footer.line": "Sent in {locale}",
	}

	props, liquid := Localize(data, "en", messages)

	// The input is not modified.
	require.NotContains(t, data, "messages")
	require.NotContains(t, data, "locale")

	require.Equal(t, "en", props["locale"])
	require.Equal(t, map[string]any{"subject": "Welcome, {user.data.first_name}", "footer.line": "Sent in {locale}"}, props["messages"])

	require.Equal(t, "en", liquid["locale"])
	require.Equal(t, map[string]any{"subject": "Welcome, Jane", "footer.line": "Sent in en"}, liquid["messages"])

	rendered, err := RenderString(`{{ messages.subject }} / {{ messages["footer.line"] }} / [{{ messages.missing }}]`, liquid)
	require.NoError(t, err)
	require.Equal(t, "Welcome, Jane / Sent in en / []", rendered)

	// Without messages both still carry an (empty) map and the locale.
	props, liquid = Localize(nil, "", nil)
	require.Equal(t, map[string]any{"locale": "", "messages": map[string]any{}}, props)
	require.Equal(t, map[string]any{"locale": "", "messages": map[string]any{}}, liquid)
}
