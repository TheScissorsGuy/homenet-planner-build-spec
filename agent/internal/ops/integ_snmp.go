package ops

import (
	"bufio"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gosnmp/gosnmp"
)

// The subtrees an SNMP sync walks: system, interfaces, ifXTable, LLDP and the bridge MIBs (the
// MAC table, for "seen on"). Read-only GETBULKs.
var snmpTrees = []string{
	"1.3.6.1.2.1.1",
	"1.3.6.1.2.1.2.2",
	"1.3.6.1.2.1.31.1.1",
	"1.0.8802.1.1.2",
	"1.3.6.1.2.1.17",
}

// maxSnmpValues stops a walk of a huge MAC table.
const maxSnmpValues = 200_000

// snmp walks the switch with v2c (community) or v3 (user, auth and privacy) and returns the
// values as JSON {oid: value}, octet strings that aren't text as "hex:…" (as the parser reads).
func (f *fetcher) snmp() error {
	g := &gosnmp.GoSNMP{
		Target:         f.addr.String(),
		Port:           uint16(f.port),
		Transport:      "udp",
		Timeout:        5 * time.Second,
		Retries:        2,
		MaxRepetitions: 25,
		Context:        f.ctx,
	}
	c := f.cred
	switch {
	case c.Community != "":
		g.Version = gosnmp.Version2c
		g.Community = c.Community
	case c.Username != "":
		g.Version = gosnmp.Version3
		g.SecurityModel = gosnmp.UserSecurityModel
		usm := &gosnmp.UsmSecurityParameters{UserName: c.Username}
		g.MsgFlags = gosnmp.NoAuthNoPriv
		if c.Password != "" {
			p, err := snmpAuth(c.AuthProtocol)
			if err != nil {
				return err
			}
			usm.AuthenticationProtocol = p
			usm.AuthenticationPassphrase = c.Password
			g.MsgFlags = gosnmp.AuthNoPriv
			if c.PrivPassword != "" {
				pp, err := snmpPriv(c.PrivProtocol)
				if err != nil {
					return err
				}
				usm.PrivacyProtocol = pp
				usm.PrivacyPassphrase = c.PrivPassword
				g.MsgFlags = gosnmp.AuthPriv
			}
		}
		g.SecurityParameters = usm
	default:
		return errors.New(`SNMP needs "community" (v2c) or "username" (v3) in the credential`)
	}
	if err := g.Connect(); err != nil {
		return fmt.Errorf("snmp: %v", err)
	}
	defer g.Conn.Close()

	out := map[string]any{}
	for i, tree := range snmpTrees {
		err := g.BulkWalk(tree, func(pdu gosnmp.SnmpPDU) error {
			if len(out) >= maxSnmpValues {
				return errors.New("too many values")
			}
			if v, ok := snmpValue(pdu); ok {
				out[strings.TrimPrefix(pdu.Name, ".")] = v
			}
			return nil
		})
		// The system group is the only one every agent has; the rest are best effort.
		if err != nil && i == 0 {
			return fmt.Errorf("snmp: %v", err)
		}
		if err != nil {
			f.notes = append(f.notes, fmt.Sprintf("snmp walk %s: %v", tree, err))
		}
	}
	b, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return f.keep("walk", string(b))
}

func snmpValue(p gosnmp.SnmpPDU) (any, bool) {
	switch p.Type {
	case gosnmp.OctetString:
		b, _ := p.Value.([]byte)
		if isText(b) {
			return string(b), true
		}
		return "hex:" + hex.EncodeToString(b), true
	case gosnmp.Integer, gosnmp.Counter32, gosnmp.Gauge32, gosnmp.TimeTicks, gosnmp.Counter64, gosnmp.Uinteger32:
		return json.Number(gosnmp.ToBigInt(p.Value).String()), true
	case gosnmp.IPAddress, gosnmp.ObjectIdentifier:
		s, ok := p.Value.(string)
		return s, ok
	}
	return nil, false
}

// isText: printable UTF-8 (a MAC or chassis id usually isn't, so it goes as hex).
func isText(b []byte) bool {
	if len(b) == 0 || !utf8.Valid(b) {
		return len(b) == 0
	}
	for _, r := range string(b) {
		if r < 0x20 && r != '\t' && r != '\n' && r != '\r' {
			return false
		}
		if r == 0x7f {
			return false
		}
	}
	return true
}

func snmpAuth(p string) (gosnmp.SnmpV3AuthProtocol, error) {
	switch strings.ToUpper(strings.ReplaceAll(p, "-", "")) {
	case "", "SHA", "SHA1":
		return gosnmp.SHA, nil
	case "MD5":
		return gosnmp.MD5, nil
	case "SHA224":
		return gosnmp.SHA224, nil
	case "SHA256":
		return gosnmp.SHA256, nil
	case "SHA384":
		return gosnmp.SHA384, nil
	case "SHA512":
		return gosnmp.SHA512, nil
	}
	return 0, fmt.Errorf("unknown SNMP auth protocol %q", p)
}

