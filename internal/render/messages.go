package render

import (
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"slices"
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

// FlattenMessages turns messages as authored, by locale key and then by
// key with string or group values, into the stored form: by locale key and
// then by full message key, groups joined with dots ({"event": {"cta": "Open"}}
// becomes {"event.cta": "Open"}). A key may itself contain dots. Empty groups
// and locales without strings are dropped. Errors name the locale and key
// of an empty key (or empty dot-separated part), a value that is neither a
// string nor a group, a full key defined twice, or a key that is both a
// string and a group.
func FlattenMessages(messages map[string]map[string]any) (map[string]map[string]string, error) {
	flat := make(map[string]map[string]string, len(messages))
	for _, locale := range slices.Sorted(maps.Keys(messages)) {
		values, err := FlattenGroup(messages[locale])
		if err != nil {
			return nil, fmt.Errorf("locale %q: %w", locale, err)
		}
		if len(values) > 0 {
			flat[locale] = values
		}
	}
	return flat, nil
}

// FlattenGroup flattens one locale's strings, see FlattenMessages.
func FlattenGroup(group map[string]any) (map[string]string, error) {
	flat := make(map[string]string)
	if err := flattenInto(flat, "", group); err != nil {
		return nil, err
	}

	if key, group, ok := stringGroupConflict(flat); ok {
		return nil, fmt.Errorf("message %q is both a string and a group (%q)", key, group)
	}
	return flat, nil
}

// stringGroupConflict reports a full key of keys that is also a group: a
// prefix, at a dot, of another key. It returns the first such pair in sorted
// order.
func stringGroupConflict[V any](keys map[string]V) (key, group string, ok bool) {
	for _, group := range slices.Sorted(maps.Keys(keys)) {
		for i := range len(group) {
			if group[i] != '.' {
				continue
			}
			if _, exists := keys[group[:i]]; exists {
				return group[:i], group, true
			}
		}
	}
	return "", "", false
}

func flattenInto(flat map[string]string, prefix string, group map[string]any) error {
	for _, key := range slices.Sorted(maps.Keys(group)) {
		full := key
		if prefix != "" {
			full = prefix + "." + key
		}
		// An empty key, or an empty part of a dotted key, would vanish
		// when joined: {"": {"subject": "Hi"}} would store "subject".
		if slices.Contains(strings.Split(key, "."), "") {
			return fmt.Errorf("message %q has an empty key: keys and their dot-separated parts cannot be empty", full)
		}
		switch value := group[key].(type) {
		case string:
			if _, ok := flat[full]; ok {
				return fmt.Errorf("message %q is defined twice", full)
			}
			flat[full] = value
		case map[string]any:
			if err := flattenInto(flat, full, value); err != nil {
				return err
			}
		default:
			return fmt.Errorf("message %q must be a string or a group of messages", full)
		}
	}
	return nil
}

// UnflattenMessages nests full message keys back into groups:
// {"event.cta": "Open"} becomes {"event": {"cta": "Open"}}. Keys are placed
// in sorted order; a key that would turn a string into a group, or a group
// into a string, is left out. Messages accepted by FlattenGroup and
// ValidateMessages never have such keys.
func UnflattenMessages(flat map[string]string) map[string]any {
	nested := make(map[string]any, len(flat))
	for _, key := range slices.Sorted(maps.Keys(flat)) {
		segments := strings.Split(key, ".")
		group := nested
		for _, segment := range segments[:len(segments)-1] {
			next, ok := group[segment]
			if !ok {
				next = make(map[string]any)
				group[segment] = next
			}
			child, isGroup := next.(map[string]any)
			if !isGroup {
				group = nil
				break
			}
			group = child
		}
		if group == nil {
			continue
		}
		leaf := segments[len(segments)-1]
		if _, ok := group[leaf]; !ok {
			group[leaf] = flat[key]
		}
	}
	return nested
}

// ValidateMessages reports the first invalid entry of a campaign messages
// map, which holds the strings by locale key and then by message key:
//   - a locale that is not one of the project's locales (compared
//     case-insensitively), or that is given twice in different case;
//   - a message key not matching the key pattern;
//   - a key that is a string in one locale and a group in another
//     ("event" in en, "event.cta" in nl), since templates see one nesting
//     for every locale.
//
// Valid messages nest back into groups without dropping a key, for every
// locale chain (see UnflattenMessages).
func ValidateMessages(messages map[string]map[string]string, locales []string) error {
	seen := make(map[string]string, len(messages))
	// owners maps every message key to the first locale, in sorted order,
	// that has it.
	owners := make(map[string]string)
	for _, locale := range slices.Sorted(maps.Keys(messages)) {
		if !slices.ContainsFunc(locales, func(candidate string) bool { return strings.EqualFold(candidate, locale) }) {
			return fmt.Errorf("unknown locale %q: messages can only be set for the project's locales", locale)
		}

		folded := strings.ToLower(locale)
		if other, ok := seen[folded]; ok {
			return fmt.Errorf("locale %q is given twice: as %q and %q", folded, other, locale)
		}
		seen[folded] = locale

		for _, key := range slices.Sorted(maps.Keys(messages[locale])) {
			if !messageKeyPattern.MatchString(key) {
				return fmt.Errorf("invalid message key %q in locale %q: use lowercase letters, digits and underscores, grouped with dots", key, locale)
			}
			if _, ok := owners[key]; !ok {
				owners[key] = locale
			}
		}
	}

	if key, group, ok := stringGroupConflict(owners); ok {
		return fmt.Errorf("message %q in locale %q is a string, but %q in locale %q makes it a group", key, owners[key], group, owners[group])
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

// ResolveMessages flattens the locale-first messages for a locale chain:
// every message key of any locale takes the value of the first chain
// locale (matched case-insensitively) that has the key. Keys no chain
// locale has are left out. The values are returned raw: their placeholders
// are not filled.
func ResolveMessages(messages map[string]map[string]string, chain []string) map[string]string {
	resolved := make(map[string]string)
	for i := len(chain) - 1; i >= 0; i-- {
		for locale, values := range messages {
			if strings.EqualFold(locale, chain[i]) {
				maps.Copy(resolved, values)
			}
		}
	}
	return resolved
}

// FillPlaceholders replaces every "{path}" placeholder of text. A path that
// is a key of vars takes that value; any other path is looked up, by its
// dot-separated segments, in data. Missing and nil values, objects and
// arrays become "".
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
	case fmt.Stringer:
		return v.String()
	}

	// Objects and arrays have no text of their own: they render as "", as
	// in the email renderer's t().
	switch reflected := reflect.ValueOf(value); reflected.Kind() {
	case reflect.Pointer, reflect.Interface:
		if reflected.IsNil() {
			return ""
		}
		return placeholderString(reflected.Elem().Interface())
	case reflect.Map, reflect.Slice, reflect.Array, reflect.Struct, reflect.Func, reflect.Chan:
		return ""
	default:
		return fmt.Sprint(value)
	}
}

// Localize returns the two render contexts for a localized render, each a
// shallow copy of data with "locale" set and the resolved messages nested
// back into groups (see UnflattenMessages):
//   - props, for the React Email renderer, carries the raw messages; the
//     renderer builds t() from them, so t("event.subject") walks the groups.
//   - liquid, for Liquid fields, carries the messages with their
//     placeholders filled from props, so "{{ messages.event.subject }}" works.
func Localize(data map[string]any, locale string, messages map[string]string) (props, liquid map[string]any) {
	props = maps.Clone(data)
	if props == nil {
		props = make(map[string]any, 2)
	}
	props["locale"] = locale
	props["messages"] = UnflattenMessages(messages)

	// Placeholders resolve from the same context t() sees in the renderer.
	filled := make(map[string]string, len(messages))
	for key, value := range messages {
		filled[key] = FillPlaceholders(value, nil, props)
	}

	liquid = maps.Clone(props)
	liquid["messages"] = UnflattenMessages(filled)

	return props, liquid
}
