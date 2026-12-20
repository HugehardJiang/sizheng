package httpx

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// IPExtractor safely extracts client IPs while trusting X-Forwarded-For / X-Real-IP
// only when the immediate TCP peer belongs to a configured trusted proxy CIDR.
type IPExtractor struct {
	trusted []netip.Prefix
}

// DefaultIPExtractor trusts only loopback proxies (127.0.0.0/8, ::1/128).
func DefaultIPExtractor() *IPExtractor {
	ex, _ := NewIPExtractor([]string{"127.0.0.0/8", "::1/128"})
	return ex
}

// NewIPExtractor parses CIDR strings (or bare IP addresses) into a trusted proxy matcher.
func NewIPExtractor(cidrs []string) (*IPExtractor, error) {
	prefixes := make([]netip.Prefix, 0, len(cidrs))
	for _, raw := range cidrs {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if strings.Contains(s, "/") {
			p, err := netip.ParsePrefix(s)
			if err != nil {
				return nil, err
			}
			prefixes = append(prefixes, p)
			continue
		}
		addr, err := netip.ParseAddr(s)
		if err != nil {
			return nil, err
		}
		addr = addr.Unmap()
		prefixes = append(prefixes, netip.PrefixFrom(addr, addr.BitLen()))
	}
	return &IPExtractor{trusted: prefixes}, nil
}

// IsTrusted reports whether addr falls within any configured trusted proxy CIDR.
func (e *IPExtractor) IsTrusted(addr netip.Addr) bool {
	if e == nil || !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	for _, p := range e.trusted {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// ClientIP returns the canonical string IP of the originating client.
// When RemoteAddr is a trusted proxy, it walks X-Forwarded-For right-to-left
// and returns the first untrusted hop (or X-Real-IP if XFF is absent).
func (e *IPExtractor) ClientIP(r *http.Request) string {
	peer, ok := parseHostAddr(r.RemoteAddr)
	if !ok {
		return ""
	}
	if !e.IsTrusted(peer) {
		return peer.String()
	}

	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		for i := len(parts) - 1; i >= 0; i-- {
			cand, ok := parseHostAddr(parts[i])
			if !ok {
				continue
			}
			if !e.IsTrusted(cand) {
				return cand.String()
			}
		}
		// All hops were trusted proxies; fall back to leftmost valid address.
		for _, part := range parts {
			if cand, ok := parseHostAddr(part); ok {
				return cand.String()
			}
		}
	}

	if xri := r.Header.Get("X-Real-IP"); xri != "" {
		if cand, ok := parseHostAddr(xri); ok {
			return cand.String()
		}
	}

	return peer.String()
}

// IsHTTPS reports whether the incoming request arrived over TLS directly or via
// a trusted proxy setting X-Forwarded-Proto: https.
func (e *IPExtractor) IsHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	peer, ok := parseHostAddr(r.RemoteAddr)
	if !ok || !e.IsTrusted(peer) {
		return false
	}
	proto := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0])
	return strings.EqualFold(proto, "https")
}

// IPPrefix masks an IP address to /24 (IPv4) or /48 (IPv6) for privacy-preserving
// session audit trails.
func IPPrefix(ipStr string) string {
	addr, ok := parseHostAddr(ipStr)
	if !ok {
		return ""
	}
	if addr.Is4() {
		p, err := addr.Prefix(24)
		if err == nil {
			return p.String()
		}
	}
	if addr.Is6() {
		p, err := addr.Prefix(48)
		if err == nil {
			return p.String()
		}
	}
	return addr.String()
}

func parseHostAddr(raw string) (netip.Addr, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return netip.Addr{}, false
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	s = strings.Trim(s, "[]")
	addr, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}
