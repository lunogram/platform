package render

import (
	"fmt"
	"maps"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// messageKeyPattern matches campaign message keys: lowercase segments
// grouped with dots, e.g. "subject" or "footer.line".
var messageKeyPattern = regexp.MustCompile(`^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$`)

// placeholderPattern matches "{path}" placeholders in message values. It is
// identical to the pattern used by the email renderer's t().
var placeholderPattern = regexp.MustCompile(`\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}`)

// ValidateMessages reports the first invalid entry of a campaign messages
// map: a key not matching the message key pattern or an empty locale key.
func ValidateMessages(messages map[string]map[string]string) error {
	for key, values := range messages {
		if !messageKeyPattern.MatchString(key) {
			return fmt.Errorf("invalid message key %q: use lowercase letters, digits and underscores, grouped with dots", key)
		}
		for locale := range values {
			if strings.TrimSpace(locale) == "" {
				return fmt.Errorf("message %q has an empty locale key", key)
			}
		}
	}
	return nil
}

// LocaleChain returns the locales to try, in order, for a wanted locale and
// the project's default locale: [wanted, base(wanted), fallback,
// base(fallback)], deduplicated case-insensitively and without empty
// entries. base("nl-BE") is "nl".
func LocaleChain(wanted, fallback string) []string {
	chain := make([]string, 0, 4)
	add := func(locale string) {
		if locale == "" {
			return
		}
		for _, existing := range chain {
			if strings.EqualFold(existing, locale) {
				return
			}
		}
		chain = append(chain, locale)
	}

	for _, locale := range []string{strings.TrimSpace(wanted), strings.TrimSpace(fallback)} {
		add(locale)
		add(baseLocale(locale))
	}

	return chain
}

func baseLocale(locale string) string {
	base, _, _ := strings.Cut(locale, "-")
	return base
}

// ResolveLocale returns the first chain entry that is one of the available
// locales, spelled as in available. Without a match it returns the first
// chain entry, or "" for an empty chain.
func ResolveLocale(chain []string, available []string) string {
	for _, locale := range chain {
		for _, candidate := range available {
			if strings.EqualFold(locale, candidate) {
				return candidate
			}
		}
	}
	if len(chain) > 0 {
		return chain[0]
	}
	return ""
}

// ResolveMessages returns, for every key, the value of the first chain
// entry the key has a value for. Keys without any are left out. The values
// are returned raw: their placeholders are not filled.
func ResolveMessages(messages map[string]map[string]string, chain []string) map[string]string {
	resolved := make(map[string]string, len(messages))
	for key, values := range messages {
		if value, ok := lookupLocale(values, chain); ok {
			resolved[key] = value
		}
	}
	return resolved
}

func lookupLocale(values map[string]string, chain []string) (string, bool) {
	for _, locale := range chain {
		if value, ok := values[locale]; ok {
			return value, true
		}
		for candidate, value := range values {
			if strings.EqualFold(candidate, locale) {
				return value, true
			}
		}
	}
	return "", false
}

// FillPlaceholders replaces every "{path}" placeholder of text. A path that
// is a key of vars takes that value; any other path is looked up, by its
// dot-separated segments, in data. Missing and nil values become "".
func FillPlaceholders(text string, vars, data map[string]any) string {
	if !strings.Contains(text, "{") {
		return text
	}

	return placeholderPattern.ReplaceAllStringFunc(text, func(match string) string {
		name := match[1 : len(match)-1]
		if value, ok := vars[name]; ok {
			return placeholderString(value)
		}
		return placeholderString(lookupPath(data, name))
	})
}

func lookupPath(data map[string]any, path string) any {
	var current any = data
	for segment := range strings.SplitSeq(path, ".") {
		switch node := current.(type) {
		case map[string]any:
			current = node[segment]
		case map[string]string:
			value, ok := node[segment]
			if !ok {
				return nil
			}
			current = value
		default:
			return nil
		}
	}
	return current
}

func placeholderString(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return v
	case bool:
		return strconv.FormatBool(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case float32:
		return strconv.FormatFloat(float64(v), 'f', -1, 32)
	case time.Time:
		// Matches the JSON encoding the email renderer receives.
		return v.Format(time.RFC3339Nano)
	default:
		return fmt.Sprint(v)
	}
}

// Localize returns the two render contexts for a localized render, each a
// shallow copy of data with "locale" set:
//   - props, for the React Email renderer, carries the raw resolved
//     messages; the renderer builds t() from them.
//   - liquid, for Liquid fields, carries the messages with their
//     placeholders filled from props, so "{{ messages.subject }}" works.
func Localize(data map[string]any, locale string, messages map[string]string) (props, liquid map[string]any) {
	raw := make(map[string]any, len(messages))
	for key, value := range messages {
		raw[key] = value
	}

	props = maps.Clone(data)
	if props == nil {
		props = make(map[string]any, 2)
	}
	props["locale"] = locale
	props["messages"] = raw

	// Placeholders resolve from the same context t() sees in the renderer.
	filled := make(map[string]any, len(messages))
	for key, value := range messages {
		filled[key] = FillPlaceholders(value, nil, props)
	}

	liquid = maps.Clone(props)
	liquid["messages"] = filled

	return props, liquid
}
