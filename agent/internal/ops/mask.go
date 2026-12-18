package ops

import (
	"regexp"
	"strings"
)

// Masked replaces every secret in a pulled config.
const Masked = "<masked>"

// The same rules as maskSecrets in the server's shared/src/ops.ts (RE2 has no backreferences, so
// the XML rule checks the closing tag in code). The agent masks before upload; the server masks
// again on arrival.
const strongWords = `password|passwd|secret|pre-shared-key|wpa2?-psk|psk|passphrase|community|private-key|api[-_]?key|apikey|auth-key|authkey|token|shared-secret|md5-key|sha-key`
const xmlTags = `password|passwd|secret|psk|passphrase|pre-shared-key|apikey|api_key|key|authkey|community|privatekey|prv|private-key|bcrypt-hash|sha512-hash|md5-hash|radius_secret|ipsec_psk`

var (
	pemRe    = regexp.MustCompile(`(?s)(-----BEGIN [A-Z ]*PRIVATE KEY-----).*?(-----END [A-Z ]*PRIVATE KEY-----)`)
	xmlRe    = regexp.MustCompile(`(?i)<((?:[\w-]*:)?(?:` + xmlTags + `))>([^<]+)</((?:[\w-]*:)?(?:` + xmlTags + `))>`)
	hashRe   = regexp.MustCompile(`\$(?:1|2[abxy]?|5|6|7|8|9|y|sha1)\$[^\s"'<>]+`)
	kvRe     = regexp.MustCompile(`(?i)\b(` + strongWords + `)(\s*[=:]\s*|\s+(?:\d\s+)?)("[^"]*"|'[^']*'|[^\s,;]+)`)
	keyRe    = regexp.MustCompile(`(?i)\b(key)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)`)
	uciKeyRe = regexp.MustCompile(`(?i)\b(option\s+key\s+)('[^']*'|"[^"]*"|\S+)`)
)

// MaskSecrets masks passwords, keys, hashes and community strings, plus any extra patterns (a
// pattern with a capture group masks just the group). Patterns RE2 can't compile are skipped.
func MaskSecrets(text string, extra []string) string {
	out := pemRe.ReplaceAllString(text, "${1}\n"+Masked+"\n${2}")
	out = xmlRe.ReplaceAllStringFunc(out, func(m string) string {
		g := xmlRe.FindStringSubmatch(m)
		if !strings.EqualFold(g[1], g[3]) {
			return m
		}
		return "<" + g[1] + ">" + Masked + "</" + g[3] + ">"
	})
	out = hashRe.ReplaceAllString(out, Masked)
	out = kvRe.ReplaceAllString(out, "${1}${2}"+Masked)
	out = keyRe.ReplaceAllString(out, "${1}${2}"+Masked)
	out = uciKeyRe.ReplaceAllString(out, "${1}'"+Masked+"'")
	for _, src := range extra {
		re, err := regexp.Compile(src)
		if err != nil {
			continue
		}
		out = re.ReplaceAllStringFunc(out, func(m string) string {
			g := re.FindStringSubmatch(m)
			if len(g) > 1 && g[1] != "" {
				return strings.Replace(m, g[1], Masked, 1)
			}
			return Masked
		})
	}
	return out
}