func snmpPriv(p string) (gosnmp.SnmpV3PrivProtocol, error) {
	switch strings.ToUpper(strings.ReplaceAll(p, "-", "")) {
	case "", "AES", "AES128":
		return gosnmp.AES, nil
	case "DES":
		return gosnmp.DES, nil
	case "AES192":
		return gosnmp.AES192, nil
	case "AES256":
		return gosnmp.AES256, nil
	}
	return 0, fmt.Errorf("unknown SNMP privacy protocol %q", p)
}

// ------------------------------------------------------------------------------------------- NUT

var nutNameOK = func(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for _, r := range s {
		if !(r == '-' || r == '_' || r == '.' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			return false
		}
	}
	return true
}

// nut speaks the NUT network protocol to upsd: LIST UPS, then LIST VAR for each (the option "ups"
// limits it to one). A login is sent only when the credential has one. Output: {ups: {var: value}}.
func (f *fetcher) nut() error {
	conn, err := f.dial(f.ctx)
	if err != nil {
		return fmt.Errorf("nut: %v", err)
	}
	defer conn.Close()
	if dl, ok := f.ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	r := bufio.NewReaderSize(conn, 64<<10)
	line := func() (string, error) {
		s, err := r.ReadString('\n')
		if len(s) > 4096 {
			return "", errors.New("nut: line too long")
		}
		return strings.TrimRight(s, "\r\n"), err
	}
	send := func(cmd string) error {
		_, err := fmt.Fprintf(conn, "%s\n", cmd)
		return err
	}
	simple := func(cmd string) error {
		if err := send(cmd); err != nil {
			return err
		}
		s, err := line()
		if err != nil {
			return err
		}
		if !strings.HasPrefix(s, "OK") {
			return fmt.Errorf("nut: %s", strings.SplitN(cmd, " ", 2)[0]+" refused: "+s)
		}
		return nil
	}
	// list runs a LIST command and returns the fields of each line between BEGIN and END.
	list := func(cmd string) ([][]string, error) {
		if err := send(cmd); err != nil {
			return nil, err
		}
		first, err := line()
		if err != nil {
			return nil, err
		}
		if !strings.HasPrefix(first, "BEGIN LIST") {
			return nil, fmt.Errorf("nut: %s", first)
		}
		var rows [][]string
		for i := 0; i < 5000; i++ {
			s, err := line()
			if err != nil {
				return nil, err
			}
			if strings.HasPrefix(s, "END LIST") {
				return rows, nil
			}
			rows = append(rows, nutFields(s))
		}
		return nil, errors.New("nut: list too long")
	}
	if c := f.cred; c != nil && c.Username != "" {
		if err := simple("USERNAME " + nutQuote(c.Username)); err != nil {
			return err
		}
		if err := simple("PASSWORD " + nutQuote(c.Password)); err != nil {
			return err
		}
	}
	defer func() { _ = send("LOGOUT") }()

	names := []string{}
	if one := f.option("ups", ""); one != "" {
		names = append(names, one)
	} else {
		rows, err := list("LIST UPS")
		if err != nil {
			return err
		}
		for _, row := range rows {
			if len(row) >= 2 && row[0] == "UPS" {
				names = append(names, row[1])
			}
		}
	}
	out := map[string]map[string]string{}
	for _, n := range names {
		if !nutNameOK(n) || len(out) >= 64 {
			continue
		}
		rows, err := list("LIST VAR " + n)
		if err != nil {
			return err
		}
		vars := map[string]string{}
		for _, row := range rows {
			if len(row) >= 4 && row[0] == "VAR" && row[1] == n {
				vars[row[2]] = row[3]
			}
		}
		out[n] = vars
	}
	if len(out) == 0 {
		return errors.New("nut: no UPS found")
	}
	b, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return f.keep("ups", string(b))
}

// nutFields splits a NUT reply line on spaces, honouring "quoted strings" with \" and \\.
func nutFields(s string) []string {
	var out []string
	var cur strings.Builder
	inQ, esc, have := false, false, false
	for _, r := range s {
		switch {
		case esc:
			cur.WriteRune(r)
			esc = false
		case r == '\\' && inQ:
			esc = true
		case r == '"':
			inQ = !inQ
			have = true
		case r == ' ' && !inQ:
			if have || cur.Len() > 0 {
				out = append(out, cur.String())
				cur.Reset()
				have = false
			}
		default:
			cur.WriteRune(r)
		}
	}
	if have || cur.Len() > 0 {
		out = append(out, cur.String())
	}
	return out
}

func nutQuote(s string) string {
	return strconv.Quote(strings.NewReplacer("\n", "", "\r", "").Replace(s))
}
